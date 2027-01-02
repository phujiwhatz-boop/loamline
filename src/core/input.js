// Keyboard, gamepad and touch, merged into the one input object the physics reads.
//
// The same keys mean different things on the ground and in the air (W pedals, then front-flips), so
// this module needs to know whether the bike is flying: call bind(() => sim.state) once, or poll(state).
// A key that was already down when the wheels left the ground does NOT start a trick: otherwise anyone
// holding W off a lip would front-flip. The one exception is S/down after a pop, which is how people
// naturally ask for a backflip.
//
// Sign conventions: steer + = right, spin + = right, whip + = right, flip + = backflip.
import { clamp } from './rng.js';

const KEY = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
  Space: 'pop', ShiftLeft: 'skid', ShiftRight: 'skid', KeyQ: 'whipL', KeyE: 'whipR', KeyF: 'grab', KeyG: 'style2', KeyV: 'style3', KeyZ: 'tail', KeyB: 'bars',
};
const ACTION = { KeyC: 'camera', KeyR: 'restart', KeyX: 'reset', KeyM: 'map', Escape: 'menu', KeyT: 'lift', KeyP: 'photo', KeyN: 'song', KeyL: 'locals', KeyH: 'hud' };
const PAD_ACTION = { 3: 'camera', 8: 'map', 9: 'menu', 12: 'lift', 13: 'reset', 14: 'photo' }; // Y, View, Menu, d-pad
const PAD_UI = { 0: 'accept', 1: 'back', 12: 'up', 13: 'down', 14: 'left', 15: 'right', 9: 'back', 8: 'back' };
let upT = 0, downT = 0, spinT = 0, wound = 0, turnFree = false;
const SPIN_HOLD = 0.18;      // s a turn must be held in the air before it means "spin"
const AIR_DELAY = 0.10;      // s off the ground before air controls engage, so braking bumps don't count
const dead = (v, d = 0.14) => Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d);

