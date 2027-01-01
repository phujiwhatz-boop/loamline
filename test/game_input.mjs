// node test/game_input.mjs : the ground/air meaning of keys, checked against a fake clock and window.
import assert from 'node:assert';
const L = {}; globalThis.addEventListener = (n, f) => (L[n] ??= []).push(f); globalThis.document = { addEventListener() {}, hidden: false }; let clock = 0; performance.now = () => clock;
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads() { throw new Error('blocked by sandbox'); } }, configurable: true });
const { createInput } = await import('../src/core/input.js');
const st = { grounded: true, crashed: false }, inp = createInput({}); inp.bind(() => st);
const key = (n, c) => L[n].forEach(f => f({ code: c, target: {}, preventDefault() {} })), dn = c => key('keydown', c), up = c => key('keyup', c);
const run = s => { let o; for (let i = 0; i < s * 60; i++) { clock += 1000 / 60; o = inp.poll(); } return o; };
dn('KeyW'); dn('KeyD'); let o = run(0.5); assert(o.throttle > 0.95 && o.steer > 0.95 && o.flip === 0);
st.grounded = false; o = run(0.5); assert.equal(o.flip, 0, 'held W must not flip'); assert.equal(o.spin, 0, 'held D must not spin'); assert.equal(o.throttle, 0);
up('KeyW'); dn('KeyW'); o = run(0.3); assert.equal(o.flip, -1, 'pressing W again front flips');
st.grounded = true; o = run(0.4); assert(o.throttle > 0.9, 'pedalling resumes on landing'); up('KeyW'); up('KeyD'); run(0.4);
dn('KeyS'); dn('Space'); run(0.3); up('Space'); st.grounded = false; o = run(0.3); assert.equal(o.flip, 1, 'S held through a pop backflips');
st.grounded = true; o = run(0.2); assert.equal(o.brakeR, 0, 'no brake grab on touchdown'); o = run(0.6); assert(o.brakeR > 0.5, 'but a held brake comes back'); up('KeyS');
st.grounded = false; run(0.06); st.grounded = true; dn('KeyA'); o = run(0.4); assert.equal(o.steer, -1); L.blur.forEach(f => f()); o = run(0.4); assert.equal(o.steer, 0, 'blur releases everything');
st.grounded = false; dn('KeyE'); run(0.05); o = run(0.4); assert.equal(o.whip, 1); st.grounded = true; up('KeyE'); dn('KeyF'); o = run(0.1); assert.equal(o.lean, -1); up('KeyF'); run(0.3); st.landIn = -1;
st.grounded = false; run(0.1); dn('KeyD'); o = run(0.12); assert.equal(o.spin, 0, 'a tap only lines up'); o = run(0.3); assert.equal(o.spin, 1, 'a fresh hold spins'); up('KeyD'); st.grounded = true; run(0.3);
dn('Space'); dn('KeyA'); run(0.3); up('Space'); st.grounded = false; o = run(0.22); assert.equal(o.spin, -1, 'a turn held through the pop spins at once'); up('KeyA'); st.grounded = true; run(0.3);
st.grounded = false; st.landIn = 0.4; run(0.1); dn('KeyD'); o = run(0.35); assert.equal(o.spin, 0, 'no spin with the ground that close'); up('KeyD'); st.landIn = 2; dn('ShiftLeft'); o = run(0.1); assert.equal(o.style, 'nohander'); up('ShiftLeft'); console.log('input ok');
