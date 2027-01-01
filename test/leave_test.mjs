// The guidance must never be a rail: holding a turn key has to take you off the trail from straights and bends alike.
import { createWorldData } from '../src/world/data.js'; import { createBike } from '../src/physics/bike.js'; import { BIKES } from '../src/bike/specs.js';
const W = createWorldData(), o = {}; let n = 0, ok = 0; const t2 = [];
for (const t of W.trails) for (let s = 60; s < t.length - 80; s += 97) for (const dir of [-1, 1]) { const sim = createBike(W, BIKES.kestrel); W.trailPoint(t.id, s, o); sim.reset({ x: o.x, z: o.z, heading: Math.atan2(o.tx, o.tz), speed: 8 }); let T = 0, out = 0; while (T < 4 && !out) { sim.step(1 / 60, { steer: dir * Math.min(1, T * 6) }); T += 1 / 60; const q = W.nearestTrail(sim.state.pos.x, sim.state.pos.z); if (!q || Math.abs(q.d) > 3.2 || sim.state.crashed) out = T; } n++; if (out) { ok++; t2.push(out); } }
t2.sort((a, b) => a - b); console.log(`left the trail in ${ok}/${n} tries, median ${t2[t2.length >> 1].toFixed(2)} s`);
