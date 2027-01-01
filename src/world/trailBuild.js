// Turns a flagged centreline into a rideable trail: speed plan, berms sized to it, and a long profile assembled
// feature by feature from the top down, so every take-off is solved for the speed the bike really has there.
import { G, rideStep, solveJump } from './ballistics.js';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const DS = 0.25;                       // long-profile resolution
const Q = 1 / DS;
export const BERM_IN = 1.0, BERM_CREST = 1.1;   // the bowl starts this far inside the centreline; width of the rolled-over top

function smooth(a, r, passes = 1) {           // box blur, repeated ~ gaussian; ends held
  const n = a.length; let src = a;
  for (let p = 0; p < passes; p++) { const o = new Float32Array(n); let sum = 0; for (let i = -r; i <= r; i++) sum += src[clamp(i, 0, n - 1)]; for (let i = 0; i < n; i++) { o[i] = sum / (2 * r + 1); sum += src[Math.min(n - 1, i + r + 1)] - src[Math.max(0, i - r)]; } src = o; }
  return src;
}

/** Catmull-Rom through the flags, then arc-length resample to 1 m. */
function centreline(p) {
  const n = p.length / 2, D = [], P = (i, k) => p[clamp(i, 0, n - 1) * 2 + k];
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < 12; j++) { const t = j / 12; D.push([0, 1].map(k => { const a = P(i - 1, k), b = P(i, k), c = P(i + 1, k), d = P(i + 2, k); return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t); })); }
  D.push([P(n - 1, 0), P(n - 1, 1)]);
  const xs = [D[0][0]], zs = [D[0][1]]; let acc = 0, L = 0; for (let i = 1; i < D.length; i++) L += Math.hypot(D[i][0] - D[i - 1][0], D[i][1] - D[i - 1][1]);
  const N = Math.round(L), step = L / N; let next = step;
  for (let i = 1; i < D.length; i++) { const dx = D[i][0] - D[i - 1][0], dz = D[i][1] - D[i - 1][1], l = Math.hypot(dx, dz); while (next <= acc + l + 1e-9 && xs.length <= N) { const t = (next - acc) / l; xs.push(D[i - 1][0] + dx * t); zs.push(D[i - 1][1] + dz * t); next += step; } acc += l; }
  while (xs.length <= N) { xs.push(P(n - 1, 0)); zs.push(P(n - 1, 1)); }
  return { x: smooth(Float32Array.from(xs), 2, 2), z: smooth(Float32Array.from(zs), 2, 2) };
}

