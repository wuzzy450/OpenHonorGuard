// Cutscene playback for the KHG web port.
//
// KHG asks the engine for its movies with
//   ConsoleCommand("playavi <file> <flag> <file> <flag> ...")
// (up to five file/flag pairs per command, "None" meaning "no clip"). The
// native handler added to NSDLViewport::Exec parses that and calls this module
// through Module.khgPlayMovies("FLAG:file;FLAG:file"), after setting the flag
// that stops the world ticking. When the last clip ends this calls
// Module._khg_web_movie_done() and the game resumes.
//
// Flags, taken from KHG's own scripts and the Android port's handler:
//   Y - briefing / comms message: play buildup.avi, composite the clip into the
//       assembled console frame's hex window, then play breakdn.avi
//   C - the same, continuing a frame that is already assembled
//   N, T, anything else - a plain full-screen clip
//
// The clips are the user's own, transcoded once by web/tools/transcode-movies.mjs
// into MP4 (H.264/AAC) because no browser can decode the retail AVI container.
// Missing clips are skipped, so the port still runs without the transcode step.

import { pauseMusic, resumeMusic } from './music.js';

const MOVIE_DIR = './movies/';
// Clips are drawn into an overlay canvas rather than a <video> element because
// the comms briefings need the frame and the content composited together.
const MAX_BACKING_WIDTH = 1920;

let mod = null;
// ?mute: play clips silently (used when testing so the machine stays quiet).
let silent = false;
// True when the browser refused audible autoplay for the clip that is playing,
// so the next key press or click enables the sound instead of skipping.
let blockedAudio = false;
let canvas = null;
let ctx = null;
let video = null;
let frame = null; // assembled console frame, with its window punched out
let finishCurrent = null;
let playing = false;
let volume = 1;
// Installed (OPFS) cutscenes: Map of lower-case .mp4 name -> object URL.
let movieMap = null;
export function setMovieSource(map) { movieMap = map; }
// Shell settings: { skipIntro, skipAll, anyKeySkips }
let prefs = { skipIntro: false, skipAll: false, anyKeySkips: true };

export function setMovieVolume(v) { volume = v; if (video) video.volume = v; }
export function setMoviePrefs(p) { prefs = { ...prefs, ...p }; }
export function isMoviePlaying() { return playing; }
// Skip the clip that is playing (gamepad); same rules as a key press.
let skipHandler = null;
export function skipMovie() { if (skipHandler) skipHandler(null); }

export function initMovies(module, options = {}) {
  mod = module;
  silent = Boolean(options.muted);
  module.khgPlayMovies = playSpec;

  canvas = document.createElement('canvas');
  canvas.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;background:#000;' +
    'display:none;z-index:10;';
  document.getElementById('shell').appendChild(canvas);
  ctx = canvas.getContext('2d', { alpha: false });

  video = document.createElement('video');
  video.playsInline = true;
  video.muted = silent;
  video.preload = 'auto';
  video.style.display = 'none';
  document.body.appendChild(video);

  // Any key or click skips the clip that is playing, exactly like pressing a
  // button on the original engine's movie player.
  const skip = (e) => {
    if (!playing) return;
    // With 'any key skips' off, only Esc / Space / Enter / click skip, so a stray
    // movement key held over from gameplay does not eat a briefing.
    if (!prefs.anyKeySkips && e && e.type === 'keydown' &&
        !['Escape', ' ', 'Enter'].includes(e.key)) return;
    // The first real gesture after a blocked audible autoplay turns the sound
    // back on for this clip instead of skipping it, so a silent session is one
    // key press away from sound.
    // (a gamepad press, e = null, is not a user gesture for audio: it just skips)
    if (blockedAudio && e) {
      blockedAudio = false;
      video.muted = silent;
      video.play().catch(() => { /* stays silent */ });
      return;
    }
    if (e && e.cancelable) e.preventDefault();
    if (finishCurrent) finishCurrent();
  };
  skipHandler = skip;
  window.addEventListener('keydown', skip, true);
  window.addEventListener('pointerdown', skip, true);
}

// --- drawing ---------------------------------------------------------------

