// Browser shell for the wasm UE1 engine.
//
// Responsibilities, in order:
//   1. load the Emscripten module (INVOKE_RUN=0, so nothing has started yet)
//   2. get the user's own game data into the virtual filesystem, preserving the
//      layout the engine expects — via the folder picker, or (dev only) via the
//      local dev server's /gamedata route
//   3. call main() with the engine's argv

import { initMovies } from './movies.js';
import { initMusic } from './music.js';
import { install, readManifest, mountInstall, movieUrls, saveState, wipeInstall } from './installer.js';
import { setMovieSource } from './movies.js';
import { initSettings, applyQualityToIni, publishQuality, markEngineRunning } from './settings.js';
import { initInput } from './input.js';

const logEl = document.getElementById('log');
const pickEl = document.getElementById('pick');
const startEl = document.getElementById('start');
// Emscripten's SDL binds its mouse and pointer-lock handlers to #canvas.
const canvas = document.getElementById('canvas');
const panel = document.getElementById('panel');

const DIRS = ['System', 'Maps', 'Textures', 'Sounds', 'Music'];
const EXT = /\.(u|utx|unr|uax|umx|int|ini|avi|ogg|bmp|pcx)$/i;
const params = new URLSearchParams(location.search);
const devMode = params.has('dev');
// ?dev&auto mounts and starts without a click. The File System Access picker
// needs a real user gesture, so this is dev-server only; it exists so the boot
// can be driven headlessly while debugging the engine.
const autoStart = devMode && params.has('auto');
// ?mute keeps test runs quiet: cutscene and music audio are still decoded and
// played, just not sent to the speakers.
const muted = params.has('mute');
// ?map=<name>: start straight into a map instead of the intro hall, the way
// `Khg <map>.unr` does on the command line (used to reach a mission briefing).
const startMap = params.get('map');

let module = null;
let renderW = 1280; // replaced by the settings resolution at start
let renderH = 720;

function log(msg, isErr = false) {
  const line = document.createElement('div');
  if (isErr) line.className = 'err';
  line.textContent = msg;
  logEl.appendChild(line);
  logEl.scrollTop = logEl.scrollHeight;
}

function ensureDir(FS, dir) {
  try { FS.mkdir(dir); } catch { /* exists */ }
}

async function boot() {
  log('loading engine…');
  try {
    module = await window.KHGModule({
      print: (t) => log(t),
      printErr: (t) => log(t, true),
      canvas,
      // Emscripten only reads this at creation; settings.js fills in the body
      // (used to grab screenshots right after the engine draws).
      postMainLoop: () => module?.khgPostMainLoop?.(),
    });
    window.__khg = module; // console/debug handle
    initMovies(module, { muted }); // cutscene player; the engine calls in from playavi
    // Background music: the engine reports the pawn's CD track, this plays the
    // matching Ogg track out of the user's own System/Music folder.
    initMusic(module, { devMode, muted });
    // Settings panel (F1), resolution/quality, screenshots, fullscreen, etc.
    initSettings(module, canvas);
    // Pointer lock, mouse shaping and the gamepad layer (any brand/layout).
    initInput(module, canvas);
    log('engine module loaded');
    pickEl.disabled = false;
    pickEl.textContent = devMode ? 'Load dev game data' : 'Select game folder…';
  } catch (err) {
    log(`engine failed to load: ${err.message ?? err}`, true);
  }
}

async function copyDir(handle, target) {
  const FS = module.FS;
  ensureDir(FS, target);
  let count = 0;
  for await (const [name, entry] of handle.entries()) {
    const path = `${target}/${name}`;
    if (entry.kind === 'directory') {
      count += await copyDir(entry, path);
    } else if (EXT.test(name)) {
      const file = await entry.getFile();
      FS.writeFile(path, new Uint8Array(await file.arrayBuffer()));
      count++;
    }
  }
  return count;
}

