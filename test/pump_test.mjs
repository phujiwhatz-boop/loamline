// Does pumping pay? Enter every roller run and berm at the same pace, then coast, hold Space, or hold W through it. The exit speed is the answer.
import { createWorldData } from '../src/world/data.js'; import { createBike } from '../src/physics/bike.js'; import { createBot } from '../src/physics/bot.js'; import { BIKES } from '../src/bike/specs.js';
const W = createWorldData(); let bad = 0;
for (const id of [2, 4, 7]) for (const kind of ['roller', 'berm']) {
  const t = W.trails[id], sum = [0, 0, 0], cr = [0, 0, 0]; let n = 0, better = 0;
  for (const f of t.features) { if (f.type !== kind || f.s0 < 45) continue; const r = [];
    for (const on of [0, 1, 2]) { const sim = createBike(W, BIKES.kestrel), bot = createBot(W, sim); let T = 0; sim.on('crash', () => cr[on]++); bot.start(id, f.s0 - 12);
      while (T < 12 && bot.s < f.s1 + 1 && !sim.state.crashed) { const i = bot.update(1 / 60); i.brakeF = i.brakeR = 0; i.throttle = on === 2 ? 1 : 0; i.preload = on === 1 && bot.s > f.s0 - 2; sim.step(1 / 60, i); T += 1 / 60; } r.push(sim.state.crashed ? NaN : sim.state.speed); }
    if (r.some(Number.isNaN)) continue; n++; r.forEach((v, i) => { sum[i] += v; }); if (r[1] > r[0] - 0.05) better++; }
  const [c, p, w] = sum.map(v => v / n); if (!(p > c + 0.2 && w > c)) bad++;
  console.log(t.name.padEnd(12), kind.padEnd(7), `exit speed m/s: coast ${c.toFixed(1)}, Space ${p.toFixed(1)}, W ${w.toFixed(1)} | pumping helped or held in ${better}/${n} | crashes ${cr.join('/')}`);
}
console.log(bad ? `${bad} places where pumping does not pay` : 'pumping pays'); process.exitCode = bad ? 1 : 0;
