// Shell input layer for the KHG web port: pointer look and gamepads.
//
// The engine's SDL viewport still owns the keyboard and the raw mouse events.
// This module adds what a browser needs on top:
//
//   * pointer lock that asks Chrome for *unadjusted* movement (no OS mouse
//     acceleration), and that survives menus, focus loss and re-locks;
//   * mouse shaping the engine reads through Module.khgInput (sensitivity,
//     invert Y, spike clamp) - see patch_web_input in native/patch_source.py;
//   * gamepads of any brand (Xbox, PlayStation, Nintendo Switch/Pro/Joy-Con,
//     generic HID) in any of the three face-button layouts, driven into the
//     engine's Joy* inputs through the khg_web_input_* bridge. SDL's own
//     gamepad path is switched off in the wasm build, so nothing arrives
//     twice, and the layout/rumble/curve work stays here where the settings
//     live.

import { isMoviePlaying, skipMovie } from './movies.js';

// Engine input keys (EInputKey in Engine/Inc/EngineClasses.h). The Joy* ones
// are the retail bindings in System/Khg.ini (main.js bindLookAxis adds JoyR
// where an install built from Default.ini left it empty).
const K = {
  joy1: 200, // Jump
  joy2: 201, // Duck
  joy3: 202, // ReloadWeapon
  joy4: 203, // NextWeapon
  joy5: 204, // AltFire
  joy6: 205, // Fire
  joy7: 206, // InventoryActivate
  joy8: 207, // ShowMenu
  joy9: 208, // Walking
  joy10: 209, // CenterView
  joy11: 210, // InventoryPrevious
  joy13: 212, // InventoryNext
  joyX: 224, // Axis aStrafe  (left stick X)
  joyY: 225, // Axis aBaseY   (left stick Y)
  joyR: 227, // Axis aLookUp  (right stick Y, ini speed is negative)
  joyU: 232, // Axis aTurn    (right stick X)
  povUp: 240,
  povDown: 241,
  povLeft: 242,
  povRight: 243,
  // Mouse keys, for the triggers and bumpers.
  leftMouse: 1,
  rightMouse: 2,
  wheelUp: 236,   // PrevWeapon
  wheelDown: 237, // NextWeapon
  // Menu navigation (the same keys the retail menus already understand).
  enter: 13,
  escape: 27,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
};

// Chrome normalises a *standard* gamepad by position: 0 = bottom face button,
// 1 = right, 2 = left, 3 = top. Xbox and PlayStation put A/Cross at the bottom,
// so their layouts are positional. Nintendo puts B at the bottom and A on the
// right (X top, Y left), so "Nintendo layout" means: "A" is the right button.
const LAYOUT_FACE = {
  xbox: { a: 0, b: 1, x: 2, y: 3 },
  playstation: { a: 0, b: 1, x: 2, y: 3 },
  nintendo: { a: 1, b: 0, x: 3, y: 2 },
};

// How far a full stick push moves the engine's axes per second. The retail
// SDL driver sent ScaleXYZ (100) * 60 * dt * value, i.e. 6000 per second.
const STICK_BASE = 6000;
// The right stick turns slower than the left stick moves: at the full retail
// rate a small push spun the camera too fast. 1.00x look = 60% of STICK_BASE.
const LOOK_BASE = STICK_BASE * 0.6;

const PAD_LABEL = { xbox: 'Xbox', playstation: 'PlayStation', nintendo: 'Nintendo' };

import { createOsk } from './osk.js';

let mod = null;
let osk = null;
/** console is in MenuTyping (a menu text field is being edited) */
let typing = false;
/** last time a pad button was pressed (the overlay is only for pad players) */
let lastPadPress = -1e9;
let canvas = null;
let S = null;
let engineRunning = false;
let menuOpen = false;
let lockHint = null;
/** set while a click is being spent on acquiring the pointer lock */
let swallowClickUntil = 0;
/** when the last lock attempt failed; clicks are not swallowed again until it clears */
let lockFailedAt = -1e9;

// --- engine bridge ---------------------------------------------------------

function canBridge() {
  return Boolean(mod && mod._khg_web_input_button);
}

