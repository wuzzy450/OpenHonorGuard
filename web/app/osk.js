// On-screen keyboard for gamepad players.
//
// KHG's text fields (player name, save name, server address) put the console
// into the MenuTyping state; the engine reports that through
// Module.khgMenuInfo ("<MenuClass> <bools…> @<console state>"). While it holds
// and the player is on a pad, this overlay takes all pad input:
//   d-pad / left stick  move        A  type the key      B  backspace
//   X  space            Y  shift    Start  done (Enter)  Back  cancel (Escape)
// Characters go in through khg_web_input_char (like SDL_TEXTINPUT); Enter,
// Backspace and Escape as key presses held for two frames, since the engine
// can run at ~1.5 fps in a background tab and must see the press in a tick.

const ROWS = [
  'ABCDEFGHIJ'.split(''),
  'KLMNOPQRST'.split(''),
  'UVWXYZ-_.!'.split(''),
  '1234567890'.split(''),
  ['shift', 'space', 'back', 'done'],
];
const LABEL = { shift: 'Shift', space: 'Space', back: '⌫', done: 'Done' };

export function createOsk(mod) {
  let el = null;
  let row = 0, col = 0, lower = false;
  const nav = { dir: null, next: 0 };
  let prev = [];       // previous button states (edge detection)
  let fresh = true;    // ignore buttons held when the overlay opened
  const pending = [];  // keys waiting to be released

  function build() {
    el = document.createElement('div');
    el.id = 'khg-osk';
    el.style.cssText = 'position:fixed;left:50%;bottom:6%;transform:translateX(-50%);z-index:40;' +
      'background:#0b0a08ee;border:1px solid #6b2a1c;border-radius:6px;padding:10px 12px;' +
      'font:15px/1 ui-monospace,Menlo,Consolas,monospace;color:#e6e0d2;user-select:none;pointer-events:none;';
    document.body.appendChild(el);
  }

  function render() {
    if (!el) build();
    const cap = (k) => (k.length === 1 ? (lower ? k.toLowerCase() : k) : LABEL[k]);
    el.innerHTML = ROWS.map((r, ri) => '<div style="display:flex;gap:4px;justify-content:center;margin:3px 0">' +
      r.map((k, ci) => {
        const on = ri === row && ci === col;
        const wide = k.length > 1 ? 'min-width:70px;' : 'min-width:28px;';
        const lit = k === 'shift' && lower ? 'color:#9fd36b;' : '';
        return `<span style="${wide}${lit}padding:7px 6px;text-align:center;border-radius:3px;` +
          `border:1px solid ${on ? '#e0b040' : '#3a362d'};background:${on ? '#5a2416' : '#1a1814'}">${cap(k)}</span>`;
      }).join('') + '</div>').join('') +
      '<div style="margin-top:8px;font-size:11px;color:#a49c8c;text-align:center">' +
      'A type · B delete · X space · Y shift · Start done · Back cancel</div>';
  }

  function key(code) {
    mod._khg_web_input_button?.(code, 1);
    // Enter / Escape need a longer hold: the menu misses a short Escape
    const long = code !== 8;
    pending.push({ code, frames: long ? 4 : 2, min: long ? 400 : 120, at: performance.now() });
  }
  function type(ch) { mod._khg_web_input_char?.(ch.charCodeAt(0)); }

  function press(k) {
    if (k === 'shift') { lower = !lower; render(); }
    else if (k === 'space') type(' ');
    else if (k === 'back') key(8);
    else if (k === 'done') key(13);
    else type(lower ? k.toLowerCase() : k);
  }

  function move(dr, dc) {
    if (dr) {
      const x = (col + 0.5) / ROWS[row].length;
      row = (row + dr + ROWS.length) % ROWS.length;
      col = Math.min(ROWS[row].length - 1, Math.floor(x * ROWS[row].length));
    } else col = (col + dc + ROWS[row].length) % ROWS[row].length;
    render();
  }

  return {
    get visible() { return Boolean(el && el.style.display !== 'none'); },
    show() {
      row = 0; col = 0; lower = false; fresh = true; nav.dir = null;
      render(); el.style.display = '';
    },
    hide() { if (el) el.style.display = 'none'; },
    /** release keys pressed earlier; call every frame */
    tick(now) {
      for (let i = pending.length - 1; i >= 0; i--) {
        const p = pending[i];
        if (--p.frames <= 0 && now - p.at >= p.min) { mod._khg_web_input_button?.(p.code, 0); pending.splice(i, 1); }
      }
    },
    /** handle one frame of pad input; `face` = {a,b,x,y} button indices */
    step(gp, now, face) {
      const b = (i) => Boolean(gp.buttons?.[i]?.pressed);
      const cur = (gp.buttons || []).map((x) => x.pressed);
      if (fresh) { prev = cur; if (!cur.some(Boolean)) fresh = false; else return; }
      const hit = (i) => cur[i] && !prev[i];
      if (hit(face.a)) press(ROWS[row][col]);
      if (hit(face.b)) key(8);
      if (hit(face.x)) type(' ');
      if (hit(face.y)) { lower = !lower; render(); }
      if (hit(9)) key(13);
      if (hit(8)) key(27);
      // direction: d-pad or left stick, with repeat
      const x = gp.axes?.[0] || 0, y = gp.axes?.[1] || 0;
      let dir = b(12) || y < -0.6 ? 'u' : b(13) || y > 0.6 ? 'd' : b(14) || x < -0.6 ? 'l' : b(15) || x > 0.6 ? 'r' : null;
      if (dir !== nav.dir) { nav.dir = dir; nav.next = now + 380; if (dir) go(dir); }
      else if (dir && now >= nav.next) { nav.next = now + 130; go(dir); }
      prev = cur;
    },
  };

  function go(d) { if (d === 'u') move(-1, 0); else if (d === 'd') move(1, 0); else if (d === 'l') move(0, -1); else move(0, 1); }
}