/** `baked` = {y, vexp, wood, rocky, pit, kick, jumps} from tools/bake_trails.mjs; without it the long profile is solved live (~seconds). */
export function buildTrail(spec, plan, index, baseY, hubs, baked = null) {
  const { x, z } = centreline(plan.p), n = x.length, tx = new Float32Array(n), tz = new Float32Array(n), k = new Float32Array(n);
  x[0] = plan.p[0]; z[0] = plan.p[1];
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = x[b] - x[a], dz = z[b] - z[a], l = Math.hypot(dx, dz); tx[i] = dx / l; tz[i] = dz / l; }
  // arc length is 1 m per sample to within a fraction of a percent; curvature > 0 = left turn
  for (let i = 1; i < n - 1; i++) k[i] = Math.asin(clamp(tz[i - 1] * tx[i + 1] - tx[i - 1] * tz[i + 1], -1, 1)) / 2;
  const ks = smooth(k, 3, 2), features = [];

  // ---- corners -> berms
  const corners = [];
  for (let i = 4; i < n - 4;) {
    if (Math.abs(ks[i]) < 1 / 46) { i++; continue; }
    const sg = Math.sign(ks[i]); let j = i, turn = 0, km = 0; while (j < n - 4 && ks[j] * sg > 1 / 60) { turn += ks[j] * sg; km = Math.max(km, ks[j] * sg); j++; }
    if (turn > 0.38 && i > 6 && j < n - 14) corners.push({ s0: i, s1: j, sg, turn, R: Math.max(8.5, 1 / km) }); i = j + 1;
  }
  const vcap = new Float32Array(n).fill(spec.cruise);
  let wr = 0, big0 = 0;
  corners.forEach((c, i) => {
    const vc = Math.sqrt(G * c.R * 1.32) * 0.93; c.v = Math.min(spec.cruise, vc);
    const need = Math.atan(c.v * c.v / (G * c.R)) * 57.3, big = sstep(0.5, 1.9, c.turn);
    c.phi = clamp(need + 7, 32, 53) * Math.PI / 180;
    c.H = clamp((1.15 + (need - 18) / 26 * 1.5) * spec.berm * (0.72 + 0.4 * big), 0.9, 3.5);
    if (spec.wallride && c.turn > 0.8 && c.turn < 2.2 && c.R > 11 && ++wr % spec.wallride === 0) { c.wall = true; c.phi = 61 * Math.PI / 180; c.H = 3.3; }
    if (!c.wall && c.turn > 0.6 && (spec.woodberm || spec.rockwall)) { big0++; if (spec.rockwall && big0 % spec.rockwall === 0) { c.rock = true; c.phi = Math.max(c.phi, 54 * Math.PI / 180); c.H = Math.max(c.H, 2.6); } else if (spec.woodberm && big0 % spec.woodberm === 0) c.wood = true; }
    c.Rc = c.H / (1 - Math.cos(c.phi)); c.w = c.Rc * Math.sin(c.phi);
    for (let s = Math.max(0, Math.floor(c.s0 - 3)); s <= c.s1; s++) vcap[s] = Math.min(vcap[s], c.v);
  });
  for (let i = n - 2; i >= 0; i--) vcap[i] = Math.min(vcap[i], Math.sqrt(vcap[i + 1] ** 2 + 2 * 3.2));

  // ---- ground target along the line
  const hb = new Float32Array(n); for (let i = 0; i < n; i++) hb[i] = baseY(x[i], z[i]);
  const target = smooth(hb, 9, 3), yEnd = hb[n - 1], M = (n - 1) * Q + 1;
  if (baked && baked.y.length !== M) throw new Error(`${spec.id}: baked profile is stale, run tools/bake_trails.mjs`);
  const y = baked ? baked.y : new Float32Array(M), vexp = baked ? baked.vexp : new Float32Array(n), wood = baked ? baked.wood : new Uint8Array(n), rocky = baked ? baked.rocky : new Float32Array(n), pit = baked ? baked.pit : new Float32Array(n), slab = baked ? baked.slab : new Float32Array(n), kick = baked ? baked.kick : new Float32Array(n);
  if (baked) features.push(...baked.jumps); else solveProfile();
  function solveProfile() {
  // no built trail climbs: fill any dip between here and the next high point (this is what makes the hub run-ins work)
  let fillMax = 0; target[n - 1] = yEnd; for (let i = n - 2; i >= 0; i--) { const f = target[i + 1] + 0.022; if (f > target[i]) { fillMax = Math.max(fillMax, f - target[i]); target[i] = f; } }
  if (!baked) console.log(spec.id, 'max fill', fillMax.toFixed(1), 'm');
  target[0] = hb[0];
  y[0] = hb[0];
  let q = 0, m = -0.05, v = 4.5, cyc = 0, lastEnd = 0, nextCorner = 0, lastCls = '', lastDist = 0, retry = 0, finaleDone = !spec.finale;
  const straightLeft = s => { while (nextCorner < corners.length && corners[nextCorner].s1 < s) nextCorner++; const c = corners[nextCorner]; return (c ? Math.min(c.s0, n - 50) : n - 50) - s; };
  const jumpsOf = { tabletop: 1, gap: 1, stepdown: 1, stepup: 1, drop: 1, box: 1, fin: 1, whaletail: 1 };
  const ROCK = { slab: 1, ledges: 1, rockgarden: 1, roots: 1, fin: 1 }, cls = f => ROCK[f.kind] ? 'rock' : 'air';
  const T = i => target[clamp(Math.round(i), 0, n - 1)];
  const drift = (s, l) => { // sideways miss if the bike leaves at s and flies straight for l metres
    const i = Math.min(n - 2, Math.round(s)), a = Math.min(n - 1, Math.round(s + l)); return Math.abs((x[a] - x[i]) * tz[i] - (z[a] - z[i]) * tx[i]); };
  const step = mm => { const nm = clamp(mm, m - DS / 11, m + DS / 9); m = nm; y[q + 1] = y[q] + m * DS; q++; const s = q * DS, i = Math.min(n - 1, Math.floor(s)); const slow = v < 0.8 * vcap[i]; v = Math.min(vcap[i], rideStep(v, m, DS, slow || spec.order && v < 11 ? 2.6 : 0)); vexp[i] = v; };
  while (q < M - 1) {
    const s = q * DS, room = straightLeft(s), wait = Math.max(5, spec.rest * v);
    if (s > 38 && s >= retry && s - lastEnd > wait && room > 10 && q < M - 40) {
      let placed = false;
      const fin = !finaleDone && n - 50 - s < spec.finale.L * 1.6 + 75, tries = spec.order && s - lastEnd < 45 || fin ? 1 : spec.cycle.length;   // order: a line that builds up keeps its order, even if it has to wait for room
      for (let a = 0; a < tries && !placed; a++) {
        const f = fin ? spec.finale : spec.cycle[spec.order ? Math.min(cyc + a, spec.cycle.length - 1) : (cyc + a) % spec.cycle.length];
        if (spec.alt && a < tries - 1 && cls(f) === lastCls) continue;
        if (jumpsOf[f.kind]) {
          const over = y[q] - T(s + 26), lead = Math.min(8, room * 0.12), mIn = clamp(-0.13 - 0.02 * over, -0.24, -0.10);
          let vv = v, mm = m, yy = 0, nl = Math.round(lead * Q); const pre = [], comp = f.kind === 'box' || f.kind === 'fin' || f.kind === 'whaletail', VM = spec.cruise * 1.04;      // roll-in: a dip that loads the bike before the lip
          if (comp) {                                                       // something built up off the ground first, then a way off the end of it
            const up = f.up || 1, l1 = Math.max(4, vv * Math.sqrt(6 * up / (0.9 * G))), deckL = f.kind === 'whaletail' ? 0 : f.L, dip = f.kind === 'whaletail' ? up * 0.5 : 0, l2 = dip ? Math.max(4, vv * Math.sqrt(6 * dip / (0.9 * G))) : 0, g0 = clamp(m, -0.12, -0.04), tot = Math.round((l1 + deckL + l2) * Q); let p0 = 0;
            for (let i = 1; i <= tot; i++) { const X = i * DS, h = up * sstep(0, l1, X) - dip * sstep(l1 + deckL, l1 + deckL + l2, X), g = m * (1 - sstep(0, 3, X)) + g0 * sstep(0, 3, X); mm = g + (h - p0) / DS; p0 = h; yy += mm * DS; pre.push(yy); vv = Math.min(VM, rideStep(vv, mm, DS, 2)); } nl = tot; mm = g0;
          } else for (let i = 0; i < nl; i++) { mm = clamp(mIn, mm - DS / 12, mm + DS / 12); yy += mm * DS; pre.push(yy); vv = Math.min(spec.cruise * 1.04, rideStep(vv, mm, DS)); }
          if (spec.order) vv *= 0.95;                                       // a real rider never quite has the speed on paper, and these are too big to come up short on
          for (const sc of comp ? [1, 0.85] : spec.order ? [1, 0.75, 0.5, 0.25] : [1, 0.88, 0.76, 0.64]) {
            const kind = f.kind === 'whaletail' ? 'stepdown' : comp ? 'drop' : f.kind; if (vv < 6) break;
            const j = solveJump({ ds: DS, roll: spec.half <= 1.5, kind, v: vv, m0: mm, L: spec.order ? Math.min(f.L * 1.5, vv * vv * Math.sin(2 * f.th) / G * 1.25) : (comp ? f.air || 6 : f.L) * sc, h: (f.h || 0) * sc + (comp && kind === 'stepdown' ? (f.up || 1) * 0.5 : 0), long: spec.long, thMax: (f.th || 0.1) * (0.7 + 0.3 * sc), load: spec.load, m1: clamp((T(s + 60) - T(s + 25)) / 35, spec.order ? -0.2 : -0.11, -0.045), eMax: spec.eMax, wDrop: clamp(0.62 - 0.12 * over, 0.25, 1.4) });
            if (!j || spec.order && j.dist < lastDist * 0.93) continue;
            const len = (comp ? nl * DS : lead) + j.end, ld = comp ? nl * DS : lead; if (len > room - (spec.runout ?? 2) || j.dist < (spec.grade === 'green' ? 2.5 : 4)) continue;
            const dy = y[q] + yy + j.y[j.y.length - 1] - T(s + len); if (dy < -(spec.fill || 4.6) || dy > (spec.fill || 5)) continue;
            const dr = drift(s + ld + j.lip, j.dist); if (dr > (f.hip ? 1.6 : 0.8)) continue;
            const s0 = s, sl = s + ld + j.lip;
            for (let i = 0; i < nl; i++) y[q + 1 + i] = y[q] + pre[i];
            const y1 = y[q + nl]; for (let i = 1; i < j.y.length; i++) y[q + nl + i] = y1 + j.y[i];
            for (let i = Math.floor(s); i <= s + len; i++) { vexp[i] = i < sl ? vv : j.vLip; }
            for (let i = Math.floor(sl - j.lip); i <= sl + (j.knuckle - j.lip); i++) kick[i] = 1;
            if (kind === 'drop' && !comp) for (let i = Math.floor(sl - 5); i <= sl; i++) wood[i] = 1;
            if (comp) for (let i = Math.ceil(s); i <= sl; i++) { (f.kind === 'fin' ? slab : wood)[i] = 1; kick[i] = 1; }
            if (f.wood) for (let i = Math.ceil(sl - j.lip * 0.92); i <= sl; i++) wood[i] = 1;
            features.push({ type: kind === 'stepdown' && comp ? 'gap' : kind, sub: comp ? f.kind : f.wood ? 'kicker' : undefined, b0: comp ? s : f.wood ? sl - j.lip * 0.95 : undefined, hw: f.hw, s0, s1: s + len, dir: 0, size: j.dist, label: f.hip && dr > 0.5 ? 'hip' : comp && kind === 'stepdown' ? 'double' : kind === 'gap' ? 'double' : kind, sLip: sl, sKnuckle: s + ld + j.knuckle, sTouch: s + ld + j.touch, vLip: j.vLip, ang: j.ang, lipH: j.height, efh: j.efhN, efhMax: j.efh, dev: j.dev });
            q += nl + j.y.length - 1; m = (y[q] - y[q - 1]) / DS; lastDist = j.dist; v = Math.min(j.vOut, spec.cruise * 1.08); placed = true; break;
          }
        } else if (f.kind === 'slab') {
          // A rock roll-in: round the crest, commit to the face, and a transition at the bottom wide enough to squash.
          const th = f.th || 0.55, h = f.h || 2.4, Rc = Math.max(5, v * v / (G * 0.9)), Rb = Math.max(7, v * v / (G * 1.1)), g1 = clamp(m, -0.14, -0.05); let mm = m, yy = 0, vv = v, face = true; const prof = [];
          while (prof.length < 240) {
            const down = Math.tan(th), need = (down - -g1) * Rb * 0.5 * (down + -g1); // height the bottom transition will use up
            if (face && -yy > Math.max(0.3, h - need)) face = false;
            mm = face ? Math.max(-down, mm - DS / Rc) : Math.min(g1, mm + DS / Rb); yy += mm * DS; prof.push(yy); vv = Math.min(spec.cruise * 1.25, rideStep(vv, mm, DS)); if (!face && mm >= g1) break;
          }
          const len = prof.length * DS; if (len > room - Math.max(3, spec.runout || 0) || prof.length > 236) continue; const dy = y[q] + yy - T(s + len); if (dy < -4.2) continue;
          for (let i = 0; i < prof.length; i++) y[q + 1 + i] = y[q] + prof[i];
          for (let i = Math.floor(s); i <= s + len; i++) { vexp[i] = v; slab[i] = 1; }
          features.push({ type: 'slab', s0: s, s1: s + len, dir: 0, size: -yy, label: 'rock slab' }); q += prof.length; m = mm; v = Math.min(vv, spec.cruise * 1.1); placed = true;
        } else if (f.kind === 'ledges') {
          // A staircase of knee-high steps at an even beat. Rolled slowly they thud; at pace each one is a small, tidy drop.
          const gapL = clamp(v * 0.62, 4, 6.5), N = Math.min(f.L, Math.floor((room - 4) / gapL)), h = f.h || 0.36; if (N < 2) continue;
          const g0 = clamp((T(s + N * gapL) - y[q]) / (N * gapL) + h / gapL, -0.09, -0.02), y0 = y[q], cnt = Math.round(N * gapL * Q), m0 = m; let yl = y0; if (y0 + (g0 * gapL - h) * N - T(s + N * gapL) < -4) continue;
          for (let i = 1; i <= cnt; i++) { const e = sstep(0, 2, i * DS); yl += (m0 + (g0 - m0) * e) * DS; const u = i * DS / gapL, k = Math.floor(u); y[q + i] = yl - h * (k + sstep(0.70, 0.96, u - k)); }
          for (let i = Math.floor(s); i <= s + N * gapL; i++) { vexp[i] = v; slab[i] = 1; }
          features.push({ type: 'ledges', s0: s, s1: s + N * gapL, dir: 0, size: h, label: N + ' ledges', count: N }); q += cnt; m = g0; placed = true;
        } else if (f.kind === 'coaster' || f.kind === 'aframe') {
          { const last = corners[nextCorner - 1]; if (last && s - last.s1 < 7) continue; }                       // arrive straight
          // Boardwalk. Coaster: up onto trestles, over the humps, back down. A-frame: one big up-and-over.
          const af = f.kind === 'aframe', up = f.h || (af ? 1.3 : 0.9), le = af ? 0 : Math.max(4, v * Math.sqrt(6 * up / (0.85 * G))), lam = af ? Math.max(8, v * Math.sqrt(up * 19.74 / (1.05 * G))) : clamp(v * 1.3, 9, 14), N = af ? 1 : Math.min(f.L, Math.floor((room - 5 - 2 * le) / lam)); if (N < 1 || (!af && N < 2)) continue;
          const L = 2 * le + N * lam; if (L > room - 4) continue; const A = af ? up / 2 : Math.min(0.42, 0.8 * G * lam * lam / (39.5 * v * v)), g0 = clamp((T(s + L) - y[q]) / L, -spec.gmax, -0.03), m0 = m, cnt = Math.round(L * Q); let yl = y[q];
          for (let i = 1; i <= cnt; i++) { const X = i * DS, e = sstep(0, 4, X); yl += (m0 + (g0 - m0) * e) * DS; const u = clamp(X - le, 0, N * lam); y[q + i] = yl + (af ? 0 : up * (sstep(0, le, X) - sstep(L - le, L, X))) + A * (1 - Math.cos(2 * Math.PI * u / lam)); }
          for (let i = Math.ceil(s); i <= s + L; i++) { vexp[i] = v; wood[i] = 1; kick[i] = af ? 1 : 0; }
          features.push({ type: f.kind, s0: s, s1: s + L, b0: s, hw: f.hw, dir: 0, size: af ? up : 2 * A + up, label: af ? 'A-frame' : 'boardwalk', count: N }); q += cnt; m = (y[q] - y[q - 1]) / DS; placed = true;
        } else if (f.kind === 'roller') {
          const lam = clamp(v * 1.3, 9, 15), N = Math.min(f.L, Math.floor((room - 4) / lam)); if (N < 2) continue;
          const A = Math.min(0.5, 0.95 * G * lam * lam / (39.5 * v * v)), g0 = clamp((T(s + N * lam) - y[q]) / (N * lam), -spec.gmax, -0.03), m0 = m, cnt = Math.round(N * lam * Q), y0 = y[q];
          const s0 = s; let yl = y0; for (let i = 1; i <= cnt; i++) { const e = sstep(0, 5, i * DS); yl += (m0 + (g0 - m0) * e) * DS; y[q + i] = yl + A * (1 - Math.cos(2 * Math.PI * i * DS / lam)); }
          for (let i = Math.floor(s); i <= s + N * lam; i++) vexp[i] = v;
          features.push({ type: 'roller', s0, s1: s + N * lam, dir: 0, size: 2 * A, label: N + ' rollers', count: N }); q += cnt; m = g0; placed = true;
        } else {                                                             // rock garden, bridge: the grade carries on, the surface changes
          const clear = f.kind === 'bridge' ? spec.clear ?? 11 : 0, last = corners[nextCorner - 1]; if (clear && last && s - last.s1 < clear) continue;   // a bridge has edges: give riders time to straighten up first
          const L = Math.min(f.L, room - 3 - clear * 0.6); if (L < 9) continue; const i0 = Math.round(s) + 1, i1 = Math.round(s + L);
          if (f.kind === 'skinny' || f.kind === 'roots') { /* laid on the tread afterwards, from the feature list */ } else if (f.kind === 'bridge') { for (let i = i0; i <= i1; i++) { wood[i] = 1; pit[i] = sstep(0, 3, Math.min(i - i0, i1 - i)); } } else for (let i = i0; i <= i1; i++) rocky[i] = sstep(-0.5, 3, Math.min(i - i0, i1 - i));
          features.push({ type: f.kind, s0: i0, s1: i1, dir: 0, size: f.h || L, label: f.kind === 'skinny' ? (f.log ? 'log ride' : 'skinny') : f.kind, log: f.log });
          const qe = Math.min(M - 1, Math.round(i1 * Q)); while (q < qe) step(clamp((T(q * DS + 24) - y[q]) / 24, -spec.gmax, -0.01)); placed = true;
        }
        if (placed) { cyc += a + 1; lastEnd = q * DS; lastCls = cls(f); if (fin) finaleDone = true; }
      }
      if (placed) continue; if (spec.order) retry = s + 3;
    }
    const look = s > n - 60 ? 12 : 22, left = n - 1 - s;
    step(clamp((T(s + look) - y[q]) / Math.min(look, Math.max(4, left)), -spec.gmax * 1.15, 0.05));
  }
  // land exactly on the hub pad
  const err = yEnd - y[M - 1]; const tail = Math.min(M - 1, 110 * Q); for (let i = 0; i <= tail; i++) { y[M - 1 - tail + i] += err * sstep(0, 1, i / tail); }
  if (!vexp[0]) vexp[0] = 4.5; for (let i = 1; i < n; i++) if (!vexp[i]) vexp[i] = vexp[i - 1];
  }
  const solved = { y, vexp, wood, rocky, pit, slab, kick: kick.slice(), jumps: features.map(f => ({ ...f })) };

  // ---- cross-section tables, 1 m
  const half = new Float32Array(n), ampL = new Float32Array(n), ampR = new Float32Array(n), bWood = new Float32Array(n), bt = [0, 1].map(() => ({ Rc: new Float32Array(n).fill(6), w: new Float32Array(n).fill(3), tan: new Float32Array(n) }));
  for (let i = 0; i < n; i++) half[i] = spec.half + (kick[i] || slab[i] ? 0.35 : 0);
  // side: how far a raised deck stands above the ground beside it. strip: height of a log or plank line down the middle of the tread. root: roots across it.
  const side = new Float32Array(n), strip = new Float32Array(n), root = new Float32Array(n), bRock = new Float32Array(n);
  for (const f of features) {
    const a = Math.max(0, Math.floor(f.s0)), b = Math.min(n - 1, Math.ceil(f.s1));
    if (f.type === 'skinny') for (let i = a; i <= b; i++) strip[i] = f.size * sstep(0, 3, Math.min(i - a, b - i));
    if (f.type === 'roots') for (let i = a; i <= b; i++) root[i] = sstep(-0.5, 2, Math.min(i - a, b - i));
    if (f.b0 === undefined) continue; const e1 = Math.min(f.sLip ?? f.s1, n - 1), Y = s => y[Math.min(M - 1, Math.round(s * Q))], y0 = Y(f.b0), g = (Y(f.s1) - y0) / (f.s1 - f.b0);
    for (let i = Math.max(0, Math.ceil(f.b0)); i <= e1; i++) { side[i] = clamp(Y(i) - y0 - g * (i - f.b0) - 0.06, 0, (f.sub === 'fin' ? 1.6 : f.type === 'coaster' || f.type === 'aframe' ? 1.4 : 2.4) * ({ green: 0.35, blue: 0.7 }[spec.grade] || 1)); if (f.hw) half[i] = f.hw; }
  }
  corners.forEach(c => {
    const ramp = clamp(c.R * 0.6, 7, 11), a = c.sg > 0 ? ampR : ampL, b = bt[c.sg > 0 ? 1 : 0];        // left turn -> wall on the right
    for (let i = Math.max(0, Math.floor(c.s0 - ramp)); i <= Math.min(n - 1, c.s1 + ramp); i++) {
      const e = Math.min(sstep(c.s0 - ramp, c.s0 + 2, i), 1 - sstep(c.s1 - 2, c.s1 + ramp, i)); if (e <= a[i]) continue;
      a[i] = e; b.Rc[i] = c.Rc; b.w[i] = c.w; b.tan[i] = Math.tan(c.phi); if (c.wall || c.wood) bWood[i] = 1; if (c.rock) bRock[i] = 1; half[i] = Math.max(half[i], spec.half + 0.5 * e);
    }
    features.push({ wood: c.wall || c.wood ? 1 : 0, rock: c.rock ? 1 : 0, type: c.wall ? 'wallride' : 'berm', s0: c.s0 - 4, s1: c.s1 + 4, dir: c.sg, size: c.H, label: c.wall ? 'wallride' : c.rock ? 'rock wall' : c.wood ? 'wooden berm' : 'berm', R: c.R, bank: c.phi * 57.3, v: c.v });
  });
  const yG = smooth(y, 14, 3);                                               // built ground without the jumps
  const lift = new Float32Array(n); for (let i = 0; i < n; i++) { let a = 0; for (let j = -3; j <= 3; j++) { const t = clamp(i * Q + j, 0, M - 1); a = Math.max(a, Math.abs(y[t] - yG[t])); } lift[i] = a; }
  const pts = new Float32Array(n * 3), end = new Float32Array(n); for (let i = 0; i < n; i++) { pts[i * 3] = x[i]; pts[i * 3 + 1] = y[i * Q]; pts[i * 3 + 2] = z[i]; end[i] = sstep(0, 7, Math.min(i, n - 1 - i)); }
  // plateau (P) and fade (F) of the built section on each side; the inside of a bend must stay short of the centre of curvature
  const PL = new Float32Array(n), PR = new Float32Array(n), FL = new Float32Array(n), FR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (const [P, F, a, b, sg] of [[PL, FL, ampL, bt[0], 1], [PR, FR, ampR, bt[1], -1]]) {
      const hc = b.Rc[i] - Math.sqrt(Math.max(0, b.Rc[i] ** 2 - b.w[i] ** 2)); let p = half[i] + (slab[i] ? 1.5 : 0.7), f = 2.8 + 1.25 * lift[i];
      p += a[i] * Math.max(0, b.w[i] - BERM_IN + BERM_CREST - p); f += a[i] * Math.max(0, hc / 0.62 + 1 - f);
      const kin = Math.max(0, ks[i] * sg), lim = kin > 0.004 ? 0.84 / kin : 99; if (p + f > lim) f = Math.max(2, lim - p); P[i] = p; F[i] = f;
    }
  }
  for (const A of [PL, PR, FL, FR]) A.set(smooth(A, 2, 1));
  features.sort((a, b) => a.s0 - b.s0);
  const conn = SPEC_CONNECT(plan, index);
  return { id: index, key: spec.id, name: spec.name, grade: spec.grade, color: spec.color, blurb: spec.blurb, length: n - 1, drop: y[0] - y[M - 1], from: plan.from, to: plan.to, connects: conn, points: pts, half, widths: half.map(h => h * 2), features,
    start: { x: x[0], y: y[0], z: z[0], heading: Math.atan2(tx[3], tz[3]) }, n, x, z, tx, tz, k: ks, y, yG, vexp, wood, rocky, pit, slab, side, strip, root, bRock, lift, end, ampL, ampR, bL: bt[0], bR: bt[1], bWood, PL, PR, FL, FR, kick: smooth(kick, 1, 1), spec, solved };
}
let allPlans = null; export const setPlans = a => { allPlans = a; };
const SPEC_CONNECT = (plan) => allPlans.flatMap((p, i) => p.from === plan.to ? [i] : []);
