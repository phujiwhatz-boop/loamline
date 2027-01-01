// node test/physics_test.mjs [--trails] [--bike kestrel]
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PerspectiveCamera, Vector3 } from 'three';
import { createBike } from '../src/physics/bike.js';
import { createBot } from '../src/physics/bot.js';
import { createCameraRig } from '../src/physics/camera.js';
import { nameTricks, countTurns } from '../src/physics/tricks.js';
import { BIKES } from '../src/bike/specs.js';
import { mulberry } from '../src/core/rng.js';
import * as W from './physics_world.mjs';
const I = W.input, DT = 1 / 60, at = (speed, z = 0) => ({ x: 0, z, heading: 0, speed });
const mk = (w, sp, id = 'kestrel') => { const s = createBike(w, BIKES[id]); s.reset(sp); s.log = []; for (const e of ['land', 'crash', 'trick', 'takeoff', 'pump', 'skid', 'reset', 'bottomout']) s.on(e, a => s.log.push([e, a])); return s; };
const run = (s, T, inp, each) => { for (let i = 0, n = Math.round(T * 60); i < n; i++) { s.step(DT, typeof inp === 'function' ? inp(i * DT, s.state) : inp); each?.(s.state, i * DT); } return s.state; };
const lands = s => s.log.filter(e => e[0] === 'land').map(e => e[1]);
let pass = 0, fail = 0; const test = (name, fn) => { try { const r = fn(); pass++; console.log(`  ok   ${name}${r ? '  ' + r : ''}`); } catch (e) { fail++; console.log(`  FAIL ${name}  ${e.message.split('\n')[0]}`); } };
const between = (v, a, b, n = '') => { assert.ok(v >= a && v <= b, `${n} ${v.toFixed(3)} not in [${a}, ${b}]`); return `${n} ${v.toFixed(2)}`; };

