// Deterministic vegetation and rock placement. Headless: no DOM, no GL, no THREE.
//
// Two grids, both seeded purely by integer coordinates so any cell can be built at any time, in any order:
//   * tree cells  (32 m): trees, saplings, rocks, logs, stumps, roots  -> also the source of colliders
//   * ground cells ( 8 m): grass, ferns, shrubs, flowers               -> only ever built close to the camera
// Trees use a hashed jitter lattice with hard-core thinning: a candidate dies if a higher-priority neighbour is too close. The rule
// only looks at hashes, so neighbouring cells agree without talking to each other.
import { WORLD_SIZE, SEED } from '../core/config.js';
import { hash2, clamp, smoothstep } from '../core/rng.js';

export const TREE_CELL = 32, GROUND_CELL = 8;
export const TREES = ['firA', 'firB', 'hemlock', 'cedar', 'subalpine', 'larch', 'alder', 'maple', 'snag', 'sapling'];
/** Model height (m) and trunk radius at chest height (m) at scale 1. */
export const TREE_H = [30, 36, 27, 25, 17, 24, 15, 5, 13.5, 4.2];
const TREE_R = [0.46, 0.52, 0.38, 0.62, 0.23, 0.36, 0.2, 0.16, 0.36, 0];
export const PROPS = ['rock_a', 'rock_b', 'rock_c', 'slab', 'cobbles', 'outcrop', 'log_a', 'log_b', 'stump', 'roots'];
const PROP_R = [0.9, 1.0, 0.75, 1.5, 0, 2.3, 0, 0, 0.42, 0], PROP_TOP = [0.95, 0.75, 1.5, 0.45, 0.2, 1.9, 0.6, 0.45, 0.6, 0];
export const GROUND = ['tuft', 'tall', 'fern', 'bush', 'lupine', 'paint', 'arnica'];
/** Floats per instance: x y z scale | yaw tint tiltX tiltZ. Tilt is the ground normal's x/z, 0 for things that grow upright. */
export const STRIDE = 8;
const HALF = WORLD_SIZE / 2;

