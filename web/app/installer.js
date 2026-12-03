// One-step install from the player's own discs.
//
// Input: any mix of disc images the player drops in — .iso, .zip (of a
// CUE/BIN rip), loose .cue/.bin — plus optional music files (TrackNN.ogg/mp3/
// flac/wav). Output, written to the browser's private storage (OPFS) so the
// discs are only needed once:
//
//   base/   game files from Disc 1's InstallShield cabinet (data1.cab)
//   patch/  the 1.1 patch cabinet (Disc 1, Patch/data1.cab, MicroProse Classics pressing)
//   mod/    KHG Restored (bundled; its licence allows redistribution with credit)
//   movies/ every cutscene, transcoded Indeo 5 -> H.264/AAC with ffmpeg.wasm
//   music/  CD-audio tracks (TrackNN.ogg) from a CUE/BIN rip or music files
//   ini/    Khg.ini built from the patched Default.ini + KHG Restored settings
//   install.json  what was found, for the boot path and the status screen
//
// What each kind of rip contains (verified against the US release):
//   Disc 1 ISO (Classics)  game cabinet + 1.1 patch + intro.avi      (no audio)
//   Disc 1 ZIP (original)  game cabinet + intro.avi                  (no patch, no audio)
//   Disc 2 ISO             35 cutscenes                              (NO MUSIC: an ISO cannot hold CD audio)
//   Disc 2 ZIP (CUE/BIN)   35 cutscenes + 7 music tracks (Track 2-8)

import { IsoSource } from './sources.js';
import { IsCab } from './iscab.js';
import { patchCabFromExe } from './mscab.js';

const GAME_EXT = /\.(u|int|ini|unr|utx|uax|umx)$/i;
const MUSIC_EXT = /\.(ogg|mp3|flac|wav|m4a|opus)$/i;

export function dirFor(name) {
  if (/\.unr$/i.test(name)) return 'Maps';
  if (/\.utx$/i.test(name)) return 'Textures';
  if (/\.uax$/i.test(name)) return 'Sounds';
  if (/\.umx$/i.test(name)) return 'Music';
  return 'System';
}

// ------------------------------------------------------------- storage ------

async function root() { return navigator.storage.getDirectory(); }

async function dirHandle(path, create = true) {
  let d = await root();
  for (const part of ['khg', ...path.split('/').filter(Boolean)]) d = await d.getDirectoryHandle(part, { create });
  return d;
}

async function writeFile(dir, name, bytes) {
  const d = await dirHandle(dir);
  const f = await d.getFileHandle(name, { create: true });
  const w = await f.createWritable();
  await w.write(bytes);
  await w.close();
}

async function exists(dir, name) {
  try { await (await dirHandle(dir, false)).getFileHandle(name); return true; } catch { return false; }
}

export async function listDir(dir) {
  try {
    const d = await dirHandle(dir, false);
    const out = [];
    for await (const [name, h] of d.entries()) if (h.kind === 'file') out.push({ name, file: () => h.getFile() });
    return out;
  } catch { return []; }
}

export async function readManifest() {
  try {
    const d = await dirHandle('', false);
    const f = await (await d.getFileHandle('install.json')).getFile();
    return JSON.parse(await f.text());
  } catch { return null; }
}

export async function wipeInstall() {
  try { await (await root()).removeEntry('khg', { recursive: true }); } catch { /* none */ }
}

// ---------------------------------------------------- blob-backed zip ------
// Zips of disc rips are 0.3–0.7 GB; read the directory and one member at a
// time from the File instead of loading the archive into memory.