for (const id of Object.keys(BIKES)) {
  console.log(id);
  test('coasting terminal speed on 10% slope', () => between(run(mk(W.makeWorld(W.slope(0.1)), at(5), id), 60, I()).speed, 10, 13.1, 'm/s'));
  test('no free energy on the flat', () => { const s = mk(W.makeWorld(W.flat), at(8), id); let last = 99; run(s, 12, I(), st => { assert.ok(st.speed <= last + 0.02, `sped up ${last} -> ${st.speed}`); last = st.speed; }); return `8 -> ${last.toFixed(2)} m/s in 12 s`; });
  test('sprint reaches a sane speed', () => between(run(mk(W.makeWorld(W.flat), at(0), id), 10, I({ throttle: 1 })).speed, 7.5, 11, 'm/s'));
  test('braking', () => { const s = mk(W.makeWorld(W.flat), at(12), id); let t = 0; while (s.state.speed > 0.5 && t < 6) { s.step(DT, I({ brakeF: 1, brakeR: 1 })); t += DT; } assert.ok(!s.state.crashed); return between(11.5 / t / 9.81, id === 'wren' ? 0.45 : 0.6, 0.82, 'g'); });
  // This world has no trails, so it rides with the off-trail response: more grip than the 0.78 g allowed on a trail's flat ground.
  test('flat cornering limit', () => { const s = mk(W.makeWorld(W.flat), at(12), id); run(s, 0.8, I({ steer: 1 })); const v0 = Math.atan2(s.state.vel.x, s.state.vel.z), sp = s.state.speed; run(s, 0.8, I({ steer: 1 })); let d = Math.atan2(s.state.vel.x, s.state.vel.z) - v0; d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); assert.ok(!s.state.crashed); return between(d / 0.8 * (sp + s.state.speed) / 2 / 9.81, 0.55, 0.95, 'g'); });
  test('steer right goes right (-X)', () => { const st = run(mk(W.makeWorld(W.flat), at(8), id), 1, I({ steer: 1 })); assert.ok(st.pos.x < -0.8 && st.lean < 0); });
  test('stands still without jitter', () => { const s = mk(W.makeWorld(W.flat), at(0), id); run(s, 5, I()); let a = 9, b = -9, lo = 1, hi = 0; run(s, 3, I(), st => { a = Math.min(a, st.pos.y); b = Math.max(b, st.pos.y); lo = Math.min(lo, st.wheels[0].compression); hi = Math.max(hi, st.wheels[0].compression); }); assert.ok(b - a < 0.0005 && (hi - lo) * BIKES[id].forkTravel < 0.0005, `${(b - a) * 1000} mm`); assert.ok(s.state.footDown); return `${((b - a) * 1000).toFixed(3)} mm`; });
  test('parks on a 25% slope with the brakes on', () => { const s = mk(W.makeWorld(W.slope(0.25)), at(4), id); run(s, 4, I({ brakeF: 1, brakeR: 1 })); const z = s.state.pos.z; run(s, 4, I({ brakeF: 1, brakeR: 1 })); assert.ok(Math.abs(s.state.pos.z - z) < 0.05, `crept ${s.state.pos.z - z}`); });
  test('bunny hop', () => { const s = mk(W.makeWorld(W.flat), at(7), id); run(s, 0.5, I({ preload: true })); let h = 0; run(s, 1.5, I(), st => { h = Math.max(h, st.pos.y); }); assert.ok(!s.state.crashed); return between(h, 0.45, id === 'wren' ? 1 : 0.9, 'm'); });
  test('drops: 1, 2.5 and 4 m to flat are ridden away', () => { for (const d of [1, 2.5, 4]) { const s = mk(W.makeWorld((x, z) => z < 10 ? 0 : -d), at(8, 4), id); run(s, 3, I()); assert.ok(!s.state.crashed, `crashed off ${d} m`); if (d === 1) assert.ok(lands(s)[0].clean); } });
  test('an 11 m drop to flat is not', () => { const s = mk(W.makeWorld((x, z) => z < 10 ? 0 : -11), at(8, 4), id); run(s, 3, I()); assert.equal(s.state.crashInfo?.type, 'case'); });
  test('kerb: rolls up a 12 cm step', () => { const s = mk(W.makeWorld((x, z) => z < 10 ? 0 : 0.12), at(6, 5), id); run(s, 2, I()); assert.ok(!s.state.crashed && s.state.speed > 3.5, `speed ${s.state.speed}`); return `${s.state.speed.toFixed(1)} m/s after`; });
  test('gentle berm, hands off, > 1.3 g', () => { const w = W.bermWorld(9, 20, 1.1), s = mk(w, at(14.5, 8), id), o = {}; let a = 0, t0 = 0, sum = 0, n = 0, dm = 0; for (let i = 0; i < 400; i++) { w.sample(s.state.pos.x, s.state.pos.z, o); if (o.s > w.end) break; s.step(DT, I()); assert.ok(!s.state.crashed, 'crashed at s=' + o.s); if (o.s > 27 && o.s < w.end - 6) { sum += s.state.speed ** 2 / (9 - 0) / 9.81; n++; dm = Math.max(dm, Math.abs(o.d)); } } assert.ok(o.s >= w.end, 'left the berm'); assert.ok(dm < 2, `line drift ${dm}`); return between(sum / n, 1.3, 3, 'mean g') + ` drift ${dm.toFixed(2)} m`; });
  test('skid turn: tail steps out and comes back', () => { const s = mk(W.makeWorld(W.flat), at(10), id); run(s, 0.4, I({ steer: 0.7 })); let b = 0; run(s, 0.6, I({ steer: 0.7, brakeR: 1 }), st => { b = Math.max(b, Math.abs(st.slide)); }); assert.ok(b > 0.35 && b < 1.1, `slide ${b}`); run(s, 0.9, I()); assert.ok(!s.state.crashed && Math.abs(s.state.slide) < 0.25, `still sliding ${s.state.slide}`); assert.ok(s.log.some(e => e[0] === 'skid')); return `slide ${(b * 57).toFixed(0)} deg`; });
}