function engineButton(key, down) {
  if (canBridge()) mod._khg_web_input_button(key, down ? 1 : 0);
}

function engineAxis(key, value) {
  if (canBridge()) mod._khg_web_input_axis(key, value);
}

function engineReleaseAll() {
  if (mod && mod._khg_web_input_release_all) mod._khg_web_input_release_all();
}

// The engine reads these while it turns SDL mouse motion into look input.
function publishMouse() {
  if (!mod || !S) return;
  mod.khgInput = {
    sensitivity: Number(S.mouseSensitivity) || 1,
    invertY: Boolean(S.mouseInvertY),
    clamp: Math.max(0, Number(S.mouseClamp) || 0),
  };
}

export function applyInputSettings(settings) {
  S = settings;
  publishMouse();
  if (!S.controllerEnabled) releaseAllPadButtons();
}

// --- pointer lock ----------------------------------------------------------

function locked() {
  return Boolean(canvas && document.pointerLockElement === canvas);
}

function wantLock() {
  return Boolean(S && S.pointerLock && engineRunning && !menuOpen && !isMoviePlaying() && !onTitle());
}

// The title flythrough ("Press Esc to menu") is not gameplay: the mouse stays
// free there and in the menus (hovering picks entries); it is captured once
// a mission is actually being played.
let titleCache = { at: 0, value: false };
function onTitle() {
  const now = performance.now();
  if (now - titleCache.at > 250 && mod && mod._khg_web_status && mod.UTF8ToString) {
    titleCache.at = now;
    try { titleCache.value = /state=IntroScene/.test(mod.UTF8ToString(mod._khg_web_status())); } catch { /* keep */ }
  }
  return titleCache.value;
}

function requestLock() {
  if (!canvas || locked() || !wantLock()) return;
  // Chrome offers raw (unaccelerated) movement behind an option; it rejects
  // with NotSupportedError on platforms without it, so fall back to plain lock.
  let promise = null;
  if (S.mouseRaw) {
    try { promise = canvas.requestPointerLock({ unadjustedMovement: true }); } catch { /* not supported */ }
  }
  if (!promise) {
    try { promise = canvas.requestPointerLock(); } catch { return; }
  }
  if (promise && typeof promise.catch === 'function') {
    promise.catch(() => {
      // Either unadjusted movement is unavailable, or Chrome is refusing
      // because the lock was released moments ago (it enforces a short
      // cooldown after Esc). Retry plain, then let the hint ask for a click.
      try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* ignore */ }
    });
  }
}

function onLockChange() {
  updateHint();
  if (!locked() && wantLock()) {
    // Chrome cannot re-lock without a user gesture after Esc/blur; ask politely.
    showHint('Click to capture the mouse');
  } else {
    hideHint();
  }
}

function showHint(text) {
  if (!lockHint) return;
  if (lockHint.textContent !== text) lockHint.textContent = text;
  lockHint.style.opacity = '1';
}
function hideHint() {
  if (lockHint) lockHint.style.opacity = '0';
}
function updateHint() {
  if (!lockHint) return;
  if (engineRunning && !locked() && wantLock()) showHint('Click to capture the mouse');
  else hideHint();
}

// The click that grabs the pointer must not also fire the weapon or pick a
// menu entry, so it is swallowed in the capture phase.
function swallowNextClick() {
  swallowClickUntil = performance.now() + 300;
}
function lockRecentlyFailed() {
  return performance.now() - lockFailedAt < 1500;
}
function clickedRecently() {
  return performance.now() < swallowClickUntil;
}

// --- gamepads --------------------------------------------------------------

const pads = {
  active: null,        // Gamepad
  layout: 'xbox',      // resolved layout for the active pad
  brand: 'xbox',       // detected brand
  buttons: new Map(),  // engine key -> pressed
  nonStandard: false,
  // physical buttons held across a mode change (game <-> menu <-> cutscene):
  // ignored until released, so the press that opened a menu does not also
  // act inside it (Start = ShowMenu in game but Back in a menu).
  latched: new Set(),
};

function latchHeld() {
  const gp = pads.active;
  pads.latched.clear();
  gp?.buttons?.forEach((b, i) => { if (b.pressed) pads.latched.add(i); });
}

