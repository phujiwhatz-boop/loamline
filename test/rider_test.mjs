// node test/rider_test.mjs : runs the real solver on the real skeleton, without a browser.
import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; import * as THREE from 'three';
import { Rider } from '../src/rider/rider.js'; import { BIKES } from '../src/bike/specs.js'; import { clips, makeState } from './rider_clips.js';
const V = THREE.Vector3;
/** Bones, inverse binds and material names straight out of the GLB (geometry and textures are irrelevant here). */
function loadSkeleton() {
  const b = readFileSync(new URL('../assets/rider.glb', import.meta.url)), n = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + n)), bin = b.subarray(28 + n);
  const nodes = j.nodes.map(d => { const o = d.mesh === undefined ? (j.skins[0].joints.includes(j.nodes.indexOf(d)) ? new THREE.Bone() : new THREE.Object3D()) : null; const x = o || new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name: j.materials[j.meshes[d.mesh].primitives[0].material].name })); x.name = d.name; if (d.translation) x.position.fromArray(d.translation); if (d.rotation) x.quaternion.fromArray(d.rotation); if (d.extras) x.userData = d.extras; return x; });
  j.nodes.forEach((d, i) => (d.children || []).forEach(c => nodes[i].add(nodes[c]))); const sk = j.skins[0], ac = j.accessors[sk.inverseBindMatrices], bv = j.bufferViews[ac.bufferView], f = new Float32Array(bin.buffer.slice(bin.byteOffset + (bv.byteOffset || 0), bin.byteOffset + (bv.byteOffset || 0) + ac.count * 64));
  const skel = new THREE.Skeleton(sk.joints.map(i => nodes[i]), sk.joints.map((_, i) => new THREE.Matrix4().fromArray(f, i * 16))); nodes.forEach(o => { if (o.isSkinnedMesh) o.bind(skel, new THREE.Matrix4()); }); const root = new THREE.Group(); j.scenes[0].nodes.forEach(i => root.add(nodes[i])); return root;
}
/** Stand-in rig with the BIKES anchor API, built from specs. */
function fakeRig(sp) {
  const object = new THREE.Group(), steer = new THREE.Group(), crank = new THREE.Group(), N = { steer, crank }, g = sp.grips; const ha = sp.headAngle; steer.position.set(0, g.y, g.z - .05); steer.rotation.x = -(Math.PI / 2 - ha); crank.position.set(...sp.bb); object.add(steer, crank);
  for (const [s, k] of [['l', 1], ['r', -1]]) { const a = N['grip_' + s] = new THREE.Object3D(); a.position.set(k * .335, 0, .05); a.rotation.set(Math.PI / 2 - ha, k * .14, 0); steer.add(a); const p = N['pedal_' + s] = new THREE.Object3D(); p.position.set(k * .072, 0, k * sp.crank); crank.add(p); }
  return { object, pose({ steer: a, crank: c }) { steer.rotation.set(-(Math.PI / 2 - ha), 0, 0); steer.rotateY(a); crank.rotation.x = c; N.pedal_l.rotation.x = N.pedal_r.rotation.x = -c; }, anchor(n, out) { const o = N[n]; o.updateWorldMatrix(true, false); return out.copy(o.matrixWorld); } };
}
const dist = (a, b) => a.distanceTo(b), rows = [];
for (const id of Object.keys(BIKES)) {
  const sp = BIKES[id], rig = fakeRig(sp); rig.pose({ steer: 0, crank: 0 }); const rider = new Rider(loadSkeleton(), {}, rig, sp), st = makeState(V, THREE.Quaternion), kn = [new V(), new V(), new V(), new V()], prev = kn.map(() => new V());
  for (const clip in clips) {
    if (clip === 'crash') continue; rider.fresh = true; rider.styleW = 0; let worst = 0, jump = 0, minHead = 9, off = 0;
    for (let i = 0, t = 0; t < (clip === 'pedal' || clip === 'seated' ? 2.5 : 1.95); t += 1 / 60, i++) {
      clips[clip](st, t, sp); rig.object.position.copy(st.pos).add(new V(1500, 700, -1200)); rig.object.quaternion.copy(st.quat); rig.pose({ steer: st.steer, crank: st.crank }); rig.object.updateMatrixWorld(true); rider.update(1 / 60, st, rig);
      const L = rider.arm, G = rider.leg; [L.l.E, L.r.E, G.l.K, G.r.K].forEach((p, k) => { if (i > 0) jump = Math.max(jump, dist(p, prev[k])); prev[k].copy(p); }); if (!st.trick.style && rider.styleW === 0) worst = Math.max(worst, rider.contactError());
      for (const n in rider.bones) assert(rider.bones[n].bone.matrix.elements.every(Number.isFinite), `${clip} ${n}`);
      const hand = new V(0, 0, 0).applyMatrix4(rider.bones.hand_l.D), a = rig.anchor('grip_l', new THREE.Matrix4()), g = new V().setFromMatrixPosition(a).applyMatrix4(rider.object.matrixWorld.clone().invert()); if (rider.styleW === 0) off = Math.max(off, dist(hand, g));
    }
    assert(worst < 1e-4, `${id}/${clip}: hands or feet slipped ${worst * 1000} mm`); assert(off < 1e-3, `${id}/${clip}: hand off the grip ${off * 1000} mm`); assert(jump < (/super|noh/.test(clip) ? .2 : .13), `${id}/${clip}: joint jumped ${jump * 1000} mm in a frame`); rows.push({ bike: id, clip, contact_mm: +(worst * 1000).toFixed(3), maxJointStep_mm: +(jump * 1000).toFixed(0) });
  }
  // paused in the middle of a bump (time all but stopped, hundreds of frames): he must hold his pose, not sink into the bike
  { rider.fresh = true; clips.coast(st, .1); for (let i = 0; i < 40; i++) { clips.coast(st, .1 + i / 60); rig.pose({ steer: 0, crank: 0 }); rider.update(1 / 60, st, rig); } st.wheels[0].compression = .9; st.wheels[1].compression = .8; st.vel.y -= 3; rider.update(1 / 60, st, rig); const h = rider.C.clone(), e = rider.H.clone(); for (let i = 0; i < 1500; i++) rider.update(1 / 60 * 1e-4, st, rig); const d = Math.max(dist(h, rider.C), dist(e, rider.H)); console.log(`${id}: paused 25 s, moved ${(d * 1000).toFixed(1)} mm`); assert(d < .02, 'sinks while paused'); }
  // crash on a slope with a tree in the way
  const world = { heightAt: (x, z) => -z * .3 + Math.sin(x * 2) * .06 }, tree = { x: .2, z: 6, r: .25, y0: -9, y1: 9 }; rider.setColliders((x, z, r, o) => { o[0] = tree; return 1; }); rider.fresh = true; clips.coast(st, .1); rig.object.position.set(0, .3, 0); rig.object.updateMatrixWorld(true); rider.update(1 / 60, st, rig); rider.startRagdoll(new V(.5, 0, 9), new V(4, 0, 1), world); let T = 0, deep = 0, hug = 9;
  const p = rider.rag.p; for (; T < 13 && rider.okFor < 1; T += 1 / 60) { rider.updateRagdoll(1 / 60); for (let i = 0; i < 16; i++) { deep = Math.max(deep, world.heightAt(p[i * 3], p[i * 3 + 2]) - p[i * 3 + 1]); hug = Math.min(hug, Math.hypot(p[i * 3] - tree.x, p[i * 3 + 2] - tree.z)); } assert(p.every(Number.isFinite)); for (const n in rider.bones) assert(rider.bones[n].bone.matrix.elements.every(Number.isFinite), 'rag ' + n); }
  console.log(`${id}: sat up and said so after ${T.toFixed(1)} s, deepest joint ${(deep * 100).toFixed(1)} cm under ground, closest to trunk axis ${hug.toFixed(2)} m, slid to z=${p[2].toFixed(1)}`); assert(deep < .06); assert(hug > tree.r - .08); assert(T < 6);
  const J = (a, b) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]); assert(Math.abs(J(0, 10) - .44) < .03 && Math.abs(J(2, 6) - .30) < .03, 'bones stretched');
  clips.coast(st, .1); rig.object.position.set(50, 5, 50); rig.object.updateMatrixWorld(true); rider.endRagdoll(); for (let i = 0; i < 30; i++) rider.update(1 / 60, st, rig); assert(rider.blend === 0 && rider.contactError() < 1e-4);
  const t0 = performance.now(); for (let i = 0; i < 3000; i++) rider.update(1 / 60, st, rig); console.log(`${id}: update ${((performance.now() - t0) / 3000 * 1000).toFixed(0)} us`);
}
console.table(rows);
