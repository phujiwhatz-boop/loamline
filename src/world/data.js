// The mountain as pure data: no DOM, no GL, no THREE. Physics, scatter and meshes all read the same functions, so what
// you see is what you ride. Height = graded B-spline terrain, overridden near trails by analytic cross-sections in (s,d).
import { mulberry, hash2, clamp, lerp, smoothstep, damp } from '../core/rng.js';
import { WORLD_SIZE, SEED } from '../core/config.js';
import { HUBS, PLAN } from './trailPlan.js';
import { SPECS } from './trailSpecs.js';
import { buildTrail, setPlans, BERM_IN, BERM_CREST } from './trailBuild.js';

export const LAKE_Y = 18, RIBBON_MARGIN = 1.0;
export const LAKE = { x: 560, z: 1745, rx: 330, rz: 185 };
const HALF = WORLD_SIZE / 2, CELL = 4, NG = WORLD_SIZE / CELL;       // trail lookup cells
const ss = smoothstep;

async function readBin(name) {
  const url = new URL('../../assets/world/' + name, import.meta.url);
  if (typeof process !== 'undefined' && process.versions?.node) { const fs = await import('node:fs/promises'); const b = await fs.readFile(url); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
  const r = await fetch(url); if (!r.ok) throw new Error(name + ' ' + r.status); return r.arrayBuffer();
}
const LIVE = typeof globalThis.LOAMLINE_BAKE !== 'undefined';           // set by tools/bake_trails.mjs: solve profiles instead of reading them
const [BIN, TBIN] = await Promise.all([readBin('mountain.bin'), LIVE ? null : readBin('trails.bin')]);   // loaded here so createWorldData can stay synchronous

/** trails.bin: u32 json length, json (padded to 4), then the arrays it describes. */
function readBaked() {
  if (!TBIN) return null; const n = new Uint32Array(TBIN, 0, 1)[0], H = JSON.parse(new TextDecoder().decode(new Uint8Array(TBIN, 4, n))); let o = 4 + n;
  const f32 = c => { const a = new Float32Array(TBIN.slice(o, o + c * 4)); o += c * 4; return a; }, u8 = c => { const a = new Uint8Array(TBIN.slice(o, o + c)); o += c; return a; };
  return H.map(t => { const M = (t.n - 1) * 4 + 1, y = f32(M), vexp = f32(t.n), wood = u8(t.n), kick = Float32Array.from(u8(t.n)), rocky = Float32Array.from(u8(t.n), v => v / 255), pit = Float32Array.from(u8(t.n), v => v / 255); return { y, vexp, wood, kick, rocky, pit, jumps: t.jumps }; });
}

/** @returns WorldData. The mountain is authored, so `seed` only varies small-scale detail. */
export function createWorldData(seed = SEED) {
  const dv = new DataView(BIN), N = dv.getUint32(4, true), hmin = dv.getFloat32(8, true), hmax = dv.getFloat32(12, true), q16 = new Uint16Array(BIN, 16, N * N), NF = (N - 1) / 2 + 1, flow = new Uint8Array(BIN, 16 + N * N * 2, NF * NF);
  const STEP = WORLD_SIZE / (N - 1), INV = 1 / STEP, grid = new Float32Array(N * N), kq = (hmax - hmin) / 65535;
  for (let i = 0; i < grid.length; i++) grid[i] = hmin + q16[i] * kq;

  /** Uniform cubic B-spline: C2 everywhere, so nothing on the hill has a crease the grid put there. */
  function ground(x, z) {
    let u = (x + HALF) * INV, v = (z + HALF) * INV; const lim = N - 2.0001; u = u < 1 ? 1 : u > lim ? lim : u; v = v < 1 ? 1 : v > lim ? lim : v;
    const i = u | 0, j = v | 0, a = u - i, b = v - j, a2 = a * a, a3 = a2 * a, b2 = b * b, b3 = b2 * b;
    const w0 = (1 - 3 * a + 3 * a2 - a3) / 6, w1 = (4 - 6 * a2 + 3 * a3) / 6, w2 = (1 + 3 * a + 3 * a2 - 3 * a3) / 6, w3 = a3 / 6;
    const o = (j - 1) * N + i, p = o + N, q = p + N, r = q + N;
    return (w0 * grid[o - 1] + w1 * grid[o] + w2 * grid[o + 1] + w3 * grid[o + 2]) * (1 - 3 * b + 3 * b2 - b3) / 6
      + (w0 * grid[p - 1] + w1 * grid[p] + w2 * grid[p + 1] + w3 * grid[p + 2]) * (4 - 6 * b2 + 3 * b3) / 6
      + (w0 * grid[q - 1] + w1 * grid[q] + w2 * grid[q + 1] + w3 * grid[q + 2]) * (1 + 3 * b + 3 * b2 - 3 * b3) / 6
      + (w0 * grid[r - 1] + w1 * grid[r] + w2 * grid[r + 1] + w3 * grid[r + 2]) * b3 / 6;
  }

  // ------------------------------------------------------------------ trails
  const plans = SPECS.map(s => PLAN[s.id]); setPlans(plans);
  const baked = readBaked(), trails = SPECS.map((s, i) => buildTrail(s, plans[i], i, ground, HUBS, baked && baked[i]));

  // ------------------------------------------------------------------ cut and fill: pull the terrain grid to the built grade
  const edgeGrid = new Float32Array(N * N).fill(40);                  // metres beyond the built section (negative = on it)
  {
    const wy = new Float32Array(N * N), ww = new Float32Array(N * N), R = 24, rc = Math.ceil(R / STEP);
    for (const t of trails) for (let i = 0; i < t.n; i++) {
      const X = t.x[i], Z = t.z[i], ci = Math.round((X + HALF) * INV), cj = Math.round((Z + HALF) * INV), yg = t.yG[i * 4], P = Math.max(t.PL[i], t.PR[i]);
      for (let j = cj - rc; j <= cj + rc; j++) { if (j < 0 || j >= N) continue; for (let k = ci - rc; k <= ci + rc; k++) { if (k < 0 || k >= N) continue;
        const dx = k * STEP - HALF - X, dz = j * STEP - HALF - Z, r2 = dx * dx + dz * dz; if (r2 > R * R) continue; const c = j * N + k, w = 1 / ((r2 + 3) * (r2 + 3)); wy[c] += w * yg; ww[c] += w;
        const side = dx * t.tz[i] - dz * t.tx[i] > 0, e = Math.sqrt(r2) - (side ? t.PL[i] : t.PR[i]); if (e < edgeGrid[c]) edgeGrid[c] = e; } }
    }
    const blend = new Float32Array(N * N);
    for (let c = 0; c < grid.length; c++) if (ww[c] > 0) { const a = wy[c] / ww[c], diff = Math.abs(a - grid[c]), w = 1 - ss(0.8, 0.8 + clamp(5.5 + 2.6 * diff, 6, 15), edgeGrid[c]); blend[c] = w; grid[c] += (a - grid[c]) * w; }
    for (let p = 0; p < 4; p++) for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) { const c = j * N + i, b = blend[c]; if (b <= 0 || b >= 1) continue; grid[c] += (0.25 * (grid[c - 1] + grid[c + 1] + grid[c - N] + grid[c + N]) - grid[c]) * 0.5; }
  }
  function bil(g, n, x, z) { let u = (x + HALF) / WORLD_SIZE * (n - 1), v = (z + HALF) / WORLD_SIZE * (n - 1); const m = n - 1.0001; u = u < 0 ? 0 : u > m ? m : u; v = v < 0 ? 0 : v > m ? m : v; const i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * n + i; return (g[o] * (1 - a) + g[o + 1] * a) * (1 - b) + (g[o + n] * (1 - a) + g[o + n + 1] * a) * b; }
  const edgeAt = (x, z) => bil(edgeGrid, N, x, z);

  // ------------------------------------------------------------------ small-scale relief (gradient noise, faded out near anything built)
  const GR = new Float32Array(512 * 2); { const r = mulberry(seed ^ 0x51ab); for (let i = 0; i < 512; i++) { const a = r() * 6.28318; GR[i * 2] = Math.cos(a); GR[i * 2 + 1] = Math.sin(a); } }
  const PM = new Uint16Array(1024); { const r = mulberry(seed ^ 0x77); const p = Array.from({ length: 512 }, (_, i) => i); for (let i = 511; i > 0; i--) { const j = r() * (i + 1) | 0;[p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 1024; i++) PM[i] = p[i & 511]; }
  function gn(x, z) {
    const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, I = i & 511, J = j & 511, a = u * u * u * (u * (u * 6 - 15) + 10), b = v * v * v * (v * (v * 6 - 15) + 10);
    const h00 = PM[PM[I] + J] * 2, h10 = PM[PM[(I + 1) & 511] + J] * 2, h01 = PM[PM[I] + ((J + 1) & 511)] * 2, h11 = PM[PM[(I + 1) & 511] + ((J + 1) & 511)] * 2;
    const p = GR[h00] * u + GR[h00 + 1] * v, q = GR[h10] * (u - 1) + GR[h10 + 1] * v, r = GR[h01] * u + GR[h01 + 1] * (v - 1), s = GR[h11] * (u - 1) + GR[h11 + 1] * (v - 1);
    const e = p + (q - p) * a, f = r + (s - r) * a; return (e + (f - e) * b) * 1.45;
  }
  const hubList = Object.entries(HUBS).map(([name, p]) => ({ name, x: p[0], z: p[1], y: p[2], r: { summit: 34, upper: 38, mid: 40, yard: 36, village: 90 }[name] }));
  function relief(x, z, y) {
    const e = edgeAt(x, z); if (e < 1.5) return 0; let w = ss(1.5, 13, e);
    for (const h of hubList) { const dx = x - h.x, dz = z - h.z, r2 = dx * dx + dz * dz, R = h.r * 1.5; if (r2 < R * R) w *= ss(h.r * 0.8, R, Math.sqrt(r2)); }
    w *= ss(LAKE_Y + 0.2, LAKE_Y + 3, y); if (w <= 0) return 0;
    const crag = 1 + 1.6 * ss(780, 900, y); return w * crag * (0.34 * gn(x / 14.3, z / 14.3) + 0.09 * gn(x / 4.1 + 40, z / 4.1));
  }

  // ------------------------------------------------------------------ trail lookup: per 4 m cell, the runs of samples that can reach it
  const cellStart = new Int32Array(NG * NG + 1); let runT, runA, runB;
  {
    const map = new Map();
    trails.forEach((t, ti) => { for (let i = 0; i < t.n; i++) {
      const R = Math.max(t.PL[i] + t.FL[i], t.PR[i] + t.FR[i]) + 1.5, i0 = clamp(Math.floor((t.x[i] - R + HALF) / CELL), 0, NG - 1), i1 = clamp(Math.floor((t.x[i] + R + HALF) / CELL), 0, NG - 1), j0 = clamp(Math.floor((t.z[i] - R + HALF) / CELL), 0, NG - 1), j1 = clamp(Math.floor((t.z[i] + R + HALF) / CELL), 0, NG - 1);
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
        const nx = clamp(t.x[i], k * CELL - HALF, k * CELL - HALF + CELL) - t.x[i], nz = clamp(t.z[i], j * CELL - HALF, j * CELL - HALF + CELL) - t.z[i]; if (nx * nx + nz * nz > R * R) continue;
        const c = j * NG + k; let l = map.get(c); if (!l) map.set(c, l = []); const e = l[l.length - 1]; if (e && e[0] === ti && i - e[2] <= 6) e[2] = i; else l.push([ti, i, i]);
      } } });
    let n = 0; for (const l of map.values()) n += l.length; runT = new Uint8Array(n); runA = new Int32Array(n); runB = new Int32Array(n); n = 0;
    for (let c = 0; c < NG * NG; c++) { cellStart[c] = n; const l = map.get(c); if (l) for (const [t, a, b] of l) { runT[n] = t; runA[n] = Math.max(0, a - 2); runB[n] = Math.min(trails[t].n - 1, b + 2); n++; } } cellStart[NG * NG] = n;
  }

  // embedded rocks of the rock gardens: smooth domes, max-blended
  function rocks(x, z) {
    const C = 1.05, i = Math.floor(x / C), j = Math.floor(z / C); let h = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const r0 = hash2(i + a, j + b, 7); if (r0 < 0.3) continue; const r1 = hash2(i + a, j + b, 8), r2 = hash2(i + a, j + b, 9), R = 0.42 + 0.42 * r1, dx = x - (i + a + 0.2 + 0.6 * r2) * C, dz = z - (j + b + 0.2 + 0.6 * (r0 * 7.3 % 1)) * C, q = (dx * dx + dz * dz) / (R * R);
      if (q < 1) { const k = 1 - q * q, v = (0.07 + 0.15 * r2) * k; if (v > h) h = v; }
    } return h;
  }

  // result slots of section(); module-level numbers keep heightAt allocation free
  let oH = 0, oW = 0;
  /** Built surface of trail t at (s,d): oH absolute height, oW how much it overrides the hill (1 on the tread, 0 beyond). */
  function section(t, s, d, x, z) {
    const n1 = t.n - 1; let i = s | 0; if (i >= n1) i = n1 - 1; const f = s - i, g = 1 - f, L = d > 0, u = L ? d : -d;
    const PA = L ? t.PL : t.PR, FA = L ? t.FL : t.FR, P = PA[i] * g + PA[i + 1] * f, F = FA[i] * g + FA[i + 1] * f;
    const e = (u - P) / F; if (e >= 1) { oW = 0; return; }
    const half = t.half[i] * g + t.half[i + 1] * f, sq = s * 4; let j = sq | 0; if (j >= t.y.length - 1) j = t.y.length - 2; const jf = sq - j;
    let h = t.y[j] * (1 - jf) + t.y[j + 1] * jf;
    const aL = t.ampL[i] * g + t.ampL[i + 1] * f, aR = t.ampR[i] * g + t.ampR[i + 1] * f;
    if (aL > 0 && d > -BERM_IN) h += aL * berm(t.bL, i, f, d + BERM_IN);
    if (aR > 0 && -d > -BERM_IN) h += aR * berm(t.bR, i, f, BERM_IN - d);
    const wd = t.woodF[i] * g + t.woodF[i + 1] * f, r = (u - half - 0.1) / 0.5;
    if (r < 1 && r > -1) { const k = 1 - r * r; h += 0.07 * k * k * (1 - wd) * (1 - 0.7 * Math.max(aL, aR)); }          // tyres throw a little lip up along the edge
    const pit = t.pit[i] * g + t.pit[i + 1] * f; if (pit > 0 && u > half) h -= pit * 1.5 * ss(half, half + 0.8, u);
    const rk = t.rocky[i] * g + t.rocky[i + 1] * f; if (rk > 0) h += rk * rocks(x, z) * (1 - ss(half + 0.6, half + 1.6, u));
    oH = h; const en = t.end[i] * g + t.end[i + 1] * f; oW = (e <= 0 ? 1 : 1 - e * e * (3 - 2 * e)) * en;
  }
  /** Quarter-bowl: circular arc up to the bank angle, then a rolled crest and a back slope. q = metres from the start of the bowl. */
  function berm(b, i, f, q) {
    const Rc = b.Rc[i] * (1 - f) + b.Rc[i + 1] * f, w = b.w[i] * (1 - f) + b.w[i + 1] * f, top = Math.min(w, Rc * 0.97);
    if (q < top) return Rc - Math.sqrt(Rc * Rc - q * q);
    const H = Rc - Math.sqrt(Rc * Rc - top * top), T = top / Math.sqrt(Rc * Rc - top * top), t = q - top, k = (T + 0.62) / (2 * BERM_CREST);
    return t < BERM_CREST ? H + T * t - k * t * t : Math.max(0, H + T * BERM_CREST - k * BERM_CREST * BERM_CREST - 0.62 * (t - BERM_CREST));
  }
  for (const t of trails) { t.woodF = new Float32Array(t.n); for (let i = 0; i < t.n; i++) { t.woodF[i] = t.wood[i]; } }

  // puddles: shallow dishes pressed into flat ground
  const puddles = [], pudMap = new Map();

  const best = { W: 0, t: -1, s: 0, d: 0 };                        // dominant trail of the last height() call
  function height(x, z) {
    let G = ground(x, z); G += relief(x, z, G);
    best.W = 0; best.t = -1;
    const cu = (x + HALF) / CELL | 0, cv = (z + HALF) / CELL | 0; if (cu < 0 || cv < 0 || cu >= NG || cv >= NG) return G;
    const c = cv * NG + cu, r1 = cellStart[c + 1]; let num = 0, den = 0, off = 1;      // off = share of untouched hill; between overlapping trails whoever's tread is closer wins
    for (let r = cellStart[c]; r < r1; r++) {
      // Foot point: root of f(s) = (P - C(s)).T(s). Interpolating T makes (s,d) continuous across samples.
      const t = trails[runT[r]], X = t.x, Z = t.z, TX = t.tx, TZ = t.tz, b = runB[r]; let i = runA[r], f0 = (x - X[i]) * TX[i] + (z - Z[i]) * TZ[i];
      while (i < b) {
        if (f0 > 8 && i + 3 < b) { i = Math.min(b - 1, i + (f0 * 0.35 | 0)); f0 = (x - X[i]) * TX[i] + (z - Z[i]) * TZ[i]; continue; }   // far from the foot: f cannot fall faster than ~2.5 per metre
        const k = i + 1, f1 = (x - X[k]) * TX[k] + (z - Z[k]) * TZ[k];
        if (f0 >= 0 && f1 < 0) {
          const u = f0 / (f0 - f1), px = X[i] + (X[k] - X[i]) * u, pz = Z[i] + (Z[k] - Z[i]) * u, ax = TX[i] + (TX[k] - TX[i]) * u, az = TZ[i] + (TZ[k] - TZ[i]) * u;
          const d = ((x - px) * az - (z - pz) * ax) / Math.sqrt(ax * ax + az * az), s = i + u; section(t, s, d, x, z);
          if (oW > 0) { const c = d / (t.half[i] + 0.6), c2 = c * c, w = oW / ((1.02 - oW) * (0.01 + c2 * c2)); num += w * (oH - G); den += w; off *= 1 - oW; if (oW > best.W) { best.W = oW; best.t = runT[r]; best.s = s; best.d = d; } }
        }
        f0 = f1; i = k;
      }
    }
    let H = den > 0 ? G + (1 - off) * num / den : G;
    if (pudMap.size) { const l = pudMap.get((x + HALF >> 3) * 4096 + (z + HALF >> 3)); if (l) for (const p of l) { const dx = (x - p.x) * p.c + (z - p.z) * p.s, dz = ((z - p.z) * p.c - (x - p.x) * p.s) * 1.55, q = Math.sqrt(dx * dx + dz * dz) / p.r; if (q < 1.7) H += ((p.y + 0.02 - 0.09 * (1 - Math.min(1, q * q))) - H) * (1 - ss(1.0, 1.7, q)); } }
    return H;
  }
  const heightAt = height;

  // ------------------------------------------------------------------ land cover
  const flowAt = (x, z) => bil(flow, NF, x, z) / 255 * 18;             // log2 of upstream cells: >9 is a gully with water in it now and then
  function groundSlope(x, z) { const e = 3; return Math.hypot(ground(x + e, z) - ground(x - e, z), ground(x, z + e) - ground(x, z - e)) / (2 * e); }
  const glade = (x, z) => gn(x / 210 + 9.1, z / 210) + 0.45 * gn(x / 70, z / 70 + 3.3);
  // two chairlifts; the cut lines under them double as open ground
  const lifts = [['village', 'mid', -70, -60, 55, 70], ['mid', 'summit', -66, 40, -46, 40]].map(([a, b, ax, az, bx, bz]) => ({ x0: HUBS[a][0] + ax, z0: HUBS[a][1] + az, x1: HUBS[b][0] + bx, z1: HUBS[b][1] + bz }));
  const liftDist = (x, z) => { let m = 1e9; for (const l of lifts) { const dx = l.x1 - l.x0, dz = l.z1 - l.z0, t = clamp(((x - l.x0) * dx + (z - l.z0) * dz) / (dx * dx + dz * dz), 0, 1); m = Math.min(m, Math.hypot(x - l.x0 - t * dx, z - l.z0 - t * dz)); } return m; };
  /** Bare rock 0..1: steep faces and the summit crest. Shared by the splat map and the scatter. */
  const rockiness = (x, z, y, sl) => clamp(ss(0.80, 1.15, sl + 0.14 * gn(x / 38, z / 38)) + ss(790, 905, y + 40 * gn(x / 90, z / 90)) * ss(0.22, 0.6, sl) * 0.9, 0, 1);
  function density(x, z, out = {}) {
    const y = ground(x, z), sl = groundSlope(x, z), e = edgeAt(x, z), rk = rockiness(x, z, y, sl), g = glade(x, z), fl = flowAt(x, z);
    let open = 1; for (const h of hubList) open = Math.min(open, ss(h.r * 0.95, h.r * 1.7, Math.hypot(x - h.x, z - h.z) + 8 * g));
    const lk = Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz), dry = ss(LAKE_Y + 0.3, LAKE_Y + 1.6, y), lift = ss(9, 14, liftDist(x, z));
    const treeline = 1 - ss(770, 880, y + 45 * g), forest = open * treeline * lift * dry * (1 - ss(0.95, 1.3, sl)) * (1 - 0.85 * rk) * ss(1.02, 1.16, lk + 0.05 * g);
    const clear = ss(1.2, 3.2, e), body = 0.62 + 0.38 * ss(-0.75, 0.1, g), wet = ss(8, 11, fl), low = 1 - ss(150, 420, y);
    const edgeLight = 1 - ss(4, 13, e);                                // more light at the trail edge: ferns and bushes crowd it
    out.conifer = forest * clear * body * (1 - 0.35 * low * ss(-0.1, 0.5, g));
    out.broadleaf = forest * clear * clamp(low * (0.25 + 0.55 * ss(0, 0.6, g)) + 0.35 * wet, 0, 0.8);
    out.fern = forest * ss(0.6, 1.5, e) * clamp(0.35 + 0.45 * edgeLight + 0.4 * wet - 0.2 * g, 0, 1) * (1 - ss(520, 760, y));
    out.grass = ss(0.35, 1.0, e) * dry * (1 - rk) * clamp(1 - forest * body * 0.85 + 0.35 * edgeLight, 0, 1);
    out.rock = ss(1.6, 3.5, e) * clamp(0.10 + 0.75 * rk + 0.4 * wet, 0, 1) * (lk > 0.98 ? 1 : 0.2);
    out.bush = ss(0.9, 2.4, e) * dry * open * lift * clamp(0.18 + 0.5 * edgeLight * (1 - rk) + 0.35 * (1 - forest), 0, 1) * (1 - 0.8 * rk);
    out.rk = rk; out.wet = wet * (1 - rk); out.forest = forest * body; out.open = clamp(1 - forest * 1.05, 0, 1) * dry; return out;
  }

  // ------------------------------------------------------------------ public queries
  const GRIP = [0.78, 1.0, 0.92, 0.74, 0.72, 0.80, 0.45], ROUGH = [0.35, 0.10, 0.45, 0.25, 0.06, 0.3, 0.15];
  function sample(x, z, out) {
    const h = height(x, z), W = best.W, ti = best.t, s = best.s, d = best.d, e = 0.09;
    const hx = height(x + e, z) - height(x - e, z), hz = height(x, z + e) - height(x, z - e), l = 1 / Math.hypot(hx, 2 * e, hz);
    out.y = h; out.nx = -hx * l; out.ny = 2 * e * l; out.nz = -hz * l; out.trailId = -1; out.s = 0; out.d = 0; let surf = 0, rough = 0;
    if (ti >= 0 && W > 0.75) {
      const t = trails[ti], i = Math.min(t.n - 1, Math.round(s)), side = d > 0 ? t.PL[i] : t.PR[i];
      if (Math.abs(d) < side + 0.2) { out.trailId = ti; out.s = s; out.d = d; surf = 1; if (t.wood[i] && Math.abs(d) < t.half[i] + 0.15) surf = 4; else if (t.bWood[i] && d * (t.ampL[i] > t.ampR[i] ? 1 : -1) > 0.7) surf = 4; else if (t.rocky[i] > 0.4) surf = 2; else if (h > 850) surf = 5; }
    }
    if (surf === 0) { if (h < LAKE_Y + 0.05) surf = 6; else { const sl = Math.sqrt(1 - out.ny * out.ny) / out.ny, rk = rockiness(x, z, h, sl); surf = rk > 0.5 ? 2 : edgeAt(x, z) > 0 && openGround(x, z) ? 3 : 0; } }
    const pl = pudMap.size && pudMap.get((x + HALF >> 3) * 4096 + (z + HALF >> 3)); if (pl) for (const p of pl) if (h < p.y) surf = 6;
    out.surface = surf; out.grip = GRIP[surf]; out.rough = ROUGH[surf] + rough; return out;
  }
  const dtmp = {}; const openGround = (x, z) => density(x, z, dtmp).grass > 0.6;
  function trailPoint(id, s, out = {}) {
    const t = trails[id]; s = clamp(s, 0, t.n - 1.001); const i = s | 0, f = s - i, g = 1 - f, j = Math.min(t.y.length - 2, s * 4 | 0), jf = s * 4 - j, dy = (t.y[j + 1] - t.y[j]) * 4;
    out.x = t.x[i] * g + t.x[i + 1] * f; out.z = t.z[i] * g + t.z[i + 1] * f; out.y = t.y[j] * (1 - jf) + t.y[j + 1] * jf;
    const tx = t.tx[i] * g + t.tx[i + 1] * f, tz = t.tz[i] * g + t.tz[i + 1] * f, l = 1 / Math.hypot(tx, dy, tz); out.tx = tx * l; out.ty = dy * l; out.tz = tz * l; out.width = 2 * (t.half[i] * g + t.half[i + 1] * f); out.speed = t.vexp[i] * g + t.vexp[i + 1] * f; return out;
  }
  // coarse bins of every 8th sample for "how far to the nearest trail"
  const bins = new Map(); trails.forEach((t, ti) => { for (let i = 0; i < t.n; i += 6) { const k = (t.x[i] + HALF >> 6) * 64 + (t.z[i] + HALF >> 6); (bins.get(k) || bins.set(k, []).get(k)).push(ti, i); } });
  function nearestTrail(x, z, maxDist = 600) {
    height(x, z); if (best.t >= 0 && best.W > 0.02) return { id: best.t, s: best.s, d: best.d };
    let bd = maxDist * maxDist, bt = -1, bi = 0; const cx = clamp(x + HALF >> 6, 0, 63), cz = clamp(z + HALF >> 6, 0, 63);
    for (let r = 0; r < 64; r++) { if (bt >= 0 && (r - 1) * 64 > Math.sqrt(bd) || (r - 1) * 64 > maxDist) break;
      for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) { if (Math.max(Math.abs(i - cx), Math.abs(j - cz)) !== r || i < 0 || j < 0 || i > 63 || j > 63) continue; const l = bins.get(i * 64 + j); if (l) for (let q = 0; q < l.length; q += 2) { const t = trails[l[q]], a = l[q + 1], D = (t.x[a] - x) ** 2 + (t.z[a] - z) ** 2; if (D < bd) { bd = D; bt = l[q]; bi = a; } } } }
    if (bt < 0) return null; const t = trails[bt]; let bs = bi; for (let i = Math.max(0, bi - 7); i <= Math.min(t.n - 1, bi + 7); i++) { const D = (t.x[i] - x) ** 2 + (t.z[i] - z) ** 2; if (D <= bd) { bd = D; bs = i; } }
    const d = (x - t.x[bs]) * t.tz[bs] - (z - t.z[bs]) * t.tx[bs]; return { id: bt, s: bs, d: Math.sign(d || 1) * Math.sqrt(bd) };
  }

  /** After heightAt(x,z): signed distance to the edge of the trail ribbon mesh (negative inside). World meshes cut the hill along it. */
  function ribbonEdge() { if (best.t < 0) return 3; const t = trails[best.t], i = Math.min(t.n - 1, Math.round(best.s)), e = Math.max(Math.abs(best.d) - (best.d > 0 ? t.PL[i] : t.PR[i]) - RIBBON_MARGIN, 1.5 - best.s, best.s - t.n + 2.5); return e > 3 ? 3 : e; }

  /** Everything the terrain material wants to know about a point: [trail weight, d, wear, damp, surface, curvature, edge]. */
  function matAt(x, z, y, out) {
    height(x, z); const W = best.W, t = best.t >= 0 ? trails[best.t] : null; out.edge = edgeAt(x, z); out.weight = 0; out.d = 0; out.wear = 0; out.surface = 0; out.curv = 0; out.damp = clamp(ss(7.5, 12, flowAt(x, z)) + 0.35 * gn(x / 23, z / 23), 0, 1); out.s = 0; out.trail = best.t;
    if (!t) return out;
    const i = Math.min(t.n - 1, Math.round(best.s)), d = best.d, side = d > 0 ? t.PL[i] : t.PR[i], amp = d > 0 ? t.ampL[i] : t.ampR[i], u = Math.abs(d); out.s = best.s; out.d = d; out.edge = u - side;
    const bank = Math.max(t.ampL[i], t.ampR[i]), sg = t.ampL[i] > t.ampR[i] ? 1 : -1, line = bank * sg * 1.9;                  // the worn line climbs the berm
    out.weight = W * (1 - ss(side - 0.35 + 0.25 * gn(x * 0.9, z * 0.9), side + 0.55, u)); const q = (d - line) / (t.half[i] * 0.62 + 0.5 * bank); out.wear = Math.exp(-q * q) * (0.75 + 0.25 * gn(x / 3.1, z / 3.1));
    out.curv = t.k[i]; out.surface = t.wood[i] && u < t.half[i] + 0.12 ? 4 : t.bWood[i] && d * sg > 0.8 ? 4 : t.rocky[i] > 0.3 ? 2 : 1;
    // braking zone: speed plan dropping ahead of a corner
    const a = t.vexp[i], b = t.vexp[Math.min(t.n - 1, i + 5)]; out.brake = clamp((a - b) * 0.8, 0, 1) * out.wear; out.damp = clamp(out.damp * 0.7 + 0.45 * ss(0.05, 0.5, gn(x / 17 + 5, z / 17)) * (1 - ss(700, 820, y)) + 0.25 * amp, 0, 1); return out;
  }

  // ------------------------------------------------------------------ puddles: where the grade eases off between features
  {
    const r = mulberry(seed ^ 0x9d);
    for (const t of trails) { let last = -80; for (let i = 25; i < t.n - 25; i++) { const g = Math.abs(t.y[(i + 2) * 4] - t.y[(i - 2) * 4]) / 4; if (i - last < 70 || g > 0.055 || t.wood[i] || t.lift[i] > 0.25 || t.kick[i] || Math.max(t.ampL[i], t.ampR[i]) > 0.05 || t.y[i * 4] > 760) continue; if (r() < 0.55) { last = i; continue; }
      const d = (r() - 0.5) * 1.2, x = t.x[i] + t.tz[i] * d, z = t.z[i] - t.tx[i] * d, R = 0.75 + r() * 0.6; puddles.push({ x, z, y: height(x, z) - 0.015, r: R, heading: Math.atan2(t.tx[i], t.tz[i]) }); last = i; } }
    for (const [n, dx, dz, R] of [['mid', 22, 14, 2.6], ['yard', -16, 8, 2.2], ['village', 24, -18, 3.4], ['upper', 19, 10, 2.0]]) { const x = HUBS[n][0] + dx, z = HUBS[n][1] + dz; puddles.push({ x, z, y: height(x, z) - 0.02, r: R, heading: 0.6 }); }
    for (const p of puddles) { p.c = Math.sin(p.heading); p.s = Math.cos(p.heading); const R = p.r * 1.75; for (let i = p.x - R + HALF >> 3; i <= (p.x + R + HALF >> 3); i++) for (let j = p.z - R + HALF >> 3; j <= (p.z + R + HALF >> 3); j++) { const k = i * 4096 + j; (pudMap.get(k) || pudMap.set(k, []).get(k)).push(p); } }
  }

  // ------------------------------------------------------------------ structures, spawns
  const structures = [], add = (type, x, z, heading, x2 = {}) => structures.push({ type, x, y: height(x, z), z, heading, scale: 1, ...x2 }), left = (t, i, d) => [t.x[i] + t.tz[i] * d, t.z[i] - t.tx[i] * d];
  const spawns = [];
  for (const t of trails) {
    const h = t.start.heading; add('start_gate', t.x[5], t.z[5], Math.atan2(t.tx[5], t.tz[5]), { trailId: t.id, name: t.name, grade: t.grade, width: t.half[5] * 2 + 1.2 });
    const [sx, sz] = left(t, 7, t.PL[7] + 1.0); add('trail_sign', sx, sz, h + Math.PI, { trailId: t.id, name: t.name, grade: t.grade });
    t.start.y = height(t.start.x, t.start.z); spawns.push({ name: t.name, x: t.start.x, z: t.start.z, heading: h, trailId: t.id });
    for (const f of t.features) {
      const i = Math.round((f.s0 + f.s1) / 2), i0 = Math.max(0, Math.round(f.s0));
      if (f.type === 'bridge') add('bridge', t.x[i], t.z[i], Math.atan2(t.tx[i], t.tz[i]), { trailId: t.id, length: f.s1 - f.s0, width: t.half[i] * 2 });
      if (f.type === 'wallride') { const [x, z] = left(t, i, f.dir > 0 ? -5 : 5); add('wallride', x, z, Math.atan2(t.tx[i], t.tz[i]), { trailId: t.id, s0: f.s0, s1: f.s1 }); }
      if (f.type === 'drop') { const k = Math.round(f.sLip - 2.5); add('ladder_drop', t.x[k], t.z[k], Math.atan2(t.tx[k], t.tz[k]), { trailId: t.id, length: 5, width: t.half[k] * 2 }); }
      if (f.type === 'gap' || f.type === 'drop') { const k = Math.max(4, i0 - 12), [x, z] = left(t, k, t.PL[k] + 0.9); add('feature_sign', x, z, Math.atan2(t.tx[k], t.tz[k]) + Math.PI, { trailId: t.id, label: f.label, size: f.size, grade: t.grade }); }
    }
  }
  for (const h of hubList) spawns.push({ name: h.name[0].toUpperCase() + h.name.slice(1), x: h.x, z: h.z, heading: 0, trailId: -1 });
  for (const l of lifts) {
    const L = Math.hypot(l.x1 - l.x0, l.z1 - l.z0), h = Math.atan2(l.x1 - l.x0, l.z1 - l.z0); add('lift_station', l.x0, l.z0, h, { end: 'bottom' }); add('lift_station', l.x1, l.z1, h + Math.PI, { end: 'top' }); l.towers = []; const n = Math.round(L / 85);
    for (let i = 1; i < n; i++) { let bx = 0, bz = 0, be = -1; for (let o = -20; o <= 20; o += 5) { const t = i / n + o / L, x = lerp(l.x0, l.x1, t), z = lerp(l.z0, l.z1, t), e = edgeAt(x, z); if (e > be + (Math.abs(o) ? 1 : 0)) { be = e; bx = x; bz = z; } if (be > 4 && o === 0) break; } add('lift_tower', bx, bz, h, { height: 12 }); l.towers.push(structures.length - 1); }
  }
  const V = HUBS.village; for (const [dx, dz, h, k] of [[-46, 34, 0.6, 1.25], [-82, 8, 1.1, 1], [52, 40, -0.7, 1.1], [86, 12, -1.2, 1], [-20, 62, 0.1, 1.4], [30, 72, -0.2, 1], [-112, 46, 0.9, 0.95], [118, 58, -0.8, 1]]) add('cabin', V[0] + dx, V[1] + dz, h + Math.PI, { scale: k });
  add('cabin', HUBS.mid[0] - 34, HUBS.mid[1] - 6, 1.3, { scale: 0.8, role: 'hut' }); add('cabin', HUBS.upper[0] - 30, HUBS.upper[1] - 14, 1.2, { scale: 0.7, role: 'hut' }); add('cabin', HUBS.summit[0] - 20, HUBS.summit[1] - 16, 0.5, { scale: 0.7, role: 'patrol' });
  for (const [n, dx, dz] of [['summit', 6, 4], ['upper', 8, 2], ['mid', 9, 4], ['yard', 8, 4], ['village', 0, 6]]) add('trail_map', HUBS[n][0] + dx * 1.6, HUBS[n][1] - dz * 2, Math.PI * 0.95, { hub: n });

  return { heightAt, sample, trails, trailPoint, nearestTrail, density, spawns, structures, puddles, LAKE_Y, lake: LAKE, hubs: hubList, lifts, matAt, ribbonEdge, edgeAt, groundAt: ground, flowAt, rockiness, seed };
}
