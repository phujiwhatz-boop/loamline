// Jump solver. Everything the bike leaves the ground from is generated here, in the vertical plane of the trail:
// x = metres along the trail, y = metres up. A jump is shaped *from* the flight path, never the other way round.
export const G = 9.81;
export const CRR = 0.032;                    // rolling + suspension loss, a little above a bare tyre so plans stay honest
export const KD = 0.5 * 1.2 * 0.58 / 90;     // air drag / mass for rider + bike

/** Speed after riding ds along slope m (dy/dx) from speed v. `pow` = pedalling W/kg. */
export function rideStep(v, m, ds, pow = 0) {
  const c = 1 / Math.sqrt(1 + m * m), dl = ds / c;
  const v2 = v * v + 2 * dl * (-G * m * c - G * CRR * c - KD * v * v + (pow ? pow / Math.max(v, 2) : 0));
  return Math.sqrt(Math.max(v2, 4));
}

/** Flight from (0,0) sampled on a regular x grid. Returns {y, m, v} arrays (height, slope, speed). */
export function flight(v0, ang, dx, n) {
  const y = new Float32Array(n), m = new Float32Array(n), v = new Float32Array(n);
  let vx = v0 * Math.cos(ang), vy = v0 * Math.sin(ang), Y = 0;
  for (let i = 0; i < n; i++) {
    y[i] = Y; m[i] = vy / vx; v[i] = Math.hypot(vx, vy);
    // midpoint step in x
    const k = KD * v[i], dt = dx / vx, vym = vy - (G + k * vy) * dt / 2, vxm = vx - k * vx * dt / 2;
    Y += vym * dx / vxm; vy -= (G + k * vym) * dt; vx -= k * vxm * dt;
  }
  return { y, m, v };
}

const NV = 17;         // speed window the landing must cover
/**
 * @param o {v, m0, kind:'tabletop'|'gap'|'stepdown'|'stepup'|'drop', L, thMax, load, m1, ds}
 *  v speed at the start of the take-off, m0 slope there, L wanted distance lip -> touchdown, load = extra g in the lip,
 *  m1 slope to run out to.
 * @returns {y:Float32Array (relative, step ds), lip, knuckle, touch, end (metres), vLip, ang, vOut, height} | null
 */