class BlobZip {
  constructor(blob) { this.blob = blob; this.entries = []; }
  async open() {
    const tailLen = Math.min(this.blob.size, 65558);
    const tail = new Uint8Array(await this.blob.slice(this.blob.size - tailLen).arrayBuffer());
    const tv = new DataView(tail.buffer);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a ZIP file');
    let count = tv.getUint16(eocd + 10, true);
    let cdSize = tv.getUint32(eocd + 12, true);
    let cdOff = tv.getUint32(eocd + 16, true);
    // ZIP64 (archives over 4 GB / members over 4 GB) — locate the zip64 EOCD.
    if (cdOff === 0xffffffff || count === 0xffff) {
      const loc = eocd - 20;
      const z64 = Number(tv.getBigUint64(loc + 8, true));
      const h = new DataView(await this.blob.slice(z64, z64 + 56).arrayBuffer());
      count = Number(h.getBigUint64(32, true));
      cdSize = Number(h.getBigUint64(40, true));
      cdOff = Number(h.getBigUint64(48, true));
    }
    const cd = new Uint8Array(await this.blob.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const v = new DataView(cd.buffer);
    let p = 0;
    for (let i = 0; i < count && p + 46 <= cd.length; i++) {
      const method = v.getUint16(p + 10, true);
      let csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
      const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
      let local = v.getUint32(p + 42, true);
      const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nl));
      // zip64 extra field
      let x = p + 46 + nl;
      const xend = x + xl;
      while (x + 4 <= xend) {
        const id = v.getUint16(x, true), len = v.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (size === 0xffffffff) { size = Number(v.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(v.getBigUint64(q, true)); q += 8; }
          if (local === 0xffffffff) { local = Number(v.getBigUint64(q, true)); }
        }
        x += 4 + len;
      }
      if (!name.endsWith('/')) this.entries.push({ path: name, method, csize, size, local });
      p += 46 + nl + xl + cl;
    }
    return this;
  }
  list() { return this.entries.map((e) => ({ path: e.path, size: e.size })); }
  async bytes_(path) {
    const e = this.entries.find((x) => x.path.toLowerCase() === path.toLowerCase());
    if (!e) throw new Error(`zip: no ${path}`);
    const h = new DataView(await this.blob.slice(e.local, e.local + 30).arrayBuffer());
    const start = e.local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    const raw = this.blob.slice(start, start + e.csize);
    if (e.method === 0) return new Uint8Array(await raw.arrayBuffer());
    if (e.method !== 8) throw new Error(`zip: compression method ${e.method} not supported`);
    const out = new Uint8Array(e.size);
    let n = 0;
    const reader = raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out.set(value, n); n += value.length;
    }
    return out;
  }
}

// ------------------------------------------------------------ cue sheets ------

const SECTOR = 2352;

function parseCue(text) {
  const files = [];
  let cur = null, track = null;
  for (const line of text.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^\s*FILE\s+"(.+)"\s+(\S+)/i))) { cur = { name: m[1], tracks: [] }; files.push(cur); }
    else if ((m = line.match(/^\s*TRACK\s+(\d+)\s+(\S+)/i)) && cur) { track = { n: +m[1], type: m[2].toUpperCase(), index: {} }; cur.tracks.push(track); }
    else if ((m = line.match(/^\s*INDEX\s+(\d+)\s+(\d+):(\d+):(\d+)/i)) && track) {
      track.index[+m[1]] = (+m[2] * 60 + +m[3]) * 75 + +m[4];
    }
  }
  return files;
}

function wav(pcm) {
  const h = new ArrayBuffer(44), v = new DataView(h);
  const s = (o, t) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); s(8, 'WAVE'); s(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, 44100, true); v.setUint32(28, 176400, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  s(36, 'data'); v.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length); out.set(new Uint8Array(h)); out.set(pcm, 44);
  return out;
}

// ---------------------------------------------------------------- ffmpeg ------

let ffmpeg = null;
async function getFfmpeg() {
  if (ffmpeg) return ffmpeg;
  const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
  ffmpeg = new FFmpeg();
  await ffmpeg.load({
    coreURL: new URL('./vendor/ffmpeg-core/ffmpeg-core.js', import.meta.url).href,
    wasmURL: new URL('./vendor/ffmpeg-core/ffmpeg-core.wasm', import.meta.url).href,
  });
  return ffmpeg;
}

async function transcode(input, inName, outName, args, onProgress) {
  const ff = await getFfmpeg();
  const prog = ({ progress }) => onProgress?.(Math.max(0, Math.min(1, progress)));
  ff.on('progress', prog);
  try {
    await ff.writeFile(inName, input);
    const rc = await ff.exec(['-y', '-i', inName, ...args, outName]);
    if (rc !== 0) throw new Error(`ffmpeg exited ${rc}`);
    return await ff.readFile(outName);
  } finally {
    ff.off('progress', prog);
    try { await ff.deleteFile(inName); } catch { /* */ }
    try { await ff.deleteFile(outName); } catch { /* */ }
  }
}

const VIDEO_ARGS = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];
const MUSIC_ARGS = ['-vn', '-c:a', 'libvorbis', '-q:a', '6'];

// --------------------------------------------------------------- ini -------

