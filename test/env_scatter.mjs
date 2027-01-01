// Headless check: node test/env_scatter.mjs  — counts, determinism, trail clearance, timing.
import { fakeWorld } from './env_world.js'; import { createScatter, TREES, PROPS, GROUND } from '../src/env/scatter.js';
let t = performance.now(); let w; try { w = (await import('../src/world/data.js')).createWorldData(); for (const T of w.trails) T.n ??= T.points.length / 3; } catch (e) { console.log('stand-in world:', e.message); w = fakeWorld(); w.trails[0].n = 3600; } console.log('world', (performance.now() - t) | 0, 'ms');
const S = {}; for (const s of w.structures) (S[s.type] ??= []).push(s); for (const k in S) console.log(k, S[k].length, JSON.stringify(S[k][0]).slice(0, 230));
t = performance.now(); const sc = createScatter(w); console.log('init', (performance.now() - t) | 0);
t = performance.now(); const n = {}, p = {}; let tot = 0, bad = 0, minD = 9, near = 0;
for (let z = 0; z < sc.CN; z++) for (let x = 0; x < sc.CN; x++) { const c = sc.treeCell(x, z); tot += c.trees.n; TREES.forEach((k, i) => n[k] = (n[k] ?? 0) + c.trees.start[i + 1] - c.trees.start[i]); PROPS.forEach((k, i) => p[k] = (p[k] ?? 0) + c.props.start[i + 1] - c.props.start[i]); }
console.log('all tree cells', (performance.now() - t) | 0, 'ms trees', tot, n, p);
const o = {}; for (const T of w.trails) for (let s = 5; s < T.n - 5; s += 1) { w.trailPoint(T.id, s, o); const out = []; const k = sc.collidersNear(o.x, o.z, 8, out); for (let i = 0; i < k; i++) { const q = out[i]; if (q.type === 'post') continue; const d = Math.hypot(q.x - o.x, q.z - o.z) - q.r - o.width / 2; if (d < 1.2) { bad++; } if (d < minD) minD = d; if (d < 4) near++; } }
console.log('colliders inside 1.2 m of tread:', bad, 'closest', minD.toFixed(2), 'near(<4m) per 100m of trail', (near / w.trails.reduce((a, T) => a + T.n, 0) * 100).toFixed(0));
const r = sc.newGroundRecord(); t = performance.now(); let g = 0; const gc = {}; for (let i = 0; i < 300; i++) { const T = w.trails[i % w.trails.length]; w.trailPoint(T.id, (i * 37) % T.n, o); sc.groundCell(Math.floor((o.x + 2048) / 8) + (i % 5) - 2, Math.floor((o.z + 2048) / 8), r); g += r.start[GROUND.length]; GROUND.forEach((k, j) => gc[k] = (gc[k] ?? 0) + r.start[j + 1] - r.start[j]); }
console.log('ground cell', ((performance.now() - t) / 300).toFixed(2), 'ms avg n', g / 300 | 0, gc);
const a = createScatter(w).treeCell(70, 40), b = sc.treeCell(70, 40); console.log('deterministic', a.trees.n === b.trees.n && a.trees.data.every((v, i) => v === b.trees.data[i]));
