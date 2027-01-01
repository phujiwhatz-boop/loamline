// Bot rides every trail on every bike, with the forest's colliders in place. node test/bot_all.mjs [bike] [trailIndex]
import { createWorldData } from '../src/world/data.js'; import { createBike } from '../src/physics/bike.js'; import { createBot } from '../src/physics/bot.js'; import { BIKES } from '../src/bike/specs.js';
import * as Sc from '../src/env/scatter.js';
const W = createWorldData(), only = process.argv[3], ids = process.argv[2] ? [process.argv[2]] : ['kestrel'];
const sc = Sc.createScatter ? Sc.createScatter(W) : null;
for (const id of ids) for (const t of W.trails) { if (only != null && +only !== t.id) continue;
  const sim = createBike(W, BIKES[id]); if (sc?.collidersNear) sim.setColliders((x, z, r, o) => sc.collidersNear(x, z, r, o)); const bot = createBot(W, sim);
  let T = 0, air = 0, top = 0, resets = 0, cr = [], lands = 0, hard = 0, big = 0; sim.on('crash', e => cr.push(`${sim.state.crashInfo?.type || '?'}@${Math.round(bot.s)}`)); sim.on('land', e => { if (e.airTime > .3) { lands++; air += e.airTime; big = Math.max(big, e.airTime); if (!e.clean) hard++; } });
  bot.start(t.id); while (!bot.done && T < 700 && cr.length < 40) { sim.step(1 / 60, bot.update(1 / 60)); T += 1 / 60; top = Math.max(top, sim.state.speed); }
  console.log(id.padEnd(8), t.name.padEnd(15), t.grade.padEnd(12), `${Math.round(t.length)} m ${T.toFixed(0)} s avg ${(t.length / T * 3.6).toFixed(0)} top ${(top * 3.6).toFixed(0)} km/h | air ${air.toFixed(0)} s in ${lands}, biggest ${big.toFixed(2)} s, sketchy ${hard} | ${bot.done ? 'done' : 'DNF@' + Math.round(bot.s)} stuck ${bot.stucks || 0} crashes ${cr.length} ${cr.slice(0, 9).join(' ')}`); }
