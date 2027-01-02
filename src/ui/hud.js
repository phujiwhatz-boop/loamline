// In-ride display. Four pieces, each hidden unless it has something to say:
// trail sign (bottom left), race plate (bottom right), clock (top), trick line (lower middle).
import { h, setText, toggle, gradeMark, GRADE_COLOR, medalMark, fmtDist, fmtHeight, reducedMotion } from './dom.js';
import { formatTime } from '../game/runs.js';
import { isJump } from '../game/challenges.js';
import { WINDOW } from '../game/score.js';
import { clamp } from '../core/rng.js';

const PLATE = 'M16 3H164Q176 3 177 15L172 98Q171 111 160 118L128 135Q122 138 115 138H65Q58 138 52 135L20 118Q9 111 8 98L3 15Q4 3 16 3Z';

/** Fixed-width digits so clocks and speeds don't jitter. */
function digits(cls) {
  const el = h('span', { class: 'digits ' + (cls || '') }), cells = []; let last = null;
  return { el, set(t) { if (t === last) return; last = t; while (cells.length < t.length) { const c = h('i'); cells.push(c); el.append(c); } cells.forEach((c, i) => { const ch = t[i] || ''; setText(c, ch); toggle(c, 'thin', ch === ':' || ch === '.'); c.hidden = !ch; }); } };
}

