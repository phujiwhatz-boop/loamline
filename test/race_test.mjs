// The computer riders, at every level, on every trail of a map: do they get down, how often do they fall, and is each level quicker than the one below?
// LOAM_MAP=northfork node test/race_test.mjs [trailId]
import { createWorldData } from '../src/world/data.js'; import { createBike } from '../src/physics/bike.js'; import { createBot, ridingLike } from '../src/physics/bot.js'; import { BIKES } from '../src/bike/specs.js'; import { startGrid } from '../src/game/grid.js'; import { LEVELS, pickBots } from '../src/game/rivals.js'; import { targets } from '../src/game/runs.js'; import * as Sc from '../src/env/scatter.js';
const W = createWorldData(), sc = Sc.createScatter?.(W), DT = 1 / 60, sum = LEVELS.map(() => 0); let bad = 0, n = 0;
for (const t of W.trails) { if (process.argv[2] ? t.spec.id !== process.argv[2] : t.length > 4000) continue; const gold = targets(t).gold, grid = startGrid(W, t.id, 8), line = [];
  LEVELS.forEach((lv, k) => { const ts = []; let crash = 0, dnf = 0;
    pickBots(7, lv.pace).forEach((r, i) => { const sim = createBike(W, BIKES[r.look.bike]); if (sc?.collidersNear) sim.setColliders((x, z, q, o) => sc.collidersNear(x, z, q, o)); sim.guide = 1; sim.on('crash', () => crash++);
      const b = createBot(W, sim, ridingLike(r, t)); b.start(t.id, 0, false); sim.reset(grid[i]); let T = 0; for (; T < 560 && !b.done; T += DT) sim.step(DT, T < r.wait ? { steer: 0, throttle: 0, brakeF: 1, brakeR: 1 } : b.update(DT)); if (b.done) ts.push(T / gold); else dnf++; });
    ts.sort((a, b) => a - b); sum[k] += (ts[0] + ts.at(-1)) / 2; line.push(`${lv.name} ${ts[0]?.toFixed(2)}-${ts.at(-1)?.toFixed(2)}${crash ? ` falls ${crash}` : ''}${dnf ? ` DNF ${dnf}` : ''}`); bad += dnf; });
  n++; console.log(t.spec.id.padEnd(16), String(gold).padStart(4), 's gold |', line.join(' | ')); }
console.log('average, in gold times:', sum.map((v, k) => `${LEVELS[k].name} ${(v / n).toFixed(2)}`).join(', '), bad ? `| ${bad} did not finish` : '| everybody finished'); process.exitCode = bad ? 1 : 0;
