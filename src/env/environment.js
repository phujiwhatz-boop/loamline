// The forest: placement from scatter.js, geometry from assets/env_*.glb, three tiers of detail.
//
//   near   (<~35 m)   LOD0 trees, one instanced draw per species          | rebuilt from cells when the camera has moved or turned enough
//   mid    (~35-110)  LOD1 trees                                           | "
//   far    (110 m ->) one static instanced quad per tree, in 512 m tiles   | never re-uploaded: tiles are culled, thinned by rank in the shader
//   shadows           cascade 0 gets real LOD1 geometry, outer cascades get sun-facing impostors (2 triangles per tree)
//   ground            8 m cells on a torus around the camera, generated under a time budget, fading by scale at the rim
//
// Hot paths do not allocate: instance records are copied between preallocated Float32Arrays.
import * as THREE from 'three';
import { loadGLB, loadTexture, assetURL } from '../core/assets.js';
import { QUALITY, WORLD_SIZE } from '../core/config.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createScatter, TREES, TREE_H, PROPS, GROUND, STRIDE, TREE_CELL, GROUND_CELL } from './scatter.js';
import { ENV, IMP, loadMaterialLib, foliage, rock, impostor } from './materials.js';
import { createStructures } from './structures.js';
import { createProps } from './props.js';

const HALF = WORLD_SIZE / 2, NT = TREES.length, NIMP = 9, SAPLING = 9, TILE = 512;
const tick = () => new Promise(r => setTimeout(r, 0));

/** One instanced draw. Records [0, main) are for the camera; [0, shadow) for shadow cascades, so extra casters may follow the visible ones. */
class Pool {
  constructor(scene, geo, m, cap, { layer = 0, cast = -1, name = '' } = {}) {
    const g = new THREE.InstancedBufferGeometry(); g.index = geo.index; for (const k of ['position', 'normal', 'uv', 'aData']) if (geo.attributes[k]) g.setAttribute(k, geo.attributes[k]);
    this.cap = cap; this.a = new Float32Array(cap * 4); this.b = new Float32Array(cap * 4); this.n = 0; this.main = 0; this.total = 0; this.tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    this.A = new THREE.InstancedBufferAttribute(this.a, 4); this.B = new THREE.InstancedBufferAttribute(this.b, 4); this.A.setUsage(THREE.DynamicDrawUsage); this.B.setUsage(THREE.DynamicDrawUsage);
    this.rA = { start: 0, count: 0 }; this.rB = { start: 0, count: 0 };
    g.setAttribute('iA', this.A); g.setAttribute('iB', this.B); g.instanceCount = 0; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    const o = this.mesh = new THREE.Mesh(g, m.mat); o.name = 'env:' + name; o.frustumCulled = false; o.matrixAutoUpdate = false; o.castShadow = cast >= 0; o.receiveShadow = true; o.customDepthMaterial = m.depth; if (layer) o.layers.set(layer);
    if (cast >= 0) { o.onBeforeShadow = (r, ob, cam, sc) => { g.instanceCount = cascadeOf(sc) <= cast ? this.total : 0; }; o.onAfterShadow = () => { g.instanceCount = this.main; }; }
    scene.add(o);
  }
  begin() { this.n = 0; }
  push(d, o) {
    const i = this.n; if (i >= this.cap) return; const j = i * 4, a = this.a, b = this.b;
    a[j] = d[o]; a[j + 1] = d[o + 1]; a[j + 2] = d[o + 2]; a[j + 3] = d[o + 3]; b[j] = d[o + 4]; b[j + 1] = d[o + 5]; b[j + 2] = d[o + 6]; b[j + 3] = d[o + 7]; this.n = i + 1;
  }
  endMain() { this.main = this.n; }
  commit() {
    this.total = this.n; this.mesh.geometry.instanceCount = this.main; this.mesh.visible = this.total > 0; if (!this.total) return;
    // reuse the range objects: addUpdateRange() would allocate on every rebuild
    this.rA.count = this.rB.count = this.total * 4; this.A.updateRanges.length = this.B.updateRanges.length = 0; this.A.updateRanges.push(this.rA); this.B.updateRanges.push(this.rB); this.A.needsUpdate = this.B.needsUpdate = true;
  }
}
/** RENDER tags its shadow cameras; otherwise judge by footprint. */
const cascadeOf = c => c.userData?.cascade ?? (c.right - c.left < 40 ? 0 : c.right - c.left < 130 ? 1 : 2);

