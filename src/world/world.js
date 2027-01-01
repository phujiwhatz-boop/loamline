// Streams the ground around the camera: a quadtree of geomorphing terrain chunks, and high-resolution ribbon meshes along
// the trails. Both sample WorldData.heightAt, so the picture and the physics cannot disagree.
import * as THREE from 'three';
import { createWorldData, LAKE_Y, RIBBON_MARGIN } from './data.js';
import { WORLD_SIZE } from '../core/config.js';
import { createTerrainLook } from './terrainLook.js';
export { LAKE_Y };

const SIZE = WORLD_SIZE, ROOT = 1024, CELLS = 64, V = CELLS + 1, LEVELS = 5;          // level 0 = 64 m chunks of 1 m cells
const SEG = 32, WOOD_SINK = 0.10;                                              // planks are ENV's; the earth sits just below them
const tick = () => new Promise(r => setTimeout(r, 0));

export async function createWorld({ scene, quality, onProgress = () => {} }) {
  const world = createWorldData(); onProgress(0.25); await tick();
  const look = await createTerrainLook(world); onProgress(0.6); await tick();
  const group = new THREE.Group(); group.name = 'ground'; scene.add(group);
  const qk = quality?.id === 0 ? 0.68 : 1, RANGE = [115, 245, 520, 1150, 1e9].map(r => r * qk), RIBBON = [48 * qk, 110 * qk, 225 * qk];
  const H = world.heightAt;

  // ================================================================== terrain chunks
  const NV = V * V + 4 * V;                                                    // grid + skirt
  const index = (() => {
    const a = []; for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) { const p = j * V + i; a.push(p, p + V, p + V + 1, p, p + V + 1, p + 1); }
    const edge = (at, base, flip) => { for (let i = 0; i < CELLS; i++) { const p = at(i), q = at(i + 1), s = base + i; if (flip) a.push(p, s, q, q, s, s + 1); else a.push(p, q, s, q, s + 1, s); } };
    edge(i => i, V * V, false); edge(i => (V - 1) * V + i, V * V + V, true); edge(i => i * V, V * V + 2 * V, true); edge(i => i * V + V - 1, V * V + 3 * V, false);
    return new THREE.BufferAttribute(new Uint16Array(a), 1);
  })();
  const nodes = new Map(), queue = []; let job = null, built = 0;
  function node(l, i, j) { const k = l * 1e8 + i * 1e4 + j; let n = nodes.get(k); if (!n) { const s = CELLS << l; nodes.set(k, n = { l, i, j, k, s, x: i * s - SIZE / 2, z: j * s - SIZE / 2, mesh: null, queued: false, used: 0 }); } return n; }
  const distTo = (n, p) => Math.hypot(Math.max(n.x - p.x, 0, p.x - n.x - n.s), Math.max(n.z - p.z, 0, p.z - n.z - n.s));

  const W2 = V + 2, hs = new Float32Array(W2 * W2), es = new Float32Array(W2 * W2); // heights with a one-cell border, reused by every job
  function* buildChunk(n) {
    const c = 1 << n.l, cut = n.l <= 2;
    for (let j = 0; j < W2; j++) { for (let i = 0; i < W2; i++) { const o = j * W2 + i; hs[o] = H(n.x + (i - 1) * c, n.z + (j - 1) * c); es[o] = cut ? world.ribbonEdge() : 3; } if ((j & 7) === 7) yield; }
    const pos = new Float32Array(NV * 3), nor = new Int8Array(NV * 4), mor = new Float32Array(NV * 2), edg = new Float32Array(NV), at = (i, j) => hs[(j + 1) * W2 + i + 1]; let lo = 1e9, hi = -1e9;
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const o = j * V + i, y = at(i, j), dx = at(i + 1, j) - at(i - 1, j), dz = at(i, j + 1) - at(i, j - 1), l = 127 / Math.hypot(dx, 2 * c, dz);
      pos[o * 3] = i * c; pos[o * 3 + 1] = y; pos[o * 3 + 2] = j * c; nor[o * 4] = -dx * l; nor[o * 4 + 1] = 2 * c * l; nor[o * 4 + 2] = -dz * l; if (y < lo) lo = y; if (y > hi) hi = y;
      const oi = i & 1, oj = j & 1, co = oi && oj ? (at(i - 1, j - 1) + at(i + 1, j + 1)) / 2 : oi ? (at(i - 1, j) + at(i + 1, j)) / 2 : oj ? (at(i, j - 1) + at(i, j + 1)) / 2 : y;
      mor[o * 2] = co - y; mor[o * 2 + 1] = RANGE[n.l]; edg[o] = es[(j + 1) * W2 + i + 1];
    }
    const skirt = (base, src) => { for (let i = 0; i < V; i++) { const a = src(i), o = base + i; pos[o * 3] = pos[a * 3]; pos[o * 3 + 1] = pos[a * 3 + 1] - 1.2 * c; pos[o * 3 + 2] = pos[a * 3 + 2]; nor.copyWithin(o * 4, a * 4, a * 4 + 4); mor[o * 2] = mor[a * 2]; mor[o * 2 + 1] = mor[a * 2 + 1]; edg[o] = edg[a]; } };
    skirt(V * V, i => i); skirt(V * V + V, i => (V - 1) * V + i); skirt(V * V + 2 * V, i => i * V); skirt(V * V + 3 * V, i => i * V + V - 1); yield;
    const g = new THREE.BufferGeometry(); g.setIndex(index); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); g.setAttribute('aMorph', new THREE.BufferAttribute(mor, 2)); g.setAttribute('aEdge', new THREE.BufferAttribute(edg, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(n.s / 2, (lo + hi) / 2, n.s / 2), Math.hypot(n.s / 2, n.s / 2, (hi - lo) / 2 + 2)); g.boundingBox = new THREE.Box3(new THREE.Vector3(0, lo - 2, 0), new THREE.Vector3(n.s, hi, n.s));
    const m = new THREE.Mesh(g, look.hill); m.position.set(n.x, 0, n.z); m.updateMatrix(); m.matrixAutoUpdate = false; m.receiveShadow = true; m.castShadow = n.l <= 1; m.visible = false; m.name = 'hill' + n.l; group.add(m); m.updateMatrixWorld(true); n.mesh = m; built++;
  }
  const want = (n, d) => { if (!n.mesh && n !== job?.n) { n.pri = d + n.l * 30; if (!n.queued) { n.queued = true; queue.push(n); } } };
  let frameNo = 0; const shown = new Set();
  /** Draw a node, or its four children once all of them exist. */
  function visit(n, p, d) {
    n.used = frameNo;
    if (n.l > 0 && d < RANGE[n.l - 1]) {
      let ok = true; const kids = n.kids || (n.kids = [0, 1, 2, 3].map(q => node(n.l - 1, n.i * 2 + (q & 1), n.j * 2 + (q >> 1)))), ds = kids.map(k => distTo(k, p));
      for (let q = 0; q < 4; q++) { kids[q].used = frameNo; if (!kids[q].mesh) { ok = false; want(kids[q], ds[q]); } }
      if (ok || !n.mesh) { for (let q = 0; q < 4; q++) visit(kids[q], p, ds[q]); return; }
      // keep descending through ready children so the detail near the camera is requested without waiting
    }
    if (n.mesh) shown.add(n); else want(n, d);
  }

  // ================================================================== trail ribbons
  const segs = [], COLS = [18, 9, 5], mt = {};
  world.trails.forEach((t, ti) => { for (let a = 0; a < t.n - 2; a += SEG) { const b = Math.min(t.n - 1, a + SEG); if (b - a < 1) continue; const m = (a + b) >> 1; segs.push({ t, ti, a, b: t.n - 1 - b < 6 ? t.n - 1 : b, x: t.x[m], z: t.z[m], r: (b - a) / 2 + 2, lod: [null, null, null], cur: -1, used: 0 }); if (t.n - 1 - b < 6) break; } });
  function* buildSeg(S, L) {
    const { t, a, b } = S, n = COLS[L], rows = [], base = [0.5, 1, 2][L], fine = [0.25, 0.5, 1][L];
    for (let s = a; s < b - 1e-6;) { rows.push(s); const i = Math.min(t.n - 1, s | 0), busy = t.kick[i] > 0.01 || t.kick[Math.min(t.n - 1, i + 1)] > 0.01 || t.rocky[i] > 0.1; s += busy ? fine : base; } rows.push(b);
    const M = rows.length, C = 2 * n + 1, pos = new Float32Array((M + 2) * C * 3), T = new Float32Array(M * C * 4), U = new Float32Array(M * C * 4), nor = new Int8Array(M * C * 4);
    const ss = [Math.max(0, rows[0] - fine), ...rows, Math.min(t.n - 1, b + fine)], ox = S.x, oz = S.z, Y = []; let lo = 1e9, hi = -1e9;
    for (let r = 0; r < M + 2; r++) {
      const s = ss[r], i = Math.min(t.n - 2, s | 0), f = s - i, g = 1 - f, cx = t.x[i] * g + t.x[i + 1] * f, cz = t.z[i] * g + t.z[i + 1] * f; let tx = t.tx[i] * g + t.tx[i + 1] * f, tz = t.tz[i] * g + t.tz[i + 1] * f; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
      const WL = t.PL[i] * g + t.PL[i + 1] * f + RIBBON_MARGIN, WR = t.PR[i] * g + t.PR[i + 1] * f + RIBBON_MARGIN;
      for (let c = 0; c < C; c++) {
        const q = (c - n) / n, e = Math.abs(q), d = (q > 0 ? WL : -WR) * (0.72 * e + 0.28 * e * e), o = r * C + c, x = cx + tz * d, z = cz - tx * d; let y;
        if (r > 0 && r <= M) {
          const k = ((r - 1) * C + c) * 4; y = H(x, z); world.matAt(x, z, y, mt); if (mt.surface === 4) y -= WOOD_SINK;
          T[k] = d; T[k + 1] = s; T[k + 2] = mt.wear; T[k + 3] = mt.damp; U[k] = mt.weight; U[k + 1] = mt.slab ? 2 : mt.surface === 2 ? 1 : 0; U[k + 2] = mt.curv; U[k + 3] = mt.brake || 0;
        } else y = H(x, z);
        pos[o * 3] = x - ox; pos[o * 3 + 1] = y; pos[o * 3 + 2] = z - oz; if (y < lo) lo = y; if (y > hi) hi = y;
      }
      if ((r & 3) === 3) yield;
    }
    for (let r = 1; r <= M; r++) for (let c = 0; c < C; c++) {
      const o = r * C + c, u = (o - C) * 3, d = (o + C) * 3, w = (c > 0 ? o - 1 : o) * 3, e = (c < C - 1 ? o + 1 : o) * 3;
      const ax = pos[d] - pos[u], ay = pos[d + 1] - pos[u + 1], az = pos[d + 2] - pos[u + 2], bx = pos[e] - pos[w], by = pos[e + 1] - pos[w + 1], bz = pos[e + 2] - pos[w + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const l = 127 / (Math.hypot(nx, ny, nz) || 1) * (ny < 0 ? -1 : 1), k = ((r - 1) * C + c) * 4; nor[k] = nx * l; nor[k + 1] = ny * l; nor[k + 2] = nz * l;
    }
    const ix = []; for (let r = 0; r < M - 1; r++) for (let c = 0; c < C - 1; c++) { const p = r * C + c; ix.push(p, p + C, p + 1, p + 1, p + C, p + C + 1); } // left is +d: this winding faces up
    // Skirt down both edges: beside a steep lip the coarser hill mesh can sit lower than the ribbon, and the sky would show through the gap.
    const nv = M * C, P2 = new Float32Array((nv + 2 * M) * 3), T2 = new Float32Array((nv + 2 * M) * 4), U2 = new Float32Array((nv + 2 * M) * 4), N2 = new Int8Array((nv + 2 * M) * 4);
    P2.set(pos.subarray(C * 3, (M + 1) * C * 3)); T2.set(T); U2.set(U); N2.set(nor);
    for (let r = 0; r < M; r++) for (let e = 0; e < 2; e++) {
      const from = r * C + e * (C - 1), to = nv + r * 2 + e; P2.copyWithin(to * 3, from * 3, from * 3 + 3); P2[to * 3 + 1] -= 1.5; for (const A of [T2, U2, N2]) A.copyWithin(to * 4, from * 4, from * 4 + 4);
      if (r < M - 1) { const f2 = from + C, t2 = to + 2; ix.push(from, to, f2, f2, to, t2, from, f2, to, f2, t2, to); }      // both windings: it is seen from either side
    }
    const g = new THREE.BufferGeometry(); g.setIndex(ix); g.setAttribute('position', new THREE.BufferAttribute(P2, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N2, 4, true)); g.setAttribute('aT', new THREE.BufferAttribute(T2, 4)); g.setAttribute('aU', new THREE.BufferAttribute(U2, 4)); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, look.trail); m.position.set(ox, 0, oz); m.updateMatrix(); m.matrixAutoUpdate = false; m.receiveShadow = true; m.castShadow = L < 2; m.visible = false; m.name = 'trail' + L; group.add(m); m.updateMatrixWorld(true); S.lod[L] = m;
  }

  // ================================================================== work loop
  const pend = []; const ribbonMax = RIBBON[2];
  function* idle() {}
  function pump(ms, all = false) { // run build jobs until the time budget is spent
    const t0 = performance.now();
    for (;;) {
      if (!job) {
        let S = null, bi = -1, bp = 1e9; for (let i = 0; i < pend.length; i++) if (pend[i].pri < bp) { bp = pend[i].pri; bi = i; }
        let ni = -1, np = 1e9; for (let i = 0; i < queue.length; i++) if (queue[i].pri < np) { np = queue[i].pri; ni = i; }
        if (bi < 0 && ni < 0) return true;
        if (bi >= 0 && (bp <= np || ni < 0)) { S = pend.splice(bi, 1)[0]; job = { it: buildSeg(S.S, S.L), S: S.S }; }
        else { const n = queue[ni]; queue[ni] = queue[queue.length - 1]; queue.pop(); n.queued = false; if (n.mesh || (!all && frameNo - n.used > 30)) continue; job = { it: buildChunk(n), n }; }
      }
      do { if (job.it.next().done) { job = null; break; } } while (all || performance.now() - t0 < ms);
      if (!all && performance.now() - t0 >= ms) return false;
    }
  }

  const last = new THREE.Vector3(1e9, 0, 0); let dirty = true, cut = 0;
  function select(p) {
    frameNo++; shown.forEach(n => { n.was = true; }); const before = new Set(shown); shown.clear(); queue.length = 0; for (const n of nodes.values()) n.queued = false;
    for (let j = 0; j < SIZE / ROOT; j++) for (let i = 0; i < SIZE / ROOT; i++) { const n = node(LEVELS - 1, i, j); visit(n, p, distTo(n, p)); }
    before.forEach(n => { if (!shown.has(n) && n.mesh) n.mesh.visible = false; }); shown.forEach(n => { n.mesh.visible = true; });
    // ribbons: nearest detail first; the cut radius only reaches as far as ribbons exist
    pend.length = 0; let safe = ribbonMax;
    for (const S of segs) {
      const d = Math.max(0, Math.hypot(S.x - p.x, S.z - p.z) - S.r), L = d < RIBBON[0] ? 0 : d < RIBBON[1] ? 1 : d < ribbonMax + 25 ? 2 : -1; S.used = L >= 0 ? frameNo : S.used;
      if (L >= 0 && !S.lod[L] && job?.S !== S) pend.push({ S, L, pri: d * 0.8 - 25 }); let c = L;
      if (L >= 0 && !S.lod[L]) { c = -1; for (let k = 2; k >= 0; k--) if (S.lod[k]) c = k; } if (L >= 0 && c < 0) safe = Math.min(safe, d);
      if (c !== S.cur) { if (S.cur >= 0 && S.lod[S.cur]) S.lod[S.cur].visible = false; if (c >= 0) S.lod[c].visible = true; S.cur = c; }
      for (let k = 0; k < 3; k++) if (S.lod[k] && k !== c && (L < 0 || (k < L && d > RIBBON[k] * 1.6))) { S.lod[k].geometry.dispose(); group.remove(S.lod[k]); S.lod[k] = null; }
    }
    cut = safe;
    // forget chunks not wanted for a while
    if (nodes.size > 260) for (const [k, n] of nodes) if (n.mesh && !n.mesh.visible && n.l < 3 && frameNo - n.used > 240) { n.mesh.geometry.dispose(); group.remove(n.mesh); n.mesh = null; }
  }
  world.update = (p, dt) => {
    look.uniforms.wCam.value.copy(p); const jump = Math.hypot(p.x - last.x, p.z - last.z);
    if (jump > 90) { last.copy(p); select(p); let g = 0; while ((pend.length || queue.length || job) && g++ < 12) { pump(0, true); select(p); } } // teleport: build it all now
    else { if (jump > 1.5 || dirty) { last.copy(p); select(p); } const b = built, n = pend.length + queue.length; dirty = n > 0 || !!job; if (dirty) { pump(2.6); } void b; }
    look.uniforms.wCut.value = cut;
  };
  world.groundMeshes = group; world.look = look; world.streamStats = () => ({ chunks: shown.size, nodes: nodes.size, queued: queue.length + pend.length, cut });

  backdrop(world, group, look.hill); onProgress(0.7); await tick();
  // coarse levels never leave memory, so there is always something to draw
  for (let l = LEVELS - 1; l >= 3; l--) { const k = SIZE / (CELLS << l); for (let j = 0; j < k; j++) { for (let i = 0; i < k; i++) { const it = buildChunk(node(l, i, j)); while (!it.next().done); } } onProgress(0.7 + (5 - l) * 0.1); await tick(); }
  const s = world.spawns[0]; world.update(new THREE.Vector3(s.x, H(s.x, s.z) + 2, s.z), 0); onProgress(1);
  return world;
}