async function mountFromDevServer() {
  ensureDir(module.FS, '/khg');
  const list = await (await fetch('/gamedata/index.json')).json();
  log(`dev server lists ${list.length} files`);
  let done = 0;
  let bytes = 0;
  for (const entry of list) {
    const res = await fetch(`/gamedata/${entry.path}`);
    if (!res.ok) { log(`  missing ${entry.path}`, true); continue; }
    const buf = new Uint8Array(await res.arrayBuffer());
    const parts = entry.path.split('/');
    if (parts.length > 1) ensureDir(module.FS, `/khg/${parts[0]}`);
    module.FS.writeFile(`/khg/${entry.path}`, buf);
    bytes += buf.length;
    if (++done % 25 === 0) log(`  ${done}/${list.length} files (${(bytes / 1048576).toFixed(0)} MB)`);
  }
  log(`mounted ${done} files, ${(bytes / 1048576).toFixed(1)} MB`);
  return done;
}

// --- runtime config overlay -------------------------------------------------
// The retail System/Khg.ini selects Windows-only drivers: D3D9DrvRTX for
// rendering and Galaxy (a native DLL driving Red Book CD audio) for sound.
// Neither can exist in a browser build, so the *mounted* copy of the ini is
// rewritten during Start to point at the drivers compiled into this module.
// The user's own file on disk is never modified.
// Class names are the C++ class minus its leading U (UNOpenGLESRenderDevice ->
// NOpenGLESRenderDevice), in the package named after the driver module.
const DRIVER_OVERRIDES = {
  '[Engine.Engine]': {
    GameRenderDevice: 'NOpenGLESDrv.NOpenGLESRenderDevice',
    WindowedRenderDevice: 'NOpenGLESDrv.NOpenGLESRenderDevice',
    RenderDevice: 'NOpenGLESDrv.NOpenGLESRenderDevice',
    ViewportManager: 'NSDLDrv.NSDLClient',
    Render: 'Render.Render',
    AudioDevice: 'NOpenALDrv.NOpenALAudioSubsystem',
  },
};

// KHG's ini sets its resolution under [WinDrv.WindowsClient], which only the
// Windows render driver reads. This build opens its window through
// NSDLDrv.NSDLClient, whose resolution settings are the inherited Engine.Client
// ones — absent from the retail ini, so the engine used its 320x200 default and
// the HUD, its text and the legal page were all drawn for a tiny screen.
// The canvas also has to *be* this size before the engine starts: Emscripten's
// SDL does not resize the canvas from SDL_CreateWindow, so the drawing buffer
// stays at the 300x150 HTML default and the engine's 1280x720 frame is clipped
// to its top-left corner (which is what cut the HUD text and the legal page).
const VIEWPORT_W = 1280;
const VIEWPORT_H = 720;
const VIEWPORT_SECTION = '[Engine.Client]';
const VIEWPORT_KEYS = { ViewportX: String(VIEWPORT_W), ViewportY: String(VIEWPORT_H) };

function applyViewportSize(lines) {
  const at = lines.findIndex((l) => l.trim() === VIEWPORT_SECTION);
  if (at < 0) {
    lines.push('', VIEWPORT_SECTION);
    for (const [k, v] of Object.entries(VIEWPORT_KEYS)) lines.push(`${k}=${v}`);
    return Object.keys(VIEWPORT_KEYS).length;
  }
  let changed = 0;
  for (const [key, want] of Object.entries(VIEWPORT_KEYS)) {
    const re = new RegExp(`^\\s*${key}\\s*=`);
    const i = lines.findIndex((l, n) => n > at && re.test(l));
    if (i >= 0) {
      if (lines[i].trim() !== `${key}=${want}`) { lines[i] = `${key}=${want}`; changed++; }
    } else {
      lines.splice(at + 1, 0, `${key}=${want}`);
      changed++;
    }
  }
  return changed;
}