console.log('jumps');
const table = () => W.makeWorld(W.tabletop(0.12, 20, 6, 1.9, 6, 9));
test('flight distance matches ballistics within 5%', () => {
  const s = mk(table(), at(11)); let a = null, b = null, t = 0; run(s, 4, I(), st => { if (!st.grounded && !a && st.airTime > 0.05) { a = { x: s.x, y: s.y, z: s.z, vy: s.vy, vz: s.vz }; } if (a && st.grounded && !b) b = { z: s.z, y: s.y }; if (a && !b) t += DT; });
  const T = (a.vy + Math.sqrt(a.vy ** 2 + 2 * 9.81 * (a.y - b.y))) / 9.81, d = a.vz * T; assert.ok(Math.abs((b.z - a.z) / d - 1) < 0.05, `${b.z - a.z} vs ${d}`); return `${(b.z - a.z).toFixed(2)} m vs ${d.toFixed(2)} m`; });
test('lands a tabletop hands-off, clean and stable', () => { const s = mk(table(), at(11)); run(s, 5, I()); const l = lands(s)[0]; assert.ok(l.clean && !s.state.crashed && Math.abs(s.state.lean) < 0.05); return `air ${l.airTime.toFixed(2)} s, q ${l.quality.toFixed(2)}`; });
for (const [n, inp, re] of [['backflip', { flip: 1 }, /^Backflip$/], ['front flip', { flip: -1 }, /^Front Flip$/], ['360', { spin: 1 }, /^360$/], ['whip', { whip: 1 }, /Whip/], ['tabletop', { grab: true }, /Tabletop/], ['flip whip', { flip: 1, whip: -1 }, /Backflip.*Whip/]])
  test(`held ${n} lands and is named`, () => { const s = mk(W.makeWorld(W.tabletop(0.14, 20, 6, 2.3, 7, 14)), at(12.5)); run(s, 5, (t, st) => st.airTime > 0.1 ? I(inp) : I()); const l = lands(s)[0]; assert.ok(l, 'no landing ' + s.state.crashInfo?.type); assert.match(l.tricks.join(' + '), re); assert.ok(!s.state.crashed, 'crashed ' + s.state.crashInfo?.type); return `${l.tricks.join(' + ')} ${l.score} pts, air ${l.airTime.toFixed(2)} s, q ${l.quality.toFixed(2)}`; });
test('backflip takes about 1.05 s', () => { const s = mk(W.makeWorld((x, z) => z < 20 ? 0 : -40), at(12)); let t0 = 0, t1 = 0; run(s, 3, (t, st) => st.airTime > 0.1 ? I({ flip: 1 }) : I(), (st, t) => { if (!t0 && st.airTime > 0.1) t0 = t; if (!t1 && s.th - s.th0 > 2 * Math.PI) t1 = t; }); return between(t1 - t0, 0.95, 1.2, 's'); });
test('bailing out of a flip upside down is a crash', () => { const s = mk(W.makeWorld((x, z) => z < 20 ? 0 : -2.2), at(12)); run(s, 0.1, I()); run(s, 3, (t, st) => { if (st.airTime > 0.05) { s.tLand = 1.4; return I({ flip: 1 }); } return I(); }); assert.ok(s.state.crashed); return s.state.crashInfo.type; });
const rollRun = mode => { const L = 8, f = W.rollers(0.5, L, 10, 14), s = mk(W.makeWorld((x, z) => f(x, z) - 0.05 * z), at(8, 4)); let t = 0; while (s.state.pos.z < 120 && t < 25) { const p = (((s.state.pos.z - 10) / L) % 1 + 1) % 1; s.step(DT, I({ preload: mode === 'hold' || mode === 'timed' && p > 0.4 && p < 0.8 })); t += DT; } return s.state.speed; };
test('holding Space through rollers pumps', () => { const a = rollRun(), b = rollRun('hold'); assert.ok(b > a + 1, `${a} vs ${b}`); return `${a.toFixed(1)} -> ${b.toFixed(1)} m/s`; });
test('timed presses pump too', () => { const a = rollRun(), b = rollRun('timed'); assert.ok(b > a + 0.3, `${a} vs ${b}`); return `${a.toFixed(1)} -> ${b.toFixed(1)} m/s`; });
test('holding Space on the flat is not free speed', () => { const go = p => { const s = mk(W.makeWorld(W.flat), at(8)); run(s, 5, I({ preload: p })); return s.state.speed; }; const a = go(false), b = go(true); assert.ok(b < a + 0.3, `${a} vs ${b}`); });       // crouching is a little more aero, no more than that
test('manual holds and scores', () => { const s = mk(W.makeWorld(W.slope(0.05)), at(7)); let up = 0; run(s, 2.5, I({ lean: -1 }), st => { if (!st.wheels[0].contact && st.wheels[1].contact) up += DT; }); run(s, 1, I()); assert.ok(up > 1.5 && !s.state.crashed, `front up ${up}`); assert.ok(s.log.some(e => e[0] === 'trick' && e[1].name === 'Manual')); });
test('trick naming', () => { assert.equal(countTurns(12.0), 2); const n = f => nameTricks({ flip: 0, spin: 0, whip: 0, table: 0, airTime: 1, height: 2, ...f }, []).map(t => t.name).join(); assert.equal(n({ flip: 12.5 }), 'Double Backflip'); assert.equal(n({ flip: -6 }), 'Front Flip'); assert.equal(n({ spin: 9.3 }), '360'); assert.equal(n({ spin: -12.6 }), '720'); assert.equal(n({ flip: 0.4 }), ''); });