export async function createEnvironment({ scene, world, quality = QUALITY.high, onProgress = () => {} }) {
  const q = typeof quality === 'string' ? QUALITY[quality] : quality, lv = q.id ?? 2;
  const L = await loadMaterialLib(), tx = (n, srgb) => loadTexture('env_tex/' + n, { srgb, aniso: lv ? 8 : 4 }).then(t => { t.flipY = false; return t; });
  const [treeC, treeN, plantC, plantN, rockC, rockN, mossC, impC, impN, trees, plants, impMeta] = await Promise.all([
    tx('tree_c.webp', true), tx('tree_n.webp'), tx('plant_c.webp', true), tx('plant_n.webp'), tx('rock_c.webp', true), tx('rock_n.webp'), tx('moss_c.webp', true), tx('imp_c.webp', true), tx('imp_n.webp'),
    loadGLB('env_trees.glb'), loadGLB('env_plants.glb'), fetch(assetURL('env_tex/imp.json')).then(r => r.json())]);
  impC.wrapS = impC.wrapT = impN.wrapS = impN.wrapT = THREE.ClampToEdgeWrapping; impC.anisotropy = impN.anisotropy = 2;
  onProgress(0.25, 'Loading forest');
  const geo = {}; for (const g of [trees, plants]) g.scene.traverse(o => { if (o.isMesh) { const G = o.geometry; if (G.attributes.color) { G.setAttribute('aData', G.attributes.color); G.deleteAttribute('color'); } geo[o.name] = G; } });
  const group = new THREE.Group(); group.name = 'environment'; scene.add(group);
  const scatter = createScatter(world, { density: 1 });

  // ---------------------------------------------------------------- distances per quality
  const R0 = [17, 23, 29][lv], R1 = [58, 76, 94][lv], F0 = 5, F1 = 12, RG = [30, 42, 54][lv], RT = [7, 11, 15][lv], amount = q.grass ?? 1;
  const set = (m, a, b, c, d) => (m.uLod.value.set(a, b, c, d), m), INF = 1e6, GREEN = [0.80, 1.0, 0.36];
  // A map may repaint the plants: the same meshes serve fir forest, sagebrush and alpine larch.
  const LK = world.theme?.look || {}, fl = k => LK[k]?.map(v => v.toFixed(3));
  const treeMat = (h, o = {}) => foliage(L, { map: treeC, normalMap: treeN, barkV: 0.75, size: 2048, leaf: fl('tree'), sway: [h * 0.012, h, 1.0], tint: GREEN, translucency: 0.9, ...o });
  const plantMat = (h, o = {}) => foliage(L, { map: plantC, normalMap: plantN, size: 1024, leaf: fl('grass'), sway: [0.03, h, 1], tint: [0.85, 1.0, 0.34], ...o });
  const rockM = (a, b, c, d) => set(rock(L, { map: rockC, normalMap: rockN, moss: mossC, color: LK.rock ? new THREE.Color(...LK.rock) : undefined, mossK: LK.moss }), a, b, c, d);

  // ---------------------------------------------------------------- pools
  const T0 = [], T1 = [], TS = [];
  TREES.forEach((n, t) => {
    const sap = t === SAPLING, tint = t === 5 ? [1.0, 0.72, 0.22] : t === 7 ? [1.0, 0.42, 0.14] : GREEN, h = TREE_H[t], cap = sap ? 700 : 420;
    const near = R0 * (sap ? 0.55 : 1), far = R1 * (sap ? 0.72 : 1);
    T0.push(new Pool(group, geo[n + '_0'], set(treeMat(h, { tint }), -2, -1, near, near + F0), 260, { name: n + '_0' }));
    T1.push(new Pool(group, geo[n + '_1'], set(treeMat(h, { tint }), near, near + F0, far, far + F1), cap * 2, { name: n + '_1', cast: sap ? 1 : -1 }));
    TS.push(sap ? null : new Pool(group, geo[n + '_1'], treeMat(h), 160, { name: n + '_shadow', cast: 0 }));
  });
  const rk0 = rockM(-2, -1, 16, 20), rk1 = rockM(16, 20, R1 * 1.2, R1 * 1.2 + 14), wd0 = set(treeMat(4, { sway: [0, 1, 0] }), -2, -1, 16, 20), wd1 = set(treeMat(4, { sway: [0, 1, 0] }), 16, 20, R1 * 0.8, R1 * 0.8 + 10);
  const P0 = PROPS.map((n, i) => new Pool(group, geo[n + '_0'], i < 6 ? rk0 : wd0, 160, { name: n + '_0' })), P1 = PROPS.map((n, i) => new Pool(group, geo[n + '_1'], i < 6 ? rk1 : wd1, 900, { name: n + '_1', cast: 1 }));
  const G = {}, gp = (key, g, m, cap, cast = -1) => G[key] = new Pool(group, geo[g], m, cap, { layer: 1, name: key, cast });
  gp('tuft', 'tuft_0', set(plantMat(0.42, { push: true, shrink: true, translucency: 1.1 }), -2, -1, RT * 0.7, RT), 9000 * amount + 500 | 0);
  gp('card', 'grass_c', set(plantMat(0.5, { shrink: true, push: true }), RT * 0.55, RT * 0.9, RG * 0.75, RG), 16000 * amount + 500 | 0);
  gp('tall', 'tall_c', set(plantMat(0.85, { shrink: true, push: true, sway: [0.07, 0.85, 1] }), -2, -1, RG * 0.8, RG), 9000 * amount + 300 | 0);
  gp('fern0', 'fern_0', set(plantMat(0.8, { push: true, sway: [0.02, 0.8, 1] }), -2, -1, 11, 14), 700, 0);
  gp('fern1', 'fern_1', set(plantMat(0.8, { sway: [0.02, 0.8, 1] }), 11, 14, RG * 0.75, RG), 4200);
  gp('bush0', 'bush_0', set(plantMat(1, { leaf: fl('bush'), push: true, translucency: 0.6 }), -2, -1, 14, 18), 420, 0);
  gp('bush1', 'bush_1', set(plantMat(1, { leaf: fl('bush'), translucency: 0.6 }), 14, 18, RG * 0.8, RG), 2400);
  for (const n of ['lupine', 'paint', 'arnica']) gp(n, n, set(plantMat(0.6, { leaf: undefined, shrink: true, push: true, sway: [0.05, 0.6, 1] }), -2, -1, RG * 0.7, RG * 0.95), 1500);

  // ---------------------------------------------------------------- far tiles
  const types = impMeta.map((m, i) => new THREE.Vector4(m[0], m[1], TREE_H[i] * 0.012, 0));
  const far = impostor(L, { map: impC, normalMap: impN, types, tint: GREEN, leaf: fl('tree') }); far.uLod.value.set(R1, R1 + F1, INF, INF + 1); const keepMin = [0.16, 0.22, 0.30][lv]; far.uKeep.value.set(180, 1500, keepMin, 1);
  const quad = new THREE.PlaneGeometry(2, 2), tiles = [], TN = WORLD_SIZE / TILE, PER = TILE / TREE_CELL; let count = 0;
  const order = []; const c0 = world.spawns?.[0] ?? { x: 0, z: -1500 }; for (let j = 0; j < TN; j++) for (let i = 0; i < TN; i++) order.push([i, j, Math.hypot((i + 0.5) * TILE - HALF - c0.x, (j + 0.5) * TILE - HALF - c0.z)]); order.sort((a, b) => a[2] - b[2]);
  const tileRank = new Float32Array(9000), idx = []; let t0 = performance.now();
  for (let k = 0; k < order.length; k++) {
    const [ti, tj] = order[k]; idx.length = 0; let n = 0; const src = []; let y0 = 1e9, y1 = -1e9;
    for (let j = 0; j < PER; j++) for (let i = 0; i < PER; i++) {
      const c = scatter.treeCell(ti * PER + i, tj * PER + j), T = c.trees; count += T.n;
      for (let t = 0; t < NIMP; t++) for (let e = T.start[t]; e < T.start[t + 1]; e++) { src.push(T.data, e * STRIDE, t); tileRank[n] = T.rank[e]; idx.push(n++); const y = T.data[e * STRIDE + 1]; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (performance.now() - t0 > 24) { onProgress(0.3 + 0.65 * k / order.length, 'Planting trees'); await tick(); t0 = performance.now(); }
    }
    if (!n) continue; idx.sort((a, b) => tileRank[a] - tileRank[b]);       // rank order: a prefix of the buffer is an even thinning of the tile
    const a = new Float32Array(n * 4), b = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { const s = idx[i], d = src[s * 3], o = src[s * 3 + 1], j = i * 4; a[j] = d[o]; a[j + 1] = d[o + 1]; a[j + 2] = d[o + 2]; a[j + 3] = d[o + 3]; b[j] = d[o + 4]; b[j + 1] = d[o + 5]; b[j + 2] = src[s * 3 + 2]; b[j + 3] = tileRank[s]; }
    const g = new THREE.InstancedBufferGeometry(); g.index = quad.index; g.setAttribute('position', quad.attributes.position); g.setAttribute('uv', quad.attributes.uv); g.setAttribute('normal', quad.attributes.normal); g.setAttribute('iA', new THREE.InstancedBufferAttribute(a, 4)); g.setAttribute('iB', new THREE.InstancedBufferAttribute(b, 4)); g.instanceCount = n;
    const m = new THREE.Mesh(g, far.mat); m.name = 'env:far'; m.customDepthMaterial = far.depth; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.matrixAutoUpdate = false; g.boundingSphere = new THREE.Sphere(new THREE.Vector3((ti + 0.5) * TILE - HALF, (y0 + y1) / 2 + 15, (tj + 0.5) * TILE - HALF), Math.hypot(TILE * 0.71 + 6, (y1 - y0) / 2 + 22));
    const T = { m, g, n, sph: g.boundingSphere, draw: n, dist: 0 }; m.onBeforeShadow = (r, o, cam, sc) => { g.instanceCount = cascadeOf(sc) >= 1 && T.dist < 440 ? n : 0; }; m.onAfterShadow = () => { g.instanceCount = T.draw; }; group.add(m); tiles.push(T);
  }

  // ---------------------------------------------------------------- poplars: the alder, drawn out tall and narrow, in planted rows
  let poplars = null;
  if (world.theme?.poplars) {
    // a Lombardy poplar is a column of upswept branches from the knees up: small crowns stacked on one trunk, each turned upside down so the boughs point at the sky
    const parts = [], src = geo.alder_1, seg = [[0.6, 5.6, 0.25], [3.6, 6.4, 0.30], [7.4, 6.6, 0.30], [11.4, 6.4, 0.27], [15.2, 5.8, 0.21], [18.8, 5.6, 0.14]];
    const crown = (seg, parts) => seg.forEach(([y0, h, w], i) => { const G = src.clone(), P = G.attributes.position, N = G.attributes.normal, c = Math.cos(i * 2.4), q = Math.sin(i * 2.4); for (let v = 0; v < P.count; v++) { const x = P.getX(v), y = P.getY(v), z = P.getZ(v), nx = N.getX(v), nz = N.getZ(v); P.setXYZ(v, (x * c + z * q) * w, y0 + h * (1 - y / 15), (z * c - x * q) * w); N.setXYZ(v, nx * c + nz * q, -N.getY(v), nz * c - nx * q); } parts.push(G); }); crown(seg, parts);
    const trunk = src.clone(); { const P = trunk.attributes.position; for (let v = 0; v < P.count; v++) { const r = Math.hypot(P.getX(v), P.getZ(v)), k = r > 0.45 ? 0 : 1.1; P.setXYZ(v, P.getX(v) * k, P.getY(v) * 1.35, P.getZ(v) * k); } } parts.push(trunk);
    const less = [trunk]; crown([[0.6, 9.5, 0.30], [8.2, 8.6, 0.30], [15.0, 9.0, 0.18]], less);
    const g1 = mergeGeometries(parts), g2 = mergeGeometries(less), sway = { sway: [0.35, 25, 1], tint: [0.50, 0.78, 0.30] };
    const near = new Pool(group, g1, set(treeMat(25, sway), -2, -1, INF, INF + 1), 300, { name: 'poplar_0', cast: 1 }), rest = new Pool(group, g2, set(treeMat(25, sway), -2, -1, INF, INF + 1), 300, { name: 'poplar_1', cast: 2 }), rows = [];
    let k = 0; const o = new Float32Array(8), rnd = i => { const v = Math.sin(i * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
    for (const [x0, z0, x1, z1, step] of world.theme.poplars) { const L = Math.hypot(x1 - x0, z1 - z0), n = Math.round(L / step); for (let i = 0; i <= n; i++) { k++; if (rnd(k) < 0.07) continue; const u = i / n, x = x0 + (x1 - x0) * u + (rnd(k + 500) - 0.5) * 1.1, z = z0 + (z1 - z0) * u + (rnd(k + 900) - 0.5) * 1.1; if (world.edgeAt(x, z) < 1.2) continue;
      o[0] = x; o[1] = world.heightAt(x, z) - 0.15; o[2] = z; o[3] = 0.82 + 0.42 * rnd(k + 77); o[4] = rnd(k + 33) * 6.28; o[5] = rnd(k + 55); o[6] = (rnd(k + 5) - 0.5) * 0.05; o[7] = (rnd(k + 8) - 0.5) * 0.05; rows.push(o.slice()); } }
    poplars = () => { near.begin(); rest.begin(); const hid = []; for (const r of rows) { const d = Math.hypot(r[0] - cam.x, r[2] - cam.z), P = d < 42 ? near : rest; if (d < 20 || sees(r[0], r[1] + 13, r[2], 17)) P.push(r, 0); else if (d < 130) hid.push(r, P); } near.endMain(); rest.endMain(); for (let i = 0; i < hid.length; i += 2) hid[i + 1].push(hid[i], 0); near.commit(); rest.commit(); };
  }

  // ---------------------------------------------------------------- structures
  const structures = await createStructures({ scene: group, world, L, quality: q, plants: { treeC, treeN } });
  const props = await createProps({ scene: group, world });
  onProgress(1, 'Forest ready');

  // ---------------------------------------------------------------- per-frame selection
  const cam = new THREE.Vector3(1e9, 0, 0), fwd = new THREE.Vector3(), lastF = new THREE.Vector3(), pv = new THREE.Matrix4(), fr = new THREE.Frustum(), P = new Float32Array(16), sun = ENV.uSun.value, sl = Math.hypot(sun.x, sun.z), sx = sun.x / sl, sz = sun.z / sl;
  const loadPlanes = (camera, pad) => { fr.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)); for (let i = 0; i < 4; i++) { const p = fr.planes[i]; P[i * 4] = p.normal.x; P[i * 4 + 1] = p.normal.y; P[i * 4 + 2] = p.normal.z; P[i * 4 + 3] = p.constant + pad; } };
  // side planes only: distance limits do the rest
  const sees = (x, y, z, r) => { for (let i = 0; i < 16; i += 4) if (P[i] * x + P[i + 1] * y + P[i + 2] * z + P[i + 3] < -r) return false; return true; };

  const ring = []; { const n = Math.ceil((R1 + F1 + 24) / TREE_CELL); for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) ring.push([i, j, i * i + j * j]); ring.sort((a, b) => a[2] - b[2]); }   // near to far, so early depth rejects more
  const later = new Int32Array(4096); const laterD = new Array(4096).fill(null);
  function selectTrees() {
    const cx = Math.floor((cam.x + HALF) / TREE_CELL), cz = Math.floor((cam.z + HALF) / TREE_CELL), r1 = R1 + F1 + 1;
    for (let t = 0; t < NT; t++) { T0[t].begin(); T1[t].begin(); TS[t]?.begin(); } for (let t = 0; t < P0.length; t++) { P0[t].begin(); P1[t].begin(); }
    const ax = cam.x + fwd.x * 8, az = cam.z + fwd.z * 8; let nl = 0;
    for (let k = 0; k < ring.length; k++) {
      const c = scatter.treeCell(cx + ring[k][0], cz + ring[k][1]); if (!c) continue; const T = c.trees, d = T.data;
      const cellSeen = sees(c.x, c.y + 14, c.z, 52);
      for (let t = 0; t < NT; t++) for (let i = T.start[t], e = T.start[t + 1]; i < e; i++) {
        const o = i * STRIDE, x = d[o], y = d[o + 1], z = d[o + 2], dx = x - cam.x, dy = y - cam.y, dz = z - cam.z, s = d[o + 3], D = Math.sqrt(dx * dx + dy * dy + dz * dz), h = TREE_H[t] * s * 0.5, sap = t === SAPLING;
        if (!sap) {            // caster for cascade 0: does the shadow's ground track pass within ~12 m of the rider?
          const ex = x - ax, ez = z - az, u = ex * sx + ez * sz, v = ex * sz - ez * sx; if (v < 17 && v > -17 && u > -14 && u < h * 4.8 + 14) TS[t].push(d, o);
        }
        const near = R0 * (sap ? 0.55 : 1), lim = sap ? (R1 + F1) * 0.75 : r1; if (D > lim || !cellSeen || !sees(x, y + h, z, h + 2)) { if (sap && D < 24 && nl < 4096) { later[nl] = o; laterD[nl++] = d; } continue; }
        if (D < near + F0 + 1) T0[t].push(d, o); if (D > near - 1) T1[t].push(d, o); else if (sap && nl < 4096) { later[nl] = o; laterD[nl++] = d; }
      }
    }
    T1[SAPLING].endMain(); for (let i = 0; i < nl; i++) T1[SAPLING].push(laterD[i], later[i]);
    for (let t = 0; t < NT; t++) { T0[t].endMain(); T0[t].commit(); if (t !== SAPLING) T1[t].endMain(); T1[t].commit(); if (TS[t]) { TS[t].main = 0; TS[t].commit(); } }
    // props: visible first, then the ones that only matter as shadow casters
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < ring.length; k++) {
        const c = scatter.treeCell(cx + ring[k][0], cz + ring[k][1]); if (!c || !c.props.n) continue; const T = c.props, d = T.data; if (pass && ring[k][2] > 5) break;
        for (let t = 0; t < P0.length; t++) for (let i = T.start[t], e = T.start[t + 1]; i < e; i++) {
          const o = i * STRIDE, dx = d[o] - cam.x, dy = d[o + 1] - cam.y, dz = d[o + 2] - cam.z, s = d[o + 3], D = Math.sqrt(dx * dx + dy * dy + dz * dz), seen = sees(d[o], d[o + 1], d[o + 2], (t === 6 ? 5 : 3) * s), size = t >= 9 ? 0.35 : t === 4 ? 0.3 : t === 5 ? 2.5 : s;
          const inMain = seen && D > 15 && D < (t < 6 ? R1 * 1.2 + 14 : R1 * 0.8 + 10) && D < 30 + size * 110;
          if (pass === 0) { if (seen && D < 21) P0[t].push(d, o); if (inMain) P1[t].push(d, o); } else if (!inMain && D < 60 && size > 0.32) P1[t].push(d, o);
        }
      }
      if (pass === 0) for (let t = 0; t < P0.length; t++) { P0[t].endMain(); P1[t].endMain(); }
    }
    for (let t = 0; t < P0.length; t++) { P0[t].commit(); P1[t].commit(); }
  }

  function selectTiles() {
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i], s = t.sph.center, dx = Math.max(Math.abs(cam.x - s.x) - TILE / 2, 0), dz = Math.max(Math.abs(cam.z - s.z) - TILE / 2, 0), d = t.dist = Math.sqrt(dx * dx + dz * dz);
      const k = far.uKeep.value, u = Math.min(1, Math.max(0, (d - k.x) / (k.y - k.x))), keep = (1 + (k.z - 1) * u * u * (3 - 2 * u)) * k.w;
      t.draw = d < q.viewDist + 300 && sees(s.x, s.y, s.z, t.sph.radius) ? Math.min(t.n, Math.ceil(t.n * keep * 1.03) + 4) : 0; t.g.instanceCount = t.draw;
    }
  }

  // ground torus: slot (gx mod M, gz mod M) owns whichever cell currently maps to it
  const GR = Math.ceil(RG / GROUND_CELL), M = GR * 2 + 1, recs = Array.from({ length: M * M }, () => scatter.newGroundRecord()), gring = [];
  for (let j = -GR; j <= GR; j++) for (let i = -GR; i <= GR; i++) if (Math.hypot(i, j) <= GR + 0.6) gring.push([i, j, i * i + j * j]); gring.sort((a, b) => a[2] - b[2]);
  const mod = (a, n) => ((a % n) + n) % n; let gFull = false, gcx = 1e9, gcz = 1e9;
  function fillGround(ms) {
    const cx = Math.floor((cam.x + HALF) / GROUND_CELL), cz = Math.floor((cam.z + HALF) / GROUND_CELL); if (gFull && cx === gcx && cz === gcz) return false; gcx = cx; gcz = cz; const t = performance.now(); let made = false;
    for (let k = 0; k < gring.length; k++) { const gx = cx + gring[k][0], gz = cz + gring[k][1], r = recs[mod(gz, M) * M + mod(gx, M)]; if (r.gx === gx && r.gz === gz) continue; if (made && performance.now() - t > ms) { gFull = false; return true; } scatter.groundCell(gx, gz, r, amount); made = true; }
    gFull = true; return made;
  }
  const KEYS = Object.values(G);
  function selectGround() {
    for (const p of KEYS) p.begin();
    for (let k = 0; k < gring.length; k++) {
      const gx = gcx + gring[k][0], gz = gcz + gring[k][1], r = recs[mod(gz, M) * M + mod(gx, M)]; if (r.gx !== gx || r.gz !== gz) continue; const S = r.start; if (!S[GROUND.length]) continue;
      const dx = Math.max(Math.abs(r.x - cam.x) - 4, 0), dz = Math.max(Math.abs(r.z - cam.z) - 4, 0), dy = r.y - cam.y, D = Math.sqrt(dx * dx + dz * dz + Math.max(0, Math.abs(dy) - r.r) ** 2), Dm = D + 12, d = r.data, seen = sees(r.x, r.y, r.z, r.r); if (!seen && D > 13) continue;
      if (seen) {
        if (D < RT) for (let i = S[0]; i < S[1]; i++) G.tuft.push(d, i * STRIDE);
        if (Dm > RT * 0.55) for (let i = S[0]; i < S[1]; i += 3) G.card.push(d, i * STRIDE);
        for (let i = S[1]; i < S[2]; i++) G.tall.push(d, i * STRIDE);
        if (D < 14) for (let i = S[2]; i < S[3]; i++) G.fern0.push(d, i * STRIDE); if (Dm > 11) for (let i = S[2]; i < S[3]; i++) G.fern1.push(d, i * STRIDE);
        if (D < 18) for (let i = S[3]; i < S[4]; i++) G.bush0.push(d, i * STRIDE); if (Dm > 14) for (let i = S[3]; i < S[4]; i++) G.bush1.push(d, i * STRIDE);
        for (let i = S[4]; i < S[5]; i++) G.lupine.push(d, i * STRIDE); for (let i = S[5]; i < S[6]; i++) G.paint.push(d, i * STRIDE); for (let i = S[6]; i < S[7]; i++) G.arnica.push(d, i * STRIDE);
      }
    }
    for (const p of KEYS) { p.endMain(); p.commit(); }
  }

  let lastMs = 0; const lastC = new THREE.Vector3(1e9, 0, 0);
  function update(camera, dt, time) {
    const t = performance.now(); camera.updateMatrixWorld(); camera.getWorldPosition(cam); camera.getWorldDirection(fwd); ENV.uCam.value.copy(cam); if (L.own) ENV.uTime.value = time ?? 0;
    const jump = cam.distanceToSquared(lastC) > 40 * 40, moved = cam.distanceToSquared(lastC) > 0.8 * 0.8 || fwd.dot(lastF) < 0.9993, fresh = fillGround(jump ? 1e4 : 1.0);
    // selection keeps a 3 m + ~2 degree margin, so it only has to be redone when the view has really changed
    if (moved || fresh || jump) { loadPlanes(camera, 3); selectGround(); if (moved) { poplars?.(); selectTrees(); selectTiles(); lastC.copy(cam); lastF.copy(fwd); } }
    structures.update(cam, dt, time); props.update(cam); lastMs += (performance.now() - t - lastMs) * 0.05;
  }
  const all = [...T0, ...T1, ...TS.filter(Boolean), ...P0, ...P1, ...KEYS];
  return {
    group, scatter, update, collidersNear: scatter.collidersNear, treeCount: count, structures, props, materials: { far, T0, T1, ground: G },
    get stats() { let tris = 0, calls = 0; for (const p of all) if (p.main) { tris += p.main * p.tris; calls++; } let ft = 0; for (const t of tiles) if (t.draw) { ft += t.draw * 2; calls++; } return { trees: count, tris: tris + ft, farTris: ft, calls, cpuMs: +lastMs.toFixed(2) }; },
    detail() { return Object.fromEntries(all.filter(p => p.main || p.total).map(p => [p.mesh.name.slice(4), [p.main, p.total, p.main * p.tris | 0]])); },
  };
}