// Right stick Y (JoyR) is unbound in the stock Default.ini that installs are
// built from (only the retail Khg.ini binds it), so the pad could turn but not
// look up/down. Bind it when empty, at 0.6x the turn axis (JoyU) speed, which
// is the ratio the retail Khg.ini uses (JoyU 1.0, JoyR -0.6).
function bindLookAxis(lines) {
  const at = lines.findIndex((l) => l.trim().toLowerCase() === '[engine.input]');
  if (at < 0) return 0;
  let end = lines.findIndex((l, i) => i > at && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  const find = (key) => lines.findIndex((l, i) => i > at && i < end && new RegExp(`^\\s*${key}\\s*=`, 'i').test(l));
  let changed = 0;
  // Pad buttons: the stock Default.ini binds Joy1=Fire, Joy2=Jump, ... while
  // input.js sends the retail Khg.ini layout (A = Joy1 = Jump, RT = Joy6 =
  // Fire, ...). Replace the stock set; a player's own bindings are kept.
  const val = (key) => { const i = find(key); return i >= 0 ? lines[i].split('=').slice(1).join('=').trim() : null; };
  if (/^fire$/i.test(val('Joy1') || '') && /^jump$/i.test(val('Joy2') || '')) {
    const retail = ['Jump', 'Duck', 'ReloadWeapon', 'NextWeapon', 'AltFire', 'Fire', 'InventoryActivate', 'ShowMenu', 'Walking', 'CenterView'];
    retail.forEach((v, n) => { const i = find(`Joy${n + 1}`); if (i >= 0) lines[i] = `Joy${n + 1}=${v}`; });
    log('  [Engine.Input] Joy1-10 set to the retail pad layout');
    changed++;
  }
  const r = find('JoyR');
  if (r >= 0 && lines[r].split('=').slice(1).join('=').trim()) return changed;
  const u = find('JoyU');
  const turn = u >= 0 ? Math.abs(Number((lines[u].match(/speed\s*=\s*([-\d.]+)/i) || [])[1])) || 1 : 1;
  const line = `JoyR=Axis aLookUp Speed=${(-0.6 * turn).toFixed(2)}`;
  if (r >= 0) lines[r] = line; else lines.splice(end, 0, line);
  log(`  [Engine.Input] ${line} (right stick look up/down)`);
  return changed + 1;
}

function applyPortConfig(iniPath) {
  let text;
  try {
    text = module.FS.readFile(iniPath, { encoding: 'utf8' });
  } catch {
    log(`no ${iniPath} to configure — the engine will fall back to Default.ini`);
    return;
  }
  let section = '';
  let changed = 0;
  const lines = text.split(/\r?\n/).map((line) => {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      section = `[${header[1]}]`;
      return line;
    }
    const overrides = DRIVER_OVERRIDES[section];
    if (!overrides) return line;
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*=/);
    if (!kv || !(kv[1] in overrides)) return line;
    const next = `${kv[1]}=${overrides[kv[1]]}`;
    if (next !== line) {
      log(`  ${section} ${line.trim()} -> ${next}`);
      changed++;
    }
    return next;
  });
  changed += bindLookAxis(lines);
  // Render resolution and quality options from the settings panel; this also
  // writes [Engine.Client] ViewportX/Y (see the note above).
  const size = applyQualityToIni(lines);
  renderW = size.w;
  renderH = size.h;
  changed++;
  log(`render resolution ${renderW}x${renderH}`);
  if (changed) {
    module.FS.writeFile(iniPath, lines.join('\n'));
    log(`patched ${changed} driver setting(s) in ${iniPath}`);
  } else {
    log(`${iniPath} already targets the built-in drivers`);
  }
}

pickEl.addEventListener('click', async () => {
  pickEl.disabled = true;
  try {
    let total;
    if (devMode) {
      total = await mountFromDevServer();
    } else {
      if (!window.showDirectoryPicker) {
        log('this browser has no File System Access API — use a Chromium-based browser', true);
        pickEl.disabled = false;
        return;
      }
      const root = await window.showDirectoryPicker({ mode: 'read' });
      log(`reading ${root.name}…`);
      ensureDir(module.FS, '/khg');
      total = 0;
      for (const dir of DIRS) {
        try {
          const handle = await root.getDirectoryHandle(dir);
          const n = await copyDir(handle, `/khg/${dir}`);
          log(`  ${dir}: ${n} files`);
          total += n;
        } catch {
          log(`  ${dir}: not found`);
        }
      }
    }
    log(`mounted ${total} files at /khg`);
    if (total > 0) {
      // Start straight away: choosing the folder (or "Load dev game data") was
      // itself a real click, so the page already has the user activation the
      // browser requires before it will play sound — the cutscene comes up with
      // its audio instead of muted. ?noauto keeps the old two-step start.
      if (!params.has('noauto')) startEngine();
      else startEl.disabled = false;
    }
  } catch (err) {
    log(`data load failed: ${err.message ?? err}`, true);
    pickEl.disabled = false;
  }
});