export function solveJump(o) {
  const { ds, kind } = o, LO = o.long ? 0.92 : kind === 'tabletop' ? 0.88 : 0.825, HI = o.long ? 1.09 : 1.125, drop = kind === 'drop';
  const a0 = Math.atan(o.m0);
  const rise = kind === 'stepup' ? o.h : kind === 'stepdown' || drop ? -o.h : -0.01 * o.L;   // knuckle relative to lip
  const buildLip = ang => {
    // circular take-off: radius from the load the rider feels, so big jumps get long mellow lips
    const R = Math.max(drop ? 8 : 4.2, o.v * o.v / (G * o.load)), ys = [0]; let x = 0, y = 0, v = o.v;
    const xe = R * (Math.sin(ang) - Math.sin(a0)), n = Math.max(2, Math.round(xe / ds));
    for (let i = 1; i <= n; i++) { const s = Math.sin(a0) + (Math.sin(ang) - Math.sin(a0)) * i / n, m = s / Math.sqrt(1 - s * s); v = rideStep(v, m, ds); y += m * ds; ys.push(y); }
    return { ys, v, R };
  };
  const N = Math.ceil((o.L * (o.long ? 3.4 : 2.2) + 16 + (o.long ? 30 : 0)) / ds), E0 = o.long ? 1.7 : 1.15;
  const reach = ang => { const l = buildLip(ang), f = flight(l.v, ang, ds, N); let i = 1; while (i < N - 1 && !(f.m[i] < 0 && f.y[i] < rise)) i++; return { l, f, x: i * ds, ok: f.y[i] < rise }; };
  // pick the lip angle that carries the wanted distance
  let lo = drop ? a0 + 0.01 : Math.max(a0 + 0.14, 0.10), hi = drop ? a0 + 0.14 : o.thMax, ang = hi;
  if (reach(hi).x > o.L) { for (let i = 0; i < 14; i++) { ang = (lo + hi) / 2; if (reach(ang).x > o.L) hi = ang; else lo = ang; } }
  const { l, f } = reach(ang), vL = l.v;
  const fam = []; for (let j = 0; j < NV; j++) fam.push(flight(vL * (LO + (HI - LO) * j / (NV - 1)), ang, ds, N));
  // knuckle: where the slowest rider we cater for comes down to knuckle height
  let k = 2; while (k < N - 1 && !(fam[0].m[k] < -0.12 && fam[0].y[k] < rise)) k++;
  if (k >= N - 2) return null;
  const yk = fam[0].y[k], ys = l.ys.slice(), y0 = ys[ys.length - 1], nl = ys.length - 1;
  if (k * ds < 2.2) return null;
  // between lip and knuckle
  const back = 1.75, up = 1.5;                                      // ~60 deg back of the lip, ~56 deg face of the landing
  const hole = kind === 'tabletop' ? 0 : kind === 'stepup' ? 1.0 : drop ? 0.4 : Math.min(2.4, 0.9 + 0.09 * k * ds);
  const floor0 = Math.min(-(y0) * 0.9, -0.5) - hole * 0.4, base = i => { const t = i / k; return t * yk; };
  for (let i = 1; i <= k; i++) {
    const x = i * ds, deck = base(i) - (kind === 'tabletop' ? 0.10 * Math.sin(Math.PI * i / k) : 0);
    if (kind === 'tabletop') { ys.push(y0 + deck); continue; }
    if (o.roll && rise < -0.4) { const u = Math.max(0, x - 0.4), e = yk + 0.12 * (k - i) / k; ys.push(y0 + Math.min(0, Math.max(e, -0.72 * u))); continue; }   // technical trails: no hole, a slow wheel can always roll it
    const pit = Math.max(floor0 + (yk - rise * 0) * 0, -9) + (drop ? yk + 0.3 : Math.min(0, yk)) * (i / k) - hole * 0.3;
    ys.push(y0 + Math.min(deck, Math.max(pit, -back * x, yk - up * (k - i) * ds)));
  }
  // landing: a straight ramp then a constant-radius run-out. Search slope and length for the smallest drop that still
  // gives the expected rider a slope matched touchdown and keeps every rider in the window under the impact limit.
  const n = N - k, S = new Float32Array(n), v1 = f.v[Math.min(N - 1, k + 8)], Ro = Math.max(8, v1 * v1 / (G * (o.gOut || 1.35))), m1 = o.m1, a1 = Math.atan(m1);
  const surf = (b, Lp) => { let a = b, yy = yk; S[0] = yy; for (let i = 1; i < n; i++) { if (i * ds > Lp && a < a1) a = Math.min(a1, a + ds / Math.cos(a) / Ro); yy += Math.tan(a) * ds; S[i] = yy; } };
  const hit = p => { let i = 1; while (i < n - 1 && p.y[k + i] > S[i]) i++; const m = (S[i] - S[i - 1]) / ds, d = Math.atan(p.m[k + i]) - Math.atan(m); return { i, d, efh: (p.v[k + i] * Math.sin(d)) ** 2 / (2 * G) }; };
  const eMax = o.eMax || 1.15; let best = null;
  for (let q = 0; q < 26; q++) {
    const b = -(0.10 + q * (o.long ? 0.033 : 0.026));
    for (let Lp = 1.5; Lp < (o.long || 22); Lp += o.long ? 1.5 : 0.75) {
      surf(b, Lp); const h0 = hit(f); let worst = 0; if (h0.i > n - 4 || h0.efh > E0 || Math.abs(h0.d) > 0.37 || (best && (o.wDrop || 0.6) * Lp * -Math.tan(b) * 0.5 > best.cost)) continue;
      for (let j = 0; j < NV; j += 4) worst = Math.max(worst, hit(fam[j]).efh);
      const dev = Math.abs(h0.d) * 57.3, iE = Math.ceil((Lp + Ro * (Math.sin(a1) - Math.sin(b))) / ds); if (iE >= n - 2) continue;
      const cost = (o.wDrop || 0.6) * (-S[iE] + iE * ds * m1) + 0.35 * Math.max(0, dev - 7) + 3 * Math.max(0, dev - 17) + 60 * Math.max(0, worst - eMax * 0.93) + 40 * Math.max(0, h0.efh - (o.long ? 1.2 : 0.85)) + 0.8 * worst;
      if (!best || cost < best.cost) best = { cost, b, Lp, iE, i0: h0.i, dev, worst, efhN: h0.efh };
    }
  }
  if (globalThis.DBG) console.log(JSON.stringify(best), n, k);
  if (!best || best.dev > 21 || best.efhN > E0 || best.worst > eMax * 1.06) return null;
  surf(best.b, best.Lp); for (let i = 1; i <= best.iE; i++) ys.push(y0 + S[i]);
  for (let p = 0; p < 10; p++) { let prev = ys[nl + k - 4]; for (let q = nl + k - 3; q < nl + k + 4; q++) { const c = ys[q]; ys[q] = (prev + 2 * c + ys[q + 1]) / 4; prev = c; } }   // round the knuckle
  if (o.roll) for (let p = 0; p < 14; p++) { let prev = ys[nl]; for (let q = nl + 1; q < nl + k; q++) { const c = ys[q]; ys[q] = (prev + 2 * c + ys[q + 1]) / 4; prev = c; } }   // and round the foot of the roll-down
  const touch = (k + best.i0) * ds; let v = f.v[k + best.i0] * Math.cos(best.dev / 57.3);
  for (let q = nl + k + best.i0; q < ys.length - 1; q++) v = rideStep(v, (ys[q + 1] - ys[q]) / ds, ds);
  return { y: Float32Array.from(ys), lip: nl * ds, knuckle: (nl + k) * ds, touch: nl * ds + touch, end: (ys.length - 1) * ds, vLip: vL, ang, vOut: v, height: y0, dist: touch, R: l.R, dev: best.dev, efh: best.worst, efhN: best.efhN, beta: best.b };
}