function resize() {
  const w = Math.min(window.innerWidth, MAX_BACKING_WIDTH);
  const scale = w / window.innerWidth;
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(window.innerHeight * scale));
}

// Letterbox a source of `sw x sh` into the overlay, preserving its aspect.
function fitRect(sw, sh) {
  const s = Math.min(canvas.width / sw, canvas.height / sh);
  const w = Math.round(sw * s);
  const h = Math.round(sh * s);
  return { x: (canvas.width - w) >> 1, y: (canvas.height - h) >> 1, w, h };
}

function clear() {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function drawPlain(v) {
  const r = fitRect(v.videoWidth || 640, v.videoHeight || 480);
  clear();
  ctx.drawImage(v, r.x, r.y, r.w, r.h);
}

function drawFramed(v, overlay) {
  const r = fitRect(v.videoWidth || 640, v.videoHeight || 480);
  clear();
  ctx.drawImage(v, r.x, r.y, r.w, r.h);
  // The content clip and the assembled frame are the same size and pre-aligned,
  // so the frame goes on at exactly the same rect; its window is transparent.
  if (overlay) ctx.drawImage(overlay.canvas, r.x, r.y, r.w, r.h);
}

// --- the console frame -----------------------------------------------------

// Take the assembled frame from the buildup clip and punch its central hex
// window out of the alpha channel. The window is the flat dark area bounded by
// the bright gold ring, so it is found by flood-filling from the middle rather
// than by guessing the polygon (the Android port records that guessed constants
// never fit the irregular shape). This masks the *window*, never the character,
// so dark hair inside the clip is preserved.
function captureFrame() {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, w, h);

  const img = g.getImageData(0, 0, w, h);
  if (!punchWindow(img, w, h)) {
    // Flood fill was implausible (frame fully black, or the window covered
    // nearly everything): fall back to a measured flat-topped hexagon.
    g.globalCompositeOperation = 'destination-out';
    const cx = w / 2;
    const cy = h * 0.54;
    const rx = w * 0.31;
    const ry = h * 0.27;
    g.beginPath();
    g.moveTo(cx - rx, cy);
    g.lineTo(cx - rx * 0.5, cy - ry);
    g.lineTo(cx + rx * 0.5, cy - ry);
    g.lineTo(cx + rx, cy);
    g.lineTo(cx + rx * 0.5, cy + ry);
    g.lineTo(cx - rx * 0.5, cy + ry);
    g.closePath();
    g.fill();
    g.globalCompositeOperation = 'source-over';
  } else {
    g.putImageData(img, 0, 0);
  }
  return { canvas: c };
}

function punchWindow(img, w, h) {
  const d = img.data;
  const lum = (p) => 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
  const THRESHOLD = 48; // surround and window are near-black; the ring is bright

  // Try a few seeds; the frame's centre can be dark for different reasons.
  let best = null;
  let bestCount = 0;
  for (const [fx, fy] of [[0.5, 0.5], [0.5, 0.44], [0.5, 0.58]]) {
    const seen = new Uint8Array(w * h);
    const stack = [((h * fy) | 0) * w + ((w * fx) | 0)];
    let n = 0;
    while (stack.length) {
      const p = stack.pop();
      if (seen[p] || lum(p) > THRESHOLD) continue;
      seen[p] = 1;
      n++;
      const x = p % w;
      if (x > 0) stack.push(p - 1);
      if (x < w - 1) stack.push(p + 1);
      if (p >= w) stack.push(p - w);
      if (p + w < w * h) stack.push(p + w);
    }
    if (n > bestCount) {
      bestCount = n;
      best = seen;
    }
  }

  const fraction = bestCount / (w * h);
  if (!best || fraction < 0.02 || fraction > 0.85) return false;

  for (let p = 0; p < w * h; p++) if (best[p]) d[p * 4 + 3] = 0;
  return true;
}

// --- playback --------------------------------------------------------------