function setIni(lines, section, key, value, onlyIfMissing = false) {
  const head = `[${section}]`.toLowerCase();
  let at = lines.findIndex((l) => l.trim().toLowerCase() === head);
  if (at < 0) { lines.push('', `[${section}]`, `${key}=${value}`); return; }
  let end = lines.findIndex((l, i) => i > at && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  const re = new RegExp(`^\\s*${key.replace(/[[\]]/g, '\\$&')}\\s*=`, 'i');
  const i = lines.findIndex((l, n) => n > at && n < end && re.test(l));
  if (i >= 0) { if (!onlyIfMissing) lines[i] = `${key}=${value}`; }
  else lines.splice(end, 0, `${key}=${value}`);
}

// KHG Restored's own installer (KHGRestored-Setup.ps1), plus modern defaults:
// WASD movement and a bigger cache. The player name stays the game's default.
export function buildIni(defaultIni, withMod) {
  const L = defaultIni.split(/\r?\n/);
  if (withMod) {
    setIni(L, 'Engine.Engine', 'DefaultGame', 'KHGRestored.RestoredSinglePlayer');
    setIni(L, 'Engine.Engine', 'DefaultServerGame', 'KHGRestored.RestoredDeathMatch');
    setIni(L, 'Klingons.KlingonMenuServer', 'GameType', 'KHGRestored.RestoredDeathMatch');
    setIni(L, 'Klingons.KlingonMenuServer', 'Games[0]', 'KHGRestored.RestoredDeathMatch');
    setIni(L, 'Klingons.KlingonMenuServer', 'Games[1]', 'KHGRestored.RestoredTeamGame');
    setIni(L, 'Klingons.KlingonMenuServer', 'Games[2]', 'KHGRestored.RestoredCoopGame');
    setIni(L, 'Engine.GameEngine', 'ServerPackages[3]', 'KHGRestored');
    setIni(L, 'Klingons.KlingonMenuMesh', 'NumPlayerClasses', '3');
    setIni(L, 'Klingons.KlingonMenuSinglePlayer', 'NumPlayerClasses', '3');
    setIni(L, 'Klingons.KlingonMenuSinglePlayer', 'SinglePlayerMesh[2]', '1');
    const h = 'KHGRestored.KHGRestoreHelper';
    for (const [k, v] of [['BatlethThrowDamage', '60.000000'], ['SpinClawDamage', '50.000000'], ['SithHarAltDamage', '75.000000'],
      ['RifleDamage', '8.000000'], ['ParticleCannonCap', '0.000000'], ['bSinglePlayerSlowWalk', 'False'], ['bAmmoCanExplode', 'False'],
      ['TurretPause', '1.000000'], ['TurretRefireRate', '0.300000'], ['TurretShotSpeed', '800.000000'], ['TurretVision', '0.000000'],
      ['bTurretLeadTarget', 'False']]) setIni(L, h, k, v, true);
    for (const [k, v] of [['StartHealth', '150'], ['ModelDrop', '20.000000'], ['CorpseDrop', '32.000000'], ['CollRadius', '34.000000'], ['CollHeight', '44.000000']])
      setIni(L, 'KHGRestored.ChalnothBeast', k, v, true);
    setIni(L, 'KHGRestored.RestoredSinglePlayer', 'EnemyExplosionScale', '0.500000', true);
    setIni(L, 'KHGRestored.RestoredCoopGame', 'EnemyExplosionScale', '0.500000', true);
    setIni(L, 'KHGRestored.RestoredDeathMatch', 'ExplosionScale', '0.500000', true);
    setIni(L, 'KHGRestored.RestoredTeamGame', 'ExplosionScale', '0.500000', true);
  }
  setIni(L, 'Engine.GameEngine', 'CacheSizeMegs', '64');
  for (const [k, v] of [['W', 'MoveForward'], ['S', 'MoveBackward'], ['A', 'StrafeLeft'], ['D', 'StrafeRight']]) setIni(L, 'Engine.Input', k, v);
  return L.join('\r\n');
}

// --------------------------------------------------------------- install -------

/**
 * @param {File[]} files   whatever the player dropped
 * @param {(msg:string, frac?:number)=>void} report
 */
export async function install(files, report) {
  try { await navigator.storage.persist?.(); } catch { /* best effort */ }
  const have = { base: false, patch: false, intro: false, movies: new Set(), music: new Set(), sources: [] };
  const prev = await readManifest();
  if (prev) { have.base = prev.base; have.patch = prev.patch; prev.movies?.forEach((m) => have.movies.add(m)); prev.music?.forEach((m) => have.music.add(m)); }

  // Loose .cue/.bin pairs are grouped by the cue.
  const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]));
  const used = new Set();

  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (used.has(lower)) continue;
    try {
      if (/\.iso$/i.test(lower)) {
        report(`reading ${f.name} (${mb(f.size)})…`);
        const iso = await IsoSource.open(new Uint8Array(await f.arrayBuffer()), f.name);
        await fromDataTrack(iso, f.name, have, report);
      } else if (/\.zip$/i.test(lower)) {
        report(`opening ${f.name} (${mb(f.size)})…`);
        const zip = await new BlobZip(f).open();
        await fromContainer(zip, f.name, have, report);
      } else if (/\.cue$/i.test(lower)) {
        const cue = await f.text();
        const loose = { list: () => [...byName.values()].map((x) => ({ path: x.name, size: x.size })), bytes_: async (p) => new Uint8Array(await byName.get(p.toLowerCase()).arrayBuffer()) };
        for (const e of parseCue(cue)) used.add(e.name.toLowerCase());
        await fromCue(loose, cue, '', f.name, have, report);
      } else if (/\.exe$/i.test(lower)) {
        // The standalone 1.1 patch download (khg_v11.exe), a self-extracting installer.
        report(`looking inside ${f.name}…`);
        const b = new Uint8Array(await f.arrayBuffer());
        if (!(await patchExe(b, f.name, have, report)) && findSig(b, [0x50, 0x4b, 0x05, 0x06]) >= 0) {
          await fromContainer(await new BlobZip(f).open(), f.name, have, report);
        }
      } else if (MUSIC_EXT.test(lower)) {
        await musicFile(new Uint8Array(await f.arrayBuffer()), f.name, have, report);
      } else if (!/\.bin$/i.test(lower)) {
        report(`skipping ${f.name}: not a disc image, ZIP or music file`);
      }
    } catch (err) {
      report(`could not read ${f.name}: ${err.message ?? err}`, undefined, true);
    }
  }

  if (!have.base) throw new Error('No game data found. Disc 1 (the install disc, which holds data1.cab) is required — as an ISO, a ZIP, or a CUE/BIN rip.');

  report('installing KHG Restored…');
  let modOk = false;
  try {
    for (const n of ['KHGRestored.u', 'KHGRestored.int']) {
      const r = await fetch(new URL(`./mod/${n}`, import.meta.url));
      if (!r.ok) throw new Error(`${n}: HTTP ${r.status}`);
      await writeFile('mod', n, new Uint8Array(await r.arrayBuffer()));
    }
    modOk = true;
  } catch (err) { report(`KHG Restored not installed: ${err.message}`, undefined, true); }

  report('configuring…');
  const src = have.patch && await exists('patch', 'default.ini') ? 'patch' : 'base';
  const def = await (await (await (await dirHandle(src)).getFileHandle((await listDir(src)).find((x) => /^default\.ini$/i.test(x.name)).name)).getFile()).text();
  await writeFile('ini', 'Khg.ini', new TextEncoder().encode(buildIni(def, modOk)));

  const manifest = {
    version: 1, date: new Date().toISOString(), base: have.base, patch: have.patch, mod: modOk,
    movies: [...have.movies], music: [...have.music].sort(), sources: have.sources,
  };
  await writeFile('', 'install.json', new TextEncoder().encode(JSON.stringify(manifest, null, 1)));
  return manifest;
}

