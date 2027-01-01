// Cameras that are not for riding: trackside shots behind the title, the turntable in the bike shop, photo mode.
import * as THREE from 'three';
import { clamp, damp } from '../core/rng.js';

export function createCameras({ camera, world, cut }) {
  const p = new THREE.Vector3(), look = new THREE.Vector3(), tp = {}, target = new THREE.Vector3();
  const floor = (x, y, z, m) => Math.max(y, world.heightAt(x, z) + m);

  // --- title: stand beside the trail ahead of the rider, let them come through, then cut to the next spot.
  const at = { shot: 0, t: 99, x: 0, y: 0, z: 0, life: 0 };
  function attract(dt, st) {
    at.t += dt;
    const dx = st.pos.x - at.x, dz = st.pos.z - at.z, d = Math.hypot(dx, dz);
    const moving = st.speed > 2;
    if (at.t > at.life || (at.t > 1.5 && d > 60)) {
      at.t = 0; at.shot++; at.life = moving ? 6.5 : 14;
      const near = world.nearestTrail(st.pos.x, st.pos.z), side = at.shot % 2 ? 1 : -1;
      if (near) {
        const ahead = moving ? 14 + st.speed * 1.9 : 7; world.trailPoint(near.id, near.s + ahead, tp);
        const off = side * ((tp.width || 2) * 0.5 + (moving ? 1.7 + (at.shot % 3) * 0.8 : 2.4));
        at.x = tp.x + tp.tz * off; at.z = tp.z - tp.tx * off; at.y = floor(at.x, -1e9, at.z, 0.55 + (at.shot % 3) * 0.75);
      } else { at.x = st.pos.x + 5; at.z = st.pos.z + 6; at.y = floor(at.x, -1e9, at.z, 1.4); }
      target.copy(st.pos); cut?.();
    }
    target.x = damp(target.x, st.pos.x, 7, dt); target.y = damp(target.y, st.pos.y, 7, dt); target.z = damp(target.z, st.pos.z, 7, dt);
    const drift = at.t * 0.12;
    camera.position.set(at.x + drift, floor(at.x + drift, at.y, at.z, 0.4), at.z);
    // Sit the rider right of centre: the menu lives on the left.
    look.copy(target); look.y += 0.9; aim(look, 0.16); setFov(clamp(52 - d * 0.5, 26, 50));
  }
  function aim(at3, shift) {
    camera.up.set(0, 1, 0); camera.lookAt(at3);
    if (shift) camera.rotateY(shift * camera.fov / 50 * Math.min(1.2, camera.aspect / 1.78));
  }
  function setFov(f) { if (Math.abs(camera.fov - f) > 0.01) { camera.fov = f; camera.updateProjectionMatrix(); } }

  // --- you looked away: time stops and the camera strolls round the rider, one slow shot after another
  const idle = { shot: -1, t: 99, a0: 0 };
  const SHOTS = [[3.1, 0.75, 34, 0.10, 0.55], [7.5, 2.6, 40, -0.07, 2.2], [2.3, 0.35, 46, 0.13, -0.5], [5.2, 1.2, 24, 0.06, 3.6], [11, 5.5, 34, -0.05, 4.6]];   // distance, height, lens, turn rate, bearing
  function idleShot(dt, st, reduced, shift = 0.05) {
    idle.t += dt; const fwd = Math.hypot(st.vel.x, st.vel.z) > 1 ? Math.atan2(st.vel.x, st.vel.z) : Math.atan2(2 * (st.quat.w * st.quat.y + st.quat.x * st.quat.z), 1 - 2 * (st.quat.y ** 2 + st.quat.x ** 2));
    if (idle.t > 7) { idle.t = 0; idle.shot++; cut?.(); }
    const S = SHOTS[idle.shot % SHOTS.length], a = fwd + S[4] + (reduced ? 0 : idle.t * S[3]), d = S[0] * (1 - 0.012 * idle.t); p.set(st.pos.x + Math.sin(a) * d, st.pos.y + S[1], st.pos.z + Math.cos(a) * d); p.y = floor(p.x, p.y, p.z, 0.35);
    camera.position.copy(p); look.copy(st.pos); look.y += 0.85; aim(look, shift); setFov(S[2]);
  }
  const idleStart = () => { idle.t = 99; };

  // --- bike shop: slow three-quarter turntable round the parked bike
  const shop = { a: 0.9 };
  function garage(dt, st, reduced) {
    shop.a += dt * (reduced ? 0 : 0.16);
    const yaw = Math.atan2(2 * (st.quat.w * st.quat.y + st.quat.x * st.quat.z), 1 - 2 * (st.quat.y ** 2 + st.quat.x ** 2)), a = yaw + Math.PI / 2 + Math.sin(shop.a) * 0.75;
    p.set(st.pos.x + Math.sin(a) * 3.5, st.pos.y + 1.15, st.pos.z + Math.cos(a) * 3.5); p.y = floor(p.x, p.y, p.z, 0.5);
    camera.position.copy(p); look.copy(st.pos); look.y += 0.72; aim(look, 0.24); setFov(42);
  }

  // --- photo mode: free orbit, mouse / touch / arrows
  const ph = { yaw: 0, pitch: 0.15, dist: 5, fov: 45, lift: 0.8, roll: 0 };
  function photo(dt, st) {
    ph.pitch = clamp(ph.pitch, -0.35, 1.45); ph.dist = clamp(ph.dist, 1.2, 40); ph.fov = clamp(ph.fov, 15, 95);
    const c = Math.cos(ph.pitch); look.copy(st.pos); look.y += ph.lift;
    p.set(look.x + Math.sin(ph.yaw) * c * ph.dist, look.y + Math.sin(ph.pitch) * ph.dist, look.z + Math.cos(ph.yaw) * c * ph.dist); p.y = floor(p.x, p.y, p.z, 0.25);
    camera.position.copy(p); aim(look, 0); if (ph.roll) camera.rotateZ(ph.roll); setFov(ph.fov);
  }
  function startPhoto(st) { const d = camera.position.clone().sub(st.pos); ph.yaw = Math.atan2(d.x, d.z); ph.dist = clamp(d.length(), 2.5, 7); ph.pitch = clamp(Math.asin(clamp((d.y - 0.8) / Math.max(1, d.length()), -1, 1)), -0.1, 0.8); ph.fov = 45; ph.lift = 0.8; ph.roll = 0; }
  return { idleShot, idleStart, attract, garage, photo, startPhoto, ph, setFov, cut() { at.t = 99; } };
}
