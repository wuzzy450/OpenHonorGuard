// Music for the KHG web port.
//
// KHG's soundtrack is Red Book CD audio: the scripts set the local pawn's
// CdTrack (PlayerPawn.ClientSetMusic, advanced by the CDMusicTimer actor) and
// the retail engine played that track off the disc with mciSendCommand. There is
// no CD in a browser, so the engine reads CdTrack and calls khgSetMusic(track);
// this module plays the matching Ogg Vorbis file — the tracks the game's own
// disc ripping produced, kept in System/Music as Track02…Track08.
//
// 255 means "no track" (what the scripts use to stop the music).

const TRACK_COUNT = 20;

let mod = null;
let devMode = false;
let el = null;
let wanted = -1;      // track the game asked for
let paused = false;   // true while a cutscene owns the screen
let blobUrl = null;
let blocked = false;  // autoplay was refused; retry on the next user gesture
let silent = false;   // ?mute: keep the track going but make no sound
let musicVolume = 0.55;

export function setMusicVolume(v) { musicVolume = v; if (el) el.volume = v; }

function trackPath(track) {
  return `Track${String(track).padStart(2, '0')}.ogg`;
}

// The file comes from the mounted game folder when there is one (the shipping
// File System Access path), otherwise from the dev server's /gamedata route.
function resolveSource(track) {
  const name = trackPath(track);
  const memfs = `/khg/System/Music/${name}`;
  try {
    const bytes = mod.FS.readFile(memfs);
    if (bytes && bytes.length) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/ogg' }));
      return blobUrl;
    }
  } catch { /* not mounted; fall through to the dev server */ }
  return devMode ? `/gamedata/System/Music/${name}` : null;
}

function play() {
  if (!el || wanted < 2 || wanted >= TRACK_COUNT || paused) return;
  const src = resolveSource(wanted);
  if (!src) return;
  if (el.dataset.src !== src) {
    el.src = src;
    el.dataset.src = src;
  }
  const p = el.play();
  if (p && p.catch) {
    p.catch((err) => {
      // Browsers refuse audible autoplay until the page has been interacted
      // with. Remember that and start on the next key press or click.
      if (err && err.name === 'NotAllowedError') blocked = true;
    });
  } else {
    blocked = false;
  }
}

export function initMusic(module, options = {}) {
  mod = module;
  devMode = Boolean(options.devMode);
  silent = Boolean(options.muted);

  el = new Audio();
  el.loop = true;      // level music is a continuous bed
  el.volume = musicVolume;
  el.muted = silent;
  el.preload = 'auto';
  el.addEventListener('playing', () => { blocked = false; });

  module.khgSetMusic = (track) => {
    wanted = track;
    if (track < 2 || track >= TRACK_COUNT) {
      el.pause();
      return;
    }
    play();
  };

  const unblock = () => {
    if (blocked) play();
  };
  window.addEventListener('keydown', unblock);
  window.addEventListener('pointerdown', unblock);
}

// Called by the cutscene player: the movie has its own audio, and the retail
// game stops the music while a clip runs.
export function pauseMusic() {
  paused = true;
  if (el) el.pause();
}

export function resumeMusic() {
  paused = false;
  play();
}