function detectBrand(id) {
  const s = String(id || '').toLowerCase();
  if (/054c|dualsense|dualshock|playstation|sony|ps[345]/.test(s)) return 'playstation';
  if (/057e|nintendo|switch|joy-?con|pro controller/.test(s)) return 'nintendo';
  if (/045e|xbox|microsoft|xinput/.test(s)) return 'xbox';
  return 'xbox';
}

function resolvedLayout() {
  // Xbox positions by default on every pad (also Nintendo ones); the player
  // can pick another layout in the settings panel. Old saved 'auto' = Xbox.
  const want = S?.controllerLayout;
  return LAYOUT_FACE[want] ? want : 'xbox';
}

function pickPad() {
  const list = navigator.getGamepads?.() || [];
  let first = null;
  const touched = (gp) => gp.buttons?.some((b) => b.pressed) || gp.axes?.some((a) => Math.abs(a) > 0.2);
  // Stay on the pad in use while it is being used, so a second device (some
  // pads show up twice) cannot steal it mid-press.
  const cur = pads.active && list[pads.active.index];
  if (cur && cur.connected && cur.id === pads.active.id && touched(cur)) return cur;
  for (const gp of list) {
    if (!gp || !gp.connected) continue;
    if (!first) first = gp;
    // prefer a pad the player has actually touched
    if (gp.buttons?.some((b) => b.pressed) || gp.axes?.some((a) => Math.abs(a) > 0.2)) return gp;
  }
  return first;
}

function faceMap() {
  return LAYOUT_FACE[pads.layout] || LAYOUT_FACE.xbox;
}

// Engine key for each physical button, in game mode and in a menu.
function buttonKeys() {
  const f = faceMap();
  const game = {
    [f.a]: K.joy1, [f.b]: K.joy2, [f.x]: K.joy3, [f.y]: K.joy4,
    // Triggers and bumpers send the mouse's own keys, so they do whatever the
    // mouse is bound to (Fire / AltFire / NextWeapon / PrevWeapon).
    4: K.wheelUp,    // LB: previous weapon (scroll up)
    5: K.wheelDown,  // RB: next weapon (scroll down)
    6: K.rightMouse, // LT: alt fire (right mouse)
    7: K.leftMouse,  // RT: fire (left mouse)
    8: K.joy8,  // Back / Share / Select
    // Start / Options sends the Escape key itself (bound to ShowMenu): the
    // title flythrough (IntroScene) reacts to Escape but not to Joy8.
    9: K.escape,
    10: K.joy9, // L3: walk toggle
    11: K.joy10, // R3: centre view
    12: K.povUp, 13: K.povDown, 14: K.povLeft, 15: K.povRight,
  };
  const ui = {
    [f.a]: K.enter,
    [f.b]: K.escape,
    8: K.escape, 9: K.escape,
    12: K.up, 13: K.down, 14: K.left, 15: K.right,
  };
  return menuOpen ? ui : game;
}

function releaseAllPadButtons() {
  for (const key of pads.buttons.keys()) engineButton(key, false);
  pads.buttons.clear();
}

function releaseAllKeys() {
  releaseAllPadButtons();
  engineReleaseAll();
}

/** radial deadzone + gentle response curve */
function stick(x, y, dz, expo) {
  const m = Math.hypot(x, y);
  if (!m) return [0, 0];
  const live = Math.max(0, (m - dz) / Math.max(1e-4, 1 - dz));
  if (live <= 0) return [0, 0];
  const shaped = Math.pow(Math.min(1, live), expo) / m;
  return [x * shaped, y * shaped];
}

let lastStep = 0;
let lastPlayable = false;
function watchPlayable() {
  // Cutscene ended, or the title gave way to a mission: capture the mouse
  // (works while the key/click that skipped is still a fresh user gesture;
  // otherwise the hint asks for a click).
  const playable = wantLock();
  if (playable && !lastPlayable) { requestLock(); updateHint(); }
  else if (!playable && lastPlayable) updateHint();
  lastPlayable = playable;
}