export function createScatter(world, { density = 1 } = {}) {
  const TH = world.theme || {}, DRY = !!TH.desert, LARCH = TH.larch || 0, TOP = TH.treeline && LARCH ? TH.treeline[1] : 0;
  const S = SEED;
  // ---------------------------------------------------------------- noise (value noise, C1)
  const vnoise = (x, z, s) => {
    const ix = Math.floor(x), iz = Math.floor(z); let fx = x - ix, fz = z - iz; fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
    const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s), c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  };

  // ---------------------------------------------------------------- distance to the nearest trail edge
  const TB = 8, TN = WORLD_SIZE / TB, head = new Int32Array(TN * TN).fill(-1), near = new Uint8Array(TN * TN);
  let np = 0; for (const t of world.trails) np += Math.ceil(t.points.length / 6);
  const tp = new Float32Array(np * 3), next = new Int32Array(np); let k = 0;
  for (const t of world.trails) {
    const P = t.points, n = P.length / 3;
    for (let i = 0; i < n; i += 2) {
      const x = P[i * 3], z = P[i * 3 + 2], w = t.widths?.length ? t.widths[Math.min(i, t.widths.length - 1)] : (t.width ?? 2.2);
      const bx = clamp(Math.floor((x + HALF) / TB), 0, TN - 1), bz = clamp(Math.floor((z + HALF) / TB), 0, TN - 1), b = bz * TN + bx;
      tp[k * 3] = x; tp[k * 3 + 1] = z; tp[k * 3 + 2] = w * 0.5; next[k] = head[b]; head[b] = k++;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const X = bx + dx, Z = bz + dz; if (X >= 0 && Z >= 0 && X < TN && Z < TN) near[Z * TN + X] = 1; }
    }
  }
  /** Metres outside the built trail (negative on it), 99 far away. Exact near the tread; berm backs and pits come from world.edgeAt. */
  function trailEdge(x, z) { const a = treadEdge(x, z); if (!world.edgeAt) return a; const b = world.edgeAt(x, z); return b < a ? b : a > 90 ? (b > 30 ? 99 : b) : a; }
  function treadEdge(x, z) {
    const bx = Math.floor((x + HALF) / TB), bz = Math.floor((z + HALF) / TB);
    if (bx < 1 || bz < 1 || bx >= TN - 1 || bz >= TN - 1 || !near[bz * TN + bx]) return 99;
    let best = 99;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) for (let i = head[(bz + dz) * TN + bx + dx]; i >= 0; i = next[i]) {
      const ex = x - tp[i * 3], ez = z - tp[i * 3 + 1], d = Math.sqrt(ex * ex + ez * ez) - tp[i * 3 + 2]; if (d < best) best = d;
    }
    return best;
  }

  // ---------------------------------------------------------------- density field, cached on an 8 m lattice away from trails
  const GN = WORLD_SIZE / 8 + 1, grid = new Uint8Array(GN * GN * 6), have = new Uint8Array(GN * GN);
  const tmp = { conifer: 0, broadleaf: 0, fern: 0, grass: 0, rock: 0, bush: 0 }, D = new Float32Array(6);
  const put = (i, o) => { const j = i * 6; grid[j] = o.conifer * 255; grid[j + 1] = o.broadleaf * 255; grid[j + 2] = o.fern * 255; grid[j + 3] = o.grass * 255; grid[j + 4] = o.rock * 255; grid[j + 5] = o.bush * 255; };
  const node = (ix, iz) => { const i = iz * GN + ix; if (!have[i]) { world.density(ix * 8 - HALF, iz * 8 - HALF, tmp); put(i, tmp); have[i] = 1; } return i * 6; };
  /** D = [conifer, broadleaf, fern, grass, rock, bush]. The lattice would blur the cleared corridor, so ask the world directly near trails. */
  function densityAt(x, z, edge) {
    if (edge < 20) { const o = world.density(x, z, tmp) ?? tmp; D[0] = o.conifer; D[1] = o.broadleaf; D[2] = o.fern; D[3] = o.grass; D[4] = o.rock; D[5] = o.bush; return D; }
    const gx = clamp((x + HALF) / 8, 0, GN - 1.001), gz = clamp((z + HALF) / 8, 0, GN - 1.001), ix = gx | 0, iz = gz | 0, fx = gx - ix, fz = gz - iz;
    const a = node(ix, iz), b = node(ix + 1, iz), c = node(ix, iz + 1), d = node(ix + 1, iz + 1);
    for (let i = 0; i < 6; i++) D[i] = ((grid[a + i] * (1 - fx) + grid[b + i] * fx) * (1 - fz) + (grid[c + i] * (1 - fx) + grid[d + i] * fx) * fz) / 255;
    return D;
  }

  // Structures keep a clearing around themselves.
  const keep = [];
  const CLEAR = { trail_sign: 1.6, feature_sign: 1.4, trail_map: 4, wallride: 6, ladder_drop: 3, cable: 0, cabin: 9, lodge: 17, hut: 10, station: 11, lift_station: 11, lift_tower: 4, tower: 4, start_gate: 6, gate: 5, bridge: 4, sign: 2, arch: 4, banner: 4 };
  for (const s of world.structures ?? []) { const r = s.clear ?? CLEAR[s.type] ?? 4; keep.push(s.x, s.z, r * (s.scale > 0 ? Math.max(1, Math.min(s.scale, 2)) : 1)); }
  const keepBins = new Map();
  for (let i = 0; i < keep.length; i += 3) { const r = keep[i + 2]; for (let z = Math.floor((keep[i + 1] - r) / 32); z <= Math.floor((keep[i + 1] + r) / 32); z++) for (let x = Math.floor((keep[i] - r) / 32); x <= Math.floor((keep[i] + r) / 32); x++) { const q = x * 4096 + z; if (!keepBins.has(q)) keepBins.set(q, []); keepBins.get(q).push(i); } }
  const blocked = (x, z, pad) => { const l = keepBins.get(Math.floor(x / 32) * 4096 + Math.floor(z / 32)); if (l) for (const i of l) { const dx = x - keep[i], dz = z - keep[i + 1], r = keep[i + 2] + pad; if (dx * dx + dz * dz < r * r) return true; } return false; };

  let yLo = 1e9, yHi = -1e9; for (let z = -HALF + 64; z < HALF; z += 128) for (let x = -HALF + 64; x < HALF; x += 128) { const y = world.heightAt(x, z); if (y < yLo) yLo = y; if (y > yHi) yHi = y; }
  const LAKE = world.LAKE_Y ?? -1e9, lake = world.lake;
  const nearLake = (x, z) => { if (!lake) return 0; const dx = (x - lake.x) / (lake.rx + 90), dz = (z - lake.z) / (lake.rz + 90); return clamp(1.6 - Math.sqrt(dx * dx + dz * dz) * 1.1, 0, 1); };

  // ---------------------------------------------------------------- trees
  const SLOT = 4.4, SLOTS = Math.floor(WORLD_SIZE / SLOT);
  const slotX = (i, j) => (i + 0.5 + (hash2(i, j, S) - 0.5) * 0.92) * SLOT - HALF, slotZ = (i, j) => (j + 0.5 + (hash2(i, j, S + 1) - 0.5) * 0.92) * SLOT - HALF, prio = (i, j) => hash2(i, j, S + 2);
  const buf = new Float32Array(400 * STRIDE), cells = new Map(), CN = WORLD_SIZE / TREE_CELL;
  const recs = [];                                    // scratch records for the cell being built

  function pickType(r, x, z, t, wet, b, open) {
    // t: 0 valley .. 1 summit. Species belts with noisy borders; colour comes in near water and at the larch line.
    if (DRY) return r.next() < 0.07 ? 8 : 7;                        // junipers: small, round and far apart, with a dead one here and there
    const n = vnoise(x / 140, z / 140, S + 11), tt = t + (n - 0.5) * 0.16;
    if (b > 0.02 && r.next() < b) return r.next() < 0.30 + 0.35 * open ? 7 : 6;
    if (r.next() < 0.022) return 8;
    const la = smoothstep(0.55, 0.68, tt) * (1 - smoothstep(0.82, 0.92, tt)) * (LARCH ? smoothstep(0.22, 0.5, vnoise(x / 75, z / 75, S + 12)) : smoothstep(0.52, 0.72, vnoise(x / 55, z / 55, S + 12)));
    if (r.next() < la * (LARCH ? 0.85 : 0.6)) return 5;
    if (r.next() < smoothstep(0.62, 0.86, tt)) return 4;
    const m = vnoise(x / 48, z / 48, S + 13), q = r.next();
    if (q < smoothstep(0.55, 0.85, m) * (0.55 - 0.45 * tt) + wet * 0.35) return 3;
    if (q < 0.42 + 0.25 * (1 - n)) return open > 0.45 ? 0 : (r.next() < 0.6 ? 1 : 0);
    return 2;
  }

  function buildTreeCell(cx, cz) {
    recs.length = 0;
    const x0 = cx * TREE_CELL - HALF, z0 = cz * TREE_CELL - HALF, x1 = x0 + TREE_CELL, z1 = z0 + TREE_CELL;
    const r = { s: (hash2(cx, cz, S + 20) * 4294967296) | 0, next() { this.s = (this.s + 0x6D2B79F5) | 0; let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; } };
    const slope = (x, z, y) => Math.hypot(world.heightAt(x + 1.5, z) - y, world.heightAt(x, z + 1.5) - y) / 1.5;
    for (let j = Math.max(0, Math.floor(cz * TREE_CELL / SLOT) - 1); j <= Math.min(SLOTS, Math.ceil((cz + 1) * TREE_CELL / SLOT)); j++) for (let i = Math.max(0, Math.floor(cx * TREE_CELL / SLOT) - 1); i <= Math.min(SLOTS, Math.ceil((cx + 1) * TREE_CELL / SLOT)); i++) {
      const x = slotX(i, j), z = slotZ(i, j); if (x < x0 || x >= x1 || z < z0 || z >= z1) continue;
      const pr = prio(i, j), h1 = hash2(i, j, S + 3), h2 = hash2(i, j, S + 4), h3 = hash2(i, j, S + 5);
      const edge = trailEdge(x, z); if (edge < 0.7) continue;
      const d = densityAt(x, z, edge), con = d[0], bro = d[1]; if (con + bro < 0.02) continue;
      // clumps and glades: broad stands modulated by tight clusters
      const stand = vnoise(x / 70, z / 70, S + 6), clump = vnoise(x / 13, z / 13, S + 7), total = Math.max(con, bro * 0.8);
      const p = total * (0.52 + 0.75 * smoothstep(0.18, 0.62, stand)) * (0.62 + 0.62 * clump);
      const tree = h1 < p * density;
      if (!tree && DRY) continue;
      if (!tree && !(h1 < p * density + 0.20 * total)) continue;           // the remainder of the lattice grows saplings
      // hard core: big trees keep ~2.9 m apart, saplings tuck in closer
      const R = tree ? 2.9 : 1.7; let ok = true;
      for (let a = -1; a <= 1 && ok; a++) for (let b = -1; b <= 1; b++) if ((a || b) && prio(i + a, j + b) > pr) { const ex = slotX(i + a, j + b) - x, ez = slotZ(i + a, j + b) - z; if (ex * ex + ez * ez < R * R) { ok = false; break; } }
      if (!ok || blocked(x, z, tree ? 1.5 : 0)) continue;
      const y = world.heightAt(x, z); if (y < LAKE + 0.35) continue;
      if (slope(x, z, y) > 1.35 + 0.35 * h3) continue;
      const t = TOP ? clamp(y / TOP, 0, 1) : clamp((y - yLo) / (yHi - yLo), 0, 1), wet = nearLake(x, z), open = 1 - smoothstep(0.25, 0.75, total * (0.4 + stand * 0.9));
      let type = tree ? pickType(r, x, z, t, wet, bro / Math.max(con + bro, 1e-3), open) : 9;
      if (type === 9 && bro > con) type = 7;
      const rad = TREE_R[type]; if (rad && edge < 1.6 + rad) continue;       // trunks stay clear of the riding line, boughs may overhang
      if (type === 7 && edge < 2.6) continue;
      let s = type === 9 ? 0.45 + 0.85 * h2 * h2 : type === 4 ? 0.55 + 0.62 * h2 : type === 7 ? 0.7 + 0.5 * h2 : 0.66 + 0.46 * h2 + 0.10 * clump;
      s *= 1 - 0.38 * smoothstep(0.60, 1.0, t) * (type === 9 ? 0.4 : 1); if (open > 0.6 && type < 3) s *= 0.88;
      if (DRY) s *= type === 8 ? 0.3 : 0.55 + 0.45 * h3;
      recs.push([type, x, y - 0.06, z, s, h3 * 6.2832, hash2(i, j, S + 8), 0, 0, hash2(i, j, S + 9), edge]);
    }
    const trees = recs.slice(); recs.length = 0;
    // ---- rocks, deadfall
    const prop = (type, s, yaw, x, z, edge, sink) => {
      if (blocked(x, z, 1)) return; const y = world.heightAt(x, z); if (y < LAKE - 0.5) return; const e = 0.8 + s * 0.6;
      const nx = clamp((world.heightAt(x - e, z) - world.heightAt(x + e, z)) / (2 * e), -1, 1), nz = clamp((world.heightAt(x, z - e) - world.heightAt(x, z + e)) / (2 * e), -1, 1);
      recs.push([type, x, y - sink * s, z, s, yaw, r.next(), nx, nz, r.next(), edge]);
    };
    for (let q = 0; q < 16; q++) {
      const x = x0 + ((q & 3) + r.next()) * 8, z = z0 + ((q >> 2) + r.next()) * 8, u = r.next(), v = r.next(), w = r.next(), yaw = r.next() * 6.2832, edge = trailEdge(x, z), d = densityAt(x, z, edge);
      const field = vnoise(x / 38, z / 38, S + 30), rk = d[4] * (0.25 + 1.3 * smoothstep(0.35, 0.8, field)) + 0.02 * d[0];
      if (u < rk) {
        const big = w * w * w, type = d[4] > 0.6 && v > 0.92 ? 5 : v < 0.26 ? 0 : v < 0.5 ? 1 : v < 0.64 ? 2 : v < 0.8 ? 3 : 4, s = type === 5 ? 0.7 + 0.7 * w : type === 4 ? 0.8 + w : 0.35 + 1.5 * big + 0.3 * w;
        if (edge > 0.7 + (PROP_R[type] || 0.4) * s) {
          prop(type, s, yaw, x, z, edge, 0.10);
          for (let c = 0; c < 3; c++) if (r.next() < 0.45) { const a = r.next() * 6.28, l = s * (1.1 + r.next()), X = x + Math.cos(a) * l, Z = z + Math.sin(a) * l, e2 = trailEdge(X, Z), s2 = s * (0.2 + 0.3 * r.next()); if (e2 > 0.6 + s2) prop((r.next() * 5) | 0, s2, r.next() * 6.28, X, Z, e2, 0.08); }
        }
      } else if (d[0] > 0.25) {
        if (u > 0.955) { if (edge > 4.6) prop(v < 0.55 ? 6 : 7, 0.75 + 0.5 * w, yaw, x, z, edge, 0.02); }
        else if (u > 0.915 && edge > 1.4) prop(8, 0.6 + 0.6 * w, yaw, x, z, edge, 0.02);
      }
    }
    // roots spill toward the trail from the trunks that crowd it
    for (const T of trees) if (T[0] < 4 && T[10] < 4.5 && r.next() < 0.6) prop(9, 0.9 + 0.5 * r.next(), r.next() * 6.28, T[1], T[3], T[10], 0);

    const pack = (list, kinds) => {
      list.sort((a, b) => a[0] - b[0]);
      const data = new Float32Array(list.length * STRIDE), rank = new Float32Array(list.length), start = new Uint16Array(kinds + 1); let i = 0;
      for (let t = 0; t < kinds; t++) { start[t] = i; while (i < list.length && list[i][0] === t) { const e = list[i], o = i * STRIDE; data[o] = e[1]; data[o + 1] = e[2]; data[o + 2] = e[3]; data[o + 3] = e[4]; data[o + 4] = e[5]; data[o + 5] = e[6]; data[o + 6] = e[7]; data[o + 7] = e[8]; rank[i] = e[9]; i++; } }
      start[kinds] = i; return { n: list.length, data, rank, start };
    };
    return { cx, cz, x: x0 + 16, z: z0 + 16, y: world.heightAt(x0 + 16, z0 + 16), trees: pack(trees, TREES.length), props: pack(recs, PROPS.length) };
  }

  /** Cell record {trees:{n,data,rank,start}, props:{...}}; start[type]..start[type+1] is that type's range. Cached. */
  function treeCell(cx, cz) {
    if (cx < 0 || cz < 0 || cx >= CN || cz >= CN) return null;
    const q = cz * CN + cx; let c = cells.get(q); if (!c) { c = buildTreeCell(cx, cz); cells.set(q, c); } return c;
  }

  // ---------------------------------------------------------------- colliders
  const POST = { lift_tower: 0.45, tower: 0.45, sign: 0.09, trail_sign: 0.09, feature_sign: 0.07, trail_map: 0.12, start_gate: 0.16, gate: 0.16, arch: 0.18, banner: 0.18 };
  const posts = [];
  for (const s of world.structures ?? []) {
    const pr = POST[s.type]; if (!pr) continue; const w = s.halfWidth ?? (s.type === 'start_gate' || s.type === 'gate' ? (s.width ?? 3.4) / 2 + 0.2 : s.type === 'trail_map' ? 1.1 : s.type === 'arch' || s.type === 'banner' ? 2.6 : 0), c = Math.cos(s.heading ?? 0), n = Math.sin(s.heading ?? 0);
    for (const k of w ? [-w, w] : [0]) posts.push({ x: s.x + c * k, z: s.z - n * k, r: pr, y0: s.y - 1, y1: s.y + (s.type.includes('tower') ? 14 : 3), type: 'post' });
  }
  const emit = (out, n, x, z, r, y0, y1, type) => { const o = out[n] ?? (out[n] = { x: 0, z: 0, r: 0, y0: 0, y1: 0, type: '' }); o.x = x; o.z = z; o.r = r; o.y0 = y0; o.y1 = y1; o.type = type; return n + 1; };
  /** Fill out[0..n-1] with upright cylinders touching the circle; entries are reused, so nothing is allocated once warm. */
  function collidersNear(x, z, rad, out) {
    let n = 0; const pad = rad + 3.5;
    for (let cz = Math.floor((z - pad + HALF) / TREE_CELL); cz <= Math.floor((z + pad + HALF) / TREE_CELL); cz++) for (let cx = Math.floor((x - pad + HALF) / TREE_CELL); cx <= Math.floor((x + pad + HALF) / TREE_CELL); cx++) {
      const c = treeCell(cx, cz); if (!c) continue;
      for (let pass = 0; pass < 2; pass++) {
        const L = pass ? c.props : c.trees, RR = pass ? PROP_R : TREE_R, kinds = pass ? PROPS.length : TREES.length;
        for (let t = 0; t < kinds; t++) { if (!RR[t]) continue;
          for (let i = L.start[t]; i < L.start[t + 1]; i++) { const o = i * STRIDE, s = L.data[o + 3], R = RR[t] * s * (pass ? 0.92 : 1), dx = L.data[o] - x, dz = L.data[o + 2] - z, q = R + rad;
            if ((pass && R < 0.28) || dx * dx + dz * dz > q * q) continue; const y = L.data[o + 1];
            n = emit(out, n, L.data[o], L.data[o + 2], R, y - 0.5, y + (pass ? PROP_TOP[t] : TREE_H[t]) * s, pass && t < 6 ? 'rock' : 'tree'); } }
      }
    }
    for (let i = 0; i < posts.length; i++) { const p = posts[i], dx = p.x - x, dz = p.z - z, q = p.r + rad; if (dx * dx + dz * dz <= q * q) n = emit(out, n, p.x, p.z, p.r, p.y0, p.y1, 'post'); }
    return n;
  }

  // ---------------------------------------------------------------- ground cover
  const hs = new Float32Array(25), ds = new Float32Array(25 * 6), es = new Float32Array(25), NG = GROUND.length;
  /**
   * Fill a reusable record for 8 m cell (gx,gz): rec.data (Float32Array), rec.start (Uint16Array NG+1). Heights and densities come from a 2 m
   * lattice inside the cell; only plants within reach of a trail edge pay for an exact test.
   */
  function groundCell(gx, gz, rec, amount = 1) {
    const x0 = gx * GROUND_CELL - HALF, z0 = gz * GROUND_CELL - HALF; let any = 0, minE = 99, lo = 1e9, hi = -1e9;
    for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) { const q = j * 5 + i, x = x0 + i * 2, z = z0 + j * 2; const e = es[q] = trailEdge(x, z); if (e < minE) minE = e; const y = hs[q] = world.heightAt(x, z); if (y < lo) lo = y; if (y > hi) hi = y; const d = densityAt(x, z, e < 9 ? e : 99); for (let c = 0; c < 6; c++) { ds[q * 6 + c] = d[c]; any += d[c]; } }
    rec.gx = gx; rec.gz = gz; rec.x = x0 + 4; rec.z = z0 + 4; rec.y = (lo + hi) / 2; rec.r = 6 + (hi - lo) / 2; const start = rec.start; start.fill(0); let n = 0; const cap = rec.data.length / STRIDE, data = rec.data;
    if (any < 0.01) return rec;
    let s = (hash2(gx, gz, S + 40) * 4294967296) | 0; const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const meadowHue = vnoise(x0 / 46, z0 / 46, S + 41), fl = vnoise(x0 / 21, z0 / 21, S + 42), kindOf = vnoise(x0 / 60, z0 / 60, S + 43);
    for (let t = 0; t < NG; t++) {
      start[t] = n;
      const tries = [430, 105, 30, 11, 26, 20, 20][t] * (t < 2 ? amount : 0.4 + 0.6 * amount) | 0;
      for (let q = 0; q < tries && n < cap; q++) {
        const u = rnd() * 4, v = rnd() * 4, a = rnd(), b = rnd(), yaw = rnd() * 6.2832, iu = u | 0, iv = v | 0, fu = u - iu, fv = v - iv, k0 = iv * 5 + iu, w0 = (1 - fu) * (1 - fv), w1 = fu * (1 - fv), w2 = (1 - fu) * fv, w3 = fu * fv;
        const D2 = c => ds[k0 * 6 + c] * w0 + ds[(k0 + 1) * 6 + c] * w1 + ds[(k0 + 5) * 6 + c] * w2 + ds[(k0 + 6) * 6 + c] * w3;
        const grass = D2(3); let p;
        if (t === 0) p = grass * grass; else if (t === 1) p = grass * grass * (0.35 + 0.9 * meadowHue); else if (t === 2) p = D2(2) * (0.35 + 1.1 * fl); else if (t === 3) p = D2(5) * 0.9;
        else p = grass > 0.4 ? smoothstep(0.50, 0.78, fl) * ((t === 4 && kindOf < 0.55) || (t === 5 && kindOf > 0.42 && kindOf < 0.7) || (t === 6 && kindOf > 0.6) ? grass : 0.03) : 0;
        if (DRY && t > 3) p *= t === 4 ? 0 : 0.3;
        if (a >= p) continue;
        const x = x0 + u * 2, z = z0 + v * 2, need = t === 0 ? 0.05 : t === 1 ? 0.5 : t === 2 ? 0.45 : t === 3 ? 0.9 : 0.6;
        if (minE < 6 && trailEdge(x, z) < need) continue;
        let y = hs[k0] * w0 + hs[k0 + 1] * w1 + hs[k0 + 5] * w2 + hs[k0 + 6] * w3; if (minE < 4 || t > 1) y = world.heightAt(x, z); if (y < LAKE + 0.12) continue;
        const o = n++ * STRIDE; data[o] = x; data[o + 1] = y - 0.02; data[o + 2] = z;
        data[o + 3] = t === 0 ? 0.55 + 0.75 * b * (0.4 + 0.6 * grass) : t === 1 ? 0.55 + 0.6 * b : t === 2 ? 0.55 + 0.6 * b : t === 3 ? 0.8 + 0.9 * b : 0.7 + 0.5 * b;
        data[o + 4] = yaw; data[o + 5] = clamp(rnd() * 0.5 + meadowHue * 0.5, 0, 1); data[o + 6] = 0; data[o + 7] = 0;
      }
    }
    start[NG] = n; return rec;
  }
  const newGroundRecord = () => ({ gx: 1e9, gz: 0, x: 0, y: 0, z: 0, r: 0, data: new Float32Array(720 * STRIDE), start: new Uint16Array(NG + 1) });

  return { treeCell, groundCell, newGroundRecord, collidersNear, trailEdge, densityAt, cells, CN, yLo, yHi };
}