// The engine writes its own log inside the install (System/Khg.log, and
// Unreal.log for the stock engine name). On failure that log is the only place
// the real cause appears, so dump its tail to the page.
function dumpEngineLogs(tail = 8000) {
  const FS = module.FS;
  const candidates = [];
  for (const dir of ['/khg/System', '/khg', '/khg/Save']) {
    try {
      for (const name of FS.readdir(dir)) {
        if (/\.log$/i.test(name)) candidates.push(`${dir}/${name}`);
      }
    } catch { /* no such dir */ }
  }
  for (const p of ['/khg/System/Khg.log', '/khg/System/Unreal.log']) {
    if (!candidates.includes(p)) candidates.push(p);
  }
  let found = false;
  for (const p of candidates) {
    try {
      const text = FS.readFile(p, { encoding: 'utf8' });
      found = true;
      log(`--- ${p} (tail) ---`);
      log(text.slice(-tail));
    } catch { /* not written */ }
  }
  if (!found) log('no engine log file was written — the abort happened before the log opened', true);
}

function readLogFile(path) {
  try { return module.FS.readFile(path, { encoding: 'utf8' }); } catch { return null; }
}

// Change detection: dump only the part of the log written since a marker, so a
// long engine log does not bury the interesting lines.
let logMark = 0;
function dumpNewLog() {
  const text = readLogFile('/khg/System/Khg.log') ?? readLogFile('/khg/System/Unreal.log');
  if (text == null) return;
  if (text.length > logMark) {
    log(text.slice(logMark).trimEnd());
    logMark = text.length;
  }
}

function startEngine() {
  panel.style.display = 'none';
  canvas.style.display = 'block';
  log('starting engine…');
  try {
    applyPortConfig('/khg/System/Khg.ini');
    publishQuality(module);
    // ?mute: the engine's own mix (weapons, voices, ambience) is silenced by the
    // OpenAL driver, which reads this at startup — movies and music are muted
    // by the shell itself.
    module.khgMuted = muted;
    canvas.width = renderW;
    canvas.height = renderH;
    module.FS.chdir('/khg');
    module.callMain(startMap ? ['Khg', startMap] : ['Khg']);
    markEngineRunning();
  } catch (err) {
    const name = err && typeof err === 'object' ? (err.name ?? 'Error') : typeof err;
    log(`engine exited: ${name}: ${err?.message ?? String(err)}`, true);
    if (err?.stack) log(err.stack, true);
    dumpNewLog();
    dumpEngineLogs();
    panel.style.display = '';
  }
}

startEl.addEventListener('click', startEngine);

// --- install from discs ---------------------------------------------------------

const $ = (id) => document.getElementById(id);
let pending = [];

function show(section) {
  for (const id of ['installer', 'progress', 'ready']) $(id).hidden = id !== section;
}

function addFiles(list) {
  for (const f of list) if (!pending.some((p) => p.name === f.name && p.size === f.size)) pending.push(f);
  $('picked').innerHTML = '';
  for (const f of pending) {
    const li = document.createElement('li');
    li.textContent = `${f.name} — ${Math.round(f.size / 1048576)} MB`;
    $('picked').appendChild(li);
  }
  $('install').disabled = pending.length === 0;
}