console.log('robustness');
test('trees: direct hit crashes, brush deflects', () => { const hit = x => { const s = mk(W.makeWorld(W.flat), at(9)); s.setColliders((px, pz, r, out) => { out[0] = { x, z: 12, r: 0.3, y0: -1, y1: 12, type: 'tree' }; return 1; }); run(s, 2, I()); return s.state; }; assert.equal(hit(0.05).crashInfo?.type, 'tree'); const b = hit(0.5); assert.ok(!b.crashed && b.speed > 4 && b.pos.x < -0.02, 'brush'); });
test('crash tumbles, settles, resets rolling', () => { const s = mk(W.makeWorld(W.slope(0.15)), at(10)); s.crash('otb'); run(s, 4, I()); assert.ok(s.state.crashed && Number.isFinite(s.state.pos.y)); const y = s.state.pos.y - W.slope(0.15)(0, s.state.pos.z); assert.ok(y > -0.6 && y < 1.5, `bike at ${y}`); s.step(DT, I({ reset: true })); assert.ok(!s.state.crashed && s.state.speed > 4); });
const bumpy = (x, z) => -0.14 * z + 0.8 * Math.sin(x * 0.21) * Math.cos(z * 0.17) + 0.25 * Math.sin(x * 0.9 + z * 0.6) + 0.05 * Math.sin(x * 5 + z * 3.7);
const fuzz = (secs, seed, w) => { const r = mulberry(seed), s = mk(w, at(5)); let inp = I(), t = 0, worst = 0, crashes = 0; for (let i = 0; i < secs * 60; i++) { if (i % 17 === 0) inp = I({ steer: r() * 2 - 1, throttle: r(), brakeF: r() < 0.3 ? r() : 0, brakeR: r() < 0.3 ? r() : 0, lean: r() * 2 - 1, preload: r() < 0.3, whip: r() < 0.2 ? r() * 2 - 1 : 0, spin: r() < 0.2 ? r() * 2 - 1 : 0, flip: r() < 0.2 ? r() * 2 - 1 : 0, grab: r() < 0.1 }); inp.reset = false; if (s.state.crashed && (t += DT) > 1) { inp.reset = true; t = 0; crashes++; } s.step(DT * (0.5 + r()), inp); const p = s.state.pos; assert.ok(Number.isFinite(p.x + p.y + p.z + s.state.quat.w + s.state.speed + s.state.steer + s.state.lean), `NaN at ${i}`); worst = Math.min(worst, p.y - w.heightAt(p.x, p.z)); assert.ok(s.state.speed < 45, 'speed ' + s.state.speed); } return { s, crashes, worst }; };
test('10 minutes of random input: no NaN, never through the ground', () => { const r = fuzz(600, 7, W.makeWorld(bumpy, { rough: 0.6 })); assert.ok(r.worst > -0.9, `depth ${r.worst}`); return `${r.crashes} crashes, deepest ${r.worst.toFixed(2)} m`; });
test('deterministic', () => { const a = fuzz(60, 3, W.makeWorld(bumpy)).s.state, b = fuzz(60, 3, W.makeWorld(bumpy)).s.state; assert.deepEqual([a.pos.x, a.pos.y, a.pos.z, a.quat.w, a.speed], [b.pos.x, b.pos.y, b.pos.z, b.quat.w, b.speed]); });
test('cost per 60 fps frame', () => { const s = mk(W.makeWorld(bumpy), at(8)), inp = I({ throttle: 0.4, steer: 0.1 }); run(s, 10, inp); const t = performance.now(); run(s, 60, inp); const ms = (performance.now() - t) / 3600; assert.ok(ms < 0.15, `${ms} ms`); return `${ms.toFixed(3)} ms`; });
test('camera: above ground, finite, calm through a flip', () => { const w = W.makeWorld(W.tabletop(0.14, 20, 6, 2.3, 7, 14)), s = mk(w, at(12.5)), cam = new PerspectiveCamera(66, 1.7, 0.1, 1000), rig = createCameraRig(cam, w), f = new Vector3(), pf = new Vector3(0, 0, 1); rig.snap(s.state); cam.getWorldDirection(pf); let mx = 0; run(s, 5, (t, st) => st.airTime > 0.1 ? I({ flip: 1 }) : I(), st => { rig.update(DT, st, 'chase'); assert.ok(cam.position.y > w.heightAt(cam.position.x, cam.position.z) + 0.25, 'under ground'); cam.getWorldDirection(f); mx = Math.max(mx, f.angleTo(pf) / DT); pf.copy(f); }); assert.ok(mx < 1.4, `view turned at ${mx} rad/s`); for (const m of ['far', 'cinematic', 'orbit', 'firstperson']) run(s, 1, I(), st => { rig.update(DT, st, m); assert.ok(Number.isFinite(cam.position.x + cam.quaternion.w + cam.fov)); }); return `peak ${mx.toFixed(2)} rad/s`; });