function findSig(b, sig) {
  outer: for (let i = 0; i + sig.length <= b.length; i++) {
    for (let k = 0; k < sig.length; k++) if (b[i + k] !== sig[k]) continue outer;
    return i;
  }
  return -1;
}

function mb(n) { return `${Math.round(n / 1048576)} MB`; }

async function fromContainer(src, label, have, report) {
  const list = src.list();
  const cue = list.find((e) => /\.cue$/i.test(e.path));
  if (cue) {
    const text = new TextDecoder().decode(await src.bytes_(cue.path));
    const dir = cue.path.includes('/') ? cue.path.slice(0, cue.path.lastIndexOf('/') + 1) : '';
    return fromCue(src, text, dir, label, have, report);
  }
  const iso = list.find((e) => /\.iso$/i.test(e.path));
  if (iso) return fromDataTrack(await IsoSource.open(await src.bytes_(iso.path), iso.path), label, have, report);
  for (const e of list) if (MUSIC_EXT.test(e.path)) await musicFile(await src.bytes_(e.path), e.path, have, report);
  // A zipped patch download (e.g. the v1.1 patch zip holding khg_v11.exe).
  for (const e of list) if (/\.exe$/i.test(e.path)) await patchExe(await src.bytes_(e.path), e.path, have, report);
  // An already-extracted install zipped up: treat members as files.
  if (list.some((e) => /data1\.cab$/i.test(e.path) || /avi$/i.test(e.path))) await fromDataTrack(src, label, have, report);
}

