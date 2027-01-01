// The line: everything you hit without a break adds to one multiplier, and the lot is banked once you have ridden away clean.
// Crash and the unbanked line is gone. Four running totals feed the score card at the bottom of a trail.
import { clamp } from '../core/rng.js';

export const WINDOW = 3.2;             // seconds of plain riding before a line is banked
// Flow, 0..1, is the one number behind the multiplier: pumping, carving and landing clean fill it, riding slowly drains it, a crash empties it.
export const FLOW_MULT = f => Math.round((1 + 2 * f) * 10) / 10;
const STYLE = /whip|table|hander|superman|footer/i;
const POINTS = [[/double.*(back|front)/i, 1400], [/back ?flip/i, 500], [/front ?flip/i, 620], [/1080/, 1700], [/720/, 1000], [/360/, 420], [/whip|table/i, 220], [/superman|hander|footer/i, 220]];

export const trickName = t => { const n = typeof t === 'string' ? t : t?.name || ''; return n.replace(/(\S)( [A-Z])/g, (m, a, b) => a + b.toLowerCase()); };
/** "45° whip" and "60° whip" are the same trick when judging repeats. */
export const trickKind = n => n.replace(/\d+° ?/g, '').toLowerCase();
export function scoreLanding(e) {
  if (e.score > 0) return Math.round(e.score);
  let p = 0; for (const t of e.tricks || []) { const n = trickName(t); const m = POINTS.find(([re]) => re.test(n)); p += m ? m[1] : 150; }
  return Math.round(p * (e.clean ? 1.15 : 1) / 10) * 10;
}

export function createScore(emit) {
  const st = { chain: [], hits: 0, points: 0, mult: 1, left: 0, active: false, total: 0, flow: 0 };
  const feed = v => { st.flow = clamp(st.flow + v * (1 - 0.45 * st.flow), 0, 1); st.mult = FLOW_MULT(st.flow); };
  const zero = () => ({ air: 0, style: 0, flow: 0, stomp: 0, lines: 0, best: 0, hits: 0 });
  let card = zero(), pend = zero();
  function hit(points, kind) {
    st.hits = st.active ? st.hits + 1 : 1; st.active = true; add(points, kind); st.left = WINDOW;
  }
  const add = (p, kind) => { st.points += p; pend[kind] += p; if (st.active) st.left = Math.max(st.left, WINDOW * 0.75); };
  function bank() {
    if (!st.active) return; const total = Math.round(st.points * st.mult / 10) * 10, res = { total, count: st.hits, tricks: st.chain.slice(), mult: st.mult };
    for (const k of ['air', 'style', 'flow', 'stomp']) card[k] += Math.round(pend[k] * st.mult / 10) * 10; card.lines++; card.hits += st.hits; card.best = Math.max(card.best, total);
    st.total += total; clear(); emit('banked', res);
  }
  function clear() { st.active = false; st.chain = []; st.hits = 0; st.points = 0; st.left = 0; pend = zero(); }
  return {
    state: st, bank, get card() { return card; },
    newCard() { card = zero(); },
    land(e) {
      const names = (e.tricks || []).map(trickName).filter(n => n && !/big air/i.test(n));
      if (e.airTime < 0.45 && !names.length) return null;
      const label = names.join(' + '), repeat = label ? st.chain.filter(n => trickKind(n) === trickKind(label)).length : 0;      // the same trick again is worth less
      const got = Math.round(((names.length ? scoreLanding(e) : 0) + Math.max(0, e.airTime - 0.3) * 70) / (1 + repeat * 0.5) / 10) * 10, styl = names.length ? names.filter(n => STYLE.test(n)).length / names.length : 0;
      hit(got * (1 - styl), 'air'); if (styl) add(got * styl, 'style');
      const bonus = e.stomp ? Math.round((60 + got * 0.25) / 10) * 10 : 0; if (bonus) add(bonus, 'stomp');
      feed((e.clean ? 0.07 + Math.min(0.1, e.airTime * 0.06) : 0) + (names.length ? 0.08 : 0) + (e.stomp ? 0.06 : 0));
      if (label) st.chain.push(label);
      const r = { label, points: got + bonus, mult: st.mult, clean: !!e.clean, stomp: !!e.stomp, angle: Math.round(e.angle || 0), airTime: e.airTime, tricks: names }; emit('landed', r); return r;
    },
    pump(q = 1, gain = 0) { feed(gain ? 0.035 + Math.min(0.08, gain * 0.05) : 0.01); if (st.active) add(Math.round(25 * q / 5) * 5, 'flow'); else hit(20, 'flow'); emit('pumped', { gain }); },
    carve(q = 1) { feed(0.06 + 0.06 * q); hit(Math.round(90 * q / 10) * 10, 'flow'); emit('carved', { points: 90 * q }); },
    bail() { st.flow = 0; if (st.active) emit('dropped', { points: Math.round(st.points * st.mult) }); st.mult = 1; clear(); },
    reset() { st.flow = 0; st.mult = 1; clear(); },
    update(dt, grounded, speed) { if (grounded) { st.flow = Math.max(0, st.flow - dt * (speed < 3 ? 0.18 : 0.012 + 0.010 * st.flow)); st.mult = FLOW_MULT(st.flow); } if (st.active && grounded) { st.left -= dt * (speed < 2 ? 3 : 1); if (st.left <= 0) bank(); } st.left = clamp(st.left, 0, WINDOW); },
  };
}
