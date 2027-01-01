// node test/rider_ik_test.mjs
import assert from 'node:assert/strict';
import { solveTwoBone, limbFrame, keepInReach, spring, MAX_REACH } from '../src/rider/ik.js';
const v = (x = 0, y = 0, z = 0) => ({ x, y, z }), dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); let n = 0, seed = 7; const r = () => (seed = seed * 16807 % 2147483647) / 2147483647 * 2 - 1;
const test = (name, f) => { f(); n++; console.log('ok', name); };
test('lengths preserved, target hit when reachable', () => { for (let i = 0; i < 5000; i++) { const a = v(r(), r(), r()), t = v(r(), r(), r()), m = v(), e = v(), k = solveTwoBone(a, t, 0.44, 0.43, v(r(), r(), r()), m, e);
  assert(Math.abs(dist(a, m) - 0.44) < 1e-9); assert(Math.abs(dist(m, e) - 0.43) < 1e-9); if (k < MAX_REACH && dist(a, t) > 0.02) assert(dist(e, t) < 1e-9); else if (k > MAX_REACH) assert(Math.abs(dist(a, e) - 0.87 * MAX_REACH) < 1e-9); } });
test('bends towards the pole', () => { const m = v(), e = v(); solveTwoBone(v(), v(0, -0.6, 0), 0.44, 0.43, v(0.2, 0, 1), m, e); assert(m.z > 0.2 && m.x > 0); });
test('degenerate pole and zero distance stay finite', () => { const m = v(), e = v(); solveTwoBone(v(), v(0, 1, 0), 0.3, 0.3, v(0, 1, 0), m, e); assert(Number.isFinite(m.x + m.y + m.z)); solveTwoBone(v(), v(), 0.3, 0.26, v(1, 0, 0), m, e); assert(Number.isFinite(m.x + e.y)); });
test('no popping: mid joint is continuous through full extension', () => { const m = v(), e = v(); let px = 0, first = true; for (let i = 0; i < 4000; i++) { solveTwoBone(v(), v(0, -0.5 - i * 0.0001, 0.05), 0.44, 0.43, v(0, 0, 1), m, e); if (!first) assert(Math.abs(m.z - px) < 0.0012, `jump ${m.z - px}`); px = m.z; first = false; } });
test('frame is a right-handed rotation', () => { const f = new Float64Array(16); limbFrame(f, v(1, 2, 3), v(1.2, 1.6, 3.3), v(0.3, 0.2, 1)); const c = (i, j) => f[i * 4] * f[j * 4] + f[i * 4 + 1] * f[j * 4 + 1] + f[i * 4 + 2] * f[j * 4 + 2]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert(Math.abs(c(i, j) - (i === j ? 1 : 0)) < 1e-9);
  const det = f[0] * (f[5] * f[10] - f[6] * f[9]) - f[4] * (f[1] * f[10] - f[2] * f[9]) + f[8] * (f[1] * f[6] - f[2] * f[5]); assert(Math.abs(det - 1) < 1e-9); });
test('keepInReach', () => { const p = v(0, 0, 0); keepInReach(p, 0, 0, 0, v(0, 2, 0), 0.2, 0.5); assert(Math.abs(p.y - 1.5) < 1e-9); });
test('spring settles, never explodes at 20 fps', () => { for (const dt of [1 / 20, 1 / 60, 1 / 240]) { const s = { x: 0, v: 0 }; let pk = 0; for (let t = 0; t < 2; t += dt) { spring(s, 1, 14, 0.7, dt); pk = Math.max(pk, s.x); } assert(Math.abs(s.x - 1) < 0.01 && pk < 1.15); } });
console.log(n, 'passed');