// The 1.1 patch .exe: an embedded InstallShield cabinet, or (khg_v11.exe) an
// MS cabinet wrapping one. Returns false when the .exe holds neither.
async function patchExe(b, label, have, report) {
  let cab = null;
  const at = findSig(b, [0x49, 0x53, 0x63, 0x28]);
  if (at >= 0) cab = b.subarray(at);
  else cab = patchCabFromExe(b);
  if (!cab) { report(`${label}: no patch data found inside`, undefined, true); return false; }
  if (!have.patch) {
    report('applying patch 1.1…');
    await extractCab(cab, 'patch', report);
    have.patch = true;
  }
  have.sources.push({ name: label.split('/').pop(), found: ['patch 1.1'] });
  return true;
}

async function fromCue(src, text, dir, label, have, report) {
  const findBin = (name) => src.list().find((e) => e.path.toLowerCase() === (dir + name).toLowerCase() || e.path.toLowerCase().endsWith('/' + name.toLowerCase()) || e.path.toLowerCase() === name.toLowerCase());
  for (const file of parseCue(text)) {
    const entry = findBin(file.name);
    if (!entry) { report(`${label}: ${file.name} is missing`, undefined, true); continue; }
    report(`reading ${file.name.replace(/^.*\(/, '(')} (${mb(entry.size)})…`);
    let bytes = await src.bytes_(entry.path);
    const total = Math.floor(bytes.length / SECTOR);
    for (let t = 0; t < file.tracks.length; t++) {
      const tr = file.tracks[t];
      const start = tr.index[1] ?? tr.index[0] ?? 0;
      const next = file.tracks[t + 1];
      const end = next ? (next.index[0] ?? next.index[1]) : total;
      if (tr.type === 'AUDIO') {
        const name = `Track${String(tr.n).padStart(2, '0')}`;
        if (have.music.has(`${name}.ogg`)) continue;
        report(`encoding music ${name}…`);
        const pcm = bytes.subarray(start * SECTOR, end * SECTOR);
        const ogg = await transcode(wav(pcm), 'in.wav', 'out.ogg', MUSIC_ARGS);
        await writeFile('music', `${name}.ogg`, ogg);
        have.music.add(`${name}.ogg`);
      } else if (t === 0) {
        try { await fromDataTrack(await IsoSource.open(bytes, file.name), label, have, report); }
        catch (err) { report(`${file.name}: no readable data track (${err.message})`, undefined, true); }
      }
    }
    bytes = null;
  }
}

async function fromDataTrack(src, label, have, report) {
  const list = src.list();
  const find = (re) => list.find((e) => re.test(e.path));
  let found = [];
  const cab = find(/^(?:[^/]*\/)?data1\.cab$/i);
  if (cab && !/patch\//i.test(cab.path)) {
    if (!have.base) {
      report('extracting game data from Disc 1 (136 MB)…');
      await extractCab(await src.bytes_(cab.path), 'base', report);
      have.base = true;
    }
    found.push('game data');
  }
  const patch = find(/(^|\/)patch\/data1\.cab$/i);
  if (patch) {
    if (!have.patch) {
      report('applying patch 1.1…');
      await extractCab(await src.bytes_(patch.path), 'patch', report);
      have.patch = true;
    }
    found.push('patch 1.1');
  }
  const avis = list.filter((e) => /\.avi$/i.test(e.path) && !/buffer\.avi$/i.test(e.path));
  let i = 0;
  // the intro first, so it is ready even if the player stops halfway
  avis.sort((a, b) => (/intro\.avi$/i.test(b.path) ? 1 : 0) - (/intro\.avi$/i.test(a.path) ? 1 : 0));
  for (const e of avis) {
    i++;
    const name = e.path.split('/').pop().toLowerCase().replace(/\.avi$/, '.mp4');
    if (have.movies.has(name)) continue;
    const base = `converting cutscene ${i}/${avis.length}: ${e.path.split('/').pop()}`;
    report(base + '…', 0);
    const mp4 = await transcode(await src.bytes_(e.path), 'in.avi', 'out.mp4', VIDEO_ARGS, (p) => report(`${base} — ${Math.round(p * 100)}%`, p));
    await writeFile('movies', name, mp4);
    have.movies.add(name);
  }
  if (avis.length) found.push(`${avis.length} cutscene${avis.length > 1 ? 's' : ''}`);
  for (const e of list) if (MUSIC_EXT.test(e.path) && /track\d+/i.test(e.path)) await musicFile(await src.bytes_(e.path), e.path, have, report);
  have.sources.push({ name: label, found });
  report(`${label}: ${found.length ? found.join(', ') : 'nothing the game uses'}`);
}