function stepPads(now) {
  if (!S || !S.controllerEnabled) { if (pads.buttons.size) releaseAllPadButtons(); return; }
  const gp = pickPad();
  if (!gp) {
    if (pads.active) { releaseAllPadButtons(); pads.active = null; refreshPadStatus(); }
    return;
  }
  // Chrome hands out a fresh Gamepad snapshot on every getGamepads() call, so
  // "same pad" means same slot and name. (Comparing objects made every frame
  // look like a pad change: held buttons were released and pressed again each
  // frame, so holding A jumped again on landing.)
  const samePad = pads.active && gp.index === pads.active.index && gp.id === pads.active.id;
  pads.active = gp;
  if (!samePad) {
    releaseAllPadButtons();
    pads.brand = detectBrand(gp.id);
    pads.layout = resolvedLayout();
    pads.nonStandard = gp.mapping !== 'standard';
    refreshPadStatus();
  }

  const dt = lastStep ? Math.min(Math.max((now - lastStep) / 1000, 1 / 240), 1 / 20) : 1 / 60;
  lastStep = now;

  // Release latches whose button is up again.
  for (const i of [...pads.latched]) if (!gp.buttons?.[i]?.pressed) pads.latched.delete(i);

  // Cutscene: A, B, Start or Back skips it (any button if 'any key skips' is on).
  if (isMoviePlaying()) {
    if (pads.buttons.size) releaseAllPadButtons();
    const f = faceMap();
    const skipButtons = S.anyKeySkips === false ? [f.a, f.b, 8, 9] : null;
    let hit = false;
    gp.buttons?.forEach((b, i) => {
      if (b.pressed && !pads.latched.has(i) && (!skipButtons || skipButtons.includes(i))) hit = true;
    });
    latchHeld();
    if (hit) skipMovie();
    return;
  }

  if (gp.buttons?.some((x) => x.pressed)) lastPadPress = now;

  // A menu text field is being edited: the on-screen keyboard takes the pad.
  if (typing && (osk.visible || now - lastPadPress < 15000)) {
    if (!osk.visible) { releaseAllPadButtons(); osk.show(); }
    osk.step(gp, now, faceMap());
    return;
  }
  if (osk.visible) { osk.hide(); latchHeld(); }

  // Buttons: edge-triggered, so a held button is not re-sent every frame.
  const keys = buttonKeys();
  const seen = new Set();
  for (const [index, key] of Object.entries(keys)) {
    const pressed = Boolean(gp.buttons?.[index]?.pressed) && !pads.latched.has(Number(index));
    if (pressed) seen.add(key);
    if (pressed !== Boolean(pads.buttons.get(key))) {
      engineButton(key, pressed);
      if (pressed) pads.buttons.set(key, true); else pads.buttons.delete(key);
    }
  }
  for (const key of [...pads.buttons.keys()]) {
    if (!seen.has(key)) { engineButton(key, false); pads.buttons.delete(key); }
  }

  showPadAxes(gp, now);

  if (menuOpen) { menuStick(gp, now); return; } // sticks do not move the world behind a menu
  menuNav.dir = null;

  const dz = Number(S.controllerDeadzone) || 0;
  const [lx0, ly0] = [gp.axes?.[0] || 0, gp.axes?.[1] || 0];
  // Standard mapping: right stick = axes 2/3. Pads Chrome does not map
  // (DirectInput mode, e.g. 8BitDo without Steam) report HID order X, Y, Z,
  // Rx, Ry, Rz: the right stick is Z (2) and Rz (5), Rx/Ry are triggers.
  const ryIndex = pads.nonStandard && (gp.axes?.length || 0) >= 6 ? 5 : 3;
  const [rx0, ry0] = [gp.axes?.[2] || 0, gp.axes?.[ryIndex] || 0];
  const [lx, ly] = stick(lx0, ly0, dz, 1.35);
  const [rx, ry] = stick(rx0, ry0, dz, 1.6);
  const move = (Number(S.controllerMove) || 1) * STICK_BASE * dt;
  const look = (Number(S.controllerLook) || 1) * LOOK_BASE * dt;
  const invert = S.controllerInvertY ? -1 : 1;

  engineAxis(K.joyX, lx * move);        // aStrafe: right is positive
  engineAxis(K.joyY, -ly * move);       // aBaseY: stick up is forward
  engineAxis(K.joyU, rx * look);        // aTurn: right is positive
  engineAxis(K.joyR, ry * look * invert); // aLookUp: stick up is up
}

