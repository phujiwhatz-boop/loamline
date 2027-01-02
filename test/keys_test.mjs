// The things players actually try, through the real keyboard code: hold D off a lip to spin, front flip on W without losing the next jump, ride a jump line on nothing but the first push.
// LOAM_MAP=poplar node test/keys_test.mjs [bike]
import { createWorldData } from '../src/world/data.js'; import { createBike } from '../src/physics/bike.js'; import { BIKES } from '../src/bike/specs.js';
const L = {}; globalThis.addEventListener = (t, f) => (L[t] ||= []).push(f); globalThis.document = { addEventListener() {}, hidden: false, createElement: () => ({}) }; globalThis.matchMedia = () => ({ matches: false }); globalThis.location = { search: '' };
let clock = 0; Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true }); const { createInput } = await import('../src/core/input.js'); const inp = createInput({ addEventListener() {} }), held = new Set(); inp.freeTricks = true;
const key = (c, on) => { if (on === held.has(c)) return; on ? held.add(c) : held.delete(c); (L[on ? 'keydown' : 'keyup'] || []).forEach(f => f({ code: c, key: c, target: null, preventDefault() {} })); };
const W = createWorldData(), DT = 1 / 60;
const PLAY = {
  'only the first push': (st, lip) => key('KeyW', st.trailS < 9),
  'W the whole way': (st, lip) => key('KeyW', true),
  'D held off the lip': (st, lip) => { key('KeyW', true); key('KeyD', lip < 1.2 && st.grounded || st.grounded && held.has('KeyD') && lip > 1.2 && (st._n = (st._n || 0) + 1) % 12 || !st.grounded && (st.landIn < 0 || st.airTime < 0.1 || st.landIn > 0.4) && held.has('KeyD')); },
  'front flip on W': (st, lip) => key('KeyW', st.grounded ? lip > 0.8 : st.airTime > 0.12),
  'backflip on S': (st, lip) => { key('KeyW', st.grounded); key('KeyS', !st.grounded && st.airTime > 0.1 && st.landIn > 0.45); },
};
for (const [name, play] of Object.entries(PLAY)) { const all = {}; let crash = 0, jumps = 0, air = 0;
  for (const t of W.trails) { if (!t.spec.park || /side-door/.test(t.spec.id)) continue; const sim = createBike(W, BIKES[process.argv[2] || 'kestrel']); sim.guide = 0.4; const st = sim.state; sim.reset({ x: t.start.x, z: t.start.z, heading: t.start.heading }); for (const k of [...held]) key(k, false); const J = t.features.filter(f => f.sLip && f.size > 2.5); if (!J.length) continue;
    sim.on('crash', () => crash++); sim.on('land', e => { if (e.airTime > 0.6) { jumps++; air += e.airTime; const k = e.tricks.filter(x => x !== 'Big Air').join('+') || 'nothing'; all[k] = (all[k] || 0) + 1; } });
    for (let T = 0; T < 90 && st.trailS < t.length - 14; T += DT) { clock += DT * 1000; const n = J.find(f => f.sLip > st.trailS - 0.3); play(st, n ? n.sLip - st.trailS : 99); sim.step(DT, inp.poll(st)); if (st.crashed) { for (let i = 0; i < 50; i++) sim.step(DT, { steer: 0 }); sim.reset(); } } }
  console.log(name.padEnd(20), 'jumps', jumps, 'crashes', crash, JSON.stringify(all)); }