async function extractCab(bytes, dir, report) {
  const cab = new IsCab(bytes);
  const files = cab.files.filter((f) => GAME_EXT.test(f.name));
  let done = 0;
  for (const f of files) {
    await writeFile(dir, f.name, cab.extract(f));
    if (++done % 10 === 0) report(`  ${done}/${files.length} files`, done / files.length);
  }
}

async function musicFile(bytes, path, have, report) {
  const m = path.split('/').pop().match(/track\s*0*(\d+)/i);
  if (!m) { report(`skipping ${path}: music files must be named TrackNN (Track02 … Track08)`); return; }
  const name = `Track${m[1].padStart(2, '0')}.ogg`;
  report(`adding music ${name}…`);
  const ogg = /\.ogg$/i.test(path) ? bytes : await transcode(bytes, 'in' + path.slice(path.lastIndexOf('.')), 'out.ogg', MUSIC_ARGS);
  await writeFile('music', name, ogg);
  have.music.add(name);
}

// ------------------------------------------------------------ mounting -------

/** Copy the installed files into the engine's filesystem at /khg. */
export async function mountInstall(FS, report) {
  const mk = (p) => { try { FS.mkdir(p); } catch { /* exists */ } };
  mk('/khg');
  for (const d of ['System', 'Maps', 'Textures', 'Sounds', 'Music', 'Save', 'System/Music']) mk(`/khg/${d}`);
  let n = 0;
  for (const layer of ['base', 'patch', 'mod']) {
    for (const e of await listDir(layer)) {
      const bytes = new Uint8Array(await (await e.file()).arrayBuffer());
      // case-insensitive overwrite: remove any same-name file with other case
      const dir = `/khg/${dirFor(e.name)}`;
      for (const x of FS.readdir(dir)) if (x.toLowerCase() === e.name.toLowerCase() && x !== e.name) FS.unlink(`${dir}/${x}`);
      FS.writeFile(`${dir}/${e.name}`, bytes);
      n++;
    }
    report?.(`mounted ${layer}`);
  }
  for (const e of await listDir('music')) FS.writeFile(`/khg/System/Music/${e.name}`, new Uint8Array(await (await e.file()).arrayBuffer()));
  // Player state (ini, saves) is kept separately so reinstalling keeps it.
  const saved = await listDir('state');
  const ini = saved.find((e) => e.name === 'Khg.ini') ?? (await listDir('ini')).find((e) => e.name === 'Khg.ini');
  if (ini) FS.writeFile('/khg/System/Khg.ini', new Uint8Array(await (await ini.file()).arrayBuffer()));
  for (const e of await listDir('state/Save')) FS.writeFile(`/khg/Save/${e.name}`, new Uint8Array(await (await e.file()).arrayBuffer()));
  return n;
}

/** Object URLs for the transcoded cutscenes, keyed by lower-case .mp4 name. */
export async function movieUrls() {
  const map = new Map();
  for (const e of await listDir('movies')) map.set(e.name.toLowerCase(), URL.createObjectURL(await e.file()));
  return map;
}

/** Persist the player's ini and savegames back to storage. */
export async function saveState(FS) {
  try {
    await writeFile('state', 'Khg.ini', FS.readFile('/khg/System/Khg.ini'));
    for (const n of FS.readdir('/khg/Save')) {
      if (n === '.' || n === '..') continue;
      await writeFile('state/Save', n, FS.readFile(`/khg/Save/${n}`));
    }
  } catch { /* engine not running yet */ }
}
