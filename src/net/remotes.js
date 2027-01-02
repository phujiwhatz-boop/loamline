// Draws everyone who is not you: friends from the network (played back a little late, so motion is smooth) and computer riders simulated here.
import * as THREE from 'three';
import { loadBike } from '../bike/bikeRig.js';
import { createRider } from '../rider/rider.js';
import { BIKES } from '../bike/specs.js';
import { unpack } from './lobby.js';
import { place, steerOf } from '../bike/place.js';

const DELAY = 130, FAR = 420, TAG = 160;
const blank = () => ({ pos: new THREE.Vector3(0, -500, 0), quat: new THREE.Quaternion(), q2: new THREE.Quaternion(), vel: new THREE.Vector3(), angVel: new THREE.Vector3(), speed: 0, steer: 0, lean: 0, crank: 0, grounded: true, airTime: 0, landIn: -1, pedaling: false, crashed: false, footDown: false, foot: 0, manual: 0, brakeF: 0, brakeR: 0,
  wheels: [0, 1].map(() => ({ compression: 0, spin: 0 })), rider: { crouch: 0.1, fore: 0, side: 0, load: 1, look: 0 }, trick: { active: false, flip: 0, spin: 0, whip: 0, table: 0, style: null } });

export function createRemotes({ scene, R, world, camera, root }) {
  const all = new Map(), box = document.createElement('div'); box.className = 'tags'; root.append(box); const v = new THREE.Vector3();
  function remove(id) {
    const e = all.get(id); if (!e) return; all.delete(id); e.dead = true; e.tag.remove(); if (!e.rig) return;
    scene.remove(e.rig.object, e.rider.object); [...e.rig.dynamicMeshes, ...e.rider.dynamicMeshes].forEach(m => R.removeDynamic?.(m));
  }
  /** look: {bike, ...} as made by the workshop. source: () => live sim state, for riders simulated in this browser. */
  function add(id, name, look, source = null) {
    remove(id); const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = name; box.append(tag);
    const e = { id, name, tag, source, st: source ? null : blank(), rig: null, rider: null, dead: false, seen: false, was: false, skip: 0 }; all.set(id, e);
    const bike = BIKES[look?.bike] ? look.bike : 'kestrel', spec = BIKES[bike];
    (async () => {
      const rig = await loadBike(bike), rider = await createRider(rig, spec); if (e.dead) return;
      try { rig.setLook ? rig.setLook(look) : rig.setColor?.(look?.color | 0); rider.setOutfit?.(Math.max(0, Math.min(2, look?.outfit | 0))); } catch (err) { console.warn('look ignored', err); }
      e.rig = rig; e.rider = rider; e.spec = spec; rig.object.visible = rider.object.visible = false; scene.add(rig.object, rider.object); [...rig.dynamicMeshes, ...rider.dynamicMeshes].forEach(m => R.addDynamic(m));
    })().catch(err => console.warn('rider did not load', err));
    return e;
  }
  function play(e, buf, now) {
    if (!buf?.length) return null; const t = now - DELAY; let i = buf.length - 1; while (i > 0 && buf[i].t > t) i--;
    const a = buf[i], b = buf[Math.min(buf.length - 1, i + 1)]; if (now - buf[buf.length - 1].t > 4000) return null;
    unpack(a.s, b.s, a === b ? 1 : Math.min(1, Math.max(0, (t - a.t) / Math.max(1, b.t - a.t))), e.st);
    if (a === b && t > a.t) { const dt = Math.min(0.25, (t - a.t) / 1000); e.st.pos.addScaledVector(e.st.vel, dt); }      // a late packet: coast
    return e.st;
  }
  return {
    all, add, remove, clear() { for (const id of [...all.keys()]) remove(id); },
    stateOf(id) { const e = all.get(id); return e ? (e.source ? e.source() : e.st) : null; },
    update(dt, buffers, hideTags) {
      const now = performance.now(), W = innerWidth, H = innerHeight;
      for (const e of all.values()) {
        const st = e.source ? e.source() : play(e, buffers?.[e.id]?.buf, now); if (!e.rig) { e.tag.hidden = true; continue; }
        const d = st ? st.pos.distanceTo(camera.position) : 1e9, show = d < FAR && d > 1.25; if (e.rig.object.visible !== show) { e.rig.object.visible = e.rider.object.visible = show; }
        if (show) {
          const { rig, rider } = e, w = st.wheels; place(rig, rider, st);
          if (!e.source) { const c = Math.cos(0), f = (st.vel.x * 2 * (st.quat.x * st.quat.z + st.quat.w * st.quat.y) + st.vel.z * (1 - 2 * (st.quat.x ** 2 + st.quat.y ** 2))) * c; w[0].spin += f / e.spec.rF * dt; w[1].spin += f / e.spec.rR * dt; }
          rig.pose({ steer: steerOf(st), forkComp: w[0].compression, rearComp: w[1].compression, wheelF: w[0].spin, wheelR: w[1].spin, crank: st.crank }); rig.object.updateMatrixWorld(true);
          if (st.crashed && !e.was) rider.startRagdoll(st.vel, st.angVel, world); if (!st.crashed && e.was) rider.endRagdoll(); e.was = st.crashed;
          e.skip += dt; if (d < 70 || e.skip > 0.06) { if (st.crashed) rider.updateRagdoll(e.skip); else rider.update(e.skip, st, rig); e.skip = 0; }
          else { rider.object.position.copy(rig.object.position); rider.object.quaternion.copy(rig.object.quaternion); }
        }
        let on = show && d < TAG && d > 1 && !hideTags; if (on) { v.copy(st.pos); v.y += 2.1; v.project(camera); on = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.1; }
        if (e.tag.hidden === on) e.tag.hidden = !on; if (on) { e.tag.style.transform = `translate(${((v.x * 0.5 + 0.5) * W).toFixed(1)}px,${((0.5 - v.y * 0.5) * H).toFixed(1)}px) translate(-50%,-100%)`; e.tag.style.opacity = Math.min(1, (TAG - d) / 60).toFixed(2); }
      }
    },
  };
}