// Left stick in a menu: acts like the d-pad (arrow keys), with key repeat
// while held: first step at once, repeat after 400 ms, then every 140 ms.
const menuNav = { dir: null, next: 0, waitCentre: false };
function menuStick(gp, now) {
  const x = gp.axes?.[0] || 0, y = gp.axes?.[1] || 0;
  const on = 0.6, off = 0.35; // hysteresis so a stick near the edge does not flicker
  // a stick still pushed from gameplay when the menu opened does nothing until centred
  if (menuNav.waitCentre) { if (Math.hypot(x, y) < off) menuNav.waitCentre = false; return; }
  let dir = menuNav.dir;
  const held = dir === K.up ? -y > off : dir === K.down ? y > off
    : dir === K.left ? -x > off : dir === K.right ? x > off : false;
  if (!held) {
    dir = null;
    if (Math.abs(y) >= Math.abs(x)) { if (y < -on) dir = K.up; else if (y > on) dir = K.down; }
    else if (x < -on) dir = K.left; else if (x > on) dir = K.right;
  }
  if (dir !== menuNav.dir) {
    menuNav.dir = dir;
    if (dir) { tapKey(dir); menuNav.next = now + 400; }
  } else if (dir && now >= menuNav.next) {
    tapKey(dir); menuNav.next = now + 140;
  }
}
function tapKey(key) {
  engineButton(key, true);
  engineButton(key, false);
}

export function rescanPads() {
  pads.active = null;
  releaseAllPadButtons();
  const gp = pickPad();
  if (gp) {
    pads.brand = detectBrand(gp.id);
    pads.layout = resolvedLayout();
    pads.nonStandard = gp.mapping !== 'standard';
  }
  refreshPadStatus();
}

export function controllerStatus() {
  if (!navigator.getGamepads) return 'Gamepad API unavailable in this browser.';
  const gp = pads.active || pickPad();
  if (!gp) return 'No controller detected. Plug one in and press a button.';
  const brand = PAD_LABEL[pads.brand] || 'Generic';
  const layout = PAD_LABEL[pads.layout] || pads.layout;
  const note = pads.nonStandard ? ' · non-standard mapping (positional layout)' : '';
  const f = faceMap();
  const glyph = pads.layout === 'nintendo' ? 'A(right) B(bottom) X(top) Y(left)'
    : pads.layout === 'playstation' ? 'Cross · Circle · Square · Triangle'
    : 'A · B · X · Y';
  return `${gp.id.slice(0, 48)} — ${brand}, ${layout} layout: ${glyph}${note}`;
}

let statusEl = null;
// Live readout of the raw pad (F1 > Controller > Raw input), so a pad whose
// sticks are not where Chrome's standard mapping puts them can be diagnosed.
let axesEl = null;
let lastAxesShow = 0;
function showPadAxes(gp, now) {
  if (now - lastAxesShow < 100) return;
  lastAxesShow = now;
  if (!axesEl || !axesEl.isConnected) axesEl = document.querySelector('.pad-axes');
  if (!axesEl || !axesEl.offsetParent) return; // panel closed
  const ax = Array.from(gp.axes || [], (v, i) => `${i}:${v >= 0 ? '+' : ''}${v.toFixed(2)}`).join('  ');
  const held = Array.from(gp.buttons || [], (b, i) => (b.pressed ? i : -1)).filter((i) => i >= 0).join(',');
  axesEl.textContent = `mapping: ${gp.mapping || 'none'} · axes ${ax}${held ? ` · buttons ${held}` : ''}`;
}
export function refreshInputPanel() {
  refreshPadStatus();
}
function refreshPadStatus() {
  if (!statusEl) statusEl = document.querySelector('.pad-status');
  if (!statusEl) return;
  statusEl.textContent = S?.controllerEnabled === false ? 'Controller support is off.' : controllerStatus();
}

// --- rumble ----------------------------------------------------------------

