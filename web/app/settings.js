// Settings and quality-of-life layer for the KHG web port.
//
// Everything here is shell-side: preferences live in localStorage (per browser,
// never in the user's game folder) and are applied in three places:
//   * the *mounted* System/Khg.ini, rewritten just before the engine starts
//     (render resolution, texture/detail options, brightness, vsync)
//   * Module.khgQuality, read natively by the patched GL driver / SDL viewport
//     (anisotropic filtering level, MSAA)
//   * live, in the page (display scaling, volumes, cutscene skipping, FPS,
//     screenshots, fullscreen, pointer lock)
//
// Options marked "restart" only take effect at the next engine start; the
// panel offers a reload button when one of those changed.

import { setMusicVolume } from './music.js';
import { hdrOutputSupported, hdrOutputActive, hdrDisplay, enableHdrOutput, disableHdrOutput, setHdrOutputParams, hdrOutputFrame, onHdrOutputChange } from './hdr.js';
import { setMovieVolume, setMoviePrefs, isMoviePlaying } from './movies.js';
import { applyInputSettings, controllerStatus, rescanPads, refreshInputPanel, inputEngineRunning } from './input.js';

const KEY = 'khg.settings.v1';

export const DEFAULTS = {
  // video (restart)
  resolution: '1920x1080', // 'auto' = window size x devicePixelRatio x renderScale, or 'WxH'
  renderScale: 1,
  aniso: 16,
  msaa: true,
  smoothTextures: true,    // false = NoFiltering (crisp software-renderer look)
  detailTextures: true,
  overbright: true,
  highDetailActors: true,
  coronas: true,
  shinySurfaces: true,
  volumetricLighting: true,
  curvedSurfaces: true,
  brightness: 0.6,  // max settings everywhere else (16x AF, MSAA, all detail on)
  vsync: true,
  // HDR (live). One switch: on an HDR display (with WebGPU) highlights go to real
  // HDR output (hdr.js) and the shader grade adds midtone lift + auto saturation;
  // on an SDR display the shader grade alone does it, highlights rolled off.
  hdr: false,
  hdrStrength: 0.5,
  hdrPeak: 0.35,
  hdrMid: 0.2,
  hdrSaturation: 0.15,
  // shadow detail: lifts near-black before the frame is quantised, so dark
  // areas keep their shape instead of rounding to flat black. Applies in every
  // mode (grade on or off); 0 restores the ungraded image exactly.
  hdrShadow: 0.45,
  hdrForceSdr: false,     // HDR display: use the tone-mapped look instead of real HDR
  // display (live)
  scaling: 'fit',          // fit | stretch | integer
  pixelated: false,
  showFps: false,
  // audio (live)
  musicVolume: 0.55,
  movieVolume: 1,
  // cutscenes (live)
  skipIntro: false,
  skipAllMovies: false,
  anyKeySkips: true,
  // mouse (live). sensitivity multiplies the game's own MouseX/Y speed;
  // raw asks Chrome for unadjusted pointer movement (no OS acceleration);
  // clamp drops single events larger than N pixels (re-lock / focus jumps).
  pointerLock: true,
  mouseSensitivity: 1,
  mouseInvertY: false,
  mouseRaw: true,
  mouseClamp: 240,
  // controller (live)
  controllerEnabled: true,
  controllerLayout: 'xbox', // xbox | playstation | nintendo (old 'auto' = xbox)
  controllerMove: 1,
  controllerLook: 1,
  controllerDeadzone: 0.15,
  controllerInvertY: false,
  controllerRumble: true,
  // misc (live)
  pauseOnBlur: false,
  confirmLeave: true,
};

const RESTART_KEYS = new Set([
  'resolution', 'renderScale', 'aniso', 'msaa', 'smoothTextures', 'detailTextures',
  'overbright', 'highDetailActors', 'coronas', 'shinySurfaces', 'volumetricLighting',
  'curvedSurfaces', 'brightness', 'vsync',
]);

