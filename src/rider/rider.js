/*
 * Procedural rider. Everything is solved in bike space (forward +Z, up +Y, left +X) and the rest pose of the model *is* the attack
 * position, so "do nothing" already looks like a rider. Per frame:
 *   1. read sim.state -> targets for hips, chest line, head (springs give them weight)
 *   2. relax hips + chest against each other and against arm / leg reach, so hands and feet never leave the bike
 *   3. two-bone IK for the limbs, short FK chain for the spine
 * Bones are flattened under rider.object and written as matrices: bone = driver * K, with K = restDriver^-1 * restBone.
 */
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGLB, loadTexture } from '../core/assets.js';
import { solveTwoBone, limbFrame, keepInReach, spring, MAX_REACH } from './ik.js';
import { createRagdoll, P } from './ragdoll.js';

const V3 = THREE.Vector3, Q4 = THREE.Quaternion, M4 = THREE.Matrix4;
const clamp = (x, a, b) => x < a ? a : x > b ? b : x, lerp = (a, b, t) => a + (b - a) * t, sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const X = new V3(1, 0, 0), Y = new V3(0, 1, 0), Z = new V3(0, 0, 1), SIDES = ['l', 'r'];
const PEDAL_OUT = 0.068, SOLE = 0.011;                 // platform centre outboard of the crank face; pin height above the spindle
const UPPER = 0.30, FORE = 0.265, THIGH = 0.44, SHIN = 0.43, ARM = UPPER + FORE, LEG = THIGH + SHIN, REST_ROLL = 22 * Math.PI / 180;
const OUTFIT_PARTS = ['jersey', 'pants', 'helmet'];

let matlib; const materialLib = () => matlib ??= import('../render/materials.js').catch(() => ({}));

/** Cloth gets sheen, skin gets scattering, and all of it goes through the renderer's shadow / fog patch when that module exists. */
function upgradeMaterials(meshes, lib) {
  const done = new Map();
  for (const m of meshes) {
    let mat = m.material; if (done.has(mat)) { m.material = done.get(mat); continue; }
    const n = mat.name, src = mat; if (mat.roughnessMap && !mat.aoMap) { mat.aoMap = mat.roughnessMap; mat.aoMapIntensity = 0.9; }
    for (const t of [mat.map, mat.normalMap, mat.roughnessMap]) if (t) t.anisotropy = 8;
    const std = { name: n, map: mat.map, normalMap: mat.normalMap, normalScale: mat.normalScale.clone(), roughnessMap: mat.roughnessMap, aoMap: mat.aoMap, aoMapIntensity: 0.9, side: mat.side, roughness: 1, metalness: 0 };
    if (lib.skinClothMaterial && (n === 'jersey' || n === 'pants')) mat = lib.skinClothMaterial({ kind: 'cloth', sheen: n === 'jersey' ? 0.35 : 0.2, ...std });
    else if (lib.skinClothMaterial && n === 'skin') mat = lib.skinClothMaterial({ kind: 'cloth', sheen: 0.15, ...std, map: null, color: 0x23282a });            // a dark neck gaiter and balaclava: no bare throat between collar and helmet
    else if (lib.patchStandard) lib.patchStandard(mat);
    if (n === 'goggle_lens') mat.envMapIntensity = 1.4;
    done.set(src, mat); m.material = mat;
  }
}

/** opts.plain skips the renderer's material patch, for pages that run without createRenderer(). */
const HD = new THREE.Vector3(), HEAD_S = new THREE.Matrix4().makeScale(0.93, 0.93, 0.93);
const ATT_HIP_Y = 0.165, ATT_HIP_Z = 0.085, ATT_CHEST_Y = 0.07, ATT_CHEST_Z = 0.07;   // metres from the modelled pose
export async function createRider(rig, spec, opts = {}) {
  const [glb, lib] = await Promise.all([loadGLB('rider.glb'), opts.plain ? {} : materialLib()]);
  return new Rider(cloneSkinned(glb.scene), lib, rig, spec);
}

export class Rider {
  constructor(scene, lib, rig, spec) {
    this.spec = spec; this.object = new THREE.Group(); this.object.name = 'rider'; this.dynamicMeshes = []; this.headMeshes = []; this.outfit = 0; this.outfits = [null];
    let rest, skel; const meshes = [];
    scene.traverse(o => { if (o.userData.rest) rest = JSON.parse(o.userData.rest); if (o.isSkinnedMesh) { meshes.push(o); skel ??= o.skeleton; } });
    for (const m of meshes) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; m.removeFromParent(); m.position.set(0, 0, 0); m.quaternion.identity(); m.scale.set(1, 1, 1); this.object.add(m); this.dynamicMeshes.push(m); if (['helmet', 'goggle_lens', 'skin'].includes(m.material.name)) this.headMeshes.push(m); }
    upgradeMaterials(meshes, lib); this.parts = Object.fromEntries(meshes.map(m => [m.material.name, m])); this.outfits[0] = Object.fromEntries(OUTFIT_PARTS.map(k => [k, this.parts[k]?.material.map]));
    // First person: draw nothing, but let the shadow pass still see the helmet.
    for (const m of this.headMeshes) { m.onBeforeShadow = () => { if (this.headHidden) m.geometry.drawRange.count = Infinity; }; m.onAfterShadow = () => { if (this.headHidden) m.geometry.drawRange.count = 0; }; m.geometry = this.headGeometry(m.geometry); }