// Play one transcoded clip, drawing it every animation frame. Resolves false
// when the clip is missing or unplayable, so absent movies are a no-op.
function playFile(file, draw) {
  return new Promise((resolve) => {
    const mp4 = file.replace(/\.avi$/i, '.mp4');
    const src = (movieMap && movieMap.get(mp4.toLowerCase())) || `${MOVIE_DIR}${mp4}`;
    let settled = false;
    let loadTimer = 0;

    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(loadTimer);
      finishCurrent = null;
      video.onended = video.onerror = video.oncanplay = null;
      try { video.pause(); } catch { /* not started */ }
      resolve(ok);
    };
    finishCurrent = () => done(true);

    // A missing or undecodable clip would otherwise hang the game forever, so
    // give loading a bounded window and treat a stall as "no such movie".
    loadTimer = setTimeout(() => done(false), 15000);

    video.oncanplay = () => {
      clearTimeout(loadTimer);
      blockedAudio = false;
      const p = video.play();
      if (p && p.catch) {
        p.catch(() => {
          // Browsers refuse audible autoplay until the page itself has been
          // interacted with. With ?dev&auto there is no real click on Start, so
          // the intro starts muted: play it silently and let the first real key
          // press or click restore the sound (see skip()).
          video.muted = true;
          blockedAudio = true;
          video.play().catch(() => done(false));
        });
      }
    };
    video.onended = () => done(true);
    video.onerror = () => done(false);

    const loop = () => {
      if (settled) return;
      if (video.readyState >= 2) draw(video);
      requestAnimationFrame(loop);
    };

    video.src = src;
    video.muted = silent;
    video.load();
    requestAnimationFrame(loop);
  });
}

// Show the last picture of the clip in `video` (no-op if it already ended).
function seekToEnd() {
  return new Promise((resolve) => {
    const d = video.duration;
    if (!isFinite(d) || !d || video.currentTime >= d - 0.1) { resolve(); return; }
    const t = setTimeout(finish, 2000);
    function finish() { clearTimeout(t); video.onseeked = null; resolve(); }
    video.onseeked = finish;
    video.currentTime = Math.max(0, d - 0.04);
  });
}

// Kept requests, in the order the engine asked for them.
const queue = [];
let pumping = false;

// spec: "Y:brief0102.avi;N:None;..." as built by the engine's playavi handler.
//
// Every request is played: the engine pauses the world for each one and waits
// for exactly one khg_web_movie_done() when the last clip ends. Dropping a
// request would leave the world paused for good, which looks exactly like the
// game hanging on the loading screen after a level change or a death.
function playSpec(spec) {
  if (!spec) return;
  queue.push(spec);
  if (!pumping) pump();
}

async function pump() {
  pumping = true;
  while (queue.length) await playOne(queue.shift());
  pumping = false;
  if (mod && mod._khg_web_movie_done) mod._khg_web_movie_done();
}

async function playOne(spec) {
  playing = true;
  frame = null;
  resize();
  canvas.style.display = 'block';
  canvas.focus?.();
  pauseMusic(); // the clip has its own audio; the bed stops while it runs

  try {
    for (const item of spec.split(';')) {
      const m = /^([A-Za-z]?):(.*)$/.exec(item.trim());
      if (!m) continue;
      const flag = (m[1] || 'N').toUpperCase();
      const file = m[2];
      if (!file || /^none$/i.test(file)) continue;
      if (prefs.skipAll || (prefs.skipIntro && /^intro\.avi$/i.test(file))) continue;

      const framed = flag === 'Y' || flag === 'C';
      if (flag === 'Y') {
        const ok = await playFile('buildup.avi', drawPlain);
        // Skipping the buildup stops it half-assembled; the frame is taken
        // from its last picture, so jump there first.
        if (ok) await seekToEnd();
        frame = ok ? captureFrame() : null;
      }

      await playFile(file, (v) => (framed ? drawFramed(v, frame) : drawPlain(v)));

      if (flag === 'Y') {
        await playFile('breakdn.avi', drawPlain);
        frame = null;
      }
      // 'C' keeps the frame for the next clip in the same command.
    }
  } catch (err) {
    console.warn('khg: cutscene playback failed:', err);
  } finally {
    canvas.style.display = 'none';
    clear();
    playing = false;
    frame = null;
    resumeMusic();
  }
}