function summarize(m) {
  const ul = $('summary');
  ul.innerHTML = '';
  const item = (ok, text) => { const li = document.createElement('li'); li.className = ok ? 'ok' : 'warn'; li.textContent = text; ul.appendChild(li); };
  item(m.base, 'Game data (Disc 1)');
  item(m.patch, m.patch ? 'Patch 1.1 applied' : 'Patch 1.1 not found — only the MicroProse Classics Disc 1 carries it; the game runs as 1.0');
  item(m.mod, m.mod ? 'KHG Restored installed and enabled' : 'KHG Restored could not be installed');
  const nm = m.movies.length;
  item(nm >= 35, nm >= 35 ? `All ${nm} cutscenes converted` : `${nm} of 35 cutscenes — ${nm === 0 ? 'add Disc 2 for the briefings' : 'add Disc 2 for the mission briefings'}`);
  const tracks = m.music.length;
  item(tracks >= 7, tracks >= 7 ? `Music: ${tracks} CD tracks` : 'No music — the soundtrack is CD audio on Disc 2, which an .iso cannot contain. Add a ZIP or CUE/BIN rip of Disc 2, or Track02–08 audio files.');
}

async function runInstall(files) {
  show('progress');
  const step = $('step');
  const bar = $('barfill');
  try {
    const m = await install(files, (msg, frac, isErr) => {
      step.textContent = msg;
      if (frac != null) bar.style.width = `${Math.round(frac * 100)}%`;
      if (frac == null || frac === 0) log(msg, isErr); // percentages update the bar only
    });
    bar.style.width = '100%';
    pending = [];
    addFiles([]);
    summarize(m);
    show('ready');
  } catch (err) {
    log(`install failed: ${err.message ?? err}`, true);
    step.textContent = `Install failed: ${err.message ?? err}`;
    show('installer');
  }
}

async function playInstalled() {
  $('play').disabled = true;
  log('loading your install…');
  const n = await mountInstall(module.FS, (m) => log(m));
  setMovieSource(await movieUrls());
  log(`mounted ${n} game files`);
  // Keep the player's settings and savegames across visits.
  setInterval(() => saveState(module.FS), 15000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveState(module.FS); });
  window.addEventListener('pagehide', () => saveState(module.FS));
  startEngine();
}

function wireInstaller() {
  const drop = $('drop');
  $('choose').addEventListener('click', (e) => { e.stopPropagation(); $('files').click(); });
  drop.addEventListener('click', () => $('files').click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('files').click(); });
  $('files').addEventListener('change', (e) => addFiles(e.target.files));
  for (const ev of ['dragenter', 'dragover']) window.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    if ($('installer').hidden) show('installer');
    addFiles(e.dataTransfer.files);
  });
  $('install').addEventListener('click', () => runInstall(pending));
  $('play').addEventListener('click', playInstalled);
  $('addmore').addEventListener('click', () => show('installer'));
}

// Dev only: install straight from the rips in the project folder, through the
// same code path as dropped files (the file picker cannot be scripted).
//   ?devrips=iso | zip | mix   (mix = Disc 1 ISO + Disc 2 ZIP)   &fresh wipes first
async function devRips(kind) {
  const R = 'a few different rips/';
  const sets = {
    iso: ['Klingon Honour Guard Disc 1.iso', 'Klingon Honour Guard Disc 2.iso'],
    zip: ['Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD1-US-Edition.zip', 'Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD2-US-Edition.zip'],
    mix: ['Klingon Honour Guard Disc 1.iso', 'Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD2-US-Edition.zip'],
  };
  const files = [];
  for (const name of sets[kind] ?? sets.mix) {
    log(`fetching test rip ${name}…`);
    const blob = await (await fetch(`/gamedata/${encodeURI(R + name)}`)).blob();
    files.push(new File([blob], name));
  }
  return files;
}

boot().then(async () => {
  if (devMode && !params.has('devrips')) {
    if (autoStart) pickEl.click();
    return;
  }
  pickEl.hidden = true;
  startEl.hidden = true;
  wireInstaller();
  if (params.has('fresh')) await wipeInstall();
  const m = await readManifest();
  if (m && m.base) { summarize(m); show('ready'); }
  else show('installer');
  if (params.has('devrips')) {
    addFiles(await devRips(params.get('devrips')));
    if (params.has('auto')) runInstall(pending);
  }
});
