// Holding W over rollers and wooden waves must keep the wheels on the ground. LOAM_MAP=northfork node test/roller_test.mjs [bike]
import { createWorldData } from '../src/world/data.js'; import { createBike } from '../src/physics/bike.js'; import { createBot } from '../src/physics/bot.js'; import { BIKES } from '../src/bike/specs.js';
const W = createWorldData(), DT = 1 / 60; let n = 0, hops = 0, crash = 0;
for (const t of W.trails) for (const f of t.features) { if (f.type !== 'roller' && f.type !== 'coaster' || f.s0 < 14) continue; const sim = createBike(W, BIKES[process.argv[2] || 'kestrel']), bot = createBot(W, sim), st = sim.state; sim.guide = 0.4; let c = 0, a = 0; sim.on('crash', () => { c = 1; }); bot.start(t.id, Math.max(2, f.s0 - 45));
  for (let T = 0; T < 30 && !c && st.trailS < f.s1; T += DT) { const i = bot.update(DT); i.brakeF = i.brakeR = 0; i.preload = false; i.throttle = 1; sim.step(DT, i); if (st.trailS > f.s0 && !st.grounded) { a += DT; if (a > 0.15 && a - DT <= 0.15) hops++; } else a = 0; } n++; crash += c; }
console.log(`roller runs ${n}, hops ${hops}, crashes ${crash}`); process.exitCode = hops > Math.max(1, n * 0.05) || crash ? 1 : 0;