export function createHud(root, save) {
  // trail sign
  const mark = h('span', { class: 'cell-mark' }), nm = h('strong', { class: 'sign-name' }), sub = h('span', { class: 'sign-sub' });
  const prof = h('div', { class: 'sign-profile' });
  const sign = h('div', { class: 'sign off' }, h('div', { class: 'sign-head' }, mark, nm), prof, sub);
  // race plate
  const lineT = h('span', { class: 'plate-flow' }, '');
  const spd = digits('speed'), unit = h('span', { class: 'plate-unit' }), clip = 'pc' + Math.random().toString(36).slice(2, 7);
  const plate = h('div', { class: 'plate off' });
  plate.innerHTML = `<svg viewBox="0 0 180 141" aria-hidden="true"><defs><clipPath id="${clip}"><path d="${PLATE}"/></clipPath></defs><path class="p-base" d="${PLATE}"/><g clip-path="url(#${clip})"><rect class="p-strip" x="0" y="108" width="180" height="34"/><rect class="p-flow" x="0" y="108" width="180" height="34"/></g><path class="p-edge" d="${PLATE}"/><g class="p-hole"><circle cx="30" cy="16" r="4"/><circle cx="150" cy="16" r="4"/></g></svg>`;
  plate.append(spd.el, unit, lineT);
  const flow = plate.querySelector('.p-flow');
  // clock
  const clock = digits('clock-t'), goal = h('span', { class: 'clock-goal' }), split = h('div', { class: 'clock-split' });
  const time = h('div', { class: 'clock off' }, h('div', { class: 'clock-face' }, clock.el, goal), split);
  // tricks
  const tName = h('div', { class: 'trick-name' }), tPts = h('span', { class: 'trick-pts' }), tMul = h('span', { class: 'trick-mul' }), tBar = h('i'), air = h('div', { class: 'trick-air off' });
  const trick = h('div', { class: 'trick off', 'aria-live': 'polite' }, tName, h('div', { class: 'trick-row' }, tPts, tMul), h('div', { class: 'trick-bar' }, tBar));
  const hint = h('div', { class: 'hint off', role: 'status' }), toasts = h('div', { class: 'toasts', role: 'status' });
  const el = h('div', { class: 'hud off' }, time, trick, air, hint, toasts, sign, plate);
  root.append(el);

  let pumpT = 0, pumpTx = ''; let trail = null, done = null, dot = null, wide = 0, clockHold = 0, splitT = 0, signT = 0, trickHold = 0, idle = 0;
  const later = (f, ms) => setTimeout(f, ms);

  function setTrail(t, intro) {
    if (trail !== t) {
      trail = t; if (!t) { signT = 0; return; }
      mark.innerHTML = gradeMark(t.grade); setText(nm, t.name); sign.style.setProperty('--grade', GRADE_COLOR[t.grade]);
      const p = t.points, n = p.length / 3, y0 = p[1], y1 = p[(n - 1) * 3 + 1], X = s => (s / t.length * 300).toFixed(1), Y = s => { const k = clamp(Math.round(s / t.length * (n - 1)), 0, n - 1); return (y0 - p[k * 3 + 1]) / Math.max(1, y0 - y1) * 26 + 9; };
      let d = ''; for (let i = 0; i <= 60; i++) d += (i ? 'L' : 'M') + X(i / 60 * t.length) + ' ' + Y(i / 60 * t.length).toFixed(1);
      let ticks = ''; for (const f of t.features) { if (!isJump(f) && f.type !== 'drop' && f.type !== 'rockgarden') continue; const s = (f.s0 + f.s1) / 2, y = Y(s), hgt = f.type === 'rockgarden' ? 3 : clamp(3 + (f.s1 - f.s0) * 0.16, 4, 8); ticks += `M${X(s)} ${(y - 2.2).toFixed(1)}v-${hgt.toFixed(1)}`; }
      prof.innerHTML = `<svg viewBox="-5 0 310 42"><path class="ticks" d="${ticks}"/><path class="all" d="${d}"/><path class="done" d="${d}" pathLength="1000"/><circle class="dot" r="5"/></svg>`;
      done = prof.querySelector('.done'); dot = prof.querySelector('.dot'); trail.__Y = Y;
    }
    if (intro) { wide = 5; const u = save.data.settings.units; setText(sub, `${fmtDist(t.length, u)}, ${fmtHeight(t.drop, u)} down`); }
  }

  return {
    el, setTrail,
    show(v) { toggle(el, 'off', !v); },
    clockStart(run) { clockHold = 0; splitT = 0; toggle(split, 'on', false); setText(goal, goalText(run)); },
    clockStop(res) { clockHold = res ? 0.01 : 0; toggle(time, 'off', true); },
    split(e) { setText(split, e.delta === null ? formatTime(e.time) : (e.delta <= 0 ? '−' : '+') + Math.abs(e.delta).toFixed(2)); toggle(split, 'good', e.delta !== null && e.delta <= 0); toggle(split, 'bad', e.delta > 0); toggle(split, 'on', true); splitT = 3; },
    /** Speed won by pumping, shown on the speed plate itself. */
    pumped(g) { pumpT = 0.9; const mph = save.data.settings.units === 'mph'; pumpTx = `Pump +${(g * (mph ? 2.237 : 3.6)).toFixed(1)}`; },
    landed(r) { setText(tName, (r.label || 'Clean air') + (r.stomp ? ', stomped' : '')); toggle(trick, 'lost', false); if (!reducedMotion()) { trick.classList.remove('hit'); void trick.offsetWidth; trick.classList.add('hit'); } },
    banked(r) { setText(tName, r.count > 1 ? `${r.count} hit line` : r.tricks[0] || 'Banked'); setText(tPts, '+' + r.total.toLocaleString('en')); setText(tMul, ''); toggle(trick, 'bank', true); trickHold = 1.6; },
    dropped(r) { setText(tName, 'Line lost'); setText(tPts, r?.points ? '−' + r.points.toLocaleString('en') : ''); setText(tMul, ''); toggle(trick, 'lost', true); trickHold = 1.4; },
    toast(title, text, icon) {
      const t = h('div', { class: 'toast' }, icon ? h('span', { class: 'toast-ic', html: icon }) : null, h('div', null, h('strong', null, title), text ? h('span', null, text) : null));
      toasts.append(t); while (toasts.children.length > 3) toasts.firstChild.remove(); later(() => t.classList.add('in'), 20); later(() => t.classList.remove('in'), 4600); later(() => t.remove(), 5100);
    },
    hint(parts) { if (!parts) { toggle(hint, 'off', true); return; } hint.replaceChildren(...parts.map(p => Array.isArray(p) ? h('kbd', null, p[0]) : p)); toggle(hint, 'off', false); },
    /** Everything per frame. s: {speed, units, flow, run, trailS, onTrail, combo, airTime, riding} */
    update(dt, s) {
      const mph = s.units === 'mph', v = s.speed * (mph ? 2.23694 : 3.6);
      spd.set(String(Math.round(v))); setText(unit, mph ? 'mph' : 'km/h');
      idle = s.speed > 1.2 || !s.riding ? 0 : idle + dt; toggle(plate, 'off', !s.riding || idle > 2.5);
      pumpT -= dt; const f = Math.round(s.combo.flow * 180); if (flow.__w !== f) { flow.__w = f; flow.setAttribute('width', f); }
      setText(lineT, pumpT > 0 ? pumpTx : s.combo.mult > 1 ? `Flow ×${s.combo.mult.toFixed(1)}` : 'Flow');
      // sign
      if (s.onTrail && trail) signT = 1.5; else signT -= dt;
      wide -= dt; toggle(sign, 'off', !trail || signT <= 0 || (idle > 6 && wide <= 0)); toggle(sign, 'wide', wide > 0);
      if (trail && done) { const k = clamp(s.trailS / trail.length, 0, 1), q = Math.round(k * 1000); if (done.__q !== q) { done.__q = q; done.style.strokeDasharray = q + ' 1000'; dot.setAttribute('cx', (k * 300).toFixed(1)); dot.setAttribute('cy', trail.__Y(k * trail.length).toFixed(1)); } }
      // clock
      if (s.run) { toggle(time, 'off', false); clock.set(formatTime(s.run.time, true)); setText(goal, goalText(s.run)); }
      if (splitT > 0 && (splitT -= dt) <= 0) toggle(split, 'on', false);
      // tricks
      const c = s.combo;
      if (trickHold > 0) { trickHold -= dt; if (c.active) { trickHold = 0; } }
      if (trickHold <= 0) { toggle(trick, 'bank', false); toggle(trick, 'lost', false); if (c.active) { setText(tPts, c.points.toLocaleString('en')); setText(tMul, c.mult > 1 ? '×' + c.mult.toFixed(1) : ''); } }
      toggle(trick, 'off', !(c.active || trickHold > 0)); const b = Math.round(clamp(c.left / WINDOW, 0, 1) * 100); if (tBar.__b !== b) { tBar.__b = b; tBar.style.transform = `scaleX(${b / 100})`; }
      const showAir = s.airTime > 0.7; toggle(air, 'off', !showAir); if (showAir) setText(air, callout(s.trick, s.airTime));
    },
  };
  /** What is happening right now, in degrees, while it happens. */
  function callout(k, t) {
    const D = 57.3, sp = Math.abs(k?.spin || 0) * D, fl = Math.abs(k?.flip || 0) * D, a = []; if (!k) return t.toFixed(1) + ' s';
    if (fl > 100) a.push(`${k.flip > 0 ? 'Backflip' : 'Front flip'} ${Math.round(fl / 10) * 10}°`); if (sp > 35) a.push(`${k.axis ? k.axis + ' ' : 'Spin '}${Math.round(sp / 10) * 10}°`);
    if (Math.abs(k.table) > 0.45) a.push('Tabletop'); else if (Math.abs(k.whip) > 0.45 && sp <= 35) a.push(`Whip ${Math.round(Math.abs(k.whip) * D / 5) * 5}°`);
    if (k.tail > 0.5) a.push(`Tailwhip ${Math.round(k.tail * D / 10) * 10}°`); if (k.bars > 0.5) a.push(`Barspin ${Math.round(k.bars * D / 10) * 10}°`);
    if (k.style) a.push({ nohander: 'No-hander', superman: 'Superman', nofooter: 'No-footer' }[k.style]); return a.length ? a.join(' + ') : t.toFixed(1) + ' s';
  }
  function goalText(run) {
    const t = run.time, g = run.targets; const next = t <= g.gold ? ['Gold', g.gold] : t <= g.silver ? ['Silver', g.silver] : t <= g.bronze ? ['Bronze', g.bronze] : null;
    return next ? `${next[0]} ${formatTime(next[1], true).replace('.0', '')}` : run.best ? `Best ${formatTime(run.best.time, true)}` : 'No medal';
  }
}