let lastRumble = 0;
function haptic(strength) {
  if (!S || !S.controllerRumble) return;
  const gp = pads.active;
  const actuator = gp?.vibrationActuator;
  if (!actuator || typeof actuator.playEffect !== 'function') return;
  const now = performance.now();
  if (now - lastRumble < 140) return; // a burst of damage is one kick
  lastRumble = now;
  const v = Math.min(1, Math.max(0.15, Number(strength) || 0.5));
  try {
    actuator.playEffect('dual-rumble', {
      duration: 180,
      strongMagnitude: v,
      weakMagnitude: v * 0.6,
    }).catch(() => {});
  } catch { /* unsupported effect */ }
}

// --- public ---------------------------------------------------------------

export function inputEngineRunning() {
  engineRunning = true;
  updateHint();
  requestLockSoon();
}

export function initInput(module, canvasEl) {
  mod = module;
  canvas = canvasEl;
  // settings.js has already published its object, so the engine gets the
  // mouse shaping from the very first tick (not only after a panel change).
  publishMouse();

  lockHint = document.createElement('div');
  lockHint.id = 'khg-lock-hint';
  lockHint.style.cssText = 'position:fixed;left:50%;bottom:16%;transform:translateX(-50%);z-index:35;' +
    'pointer-events:none;opacity:0;transition:opacity .25s;background:#000c;border:1px solid #3a362d;' +
    'color:#e6e0d2;padding:.35rem .7rem;border-radius:3px;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;';
  document.body.appendChild(lockHint);

  // The engine tells us when a menu takes the screen and when play resumes.
  module.khgMenuMode = (on) => {
    menuOpen = Boolean(on);
    releaseAllPadButtons();
    latchHeld();
    menuNav.dir = null;
    menuNav.waitCentre = true;
    if (menuOpen) {
      if (locked()) document.exitPointerLock();
      showHint('Menu: click an option or use the arrow keys');
      setTimeout(() => { if (menuOpen) hideHint(); }, 2500);
    } else {
      hideHint();
      requestLockSoon();
    }
  };

  // Which menu is up and the console state; " @MenuTyping" = editing text.
  osk = createOsk(module);
  module.khgMenuInfo = (info) => {
    typing = / @MenuTyping$/.test(info);
    if (!typing && osk.visible) { osk.hide(); latchHeld(); }
  };

  // Damage rumble, from the engine's hit flash.
  module.khgHaptic = (strength) => haptic(strength);

  // Acquiring the pointer lock spends the click; make sure the game never sees
  // it. Capture phase, so SDL's handlers (on canvas/document) never run.
  window.addEventListener('mousedown', (e) => {
    if (e.target !== canvas || locked() || !wantLock() || lockRecentlyFailed()) return;
    swallowNextClick();
    requestLock();
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener('mouseup', (e) => {
    if (e.target !== canvas || !clickedRecently()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener('click', (e) => {
    if (e.target !== canvas || !clickedRecently()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  canvas.addEventListener('click', () => { if (wantLock() && !locked()) requestLock(); });
  document.addEventListener('pointerlockchange', onLockChange);
  document.addEventListener('pointerlockerror', () => {
    // Chrome's post-Esc cooldown. Stop swallowing clicks for a moment so the
    // game stays playable (the click fires the weapon) while the hint asks for
    // the next click to capture the mouse.
    lockFailedAt = performance.now();
    showHint('Pointer lock busy — click again');
  });

  // A pad that is already paired fires no connection event until it is used.
  window.addEventListener('gamepadconnected', (e) => {
    pads.brand = detectBrand(e.gamepad?.id);
    pads.layout = resolvedLayout();
    rescanPads();
  });
  window.addEventListener('gamepaddisconnected', () => {
    releaseAllPadButtons();
    pads.active = null;
    refreshPadStatus();
  });

  // Never leave a stick or button held when the page loses focus.
  window.addEventListener('blur', releaseAllKeys);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllKeys(); });

  const loop = (now) => {
    watchPlayable();
    osk.tick(now);
    stepPads(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  refreshPadStatus();
}

function requestLockSoon() {
  // Chrome needs the user gesture; if one is in flight, take it.
  requestLock();
}
