// node tools/weave.mjs <map> — bends the straights of chosen trails into berm-straight-berm zigzags, written back into the plan (points every ~4 m).
// Run once after build_trails.py, before bake_trails.mjs; a trail already woven is left alone. a: turn away from the old line (rad), R: corner radius, leg: straight between corners, keep: leave every n-th straight alone.
import fs from 'node:fs';
const W = {
  northfork: { 'long-division': { a: 0.62, R: 12, leg: 5, keep: 3 }, surplus: { a: 0.58, R: 11.5, leg: 6, keep: 3 }, tailings: { a: 0.42, R: 14, leg: 36 } },
  redshelf: { 'loose-change': { a: 0.40, R: 13, leg: 34 }, 'heat-tax': { a: 0.40, R: 15, leg: 38 } },
  kettle: { 'gold-standard': { a: 0.40, R: 14, leg: 36 } },
}[process.argv[2]];
const file = new URL(`../src/maps/${process.argv[2]}_plan.js`, import.meta.url), { PLAN } = await import(file), L = PLAN;
const dense = p => { const o = []; for (let i = 0; i + 3 < p.length; i += 2) { const d = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]), k = Math.max(1, Math.round(d)); for (let j = 0; j < k; j++) o.push([p[i] + (p[i + 2] - p[i]) * j / k, p[i + 1] + (p[i + 3] - p[i + 1]) * j / k]); } o.push([p.at(-2), p.at(-1)]); return o; };
const smooth = (P, r, n) => { for (let q = 0; q < n; q++) P = P.map((_, i) => { let x = 0, z = 0, c = 0; for (let k = Math.max(0, i - r); k <= Math.min(P.length - 1, i + r); k++) { x += P[k][0]; z += P[k][1]; c++; } return i < r || i > P.length - 1 - r ? P[i] : [x / c, z / c]; }); return P; };
let src = fs.readFileSync(file, 'utf8');
for (const id in W) {
  if (new RegExp(`'${id}': [^\\n]*woven`).test(src)) { console.log(id, 'already woven'); continue; } const { a, R, leg, keep } = W[id], P = smooth(dense(L[id].p), 3, 2), n = P.length, others = Object.keys(L).filter(k => k !== id).flatMap(k => dense(L[k].p).filter((_, i) => i % 4 === 0));
  const th = P.map((_, i) => { const A = P[Math.max(0, i - 4)], B = P[Math.min(n - 1, i + 4)]; return Math.atan2(B[0] - A[0], B[1] - A[1]); }), wrap = v => Math.atan2(Math.sin(v), Math.cos(v)), k = th.map((_, i) => i && i < n - 1 ? wrap(th[i + 1] - th[i - 1]) / 2 : 0);
  const runs = []; for (let i = 34; i < n - 60;) { if (Math.abs(k[i]) > 1 / 50) { i++; continue; } let j = i; while (j < n - 60 && Math.abs(k[j]) < 1 / 42) j++; if (j - i > 2 * R * a * 2 + leg + 14) runs.push([i + 5, j - 5]); i = j + 1; }
  const Q = []; let at = 0, bent = 0, made = 0;
  runs.forEach(([i, j], ri) => {
    if (keep && ri % keep === keep - 1) return; const S = j - i, arc = R * a;                                   // heading goes 0 → +a → −a → +a … → 0
    const fwd = (N, l) => { let F = 0; const e = s => { F += Math.cos(s); }; for (const s of W2(N, l)) e(s); return F; };
    function* W2(N, l) { const seq = [[0, 1]]; const ramp = function* (u0, u1) { const m = Math.max(2, Math.round(Math.abs(u1 - u0) * arc * 1.35)); for (let q = 1; q <= m; q++) { const t = q / m, e = t * t * (3 - 2 * t); yield a * (u0 + (u1 - u0) * (0.35 * e + 0.65 * t)); } }; let sg = 1; yield* ramp(0, 1); for (let q = 0; q < l / 2; q++) yield a * sg; for (let h = 0; h < N; h++) { yield* ramp(sg, -sg); sg = -sg; for (let q = 0; q < (h === N - 1 ? l / 2 : l); q++) yield a * sg; } yield* ramp(sg, 0); }
    let N = 1; while (fwd(N + 1, leg) < S) N++; if (fwd(N, leg * 0.7) > S) return; let l = leg; while (fwd(N, l + 1) < S) l++;
    const hs = [...W2(N, l)], F = hs.reduce((s, v) => s + Math.cos(v), 0), sgn = ri % 2 ? 1 : -1; let u = 0, o = 0; const pts = [];
    for (const v of hs) { u += Math.cos(v) * S / F; o += Math.sin(v) * sgn; const x = i + u, i0 = Math.min(n - 2, x | 0), f = x - i0, hx = th[i0]; pts.push([P[i0][0] + (P[i0 + 1][0] - P[i0][0]) * f + Math.cos(hx) * o, P[i0][1] + (P[i0 + 1][1] - P[i0][1]) * f - Math.sin(hx) * o]); }
    const near = pts.some(p => others.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 17) || P.some((q, qi) => (qi < i - 45 || qi > j + 45) && Math.hypot(p[0] - q[0], p[1] - q[1]) < 16)); if (near) return;
    for (let q = at; q < i; q++) Q.push(P[q]); Q.push(...pts); at = j; bent++; made += N + 1;
  });
  for (let q = at; q < n; q++) Q.push(P[q]); const out = smooth(Q, 2, 2), res = [out[0]]; let acc = 0; for (let i = 1; i < out.length; i++) { acc += Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]); if (acc >= 4) { res.push(out[i]); acc = 0; } } if (acc < 2) res.pop(); res.push([L[id].p.at(-2), L[id].p.at(-1)]);
  console.log(id, `${n} m -> ${out.length}, ${runs.length} straights, ${bent} bent, ~${made} new corners`);
  src = src.replace(new RegExp(`'${id}': \\{ from: '(\\w+)', to: '(\\w+)', p: \\[[^\\]]*\\]`), (_, f, t) => `'${id}': { from: '${f}', to: '${t}', p: [${res.map(p => p.map(v => +v.toFixed(2)).join()).join()}], woven: 1`);
}
fs.writeFileSync(file, src);
