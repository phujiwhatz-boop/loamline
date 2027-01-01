// Trick chains and the flow meter. Pure logic: feed it physics events, it tells you what to show.
import { clamp } from '../core/rng.js';

const GROUND_WINDOW = 2.5;             // seconds on the dirt before a chain is banked
const POINTS = [[/double.*(back|front)/i, 1400], [/back ?flip/i, 500], [/front ?flip/i, 620], [/1080/, 1700], [/720/, 1000], [/540/, 640], [/360/, 420], [/180/, 180], [/whip|table/i, 220], [/grab|superman|nac|tuck/i, 200]];

export const trickName = t => { const n = typeof t === 'string' ? t : t?.name || ''; return n.replace(/(\S)( [A-Z])/g, (m, a, b) => a + b.toLowerCase()); };
/** "45° whip" and "60° whip" are the same trick when judging repeats. */
export const trickKind = n => n.replace(/\d+° ?/g, '').toLowerCase();
export function scoreLanding(e) {
  if (e.score > 0) return Math.round(e.score);
  let p = 0; for (const t of e.tricks || []) { const n = trickName(t); const m = POINTS.find(([re]) => re.test(n)); p += m ? m[1] : 150; }
  if (e.airTime > 0.8) p += Math.round(e.airTime * 60);
  return Math.round(p * (e.clean ? 1.15 : 1) / 10) * 10;
}

export function createScore(emit) {
  const st = { flow: 0, chain: [], points: 0, mult: 1, left: 0, active: false, total: 0 };
  let flowHold = 0;
  const addFlow = v => { st.flow = clamp(st.flow + v, 0, 1); flowHold = 1.6; };
  function bank() {
    if (!st.active) return; const total = Math.round(st.points * st.mult * (1 + st.flow * 0.25) / 10) * 10;
    const res = { total, count: st.chain.length, tricks: st.chain.slice(), mult: st.mult };
    st.total += total; clear(); emit('banked', res);
  }
  function clear() { st.active = false; st.chain = []; st.points = 0; st.mult = 1; st.left = 0; }
  return {
    state: st, bank,
    land(e) {
      const names = (e.tricks || []).map(trickName).filter(Boolean), pts = scoreLanding(e);
      if (e.clean !== false && e.airTime > 0.45) addFlow(0.05 + Math.min(0.12, e.airTime * 0.05)); else if (e.clean === false) st.flow *= 0.7;
      const real = names.filter(n => !/big air/i.test(n));
      if (!names.length) { if (st.active) st.left = GROUND_WINDOW; return null; }
      const label = names.join(' + ');
      const repeat = st.chain.filter(n => trickKind(n) === trickKind(label)).length;           // the same trick again is worth less
      const got = Math.round(pts / (1 + repeat * 0.5) / 10) * 10;
      if (st.active) st.mult = Math.min(8, st.mult + (real.length ? 1 : 0)); else { st.active = true; st.mult = 1; }
      st.chain.push(label); st.points += got; st.left = GROUND_WINDOW;
      const r = { label, points: got, mult: st.mult, clean: !!e.clean, airTime: e.airTime, tricks: real }; emit('landed', r); return r;
    },
    pump(q = 1) { addFlow(0.045 * q); if (st.active) st.left = Math.min(GROUND_WINDOW, st.left + 0.7); },
    carve(q = 1) { addFlow(0.09 * q); if (st.active) st.left = Math.min(GROUND_WINDOW, st.left + 1.0); },
    bail() { if (st.active) emit('dropped', { points: st.points * st.mult }); clear(); st.flow = 0; },
    reset() { clear(); st.flow *= 0.5; },
    update(dt, grounded, speed) {
      if (st.active && grounded) { st.left -= dt; if (st.left <= 0) bank(); }
      flowHold -= dt; if (flowHold < 0 || speed < 3) st.flow = Math.max(0, st.flow - dt * (speed < 3 ? 0.25 : 0.035));
    },
  };
}