    // ---- rest frames ----
    const J = this.J = {}; for (const k in rest.J) { const a = rest.J[k]; J[k] = new V3(...a); }
    this.H0 = new V3(0, J.thigh.y, J.thigh.z); this.C0 = new V3(0, J.upper_arm.y, J.upper_arm.z); this.torso = this.H0.distanceTo(this.C0); this.axis0 = this.C0.clone().sub(this.H0).normalize();
    this.shX = J.upper_arm.x; this.hipX = J.thigh.x; this.eye0 = new V3(0, 0.055, 0.085);
    const basis = (a, mir) => { const m = new M4().makeBasis(new V3(...a.slice(3, 6)), new V3(...a.slice(6, 9)), new V3(...a.slice(9, 12))).setPosition(...a.slice(0, 3)); if (mir) { const s = new M4().makeScale(-1, 1, 1); m.premultiply(s).multiply(s); } return m; };
    this.bones = {}; skel.bones.forEach((b, i) => { b.removeFromParent(); this.object.add(b); b.matrixAutoUpdate = false; this.bones[b.name] = { bone: b, M0: skel.boneInverses[i].clone().invert(), K: new M4(), D: new M4() }; });
    const setK = (n, D) => { const b = this.bones[n]; b.K.copy(D).invert().multiply(b.M0); };
    for (const n of ['hips', 'spine1', 'spine2', 'chest', 'neck', 'head']) setK(n, new M4().setPosition(J[n]));
    const f = new M4(), mir = v => new V3(-v.x, v.y, v.z); this.gripR0 = {}; this.arm = {}; this.leg = {}; this.legPole0 = new V3(...rest.KN); this.armPole0 = new V3(...rest.EB).negate();
    for (const s of SIDES) {
      const m = s === 'r' ? mir : v => v.clone(), S = m(J.upper_arm), E = m(J.forearm), W = m(J.hand), H = m(J.thigh), K = m(J.shin), A = m(J.foot), ep = m(this.armPole0), kp = m(this.legPole0);
      setK('clavicle_' + s, new M4().setPosition(m(J.clavicle))); limbFrame(f.elements, S, E, ep); setK('upper_arm_' + s, f); limbFrame(f.elements, E, W, ep); setK('forearm_' + s, f);
      const G = basis(rest.grip, s === 'r'), Pd = basis(rest.pedal, s === 'r'), handInFore = f.clone().invert().multiply(G); setK('hand_' + s, G);
      for (const n of ['fingers', 'index']) { const o = n === 'index' ? J.index_k : J.knuckle, loc = m(o).applyMatrix4(G.clone().invert()); setK(`${n}_${s}`, G.clone().multiply(new M4().setPosition(loc))); this.bones[`${n}_${s}`].loc = loc; }
      limbFrame(f.elements, H, K, kp); setK('thigh_' + s, f); limbFrame(f.elements, K, A, kp); setK('shin_' + s, f); const footInShin = f.clone().invert().multiply(Pd); setK('foot_' + s, Pd);
      const toe = m(J.toes).applyMatrix4(Pd.clone().invert()); setK('toes_' + s, Pd.clone().multiply(new M4().setPosition(toe))); this.bones['toes_' + s].loc = toe;
      const sg = s === 'l' ? 1 : -1;
      this.arm[s] = { sg, handInFore, wristLocal: W.clone().applyMatrix4(G.clone().multiply(new M4().makeRotationX(REST_ROLL).invert()).invert()), clavTo: S.clone().sub(m(J.clavicle)), clav: m(J.clavicle), restHand: W.clone().sub(S), roll: REST_ROLL, S: new V3(), E: E.clone(), W: new V3(), end: new V3(), pole: new V3(), G: new M4(), lock: 1 };
      this.leg[s] = { sg, footInShin, ankleLocal: A.clone().applyMatrix4(Pd.clone().invert()), yaw: Math.atan2(Pd.elements[8], Pd.elements[10]), H: new V3(), K: new V3(), A: new V3(), end: new V3(), pole: new V3(), F: new M4(), pitch: 0, lock: 1 };
    }
    // resting wrist roll reference: direction grip -> elbow measured around the bar
    this.rollRef = this.elbowAngle(this.arm.l, basis(rest.grip, false).multiply(new M4().makeRotationX(-REST_ROLL)));
    this.fit(rig, spec);