// ---------------------------------------------------------------- the real mountain
const data = new URL('../src/world/data.js', import.meta.url);
if (process.argv.includes('--trails') && existsSync(data)) {
  const { createWorldData } = await import(data), world = await createWorldData(), id = process.argv.includes('--bike') ? process.argv[process.argv.indexOf('--bike') + 1] : 'kestrel';
  console.log(`trails (${id})\n  trail                        len   drop   time   avg   top  crashes  air`);
  for (const tr of world.trails) {
    const r = rideTrail(world, tr.id, id); console.log(`  ${tr.name.padEnd(26)} ${String(Math.round(r.len)).padStart(5)} ${String(Math.round(tr.drop ?? 0)).padStart(5)} ${r.time.toFixed(0).padStart(5)}s ${r.avg.toFixed(1).padStart(5)} ${r.top.toFixed(1).padStart(5)} ${String(r.crashes.length).padStart(5)}    ${r.air.toFixed(1)}s ${r.done ? '' : 'DNF s=' + r.s.toFixed(0)} ${r.crashes.map(c => c.type + '@' + c.s.toFixed(0)).join(' ')}`);
    test(`${tr.name}: rideable top to bottom`, () => { assert.ok(r.done, 'did not finish'); assert.ok(r.crashes.length <= 2, `${r.crashes.length} crashes`); });
  }
}
export function rideTrail(world, id, bike = 'kestrel', opts = {}) {
  const s = createBike(world, BIKES[bike]), bot = createBot(world, s, opts), crashes = []; let top = 0, air = 0, dist = 0, t = 0; const tricks = [], landsL = [];
  s.on('crash', e => crashes.push({ ...e, s: bot.s })); s.on('land', e => { tricks.push(...e.tricks); landsL.push({ ...e, s: bot.s }); });
  bot.start(id); while (!bot.done && t < 900 && crashes.length < 40) { s.step(DT, bot.update(DT)); t += DT; top = Math.max(top, s.state.speed); if (!s.state.grounded) air += DT; if (!s.state.crashed) dist += s.state.speed * DT; }
  return { len: bot.plan.len, time: t, top, avg: bot.plan.len / t, air, crashes, tricks, lands: landsL, done: bot.done, s: bot.s, stucks: bot.stucks || 0 };
}
console.log(`${pass} passed, ${fail} failed`); if (fail) process.exitCode = 1;
