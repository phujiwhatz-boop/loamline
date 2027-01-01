// node test/world_test.mjs  — rides and measures the whole trail network headless.
import { createWorldData } from '../src/world/data.js';
import { flight, G } from '../src/world/ballistics.js';
const t0 = performance.now(), W = createWorldData(), load = performance.now() - t0; let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  FAIL', m); } };
console.log(`load ${load.toFixed(0)} ms`); ok(load < 2500, 'load time');
const verbose = process.argv.includes('-v');
// --- trails
console.log('\ntrail            grade        len  drop  avg%  max%  berms jumps  longest  time@plan  feature gap(s)');
for (const t of W.trails) {
  let mx = 0, time = 0; for (let i = 0; i < t.n - 1; i++) { time += 1 / Math.max(3, t.vexp[i]); if (i > 6 && i < t.n - 6) mx = Math.max(mx, Math.abs(t.yG[(i + 5) * 4] - t.yG[(i - 5) * 4]) / 10); }
  const J = t.features.filter(f => f.sLip), B = t.features.filter(f => f.type === 'berm' || f.type === 'wallride'); const mids = t.features.map(f => (f.s0 + f.s1) / 2).sort((a, b) => a - b); let worst = 0; for (let i = 1; i < mids.length; i++) worst = Math.max(worst, (mids[i] - mids[i - 1]) / t.spec.cruise);
  console.log(t.name.padEnd(16), t.grade.padEnd(11), String(t.length).padStart(5), t.drop.toFixed(0).padStart(5), (t.drop / t.length * 100).toFixed(1).padStart(5), (mx * 100).toFixed(0).padStart(5), String(B.length).padStart(5), String(J.length).padStart(5), Math.max(0, ...J.map(f => f.size)).toFixed(1).padStart(8), (time.toFixed(0) + ' s').padStart(9), `  avg ${(t.length / t.spec.cruise / mids.length).toFixed(1)} worst ${worst.toFixed(1)}`);
  ok(t.features.every(f => isFinite(f.s0) && f.s1 > f.s0), t.name + ' feature ranges'); ok(isFinite(t.drop) && isFinite(time), t.name + ' finite');
}
// --- fly every jump over the real heightfield at 88/100/112 %
let nj = 0, bad = 0; const p = {}, p2 = {};
for (const t of W.trails) for (const f of t.features) {
  if (!f.sLip) continue; nj++; const row = [];
  const i = f.sLip | 0, tx = t.tx[i] , tz = t.tz[i], q = W.trailPoint(t.id, f.sLip - 0.12, p), h0 = W.heightAt(q.x, q.z);
  for (const k of t.spec.long ? [0.95, 1, 1.07] : [0.88, 1, 1.12]) {       // the giant line is straight and fast: riders arrive within a few percent
    const fl = flight(f.vLip * k, f.ang, 0.05, 1400); let a = 12; while (a < 1399 && h0 + fl.y[a] > W.heightAt(q.x + tx * a * 0.05, q.z + tz * a * 0.05)) a++;
    const X = a * 0.05, hx = d => W.heightAt(q.x + tx * (X + d), q.z + tz * (X + d)), sl = (hx(0.4) - hx(-0.4)) / 0.8, dev = Math.atan(fl.m[a]) - Math.atan(sl), efh = (fl.v[a] * Math.sin(dev)) ** 2 / 2 / G, n = W.nearestTrail(q.x + tx * X, q.z + tz * X);
    row.push({ X, dev: -dev * 57.3, efh, d: n.d, sl: Math.atan(sl) * 57.3 });
  }
  const lim = Math.max(t.spec.eMax * 1.15 + 0.3, t.grade === 'doubleblack' ? 2.5 : 0), good = row[1].efh < (t.spec.long ? 1.8 : 1.2) && row[0].efh < lim + 0.3 && row[2].efh < lim && row.every(r => Math.abs(r.d) < (f.label === 'hip' || t.woven ? 2.9 : 2.3)) && row[1].X > f.sKnuckle - f.sLip - 0.3; if (!good) bad++;
  if (verbose || !good) console.log(good ? '   ' : ' ! ', t.name.padEnd(14), f.type.padEnd(9), 's', f.sLip.toFixed(0).padStart(5), 'v', f.vLip.toFixed(1), 'ang', (f.ang * 57.3).toFixed(0), ' ', row.map(r => `${r.X.toFixed(1)}m slope${r.sl.toFixed(0)} mis${r.dev.toFixed(0)} efh${r.efh.toFixed(2)} d${r.d.toFixed(1)}`).join(' | '));
}
console.log(`\njumps ${nj}, failing ballistics ${bad}`); ok(bad === 0, 'ballistics');
// --- continuity: march fine transects over trails, joins and open hill
let worst = 0, at = ''; const rnd = (() => { let a = 7; return () => (a = a * 16807 % 2147483647) / 2147483647; })();
for (let c = 0; c < 6000; c++) {
  const t = W.trails[c % W.trails.length], i = c < 1500 ? (c & 1 ? t.n - 1 - (rnd() * 30 | 0) : rnd() * 30 | 0) : rnd() * t.n | 0, a = rnd() * 6.283, x0 = t.x[i] + (rnd() - .5) * 16, z0 = t.z[i] + (rnd() - .5) * 16; let h = W.heightAt(x0, z0); let built = false; for (let j = Math.max(0, i - 14); j < Math.min(t.n, i + 14); j++) if (t.side[j] > 0.05 || t.strip[j] > 0.02) built = true; if (built) continue;       // the sides of decks and logs are meant to be edges
  for (let k = 1; k < 200; k++) { const e = 0.005, x = x0 + Math.sin(a) * k * e, z = z0 + Math.cos(a) * k * e, y = W.heightAt(x, z), r = Math.abs(y - h) / e; if (r > worst) { worst = r; at = `${t.name} s${i} (${x.toFixed(1)},${z.toFixed(1)}) step ${(r * e * 1000).toFixed(1)} mm`; } h = y; }
}
console.log('steepest 5 mm step', worst.toFixed(2), at); ok(worst < 7, 'continuity');
// --- the ridden line must be the ground: no other corridor may cut across it (PHYSICS' check)
for (const t of W.trails) { const bad = []; for (let s = 9; s < t.n - 10; s += 0.5) { const q = W.trailPoint(t.id, s, p2), e = Math.abs(W.heightAt(q.x, q.z) - q.y), up = t.pit[s | 0] || t.rocky[s | 0] > 0; const lim = up ? 0.3 : 0.2; if (e > lim && Math.max(t.ampL[s | 0], t.ampR[s | 0]) === 0) bad.push([s, e]); if (e > 0.9) bad.push([s, e]); } if (bad.length) console.log('  corridor conflict', t.name, bad.length, bad.slice(0, 12).map(b => b[0] + ':' + b[1].toFixed(2)).join(' ')); ok(bad.length === 0, t.name + ' corridor'); }
// --- slopes on treads
let st = 0, nst = 0; for (const t of W.trails) for (let i = 10; i < t.n - 10; i++) { const r = Math.abs(W.heightAt(t.x[i] + t.tz[i] * .5, t.z[i] - t.tx[i] * .5) - W.heightAt(t.x[i] - t.tz[i] * .5, t.z[i] + t.tx[i] * .5)); nst++; if (r > 0.75) st++; }
console.log('tread samples with a broken cross slope', st, '/', nst);
// --- timing
{ const n = 4e5; let s = 0; const time = f => { const a = performance.now(); f(); return (performance.now() - a) * 1000 / n; };
  const xs = new Float64Array(n), zs = new Float64Array(n); for (let i = 0; i < n; i++) { const t = W.trails[i % 9], k = rnd() * t.n | 0; xs[i] = t.x[k] + rnd() * 6 - 3; zs[i] = t.z[k] + rnd() * 6 - 3; }
  time(() => { for (let i = 0; i < n; i++) s += W.heightAt(xs[i], zs[i]); }); const a = time(() => { for (let i = 0; i < n; i++) s += W.heightAt(xs[i], zs[i]); }), b = time(() => { for (let i = 0; i < n; i++) s += W.heightAt(rnd() * 4000 - 2000, rnd() * 4000 - 2000); }), o = {}, c = time(() => { for (let i = 0; i < n; i++) W.sample(xs[i], zs[i], o); });
  console.log(`heightAt on trail ${a.toFixed(2)} us, anywhere ${b.toFixed(2)} us, sample ${c.toFixed(2)} us`, s ? '' : ''); ok(a < 4, 'heightAt timing'); }
// --- chains
const chains = []; const walk = (t, p) => { p = [...p, t]; if (t.to === 'village') chains.push(p); else for (const c of t.connects) walk(W.trails[c], p); }; W.trails.filter(t => t.from === 'summit').forEach(t => walk(t, []));
console.log(`\n${chains.length} ways from summit to village, e.g.`); for (const c of [chains[0], chains.at(-1)]) console.log('  ' + c.map(t => t.name).join(' > '), (c.reduce((a, t) => a + t.length, 0) / 1000).toFixed(1) + ' km');
for (const t of W.trails) for (const c of t.connects) { const u = W.trails[c], g = Math.hypot(t.x[t.n - 1] - u.x[0], t.z[t.n - 1] - u.z[0]); ok(g < 60, `${t.name} -> ${u.name} gap ${g.toFixed(0)} m`); } ok(chains.length >= 6, 'chains');
console.log('puddles', W.puddles.length, 'structures', W.structures.length); console.log(fails ? `\n${fails} FAILED` : '\nall good'); process.exit(fails ? 1 : 0);