    // ---- live state ----
    const sp = () => ({ x: 0, v: 0 }); this.sp = { hx: sp(), hy: sp(), hz: sp(), cx: sp(), cy: sp(), cz: sp(), roll: sp(), yaw: sp(), tw: sp(), flex: sp(), look: sp(), nod: sp(), tilt: sp() };
    this.H = new V3(); this.C = new V3(); this.Qh = new Q4(); this.Qc = new Q4(); this.Qn = new Q4(); this.Qe = new Q4(); this.up = new V3(); this.acc = new V3(); this.pv = new V3(); this.lp = [0, 0]; this.air = 0; this.stand = 0; this.foot = 0; this.fresh = true; this.t = 0; this.sprint = 0;
    this.headHidden = false; this.rag = createRagdoll(); this.ragging = false; this.blend = 0; this.snapPos = []; this.snapQ = []; this.names = Object.keys(this.bones); for (const _ of this.names) { this.snapPos.push(new V3()); this.snapQ.push(new Q4()); }
    this.colliders = null; this.inv = new M4(); this.style = null; this.styleW = 0;
    this.update(1 / 60, IDLE, rig); this.fresh = true;
  }

  headGeometry(g) { const c = new THREE.BufferGeometry(); c.index = g.index; Object.assign(c.attributes, g.attributes); c.boundingSphere = g.boundingSphere; c.boundingBox = g.boundingBox; return c; }     // own drawRange, shared buffers

  /** Shift the neutral position to this bike's cockpit. */
  fit(rig, spec) {
    const g = spec.grips, bb = spec.bb, dgy = g.y - 1.05, dgz = g.z - 0.225, dby = bb[1] - 0.345, dbz = bb[2] + 0.185;
    this.Hn = this.H0.clone().add(T1.set(0, dby * 0.75 + dgy * 0.35, dbz * 0.7 + dgz * 0.3)); this.Cn = this.C0.clone().add(T1.set(0, dby * 0.4 + dgy * 0.6, dbz * 0.3 + dgz * 0.7)); this.minHip = spec.saddle[1] + 0.105; this.saddleZ = spec.saddle[2]; this.bb = new V3(...bb);
  }
  elbowAngle(a, G) { T4.copy(a.E).applyMatrix4(MA.copy(G).invert()); return Math.atan2(T4.y, -T4.z); }

  // =================================================================================================== riding pose
  update(dt, st, rig) {
    dt = Math.min(dt, 0.05); const o = this.object, src = this.frame || rig.object, S = this.sp, tr = st.trick || NONE, r = st.rider || NONE;
    o.position.copy(src.position); o.quaternion.copy(src.quaternion); o.updateMatrixWorld(true); if (this.ragging) this.endRagdoll();
    if (dt <= 0) return; this.t += dt;
    const inv = this.inv.copy(o.matrixWorld).invert(), qi = Q1.copy(o.quaternion).invert(), up = this.up.set(0, 1, 0).applyQuaternion(qi), fresh = this.fresh, damp = (a, b, k) => fresh ? b : b + (a - b) * Math.exp(-k * dt);

    // ---- reading the ride ----
    const air = st.grounded === false, speed = st.speed || 0; this.air = damp(this.air, air ? 1 : 0, 9);
    if (st.acc) T1.copy(st.acc); else T1.copy(st.vel).sub(this.pv).divideScalar(dt); this.pv.copy(st.vel); T1.applyQuaternion(qi).clampLength(0, 25); this.acc.lerp(T1, fresh ? 0 : 1 - Math.exp(-10 * dt));
    let chatter = 0; for (let i = 0; i < 2; i++) { const c = st.wheels[i].compression || 0; this.lp[i] = damp(this.lp[i], c, 12); chatter += c - this.lp[i]; }
    const c0 = clamp(r.crouch ?? 0.12, 0, 1), crouch = c0 - 0.12, ext = sm(0.12, 0.0, c0), side = r.side || 0, fore = r.fore || 0, load = clamp(r.load ?? 1, 0, 4), lean = st.lean || 0, steer = st.steer || 0;
    const land = air && st.landIn >= 0 ? sm(0.38, 0.1, st.landIn) : 0, tuck = air ? sm(0.12, 0.35, st.airTime || 0) * (1 - land) : 0, wh = (tr.whip || 0) / 1.15, tb = tr.table || 0;
    const rollOff = air ? wh * 0.72 + tb * 1.3 : 0, yawOff = air ? wh * 1.15 + tb * 0.38 : 0;             // how far the bike has been thrown from the flight path
    const flip = tr.flip || 0, fa = Math.abs(flip) % 6.2832, flipW = sm(0.25, 0.9, fa) * (1 - sm(4.9, 5.9, fa)), spin = tr.spin || 0, sa = Math.abs(spin) % 6.2832, spinW = sm(0.2, 0.7, sa) * (1 - sm(5.0, 6.0, sa));
    const manual = st.manual || 0, hard = air ? 0 : clamp(Math.abs(lean) - 0.12, 0, 1), pedal = st.pedaling && !air ? 1 : 0;
    this.sprint = damp(this.sprint, pedal * sm(8.5, 6.5, speed) * sm(0.02, 0.0, crouch), 5); const spin_ = damp(this.fastPedal || 0, pedal * (1 - sm(8.5, 6.5, speed)), 4); this.fastPedal = spin_;      // he never sits: the post is down. At speed he pedals standing, low and forward over the cranks
    const dab = st.foot || 0; this.footSide = Math.abs(dab) > 0.01 ? Math.sign(dab) : this.footSide || 1; this.foot = damp(this.foot, sm(0, 1, Math.abs(dab)), 16); this.stepPh = ((this.stepPh || 0) + speed * dt / 1.15) % 1;
    const sprint = this.sprint, foot = this.foot, cr = st.crank || 0, sway = Math.sin(cr);

    // ---- targets, bike space, relative to neutral ----
    // corners: the bike goes down, the body stays a little more upright, hips push to the outside and point into the turn
    const sep = air ? 0 : clamp(lean * 0.27, -0.25, 0.25), into = Math.sign(lean) * hard;
    let hx = -sep * 0.36 + side * 0.10 + sprint * sway * -0.035, hy = -crouch * (air ? 0.12 : 0.22) + ext * 0.075 + land * 0.05 - hard * 0.035, hz = fore * 0.11 - Math.max(0, crouch) * 0.10 - manual * 0.13;
    let cx = -sep * 0.22 + side * 0.05, cy = -crouch * 0.27 + ext * 0.085 + land * 0.05 - hard * 0.045 - clamp(load - 1, -1, 2) * 0.018, cz = fore * 0.075 - Math.max(0, crouch) * 0.015 - manual * 0.10 - land * 0.02;
    // attack position: standing tall on the pedals, hinged at the hips, chest down over the stem. Relaxes as the bike slows.
    const att = (1 - sprint) * (1 - foot) * (air ? 1 : 0.3 + 0.7 * sm(2.5, 7, speed)) * (1 - 0.6 * ext); hy += ATT_HIP_Y * att; hz += ATT_HIP_Z * att; cy += ATT_CHEST_Y * att; cz += ATT_CHEST_Z * att;
    hy -= tuck * 0.015; hz -= tuck * 0.035; cy -= tuck * 0.045;                                             // soak the bike up under the body mid-air
    hy -= flipW * 0.085; cy += flipW * 0.02 * Math.sign(flip); cz -= flipW * 0.05 * Math.sign(flip);
    hz -= clamp(this.acc.z, -9, 6) * 0.0045; cz -= clamp(this.acc.z, -9, 6) * 0.0035;                      // braking pushes the body at the bars
    hy = lerp(hy, 0.14, sprint); hz += sprint * 0.13; cy += sprint * 0.07; cz += sprint * 0.02;
    hy -= spin_ * 0.05; hz += spin_ * 0.02; hx += spin_ * sway * -0.018;
    if (foot > 0.01) { hx += 0.055 * foot * this.footSide; hy = lerp(hy, this.minHip + 0.05 - this.Hn.y, foot); hz = lerp(hz, 0.12, foot); cy = lerp(cy, 0.02, foot); cx += 0.02 * foot * this.footSide; }
    // thrown bike: undo most of the bike's roll and yaw about a point between bars and pedals, reach limits do the rest
    const a = rollOff * 0.62, b = yawOff * 0.55, ca = Math.cos(a), sa_ = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    if (air && (a || b)) { for (let i = 0; i < 2; i++) { const n = i ? this.Cn : this.Hn, dx = i ? cx : hx, dy = i ? cy : hy, dz = i ? cz : hz, x0 = dx, y0 = n.y + dy - 0.74, z0 = n.z + dz + 0.02, x1 = x0 * ca - y0 * sa_, y1 = x0 * sa_ + y0 * ca, x2 = x1 * cb - z0 * sb, z2 = x1 * sb + z0 * cb; if (i) { cx = x2; cy = y1 + 0.74 - n.y; cz = z2 - 0.02 - n.z; } else { hx = x2; hy = y1 + 0.74 - n.y; hz = z2 - 0.02 - n.z; } } }
    const twist = air ? -yawOff * 0.35 + spinW * 0.35 * Math.sign(spin) : steer * 0.30 + clamp((r.look || 0) * 0.32, -0.3, 0.3) + into * 0.12, roll = sep * 0.55 + a * 0.6 - sprint * sway * 0.03;

    if (fresh) { this.fresh = false; const init = { hx, hy, hz, cx, cy, cz, roll, yaw: into * 0.22 - b * 0.7, tw: twist, flex: 0, look: 0, nod: 0, tilt: 0 }; for (const k in init) { S[k].x = init[k]; S[k].v = 0; } }
    { const k = Math.min(1, dt * 60); S.cy.v -= chatter * 0.55 * k; S.nod.v += chatter * 0.8 * k; const c = air || st.crashed ? 0 : st.chop || 0; if (c > 0.02) { S.cy.v += c * k * 0.42 * (Math.sin(this.t * 67) + Math.sin(this.t * 43 + 1)); S.hy.v += c * k * 0.30 * Math.sin(this.t * 59 + 2); S.nod.v += c * k * 0.85 * Math.sin(this.t * 71); S.roll.v += c * k * 0.35 * Math.sin(this.t * 38 + 0.6); } }   /* per unit of time: paused or in slow motion the same bump must not be counted again every frame */                                                   // trail buzz comes up through the arms
    const H = this.H.set(this.Hn.x + spring(S.hx, hx, 12, 0.8, dt), this.Hn.y + spring(S.hy, hy, 17, 0.72, dt), this.Hn.z + spring(S.hz, hz, 13, 0.8, dt));
    const C = this.C.set(this.Cn.x + spring(S.cx, cx, 10, 0.75, dt), this.Cn.y + spring(S.cy, cy, 14, 0.62, dt), this.Cn.z + spring(S.cz, cz, 12, 0.75, dt));
    spring(S.roll, roll, 11, 0.8, dt); spring(S.yaw, into * 0.22 - b * 0.7 + steer * 0.1, 9, 0.85, dt); spring(S.tw, twist, 9, 0.8, dt); spring(S.flex, clamp(crouch * 0.5 + tuck * 0.12 + flipW * 0.10 * -Math.sign(flip) - ext * 0.12 - sprint * 0.1, -0.35, 0.45), 11, 0.8, dt);
    // hips never sink through the saddle; behind it they may drop towards the tyre
    const behind = sm(this.saddleZ - 0.10, this.saddleZ - 0.24, H.z), keep = this.minHip - behind * 0.10 - Math.abs(H.x) * 0.3, clear = keep + 0.13 * (1 - foot) * (1 - flipW) * (1 - behind), over = H.y - clear;
    if (over < 0.06) H.y = Math.max(keep, clear + 0.06 * Math.exp(Math.min(0, over - 0.06) / 0.06));      // and with daylight under him: big hits are soaked up by the legs, never by the seat

    // ---- contact points ----
    for (const s of SIDES) {
      const A = this.arm[s], G = A.G; rig.anchor('grip_' + s, G); G.premultiply(inv);
      const want = clamp(REST_ROLL + 0.62 * (this.elbowAngle(A, G) - this.rollRef), 0.02, 0.86); A.roll = damp(A.roll, want, 16); G.multiply(MA.makeRotationX(A.roll)); A.W.copy(A.wristLocal).applyMatrix4(MB.copy(G));
      const L = this.leg[s], F = L.F; rig.anchor('pedal_' + s, F); F.premultiply(inv); T1.set(L.sg * PEDAL_OUT, 0, 0).applyMatrix4(F);
      const front = clamp((T1.z - this.bb.z) / 0.17, -1, 1), hang = clamp((this.bb.y - T1.y) / 0.17, -1, 1);
      const pitch = pedal ? 0.10 - 0.22 * front * 0.5 + hang * 0.10 : -0.10 - 0.09 * front - clamp(load - 1, 0, 2) * 0.05 + tuck * 0.22; L.pitch = damp(L.pitch, pitch, 12);
      F.makeRotationFromEuler(E1.set(L.pitch, L.yaw, 0, 'YXZ')); T2.set(0, SOLE, 0).applyMatrix4(F); F.setPosition(T1.x + T2.x, T1.y + T2.y, T1.z + T2.z);
      if (L.sg === this.footSide && foot > 0.001) {                                                       // dab: foot beside the bike, on the inside of the turn
        // Standing: flat on the ground. Walking pace: short steps, planted while the bike rolls past. Any faster: held out low, toes up, ready.
        const walk = sm(0.15, 0.5, speed) * (1 - sm(1.5, 2.2, speed)), skim = sm(1.5, 2.2, speed), ph = this.stepPh, plant = ph < 0.55, k = plant ? ph / 0.55 : (ph - 0.55) / 0.45, reach = plant ? 0.20 - 0.42 * k : -0.22 + 0.42 * sm(0, 1, k), hop = (plant ? 0 : Math.sin(k * Math.PI) * 0.09) * walk + skim * 0.075;
        const n = T3.copy(st.wheels[1].normal || Y).applyQuaternion(qi), gx = L.sg * (0.33 + skim * 0.05), gz = -0.02 + walk * reach + skim * 0.17, gy = -(n.x * gx + n.z * gz) / Math.max(0.3, n.y) + hop, lift = Math.sin(foot * Math.PI) * 0.06; MA.makeRotationFromEuler(E1.set(-0.22 * skim - (plant ? 0 : 0.15 * walk), L.yaw + 0.12 * L.sg, 0, 'YXZ')).setPosition(gx, gy, gz);
        T1.setFromMatrixPosition(F).lerp(T2.setFromMatrixPosition(MA), foot); T1.y += lift; Q2.setFromRotationMatrix(F).slerp(Q3.setFromRotationMatrix(MA), foot); F.makeRotationFromQuaternion(Q2).setPosition(T1);
      }
      L.A.copy(L.ankleLocal).applyMatrix4(F);
    }
    this.applyStyle(st, dt);

    // ---- relax the torso against reach ----
    const rl = MAX_REACH * 0.992;
    for (let k = 0; k < 6; k++) {
      this.orient(); let e = 0;
      for (const s of SIDES) { const g = this.leg[s], x = T1.set(g.sg * this.hipX, 0, 0).applyQuaternion(this.Qh); e += keepInReach(H, x.x, x.y, x.z, g.A, 0.30, LEG * rl, 0.8); }
      for (const s of SIDES) { const m = this.arm[s]; if (m.lock < 0.5) continue; const x = T1.set(m.sg * this.shX, 0, 0).applyQuaternion(this.Qc); e += keepInReach(C, x.x, x.y, x.z, m.W, 0.20, ARM * rl, 0.8); }
      const dx = C.x - H.x, dy = C.y - H.y, dz = C.z - H.z, d = Math.hypot(dx, dy, dz) || 1e-6, c = (d - this.torso) / d; e += Math.abs(d - this.torso); C.x -= dx * c * 0.62; C.y -= dy * c * 0.62; C.z -= dz * c * 0.62; H.x += dx * c * 0.38; H.y += dy * c * 0.38; H.z += dz * c * 0.38;
      if (e < 1e-4) break;
    }
    this.orient(); this.head(st, dt, flip, flipW, spin, spinW, air);
    this.pose(st, crouch, hard, lean); this.finish(dt);
  }

  /** Torso rotations from the hip -> chest line plus yaw / roll / twist / flex. Identity = modelled attack pose. */
  orient() {
    const S = this.sp; T2.copy(this.C).sub(this.H).normalize(); Q1.setFromUnitVectors(this.axis0, T2); Q2.setFromAxisAngle(Y, S.yaw.x); Q3.setFromAxisAngle(this.axis0, S.roll.x * 0.55);
    this.Qh.copy(Q1).multiply(Q3).multiply(Q2).multiply(Q3.setFromAxisAngle(X, -S.flex.x)); Q3.setFromAxisAngle(this.axis0, S.roll.x);
    this.Qc.copy(Q1).multiply(Q3).multiply(Q2.setFromAxisAngle(Y, S.tw.x)).multiply(Q3.setFromAxisAngle(X, S.flex.x * 0.8));
  }

  /** The head is a stabilised camera: mostly level with the world, eyes through the turn, spotting the landing in tricks. */
  head(st, dt, flip, flipW, spin, spinW, air) {
    const S = this.sp, look = (st.rider?.look || 0), yaw = spring(S.look, clamp(look * 0.85 + (st.steer || 0) * 0.25 + Math.sign(spin) * spinW * 0.95, -1.15, 1.15), 11, 0.85, dt);
    const nod = spring(S.nod, flipW * (flip > 0 ? -0.62 : 0.45) + (air && st.landIn >= 0 && st.landIn < 0.7 ? 0.10 : 0) + (st.pedaling ? 0.06 : 0), 11, 0.7, dt);
    const lvl = 0.62 * clamp((this.up.y - 0.1) / 0.5, 0, 1) * (1 - flipW); T1.set(0, 1, 0).lerp(this.up, lvl).normalize();             // desired up
    T1.x = clamp(T1.x, -0.6, 0.6); T1.z = clamp(T1.z, -0.42, 0.42); T1.normalize();
    T2.set(Math.sin(yaw), 0, Math.cos(yaw)); T2.addScaledVector(T1, -T2.dot(T1)).normalize(); T3.crossVectors(T1, T2); Q1.setFromRotationMatrix(MA.makeBasis(T3, T1, T2)).multiply(Q2.setFromAxisAngle(X, nod));
    // neck limit relative to the chest
    Q2.copy(this.Qc).invert().multiply(Q1); const ang = 2 * Math.acos(clamp(Math.abs(Q2.w), 0, 1)), max = 1.15; if (ang > max) Q1.copy(this.Qc).slerp(Q3.copy(this.Qc).multiply(Q2), max / ang); this.Qe.copy(Q1); this.Qn.copy(this.Qc).slerp(Q1, 0.5);
  }

  /** A full-face helmet on a real neck: a touch smaller than modelled and seated down into the collar, so no gap ever shows. */
  driveHead(at, neck) { this.drive('head', this.Qe, HD.copy(at).lerp(neck, 0.25)); this.bones.head.D.multiply(HEAD_S); }
  drive(n, q, p) { this.bones[n].D.makeRotationFromQuaternion(q).setPosition(p); }

  pose(st, crouch, hard, lean) {
    const J = this.J, { H, C, Qh, Qc } = this;
    // spine: FK up from the pelvis, the last few millimetres of mismatch spread along it
    const p0 = PV[0].copy(J.hips).sub(this.H0).applyQuaternion(Qh).add(H), Qa = Q4A.copy(Qh).slerp(Qc, 0.22), Qb = Q4B.copy(Qh).slerp(Qc, 0.58);
    const p1 = PV[1].copy(J.spine1).sub(J.hips).applyQuaternion(Qh).add(p0), p2 = PV[2].copy(J.spine2).sub(J.spine1).applyQuaternion(Qa).add(p1), p3 = PV[3].copy(J.chest).sub(J.spine2).applyQuaternion(Qb).add(p2);
    const e = T1.copy(this.C0).sub(J.chest).applyQuaternion(Qc).add(p3).sub(C).negate(); p1.addScaledVector(e, 0.25); p2.addScaledVector(e, 0.6); p3.add(e);
    const p4 = PV[4].copy(J.neck).sub(J.chest).applyQuaternion(Qc).add(p3), p5 = PV[5].copy(J.head).sub(J.neck).applyQuaternion(this.Qn).add(p4);
    this.drive('hips', Qh, p0); this.drive('spine1', Qa, p1); this.drive('spine2', Qb, p2); this.drive('chest', Qc, p3); this.drive('neck', this.Qn, p4); this.driveHead(p5, p4);
    const brake = [st.brakeF || 0, st.brakeR || 0];
    for (const s of SIDES) {
      // ---- arm: the shoulder blade gives up to 4 cm towards the hand, then upper arm / forearm IK with the elbow up and out
      const A = this.arm[s], cl = T1.copy(A.clav).sub(J.chest).applyQuaternion(Qc).add(p3), sh = A.S.set(A.sg * this.shX, 0, 0).applyQuaternion(Qc).add(C);
      T2.copy(A.W).sub(sh).applyQuaternion(Q1.copy(Qc).invert()).sub(A.restHand).multiplyScalar(0.16).clampLength(0, 0.04).applyQuaternion(Qc); sh.add(T2);
      T3.copy(sh).sub(cl).applyQuaternion(Q1).normalize(); Q2.setFromUnitVectors(T4.copy(A.clavTo).normalize(), T3).premultiply(Qc); sh.copy(A.clavTo).applyQuaternion(Q2).add(cl); this.drive('clavicle_' + s, Q2, cl);
      const inside = Math.sign(lean) === A.sg ? hard : -hard; A.pole.set(A.sg, 0.25 + crouch * 0.2 - inside * 0.35, -0.35).applyQuaternion(Qc); if (A.lock < 1) A.pole.lerp(T4.set(A.sg * 0.3, -0.6, -1), 1 - A.lock);
      solveTwoBone(sh, A.W, UPPER, FORE, A.pole, A.E, A.end); limbFrame(this.bones['upper_arm_' + s].D.elements, sh, A.E, A.pole); limbFrame(this.bones['forearm_' + s].D.elements, A.E, A.end, A.pole);
      const h = this.bones['hand_' + s].D.copy(A.G), miss = T4.copy(A.end).sub(A.W); if (miss.lengthSq() > 1e-10) { h.elements[12] += miss.x; h.elements[13] += miss.y; h.elements[14] += miss.z; }
      const open = 1 - A.lock, squeeze = brake[s === 'l' ? 0 : 1]; for (const n of ['fingers', 'index']) { const b = this.bones[`${n}_${s}`]; b.D.copy(h).multiply(MA.makeRotationX(n === 'index' ? 0.05 + squeeze * 0.24 - open * 0.5 : -open * 0.8).setPosition(b.loc)); }
      // ---- leg
      const L = this.leg[s], hp = L.H.set(L.sg * this.hipX, 0, 0).applyQuaternion(Qh).add(H), wide = 0.42 + Math.max(0, crouch) * 0.45 + (Math.sign(lean) === L.sg ? hard * 0.45 : 0) + (L.sg === this.footSide ? this.foot * 0.3 : 0); L.pole.set(L.sg * wide, 0.1, 1); if (L.lock < 1) L.pole.lerp(T4.set(L.sg * 0.4, -1, 0.25), sm(0, 0.8, 1 - L.lock));
      solveTwoBone(hp, L.A, THIGH, SHIN, L.pole, L.K, L.end); limbFrame(this.bones['thigh_' + s].D.elements, hp, L.K, L.pole); limbFrame(this.bones['shin_' + s].D.elements, L.K, L.end, L.pole);
      const f = this.bones['foot_' + s].D.copy(L.F); T4.copy(L.end).sub(L.A); f.elements[12] += T4.x; f.elements[13] += T4.y; f.elements[14] += T4.z; const t = this.bones['toes_' + s]; t.D.copy(f).multiply(MA.makeTranslation(t.loc));
    }
  }

  /** Optional style poses: rider.style = 'nohander' | 'nofooter' | 'superman' (or state.trick.style). Only ever leaves the bike while airborne, and is back on before landing. */
  applyStyle(st, dt) {
    const want = st.trick?.style || this.style, on = want && st.grounded === false && (st.airTime || 0) > 0.15 && !(st.landIn >= 0 && st.landIn < 0.45); if (on) this.styleNow = want; this.styleW = clamp(this.styleW + (on ? dt / 0.32 : -dt / 0.26), 0, 1);
    const w = sm(0, 1, this.styleW), n = this.styleNow, hands = n === 'nohander' ? w : 0, feet = n === 'nofooter' || n === 'superman' ? w : 0;
    // kicked away or thrown: off for the middle of every turn, back on as it comes round
    const off = v => { const q = (v || 0) % 6.28319; return q ? sm(0.1, 0.9, q) * sm(0.15, 1.1, 6.28319 - q) : 0; }, kick = off(st.trick?.tail), toss = off(st.trick?.bars);
    for (const s of SIDES) {
      const A = this.arm[s], L = this.leg[s]; A.lock = 1 - Math.max(hands, toss); L.lock = 1 - Math.max(feet, kick);
      if (kick) { T1.set(L.sg * 0.17, this.H.y - 0.50, this.H.z + 0.20 + L.sg * 0.05); L.A.lerp(T1, kick); Q1.setFromRotationMatrix(L.F).slerp(Q2.setFromEuler(E1.set(0.35, L.sg * 0.25, 0)), kick); L.F.makeRotationFromQuaternion(Q1); T3.copy(L.ankleLocal).applyQuaternion(Q1); L.F.setPosition(T2.copy(L.A).sub(T3)); }
      if (toss) { A.W.lerp(T1.set(A.sg * 0.33, this.C.y - 0.13, this.C.z + 0.27), toss); Q1.setFromRotationMatrix(A.G).slerp(Q2.setFromEuler(E1.set(0.2, A.sg * 0.3, 0)), toss); A.G.makeRotationFromQuaternion(Q1); T3.copy(A.wristLocal).applyMatrix4(MA.makeRotationX(-REST_ROLL)).applyQuaternion(Q1); A.G.setPosition(T1.copy(A.W).sub(T3)); }
      if (hands) { A.W.lerp(T1.set(A.sg * 0.66, this.C.y + 0.10, this.C.z - 0.02), hands); T2.set(A.sg * 0.66, this.C.y + 0.13, this.C.z + 0.05); Q1.setFromRotationMatrix(A.G).slerp(Q2.setFromEuler(E1.set(0.1, A.sg * 1.2, 0)), hands); A.G.makeRotationFromQuaternion(Q1); T3.copy(A.wristLocal).applyMatrix4(MA.makeRotationX(-REST_ROLL)).applyQuaternion(Q1); A.G.setPosition(T1.copy(A.W).sub(T3)); }
      if (feet) { const sup = n === 'superman'; T1.set(L.sg * (sup ? 0.13 : 0.52), sup ? this.H.y + 0.02 : 0.42, sup ? this.H.z - 0.80 : -0.10); L.A.lerp(T1, feet); Q1.setFromRotationMatrix(L.F).slerp(Q2.setFromEuler(E1.set(sup ? 1.4 : 0.45, L.sg * 0.4, 0)), feet); L.F.makeRotationFromQuaternion(Q1); T3.copy(L.ankleLocal).applyQuaternion(Q1); L.F.setPosition(T2.copy(L.A).sub(T3)); }
    }
  }

  /** Drivers -> bones, blending out of a ragdoll if there was one. */
  finish(dt) {
    const w = this.blend > 0 ? sm(0, 1, this.blend) : 0; if (this.blend > 0) this.blend = Math.max(0, this.blend - dt / 0.38);
    for (let i = 0; i < this.names.length; i++) {
      const b = this.bones[this.names[i]]; b.bone.matrix.multiplyMatrices(b.D, b.K);
      if (w > 0) { b.bone.matrix.decompose(T1, Q1, T2); T1.lerp(this.snapPos[i], w); Q1.slerp(this.snapQ[i], w); b.bone.matrix.compose(T1, Q1, ONE); }
      b.bone.matrixWorldNeedsUpdate = true;
    }
    this.object.updateMatrixWorld(true);
  }

  // =================================================================================================== crash
  /** fn(x, z, r, out) -> n, same shape as env.collidersNear. */
  setColliders(fn) { this.colliders = fn; }
  startRagdoll(vel, angVel, world) {
    const p = this.rag.p, M = this.object.matrixWorld, put = (i, v) => { T1.copy(v).applyMatrix4(M); p[i * 3] = T1.x; p[i * 3 + 1] = T1.y; p[i * 3 + 2] = T1.z; };
    const { l: al, r: ar } = this.arm, { l: ll, r: lr } = this.leg; put(P.hipL, ll.H); put(P.hipR, lr.H); put(P.shL, al.S); put(P.shR, ar.S); put(P.neck, T2.setFromMatrixPosition(this.bones.neck.D)); T3.set(0, 0.07, 0).applyQuaternion(this.Qe).add(T2.setFromMatrixPosition(this.bones.head.D)); put(P.head, T3);
    put(P.elL, al.E); put(P.elR, ar.E); put(P.haL, al.end); put(P.haR, ar.end); put(P.knL, ll.K); put(P.knR, lr.K); put(P.anL, ll.end); put(P.anR, lr.end); for (const [k, s] of [[P.toL, 'l'], [P.toR, 'r']]) put(k, T2.setFromMatrixPosition(this.bones['toes_' + s].D));
    this.rag.start(vel, angVel, world, this.colliders || (world.collidersNear ? (x, z, r, o) => world.collidersNear(x, z, r, o) : null)); this.ragging = true; this.blend = 0; Q1.copy(this.object.quaternion); this.ragHead = (this.ragHead ||= new Q4()).copy(Q1).multiply(this.Qe); this.mapRagdoll(1);
  }
  updateRagdoll(dt) { if (!this.ragging) return; this.rag.step(dt); this.mapRagdoll(1 - Math.exp(-14 * dt)); }
  /** Seconds since the rider sat up after a crash and could speak; negative until then. */
  get okFor() { return this.ragging ? this.rag.okFor : -1; }
  ragdollHead(out) { const p = this.rag.p, i = P.head * 3; return out.set(p[i], p[i + 1], p[i + 2]); }
  ragdollCenter(out) { const p = this.rag.p; return out.set((p[0] + p[3] + p[6] + p[9]) / 4, (p[1] + p[4] + p[7] + p[10]) / 4, (p[2] + p[5] + p[8] + p[11]) / 4); }

  mapRagdoll(k) {
    const p = this.rag.p, o = this.object; this.ragdollCenter(o.position); o.quaternion.identity(); o.updateMatrixWorld(true); const O = o.position, get = (v, i) => v.set(p[i * 3] - O.x, p[i * 3 + 1] - O.y, p[i * 3 + 2] - O.z), J = this.J;
    const hl = get(PV[0], P.hipL), hr = get(PV[1], P.hipR), sl = get(PV[2], P.shL), sr = get(PV[3], P.shR), H = this.H.copy(hl).add(hr).multiplyScalar(0.5), C = this.C.copy(sl).add(sr).multiplyScalar(0.5), ax = T4.copy(C).sub(H).normalize();
    // pelvis / chest rotation: local X = across, and the hip -> chest line must map onto axis0
    const basis = (q, x) => { T1.copy(x).addScaledVector(ax, -x.dot(ax)).normalize(); T2.crossVectors(T1, ax); MA.makeBasis(T1, ax, T2); MB.makeBasis(X, this.axis0, T3.crossVectors(X, this.axis0)).invert(); return q.setFromRotationMatrix(MA.multiply(MB)); };
    basis(this.Qh, PV[4].copy(hl).sub(hr)); basis(this.Qc, PV[4].copy(sl).sub(sr));
    const nk = get(PV[4], P.neck), hd = get(PV[5], P.head); T1.copy(hd).sub(nk).applyQuaternion(Q1.copy(this.Qc).invert()).normalize(); T2.copy(J.head).sub(J.neck).add(T3.set(0, 0.07, 0)).normalize(); Q2.setFromUnitVectors(T2, T1).premultiply(this.Qc); this.ragHead.slerp(Q2, k); this.Qe.copy(this.ragHead); this.Qn.copy(this.Qc).slerp(this.Qe, 0.5);
    // torso FK exactly as when riding
    const { Qh, Qc } = this, a0 = R0.copy(J.hips).sub(this.H0).applyQuaternion(Qh).add(H), Qa = Q4A.copy(Qh).slerp(Qc, 0.22), Qb = Q4B.copy(Qh).slerp(Qc, 0.58), a1 = R1.copy(J.spine1).sub(J.hips).applyQuaternion(Qh).add(a0), a2 = R2.copy(J.spine2).sub(J.spine1).applyQuaternion(Qa).add(a1), a3 = R3.copy(J.chest).sub(J.spine2).applyQuaternion(Qb).add(a2);
    const e = T1.copy(this.C0).sub(J.chest).applyQuaternion(Qc).add(a3).sub(C).negate(); a1.addScaledVector(e, 0.25); a2.addScaledVector(e, 0.6); a3.add(e); const a4 = R4.copy(J.neck).sub(J.chest).applyQuaternion(Qc).add(a3), a5 = R5.copy(J.head).sub(J.neck).applyQuaternion(this.Qn).add(a4);
    this.drive('hips', Qh, a0); this.drive('spine1', Qa, a1); this.drive('spine2', Qb, a2); this.drive('chest', Qc, a3); this.drive('neck', this.Qn, a4); this.driveHead(a5, a4);
    for (const s of SIDES) {
      const l = s === 'l' ? 0 : 1, A = this.arm[s], L = this.leg[s], S = get(A.S, P.shL + l), E = get(A.E, P.elL + l), W = get(A.end, P.haL + l), Hp = get(L.H, P.hipL + l), K = get(L.K, P.knL + l), An = get(L.end, P.anL + l), To = get(T3, P.toL + l);
      const cl = T1.copy(A.clav).sub(J.chest).applyQuaternion(Qc).add(a3); T2.copy(S).sub(cl).applyQuaternion(Q1.copy(Qc).invert()).normalize(); Q2.setFromUnitVectors(T4.copy(A.clavTo).normalize(), T2).premultiply(Qc); this.drive('clavicle_' + s, Q2, cl);
      // pole = where the joint actually bends, with a body-relative fallback while the limb is straight
      A.pole.set(A.sg * 0.4, 0, -0.5).applyQuaternion(Qc).multiplyScalar(0.04).add(E).addScaledVector(S, -0.5).addScaledVector(W, -0.5); L.pole.set(L.sg * 0.15, 0, 1).applyQuaternion(Qh).multiplyScalar(0.04).add(K).addScaledVector(Hp, -0.5).addScaledVector(An, -0.5);
      limbFrame(this.bones['upper_arm_' + s].D.elements, S, E, A.pole); const fa = limbFrame(this.bones['forearm_' + s].D.elements, E, W, A.pole); const h = this.bones['hand_' + s].D; h.multiplyMatrices(this.bones['forearm_' + s].D, A.handInFore);
      for (const n of ['fingers', 'index']) { const b = this.bones[`${n}_${s}`]; b.D.copy(h).multiply(MA.makeRotationX(-0.45).setPosition(b.loc)); }
      limbFrame(this.bones['thigh_' + s].D.elements, Hp, K, L.pole); limbFrame(this.bones['shin_' + s].D.elements, K, An, L.pole);
      // foot: the ankle -> toe particle gives pitch, the shin's hinge axis keeps the sole from rolling over
      const f = this.bones['foot_' + s].D, sh = this.bones['shin_' + s].D.elements; T1.copy(To).sub(An).normalize(); T2.set(sh[0], sh[1], sh[2]); T4.crossVectors(T1, T2).normalize(); T2.crossVectors(T4, T1); const c = 0.86, sn = 0.51; f.makeBasis(T2, R6.copy(T4).multiplyScalar(c).addScaledVector(T1, sn), R7.copy(T1).multiplyScalar(c).addScaledVector(T4, -sn)); T1.copy(L.ankleLocal).applyMatrix4(f); f.setPosition(An.x - T1.x, An.y - T1.y, An.z - T1.z);
      const t = this.bones['toes_' + s]; t.D.copy(f).multiply(MA.makeTranslation(t.loc));
    }
    this.finish(0);
  }
  /** Remembers the crumpled pose relative to the pelvis and eases back into riding over 0.4 s wherever the bike now is. */
  endRagdoll() {
    if (!this.ragging) return; this.ragging = false; const yaw = Q3.setFromUnitVectors(Z, T1.set(0, 0, 1).applyQuaternion(this.Qh).setY(0).normalize()).invert();
    for (let i = 0; i < this.names.length; i++) { this.bones[this.names[i]].bone.matrix.decompose(T1, Q1, T2); this.snapPos[i].copy(T1).sub(this.H).applyQuaternion(yaw).add(this.Hn); this.snapQ[i].copy(yaw).multiply(Q1); }
    this.blend = 1; this.fresh = true;
  }

  // =================================================================================================== misc API
  /** World matrix of the eyes: +Z out of the goggles, +Y up. */
  headMatrix(out) { const D = this.bones.head.D; return out.copy(D).multiply(MA.makeTranslation(this.eye0.x, this.eye0.y, this.eye0.z)).premultiply(this.object.matrixWorld); }
  setHeadVisible(v) { if (this.headHidden === !v) return; this.headHidden = !v; for (const m of this.headMeshes) m.geometry.drawRange.count = v ? Infinity : 0; }
  async setOutfit(i) {
    i = ((i | 0) % 3 + 3) % 3; this.outfit = i;
    if (!this.outfits[i]) this.outfits[i] = Object.fromEntries(await Promise.all(OUTFIT_PARTS.map(async k => { const t = await loadTexture(`rider_${k}_${i}.jpg`, { srgb: true, repeat: false }); t.flipY = false; t.needsUpdate = true; return [k, t]; })));
    if (this.outfit === i) for (const k of OUTFIT_PARTS) if (this.parts[k] && this.outfits[i][k]) this.parts[k].material.map = this.outfits[i][k];
  }
  /** Worst distance (m) between hands / feet and where they should be; tests assert this stays at zero while riding. */
  contactError() { let e = 0; for (const s of SIDES) e = Math.max(e, this.arm[s].end.distanceTo(this.arm[s].W), this.leg[s].end.distanceTo(this.leg[s].A)); return e; }
}

// scratch: the solver never allocates per frame
const T1 = new V3(), T2 = new V3(), T3 = new V3(), T4 = new V3(), Q1 = new Q4(), Q2 = new Q4(), Q3 = new Q4(), Q4A = new Q4(), Q4B = new Q4(), MA = new M4(), MB = new M4(), E1 = new THREE.Euler(), ONE = new V3(1, 1, 1), PV = Array.from({ length: 6 }, () => new V3());
const R0 = new V3(), R1 = new V3(), R2 = new V3(), R3 = new V3(), R4 = new V3(), R5 = new V3(), R6 = new V3(), R7 = new V3();
const NONE = {}, IDLE = { grounded: true, speed: 0, vel: new V3(), acc: new V3(), wheels: [{ compression: 0.2 }, { compression: 0.2 }], rider: { fore: 0, side: 0, crouch: 0.12, load: 1, look: 0 }, trick: {}, steer: 0, lean: 0, crank: 0 };