export function createInput(el) {
  const held = new Map();                 // name -> number of physical keys holding it
  const since = {};                       // when each was last pressed
  const stale = new Set();                // held since before takeoff (or landing): ignored until released
  const listeners = new Map();
  const physical = new Set();
  const prevPad = [];
  const out = { steer: 0, throttle: 0, brakeF: 0, brakeR: 0, lean: 0, preload: false, whip: 0, spin: 0, flip: 0, grab: false, tail: false, bars: false, style: null, reset: false };
  const s = { steer: 0, throttle: 0, brake: 0, whip: 0, spin: 0, flip: 0 };
  let earlyTurn = false, getState = null, enabled = true, uiMode = false, invertFlip = false, wasAir = false, airT = 0, groundT = 1, popT = 9, last = 0, resetEdge = false;
  let device = 'keyboard', pad = null;

  const on = (name, cb) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(cb); return () => listeners.get(name).delete(cb); };
  const emit = (name, arg) => { const l = listeners.get(name); if (l) for (const cb of [...l]) cb(arg); };
  const setDevice = d => { if (d !== device) { device = d; emit('device', d); } };
  const down = n => held.has(n) && !stale.has(n);
  const axis = (neg, pos) => (down(pos) ? 1 : 0) - (down(neg) ? 1 : 0);

  function clear() { held.clear(); stale.clear(); physical.clear(); touch.stickX = touch.stickY = 0; touch.buttons.clear(); touch.render?.(); }

  // ---- keyboard
  const typing = e => { const t = e.target; return t && t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox'; };
  function onKeyDown(e) {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    setDevice('keyboard');
    const act = ACTION[e.code];
    if (act && !e.repeat) { if (!uiMode && act === 'reset') resetEdge = true; emit(act, 'keyboard'); if (act !== 'menu') e.preventDefault(); return; }
    if (uiMode) return;                    // menus use native focus and their own arrow handling
    const name = KEY[e.code]; if (!name) return;
    e.preventDefault();
    if (physical.has(e.code)) return;
    physical.add(e.code); held.set(name, (held.get(name) || 0) + 1); stale.delete(name); since[name] = performance.now();
  }
  function onKeyUp(e) {
    const name = KEY[e.code]; if (!name || !physical.delete(e.code)) return;
    const n = held.get(name) - 1; if (n > 0) held.set(name, n); else { held.delete(name); stale.delete(name); if (name === 'pop') popT = 0; }
  }
  addEventListener('keydown', onKeyDown); addEventListener('keyup', onKeyUp);
  addEventListener('blur', clear);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });

  // ---- touch: a stick that appears under the left thumb, three buttons under the right one
  const touch = { stickX: 0, stickY: 0, buttons: new Set(), root: null, active: false, render: null };
  function mountTouch(root) {
    const node = document.createElement('div'); node.className = 'touch';
    node.innerHTML = `<div class="touch-stickzone"><div class="touch-stick" hidden><i></i></div></div>
      <button class="touch-btn touch-brake" data-b="b1" type="button"><span>Brake</span></button>
      <button class="touch-btn touch-pop" data-b="pop" type="button"><span>Pop</span></button>
      <button class="touch-btn touch-pedal" data-b="b2" type="button"><span>Pedal</span></button>
      <button class="touch-btn touch-small touch-reset" data-a="reset" type="button"><span>Reset</span></button>
      <button class="touch-btn touch-small touch-cam" data-a="camera" type="button"><span>Camera</span></button>`;
    root.append(node); touch.root = node; touch.active = true;
    const zone = node.querySelector('.touch-stickzone'), stick = node.querySelector('.touch-stick'), nub = stick.firstElementChild;
    let id = null, ox = 0, oy = 0;
    const R = () => Math.max(44, innerHeight * 0.14);
    zone.addEventListener('pointerdown', e => {
      if (id !== null) return; id = e.pointerId; zone.setPointerCapture?.(id); ox = e.clientX; oy = e.clientY;
      stick.hidden = false; stick.style.left = ox + 'px'; stick.style.top = oy + 'px'; nub.style.transform = ''; setDevice('touch'); e.preventDefault();
    });
    zone.addEventListener('pointermove', e => {
      if (e.pointerId !== id) return; const r = R(); let x = (e.clientX - ox) / r, y = (e.clientY - oy) / r; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
      touch.stickX = x; touch.stickY = y; nub.style.transform = `translate(${x * r * 0.62}px,${y * r * 0.62}px)`;
    });
    const end = e => { if (e.pointerId !== id) return; id = null; touch.stickX = touch.stickY = 0; stick.hidden = true; };
    zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);
    for (const b of node.querySelectorAll('[data-b]')) {
      const k = b.dataset.b;
      b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture?.(e.pointerId); touch.buttons.add(k); b.classList.add('on'); setDevice('touch'); });
      const up = () => { if (touch.buttons.delete(k) && k === 'pop') popT = 0; b.classList.remove('on'); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    }
    for (const b of node.querySelectorAll('[data-a]')) b.addEventListener('click', () => { if (b.dataset.a === 'reset') resetEdge = true; emit(b.dataset.a, 'touch'); });
    const l1 = node.querySelector('.touch-brake span'), l2 = node.querySelector('.touch-pedal span'), l3 = node.querySelector('.touch-pop span');
    let mode = null;
    touch.render = air => { if (air === mode) return; mode = air; l1.textContent = air ? 'Whip left' : 'Brake'; l2.textContent = air ? 'Whip right' : 'Pedal'; l3.textContent = air ? 'Grab' : 'Pop'; };
    touch.render(false);
  }

  // ---- gamepad. getGamepads can be missing, or throw, inside a sandboxed frame.
  function readPad() {
    let list = null; try { list = navigator.getGamepads?.(); } catch { list = null; }
    pad = null; if (!list) return;
    for (const g of list) if (g && g.connected && g.buttons.length >= 10) { pad = g; break; }
    if (!pad) return;
    let used = false;
    for (let i = 0; i < pad.buttons.length; i++) {
      const p = pad.buttons[i].pressed || pad.buttons[i].value > 0.5;
      if (p) used = true;
      if (p && !prevPad[i]) {
        if (uiMode) { if (PAD_UI[i]) emit('ui', PAD_UI[i]); }
        else if (PAD_ACTION[i]) { if (PAD_ACTION[i] === 'reset') resetEdge = true; emit(PAD_ACTION[i], 'gamepad'); }
      }
      if (!p && prevPad[i] && i === 0) popT = 0;
      prevPad[i] = p;
    }
    if (used || Math.abs(pad.axes[0]) > 0.4 || Math.abs(pad.axes[1]) > 0.4) setDevice('gamepad');
  }

  const slew = (cur, target, up, back, dt) => {   // faster to let go or reverse than to wind on: feels crisp yet analogue
    const rate = target === 0 || Math.sign(target) !== Math.sign(cur) && cur !== 0 ? back : up;
    const d = target - cur, m = rate * dt; return Math.abs(d) <= m ? target : cur + Math.sign(d) * m;
  };

  let spinKey = 'hold', freeTricks = false, sens = 1;
  function neutral() { out.style = null; out.steer = out.throttle = out.brakeF = out.brakeR = out.lean = out.whip = out.spin = out.flip = 0; out.preload = out.grab = out.reset = out.tail = out.bars = false; return out; }

  function poll(state) {
    const now = performance.now(), dt = clamp((now - last) / 1000, 0.001, 0.05); last = now;
    readPad();
    if (!enabled) { s.steer = s.throttle = s.brake = s.whip = s.spin = s.flip = 0; resetEdge = false; return neutral(); }
    state = state && typeof state === 'object' && 'grounded' in state ? state : getState?.();
    const grounded = state ? !!state.grounded : true;
    if (grounded) { airT = 0; groundT += dt; } else { airT += dt; groundT = 0; }
    popT += dt;
    const air = airT > AIR_DELAY && !(state && state.crashed);
    if (air !== wasAir) {
      // Entering or leaving the air: whatever is still held belongs to the old meaning.
      const fresh = k => held.has(k) && now - (since[k] || 0) < 380;             // pressed on the way up the lip: meant for the air
      for (const k of ['up', 'down']) if (held.has(k) && !(air && fresh(k))) stale.add(k);
      earlyTurn = air && (fresh('left') || fresh('right'));      // steering carries straight on through the air
      turnFree = false; upT = downT = spinT = 0; wound = air && !!(s.lipWind && popT < 0.4) ? s.lipWind : 0;          // turn held while letting go of the crouch = spin wound up at the lip
      if (air && popT < 0.45) stale.delete('down');
      if (!air) { stale.delete('up'); stale.delete('left'); stale.delete('right'); }   // pedalling and steering resume at once
      if (!air && !held.has('down')) stale.delete('down');
      wasAir = air; touch.render?.(air);
    }
    if (air && airT > 0.3 && state?.landIn > 0.75) stale.delete('down');                 // brakes still held a third of a second into a big jump: a backflip it is
    if (!air && stale.has('down') && groundT > 0.45) stale.delete('down');              // a flip held too long must not lock the brakes on touchdown

    const g = pad, b = i => g ? g.buttons[i]?.value || 0 : 0, ax = i => g ? dead(g.axes[i] || 0) : 0;
    const tb = k => touch.buttons.has(k) ? 1 : 0;
    const tx = dead(touch.stickX, 0.12), ty = dead(touch.stickY, 0.22);
    const kSteer = axis('left', 'right'), kUp = down('up') ? 1 : 0, kDown = down('down') ? 1 : 0;

    out.reset = resetEdge; resetEdge = false;
    out.preload = down('pop') || b(0) > 0.5 || !!tb('pop');
    const analog = ax(0) || tx;                       // sticks are already analogue: only shape them
    const wantSteer = analog ? Math.sign(analog) * Math.pow(Math.abs(analog), 1.35) : kSteer;
    if (!air) {
      if (out.preload || popT < 0.05) s.lipWind = kSteer || (Math.abs(wantSteer) > 0.7 ? Math.sign(wantSteer) : 0);
      s.steer = slew(s.steer, wantSteer, (analog ? 14 : 8.5) * sens, (analog ? 16 : 11) * sens, dt);
      s.throttle = slew(s.throttle, Math.max(kUp, b(7), tb('b2')), 6, 10, dt);
      s.brake = slew(s.brake, Math.max(kDown, b(6), tb('b1')), 6.5, 12, dt);
      s.whip = slew(s.whip, 0, 8, 8, dt); s.spin = s.flip = 0;
      const skid = Math.max(held.has('skid') ? 1 : 0, b(4));
      out.steer = s.steer; out.throttle = s.throttle * (skid ? 0 : 1);
      out.brakeF = s.brake * 0.55; out.brakeR = Math.max(s.brake, skid);
      out.lean = held.has('grab') ? -1 : -ax(1); out.whip = 0;     // F on the ground sits back into a manual
      out.spin = 0; out.flip = 0; out.grab = out.tail = out.bars = false; out.style = null;
    } else {
      const flipDir = invertFlip ? -1 : 1, mod = b(1) > 0.5;                       // B turns the left stick into a whip stick
      const stickFlick = Math.abs(ax(2)) > 0.5 || Math.abs(ax(3)) > 0.5;
      upT = kUp && (upT > 0 || !(state?.landIn >= 0 && state.landIn < 0.55)) ? upT + dt : 0;      // pressed just before touching down it means pedal, not flip
       downT = kDown ? downT + dt : 0;                 // a brush of the pedal key mid-air is not a front flip
      const wantFlip = clamp((downT > 0.07 ? 1 : 0) - (upT > 0.16 ? 1 : 0) + (mod ? 0 : ax(1)) + ty + (stickFlick ? ax(3) : 0), -1, 1) * flipDir;
      // A tap in the air lines the bike up with the landing. Hold the turn and it becomes a spin; held through the pop, it spins at once.
      const turn = kSteer + (mod ? 0 : ax(0)) + tx, fresh = stickFlick ? ax(2) : 0; if (Math.abs(turn) < 0.3) turnFree = true;
      if (!turnFree && airT > (earlyTurn ? 0.12 : 0.26) && state?.landIn > 0.68 && Math.abs(turn) > 0.55) { turnFree = true; spinT = SPIN_HOLD; }      // still holding it a quarter of a second after a real jump: that is a spin, no need to let go first
      const room = spinT > SPIN_HOLD || freeTricks || !state || state.landIn === undefined || state.landIn < 0 || state.landIn > 0.62;      // a correction carried over the lip, or made just before landing, is never a spin
      spinT = Math.abs(turn) > 0.55 && turnFree && room ? spinT + dt : 0; if (wound && Math.sign(turn) !== wound) wound = 0;
      const wantSpin = clamp((spinKey === 'space' ? (down('pop') || b(0) > 0.5 ? turn : 0) : wound || spinT > SPIN_HOLD || (down('pop') && Math.abs(turn) > 0.55) ? turn : 0) + fresh, -1, 1);
      const wantWhip = clamp(axis('whipL', 'whipR') + (mod ? ax(0) : 0) + b(5) - b(4) + tb('b2') - tb('b1'), -1, 1);
      s.steer = slew(s.steer, wantSpin ? 0 : wantSteer, 6.2, 9, dt); s.throttle = 0; s.brake = 0;
      s.flip = slew(s.flip, wantFlip, 18, 14, dt); s.spin = slew(s.spin, wantSpin, 18, 14, dt); s.whip = slew(s.whip, wantWhip, 6, 8, dt);
      out.steer = s.steer; out.throttle = 0; out.brakeF = 0; out.brakeR = 0; out.lean = 0;
      out.flip = s.flip; out.spin = s.spin; out.whip = s.whip; out.style = held.has('skid') ? 'nohander' : down('style2') ? 'superman' : down('style3') ? 'nofooter' : null; out.tail = down('tail') || b(11) > 0.5; out.bars = down('bars') || b(10) > 0.5; out.grab = down('grab') || b(2) > 0.5 || !!tb('pop') && airT > 0.25;
    }
    return out;
  }

  return {
    poll, on, clear, mountTouch,
    bind(fn) { getState = fn; },
    get device() { return device; },
    get touchActive() { return touch.active; },
    get air() { return wasAir; },
    set enabled(v) { if (enabled !== v) { enabled = v; clear(); } }, get enabled() { return enabled; },
    set uiMode(v) { if (uiMode !== v) { uiMode = v; clear(); } }, get uiMode() { return uiMode; },
    set spinKey(v) { spinKey = v; }, set freeTricks(v) { freeTricks = v; }, set sens(v) { sens = v; }, askReset() { resetEdge = true; },
    set invertFlip(v) { invertFlip = v; }, get invertFlip() { return invertFlip; },
    rumble(strong, ms) { try { pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: strong * 0.6 })?.catch?.(() => {}); } catch { /* unsupported pad */ } },
    wantsTouch: () => matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('touch'),
  };
}
