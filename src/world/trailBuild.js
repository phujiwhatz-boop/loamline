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
  let wr = 0;
  corners.forEach((c, i) => {
    const vc = Math.sqrt(G * c.R * 1.32) * 0.93; c.v = Math.min(spec.cruise, vc);
    const need = Math.atan(c.v * c.v / (G * c.R)) * 57.3, big = sstep(0.5, 1.9, c.turn);
    c.phi = clamp(need + 7, 32, 53) * Math.PI / 180;
    c.H = clamp((1.15 + (need - 18) / 26 * 1.5) * spec.berm * (0.72 + 0.4 * big), 0.9, 3.5);
    if (spec.wallride && c.turn > 0.8 && c.turn < 2.2 && c.R > 11 && ++wr % spec.wallride === 0) { c.wall = true; c.phi = 61 * Math.PI / 180; c.H = 3.3; }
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
  let q = 0, m = -0.05, v = 4.5, cyc = 0, lastEnd = 0, nextCorner = 0;
  const straightLeft = s => { while (nextCorner < corners.length && corners[nextCorner].s1 < s) nextCorner++; const c = corners[nextCorner]; return (c ? Math.min(c.s0, n - 50) : n - 50) - s; };
  const jumpsOf = { tabletop: 1, gap: 1, stepdown: 1, stepup: 1, drop: 1 };
  const T = i => target[clamp(Math.round(i), 0, n - 1)];
  const drift = (s, l) => { // sideways miss if the bike leaves at s and flies straight for l metres
    const i = Math.min(n - 2, Math.round(s)), a = Math.min(n - 1, Math.round(s + l)); return Math.abs((x[a] - x[i]) * tz[i] - (z[a] - z[i]) * tx[i]); };
  const step = mm => { const nm = clamp(mm, m - DS / 11, m + DS / 9); m = nm; y[q + 1] = y[q] + m * DS; q++; const s = q * DS, i = Math.min(n - 1, Math.floor(s)); const slow = v < 0.8 * vcap[i]; v = Math.min(vcap[i], rideStep(v, m, DS, slow ? 2.6 : 0)); vexp[i] = v; };
  while (q < M - 1) {
    const s = q * DS, room = straightLeft(s), wait = Math.max(5, spec.rest * v);
    if (s > 38 && s - lastEnd > wait && room > 10 && q < M - 40) {
      let placed = false;
      for (let a = 0; a < spec.cycle.length && !placed; a++) {
        const f = spec.cycle[(cyc + a) % spec.cycle.length];
        if (jumpsOf[f.kind]) {
          const over = y[q] - T(s + 26), lead = Math.min(8, room * 0.12), mIn = clamp(-0.13 - 0.02 * over, -0.24, -0.10);
          let vv = v, mm = m, yy = 0, nl = Math.round(lead * Q); const pre = [];      // roll-in: a dip that loads the bike before the lip
          for (let i = 0; i < nl; i++) { mm = clamp(mIn, mm - DS / 12, mm + DS / 12); yy += mm * DS; pre.push(yy); vv = Math.min(spec.cruise * 1.04, rideStep(vv, mm, DS)); }
          for (const sc of [1, 0.88, 0.76, 0.64]) {
            const kind = f.kind; if (vv < 6) break;
            const j = solveJump({ ds: DS, roll: spec.half <= 1.5, kind, v: vv, m0: mm, L: f.L * sc, h: (f.h || 0) * sc, thMax: (f.th || 0.1) * (0.7 + 0.3 * sc), load: spec.load, m1: clamp((T(s + 60) - T(s + 25)) / 35, -0.11, -0.045), eMax: spec.eMax, wDrop: clamp(0.62 - 0.12 * over, 0.25, 1.4) });
            if (!j) continue;
            const len = lead + j.end; if (len > room - (spec.runout ?? 2) || j.dist < (spec.grade === 'green' ? 2.5 : 4)) continue;
            const dy = y[q] + yy + j.y[j.y.length - 1] - T(s + len); if (dy < -4.6 || dy > 5) continue;
            const dr = drift(s + lead + j.lip, j.dist); if (dr > (f.hip ? 1.25 : 0.8)) continue;
            const s0 = s, sl = s + lead + j.lip;
            for (let i = 0; i < nl; i++) y[q + 1 + i] = y[q] + pre[i];
            const y1 = y[q + nl]; for (let i = 1; i < j.y.length; i++) y[q + nl + i] = y1 + j.y[i];
            for (let i = Math.floor(s); i <= s + len; i++) { vexp[i] = i < sl ? vv : j.vLip; }
            for (let i = Math.floor(sl - j.lip); i <= sl + (j.knuckle - j.lip); i++) kick[i] = 1;
            if (kind === 'drop') for (let i = Math.floor(sl - 5); i <= sl; i++) wood[i] = 1;
            features.push({ type: kind, s0, s1: s + len, dir: 0, size: j.dist, label: f.hip && dr > 0.5 ? 'hip' : kind === 'gap' ? 'double' : kind, sLip: sl, sKnuckle: s + lead + j.knuckle, sTouch: s + lead + j.touch, vLip: j.vLip, ang: j.ang, lipH: j.height, efh: j.efhN, efhMax: j.efh, dev: j.dev });
            q += nl + j.y.length - 1; m = (y[q] - y[q - 1]) / DS; v = Math.min(j.vOut, spec.cruise * 1.08); placed = true; break;
          }
        } else if (f.kind === 'slab') {
          // A rock roll-in: round the crest, commit to the face, and a transition at the bottom wide enough to squash.
          const th = f.th || 0.55, h = f.h || 2.4, Rc = Math.max(5, v * v / (G * 0.9)), Rb = Math.max(7, v * v / (G * 1.1)), g1 = clamp(m, -0.14, -0.05); let mm = m, yy = 0, vv = v, face = true; const prof = [];
          while (prof.length < 240) {
            const down = Math.tan(th), need = (down - -g1) * Rb * 0.5 * (down + -g1); // height the bottom transition will use up
            if (face && -yy > Math.max(0.3, h - need)) face = false;
            mm = face ? Math.max(-down, mm - DS / Rc) : Math.min(g1, mm + DS / Rb); yy += mm * DS; prof.push(yy); vv = Math.min(spec.cruise * 1.25, rideStep(vv, mm, DS)); if (!face && mm >= g1) break;
          }
          const len = prof.length * DS; if (len > room - 3 || prof.length > 236) continue; const dy = y[q] + yy - T(s + len); if (dy < -4.2) continue;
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
        } else if (f.kind === 'roller') {
          const lam = clamp(v * 1.3, 9, 15), N = Math.min(f.L, Math.floor((room - 4) / lam)); if (N < 2) continue;
          const A = Math.min(0.5, 0.95 * G * lam * lam / (39.5 * v * v)), g0 = clamp((T(s + N * lam) - y[q]) / (N * lam), -spec.gmax, -0.03), m0 = m, cnt = Math.round(N * lam * Q), y0 = y[q];
          const s0 = s; let yl = y0; for (let i = 1; i <= cnt; i++) { const e = sstep(0, 5, i * DS); yl += (m0 + (g0 - m0) * e) * DS; y[q + i] = yl + A * (1 - Math.cos(2 * Math.PI * i * DS / lam)); }
          for (let i = Math.floor(s); i <= s + N * lam; i++) vexp[i] = v;
          features.push({ type: 'roller', s0, s1: s + N * lam, dir: 0, size: 2 * A, label: N + ' rollers', count: N }); q += cnt; m = g0; placed = true;
        } else {                                                             // rock garden, bridge: the grade carries on, the surface changes
          const clear = f.kind === 'bridge' ? spec.clear ?? 11 : 0, last = corners[nextCorner - 1]; if (clear && last && s - last.s1 < clear) continue;   // a bridge has edges: give riders time to straighten up first
          const L = Math.min(f.L, room - 3 - clear * 0.6); if (L < 9) continue; const i0 = Math.round(s) + 1, i1 = Math.round(s + L);
          if (f.kind === 'bridge') { for (let i = i0; i <= i1; i++) { wood[i] = 1; pit[i] = sstep(0, 3, Math.min(i - i0, i1 - i)); } } else for (let i = i0; i <= i1; i++) rocky[i] = sstep(-0.5, 3, Math.min(i - i0, i1 - i));
          features.push({ type: f.kind, s0: i0, s1: i1, dir: 0, size: L, label: f.kind });
          const qe = Math.min(M - 1, Math.round(i1 * Q)); while (q < qe) step(clamp((T(q * DS + 24) - y[q]) / 24, -spec.gmax, -0.01)); placed = true;
        }
        if (placed) { cyc += a + 1; lastEnd = q * DS; }
      }
      if (placed) continue;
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
  for (let i = 0; i < n; i++) half[i] = spec.half + (kick[i] ? 0.35 : 0);
  corners.forEach(c => {
    const ramp = clamp(c.R * 0.6, 7, 11), a = c.sg > 0 ? ampR : ampL, b = bt[c.sg > 0 ? 1 : 0];        // left turn -> wall on the right
    for (let i = Math.max(0, Math.floor(c.s0 - ramp)); i <= Math.min(n - 1, c.s1 + ramp); i++) {
      const e = Math.min(sstep(c.s0 - ramp, c.s0 + 2, i), 1 - sstep(c.s1 - 2, c.s1 + ramp, i)); if (e <= a[i]) continue;
      a[i] = e; b.Rc[i] = c.Rc; b.w[i] = c.w; b.tan[i] = Math.tan(c.phi); if (c.wall) bWood[i] = 1; half[i] = Math.max(half[i], spec.half + 0.5 * e);
    }
    features.push({ type: c.wall ? 'wallride' : 'berm', s0: c.s0 - 4, s1: c.s1 + 4, dir: c.sg, size: c.H, label: c.wall ? 'wallride' : 'berm', R: c.R, bank: c.phi * 57.3, v: c.v });
  });
  const yG = smooth(y, 14, 3);                                               // built ground without the jumps
  const lift = new Float32Array(n); for (let i = 0; i < n; i++) { let a = 0; for (let j = -3; j <= 3; j++) { const t = clamp(i * Q + j, 0, M - 1); a = Math.max(a, Math.abs(y[t] - yG[t])); } lift[i] = a; }
  const pts = new Float32Array(n * 3), end = new Float32Array(n); for (let i = 0; i < n; i++) { pts[i * 3] = x[i]; pts[i * 3 + 1] = y[i * Q]; pts[i * 3 + 2] = z[i]; end[i] = sstep(0, 7, Math.min(i, n - 1 - i)); }
  // plateau (P) and fade (F) of the built section on each side; the inside of a bend must stay short of the centre of curvature
  const PL = new Float32Array(n), PR = new Float32Array(n), FL = new Float32Array(n), FR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (const [P, F, a, b, sg] of [[PL, FL, ampL, bt[0], 1], [PR, FR, ampR, bt[1], -1]]) {
      const hc = b.Rc[i] - Math.sqrt(Math.max(0, b.Rc[i] ** 2 - b.w[i] ** 2)); let p = half[i] + 0.7, f = 2.8 + 1.25 * lift[i];
      p += a[i] * Math.max(0, b.w[i] - BERM_IN + BERM_CREST - p); f += a[i] * Math.max(0, hc / 0.62 + 1 - f);
      const kin = Math.max(0, ks[i] * sg), lim = kin > 0.004 ? 0.84 / kin : 99; if (p + f > lim) f = Math.max(2, lim - p); P[i] = p; F[i] = f;
    }
  }
  for (const A of [PL, PR, FL, FR]) A.set(smooth(A, 2, 1));
  features.sort((a, b) => a.s0 - b.s0);
  const conn = SPEC_CONNECT(plan, index);
  return { id: index, key: spec.id, name: spec.name, grade: spec.grade, color: spec.color, blurb: spec.blurb, length: n - 1, drop: y[0] - y[M - 1], from: plan.from, to: plan.to, connects: conn, points: pts, half, widths: half.map(h => h * 2), features,
    start: { x: x[0], y: y[0], z: z[0], heading: Math.atan2(tx[3], tz[3]) }, n, x, z, tx, tz, k: ks, y, yG, vexp, wood, rocky, pit, slab, lift, end, ampL, ampR, bL: bt[0], bR: bt[1], bWood, PL, PR, FL, FR, kick: smooth(kick, 1, 1), spec, solved };
}
let allPlans = null; export const setPlans = a => { allPlans = a; };
const SPEC_CONNECT = (plan) => allPlans.flatMap((p, i) => p.from === plan.to ? [i] : []);