const RESOLUTIONS = [
  ['auto', 'Match window (sharpest)'],
  ['1024x768', '1024 × 768 (4:3, original)'],
  ['1280x720', '1280 × 720'],
  ['1600x900', '1600 × 900'],
  ['1920x1080', '1920 × 1080'],
  ['2560x1440', '2560 × 1440'],
  ['3840x2160', '3840 × 2160 (4K)'],
];

let S = load();
let mod = null;
let canvas = null;
let engineRunning = false;
let restartPending = false;
let panelEl = null;
let fpsEl = null;

// HDR defaults to on when the display reports HDR (real HDR output is a clear
// win there); SDR keeps the original look. A saved choice always wins.
function defaults() {
  return { ...DEFAULTS, hdr: hdrDisplay() };
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults(), ...JSON.parse(raw) };
  } catch { /* storage blocked: defaults */ }
  return defaults();
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* ignore */ }
}

export function getSettings() { return S; }

// --- render size --------------------------------------------------------------

// UE1 wants even sizes; very large buffers cost a lot of fill on old GL paths,
// so clamp to 4K-ish.
function even(n) { return Math.max(2, Math.round(n / 2) * 2); }

export function renderSize() {
  if (S.resolution !== 'auto') {
    const [w, h] = S.resolution.split('x').map(Number);
    if (w > 0 && h > 0) return { w, h };
  }
  const dpr = window.devicePixelRatio || 1;
  let w = window.innerWidth * dpr * S.renderScale;
  let h = window.innerHeight * dpr * S.renderScale;
  const cap = 3840 * 2160;
  if (w * h > cap) { const k = Math.sqrt(cap / (w * h)); w *= k; h *= k; }
  return { w: even(Math.max(640, w)), h: even(Math.max(360, h)) };
}

// --- ini overlay ---------------------------------------------------------------

