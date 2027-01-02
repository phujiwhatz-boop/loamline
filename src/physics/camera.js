// Cameras for riding. The chase camera is the game: it hangs behind where the bike is GOING, not where it points,
// so flips and spins happen in front of a steady view. Everything is exponential smoothing on a few scalars
// (frame-rate independent), then a hard guarantee that neither the lens nor the line of sight is underground.
import { Vector3, Quaternion, Matrix4 } from 'three';
import { clamp, lerp, damp, smoothstep } from '../core/rng.js';

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const Y180 = new Quaternion(0, 1, 0, 0);            // rider's head looks along +Z, a camera looks along -Z
const FP_TILT = new Quaternion(-Math.sin(0.19), 0, 0, Math.cos(0.19)); // look a little down the trail: bars and hands stay in the bottom of the frame

export function createCameraRig(camera, world) {
  const eye = new Vector3(), look = new Vector3(), up = new Vector3(), v3 = new Vector3(), m4 = new Matrix4(), q = new Quaternion(), tp = {}, focus = new Vector3();
  const head = { m: new Matrix4(), has: false, q: new Quaternion(), y: 0, init: false };
  const params = { shake: 1, fovKick: 1, bank: 1 };                       // lets a "reduced motion" option turn things down
  const c = { yaw: 0, slope: 0, y: 0, dist: 3.2, lift: 0, roll: 0, fov: 66, dip: 0, dipV: 0, trauma: 0, t: 0, air: 0, wasAir: 0, vy: 0, turn: 0, ready: false, sp: 0, mode: '', crash: 0, side: 0 };
  const shot = { t: 99, life: 0, n: 0, x: 0, y: 0, z: 0 };
  const orbit = { yaw: 0.7, pitch: 0.15, dist: 4.5, fov: 45, lift: 0.85 };

  const setFov = f => { if (Math.abs(camera.fov - f) > 0.02) { camera.fov = f; camera.updateProjectionMatrix(); } };
  const bikeYaw = st => { const k = st.quat; return Math.atan2(2 * (k.x * k.z + k.w * k.y), 1 - 2 * (k.x * k.x + k.y * k.y)); };
  const noise = (t, s) => Math.sin(t * 1.0 + s) * 0.5 + Math.sin(t * 2.17 + s * 1.7) * 0.3 + Math.sin(t * 3.91 + s * 2.3) * 0.2;

  /** Lowest eye height at which the lens clears the ground and sees the focus point. */
  function clearance(x, z, fx, fy, fz, margin) {
    let need = world.heightAt(x, z) + margin;
    // A little either side as well: berm walls are steep enough to poke through the corner of the frame.
    need = Math.max(need, world.heightAt(x + 0.45, z) + margin * 0.8, world.heightAt(x - 0.45, z) + margin * 0.8, world.heightAt(x, z + 0.45) + margin * 0.8, world.heightAt(x, z - 0.45) + margin * 0.8);
    for (let i = 1; i <= 4; i++) { const t = i / 5.5, g = world.heightAt(lerp(x, fx, t), lerp(z, fz, t)) + margin * 0.35 * (1 - t); need = Math.max(need, (g - fy * t) / (1 - t)); }
    return need;
  }
  function place(margin) { eye.y = Math.max(eye.y, world.heightAt(eye.x, eye.z) + margin); camera.position.copy(eye); }

  function snap(state) {
    c.ready = false; c.trauma = c.dip = c.dipV = c.lift = 0; head.init = false; shot.t = 99;
    update(1 / 60, state, c.mode === 'cinematic' || c.mode === 'orbit' || c.mode === 'firstperson' ? 'chase' : c.mode || 'chase', null);
  }

  function ragdollFocus(rider) {
    if (!rider) return false;
    if (rider.ragdollCenter) { const r = rider.ragdollCenter(focus); if (r && r !== focus && r.x !== undefined) focus.copy(r); return Number.isFinite(focus.x); }
    return false;
  }

  function chase(dt, st, far, rider) {
    const sp = Math.hypot(st.vel.x, st.vel.z), by = bikeYaw(st), airborne = !st.grounded;
    if (!c.ready) { c.yaw = sp > 1.5 ? Math.atan2(st.vel.x, st.vel.z) : by; c.y = st.pos.y; c.slope = 0; c.sp = sp; c.roll = 0; c.air = 0; c.turn = 0; c.crash = 0; }
    c.sp = damp(c.sp, sp, 4, dt);
    // Heading: the direction of travel, falling back to the bike at walking pace.
    let want = by; if (st.crashed) want = c.yaw; else if (sp > 1) want = sp > 3 ? Math.atan2(st.vel.x, st.vel.z) : by + wrap(Math.atan2(st.vel.x, st.vel.z) - by) * (sp - 1) / 2;
    const e0 = wrap(want - c.yaw);
    // Look into the corner: from the bike's own turn rate, and from where the trail goes next.
    let ant = 0;
    if (!st.crashed && !airborne && st.speed > 2.5) ant += clamp(st.angVel.y * 0.16, -0.22, 0.22);
    if (st.trailId >= 0 && !st.crashed && world.trailPoint && sp > 3) {
      world.trailPoint(st.trailId, st.trailS + 3 + sp * 0.75, tp);
      const e = wrap(Math.atan2(tp.x - st.pos.x, tp.z - st.pos.z) - want); if (Math.abs(e) < 1.3) ant += clamp(e * 0.3, -0.22, 0.22);
    }
    c.turn = damp(c.turn, ant, 3.2, dt);
    c.yaw = c.ready ? c.yaw + clamp(wrap(e0 + c.turn * 0.55) * (1 - Math.exp(-(airborne ? 3.6 : 6.5) * dt)), -3.2 * dt, 3.2 * dt) : want;

    // Terrain slope along travel: the arm lies with the hill, so on steeps you look down the trail and not at dirt.
    const dx = Math.sin(c.yaw), dz = Math.cos(c.yaw);
    const sl = Math.atan2(world.heightAt(st.pos.x + dx * 5, st.pos.z + dz * 5) - world.heightAt(st.pos.x - dx * 3, st.pos.z - dz * 3), 8);
    c.slope = c.ready ? damp(c.slope, clamp(sl, -0.85, 0.6), airborne ? 1.2 : 2.6, dt) : clamp(sl, -0.85, 0.6);
    c.air = damp(c.air, airborne ? smoothstep(0.25, 0.9, st.airTime) : 0, airborne ? 2.5 : 4, dt);
    const speedy = smoothstep(3, 18, c.sp), dist = (far ? 5.6 : 3.15) + speedy * (far ? 0.9 : 0.35) + c.air * 1.1, hgt = (far ? 2.15 : 1.34) + c.air * 0.25;
    c.dist = c.ready ? damp(c.dist, dist, 4, dt) : dist;

    // Vertical: roots and suspension chatter are filtered, real drops are not allowed to run away from the rider.
    c.y = c.ready ? damp(c.y, st.pos.y, airborne ? 14 : 11, dt) : st.pos.y; c.y = clamp(c.y, st.pos.y - 0.55, st.pos.y + 0.55);
    if (st.crashed && ragdollFocus(rider)) { c.crash = damp(c.crash, 1, 4, dt); } else c.crash = st.crashed ? c.crash : 0;
    const fx = lerp(st.pos.x, focus.x, c.crash), fz = lerp(st.pos.z, focus.z, c.crash), fy = lerp(c.y, focus.y - 0.6, c.crash);

    // Landing: the arm gives a little, like knees.
    if (c.wasAir > 0.3 && !airborne) { const hit = clamp((-c.vy - 2) / 9, 0, 1); c.dipV -= 0.6 + hit * 1.9; c.trauma = Math.min(1, c.trauma + hit * 0.5); }
    c.wasAir = airborne ? st.airTime : 0; c.vy = st.vel.y;
    c.dipV += (-c.dip * 110 - c.dipV * 15) * dt; c.dip = clamp(c.dip + c.dipV * dt, -0.32, 0.15);

    const cs = Math.cos(c.slope * 0.72), ss = Math.sin(c.slope * 0.72);
    eye.set(fx - dx * c.dist * cs, fy + hgt - c.dist * ss * 0.92 + c.dip, fz - dz * c.dist * cs);
    const ly = fy + 0.92 + c.dip * 0.5;
    const need = clearance(eye.x, eye.z, fx, ly, fz, 0.42), raise = Math.max(0, need - eye.y);
    c.lift = c.ready ? (raise > c.lift ? damp(c.lift, raise, 16, dt) : damp(c.lift, raise, 2.2, dt)) : raise; eye.y += c.lift;

    const ahead = (far ? 2.2 : 1.7) + c.sp * 0.10, tY = c.yaw + c.turn * 0.75;
    look.set(fx + Math.sin(tY) * ahead * cs * (1 - c.crash), ly + ss * ahead * 0.85, fz + Math.cos(tY) * ahead * cs * (1 - c.crash));
    if (c.air > 0.01) look.y = lerp(look.y, st.pos.y + 0.85, c.air * 0.6);

    const roll = st.grounded && !st.crashed ? clamp(st.lean, -1.1, 1.1) * 0.25 * params.bank * smoothstep(3, 8, sp) : 0;
    c.roll = c.ready ? damp(c.roll, roll, 5, dt) : roll;
    // Shake is squared trauma plus a whisper of trail buzz at speed: felt, not seen.
    c.trauma = Math.max(0, c.trauma - dt * 1.9); if (st.crashed && c.wasCrash === false) c.trauma = 0.35; c.wasCrash = st.crashed;
    c.t += dt * 16; const sh = params.shake * (c.trauma * c.trauma * 0.05 + (st.grounded && !st.crashed ? 0.0016 * speedy * (0.5 + (st.rough || 0)) : 0) + (st.wobble || 0) * 0.004 + (st.grounded && !st.crashed ? (st.chop || 0) * 0.0075 : 0));
    place(0.3);
    up.set(0, 1, 0); m4.lookAt(eye, look, up); camera.quaternion.setFromRotationMatrix(m4);
    camera.rotateZ(c.roll + noise(c.t, 1) * sh * 0.8); camera.rotateX(noise(c.t, 5) * sh); camera.rotateY(noise(c.t, 9) * sh);
    const fov = lerp(62, 80, smoothstep(4, 19, c.sp) * params.fovKick) - (far ? 6 : 0); c.fov = c.ready ? damp(c.fov, fov, 3, dt) : fov; setFov(c.fov);
    c.ready = true;
  }

  function firstPerson(dt, st) {
    if (!head.has) return chase(dt, st, false, null);
    v3.setFromMatrixPosition(head.m); q.setFromRotationMatrix(head.m).multiply(Y180);
    // The rider's head whips round to look far into a turn. That reads well from behind and is awful from inside the helmet, so here the view
    // is its own steady thing: it follows the bike's nose, drifts a little into the turn and keeps the horizon calm.
    f3.set(0, 0, -1).applyQuaternion(q); const tr = st.trick, trick = !st.grounded && tr && (Math.abs(tr.flip || 0) > 0.25 || Math.abs(tr.spin || 0) > 0.25) ? 1 : 0;
    const nose = bikeYaw(st), rel = wrap(Math.atan2(f3.x, f3.z) - nose), pitch = Math.asin(clamp(f3.y, -1, 1)), roll = Math.asin(clamp(v1b.set(1, 0, 0).applyQuaternion(q).y, -1, 1)) * 0.3;
    if (!head.init) { head.q.copy(q); head.y = v3.y - st.pos.y; head.yaw = nose; head.rate = head.rel = 0; head.pitch = pitch; head.roll = roll; head.free = trick; head.init = true; }
    head.free = damp(head.free, trick, trick ? 8 : 5, dt); head.rel = damp(head.rel, clamp(rel * 0.3, -0.14, 0.14), 2.5, dt); head.pitch = damp(head.pitch, clamp(pitch, -0.9, 0.9), 7, dt); head.roll = damp(head.roll, roll, 6, dt);
    { const w = 11, k = Math.exp(-w * dt), e = wrap(head.yaw - nose), c = (head.rate + w * e) * dt; head.rate = (head.rate - w * c) * k; head.yaw = wrap(nose + (e + c) * k); }       // critically damped: no jerk when a key goes down
    head.q.slerp(q, 1 - Math.exp(-22 * dt)); head.y = damp(head.y, v3.y - st.pos.y, st.grounded ? 9 : 25, dt);
    q.setFromAxisAngle(yAxis, head.yaw + head.rel + Math.PI).multiply(tmpQ.setFromAxisAngle(xAxis, head.pitch)).multiply(tmpQ.setFromAxisAngle(zAxis, head.roll));
    if (head.free > 0.005) q.slerp(head.q, head.free);
    eye.set(v3.x, st.pos.y + head.y, v3.z); place(0.25); camera.quaternion.copy(q).multiply(FP_TILT);
    setFov(damp(camera.fov, lerp(82, 94, smoothstep(4, 19, st.speed) * params.fovKick), 4, dt)); c.ready = false;
  }
  const tmpQ = new Quaternion(), zAxis = new Vector3(0, 0, 1), yAxis = new Vector3(0, 1, 0), xAxis = new Vector3(1, 0, 0), f3 = new Vector3(), v1b = new Vector3();

  // Trackside: stand somewhere good, let the rider come through, cut.
  function cinematic(dt, st) {
    shot.t += dt; const d = Math.hypot(st.pos.x - shot.x, st.pos.z - shot.z), hidden = shot.t > 0.6 && clearance(shot.x, shot.z, st.pos.x, st.pos.y + 0.9, st.pos.z, 0.2) > shot.y + 0.4;
    if (shot.t > shot.life || (shot.t > 1.2 && (d > 55 || hidden))) {
      let ok = false;
      for (let k = 0; k < 6 && !ok; k++) {
        shot.n++; const side = shot.n % 2 ? 1 : -1, off = 2.0 + (shot.n * 0.618 % 1) * 2.6, ahead = 7 + st.speed * (1.1 + (shot.n * 0.38 % 1));
        let x, z; if (st.trailId >= 0) { world.trailPoint(st.trailId, st.trailS + ahead, tp); const o = side * ((tp.width || 2) * 0.5 + off); x = tp.x + tp.tz * o; z = tp.z - tp.tx * o; }
        else { const y = st.speed > 1 ? Math.atan2(st.vel.x, st.vel.z) : bikeYaw(st); x = st.pos.x + Math.sin(y) * ahead + Math.cos(y) * side * off; z = st.pos.z + Math.cos(y) * ahead - Math.sin(y) * side * off; }
        shot.x = x; shot.z = z; shot.y = world.heightAt(x, z) + 0.45 + (shot.n * 0.77 % 1) * 1.7;
        ok = clearance(x, z, st.pos.x, st.pos.y + 0.9, st.pos.z, 0.2) < shot.y + 0.1;
      }
      shot.t = 0; shot.life = 3.2 + (shot.n * 0.53 % 1) * 2.5; look.copy(st.pos).setY(st.pos.y + 0.9);
    }
    look.x = damp(look.x, st.pos.x + st.vel.x * 0.08, 10, dt); look.y = damp(look.y, st.pos.y + 0.9, 10, dt); look.z = damp(look.z, st.pos.z + st.vel.z * 0.08, 10, dt);
    eye.set(shot.x, shot.y, shot.z); place(0.3); camera.up.set(0, 1, 0); camera.lookAt(look);
    const dist = eye.distanceTo(look); setFov(clamp(2 * Math.atan(1.9 / Math.max(2, dist)) * 180 / Math.PI + 10, 22, 62)); c.ready = false;
  }

  function orbiting(dt, st) {
    orbit.pitch = clamp(orbit.pitch, -0.3, 1.45); orbit.dist = clamp(orbit.dist, 1.2, 40); const k = Math.cos(orbit.pitch) * orbit.dist;
    look.copy(st.pos); look.y += orbit.lift; eye.set(look.x + Math.sin(orbit.yaw) * k, look.y + Math.sin(orbit.pitch) * orbit.dist, look.z + Math.cos(orbit.yaw) * k);
    place(0.25); camera.up.set(0, 1, 0); camera.lookAt(look); setFov(orbit.fov); c.ready = false;
  }

  /** dt real seconds; state = sim.state; mode; rider only while its ragdoll is running. */
  function update(dt, state, mode = 'chase', rider = null) {
    dt = clamp(dt, 0.0001, 0.05);
    if (mode !== c.mode) { if (mode === 'cinematic') shot.t = 99; if (mode === 'firstperson') head.init = false; if ((mode === 'chase' || mode === 'far') && c.mode !== 'chase' && c.mode !== 'far') c.ready = false; c.mode = mode; }
    if (mode === 'firstperson' && !state.crashed) firstPerson(dt, state);
    else if (mode === 'cinematic') cinematic(dt, state);
    else if (mode === 'orbit') orbiting(dt, state);
    else chase(dt, state, mode === 'far', rider);
  }
  return { update, snap, setHead(m) { head.m.copy(m); head.has = true; }, orbit, params, shake(v) { c.trauma = Math.min(1, c.trauma + v); }, cut() { shot.t = 99; } };
}
