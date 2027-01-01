// Slow riding must be calm: hold a speed, hold / tap / release the bars, and count how often the bike rocks from side to side.
import { createBike } from '../src/physics/bike.js'; import { BIKES } from '../src/bike/specs.js';
const world = tilt => ({ trails: [], spawns: [{ x: 0, z: 0, heading: 0 }], heightAt: (x, z) => x * tilt, sample(x, z, o) { const l = Math.hypot(1, tilt); o.y = x * tilt; o.nx = -tilt / l; o.ny = 1 / l; o.nz = 0; o.surface = 1; o.trailId = -1; o.s = 0; o.d = 99; o.grip = 1; o.rough = 0; return o; }, nearestTrail: () => null, trailPoint: null });
let bad = 0; const verbose = process.argv[2];
for (const id of Object.keys(BIKES)) for (const tilt of [0, 0.15]) for (const v0 of [1, 1.8, 2.6, 3.5, 5]) for (const [name, steer] of [['straight', () => 0], ['hold', t => t > 1 ? 1 : 0], ['taps', t => t > 1 && (t * 2.5 % 1) < .4 ? 1 : 0], ['let go', t => t > 1 && t < 2 ? -1 : 0]]) {
  const sim = createBike(world(tilt), BIKES[id]); sim.reset({ x: 0, z: 0, heading: 0, speed: v0 }); const S = sim.state; let pr = 0, rev = { lean: 0, steer: 0, yaw: 0 }, last = {}, dir = {}, ext = {}, max = 0, feet = 0, turn = 0, ph = Math.atan2(S.vel.x, S.vel.z), line = '';
  for (let i = 0; i < 300; i++) { const t = i / 60, e = v0 - S.speed; sim.step(1 / 60, { steer: steer(t), throttle: Math.max(0, Math.min(1, e * 2)), brakeR: Math.max(0, Math.min(.3, -e)) }); const u = { lean: S.lean, steer: S.steer };
    for (const k in u) { ext[k] ??= u[k]; const d = u[k] - ext[k], th = k === 'lean' ? 0.025 : 0.05; if (!dir[k] && Math.abs(d) > th) dir[k] = Math.sign(d); if (dir[k] && Math.sign(d) === dir[k]) ext[k] = u[k]; else if (Math.abs(d) > th) { rev[k]++; dir[k] = Math.sign(d); ext[k] = u[k]; } }
    max = Math.max(max, Math.abs(S.lean)); feet += S.footDown ? 1 : 0; const h = Math.atan2(2 * (S.quat.x * S.quat.z + S.quat.w * S.quat.y), 1 - 2 * (S.quat.x ** 2 + S.quat.y ** 2)); turn += Math.atan2(Math.sin(h - ph), Math.cos(h - ph)); ph = h; if (verbose && i % 10 === 0) line += `${S.lean.toFixed(2)}/${S.steer.toFixed(2)} `; }
  const allow = { straight: 1, hold: 2, taps: 20, 'let go': 4 }[name], ok = rev.lean <= allow && rev.steer <= allow && !S.crashed; if (!ok) bad++;
  if (verbose ? id === 'kestrel' : !ok) console.log(ok ? 'ok ' : 'BAD', id, 'tilt', tilt, 'v', v0, name.padEnd(8), `reversals lean ${rev.lean} bars ${rev.steer} | max lean ${max.toFixed(2)} turned ${turn.toFixed(1)} rad, foot ${(feet / 3).toFixed(0)}% ${S.crashed ? 'CRASH ' + S.crashInfo.type : ''}`, line);
}
console.log(bad ? `${bad} wobbly cases` : 'slow riding is calm');