function setIniKeys(lines, section, kv) {
  let at = lines.findIndex((l) => l.trim().toLowerCase() === section.toLowerCase());
  if (at < 0) {
    lines.push('', section);
    for (const [k, v] of Object.entries(kv)) lines.push(`${k}=${v}`);
    return;
  }
  // end of this section
  let end = lines.findIndex((l, n) => n > at && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  for (const [k, v] of Object.entries(kv)) {
    const re = new RegExp(`^\\s*${k}\\s*=`, 'i');
    const i = lines.findIndex((l, n) => n > at && n < end && re.test(l));
    if (i >= 0) lines[i] = `${k}=${v}`;
    else { lines.splice(at + 1, 0, `${k}=${v}`); end++; }
  }
}

const B = (x) => (x ? 'True' : 'False');

// Called by main.js on the ini text lines after the driver overrides.
export function applyQualityToIni(lines) {
  const { w, h } = renderSize();
  const client = {
    ViewportX: w, ViewportY: h,
    Brightness: S.brightness.toFixed(2),
    CurvedSurfaces: B(S.curvedSurfaces),
    ScreenFlashes: 'True',
    LowDetailTextures: 'False',
    NoLighting: 'False',
    VolumetricLighting: B(S.volumetricLighting),
    ShinySurfaces: B(S.shinySurfaces),
    Coronas: B(S.coronas),
    HighDetailActors: B(S.highDetailActors),
  };
  // Config properties are looked up under the concrete class, so write both.
  setIniKeys(lines, '[Engine.Client]', client);
  setIniKeys(lines, '[NSDLDrv.NSDLClient]', client);
  // Sound effects go through Emscripten's OpenAL (Web Audio), which has no
  // EFX reverb and no HRTF extension.
  setIniKeys(lines, '[NOpenALDrv.NOpenALAudioSubsystem]', {
    UseReverb: 'False',
    UseHRTF: 'False',
    OutputRate: '44100',
  });
  setIniKeys(lines, '[NOpenGLESDrv.NOpenGLESRenderDevice]', {
    NoFiltering: B(!S.smoothTextures),
    DetailTextures: B(S.detailTextures),
    Overbright: B(S.overbright),
    AutoFOV: 'True',           // Hor+ field of view on widescreen
    SwapInterval: S.vsync ? 1 : 0,
  });
  return { w, h };
}

// Read natively by the patched driver (see patch_quality in patch_source.py).
export function publishQuality(module) {
  module.khgQuality = {
    aniso: Number(S.aniso) || 1,
    msaa: Boolean(S.msaa),
    // read every frame by the GL driver, so the sliders apply live
    // with real HDR output the highlight boost happens in the WebGPU pass instead
    hdr: { on: Boolean(S.hdr), strength: +S.hdrStrength, peak: hdrOutputActive() ? 0 : +S.hdrPeak, mid: +S.hdrMid, saturation: +S.hdrSaturation, shadow: +S.hdrShadow },
  };
}

// --- live application ------------------------------------------------------------

function applyDisplay() {
  if (!canvas) return;
  const { w, h } = { w: canvas.width || 1280, h: canvas.height || 720 };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let cw, ch;
  if (S.scaling === 'stretch') { cw = vw; ch = vh; }
  else {
    let k = Math.min(vw / w, vh / h);
    if (S.scaling === 'integer') {
      const dpr = window.devicePixelRatio || 1;
      const ik = Math.floor(k * dpr);
      k = ik >= 1 ? ik / dpr : k;
    }
    cw = Math.floor(w * k); ch = Math.floor(h * k);
  }
  canvas.style.width = `${cw}px`;
  canvas.style.height = `${ch}px`;
  canvas.style.maxWidth = 'none';
  canvas.style.maxHeight = 'none';
  canvas.style.imageRendering = S.pixelated ? 'pixelated' : 'auto';
}

function applyLive() {
  setMusicVolume(S.musicVolume);
  setMovieVolume(S.movieVolume);
  setMoviePrefs({ skipIntro: S.skipIntro, skipAll: S.skipAllMovies, anyKeySkips: S.anyKeySkips });
  if (fpsEl) fpsEl.style.display = S.showFps ? 'block' : 'none';
  applyDisplay();
  applyHdrOutput();
  applyInputSettings(S);
  if (mod) publishQuality(mod);
}

function applyHdrOutput() {
  if (!canvas) return;
  // headroom: how far above SDR white the brightest highlights may go (1x..4x)
  setHdrOutputParams({ headroom: 1 + 3 * S.hdrPeak * S.hdrStrength });
  if (S.hdr && !S.hdrForceSdr) enableHdrOutput(canvas); else disableHdrOutput();
  updateHdrStatus();
}

function updateHdrStatus() {
  const el = panelEl?.querySelector('.hdr-status');
  if (!el) return;
  el.textContent = !S.hdr ? 'off'
    : hdrOutputActive() ? 'HDR display: real HDR output active'
    : hdrOutputSupported() && !S.hdrForceSdr ? 'HDR display: starting…'
    : hdrDisplay() && !navigator.gpu ? 'HDR display, but no WebGPU: tone-mapped look'
    : S.hdrForceSdr && hdrOutputSupported() ? 'forced SDR: tone-mapped look'
    : 'SDR display: tone-mapped look';
}

export function engineExec(cmd) {
  if (!mod || !engineRunning || !mod.ccall) return false;
  try { return !!mod.ccall('khg_web_exec', 'number', ['string'], [cmd]); } catch { return false; }
}

// --- QoL: screenshots, fullscreen, FPS, pointer lock, pause on blur ---------------

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// The WebGL buffer is cleared once the frame is composited, so the capture has
// to happen inside the same main-loop iteration, right after the engine drew:
// Emscripten calls Module.postMainLoop after every iteration, and toBlob
// snapshots the canvas synchronously.
let shotPending = false;
function captureNow() {
  canvas.toBlob((blob) => {
    if (!blob) return toast('Screenshot failed');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `KHG-${stamp()}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Screenshot saved');
  }, 'image/png');
}
export function screenshot() {
  if (canvas) shotPending = true;
}
function hookMainLoop(module) {
  module.khgPostMainLoop = () => {
    if (shotPending) { shotPending = false; captureNow(); }
    hdrOutputFrame();
  };
}

export function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

let toastEl = null;
let toastTimer = 0;
export function toast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 1800);
}

function startFpsCounter() {
  let frames = 0;
  let last = performance.now();
  const tick = (t) => {
    frames++;
    if (t - last >= 500) {
      if (S.showFps && fpsEl) fpsEl.textContent = `${Math.round((frames * 1000) / (t - last))} fps · ${canvas.width}×${canvas.height}`;
      frames = 0; last = t;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

let pausedByBlur = false;
function onBlur() {
  if (!S.pauseOnBlur || !engineRunning || isMoviePlaying() || pausedByBlur) return;
  if (engineExec('pause')) pausedByBlur = true;
}
function onFocus() {
  if (!pausedByBlur) return;
  pausedByBlur = false;
  engineExec('pause');
}

// --- panel UI ---------------------------------------------------------------------

function row(label, control, hint = '') {
  const r = document.createElement('label');
  r.className = 'set-row';
  r.innerHTML = `<span>${label}${hint ? `<small>${hint}</small>` : ''}</span>`;
  r.appendChild(control);
  return r;
}

function bindControl(key, el, kind) {
  const read = () => (kind === 'bool' ? el.checked : kind === 'num' ? Number(el.value) : el.value);
  if (kind === 'bool') el.checked = S[key]; else el.value = String(S[key]);
  el.addEventListener('input', () => {
    S[key] = read();
    save();
    if (RESTART_KEYS.has(key) && engineRunning) { restartPending = true; updateRestartNote(); }
    applyLive();
    const out = el.parentElement.querySelector('output');
    if (out) out.textContent = fmt(key);
  });
  return el;
}

function fmt(key) {
  const v = S[key];
  if (key.endsWith('Volume')) return `${Math.round(v * 100)}%`;
  if (key === 'renderScale') return `${Math.round(v * 100)}%`;
  if (key === 'brightness') return v.toFixed(2);
  if (key === 'mouseSensitivity' || key === 'controllerLook' || key === 'controllerMove') return `${Number(v).toFixed(2)}×`;
  if (key === 'controllerDeadzone') return `${Math.round(v * 100)}%`;
  if (key === 'mouseClamp') return v > 0 ? `${Math.round(v)} px` : 'off';
  if (key.startsWith('hdr')) return `${Math.round(v * 100)}%`;
  return String(v);
}

function checkbox(key) {
  const i = document.createElement('input'); i.type = 'checkbox';
  return bindControl(key, i, 'bool');
}
function select(key, options, numeric = false) {
  const s = document.createElement('select');
  for (const [v, l] of options) { const o = document.createElement('option'); o.value = v; o.textContent = l; s.appendChild(o); }
  return bindControl(key, s, numeric ? 'num' : 'str');
}
function slider(key, min, max, step) {
  const wrap = document.createElement('span'); wrap.className = 'set-slider';
  const i = document.createElement('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step;
  const o = document.createElement('output');
  wrap.append(i, o);
  bindControl(key, i, 'num');
  o.textContent = fmt(key);
  return wrap;
}

function section(title) {
  const h = document.createElement('h2'); h.textContent = title; return h;
}

function updateRestartNote() {
  const n = panelEl?.querySelector('.set-restart');
  if (n) n.style.display = restartPending ? 'flex' : 'none';
}

function buildPanel() {
  panelEl = document.createElement('div');
  panelEl.id = 'settings';
  panelEl.setAttribute('role', 'dialog');
  panelEl.setAttribute('aria-label', 'Settings');
  const body = document.createElement('div');
  body.className = 'set-body';
  const R = ' (restart)';
  body.append(
    section('Video'),
    row('Render resolution', select('resolution', RESOLUTIONS), R),
    row('Render scale', slider('renderScale', 0.5, 2, 0.25), 'for "Match window"; above 100% = supersampling' + R),
    row('Anisotropic filtering', select('aniso', [[1, 'Off'], [2, '2×'], [4, '4×'], [8, '8×'], [16, '16×']], true), R),
    row('Anti-aliasing (MSAA)', checkbox('msaa'), R),
    row('Smooth textures', checkbox('smoothTextures'), 'off = crisp, software-renderer look' + R),
    row('Detail textures', checkbox('detailTextures'), R),
    row('Overbright lighting', checkbox('overbright'), R),
    row('High-detail actors', checkbox('highDetailActors'), R),
    row('Coronas', checkbox('coronas'), R),
    row('Shiny surfaces', checkbox('shinySurfaces'), R),
    row('Volumetric lighting', checkbox('volumetricLighting'), R),
    row('Curved surfaces', checkbox('curvedSurfaces'), R),
    row('Brightness', slider('brightness', 0.2, 1, 0.05), R),
    row('V-sync', checkbox('vsync'), R),
    section('HDR'),
    row('HDR', checkbox('hdr'), 'like RTX HDR: real HDR on an HDR display, tone-mapped look otherwise'),
    row('Mode', Object.assign(document.createElement('output'), { className: 'hdr-status' })),
    row('Strength', slider('hdrStrength', 0, 1, 0.05)),
    row('Highlight boost', slider('hdrPeak', 0, 1, 0.05)),
    row('Midtone lift', slider('hdrMid', 0, 1, 0.05)),
    row('Auto saturation', slider('hdrSaturation', 0, 0.5, 0.05)),
    row('Shadow detail', slider('hdrShadow', 0, 1, 0.05), 'recovers crushed blacks in dark areas; works with HDR on or off'),
    row('Force SDR look', checkbox('hdrForceSdr'), 'HDR display: skip real HDR output, use the tone-mapped look'),
    section('Display'),
    row('Scaling', select('scaling', [['fit', 'Fit (keep aspect)'], ['stretch', 'Stretch to window'], ['integer', 'Integer scale']])),
    row('Pixelated upscaling', checkbox('pixelated')),
    row('Show FPS', checkbox('showFps')),
    section('Audio'),
    row('Music volume', slider('musicVolume', 0, 1, 0.05)),
    row('Cutscene volume', slider('movieVolume', 0, 1, 0.05)),
    section('Cutscenes'),
    row('Skip the intro movie', checkbox('skipIntro')),
    row('Skip all cutscenes', checkbox('skipAllMovies')),
    row('Any key skips a cutscene', checkbox('anyKeySkips'), 'off = only Esc, Space, Enter or click'),
    section('Mouse'),
    row('Look sensitivity', slider('mouseSensitivity', 0.2, 3, 0.05), 'multiplied with the game\'s own mouse speed'),
    row('Invert Y', checkbox('mouseInvertY')),
    row('Raw input', checkbox('mouseRaw'), 'ask Chrome for unadjusted movement (no OS mouse acceleration)'),
    row('Spike clamp', slider('mouseClamp', 0, 600, 20), 'largest single movement accepted, in pixels; 0 = off'),
    section('Controller'),
    row('Controller support', checkbox('controllerEnabled'), 'Xbox, PlayStation and Nintendo pads, wired or bluetooth'),
    row('Button layout', select('controllerLayout', [
      ['xbox', 'Xbox (A bottom)'],
      ['playstation', 'PlayStation (Cross bottom)'],
      ['nintendo', 'Nintendo (A right, B bottom)'],
    ])),
    row('Move sensitivity', slider('controllerMove', 0.3, 3, 0.1)),
    row('Look sensitivity', slider('controllerLook', 0.3, 3, 0.1)),
    row('Deadzone', slider('controllerDeadzone', 0, 0.5, 0.01)),
    row('Invert Y', checkbox('controllerInvertY')),
    row('Rumble on damage', checkbox('controllerRumble')),
    row('Detected', Object.assign(document.createElement('span'), { className: 'pad-status' })),
    row('Raw input', Object.assign(document.createElement('span'), { className: 'pad-axes', textContent: 'press a button on the controller' }), 'move one stick at a time to see which axis it drives'),
    section('Controls & misc'),
    row('Capture mouse on click', checkbox('pointerLock')),
    row('Pause when the window loses focus', checkbox('pauseOnBlur')),
    row('Warn before closing the tab', checkbox('confirmLeave')),
  );
  const keys = document.createElement('p');
  keys.className = 'set-keys';
  keys.innerHTML = '<b>F1</b> settings · <b>F11</b> / <b>Alt+Enter</b> fullscreen · <b>F12</b> screenshot · <b>Esc</b> releases the mouse';
  const foot = document.createElement('div');
  foot.className = 'set-foot';
  foot.innerHTML = '<div class="set-restart" style="display:none"><span>Some changes apply after a restart.</span><button data-act="reload">Restart now</button></div>' +
    '<button data-act="reset">Reset to defaults</button><button data-act="close">Close</button>';
  foot.addEventListener('click', (e) => {
    const act = e.target?.dataset?.act;
    if (act === 'close') toggleSettings(false);
    if (act === 'reload') { window.__khgLeaveOk = true; location.reload(); }
    if (act === 'reset') {
      S = defaults(); save();
      panelEl.remove(); buildPanel(); toggleSettings(true);
      if (engineRunning) { restartPending = true; updateRestartNote(); }
      applyLive();
    }
  });
  const head = document.createElement('h1'); head.textContent = 'Settings';
  panelEl.append(head, body, keys, foot);
  panelEl.style.display = 'none';
  document.body.appendChild(panelEl);
}

let openedPause = false;
export function toggleSettings(force) {
  if (!panelEl) return;
  const open = force ?? panelEl.style.display === 'none';
  panelEl.style.display = open ? 'flex' : 'none';
  if (open) {
    refreshInputPanel();
    if (document.pointerLockElement) document.exitPointerLock();
    if (engineRunning && !isMoviePlaying() && !pausedByBlur && engineExec('pause')) openedPause = true;
  } else if (openedPause) {
    openedPause = false;
    engineExec('pause');
  }
}

// --- wiring -----------------------------------------------------------------------

export function initSettings(module, canvasEl) {
  mod = module;
  canvas = canvasEl;
  publishQuality(module);
  hookMainLoop(module);
  onHdrOutputChange(() => { publishQuality(module); updateHdrStatus(); });
  // follow the display: HDR toggled in Windows, window moved to another monitor
  try { matchMedia('(dynamic-range: high)').addEventListener('change', () => applyHdrOutput()); } catch {}
  buildPanel();

  fpsEl = document.createElement('div');
  fpsEl.id = 'fps';
  document.body.appendChild(fpsEl);
  toastEl = document.createElement('div');
  toastEl.id = 'toast';
  document.body.appendChild(toastEl);

  const gear = document.createElement('button');
  gear.id = 'gear';
  gear.title = 'Settings (F1)';
  gear.setAttribute('aria-label', 'Settings');
  gear.textContent = '⚙';
  gear.addEventListener('click', (e) => { e.stopPropagation(); toggleSettings(); });
  document.body.appendChild(gear);

  // Capture phase so these win over the engine's SDL key handling.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F1') { e.preventDefault(); e.stopImmediatePropagation(); toggleSettings(); return; }
    if (e.key === 'F11' || (e.key === 'Enter' && e.altKey)) { e.preventDefault(); e.stopImmediatePropagation(); toggleFullscreen(); return; }
    if (e.key === 'F12' && engineRunning) { e.preventDefault(); e.stopImmediatePropagation(); screenshot(); return; }
    if (e.key === 'Escape' && panelEl.style.display !== 'none') { e.preventDefault(); e.stopImmediatePropagation(); toggleSettings(false); }
  }, true);

  // Keep keystrokes typed into the panel away from the game.
  panelEl.addEventListener('keydown', (e) => e.stopPropagation());

  // (pointer lock on click is input.js's job: it skips menus and the title)
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('resize', applyDisplay);
  document.addEventListener('fullscreenchange', applyDisplay);
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', () => (document.hidden ? onBlur() : onFocus()));
  window.addEventListener('beforeunload', (e) => {
    if (S.confirmLeave && engineRunning && !window.__khgLeaveOk) { e.preventDefault(); e.returnValue = ''; }
  });

  startFpsCounter();
  applyLive();
}

export function markEngineRunning() {
  engineRunning = true;
  inputEngineRunning();
  applyDisplay();
  toast('F1 for settings · F11 fullscreen · F12 screenshot');
}
