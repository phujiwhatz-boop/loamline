// Race-day furniture: start gates with lanes, finish arches, barriers, spectators, flags, floodlights, and two houses the trail descriptions mention.
// Looks only, nothing here is solid, and nothing stands on a tread. Everything is instanced and only what is near the camera is drawn.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry } from '../core/rng.js';
import { loadMaterialLib, ENV } from './materials.js';

const WHITE = '#ffffff';                                            // pure white in a part's colour means "take the instance's own colour"
const C = new THREE.Color();
const paint = (g, col) => { g = g.index ? g.toNonIndexed() : g; C.set(col); const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set(col === WHITE ? [1, 1, 1] : [Math.min(C.r, 0.97), C.g, C.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.deleteAttribute('uv'); return g; };
const box = (w, h, d, x, y, z, col, rz = 0, rx = 0) => paint(new THREE.BoxGeometry(w, h, d).rotateZ(rz).rotateX(rx).translate(x, y, z), col);
const tube = (r0, r1, h, n, x, y, z, col) => paint(new THREE.CylinderGeometry(r1, r0, h, n).translate(x, y + h / 2, z), col);
const ball = (r, x, y, z, col) => paint(new THREE.IcosahedronGeometry(r, 1).scale(0.9, 1.1, 0.95).translate(x, y, z), col);
const SKIN = '#a8714f', DENIM = '#27303d';
const person = up => mergeGeometries([
  tube(0.085, 0.10, 0.82, 5, -0.10, 0, 0, DENIM), tube(0.085, 0.10, 0.82, 5, 0.10, 0, 0, DENIM), box(0.11, 0.08, 0.26, -0.10, 0.04, 0.05, '#1b1a19'), box(0.11, 0.08, 0.26, 0.10, 0.04, 0.05, '#1b1a19'),
  paint(new THREE.CylinderGeometry(0.21, 0.17, 0.62, 7).scale(1, 1, 0.62).translate(0, 1.11, 0), WHITE), ball(0.115, 0, 1.60, 0.01, SKIN), paint(new THREE.SphereGeometry(0.125, 7, 3, 0, 6.3, 0, 1.5).translate(0, 1.63, -0.005), '#2b211b'),
  ...(up ? [box(0.09, 0.56, 0.09, -0.31, 1.62, 0.03, WHITE, 0.28), box(0.09, 0.56, 0.09, 0.31, 1.62, 0.03, WHITE, -0.28), box(0.08, 0.10, 0.08, -0.40, 1.94, 0.03, SKIN), box(0.08, 0.10, 0.08, 0.40, 1.94, 0.03, SKIN)]
    : [box(0.09, 0.56, 0.10, -0.25, 1.10, 0.05, WHITE, -0.12), box(0.09, 0.34, 0.10, 0.25, 1.22, 0.02, WHITE, 0.14), box(0.09, 0.09, 0.34, 0.22, 1.10, 0.18, SKIN, 0, -0.5)])]);
const GEO = {
  cheer: () => person(true), stand: () => person(false),
  barrier: () => mergeGeometries([box(0.05, 1.05, 0.05, -1.2, 0.52, 0, '#9aa0a2'), box(0.05, 1.05, 0.05, 1.2, 0.52, 0, '#9aa0a2'), box(0.5, 0.04, 0.05, -1.2, 0.02, 0, '#9aa0a2', 0, 1.57), box(2.4, 0.045, 0.045, 0, 1.03, 0, '#9aa0a2'), box(2.34, 0.66, 0.02, 0, 0.62, 0, WHITE)]),
  flag: () => mergeGeometries([tube(0.03, 0.018, 4.4, 5, 0, 0, 0, '#3b3d40'), box(0.72, 3.1, 0.015, 0.39, 2.75, 0, WHITE), box(0.44, 0.3, 0.016, 0.25, 4.42, 0, WHITE)]),
  light: () => mergeGeometries([tube(0.16, 0.10, 12, 7, 0, 0, 0, '#5c6164'), box(2.3, 0.10, 0.10, 0, 11.9, 0.05, '#5c6164'), box(0.9, 0.5, 0.9, 0, 0.1, 0, '#77736b'), ...[-0.85, 0, 0.85].map(x => box(0.66, 0.46, 0.22, x, 11.95, 0.22, '#2b2d2f', 0, 0.5))]),
  lamp: () => mergeGeometries([-0.85, 0, 0.85].map(x => box(0.56, 0.36, 0.02, x, 11.88, 0.345, '#ffffff', 0, 0.5))),
  hoop: () => mergeGeometries([box(0.28, 3.3, 0.28, -0.5, 1.65, 0, WHITE), box(0.28, 3.3, 0.28, 0.5, 1.65, 0, WHITE), box(1.28, 0.9, 0.3, 0, 3.7, 0, WHITE)]),     // stretched to fit, see arch()
  lane: () => mergeGeometries([box(0.08, 0.03, 2.2, -0.46, 0.012, -0.5, WHITE), box(0.84, 0.05, 0.14, 0, 0.018, 0.62, '#3a3d40'), box(0.5, 0.03, 0.16, 0, 0.012, 0.3, WHITE)]),      // painted lane and a fallen gate, flat enough to ride over
  house: () => mergeGeometries([                                    // plank walls, pitched roof, porch on posts, lit windows
    box(9, 3.1, 6.4, 0, 1.55, -1.2, WHITE), box(9.3, 0.5, 9.6, 0, 0.12, 0.3, '#5d5348'), ...[1, -1].map(s => paint(new THREE.BoxGeometry(10, 0.16, 4.35).rotateX(s * 0.62).translate(0, 4.25, -1.2 + s * 1.78), '#3d2f2b')),
    paint(new THREE.CylinderGeometry(3.28, 3.28, 9, 3).rotateZ(Math.PI / 2).scale(1, 0.60, 0.94).translate(0, 3.72, -1.2), WHITE),
    paint(new THREE.BoxGeometry(9.8, 0.12, 3.1).rotateX(0.16).translate(0, 3.12, 3.4), '#4a3934'), ...[-4.2, -1.5, 1.5, 4.2].map(x => box(0.16, 2.7, 0.16, x, 1.6, 4.5, '#e3dccb')), box(2.6, 0.08, 0.08, -2.85, 1.2, 4.5, '#e3dccb'), box(2.6, 0.08, 0.08, 2.85, 1.2, 4.5, '#e3dccb'),
    box(1.1, 2.2, 0.1, 0, 1.45, 2.03, '#54301f'), ...[-2.8, 2.8].map(x => box(1.7, 1.25, 0.08, x, 1.8, 2.04, '#e3dccb')), box(0.9, 2.2, 0.9, 3.1, 5.4, -1.8, '#7a4a38'), box(1.5, 0.08, 0.4, -3, 0.75, 3.6, '#7b5a3c'), box(0.5, 0.75, 0.5, 2.7, 0.72, 3.4, '#6b4c31')]),
  glow: () => mergeGeometries([-2.8, 2.8].flatMap(x => [box(0.72, 1.02, 0.04, x - 0.4, 1.8, 2.10, '#ffffff'), box(0.72, 1.02, 0.04, x + 0.4, 1.8, 2.10, '#ffffff')]).concat(box(0.16, 0.2, 0.16, 0, 2.75, 4.4, '#ffffff'))),
  table: () => mergeGeometries([box(1.8, 0.07, 0.75, 0, 0.74, 0, '#8a6844'), box(1.8, 0.06, 0.28, 0, 0.44, 0.72, '#8a6844'), box(1.8, 0.06, 0.28, 0, 0.44, -0.72, '#8a6844'), box(0.08, 0.78, 1.5, -0.7, 0.37, 0, '#6d5137'), box(0.08, 0.78, 1.5, 0.7, 0.37, 0, '#6d5137')]),
};
const blob = (r, sx, sy, sz, x, y, z, col, rx = 0) => paint(new THREE.SphereGeometry(r, 18, 12).scale(sx, sy, sz).rotateX(rx).translate(x, y, z), col);
/** An inflatable cow, about 1 unit nose to tail, standing on y = 0 and looking along +z. leap: legs stretched out front and back. */
const cow = leap => { const H = '#f4efe2', P = '#e59a93', N = '#23303a', leg = (x, z, a) => paint(new THREE.CapsuleGeometry(0.062, 0.20, 4, 10).translate(0, -0.13, 0).rotateX(a).translate(x, 0.32, z), WHITE), hoof = (x, z, a) => paint(new THREE.CylinderGeometry(0.062, 0.070, 0.06, 10).translate(0, -0.30, 0).rotateX(a).translate(x, 0.32, z), N), L = leap ? [[0.13, 0.24, -1.15], [-0.13, 0.24, -1.0], [0.13, -0.24, 1.05], [-0.13, -0.24, 1.2]] : [[0.13, 0.22, 0], [-0.13, 0.22, 0], [0.13, -0.22, 0], [-0.13, -0.22, 0]];
  return mergeGeometries([blob(0.25, 0.95, 0.88, 1.5, 0, 0.47, 0, WHITE), blob(0.165, 0.95, 1, 1.05, 0, 0.72, 0.43, WHITE), blob(0.105, 1.15, 0.8, 0.9, 0, 0.655, 0.565, P), ...[-1, 1].flatMap(k => [blob(0.017, 1, 1.2, 0.6, k * 0.04, 0.67, 0.655, N), blob(0.040, 0.7, 1.15, 0.6, k * 0.072, 0.785, 0.565, H), blob(0.022, 0.8, 1.15, 0.7, k * 0.074, 0.785, 0.588, N), blob(0.065, 1.5, 0.55, 0.5, k * 0.205, 0.79, 0.40, WHITE), paint(new THREE.ConeGeometry(0.024, 0.10, 8).rotateZ(-k * 0.35).translate(k * 0.085, 0.915, 0.42), H)]),
    blob(0.13, 0.45, 0.9, 1.2, 0.165, 0.53, 0.08, H), blob(0.10, 0.5, 1, 1, -0.185, 0.50, -0.16, H), blob(0.09, 0.9, 0.5, 1.2, 0.04, 0.665, -0.14, H), blob(0.085, 1.1, 0.8, 1, 0, 0.27, -0.17, P), ...L.flatMap(l => [leg(...l), hoof(...l)]), paint(new THREE.CapsuleGeometry(0.014, 0.26, 3, 6).rotateX(leap ? 1.1 : 0.25).translate(0, leap ? 0.58 : 0.44, leap ? -0.48 : -0.41), WHITE), blob(0.035, 1, 1.4, 1, 0, leap ? 0.66 : 0.30, leap ? -0.62 : -0.45, N)]); };
const BLUE = '#2b86d9', CREAM = '#f2ecdc';
const SHIRTS = ['#c8431f', '#e8b02a', '#2f6fb5', '#e9e4d6', '#1f6b4a', '#8d2f4a', '#3a3f47', '#d97b2b', '#5f8fa8', '#b9c24a'], KITS = ['#c8431f', '#f0e9d6', '#14402f', '#e8b02a', '#2f6fb5'];

export async function createProps({ scene, world, plants = true }) {
  const L = await loadMaterialLib(), root = new THREE.Group(); root.name = 'env:props'; scene.add(root);
  const r = mulberry(977), items = {}, put = (kind, x, z, h, o = {}) => { (items[kind] ||= []).push({ x, y: (o.y ?? world.heightAt(x, z)) + (o.dy || 0), z, h, sx: o.sx || 1, sy: o.sy || 1, sz: o.sz || o.sx || 1, col: o.col || WHITE }); };
  const o = {}, side = (t, s, d) => { world.trailPoint(t.id, s, o); const l = Math.hypot(o.tx, o.tz); return [o.x + o.tz / l * d, o.z - o.tx / l * d, Math.atan2(o.tx, o.tz)]; };
  const builtEdge = (t, s, k) => { const i = Math.max(0, Math.min(t.n - 1, Math.round(s))); return k > 0 ? t.PL[i] + Math.min(t.FL[i], 5) : t.PR[i] + Math.min(t.FR[i], 5); };
  const solid = world.structures.filter(s => /cabin|lodge|hut|lift|map|gate/.test(s.type)), free = (x, z, m) => world.edgeAt(x, z) > m && !solid.some(s => (s.x - x) ** 2 + (s.z - z) ** 2 < 36);

  /** People behind a barrier along one side of a trail, from s0 to s1. k: +1 left, -1 right. */
  function crowd(t, s0, s1, k, fill = 0.75, rows = 2) {
    for (let s = s0; s < s1; s += 2.45) {
      const e = builtEdge(t, s, k), [x, z, h] = side(t, s, k * (e + 0.5)); if (!free(x, z, 1.1)) continue;
      const face = h - k * Math.PI / 2, [x2, z2] = side(t, s + 2.45, k * (builtEdge(t, s + 2.45, k) + 0.5)), run = Math.atan2(x2 - x, z2 - z); put('barrier', (x + x2) / 2, (z + z2) / 2, run + Math.PI / 2, { sx: Math.min(1.25, Math.hypot(x2 - x, z2 - z) / 2.4), sy: 1, sz: 1, col: KITS[(s / 9.8 | 0) % KITS.length] });
      for (let row = 0; row < rows; row++) for (let q = 0; q < 3; q++) if (r() < fill * (row ? 0.7 : 1)) { const [px, pz] = side(t, s + q * 0.8 + r() * 0.4, k * (e + 1.15 + row * 0.95 + r() * 0.35)); if (free(px, pz, 1.4)) { const b = 0.92 + r() * 0.14; put(r() < 0.42 ? 'cheer' : 'stand', px, pz, face + Math.PI * 0 + (r() - 0.5) * 0.9, { sx: b, sy: b * (0.95 + r() * 0.1), col: SHIRTS[r() * SHIRTS.length | 0] }); } }
    }
  }
  const boards = [];       // {text, w, h, matrix}
  const mat4 = (x, y, z, h) => new THREE.Matrix4().makeRotationY(h).setPosition(x, y, z);

  for (const t of world.trails) {
    const race = t.spec.race; if (!race) continue;
    // start: one dropped gate per lane; the arch over the top comes from the trail's own start gate
    { const hw = t.half[4] - 0.3, n = Math.max(3, Math.min(race.lanes, Math.floor(hw * 2 / 0.95))), w = hw * 2 / n; for (let i = 0; i < n; i++) { const [x, z, h] = side(t, 3.4, (i + 0.5) * w - hw); put('lane', x, z, h, { col: KITS[i % KITS.length], sx: w / 0.96, sz: 1 }); } }
    // finish arch, on the line that stops the clock
    const s = t.length - 10, e = Math.max(builtEdge(t, s, 1), builtEdge(t, s, -1)) - 1.2, [x, z, h] = side(t, s, 0), y = world.heightAt(x, z), col = KITS[t.id % KITS.length];
    for (const k of [-1, 1]) { const [px, pz] = side(t, s, k * e); put('post', px, pz, h, { col }); } put('beam', x, z, h, { col, sx: e * 2 + 0.9, sy: 1, sz: 1, y: y + 4.1 });
    for (const q of [0, Math.PI]) boards.push({ text: t.name.toUpperCase(), w: Math.min(e * 1.7, 9), h: 0.95, m: mat4(x + Math.sin(h + q) * 0.33, y + 4.62, z + Math.cos(h + q) * 0.33, h + q), col });
    crowd(t, t.length - 46, t.length - 8, 1, 0.85, 3); crowd(t, t.length - 46, t.length - 8, -1, 0.85, 3); crowd(t, 7, 24, 1, 0.5, 1); crowd(t, 7, 24, -1, 0.5, 1);
    for (const f of t.features) { if (f.type === 'berm' && f.size > 1.6) crowd(t, f.s0 + 6, f.s1 - 4, f.dir > 0 ? -1 : 1, 0.5, 1); else if (f.sLip && f.size > 7) crowd(t, f.sLip - 3, f.s1, t.id & 1 ? 1 : -1, 0.6, 2); }
    for (let q = 20; q < t.length - 20; q += 38) { const k = (q / 38 | 0) % 2 ? 1 : -1, [fx, fz, fh] = side(t, q, k * (builtEdge(t, q, k) + 0.9)); if (free(fx, fz, 1.5)) put('flag', fx, fz, fh + Math.PI / 2, { col: KITS[(q / 38 | 0) % KITS.length] }); }
    for (let q = 30; q < t.length; q += 92) { const k = (q / 92 | 0) % 2 ? 1 : -1, [fx, fz, fh] = side(t, q, k * (builtEdge(t, q, k) + 3.2)); if (free(fx, fz, 2.5)) { put('light', fx, fz, fh - k * Math.PI / 2); put('lamp', fx, fz, fh - k * Math.PI / 2); } }
  }
  const contest = world.trails.filter(t => t.spec.contest); if (contest.length) {
    const X = contest.map(t => side(t, 2, 0)[0]), x0 = Math.min(...X) - 16, x1 = Math.max(...X) + 16, mid = (x0 + x1) / 2, z0 = side(contest[0], 2, 0)[1], tEnd = contest[0], zE = side(tEnd, tEnd.length - 8, 0)[1];
    /** A banner wall across the whole hill on scaffold legs. */
    const wall = (z, clear, h, words) => { const y = Math.max(...[x0, mid, x1].map(x => world.heightAt(x, z))); for (const x of [x0, x1]) put('post', x, z, 0, { y: world.heightAt(x, z) - 0.5, sx: 2.6, sz: 2.6, sy: (y + clear + h + 1) / 4.2 - world.heightAt(x, z) / 4.2, col: CREAM }); put('beam', mid, z, 0, { y: y + clear, sx: x1 - x0, sy: h / 1.1, sz: 1.6, col: BLUE });
      const w = (x1 - x0) / words.length; words.forEach((text, i) => { for (const q of [0, Math.PI]) boards.push({ text, w: w * 0.96, h: h * 0.84, m: mat4(x0 + w * (q ? words.length - i - 0.5 : i + 0.5), y + clear + h * 0.48, z + (q ? -0.56 : 0.56), q), col: i % 2 ? CREAM : BLUE }); }); };
    wall(z0 - 7, 5.5, 5, ['BLUECOW', 'GO BIG', 'BLUECOW']); wall(zE, 8.5, 5.5, ['BLUECOW', 'MOO', 'BLUECOW']);
    for (const t of contest) { const J = t.features.filter(f => f.sLip);
      for (const f of J) for (const k of [-1, 1]) { const e = s => builtEdge(t, s, k); crowd(t, f.sKnuckle - 2, f.s1, k, 0.55, 2); for (const s of [f.sLip, f.sTouch]) { const [x, z, h] = side(t, s, k * (e(s) + 0.6)); if (free(x, z, 0.3)) put('flag', x, z, h + Math.PI / 2, { col: (s === f.sLip) === (k > 0) ? BLUE : CREAM, sx: 1.5, sy: 1.5, sz: 1 }); } }
      for (const k of [-1, 1]) crowd(t, t.length - 44, t.length - 12, k, 0.8, 3);
    }
    for (let z = z0 + 30; z < zE; z += 75) for (const x of [x0 - 3, x1 + 3]) { put('light', x, z, x < 0 ? Math.PI / 2 : -Math.PI / 2, { sy: 1.5 }); put('lamp', x, z, x < 0 ? Math.PI / 2 : -Math.PI / 2, { sy: 1.5 }); }
    // the judges' stand, and the mascot twice: standing by the finish, and doing what cows do
    { const x = x0 - 16, z = zE - 34, y = world.heightAt(x, z), a = Math.PI / 2 + 0.5; for (const [u, v] of [[-4, -3], [4, -3], [-4, 3], [4, 3]]) put('post', x + u, z + v, 0, { y, sy: 1.5 }); put('footing', x, z, 0, { y: y + 6.2, sx: 10, sy: 0.3, sz: 8 }); put('footing', x, z, 0, { y: y + 9.6, sx: 11, sy: 0.25, sz: 9 }); for (const [u, v] of [[-4.6, -3.4], [4.6, -3.4], [-4.6, 3.4], [4.6, 3.4]]) put('post', x + u, z + v, 0, { y: y + 6.3, sx: 0.4, sz: 0.4, sy: 0.8 }); for (let i = -1; i <= 1; i++) put('stand', x + 3.2, z + i * 2, a - 0.5, { y: y + 6.5, col: [BLUE, CREAM, BLUE][i + 1] }); boards.push({ text: 'JUDGES', w: 7.6, h: 1.1, m: mat4(x + 5.1, y + 7.0, z, Math.PI / 2), col: CREAM }); }
    put('cow', x1 + 20, zE - 30, -Math.PI / 2 - 0.5, { sx: 15, sy: 15, col: BLUE, dy: -0.3 });
    const big = contest.at(-1), f = big.features.filter(q => q.sLip).at(-2), [cx, cz] = side(big, (f.sLip + f.sTouch) / 2, 0), bx = cx + 42, gy = world.heightAt(bx, cz); put('moon', bx, cz, 0, { y: gy + 9, sx: 9, sy: 9 }); put('cable', bx, cz, 0, { y: gy - 1, sy: 12 }); put('leap', bx, cz, 0, { y: gy + 16.5, sx: 15, sy: 15, col: BLUE }); 
  }
  const by = id => world.trails.find(t => t.key === id);
  { const t = by('short-notice'); if (t) for (const f of t.features) { if (f.sLip) crowd(t, f.sLip - 2, f.s1 - 1, (f.sLip | 0) & 1 ? 1 : -1, 0.6, 2); else if (f.type === 'berm') crowd(t, f.s0 + 5, f.s1 - 3, f.dir > 0 ? -1 : 1, 0.55, 2); } if (t) for (const k of [-1, 1]) crowd(t, t.length - 34, t.length - 9, k, 0.8, 2); }

  /** A house near the end of a trail, front door toward the finish, on the flattest free plot. */
  function house(id, name, col) {
    const t = by(id); if (!t) return; world.trailPoint(t.id, t.length - 4, o); const ex = o.x, ez = o.z; let best = null;
    for (let R = 15; R < 46; R += 4) for (let q = 0; q < 20; q++) { const a = q / 20 * 6.283, x = ex + Math.sin(a) * R, z = ez + Math.cos(a) * R; if (world.edgeAt(x, z) < 8 || solid.some(s => Math.hypot(s.x - x, s.z - z) < (s.type === 'lift_station' ? 18 : 13))) continue;
      let lo = 1e9, hi = -1e9; for (const [u, v] of [[-5, -5], [5, -5], [5, 5], [-5, 5], [0, 0]]) { const y = world.groundAt(x + u, z + v); lo = Math.min(lo, y); hi = Math.max(hi, y); } const cost = (hi - lo) * 9 + R; if (!best || cost < best.cost) best = { x, z, y: hi, lo, cost, h: Math.atan2(ex - x, ez - z) }; }
    if (!best) return; const b = best; put('house', b.x, b.z, b.h, { y: b.y - 0.1, col }); put('glow', b.x, b.z, b.h, { y: b.y - 0.1 });
    if (b.y - b.lo > 0.4) put('footing', b.x, b.z, b.h, { y: b.lo - 0.3, sx: 9.2, sy: b.y - b.lo + 0.4, sz: 9.5 });
    const fx = Math.sin(b.h), fz = Math.cos(b.h); if (name) boards.push({ text: name, w: 4.2, h: 0.75, m: mat4(b.x + fx * 5.0, b.y + 3.25, b.z + fz * 5.0, b.h), col: '#14402f' });
    for (const k of [-1, 1]) { const x = b.x + fx * 8.5 + fz * 4 * k, z = b.z + fz * 8.5 - fx * 4 * k; if (free(x, z, 1.5)) { put('table', x, z, b.h + 0.3 * k); if (name) for (const [u, v] of [[0.3, 1.1], [-0.5, -1.1], [1.6, 0.2]]) put(r() < 0.3 ? 'cheer' : 'stand', x + u, z + v, r() * 6.28, { col: SHIRTS[r() * SHIRTS.length | 0] }); } }
  }
  house('final-notice', 'THE LAST ORDERS', '#6d2f27'); house('small-claims', '', '#b98a5a');

  // ---------------------------------------------------------------- draw
  GEO.cow = () => cow(false); GEO.leap = () => cow(true); GEO.moon = () => mergeGeometries([paint(new THREE.SphereGeometry(1, 28, 18), '#efe6c8'), ...[[0.5, 0.5, 0.7, 0.24], [-0.45, 0.2, 0.86, 0.2], [0.1, -0.5, 0.86, 0.28], [-0.8, 0.45, 0.35, 0.22], [0.5, 0.4, -0.76, 0.26], [-0.4, -0.3, -0.86, 0.24], [-0.85, -0.4, -0.3, 0.2]].map(([x, y, z, q]) => blob(q, 1, 1, 1, x * 0.83, y * 0.83, z * 0.83, '#d8cba4'))]); GEO.cable = () => tube(0.12, 0.12, 1, 6, 0, 0, 0, '#4a4f52');
  GEO.post = () => box(0.5, 4.2, 0.5, 0, 2.1, 0, WHITE); GEO.beam = () => box(1, 1.1, 0.6, 0, 0.5, 0, WHITE); GEO.footing = () => box(1, 1, 1, 0, 0.5, 0, '#6d665c');
  const tinted = (bounce) => { const m = L.standard(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }), {}), uT = ENV.uTime;
    m.onBeforeCompile = s => { s.uniforms.uPropT = uT; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uPropT;').replace('#include <color_vertex>', 'vColor.rgb = color.r > 0.985 && color.g > 0.985 && color.b > 0.985 ? instanceColor.rgb : color.rgb;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>' + (bounce ? '\n{ float ph = instanceMatrix[3].x * 3.1 + instanceMatrix[3].z * 1.7; transformed.y += max(0.0, sin(uPropT * 7.0 + ph)) * 0.10 * step(0.3, fract(ph * 0.37 + uPropT * 0.11)); }' : '')); };
    m.customProgramCacheKey = () => 'props' + bounce; return m; };
  const still = tinted(0), hop = tinted(1), glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(5.5, 4.2, 2.6) });
  const FAR = { cheer: 130, stand: 130, barrier: 170, flag: 260, light: 900, lamp: 1200, cow: 1400, leap: 1400, moon: 1400, cable: 500, house: 900, glow: 900, post: 500, beam: 500, lane: 90, footing: 900, table: 120 }, CAP = { cheer: 260, stand: 320, barrier: 260, flag: 110 };
  const lots = [], M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  for (const k in items) { const list = items[k], cap = Math.min(list.length, CAP[k] || 400), g = GEO[k](), m = new THREE.InstancedMesh(g, k === 'lamp' || k === 'glow' ? glow : k === 'cheer' ? hop : still, cap);
    m.name = 'env:' + k; m.frustumCulled = false; m.castShadow = k !== 'lamp' && k !== 'glow'; m.receiveShadow = true; m.count = 0; m.visible = false; m.setColorAt(0, C.set(WHITE)); list.forEach(i => { i.m = new THREE.Matrix4().compose(P.set(i.x, i.y, i.z), Q.setFromAxisAngle(UP, i.h), S.set(i.sx, i.sy, i.sz)); i.c = new THREE.Color(i.col); i.d = 0; }); root.add(m); lots.push({ m, list, far: FAR[k] || 300, cap }); }
  if (boards.length) {
    const W = 1024, H = 112, cv = document.createElement('canvas'); cv.width = W; cv.height = H * boards.length; const g = cv.getContext('2d'); g.textAlign = 'center'; g.textBaseline = 'middle';
    const geos = boards.map((b, i) => { g.fillStyle = b.col; g.fillRect(0, i * H, W, H); C.set(b.col); g.fillStyle = C.r * 0.3 + C.g * 0.6 + C.b * 0.1 > 0.35 ? '#16241d' : '#f6f0df'; const ar = b.w / b.h; g.save(); g.translate(W / 2, i * H + H / 2 + 4); g.scale(W / H / ar, 1); g.font = '700 118px "National Park", sans-serif'; const k = Math.min(1, H * ar * 0.92 / g.measureText(b.text).width); g.scale(k, k); g.fillText(b.text, 0, 0); g.restore();
      const p = new THREE.PlaneGeometry(b.w, b.h), u = p.attributes.uv; for (let q = 0; q < 4; q++) u.setY(q, 1 - (i + 1 - u.getY(q)) / boards.length); return p.applyMatrix4(b.m); });
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; const m = new THREE.Mesh(mergeGeometries(geos), L.standard(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }), {})); m.name = 'env:boards'; m.receiveShadow = true; root.add(m);
  }
  const last = new THREE.Vector3(1e9, 0, 0);
  return { root, items, lots, update(cam) {
    if (last.distanceToSquared(cam) < 36) return; last.copy(cam);
    for (const l of lots) { const near = []; for (const i of l.list) { i.d = (i.x - cam.x) ** 2 + (i.z - cam.z) ** 2; if (i.d < l.far * l.far) near.push(i); } if (near.length > l.cap) near.sort((a, b) => a.d - b.d); const n = Math.min(near.length, l.cap);
      for (let i = 0; i < n; i++) { l.m.setMatrixAt(i, near[i].m); l.m.setColorAt(i, near[i].c); } l.m.count = n; l.m.visible = n > 0; if (n) { l.m.instanceMatrix.needsUpdate = true; l.m.instanceColor.needsUpdate = true; } }
  } };
}
