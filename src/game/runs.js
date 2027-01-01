// Timed runs. Ride through any trail's start gate and the clock starts; reach the bottom and it stops.
// No DOM and no THREE here, so node tests can drive it.
import { clamp } from '../core/rng.js';

// Average speed (m/s) that earns gold. Tight, steep trails are slower even when ridden well.
const GOLD_SPEED = { green: 9.8, blue: 11.0, black: 10.6, doubleblack: 9.8 };
export function targets(trail) {
  const pitch = clamp(trail.drop / Math.max(1, trail.length), 0.05, 0.4);
  const v = (GOLD_SPEED[trail.grade] || 10.5) * (0.86 + pitch * 0.9);       // steeper means faster
  const gold = trail.length / v, round = t => Math.round(t);
  return { gold: round(gold), silver: round(gold * 1.16), bronze: round(gold * 1.42) };
}
export const medalFor = (t, tg) => t <= tg.gold ? 'gold' : t <= tg.silver ? 'silver' : t <= tg.bronze ? 'bronze' : null;
export const MEDAL_RANK = { bronze: 1, silver: 2, gold: 3 };
export function formatTime(t, tenthsOnly) {
  if (!(t >= 0)) return '–'; const m = Math.floor(t / 60), s = t - m * 60;
  const txt = tenthsOnly ? (Math.floor(s * 10) / 10).toFixed(1) : (Math.floor(s * 100) / 100).toFixed(2);
  return m + ':' + (s < 10 ? '0' : '') + txt;
}

// Closest point of a trail's centreline to (x,z), searched around a previous arc length so switchbacks can't alias.
export function project(trail, x, z, hint, window, out) {
  const p = trail.points, n = p.length / 3, step = trail.length / (n - 1);
  const a = Math.max(0, Math.floor((hint - window) / step)), b = Math.min(n - 1, Math.ceil((hint + window) / step));
  let best = 1e18, bi = a;
  for (let i = a; i <= b; i++) { const dx = p[i * 3] - x, dz = p[i * 3 + 2] - z, d = dx * dx + dz * dz; if (d < best) { best = d; bi = i; } }
  out.s = bi * step; out.d = Math.sqrt(best); return out;
}

const START_S = 5, FINISH_MARGIN = 10, LEAVE_D = 25, LEAVE_T = 5;

export function createRuns(world, save, emit) {
  const byId = new Map(world.trails.map(t => [t.id, t]));
  const tg = new Map(world.trails.map(t => [t.id, targets(t)]));
  const pr = { s: 0, d: 0 }, gates = new Map();
  let run = null, away = 0, near = null;

  function begin(trail, s) {
    run = { trail, time: 0, s, splits: [], next: 1, crashed: false, cased: 0, tables: 0, targets: tg.get(trail.id), best: save.data.best[trail.id] || null };
    away = 0; emit('runstart', run);
  }
  function cancel(why) { if (!run) return; const r = run; run = null; emit('runcancel', { run: r, why }); }
  function finish() {
    const r = run; run = null; const medal = medalFor(r.time, r.targets), prev = r.best;
    const record = !prev || r.time < prev.time;
    const res = { trail: r.trail, time: r.time, medal, prev: prev ? prev.time : null, record, splits: r.splits.slice(), crashed: r.crashed, cased: r.cased, tables: r.tables, targets: r.targets };
    if (record) { save.data.best[r.trail.id] = { time: +r.time.toFixed(2), splits: r.splits.map(v => +v.toFixed(2)), medal }; save.touch(); }
    emit('finish', res);
  }
  return {
    get active() { return run; }, targets: id => tg.get(id), cancel, trail: id => byId.get(id),
    /** pos: bike position; nearest: {id,s,d} or null (cheap to refresh at ~10 Hz) */
    update(dt, pos, speed, nearest) {
      if (run) {
        run.time += dt;
        project(run.trail, pos.x, pos.z, run.s, 45, pr);
        if (pr.d < LEAVE_D) { away = 0; run.s = pr.s; } else if ((away += dt) > LEAVE_T) { cancel('left'); }
      }
      if (run) {
        const L = run.trail.length;
        if (run.next <= 2 && run.s >= L * run.next / 3) {
          const t = run.time, ref = run.best?.splits?.[run.next - 1]; run.splits.push(t);
          emit('split', { index: run.next, time: t, delta: ref ? t - ref : null, run }); run.next++;
        }
        if (run.s >= L - FINISH_MARGIN) finish();
      }
      // A start gate counts once: armed while near the top of a trail, fired when arc length passes START_S
      // going downhill on the tread. Trails that begin at a fork are first seen a few metres in, so arm late.
      if (nearest && nearest.d < 8) {
        const t = byId.get(nearest.id), g = gates.get(nearest.id) || { s: nearest.s, armed: nearest.s < START_S + 15 };
        if (nearest.s < START_S) g.armed = true;
        if (t?.spec?.loop && nearest.s < g.s - t.length / 2) { g.armed = true; g.s = 0; }      // round again: every lap is a run
        if (t && g.armed && nearest.s >= START_S && nearest.s > g.s && speed > 0.8) {
          g.armed = false;
          if (run && run.trail !== t && (away > 0 || run.s > run.trail.length - 60)) cancel('switch');
          if (run && run.trail === t && run.time > 3) cancel('restart');
          if (!run) begin(t, nearest.s);
        }
        g.s = nearest.s; gates.set(nearest.id, g);
      }
      if (near !== null && near !== nearest?.id) gates.delete(near);
      near = nearest ? nearest.id : null;
    },
    forget() { gates.clear(); },
  };
}