/** The ranges beyond the map: a ring that starts on the map's own edge and climbs into ridgelines. Never ridden, only looked at. */
function backdrop(world, group, mat) {
  const A = 320, R = 34, pos = [], ix = [], mor = new Float32Array(A * R * 2), edg = new Float32Array(A * R).fill(3), h1 = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
  const vn = (x, z) => { const i = Math.floor(x), j = Math.floor(z), a = x - i, b = z - j, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b); return (h1(i, j) * (1 - u) + h1(i + 1, j) * u) * (1 - v) + (h1(i, j + 1) * (1 - u) + h1(i + 1, j + 1) * u) * v; };
  const ridge = (x, z) => { let s = 0, a = 1, f = 1 / 1700, n = 0; for (let o = 0; o < 5; o++) { s += a * (1 - Math.abs(2 * vn(x * f + o * 19.7, z * f + 4.1) - 1)) ** 1.6; n += a; a *= 0.48; f *= 2.05; } return s / n; };
  const E = WORLD_SIZE / 2 - 1, mesa = world.theme?.desert, tall = Math.min(1.75, Math.max(1, Math.max(...world.hubs.map(h => h.y)) / 950));
  for (let r = 0; r < R; r++) for (let a = 0; a < A; a++) {
    const t = a / A * 4, k = Math.floor(t), q = (t - k) * 2 - 1, ex = k === 0 ? q : k === 1 ? 1 : k === 2 ? -q : -1, ez = k === 0 ? -1 : k === 1 ? q : k === 2 ? 1 : -q, m = r / (R - 1), D = 3600 * m ** 1.5;
    const l = Math.hypot(ex, ez), x = ex * E + ex / l * D * 1.25, z = ez * E + ez / l * D * 1.25, e = world.groundAt(ex * E, ez * E), w = Math.min(1, D / 700), s = w * w * (3 - 2 * w), south = Math.max(0, ez) * (1 - Math.abs(ex) * 0.75);
    const far = Math.min(1, D / 2600); let y = e * (1 - s) + s * tall * ((130 + 640 * far) * (1 - 0.62 * south) + (ridge(x, z) - 0.45) * (1250 - 520 * south) * (0.45 + 0.55 * far));
    if (mesa) { const q = y / 88, f = q - Math.floor(q), st = (Math.floor(q) + (f < 0.62 ? f * 0.3 : 0.186 + (f - 0.62) * 2.142)) * 88; y = (y + (st - y) * s * 0.9) * (1 - 0.35 * s); }
    pos.push(x, Math.max(r === 0 ? e - 1.5 : 5, y), z);
  }
  for (let r = 0; r < R - 1; r++) for (let a = 0; a < A; a++) { const p = r * A + a, q = r * A + (a + 1) % A; ix.push(p, q, p + A, q, q + A, p + A); }
  const g = new THREE.BufferGeometry(); g.setIndex(ix); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
  const n = g.attributes.normal; let up = 0; for (let i = 0; i < n.count; i++) up += n.getY(i); if (up < 0) { const a = g.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } g.computeVertexNormals(); }
  g.setAttribute('aMorph', new THREE.BufferAttribute(mor, 2)); g.setAttribute('aEdge', new THREE.BufferAttribute(edg, 1)); const mesh = new THREE.Mesh(g, mat); mesh.name = 'backdrop'; mesh.matrixAutoUpdate = false; mesh.receiveShadow = false; group.add(mesh);
}
