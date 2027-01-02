// The bike. One rigid body (bike + rider), a rider mass that can push and pull along the bike's vertical through
// force-limited legs, and two wheels on sprung axes with a slip-based tyre model.
//
// What is physics and what is "expert rider":
//  * Every horizontal and vertical force on the bike comes from the tyres, gravity, air drag or a collision.
//    Berms work because the contact normal leans in, pumping works because the legs do work against the ground.
//  * A rider model supplies what a human's balance reflexes supply: a bounded roll torque plus countersteer,
//    bounded yaw/pitch corrections, brake modulation and body rotation in the air. It cannot push the bike along.
//
// Fixed 240 Hz substeps; state exposes an interpolated pose. Hot path is scalar maths: nothing is allocated.
import { Vector3, Quaternion } from 'three';
import { Ground } from './ground.js';
import { Tyre, MU, ROLL, SLIDE } from './tyre.js';
import { nameTricks, scoreFlight } from './tricks.js';

const HOLD_MAX = 22;                                                                   // m/s2, the most a rider can shove the bike down over a roller
const COM_UP = 0.95, ZONE0 = 0, ZONE1 = 0.4;      // dirt jump landings: centre of mass above the slope; where to come down, metres past the designed touch point
export const H = 1 / 240;
const G = 9.81, RIDER = 75, TAU = Math.PI * 2, RHO = 1.2;
const { min, max, abs, sqrt, sin, cos, atan2, asin, exp, PI } = Math;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = a => { a = (a + PI) % TAU; return a < 0 ? a + PI : a - PI; };

const NOM_H = 1.0;                       // system centre of mass above the ground, attack position
const LEG_MIN = -0.36, LEG_MAX = 0.17;   // rider travel relative to neutral
const LEG_K = 5000, LEG_C = 760, LEG_PUSH = 3300, LEG_PULL = -1100;
const KT = 82000, CT = 160;              // tyre radial spring / damper
const PROFILE = [-0.26, -0.17, -0.085, 0, 0.085, 0.17, 0.26]; // tyre arc sample offsets (m along the wheel)
const RUSH = 1.9;      // how much quicker than usual a rider can tuck and throw a rotation when the ground is coming
const FLIP_RATE = 7.3, SPIN_RATE = 6.7;  // rad/s at full stretch: a backflip takes ~1.05 s including the ease-in
const WHIP_YAW = 1.15, WHIP_ROLL = 0.72, TABLE_ROLL = 1.3, TABLE_YAW = 0.38;

class Wheel {
  constructor(spec, i) {
    const front = i === 0;
    this.front = front;
    this.r = front ? spec.rF : spec.rR; this.t = front ? spec.tireF : spec.tireR;
    this.az = (front ? 0.5 : -0.5) * spec.wheelbase; this.ay = this.r;
    // Fork slides along the head angle; the rear wheel path is close to vertical, very slightly rearward.
    this.uy = front ? sin(spec.headAngle) : 0.998; this.uz = front ? -cos(spec.headAngle) : -0.06;
    this.travel = front ? spec.forkTravel : spec.rearTravel;
    this.rigid = this.travel <= 0;
    const M = RIDER + spec.mass; this.N0 = M * G * (front ? 0.46 : 0.54);
    const sag = 0.27 * this.travel * (0.7 + 0.3 * spec.plush);
    this.k = this.rigid ? 0 : this.N0 * this.uy / sag / 1.05;
    this.cC = 420 + 90 * spec.plush; this.cR = 640;
    this.I = 0.21;
    this.tyre = new Tyre();
    this.x = 0; this.omega = 0; this.spin = 0; this.N = 0; this.contact = false; this.locked = false;
    this.px = this.py = this.pz = 0; this.nx = 0; this.ny = 1; this.nz = 0;   // contact point / normal
    this.fwx = 0; this.fwz = 1; this.fwy = 0;                                  // ground-plane rolling direction
    this.Fx = this.Fy = this.Fz = 0; this.vx = 0; this.vlat = 0; this.pen = 0; this.pen0 = 0;
    this.surface = 1; this.mu = MU[1]; this.crr = ROLL[1]; this.slide = SLIDE[1]; this.rough = 0; this.lastBottom = 0;
  }
  spring(x) {                            // progressive coil/air curve with a rubber bump stop at the end
    const q = x / this.travel;
    let f = this.k * x * (1 + 0.9 * q * q * q);
    if (q > 0.9) { const b = (q - 0.9) * this.travel; f += 45000 * b + 2.2e6 * b * b; }
    return f;
  }
  reset() { this.tyre.reset(); this.x = 0; this.omega = 0; this.N = 0; this.contact = false; this.pen = this.pen0 = 0; }
}

// Bits of bike and rider that can hit the ground, bike-local. Loose = also used while tumbling riderless.
const BODY = [
  [0, 1.58, 0.12, 'head'], [0.38, 1.05, 0.22, 'bar'], [-0.38, 1.05, 0.22, 'bar'], [0, 1.0, -0.42, 'hip'],
  [0, 0.20, -0.10, 'bash'], [0.16, 0.34, -0.18, 'pedal'], [-0.16, 0.34, -0.18, 'pedal'],
];

export function createBike(world, spec) { return new BikeSim(world, spec); }

export class BikeSim {
  constructor(world, spec) {
    this.world = world; this.spec = spec; this.ground = new Ground(world);
    this.M = RIDER + spec.mass; this.mr = RIDER; this.mb = spec.mass;
    // Principal inertia about the combined centre of mass (pitch, yaw, roll). Bike ~ two hoops and a frame,
    // rider ~ 1.1 m crouched ellipsoid, plus the reduced-mass term from their separation.
    this.Ip = 15.5; this.Iy = 6.2; this.Ir = 12.5;
    this.w = [new Wheel(spec, 0), new Wheel(spec, 1)];
    this.agile = spec.agility; this.airAgile = sqrt(spec.agility); this.popK = 4650 * spec.pop * (spec.rearTravel > 0 ? 1 : 0.8);
    // Rigid state: centre of mass, orientation, velocities.
    this.x = this.y = this.z = 0; this.vx = this.vy = this.vz = 0; this.ox = this.oy = this.oz = 0;
    this.q = new Quaternion(); this.R = new Float64Array(9);
    this.pq = new Quaternion(); this.ppx = this.ppy = this.ppz = 0; this.cpx = this.cpy = this.cpz = 0;
    // Rider degrees of freedom: vertical (h, dynamic), fore/aft and side (kinematic).
    this.h = 0; this.hd = 0; this.fore = 0; this.foreD = 0; this.legFF = 0; this.legT = 0; this.legAcc = 0;
    this.acc = 0; this.time = 0; this.frame = 0; this.sinceReset = 99; this.cps = [];           // recent checkpoints, newest last
    this.samp = { y: 0, nx: 0, ny: 1, nz: 0, surface: 1, trailId: -1, s: 0, d: 0, grip: 1, rough: 0 };
    this.tpA = {}; this.tpB = {}; this.colliders = null; this.colOut = [];
    this.listeners = new Map(); this.tricks = [];
    this.f = { flip: 0, spin: 0, whip: 0, table: 0, tail: 0, bars: 0, airTime: 0, height: 0, axB: 0, axS: 0, axW: 0, styleT: 0, holdT: 0, style: null }; this.bank = 0;
    this.bashY = max(0.20, max(spec.forkTravel, spec.rearTravel) + 0.06); // chainring height; clears flat ground at full travel
    this.assist = 1; this.sens = 1; this.steerLag = 0; this.hands = 1; this.deck = 0;     // trail guidance, set through `guide`: help while turning, and steering with no key pressed
    this.state = {
      pos: new Vector3(), quat: new Quaternion(), vel: new Vector3(), angVel: new Vector3(), speed: 0, grounded: true, airTime: 0,
      wheels: [0, 1].map(() => ({ contact: false, compression: 0, spin: 0, omega: 0, slipLong: 0, slipLat: 0, load: 0, surface: 1, point: new Vector3(), normal: new Vector3(0, 1, 0) })),
      steer: 0, lean: 0, crank: 0, pedaling: false, brakeF: 0, brakeR: 0,
      rider: { fore: 0, side: 0, crouch: 0, load: 1, look: 0 },
      trick: { active: false, name: '', flip: 0, spin: 0, whip: 0, table: 0 },
      crashed: false, crashInfo: null, trailId: -1, trailS: 0, checkpoint: null,
      footDown: false, foot: 0, wobble: 0, slide: 0, stamina: 1, rough: 0, chop: 0, landIn: -1, manual: 0, acc: new Vector3(),
    };
    const s = world.spawns?.[0]; this.reset(s || { x: 0, z: 0, heading: 0 });
  }

  // ---------------------------------------------------------------- events
  on(evt, cb) { if (!this.listeners.has(evt)) this.listeners.set(evt, new Set()); this.listeners.get(evt).add(cb); return () => this.listeners.get(evt).delete(cb); }
  emit(evt, arg) { const l = this.listeners.get(evt); if (l) for (const cb of l) cb(arg); }
  setColliders(fn) { this.colliders = fn; }

  // ---------------------------------------------------------------- placement
  /** New parts on the same bike, mid-ride if need be. Wheelbase and wheel sizes never change. */
  setSpec(spec) {
    this.spec = spec; this.mb = spec.mass; this.M = (this.crashed ? 0 : RIDER) + spec.mass; this.agile = spec.agility; this.airAgile = sqrt(spec.agility); this.popK = 4650 * spec.pop * (spec.rearTravel > 0 ? 1 : 0.8);
    this.w.forEach((w, i) => { const n = new Wheel(spec, i); w.travel = n.travel; w.rigid = n.rigid; w.N0 = n.N0; w.k = n.k; w.cC = n.cC; w.x = min(w.x, w.travel); });
  }
  /** reset() → last checkpoint, rolling. reset({x,z,heading,speed?}) → there. */
  reset(spawn) {
    // Falling again straight after a restart means the checkpoint itself is in a bad place: go one further back.
    if (!spawn && this.sinceReset < 4.5 && this.cps.length > 1) { this.cps.pop(); this.state.checkpoint = this.cps[this.cps.length - 1]; }
    const cp = this.state.checkpoint, s = spawn || cp || this.world.spawns?.[0] || { x: 0, z: 0, heading: 0 };
    const speed = s.speed ?? (spawn ? 0 : 4.5), st = this.state, h = s.heading ?? 0;
    this.crashed = false; this.crashT = 0; st.crashed = false; st.crashInfo = null;
    this.M = RIDER + this.mb; this.Ip = 15.5; this.Iy = 6.2; this.Ir = 12.5;
    const fx = sin(h), fz = cos(h), wb = this.spec.wheelbase / 2;
    const yf = this.ground.height(s.x + fx * wb, s.z + fz * wb), yr = this.ground.height(s.x - fx * wb, s.z - fz * wb);
    const pitch = atan2(yf - yr, 2 * wb);
    this.setYPR(h, pitch, 0); this.toMatrix();
    this.h = -0.03; this.hd = 0; this.fore = this.foreD = 0; this.legFF = RIDER * G; this.legT = 0; this.legAcc = 0;
    this.updateCom();
    const R = this.R, oy = (yf + yr) / 2 - 0.03;                     // start slightly into the sag so nothing drops
    this.x = s.x + R[0] * 0 + R[1] * this.cy + R[2] * this.cz; this.y = oy + R[4] * this.cy + R[5] * this.cz; this.z = s.z + R[7] * this.cy + R[8] * this.cz;
    this.vx = R[2] * speed; this.vy = R[5] * speed; this.vz = R[8] * speed; this.ox = this.oy = this.oz = 0;
    for (const w of this.w) { w.reset(); w.omega = speed / w.r; w.x = w.travel * 0.2; }
    this.airT = 0; this.sinceContact = 0; this.inAir = false; this.airMode = false; this.steer = 0; this.steerIn = 0; this.lean = 0; this.leanRate = 0;
    this.preloadT = 0; this.popT = 9; this.charge = 0; this.pre = false; this.wob = 0; this.wobPh = 0; this.stam = 1; this.crankA = 0; this.crankV = 0;
    this.aLat = 0; this.gv = G; this.load = 1; this.aFwd = 0; this.manT = 0; this.man = 0; this.skidT = 0; this.landT = 9; this.tLand = -1; this.flipDir = 0; this.spinDir = 0;
    this.th = this.thR = this.ps = this.psR = this.ph = this.phR = this.wh = this.whR = this.tb = this.tbR = 0; this.thGoal = this.psGoal = 0;
    this.trailE = 0; this.pumpE = 0; this.pumpCd = 0; this.pumpIn = 0; this.pumpDv = 0; this.axB = 0; this.axS = 0; this.axHold = 0; this.refOk = false; this.ahx = 0; this.ahz = 1; this.trailK = 0; this.takeoffY = 0; this.maxH = 0; this.gx = 0; this.gy = 1; this.gz = 0; this.scrape = 0; this.brF = 1;
    this.wild = 0; this.dab = 0; this.pushT = 0; this.dabSide = 1; this.dabOn = false; this.man = 0;
    this.contactRoll = 0; this.contactPitch = 0; this.acc = 0; this.stillT = 0; this.tabSide = 1; this.bash = 0; this.slopeF = this.slopeR = pitch;
    this.f.flip = this.f.spin = this.f.whip = this.f.table = 0;
    this.sampleSurface();
    this.origin(); this.ppx = this.cpx; this.ppy = this.cpy; this.ppz = this.cpz; this.pq.copy(this.q);
    st.trick.active = false; st.trick.name = ''; st.airTime = 0; st.grounded = true;
    if (spawn) st.checkpoint = { x: s.x, z: s.z, heading: h, trailId: this.samp.trailId, s: this.samp.s, speed: 4.5 };
    if (spawn) { this.cps.length = 0; this.cps.push(st.checkpoint); }
    this.sinceReset = 0;
    this.publish(1); this.emit('reset', { x: s.x, z: s.z, fromCheckpoint: !spawn });
    return st;
  }

  // ---------------------------------------------------------------- orientation helpers
  setYPR(yaw, pitch, roll) {              // yaw about +Y, pitch nose-up positive, roll lean-left positive
    const a = yaw / 2, b = -pitch / 2, c = -roll / 2;
    const sa = sin(a), ca = cos(a), sb = sin(b), cb = cos(b), sc = sin(c), cc = cos(c);
    this.q.set(ca * sb * cc + sa * cb * sc, sa * cb * cc - ca * sb * sc, ca * cb * sc - sa * sb * cc, ca * cb * cc + sa * sb * sc);
  }
  toMatrix() {
    const q = this.q, x = q._x, y = q._y, z = q._z, w = q._w, R = this.R;
    R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w);
    R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w);
    R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y);
  }
  updateCom() {                            // centre of mass in bike-local coordinates (x is always 0)
    if (this.crashed) { this.cy = 0.55; this.cz = -0.04; this.cyd = this.czd = 0; return; }
    const f = RIDER / this.M;
    this.cy = NOM_H + f * this.h; this.cz = -0.045 + this.fore; this.cyd = f * this.hd; this.czd = this.foreD;
  }
  origin() { const R = this.R; this.cpx = this.x - R[1] * this.cy - R[2] * this.cz; this.cpy = this.y - R[4] * this.cy - R[5] * this.cz; this.cpz = this.z - R[7] * this.cy - R[8] * this.cz; }

  // ---------------------------------------------------------------- frame-rate entry point
  step(dt, input) {
    if (input.reset) { this.reset(); return this.state; }
    this.acc += min(dt, 0.1); this.frame++;
    this.perFrame(dt, input);
    while (this.acc >= H) {
      this.acc -= H;
      this.ppx = this.cpx; this.ppy = this.cpy; this.ppz = this.cpz; this.pq.copy(this.q);
      this.substep(input); if (!this.crashed) this.sinceReset += H;
      this.origin();
    }
    this.publish(this.acc / H);
    return this.state;
  }

  sampleSurface() {
    const w = this.world, s = this.samp;
    let any = false;
    for (let i = 0; i < 2; i++) {
      const wh = this.w[i], px = this.cpx + this.R[2] * wh.az, pz = this.cpz + this.R[8] * wh.az;
      w.sample(px, pz, s);
      const k = s.surface | 0, g = s.grip === undefined ? 1 : s.grip;
      wh.surface = k; wh.mu = (MU[k] ?? 0.8) * clamp(g, 0.4, 1.25) * (this.spec.grip || 1) * (this.spec.grips_on?.[k] ?? 1); if (k !== 4 && k !== 6) wh.mu += (max(wh.mu, 1.04) - wh.mu) * 0.9 * this.wild;       // soft ground the knobs can bite; MU and grip both docked it once already
      wh.crr = (ROLL[k] ?? 0.03) * (this.spec.roll || 1) * (this.spec.rolls_on?.[k] ?? 1); wh.slide = SLIDE[k] ?? 0.85; wh.rough = s.rough || 0;
      any = true;
    }
    return any;
  }

  /** Things that only need doing once per rendered frame: surface lookup, trail info, landing prediction, checkpoints, colliders. */
  perFrame(dt, input) {
    this.origin(); this.sampleSurface();
    const st = this.state, s = this.samp, w = this.world, sp = sqrt(this.vx * this.vx + this.vz * this.vz);
    st.trailId = s.trailId ?? -1; if (st.trailId >= 0) st.trailS = s.s;
    st.rough = max(this.w[0].rough, this.w[1].rough);
    {                                                                         // chop: what this ground does to this bike at this speed, 0..1. Rocks and roots, not the bermed dirt in between
      const raw = this.w[0].contact || this.w[1].contact ? smooth(0.14, 0.50, st.rough) * smooth(2.5, 10, sp) : 0, calm = this.spec.calm ?? 0.78; st.chop += (raw * (1 - 0.92 * calm) - st.chop) * 0.25; }
    { const q = st.trailId >= 0 ? w.trails?.[st.trailId]?.spec : null; this.onLine = !!(q && (q.park || q.loop)) && abs(s.d ?? 9) < 2.5; }      // on a jump line or a pump track the rider pumps by himself
    this.trailK = 0; this.trailE = 0; this.trailW = 0; this.trailK2 = 0; this.ramp = 0;
    { const t = this.assist > 0.1 && st.trailId >= 0 ? w.trails?.[st.trailId] : null, k = t?.pit ? max(t.pit[min(t.n - 1, s.s | 0)], t.pit[min(t.n - 1, (s.s + sp * 0.6) | 0)], t.side ? t.side[min(t.n - 1, s.s | 0)] - 0.15 : 0, t.side ? t.side[min(t.n - 1, (s.s + sp * 0.4) | 0)] - 0.15 : 0, t.strip?.[min(t.n - 1, s.s | 0)] ?? 0) : 0; this.deck += ((k > 0.2 ? 1 : 0) - this.deck) * 0.2; }      // nobody wanders about on a plank bridge
    { let off = s.trailId >= 0 ? smooth(3, 7, abs(s.d ?? 0)) : s.surface === 1 ? 0.35 : 1; off += (1 - off) * (1 - this.assist) * 0.32; this.wild += (off - this.wild) * 0.2; }      // 0 on a trail, 1 out in the woods
    if (st.trailId >= 0 && w.trailPoint) {
      // Curvature of the trail just ahead (+left). Only used by the berm line-holding assist.
      const a = this.tpA, b = this.tpB, ahead = s.s + sp * 0.18;
      w.trailPoint(st.trailId, ahead - 3, a); w.trailPoint(st.trailId, ahead + 3, b);
      const along = this.vx * a.tx + this.vz * a.tz;
      if (along > 0.7 * sp) this.trailK = wrap(atan2(b.tx, b.tz) - atan2(a.tx, a.tz)) / 6;
      const reach = 1 - smooth(3.0, 6.0, abs(s.d ?? 0)); this.trailW = along > 0.6 * sp ? reach * smooth(2.5, 5, sp) : 0;
      if (this.trailW > 0) { const c = this.rampMap(st.trailId); if (c) { const i = s.s | 0, j = Math.min(c.length - 1, i + 1), q = s.s - i; this.ramp = (c[Math.min(i, c.length - 1)] * (1 - q) + c[j] * q) * this.trailW; } }
      // Strongest bend within the next half second or so: people turn in before the corner arrives.
      this.trailK2 = this.trailK; if (this.trailW > 0) for (let q = 1; q <= 2; q++) { w.trailPoint(st.trailId, s.s + sp * 0.3 * q - 2.5, a); w.trailPoint(st.trailId, s.s + sp * 0.3 * q + 2.5, b); const k = wrap(atan2(b.tx, b.tz) - atan2(a.tx, a.tz)) / 5; if (abs(k) > abs(this.trailK2)) this.trailK2 = k; }
      if (along > 0.6 * sp && sp > 2.5 && reach > 0) { 
        w.trailPoint(st.trailId, s.s, a); const off = (this.cpx - a.x) * a.tz - (this.cpz - a.z) * a.tx;          // + = left of the centreline
        w.trailPoint(st.trailId, s.s + sp * 0.12, a); this.trailE = wrap(atan2(a.tx, a.tz) - atan2(this.vx, this.vz)) - clamp(off / (6 + sp * 1.0), -0.2, 0.2);
      }
      if (!this.crashed && this.airT === 0 && along > 0.5 * sp && sp > 2 && this.landT > 1.0 && abs(s.d ?? 0) < 2.5) {
        const cp = st.checkpoint, pk = w.trails?.[st.trailId]?.spec?.park ? w.trails[st.trailId] : null;
        if (pk) {                                                            // dirt jumps: nobody can restart halfway down a line, so you go back up the roll-in
          if (!cp || cp.trailId !== st.trailId) { st.checkpoint = { x: pk.start.x, z: pk.start.z, heading: pk.start.heading, trailId: st.trailId, s: 2, speed: 1 }; this.cps.length = 0; this.cps.push(st.checkpoint); }
        } else if (!cp || cp.trailId !== st.trailId || (s.s - cp.s > 40 && this.sinceReset > 2)) {
          // Keep restarts off lips and gaps: walk back is wasteful, so just wait for flat-ish, unhurried ground.
          w.trailPoint(st.trailId, s.s, a); w.trailPoint(st.trailId, s.s + 7, b);
          const mid = w.heightAt((a.x + b.x) / 2, (a.z + b.z) / 2);
          const near = this.rampMap(st.trailId), tr = w.trails?.find?.(q => q.id === st.trailId);
          let lip = 0; if (near) for (let k = 0, e = cp && cp.trailId === st.trailId && s.s - cp.s > 110 ? 5 : 18; k <= e; k += 2) lip = max(lip, near[Math.min(near.length - 1, (s.s + k) | 0)]);   // a proper run-up, unless it has been a long way
          if (abs((a.y + b.y) / 2 - mid) < 0.35 && lip <= 0.3) {
            st.checkpoint = { x: a.x, z: a.z, heading: atan2(a.tx, a.tz), trailId: st.trailId, s: s.s, speed: clamp((tr?.vexp?.[s.s | 0] ?? 4.8) * 0.95, 4.5, tr?.spec?.long ? 18 : 12) };
            this.cps.push(st.checkpoint); if (this.cps.length > 6) this.cps.shift();
            this.emit('checkpoint', st.checkpoint);
          }
        }
      }
    }
    if (this.airMode && !this.crashed) this.predictLanding(false);
    if (this.colliders) this.collide(sp, dt);
  }

  // ---------------------------------------------------------------- landing prediction
  predictLanding(full) {
    // March the ballistic arc of the wheels' midpoint. Full search at takeoff, a local refinement afterwards.
    // Measured from the centre of mass: mid-flip the wheels are above the rider.
    const ox = this.x, oy = this.y - this.cy, oz = this.z, w = this.world;
    let t0 = 0.06, t1 = 4.2, dt = 0.07;
    if (!full && this.tLand > 0) { t0 = max(0.0, this.tLand - 0.14); t1 = this.tLand + 0.6; dt = 0.05; }
    let prev = 1, found = -1;
    const dragless = 0.985;
    for (let t = t0; t < t1; t += dt) {
      const x = ox + this.vx * t * dragless, z = oz + this.vz * t * dragless, y = oy + this.vy * t - 0.5 * G * t * t;
      const c = y - w.heightAt(x, z);
      if (c <= 0) { found = t === t0 ? t : t - dt * (-c / max(1e-3, prev - c)); break; }
      prev = c;
    }
    if (found < 0) { this.tLand = this.tLand > 0 && !full ? this.tLand + 0.3 : 4; if (this.tLand > 4) this.tLand = 4; return; }
    this.tLand = max(found, 0.005);
    const t = found * dragless; this.ground.probe(ox + this.vx * t, oz + this.vz * t);
    this.lnx = this.ground.nx; this.lny = this.ground.ny; this.lnz = this.ground.nz;
  }

  // ---------------------------------------------------------------- trees, rocks, posts
  collide(sp, dt) {
    const out = this.colOut, r0 = 0.27, n = this.colliders(this.cpx, this.cpz, 1.6 + sp * dt, out) | 0;
    for (let i = 0; i < n; i++) {
      const c = out[i], midY = this.cpy + 0.7; if (midY - 0.6 > c.y1 || midY + 0.7 < c.y0) continue;
      // Closest approach of the wheelbase segment and the shoulders to the trunk.
      const R = this.R, wb = this.spec.wheelbase * 0.5 + 0.2, ax = R[2], az = R[8], L = ax * ax + az * az;
      const t = L > 1e-4 ? clamp(((c.x - this.cpx) * ax + (c.z - this.cpz) * az) / L, -wb, wb) : 0;
      const top = 0.45 * abs(t) < 0.4 ? 0.8 : 0.2;                  // shoulders follow the lean
      const px = this.cpx + ax * t + R[1] * top, pz = this.cpz + az * t + R[7] * top;
      let dx = px - c.x, dz = pz - c.z, d = sqrt(dx * dx + dz * dz), need = c.r + r0; if (d >= need) continue;
      if (d < 1e-4) { dx = -this.vx; dz = -this.vz; d = sqrt(dx * dx + dz * dz) || 1; }
      dx /= d; dz /= d;
      const into = -(this.vx * dx + this.vz * dz);
      this.x += dx * (need - d); this.z += dz * (need - d);
      if (into <= 0) continue;
      const direct = into / max(sp, 0.1);
      if (!this.crashed && into > 5 && direct > 0.5) {
        this.vx += dx * into * 1.25; this.vz += dz * into * 1.25; this.crash('tree', into); return;
      }
      // Glancing: shoulder it, lose some speed, get knocked off line.
      const e = this.crashed ? 1.3 : 1.12;
      this.vx += dx * into * e; this.vz += dz * into * e; const k = 1 - 0.25 * direct; this.vx *= k; this.vz *= k;
      if (!this.crashed) { this.oy += clamp((dx * R[8] - dz * R[2]) * into * 0.35, -1.5, 1.5); this.wob = max(this.wob, min(1, into * 0.22)); this.emit('scrape', { type: c.type, impact: into }); }
    }
  }

  crash(type, impact = 0) {
    if (this.crashed) return;
    const st = this.state, sp = sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
    this.origin(); const ox = this.cpx, oy = this.cpy, oz = this.cpz;
    this.crashed = true; this.crashT = 0; this.airMode = false;
    this.M = this.mb; this.Ip = 2.3; this.Iy = 2.4; this.Ir = 1.2;                 // the rider is no longer attached
    this.updateCom(); const R = this.R;
    this.x = ox + R[1] * this.cy + R[2] * this.cz; this.y = oy + R[4] * this.cy + R[5] * this.cz; this.z = oz + R[7] * this.cy + R[8] * this.cz;
    this.h = this.hd = this.fore = this.foreD = 0;
    // Give the tumble some life in the direction the fall is going.
    const kick = min(4, sp * 0.3);
    if (type === 'otb' || type === 'case') { this.ox += R[0] * kick * 1.4; this.oy += R[3] * kick; this.oz += R[6] * kick * 1.4; this.vy += min(2, sp * 0.12); }
    else if (type === 'highside') { const s = this.lean > 0 ? 1 : -1; this.ox += R[2] * s * kick * 1.6; this.oz += R[8] * s * kick * 1.6; this.vy += 1.4; }
    this.oy += (this.wobPh % 2 - 1) * 0.6;
    st.crashed = true; st.trick.active = false;
    st.crashInfo = { type, speed: sp, impact, x: ox, y: oy, z: oz, airTime: this.airT, trailId: st.trailId, s: st.trailS };
    st.vel.set(this.vx, this.vy, this.vz); st.angVel.set(this.ox, this.oy, this.oz);
    this.emit('crash', st.crashInfo);
  }

  // ================================================================ one 240 Hz step
  substep(input) {
    this.time += H; this.landT += H; this.popT += H; this.pumpCd -= H;
    this.toMatrix(); this.updateCom();
    this.Tx = this.Ty = this.Tz = 0; this.FX = this.FZ = 0; this.FY = -this.M * G;
    if (this.crashed) { this.crashT += H; this.steer *= 0.98; this.contacts(0, 0, 0, 0); this.bodyContacts(); this.integrate(); return; }

    const R = this.R, wF = this.w[0], wR = this.w[1];
    const touching = wF.contact || wR.contact;
    // --- ground frame: average contact normal (low-passed so a single root does not throw the controller)
    if (touching) {
      let nx = 0, ny = 0, nz = 0; if (wF.contact) { nx += wF.nx; ny += wF.ny; nz += wF.nz; } if (wR.contact) { nx += wR.nx; ny += wR.ny; nz += wR.nz; }
      const k = 1 - exp(-45 * H); this.gx += (nx - this.gx) * k; this.gy += (ny - this.gy) * k; this.gz += (nz - this.gz) * k;
      const l = 1 / sqrt(this.gx * this.gx + this.gy * this.gy + this.gz * this.gz); this.gx *= l; this.gy *= l; this.gz *= l;
    }
    const gx = this.gx, gy = this.gy, gz = this.gz;
    const Fx = R[2], Fy = R[5], Fz = R[8];
    const vF = this.vx * Fx + this.vy * Fy + this.vz * Fz, sp = sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
    // Heading frame: horizontal left vector and lean about the forward axis.
    let lx = Fz, lz = -Fx, ll = sqrt(lx * lx + lz * lz); if (ll < 1e-3) { lx = R[0]; lz = R[6]; ll = sqrt(lx * lx + lz * lz) || 1; } lx /= ll; lz /= ll;
    const upx = Fy * lz, upy = Fz * lx - Fx * lz, upz = -Fy * lx;                      // F x left = "up" with no lean
    this.lean = atan2(R[1] * lx + R[7] * lz, R[1] * upx + R[4] * upy + R[7] * upz);
    this.leanRate = -(this.ox * Fx + this.oy * Fy + this.oz * Fz);
    const pitch = asin(clamp(Fy, -1, 1));

    this.holdDown(input, sp, touching);

    // --- contact bookkeeping, takeoff and landing
    if (touching) {
      if (this.airMode) this.touchdown(input);
      if (this.crashed) { this.integrate(); return; }
      this.airT = 0; this.sinceContact = 0;
    } else {
      this.sinceContact += H; this.airT += H;
      if (!this.airMode && this.sinceContact > (this.rolling ? 0.16 : 0.045)) this.takeoff(input);
    }
    const grounded = !this.airMode;

    // --- rider legs: what length do they want?
    this.legs(input, grounded, pitch, sp);

    // --- wobble from sketchy landings and tree brushes: shakes the bars, eats some grip, fades in ~0.6 s
    this.wob = max(0, this.wob - H * 1.5); this.wobPh += H * 38;

    let throttle = clamp(input.throttle || 0, 0, 1), bF = clamp(input.brakeF || 0, 0, 1), bR = clamp(input.brakeR || 0, 0, 1);
    this.fTarget(input, bF, bR, throttle, pitch, grounded);

    this.bfOut = bF; this.brOut = bR;
    let steerAng = 0;
    if (grounded) steerAng = this.balance(input, sp, vF, pitch, lx, lz, bR);
    else this.air(input, sp);

    // Automatic foot-down: a rider standing still holds the bike, and never rolls backwards by accident.
    if (grounded && throttle < 0.05 && touching && sp < 0.9) {
      const up = gx * Fx + gz * Fz;                                                    // > 0: nose pointing downhill
      if (sp < 0.35 && (abs(up) < 0.1 || bF + bR > 0.1)) { bF = max(bF, 0.6); bR = max(bR, 0.6); }
    }
    if (vF < -0.05 && grounded) { bF = max(bF, 0.7); bR = max(bR, 0.7); }
    this.stillT = sp < 0.6 && grounded ? this.stillT + H : 0;
    this.footwork(grounded, sp, throttle, input.steer || 0);

    // --- drivetrain: constant-ish power with a torque ceiling, fading as the sprint burns out and as cadence tops out
    let drive = 0; const top = this.spec.topPedal;
    if (throttle > 0.02 && grounded && wR.contact) {
      const v = max(vF, 0.3), power = (600 + 330 * this.stam) * (this.spec.power || 1) * throttle * (1 - smooth(top * 0.82, top * 1.08, v));
      drive = min(power / v, (v < 2 ? 380 : 340) * throttle) * (this.rolling ? 1 - smooth(this.rollTop * 0.8, this.rollTop, v) : 1);  // flat out over rollers is no use to anybody
      this.stam = max(0, this.stam - H * throttle / 9);
    } else this.stam = min(1, this.stam + H / 7);
    this.pedalling = throttle > 0.02 && grounded && vF < top * 1.12;
    this.crankStep(vF, throttle);

    this.contacts(steerAng, drive, bF, bR);
    this.bodyContacts();
    if (this.crashed) { this.integrate(); return; }

    // --- air drag, lower when tucked
    const tuck = clamp(-this.h / 0.28, 0, 1) * (throttle < 0.1 ? 1 : 0.4), cda = 0.58 - 0.17 * tuck, d = 0.5 * RHO * cda * sp;
    this.FX -= d * this.vx; this.FY -= d * this.vy; this.FZ -= d * this.vz;

    this.checkUpright(pitch, sp);
    if (!this.crashed) this.pumpAndSkid(input, sp, bR);
    this.integrate();
  }

  // ---------------------------------------------------------------- legs: preload, pop, absorb, auto-pump
  legs(input, grounded, pitch, sp) {
    const pre = !!input.preload;
    if (pre) { this.preloadT += H; this.preHeld = this.preloadT; if (grounded) this.charge = max(this.charge * (1 - H * 2), clamp(-this.h / 0.24, 0, 1)); }
    if (!pre && this.pre && (grounded || this.airT < 0.14) && this.charge > 0.15) { this.popT = 0; this.popQ = this.charge * (0.12 + 0.88 * smooth(0.16, 0.42, this.preHeld)); } // a tap is a pump, a hold is a jump
    if (!pre) this.preloadT = 0;
    this.pre = pre; const drive = !pre && grounded && ((input.throttle || 0) > 0.3 || this.onLine && (input.brakeR || 0) < 0.1); if (!(pre || drive) || !grounded) this.pumpIn = 0;
    let want, k = LEG_K, c = LEG_C, hi = LEG_PUSH;
    if (this.popT < 0.24 && this.airT < 0.05) {                                          // explosive extension
      want = 0.06 + (LEG_MAX + 0.06) * this.popQ; k = this.popK * (0.6 + 0.4 * this.popQ); c = 500 - 370 * this.popQ; this.charge = 0;
    } else if (!grounded) {
      // In the air: suck the bike up, then reach for the ground just before it arrives.
      const reach = this.tLand > 0 ? 1 - smooth(0.05, 0.24, this.tLand) : 0, tuck = pre ? -0.30 : this.popT < 0.9 && this.popQ > 0.4 ? -0.26 : -0.12;
      want = tuck * (1 - reach) + 0.06 * reach; k = 2600;
    } else if (pre) {
      // Holding the crouch over rollers, dips and berms is a pump: push down through every hollow, go light over every crest. On a take-off
      // ramp it stays a crouch, so that letting go is the pop.
      const curve = clamp((this.slopeF - this.slopeR) / this.spec.wheelbase, -0.5, 0.5), g = this.load, lip = this.ramp > 0.75;
      const push = lip ? 0 : max(smooth(0.02, 0.16, curve), 0.8 * smooth(1.2, 1.7, g) * smooth(0.25, 0.5, abs(this.bank)));
      this.pumpIn = push * smooth(2, 4.5, sp) * (1 - smooth(13, 17, sp)); want = -0.29 + 0.33 * push;
    }
    else {
      // Mild auto-pump: extend through hollows, fold over crests. It follows the curvature under the wheels.
      const curve = clamp((this.slopeF - this.slopeR) / this.spec.wheelbase, -0.5, 0.5);
      this.autoP = (this.autoP || 0) * (1 - 2.2 * H) + curve * min(sp, 11) * H * 0.42;
      this.autoP = clamp(this.autoP, -0.13, 0.08); want = this.autoP - 0.10 * (this.bfOut || 0);                                      // and get low on the brakes
      // Keep the go key held and the rider pumps as well as pedals: weaker than doing it yourself with the crouch, but it is always there.
      if (drive) { const push = this.ramp > 0.75 ? 0 : max(smooth(0.02, 0.16, curve), 0.8 * smooth(1.2, 1.7, this.load) * smooth(0.25, 0.5, abs(this.bank))); this.pumpIn = 0.6 * push * smooth(2, 4.5, sp) * (1 - smooth(12, 16, sp)); want += 0.10 * push - 0.12 * smooth(0.02, 0.14, -curve); }
      if (this.rolling) want = clamp(-2.2 * this.rollK, -0.26, 0.08) * smooth(4, 8, sp);      // over a roller: knees up to the chest on the crest, long legs in the dip
      else if (this.landT < 0.25) want = -0.1;                                                 // stay soft right after touchdown
    }
    this.legT += (want - this.legT) * (1 - exp(-(pre ? 9 : 22) * H));
    const tgt = this.popT < 0.24 && this.airT < 0.05 ? want : this.legT;
    // The rider carries their own weight as a slowly adapting feed-forward, so sustained g in a berm does not fold them.
    let f = this.legFF + k * (tgt - this.h) - c * this.hd;
    if (this.landT < 0.3) f -= 500 * min(0, this.hd);                                     // legs brace on impact
    if (f > hi) f = hi; else if (f < LEG_PULL) f = LEG_PULL;
    this.legF = f; this.crouch = clamp(-this.h / 0.3, 0, 1);
  }

  // ---------------------------------------------------------------- fore/aft weight
  fTarget(input, bF, bR, throttle, pitch, grounded) {
    const lean = clamp(input.lean || 0, -1, 1);
    let t = lean * 0.13;
    if (grounded) {
      t -= 0.13 * bF + 0.05 * bR;                                                        // hips back under braking
      t += clamp(-pitch, -0.5, 0.7) * -0.10 + 0.03 * throttle;                           // and on steeps
      if (this.man > 0) t -= 0.05;
    }
    const a = 95 * (t - this.fore) - 17 * this.foreD; this.foreD += a * H; this.fore += this.foreD * H;
  }

  crankStep(vF, throttle) {
    if (this.pedalling && throttle > 0.02) {
      // Pick a gear that keeps cadence in the range a rider would use: ~60 rpm off the line to ~125 flat out.
      const top = this.spec.topPedal, cad = 5.5 + 7.5 * clamp(vF / top, 0, 1);
      this.crankV += (max(cad * min(1, 0.35 + vF / 3), 1.5) - this.crankV) * (1 - exp(-8 * H));
    } else {
      // Coasting: settle to level pedals.
      const e = wrap(this.crankA * 2) / 2; this.crankV += (-e * 60 - this.crankV * 12) * H;
    }
    this.crankA += this.crankV * H; if (this.crankA > TAU) this.crankA -= TAU; else if (this.crankA < 0) this.crankA += TAU;
  }

  // ---------------------------------------------------------------- the balancing rider (ground)
  /** Trail guidance, 0 (none) to 1 (full). Up to about three quarters it only ever helps a turn you are already making; beyond that the
   *  bike also starts to follow the trail with no key pressed. */
  set guide(v) { this.assist = clamp(v, 0, 1); this.hands = smooth(0.75, 1, this.assist); }
  get guide() { return this.assist; }

  /** Foot off the pedal at walking pace, on the inside of the turn. Changing sides means picking one foot up before the other goes down. */
  footwork(grounded, sp, throttle, steer) {
    this.pushT = throttle > 0.1 ? min(0.5, this.pushT + H) : max(0, this.pushT - H * 0.6);          // a tap on the pedals is a scoot, not a reason to tuck the foot in
    const pedalling = this.pushT > (this.dabOn ? 0.3 : 0.05) && sp > 1.1, want = grounded && !this.crashed && this.man === 0 && !pedalling && sp < (this.dabOn ? 3.4 : 2.7); this.dabOn = want;
    const turn = steer > 0.25 ? -1 : steer < -0.25 ? 1 : 0;                                  // + = left foot
    if (this.dab < 0.02 && turn) this.dabSide = turn;
    const up = want && !(turn && turn !== this.dabSide); this.dab = clamp(this.dab + (up ? H / 0.22 : -H / 0.18), 0, 1);
  }

  /** 0..1 per metre of trail: how much this metre is the run-up or face of a jump. Nobody turns the bars on a lip. */
  /** Speed along a dirt-jump line, metre by metre, that puts you over the next lip just right. 0 where there is nothing to set up for. */
  parkPace(t) {
    const all = (this.paces ||= new Map()); let v = all.get(t.id); if (v) return v; v = new Float32Array(t.n); let from = 0;
    for (const f of t.features) { if (!f.sLip) continue; const top = t.y[Math.round(f.sLip * 4)], e = (f.vLip * 1.01) ** 2; for (let s = Math.max(0, Math.floor(from), Math.floor(f.s0 - (t.spec.reach ? 35 : 9))); s <= f.sLip + 0.2; s++) v[s] = sqrt(max(4, e + 2 * G * (top - t.y[min(t.y.length - 1, s * 4)]))); from = f.sTouch ?? f.s1; }
    for (const f of t.features) if (f.type === 'roller') for (let s = Math.floor(f.s0) - 5; s <= f.s1; s++) if (s >= 0 && !v[s]) v[s] = t.spec.cruise;      // rollers are for rolling, not for skipping across
    all.set(t.id, v); return v;
  }

  /** How sharply the ground bends over the crests of rollers and wooden waves, metre/2 by metre/2 (1/m, negative in the hollows, 0 everywhere else). */
  crestMap(t) {
    const all = (this.crests ||= new Map()); let m = all.get(t.id); if (m !== undefined) return m; m = null; const o = {}, h = s => { this.world.trailPoint(t.id, clamp(s, 0, t.length), o); return this.world.heightAt(o.x, o.z); };
    for (const f of t.features) { if (f.type !== 'roller' && f.type !== 'coaster') continue; m ||= new Float32Array(Math.ceil(t.length * 2) + 4);
      for (let i = Math.max(0, Math.floor(f.s0 * 2) - 1); i <= f.s1 * 2 + 1 && i < m.length; i++) { const s = i / 2, e = 1.2; m[i] = (2 * h(s) - h(s - e) - h(s + e)) / (e * e) || 1e-5; } }
    all.set(t.id, m); return m;
  }

  /** Rollers are for rolling. Until the player lets go of Space for a jump, the rider folds over each crest and shoves the bike down the back of it, so the wheels stay on the ground. */
  holdDown(input, sp, touching) {
    this.rolling = 0; const st = this.state; if (this.airMode || st.trailId < 0 || this.popT < 0.9 || sp < 3) return;
    const t = this.world.trails?.[st.trailId]; if (!t?.features || abs(this.samp.d ?? 9) > (t.spec.half || 1) + 0.6) return; const m = this.crestMap(t); if (!m) return;
    const at = s => m[clamp(Math.round(s * 2), 0, m.length - 1)], s = this.samp.s, here = at(s), k = max(here, at(s + sp * 0.07), at(s - 0.5)); if (!here) return;
    this.rolling = 1; this.rollTop = t.spec.cruise * 1.3; this.rollK = at(s + sp * 0.09); if (k < 0.01) return;
    const need = sp * sp * k * 1.15 - G * 0.6 + (touching ? 0 : 7); if (need > 0) this.FY -= this.M * min(need, HOLD_MAX);
  }

  /** The dirt jump just left, as the stretch of its landing that is good to come down on: past the knuckle, before the slope runs out into the trough. */
  landingZone() {
    const st = this.state, t = st.trailId >= 0 ? this.world.trails?.[st.trailId] : null; if (!t?.features || abs(this.samp.d ?? 9) > (t.spec.park ? 2.5 : 1.6) + (t.spec.half || 1) * 0.5) return null;
    const s = this.samp.s, f = t.features.find(f => f.sLip && abs(f.sLip - s) < 2.2); if (!f || !(f.sTouch > f.sLip)) return null; if (f.zone) return f.zone;
    // Each point is where the centre of mass should be: nose down on the landing, the rider is well ahead of the wheels.
    const o = {}, h = s => { this.world.trailPoint(t.id, s, o); return this.world.heightAt(o.x, o.z); }, at = (s, up = COM_UP) => { const a = Math.atan((h(s - 0.5) - h(s + 0.5))), y = h(s); return { x: o.x + o.tx * sin(a) * up, y: y + cos(a) * up, z: o.z + o.tz * sin(a) * up }; };
    const big = t.spec.reach ? max(0.1, clamp((f.size - 9) / 14, 0, 1) ** 2) : 0, more = 1.7 * big; { const m = f.sTouch + more + (ZONE0 + ZONE1) / 2; f.zonePitch = -Math.atan((h(m - 0.5) - h(m + 0.5))); }
    if (!t.spec.park) {                                                                    // ordinary jumps have longer landings: anywhere on the steep part will do
      const sl = q => h(q - 0.3) - h(q + 0.3); let best = 0, end = f.sTouch; for (let q = f.sTouch - 0.5; q < f.s1; q += 0.25) best = max(best, sl(q)); while (end < f.s1 && end < f.sTouch + 4 && sl(end + 1.0) > best * 0.72) end += 0.25;
      return f.zone = { pitch: f.zonePitch, over: null, lo: at(f.sTouch - 0.3), hi: at(max(f.sTouch + 0.2, end - 0.5)) };
    }
    return f.zone = { pitch: f.zonePitch, over: t.spec.reach ? at(f.sTouch + 0.4, COM_UP + 0.6 * big) : null, lo: at(f.sTouch + ZONE0 + more), hi: at(f.sTouch + ZONE1 + more * 1.6) };
  }

  rampMap(id) {
    const all = (this.ramps ||= new Map()); if (all.has(id)) return all.get(id);
    const t = this.world.trails?.find?.(q => q.id === id), jumps = t?.features?.filter(f => f.sLip !== undefined || f.type === 'roller' || f.type === 'bridge' || f.type === 'coaster' || f.type === 'aframe' || f.type === 'skinny' || f.type === 'slab' || f.type === 'ledges'); let m = null;
    if (jumps?.length) { m = new Float32Array(Math.ceil(t.length) + 2); for (const f of jumps) for (let run = f.type === 'bridge' || f.type === 'coaster' || f.type === 'aframe' || f.type === 'skinny' || f.sub ? 11 : 3, i = Math.max(0, Math.floor(f.s0 - run)); i <= (f.sLip ?? f.s1) + 1.5 && i < m.length; i++) m[i] = max(m[i], smooth(f.s0 - run, f.s0 - run + 5, i) * (f.sLip === undefined ? 0.65 : 1)); }
    all.set(id, m); return m;
  }

  balance(input, sp, vF, pitch, lx, lz, bR) {
    const R = this.R, gx = this.gx, gy = this.gy, gz = this.gz, M = this.M;
    const K = this.sens;                                                                  // steering sensitivity, set by the player: 1 is normal
    const raw = clamp(-(input.steer || 0), -1, 1);                                        // + = left from here on
    // Away from the trails nothing is helping the turn, so the rider rides harder: quicker hands, more body, tyres dug into soft ground.
    const wild = this.wild * smooth(2.5, 5.5, sp);                                          // walking pace stays as calm as ever
    this.steerIn += (raw - this.steerIn) * (1 - exp(-(13 + 11 * wild) * 1.5 * K * this.agile * H));
    const s = this.steerIn, as = abs(s), shaped = s * (0.6 + 0.4 * as + 0.35 * wild * (1 - as));
    const v = max(vF, 0.6), v2 = v * v;
    // Cross slope: bank > 0 means the ground tips us left. atan(mu) either side of it is the usable lean range.
    const bank = atan2(gx * lx + gz * lz, gy), mu = min(this.w[0].mu, this.w[1].mu) * (0.83 + 0.06 * wild) * (0.8 + 0.2 * smooth(4, 9, v));
    const fr = Math.atan(mu), gm = clamp(this.gv, 7, 17), gv = gm + (9.9 - gm) * 0.8 * wild * (1 - smooth(0.25, 0.6, abs(bank)));      // off the berms, steer by gravity and not by every bounce of the springs
    const steep = smooth(0.18, 0.5, abs(bank));
    // Extra g only buys extra turn where the ground is banked to carry it. In a jump face the bars must stay calm.
    const ga = min(gv, 10.5) + max(0, gv - 10.5) * steep;
    let aL = ga * Math.tan(min(1.2, bank + fr)), aR = ga * Math.tan(max(-1.2, bank - fr));
    // Neutral line. On a real bank a rider lets the berm carry them round: up to the bank's own hands-off
    // acceleration, and no more than the trail's curvature needs. On gentle side slopes hold straight.
    let a0 = 0;
    if (steep > 0) {
      const free = gv * Math.tan(clamp(bank, -1.15, 1.15));
      a0 = free * steep * 0.85;
      if (this.trailK !== 0) { const need = v2 * this.trailK, cap = max(aL, -aR); const hug = need * bank > 0 ? clamp(need, -cap, cap) : 0, lean2 = need * bank > 0 ? clamp(a0, -abs(need), abs(need)) * 0.5 : 0; a0 += steep * ((hug * this.hands + lean2 * (1 - this.hands)) - a0); }      // unguided, a berm gives you half the turn and the rest is yours
    }
    // Hands-off line keeping: with no steering asked for on a trail, ease the travel toward the trail's direction.
    // Strong in a berm (that is what the berm is for), barely there on the flat, gone as soon as the player steers.
    if (this.trailE !== 0) { const q = v * (1.5 + 2.5 * steep) * this.trailE, lim = (2.2 + 6 * steep) * this.trailW; a0 += clamp(q, -lim, lim) * max(this.hands, 0.6 * this.deck) * max(0, 1 - as); }
    aL = min(aL, a0 + 0.95 * gv); aR = max(aR, a0 - 0.95 * gv);
    let a = shaped >= 0 ? a0 + shaped * (aL - a0) : a0 - shaped * (aR - a0);
    const tight = (0.30 + 0.14 * wild) * v2 * this.agile; a = clamp(a, -tight, tight);                         // tightest line the bars allow
    // In a bend a turn key means "ride this corner", not "turn as tightly as the tyres allow". The corner itself sets the base line; the
    // player leans on it: with the bend to run tighter and lower, against it to run wide, high or off the top. On straights the full
    // authority above is untouched, so leaving the trail is always one held key away.
    const ramp = this.ramp * max(this.assist, 0.8 * this.deck), bend = max(this.trailW * this.assist * smooth(1.2, 4.0, abs(v2 * this.trailK2)), ramp);
    if (bend > 0 && as > 0.001) {
      const line = v2 * this.trailK + clamp(v * 3.4 * this.trailE, -7, 7), into = s * this.trailK2 > 0, side = (into ? 0.30 : 0.50) * K, push = (side + (0.20 * K - side) * ramp) * gv * shaped;
      const held = clamp(line + push, a0 - 0.95 * gv, a0 + 0.95 * gv); a += (clamp(held, min(aR, a0), max(aL, a0)) - a) * bend * min(1, as * 5) * 0.9;
      a = clamp(a, -0.30 * v2 * this.agile, 0.30 * v2 * this.agile);
    }
    // Below a jog there is no carving: the bars simply point the bike, and a foot comes off the pedal to hold it up.
    const slow = 1 - smooth(2.4, 4.4, sp), quick = smooth(4, 8, sp);
    if (slow > 0) a += (clamp(v2 * Math.tan(shaped * 0.62) / this.spec.wheelbase, -3.2, 3.2) - a) * slow;
    if (this.state.chop > 0.02) { const t = this.time, c = this.state.chop; a += c * (sin(t * 41) + 0.8 * sin(t * 27.3 + 1.7) + 0.6 * sin(t * 58.1 + 0.4)) * 1.15 * quick; const q = 1 - c * 0.20 * smooth(5, 12, sp) * H * (1 + sp * 0.08); this.vx *= q; this.vy *= q; this.vz *= q; }      // the front wheel is knocked about, and speed leaks into the rider
    if (this.wob > 0) a += sin(this.wobPh) * this.wob * 2.2 * min(1, sp / 5);
    this.aCmd = a;

    // Lean that balances the turn being asked for. Never feed back what the tyres are delivering: lean, turn and lean again is a rocking bike.
    let want = atan2(a, gv) + this.dabSide * this.dab * 0.055 * max(0, 1 - as * 1.5);                            // resting a little toward the planted foot
    const rel = clamp(want - bank, -1.0, 1.0); want = bank + rel;                         // pedals and knees hit first
    let acc = clamp((want - this.lean) * (95 + 75 * wild) * 1.3 * K - this.leanRate * (17.5 + 6.5 * wild) * sqrt(1.3 * K), (-48 - 22 * wild) * 1.3 * K, (48 + 22 * wild) * 1.3 * K);
    // Balance torque: cancel the tyres' tipping moment, then steer the lean. Bounded: beyond this the rider falls.
    const lim = (620 * (0.55 + 0.45 * clamp(this.load, 0.6, 2.6)) + 700 * (1 - smooth(1, 4, sp))) * (0.8 + 0.2 * this.agile) * (1 + 0.9 * wild) * (1 + 0.35 * K);
    const need = this.Ir * acc - this.contactRoll, T = clamp(need, -lim, lim);
    this.Tx -= R[2] * T; this.Ty -= R[5] * T; this.Tz -= R[8] * T;
    // The rest comes the way it does on a real bike: steer the wheels out from under yourself.
    const counter = clamp(-(this.Ir * acc * 0.55 + (need - T)) / (M * NOM_H), -0.5 * gv, 0.5 * gv) * quick;

    // Never turn harder than the current lean can carry: commit the body first, then the bars.
    // Yaw: rate that matches the wanted lateral acceleration, about the ground normal.
    this.bank = bank; const lead = 0.3 + 0.10 * K + 0.06 * wild, cb = max(0.45, cos(bank)), aGround = (clamp(a, gv * Math.tan(clamp(this.lean - lead, -1.3, 1.3)), gv * Math.tan(clamp(this.lean + lead, -1.3, 1.3))) + counter) * cb ;
    let r = aGround / v;
    const yawRate = this.ox * gx + this.oy * gy + this.oz * gz;
    // Slide angle between heading and travel (+ = travelling left of the nose, i.e. tail hanging out right).
    const fdot = R[2] * gx + R[5] * gy + R[8] * gz, tx = R[2] - gx * fdot, ty = R[5] - gy * fdot, tz = R[8] - gz * fdot;
    const llx = gy * tz - gz * ty, lly = gz * tx - gx * tz, llz = gx * ty - gy * tx;
    const vl = this.vx * llx + this.vy * lly + this.vz * llz, beta = sp > 1.2 ? atan2(vl, max(0.3, vF)) : 0; this.beta = beta;
    // Rear locked while turning: let the back come round toward a held angle instead of spinning out.
    const skid = this.w[1].locked && sp > 2.5 ? smooth(0.2, 0.8, bR) : 0;
    if (skid > 0) { const hold = -clamp(s, -1, 1) * 0.75; r += skid * clamp((beta - hold) * 4.0, -3.2, 3.2); }
    else r += clamp(beta * 2.8, -3, 3) * smooth(0.06, 0.3, abs(beta)) * smooth(3.5 + 2.5 * wild, 7 + 3 * wild, sp);                 // otherwise bring the nose back to the travel
    // A real bike has to lean before it turns, which on a keyboard feels like nothing happening. So the line starts to bend the moment a key goes down.
    // It fades as the lean arrives, so how hard the bike can corner does not change.
    this.steerLag += (s - this.steerLag) * (1 - exp(-3.6 * H)); const kick = s * (s - this.steerLag) > 0 ? s - this.steerLag : 0;
    if (abs(kick) > 0.01 && skid === 0) { const bite = kick * 0.34 * K * smooth(2.5, 5, sp) * (1 - 0.65 * ramp) * (1 - 0.7 * steep) * (1 - 0.75 * min(1, bend)), c = cos(bite * H), q = sin(bite * H), x = this.vx * c + this.vz * q; this.vz = this.vz * c - this.vx * q; this.vx = x; r += bite; }
    const err = r - yawRate;
    const Ty = clamp(this.Iy * err * 18, -260, 260) * smooth(0.3, 1.5, sp) * (0.5 + 0.5 * min(1, (this.w[0].N + this.w[1].N) / (M * G * 0.5)));
    this.Tx += gx * Ty; this.Ty += gy * Ty; this.Tz += gz * Ty;
    const L = this.spec.wheelbase; let d = Math.atan(L * r / max(v, 1.2)) + clamp(err * 0.06, -0.25, 0.25) * quick + beta * 0.5 * smooth(0.05, 0.2, abs(beta)) * quick;
    if (sp < 1.2) d = d * smooth(0.2, 1.2, sp) + s * 0.6 * (1 - smooth(0.2, 1.2, sp));
    d = clamp(d, -0.95, 0.95); const md = 11 * H; this.steer += clamp(d - this.steer, -md, md);

    // --- pitch help: manual / nose manual, and a rider who does not let the front wheel fall off slow drops
    const wF = this.w[0], wR = this.w[1], lean = clamp(input.lean || 0, -1, 1), slope = asin(clamp(-(gx * R[2] + gz * R[8]) / max(0.2, sqrt(R[2] * R[2] + R[8] * R[8])), -1, 1));
    const rate = -(this.ox * R[0] + this.oy * R[3] + this.oz * R[6]);                      // nose-up rate
    if (lean < -0.7 && sp > 2.2 && slope > -0.33 && (wR.contact || this.man > 0) && !(input.brakeF > 0.3)) this.man = min(1, this.man + H * 3.2);
    else this.man = max(0, this.man - H * 5);
    let P = 0;
    if (this.man > 0) {
      // Balance point: centre of mass over the rear contact, wandering a little.
      const bal = slope + 0.50 + 0.03 * sin(this.time * 2.3), e = bal - pitch;
      P = clamp(this.Ip * (e * 55 - rate * 13) - this.contactPitch * 0.9, -420, 420) * this.man;
      this.manT = wF.contact ? 0 : this.manT + H;
    } else {
      if (this.manT > 0.9) this.finishManual(sp); this.manT = 0;
      if (!wF.contact || !wR.contact) {
        // A wheel that lifts is put back down, unless the rider is asking for it (weight forward or front brake for a nose wheelie).
        const nose = lean > 0.5 || input.brakeF > 0.3, ref = !wF.contact ? min(pitch, slope + 0.04) : nose ? pitch : max(pitch, slope - 0.02), kd = !wF.contact ? 9 : nose ? 6 : 8;
        P = this.Ip * ((ref - pitch) * (wF.contact && !nose ? 45 : 25) - rate * kd);
        // Front wheel off the lip, rear still loaded by it: left alone this bucks the rider over the bars. Riders pull
        // up on the bars and let the rear come up under them, which is what cancelling most of that moment stands for.
        if (!wF.contact) P -= this.contactPitch * 0.85;
        P = clamp(P, -500, 1000);
        // Nosing over the front: throw the hips back.
        if (wF.contact && pitch - slope < -0.18) P = clamp(this.Ip * ((slope - 0.1 - pitch) * 45 - rate * 11), 0, 520);
      }
      // A turned front wheel drags backwards and tries to tip the bike over it. The rider sits back against that.
      if (wF.contact && sp > 2) P += 0.5 * M * min(12, abs(this.aLat)) * abs(sin(this.steer)) * NOM_H * 1.1;
    }
    if (P !== 0) { this.Tx -= R[0] * P; this.Ty -= R[3] * P; this.Tz -= R[6] * P; }
    return this.steer;
  }

  finishManual(sp) {
    const t = { name: 'Manual', points: Math.round(this.manT * 90 / 10) * 10, time: this.manT };
    this.emit('trick', t);
  }

  // ---------------------------------------------------------------- contacts: suspension + tyres
  contacts(steer, drive, bF, bR) {
    const R = this.R, cy = this.cy, cz = this.cz; let up = 0, tipR = 0, tipP = 0;
    for (let i = 0; i < 2; i++) {
      const w = this.w[i], uX = R[1] * w.uy + R[2] * w.uz, uY = R[4] * w.uy + R[5] * w.uz, uZ = R[7] * w.uy + R[8] * w.uz;
      const ly = w.ay - cy, lz = w.az - cz;
      const hx0 = this.x + R[1] * ly + R[2] * lz, hy0 = this.y + R[4] * ly + R[5] * lz, hz0 = this.z + R[7] * ly + R[8] * lz; // axle, unsagged
      const hx = hx0 + uX * w.x, hy = hy0 + uY * w.x, hz = hz0 + uZ * w.x;
      // Ground under the tyre's lowest point; the wheel is a torus, so its underside moves sideways with lean.
      const Xx = R[0], Xy = R[3], Xz = R[6]; let nx = w.nx, ny = w.ny, nz = w.nz, wx, wy, wz, cl;
      { const d = nx * Xx + ny * Xy + nz * Xz; wx = nx - d * Xx; wy = ny - d * Xy; wz = nz - d * Xz; cl = sqrt(wx * wx + wy * wy + wz * wz); if (cl < 1e-3) { wx = R[1]; wy = R[4]; wz = R[7]; cl = 1; } wx /= cl; wy /= cl; wz /= cl; }
      const rc = w.r - w.t;
      let bx = hx - wx * rc - nx * w.t, bz = hz - wz * rc - nz * w.t;
      const g = this.ground; g.probe(bx, bz); nx = g.nx; ny = g.ny; nz = g.nz;
      { const d = nx * Xx + ny * Xy + nz * Xz; wx = nx - d * Xx; wy = ny - d * Xy; wz = nz - d * Xz; cl = sqrt(wx * wx + wy * wy + wz * wz); if (cl < 1e-3) { wx = R[1]; wy = R[4]; wz = R[7]; cl = 1; } wx /= cl; wy /= cl; wz /= cl; }
      bx = hx - wx * rc - nx * w.t; const by = hy - wy * rc - ny * w.t; bz = hz - wz * rc - nz * w.t;
      // Rolling direction on the ground (left x normal), turned by the bars at the front.
      let fx = Xy * nz - Xz * ny, fy = Xz * nx - Xx * nz, fz = Xx * ny - Xy * nx; { const l = 1 / (sqrt(fx * fx + fy * fy + fz * fz) || 1); fx *= l; fy *= l; fz *= l; }
      if (i === 0 && steer !== 0) { const c = cos(steer), s = sin(steer), tx = ny * fz - nz * fy, ty = nz * fx - nx * fz, tz = nx * fy - ny * fx; fx = fx * c + tx * s; fy = fy * c + ty * s; fz = fz * c + tz * s; }
      // Deepest point along the tyre arc: this is what lets the wheel climb a kerb instead of tripping over it.
      const rv = rc * cl + w.t, y0 = g.y, rough = w.rough;
      let bestJ = 3, best = -1e9, pm = 0, pp = 0, last = 0, cur = 0;
      // Quick reject when well clear.
      if (by - y0 < 0.5) {
        for (let j = 0; j < 7; j++) {
          const o = PROFILE[j], gxp = bx + fx * o, gzp = bz + fz * o, gh = j === 3 ? g.height(bx, bz) : g.height(gxp, gzp);
          const lift = rv * (1 - sqrt(max(0, 1 - (o / w.r) * (o / w.r))));
          last = cur; cur = (gh - (by + fy * o)) * ny - lift;
          if (cur > best) { best = cur; bestJ = j; pm = j ? last : -1e9; pp = -1e9; } else if (j === bestJ + 1) pp = cur;
        }
      } else best = (y0 - by) * ny;
      let off = PROFILE[bestJ];
      if (bestJ > 0 && bestJ < 6 && pp > -1e8) {                                          // parabola through the best three
        const den = pm - 2 * best + pp; if (den < -1e-7) { const t = clamp(0.5 * (pm - pp) / den, -0.5, 0.5); off += t * 0.087; best -= 0.25 * (pm - pp) * t; }
      }
      const st = clamp(off / w.r, -0.75, 0.75), ct = sqrt(1 - st * st);
      // Contact normal is the tyre's own radius at that point.
      const cnx = nx * ct - fx * st, cny = ny * ct - fy * st, cnz = nz * ct - fz * st;
      const rfx = fx * ct + nx * st, rfy = fy * ct + ny * st, rfz = fz * ct + nz * st;
      let pen = best * ct;
      if (rough > 0 && pen > -0.02) { const a = (bx + bz * 0.7) * 9.0, b = (bz - bx * 0.6) * 13.7; pen += rough * (0.006 + 0.011 * this.state.chop) * (sin(a) + sin(b * 1.31 + a * 0.4)) * min(1, abs(w.omega) * 0.2); }

      // Suspension in series with the tyre. The wheel is light enough to treat as massless, which makes this a
      // one-dimensional implicit solve: spring(x) + damper = tyre(pen). Unconditionally stable, no wheel chatter.
      let x = w.x, N = 0; const uc = max(0.25, uX * cnx + uY * cny + uZ * cnz), xp = w.x;
      if (w.rigid) {
        N = pen > 0 ? KT * pen * (1 + 9 * pen) + CT * 1.4 * clamp((pen - w.pen) / H, -2, 4) : 0;
      } else {
        for (let it = 0; it < 5; it++) {
          const p = pen - uc * (x - xp), Tt = p > 0 ? KT * p : 0, vd = (x - xp) / H;
          const c = vd > 0 ? w.cC / (1 + vd * 0.30) + 60 : w.cR, q = x / w.travel;
          let k = w.k * (1 + 3.6 * q * q * q); if (q > 0.9) k += 45000 + 4.4e6 * (q - 0.9) * w.travel;
          const e = w.spring(x) + c * vd - uc * Tt, de = k + c / H + (p > 0 ? uc * uc * KT : 0);
          x -= e / de; if (x < 0) x = 0; else if (x > w.travel) x = w.travel;
        }
        const p = pen - uc * (x - xp); N = p > 0 ? KT * p + CT * clamp((p - w.pen) / H, -2, 4) : 0; w.pen = p; w.x = x;
      }
      if (w.rigid) { w.pen = pen; w.x = 0; }
      if (N < 0) N = 0; else if (N > 9500) N = 9500;
      const contact = N > 0; w.contact = contact; w.N = N;
      w.nx = nx; w.ny = ny; w.nz = nz; w.fwx = fx; w.fwy = fy; w.fwz = fz;
      const px = bx + fx * off, py = by + fy * off, pz = bz + fz * off; w.px = px; w.py = py; w.pz = pz;

      // --- velocities. Subtract the rider shifting on the bike: the frame moves opposite to the body's mass.
      const ddx = R[1] * this.cyd + R[2] * this.czd, ddy = R[4] * this.cyd + R[5] * this.czd, ddz = R[7] * this.cyd + R[8] * this.czd;
      const ax = hx - this.x, ay = hy - this.y, az = hz - this.z, ex = px - this.x, ey = py - this.y, ez = pz - this.z;
      const hvx = this.vx - ddx + this.oy * az - this.oz * ay, hvy = this.vy - ddy + this.oz * ax - this.ox * az, hvz = this.vz - ddz + this.ox * ay - this.oy * ax;
      const pvx = this.vx - ddx + this.oy * ez - this.oz * ey, pvy = this.vy - ddy + this.oz * ex - this.ox * ez, pvz = this.vz - ddz + this.ox * ey - this.oy * ex;
      const lX = ny * fz - nz * fy, lY = nz * fx - nx * fz, lZ = nx * fy - ny * fx;         // left, on the ground
      const vr = hvx * rfx + hvy * rfy + hvz * rfz, vl = pvx * lX + pvy * lY + pvz * lZ;
      w.vx = vr; w.vlat = vl;

      // --- wheel spin: drive, brake (which can hold the wheel still), tyre reaction
      const r = w.r; let om = w.omega;
      const T = w.tyre; T.update(H, vr - om * r, vl, max(abs(vr), abs(om * r)), N, w.N0, w.mu * (1 - 0.25 * this.wob), w.slide);
      let brake = 0;
      if (i === 0) {
        if (!this.crashed) {
          // An expert's front finger: ease off as the back wheel gets light or the front starts to skid.
          const light = smooth(0.04, 0.3, this.w[1].N / this.w[1].N0) , lim = max(0.12, this.airMode ? 1 : light) * (abs(T.kappa) > 0.13 ? 0.7 : 1);
          this.brF += (lim - this.brF) * (1 - exp(-(lim < this.brF ? 40 : 6) * H));
          brake = bF * 760 * r * this.brF;
        }
      } else { brake = bR * 620 * r; om += drive * r * H / w.I; }
      om -= T.fx * r * H / w.I;                                                            // fx > 0 pushes the bike forward, slowing the wheel
      brake *= this.spec.brake || 1; const dB = (brake + 0.25) * H / w.I; w.locked = false;
      if (abs(om) <= dB) { om = 0; w.locked = brake > 5; } else om -= om > 0 ? dB : -dB;
      if (abs(om) > 120) om = om > 0 ? 120 : -120;
      w.omega = om; w.spin = (w.spin + om * H) % TAU;

      if (contact) {
        const roll = w.crr * N * clamp(vr * 6, -1, 1), fl = T.fx - roll, ft = T.fy;
        const Fx = cnx * N + rfx * fl + lX * ft, Fy = cny * N + rfy * fl + lY * ft, Fz = cnz * N + rfz * fl + lZ * ft;
        w.Fx = Fx; w.Fy = Fy; w.Fz = Fz;
        this.FX += Fx; this.FY += Fy; this.FZ += Fz;
        const tx = ey * Fz - ez * Fy, ty = ez * Fx - ex * Fz, tz = ex * Fy - ey * Fx;
        this.Tx += tx; this.Ty += ty; this.Tz += tz;
        up += Fx * R[1] + Fy * R[4] + Fz * R[7];
        tipR -= tx * R[2] + ty * R[5] + tz * R[8]; tipP -= tx * R[0] + ty * R[3] + tz * R[6];
        const lh = sqrt(fx * fx + fz * fz) || 1, sl = asin(clamp(fy, -1, 1)); if (i === 0) this.slopeF = sl; else this.slopeR = sl; void lh;
      } else { w.Fx = w.Fy = w.Fz = 0; }
    }
    this.contactRoll = tipR; this.contactPitch = tipP; this.supUp = up;
    const Mg = this.M * G, l = up / Mg; this.load += (l - this.load) * (1 - exp(-30 * H));
    // Measured lateral acceleration and effective gravity, for the balance controller.
    if (this.w[0].contact || this.w[1].contact) {
      let lx = R[8], lz = -R[2], ll = sqrt(lx * lx + lz * lz) || 1; const al = (this.FX * lx + this.FZ * lz) / ll / this.M, k = 1 - exp(-22 * H);
      this.aLat += (al - this.aLat) * k; this.gv += ((this.FY / this.M + G) - this.gv) * (1 - exp(-5 * H));
      this.legFF += (clamp(up * RIDER / this.M, 0, 1.9 * RIDER * G) - this.legFF) * (1 - exp(-4.5 * H));
    } else { this.aLat *= 1 - 6 * H; this.gv += (G - this.gv) * (1 - exp(-5 * H)); this.legFF *= 1 - 14 * H; }
  }

  // ---------------------------------------------------------------- frame, bars and rider against the ground
  bodyContacts() {
    const R = this.R, first = this.crashed ? 0 : 0;
    this.bash = max(0, this.bash - H * 3);
    for (let i = first; i < BODY.length; i++) {
      const b = BODY[i]; if (this.crashed && (b[3] === 'head' || b[3] === 'hip')) continue;
      const drop = !this.crashed && b[3] === 'head' ? this.h : 0;
      const ly = (b[3] === 'bash' ? this.bashY : b[1] + drop) - this.cy, lz = b[2] - this.cz, ex = R[0] * b[0] + R[1] * ly + R[2] * lz, ey = R[3] * b[0] + R[4] * ly + R[5] * lz, ez = R[6] * b[0] + R[7] * ly + R[8] * lz;
      const px = this.x + ex, py = this.y + ey, pz = this.z + ez;
      const g = this.ground; let gh = g.height(px, pz); if (py > gh + 0.02) continue;
      g.probe(px, pz); const pen = (g.y - py) * g.ny; if (pen <= 0) continue;
      const nx = g.nx, ny = g.ny, nz = g.nz;
      const vx = this.vx + this.oy * ez - this.oz * ey, vy = this.vy + this.oz * ex - this.ox * ez, vz = this.vz + this.ox * ey - this.oy * ex, vn = vx * nx + vy * ny + vz * nz;
      if (!this.crashed) {
        if (b[3] === 'pedal') continue;                                                    // a pedal strike is noise, not a fall
        if (b[3] !== 'bash') {
          const f = -(R[1] * nx + R[4] * ny + R[7] * nz), fwd = R[2] * nx + R[5] * ny + R[8] * nz;
          this.crash(fwd < -0.6 ? 'otb' : f > 0.3 ? 'flip' : abs(fwd) > 0.7 ? 'flip' : 'lowside', max(0, -vn)); return;
        }
        if (this.bash === 0 && vn < -1.2) { this.bash = 1; this.wob = max(this.wob, 0.6); this.emit('bash', { impact: -vn }); if (vn < -6.5) { this.crash('case', -vn); return; } }
      }
      const m = this.crashed ? this.mb : this.M, k = m * 900, c = m * 22; let N = clamp(k * pen - c * vn, 0, m * 260);
      const sx = vx - vn * nx, sy = vy - vn * ny, sz = vz - vn * nz, vs = sqrt(sx * sx + sy * sy + sz * sz), f = -N * (this.crashed ? 0.62 : 0.4) / max(vs, 0.4);
      const Fx = nx * N + sx * f, Fy = ny * N + sy * f, Fz = nz * N + sz * f;
      this.FX += Fx; this.FY += Fy; this.FZ += Fz; this.Tx += ey * Fz - ez * Fy; this.Ty += ez * Fx - ex * Fz; this.Tz += ex * Fy - ey * Fx;
    }
  }

  integrate() {
    const R = this.R, m = 1 / this.M;
    const axw = this.FX * m, ayw = this.FY * m, azw = this.FZ * m;
    this.axw = axw; this.ayw = ayw; this.azw = azw;
    this.vx += axw * H; this.vy += ayw * H; this.vz += azw * H;
    // Torque and angular velocity in the body frame, with the gyroscopic term; wheel spin adds a little of its own.
    let wx = this.ox * R[0] + this.oy * R[3] + this.oz * R[6], wy = this.ox * R[1] + this.oy * R[4] + this.oz * R[7], wz = this.ox * R[2] + this.oy * R[5] + this.oz * R[8];
    const tx = this.Tx * R[0] + this.Ty * R[3] + this.Tz * R[6], ty = this.Tx * R[1] + this.Ty * R[4] + this.Tz * R[7], tz = this.Tx * R[2] + this.Ty * R[5] + this.Tz * R[8];
    const Lw = this.w[0].I * this.w[0].omega + this.w[1].I * this.w[1].omega, Ip = this.Ip, Iy = this.Iy, Ir = this.Ir;
    const ax = (tx - (Ir - Iy) * wy * wz) / Ip, ay = (ty - (Ip - Ir) * wz * wx - Lw * wz) / Iy, az = (tz - (Iy - Ip) * wx * wy + Lw * wy) / Ir;
    wx += ax * H; wy += ay * H; wz += az * H;
    if (this.crashed) { const d = 1 - 0.5 * H; wx *= d; wy *= d; wz *= d; }
    const wl = wx * wx + wy * wy + wz * wz; if (wl > 900) { const s = 30 / sqrt(wl); wx *= s; wy *= s; wz *= s; }
    this.ox = R[0] * wx + R[1] * wy + R[2] * wz; this.oy = R[3] * wx + R[4] * wy + R[5] * wz; this.oz = R[6] * wx + R[7] * wy + R[8] * wz;
    if (!this.crashed) {
      // Rider mass against the bike, along the bike's up axis: legs push one way on each. The combined centre of
      // mass is untouched by this, exactly as it should be; only the wheels can move that.
      const rel = this.legF * (1 / RIDER + 1 / this.mb) - (this.supUp || 0) / this.mb;
      this.hd += rel * H; this.h += this.hd * H;
      if (this.h > LEG_MAX) { this.h = LEG_MAX; if (this.hd > 0) this.hd = 0; } else if (this.h < LEG_MIN) { this.h = LEG_MIN; if (this.hd < 0) this.hd = 0; }
    }
    this.x += this.vx * H; this.y += this.vy * H; this.z += this.vz * H;
    const q = this.q, hx = this.ox * H * 0.5, hy = this.oy * H * 0.5, hz = this.oz * H * 0.5, X = q._x, Y = q._y, Z = q._z, W = q._w;
    let a = X + hx * W + hy * Z - hz * Y, b = Y + hy * W + hz * X - hx * Z, c = Z + hz * W + hx * Y - hy * X, d = W - hx * X - hy * Y - hz * Z;
    const n = 1 / sqrt(a * a + b * b + c * c + d * d); q.set(a * n, b * n, c * n, d * n);
    // Safety net: never end up under the mountain, whatever happened above.
    this.toMatrix(); this.updateCom(); this.origin();
    const under = this.ground.height(this.cpx, this.cpz) - this.cpy;
    if (under > 0.45 && this.R[4] > 0.2) { this.y += under - 0.3; if (this.vy < 0) this.vy *= 0.3; if (!this.crashed) { if (under > 0.8) this.crash('case', 8); } }
  }

  // ---------------------------------------------------------------- air
  takeoff(input) {
    const R = this.R;
    this.airMode = true; this.origin(); this.takeoffY = this.cpy; this.maxH = 0; this.man = 0;
    if (this.manT > 0.9) this.finishManual(0); this.manT = 0;
    // Hand the current rotation over to the air model so nothing jumps.
    this.th = asin(clamp(R[5], -1, 1)); this.ps = atan2(R[2], R[8]); this.ph = this.lean;
    const cp = max(0.3, cos(this.th)); void cp;
    this.thR = -(this.ox * cos(this.ps) - this.oz * sin(this.ps)); this.psR = this.oy; this.phR = this.leanRate;
    this.th0 = this.th; this.ps0 = this.ps; this.wh = this.whR = this.tb = this.tbR = 0;
    this.axB = this.axS = this.axHold = 0; this.refOk = false; this.ahx = sin(this.ps); this.ahz = cos(this.ps); this.f.axB = this.f.axS = this.f.axW = this.f.styleT = this.f.holdT = 0; this.f.style = null; this.state.trick.style = null;
    this.tw = this.twG = this.bs = this.bsG = 0;
    this.flipDir = this.spinDir = 0; this.f.flip = this.f.spin = this.f.whip = this.f.table = 0; this.flipT0 = 0;
    this.zone = this.crashed ? null : this.landingZone();
    this.tLand = -1; this.predictLanding(true); this.launchV = this.vy; this.announced = false;
  }

  /** One rotation axis: ease in while asked, then coast and check the rotation so it finishes on a multiple of a full turn. */
  rotate(cur, rate, goal0, inp, dir, start, top, tL) {
    // returns desired rate; goal0 is the un-rotated landing angle. Uses this._dir as an out-parameter.
    const done = cur - start;
    if (abs(inp) > 0.25 && (dir === 0 || Math.sign(inp) === dir || abs(done) < 0.5)) {
      const d = inp > 0 ? 1 : -1, first = d > 0 ? goal0 + TAU * Math.max(1, Math.ceil((cur - goal0 + 0.15) / TAU)) : goal0 - TAU * Math.max(1, Math.ceil((goal0 - cur + 0.15) / TAU));
      if (this.assist > 0.8 && dir === 0 && abs(first - cur) / top > tL * 1.55 && tL < 3.9) { this._dir = 0; return clamp(inp * 0.8, -0.8, 0.8); } // strong guidance will not let you start what you cannot finish; below 80% that is your call
      if (dir === 0 && this.assist > 0.02 && abs(first - cur) / (top * RUSH) + 0.47 > tL) { this._dir = 0; return clamp(inp * 0.6, -0.6, 0.6); }      // no human could get round in time
      dir = d;
    }
    this._dir = dir; if (dir === 0) return null;
    // Next complete rotation ahead of us, and whether there is time for the one after.
    let g = dir > 0 ? goal0 + TAU * Math.max(1, Math.ceil((cur - goal0 - 0.25) / TAU)) : goal0 - TAU * Math.max(1, Math.ceil((goal0 - cur - 0.25) / TAU));
    let rem = (g - cur) * dir; const active = inp * dir > 0.25;
    if (!active && abs(done) < (rem / (top * RUSH) < tL - 0.1 ? 0.5 : 1.5) && abs(rate) < top * 0.75) { this._dir = 0; return null; }              // let go early: abort back to level
    if (active && rem < 1.1 && (rem + TAU) / top < (this.zone?.over ? tL - 0.46 : tL * 0.98)) return dir * top;                             // room for another
    let need = rem / max(0.1, tL - (rem > 2 ? 0.22 : 0.12)); if (need > top * 0.9) need *= 1.3;                               // aim to be round early: getting up to speed takes time
    let r = active ? max(top, min(need, top * RUSH)) : clamp(need, top * 0.45, top * RUSH);      // short of time, the rider whips it round quicker
    r = min(r, 0.12 + rem * 7.5); if (rem < 0) r = max(-1.5, rem * 5);                                      // open up and spot it
    return dir * r;
  }

  /** Tailwhips and barspins: whole turns only. One starts if there is time to finish it, and holding the key adds another while there is time for that too. */
  whirl(cur, goal, on, top, tL) {
    if (on && goal - cur < 1.0 && (goal - cur + TAU) / top < tL - 0.22) goal += TAU;
    const rem = goal - cur, eased = min(top, 1.2 + rem * 10, 3 + 26 * (cur - (goal - TAU) + 0.02)); return [rem <= 0 ? goal : min(goal, cur + max(eased, rem / max(0.05, tL - 0.12) * 0.9) * H), goal];
  }

  /** Heading error to the trail a little way past us, refreshed a few times a flight. False when this flight is not along a trail. */
  sampleAir(w, st) {
    if ((this.airN = (this.airN || 0) + 1) % 12 !== 1) return this.airOn; this.airOn = false; if (!w.trailPoint) return false;
    const o = this.airS ||= {}; w.sample(this.cpx, this.cpz, o); if (!(o.trailId >= 0) || abs(o.d) > 5) return false;
    const a = this.tpA, hs = sqrt(this.vx * this.vx + this.vz * this.vz); w.trailPoint(o.trailId, o.s + 4 + hs * 0.7, a); if (this.vx * a.tx + this.vz * a.tz < 0.7 * hs) return false;
    this.airE = wrap(atan2(a.x - this.cpx, a.z - this.cpz) - atan2(this.vx, this.vz)); return this.airOn = true;
  }

  air(input, sp) {
    const R = this.R, tL = this.tLand > 0 ? (this.tLand -= H, max(this.tLand, 0.001)) : 1;
    const hs = sqrt(this.vx * this.vx + this.vz * this.vz), pre = !!input.preload, t = this.airT;
    this.origin();
    // --- targets: nose along the arc, then matching the landing; heading along the travel
    // A rider throws their weight to drift a jump back on line. Worth a fraction of a turn: enough to straighten a crooked take-off.
    if (hs > 3) {
      const st = this.state, w = this.world; let g = -clamp(input.steer || 0, -1, 1) * 0.10;
      if (this.sampleAir(w, st)) g += clamp(this.airE * 1.6, -0.34, 0.34) * max(this.hands, this.assist * min(1, abs(input.steer || 0) * 2));
      const c = cos(g * H), q = sin(g * H), x = this.vx * c + this.vz * q; this.vz = this.vz * c - this.vx * q; this.vx = x;
    }
    // Dirt jumps: a good rider pumps or squashes each lip so the wheels meet the steep of the landing. Too far and the bike is held back, a touch short and
    // it is stretched out. Nothing happens when you are on target, and coming in far too slow still cases.
    this.zoneOn = false; if (this.zone && hs > 2) {
      const ux = this.vx / hs, uz = this.vz / hs, yw = this.y, need = p => { const q = this.vy * this.vy + 2 * G * (yw - p.y); return q <= 0 ? 99 : ((p.x - this.x) * ux + (p.z - this.z) * uz) / max(0.08, (this.vy + sqrt(q)) / G); };
      const over = this.zone.over ? need(this.zone.over) : 0, b = max(need(this.zone.lo), over < 90 && over > 0 ? over : 0), a = max(need(this.zone.hi), b + 0.05), e = hs > a && a > 0 ? a - hs : hs < b && b < 99 ? b - hs : 0; this.zoneOn = abs(e) < 1.2;
      if (e !== 0 && e < hs * 0.22 + 0.3 && tL > 0.06) { const k = clamp(e * 7, -5.5, 2.5) * H; this.vx += ux * k; this.vz += uz * k; }
    }
    const path = atan2(this.vy, max(hs, 1)), lny = this.lny ?? 1;
    const hx = sin(this.psGoalYaw = hs > 1.5 ? atan2(this.vx, this.vz) : this.ps0), hz = cos(this.psGoalYaw);
    const aimed = this.zone && this.zoneOn, landPitch = aimed ? this.zone.pitch : Math.atan(-((this.lnx || 0) * hx + (this.lnz || 0) * hz) / max(0.2, lny)), near = 1 - (aimed ? smooth(0.18, 0.95, tL) : smooth(0.25, 0.75, tL));
    const lead = clamp(input.lean || 0, -1, 1);
    const thT = clamp(path * 0.62 * (1 - near) + (landPitch + 0.03) * near, -1.2, 1.0) - lead * 0.28 * (1 - near * 0.6);
    const tuck = pre ? 1.16 : 1, flipTop = FLIP_RATE * this.airAgile * tuck, spinTop = SPIN_RATE * this.airAgile * tuck;

    // --- flip. Rider torque eases in; tucking (preload) turns faster, letting go opens the body up to spot the landing.
    // While spinning, leaning back or forward tips the spin axis instead of starting a flip: back = cork, forward = bio, a pull to the side = flatspin.
    const spinIn = clamp(input.spin || 0, -1, 1), flipIn = clamp(input.flip || 0, -1, 1), flipBusy = this.flipDir !== 0 && abs(this.th - this.th0) > 0.5, offAxis = !flipBusy && (this.spinDir !== 0 || abs(spinIn) > 0.25);
    if (offAxis) {
      const open = smooth(0.30, 0.55, tL), bt = abs(flipIn) > 0.25 ? Math.sign(flipIn) * 0.86 : (this.axHold || 0) * 0.86, st = abs(input.whip || 0) > 0.25 ? Math.sign(input.whip) * 1.2 : 0;
      if (abs(flipIn) > 0.25) this.axHold = Math.sign(flipIn);
      const k2 = 1 - exp(-5.5 * H); this.axB += (bt * (st ? 0.3 : 1) * open - this.axB) * k2; this.axS += (st * open - this.axS) * k2;
    } else { const k2 = exp(-6 * H); this.axB *= k2; this.axS *= k2; this.axHold = 0; }
    let des = this.rotate(this.th, this.thR, landPitch + 0.03, offAxis ? 0 : flipIn, this.flipDir, this.th0, flipTop, tL); this.flipDir = this._dir;
    let k = 8.5;
    if (des === null) {
      const w = thT + TAU * Math.round((this.th - thT) / TAU), e = w - this.th;
      des = clamp(e * (3.2 + 4 * near), -2.6, 2.6); k = 4 + 6 * near;
    } else if (abs(des) < abs(this.thR)) k = 11; else if (abs(des) > flipTop * 1.05) k = 14;
    this.thR += (des - this.thR) * (1 - exp(-k * H)); this.th += this.thR * H;

    // --- spin (+ input = right = yaw decreasing)
    const psTgt = this.psGoalYaw; let base = psTgt + TAU * Math.round((this.ps0 - psTgt) / TAU);
    des = this.rotate(this.ps, this.psR, base, -clamp(input.spin || 0, -1, 1), this.spinDir, this.ps0, spinTop, tL); this.spinDir = this._dir; k = 8.5;
    if (des === null) {
      const e = wrap(psTgt - this.ps - clamp(input.steer || 0, -1, 1) * 0.30 * (1 - 0.35 * near));         // point the front wheel where you are about to go
      des = clamp(e * (3 + 5 * near), -3, 3); k = 5 + 6 * near;
    } else if (abs(des) < abs(this.psR)) k = 11; else if (abs(des) > spinTop * 1.05) k = 14;
    this.psR += (des - this.psR) * (1 - exp(-k * H)); this.ps += this.psR * H;

    // --- lean settles toward upright, or part-way to a banked landing
    const crossL = (this.lnx || 0) * hz - (this.lnz || 0) * hx, phT = clamp(atan2(crossL, lny), -0.9, 0.9) * 0.75 * near - clamp(input.steer || 0, -1, 1) * 0.26 * (this.spinDir || this.flipDir ? 0 : 1);
    this.phR += ((phT - this.ph) * 26 - this.phR * 9) * H; this.ph += this.phR * H;

    // --- whip and tabletop: the bike thrown sideways under the rider, sprung back before landing
    let wIn = offAxis ? 0 : clamp(input.whip || 0, -1, 1), tIn = input.grab ? 1 : 0; const flipping = this.flipDir !== 0 || this.spinDir !== 0;
    if (abs(wIn) > 0.2) this.tabSide = Math.sign(wIn);
    const back = smooth(0.20, 0.46, tL); wIn *= back * (tIn ? 0.35 : 1) * (flipping ? 0.75 : 1); tIn *= back * this.tabSide;
    if (tL < 0.46 && t < 0.3) { wIn *= 0.3; tIn *= 0.3; }
    const ws = 7.2 * this.airAgile, wr = abs(wIn) < abs(this.wh) ? 10 : ws, tr = abs(tIn) < abs(this.tb) ? 10 : ws;
    this.whR += ((wIn - this.wh) * wr * wr - this.whR * 1.7 * wr) * H; this.wh += this.whR * H;
    this.tbR += ((tIn - this.tb) * tr * tr - this.tbR * 1.7 * tr) * H; this.tb += this.tbR * H;
    const dy = this.wh * WHIP_YAW + this.tb * TABLE_YAW, dr = this.wh * WHIP_ROLL + this.tb * TABLE_ROLL;
    const dyR = this.whR * WHIP_YAW + this.tbR * TABLE_YAW, drR = this.whR * WHIP_ROLL + this.tbR * TABLE_ROLL;

    { const ready = t > 0.10 && !tIn; [this.tw, this.twG] = this.whirl(this.tw, this.twG, ready && !!input.tail, 10.5 * this.airAgile, tL); [this.bs, this.bsG] = this.whirl(this.bs, this.bsG, ready && !!input.bars, 14.5 * this.airAgile, tL); this.f.tail = this.tw; this.f.bars = this.bs; }

    // --- the body tracks that reference through a stiff but finite servo
    const Y = this.ps + dy, P = this.th, L = clamp(this.ph + dr, -1.75, 1.75), q = this.q, sx = q._x, sy = q._y, sz = q._z, sw = q._w;
    this.setYPR(Y, P, L); let ex = q._x, ey = q._y, ez = q._z, ew = q._w; q.set(sx, sy, sz, sw);
    const tilted = abs(this.axB) + abs(this.axS) > 0.02;
    if (tilted) {          // swing the whole attitude round a tipped axis: ref = R(axis, a) * R(up, -a) * ref
      const a = this.ps - this.ps0, sb = sin(this.axB), sd = sin(this.axS), up = sqrt(max(0.02, 1 - min(0.98, sb * sb + sd * sd))), l = 1 / sqrt(up * up + sb * sb + sd * sd), ch = cos(a / 2), sh = sin(a / 2);
      const nx = (-this.ahx * sb + this.ahz * sd) * l * sh, ny = up * l * sh, nz = (-this.ahz * sb - this.ahx * sd) * l * sh;
      const bx = -nz * sh, by = ny * ch - ch * sh, bz = nx * sh, bw = ch * ch + ny * sh, ax = nx * ch + bx, aw = bw, ay = by, az = nz * ch + bz;      // R(axis,a) * R(up,-a)
      const x = aw * ex + ax * ew + ay * ez - az * ey, y = aw * ey - ax * ez + ay * ew + az * ex, z = aw * ez + ax * ey - ay * ex + az * ew, w = aw * ew - ax * ex - ay * ey - az * ez; ex = x; ey = y; ez = z; ew = w;
    }
    // error = ref * conj(q) as a rotation vector
    let vx = -ew * sx + ex * sw - ey * sz + ez * sy, vy = -ew * sy + ey * sw - ez * sx + ex * sz, vz = -ew * sz + ez * sw - ex * sy + ey * sx, vw = ew * sw + ex * sx + ey * sy + ez * sz;
    if (vw < 0) { vx = -vx; vy = -vy; vz = -vz; }
    const cY = cos(Y), sY = sin(Y), cP = cos(P), sP = sin(P), yr = this.psR + dyR, pr = this.thR, rr = this.phR + drR;
    // d/dt of yaw(Y) * pitch(P, nose up) * roll(L, left): axes +Y, -left, -forward
    let wx = -cY * pr - sY * cP * rr + vx * 2 * 11, wy = yr - sP * rr + vy * 2 * 11, wz = sY * pr - cY * cP * rr + vz * 2 * 11;
    if (tilted && this.refOk) {   // feed the true rotation rate of the tipped frame forward
      const px = this.rx, py = this.ry, pz = this.rz, pw = this.rw, sg = ew * pw + ex * px + ey * py + ez * pz < 0 ? -2 / H : 2 / H;
      wx = (-ew * px + ex * pw - ey * pz + ez * py) * sg + vx * 22; wy = (-ew * py + ey * pw - ez * px + ex * pz) * sg + vy * 22; wz = (-ew * pz + ez * pw - ex * py + ey * px) * sg + vz * 22;
    }
    this.rx = ex; this.ry = ey; this.rz = ez; this.rw = ew; this.refOk = true;
    const g = 1 - exp(-26 * H); this.ox += (wx - this.ox) * g; this.oy += (wy - this.oy) * g; this.oz += (wz - this.oz) * g;
    this.steer += (clamp(-this.wh * 0.5 - this.tb * 0.7, -0.8, 0.8) - this.steer) * (1 - exp(-9 * H));
    this.wob = max(0, this.wob - H);

    // --- trick bookkeeping
    if (abs(this.psR) > 1) { const w2 = abs(this.psR) * H; this.f.axB += this.axB * w2; this.f.axS += abs(this.axS) * w2; this.f.axW += w2; }
    const sty = input.style && t > 0.15 && !(this.tLand > 0 && this.tLand < 0.3) ? input.style : null; this.state.trick.style = sty; if (sty) { this.f.style = sty; this.f.styleT += H; } if (abs(this.wh) > 0.5 || abs(this.tb) > 0.5) this.f.holdT += H;
    const f = this.f; f.flip = this.th - this.th0; f.spin = this.ps - this.ps0; if (abs(this.wh) * WHIP_YAW > abs(f.whip)) f.whip = this.wh * WHIP_YAW; if (abs(this.tb) * TABLE_ROLL > abs(f.table)) f.table = this.tb * TABLE_ROLL;
    const hgt = this.y - NOM_H - this.ground.height(this.x, this.z); if (hgt > this.maxH) this.maxH = hgt;
    if (!this.announced && t > 0.14) { this.announced = true; this.emit('takeoff', { speed: sp, vy: this.launchV, airTime: this.tLand + t, popped: this.popT < 0.5 }); }
  }

  // ---------------------------------------------------------------- landing
  touchdown(input) {
    const R = this.R, t = this.airT, w = this.w[0].contact ? this.w[0] : this.w[1];
    this.airMode = false; this.steerIn = clamp(-(input.steer || 0), -1, 1) * 0.8;
    this.gx = w.nx; this.gy = w.ny; this.gz = w.nz;
    const nx = w.nx, ny = w.ny, nz = w.nz, vn = -(this.vx * nx + this.vy * ny + this.vz * nz);
    if (t < 0.22) { this.tLand = -1; return; }
    this.landT = 0;
    const upDot = R[1] * nx + R[4] * ny + R[7] * nz, fDot = R[2] * nx + R[5] * ny + R[8] * nz, lDot = R[0] * nx + R[3] * ny + R[6] * nz;
    // Nose attitude against the slope, sideways angle against the travel, and how far over the bike is.
    const pe = upDot < 0 ? (fDot > 0 ? PI - asin(fDot) : -PI - asin(fDot)) : asin(clamp(fDot, -1, 1));
    const tvx = this.vx + nx * vn, tvy = this.vy + ny * vn, tvz = this.vz + nz * vn, tv = sqrt(tvx * tvx + tvy * tvy + tvz * tvz);
    const yawE = tv > 2 ? Math.acos(clamp((R[2] * tvx + R[5] * tvy + R[8] * tvz) / tv / max(0.2, sqrt(1 - fDot * fDot)), -1, 1)) : 0;
    const roll = asin(clamp(lDot, -1, 1));                                                  // + = tipped to the right of the slope
    const heq = max(0, vn) * max(0, vn) / (2 * G), pl = 0.55 + 0.45 * this.spec.plush, soft = 2.6 * pl, hard = 7.5 * pl;
    const f = this.f; f.airTime = t; f.height = this.maxH;
    let type = null;
    if (pe < -0.98) type = pe < -2 ? 'flip' : 'otb'; else if (pe > 1.12) type = 'flip';
    else if (abs(roll) > 1.12) type = 'lowside'; else if (yawE > 1.2 && tv > 4) type = 'highside';
    else if (heq > hard) type = fDot < -0.2 ? 'otb' : 'case';
    // 0 = perfect, 1 = the edge of what can be saved
    const bad = clamp(max(max(abs(pe + 0.02) - 0.16, 0) / 0.85, max(yawE - 0.2, 0) / 1.0, max(abs(roll) - 0.45, 0) / 0.7, max(heq - soft, 0) / (hard - soft)), 0, 1);
    this.tLand = -1; this.state.trick.active = false; this.manT = 0;
    if (type) { this.crash(type, vn); return; }
    const quality = 1 - bad, clean = bad < 0.3;
    if (!clean) {                                                                          // saved it: wobble and scrub
      this.wob = max(this.wob, min(1, bad * 1.3)); const k = 1 - 0.22 * bad; this.vx *= k; this.vy = this.vy > 0 ? this.vy : this.vy * k; this.vz *= k;
    }
    nameTricks(f, this.tricks);
    const angle = max(yawE, abs(pe + 0.02) * 0.8) * 180 / PI, holding = !!input.style || !!input.grab || abs(input.whip || 0) > 0.25, stomp = clean && angle < 17 && !holding && t > 0.45 && heq < soft * 1.4;
    const e = { airTime: t, height: this.maxH, impact: vn, drop: heq, clean, quality, angle, stomp, tricks: this.tricks.map(x => x.name), score: scoreFlight(this.tricks, t, this.maxH, quality, f.styleT + f.holdT), x: this.cpx, z: this.cpz, pitchError: pe, yawError: yawE };
    for (const tr of this.tricks) if (tr.name !== 'Big Air') this.emit('trick', tr);
    this.emit('land', e);
  }

  // ---------------------------------------------------------------- falling over, pumping, skidding
  checkUpright(pitch, sp) {
    if (this.airMode) return;
    const R = this.R, up = R[1] * this.gx + R[4] * this.gy + R[7] * this.gz, fwd = R[2] * this.gx + R[5] * this.gy + R[8] * this.gz;
    if (up > 0.34) return;
    if (fwd < -0.75) this.crash('otb', sp); else if (fwd > 0.75) this.crash('flip', sp); else this.crash(this.lean * this.beta < 0 && abs(this.beta) > 0.35 ? 'highside' : 'lowside', sp);
  }

  pumpAndSkid(input, sp, bR) {
    // A pump is leg work done against more than body weight: that is energy the bike really gains.
    // Dirt jumps are ridden on the pump alone: working the transitions (go key or crouch held) brings you to the speed the next lip was cut for.
    if (this.airT === 0 && !this.crashed && this.state.trailId >= 0 && (input.brakeF || 0) < 0.1 && (input.brakeR || 0) < 0.1) {
      const t = this.world.trails?.[this.state.trailId]; if (t?.spec?.park && abs(this.samp.d ?? 9) < 2.2) { const u = this.parkPace(t)[min(t.n - 1, this.samp.s | 0)]; if (u > 0) { const a = clamp((u - sp) * 7, -7, 11) * smooth(1.5, 3, sp) * H, k = a / max(sp, 1); this.vx += this.vx * k; this.vy += this.vy * k; this.vz += this.vz * k; if (a > 0) this.pumpDv += a * 0.35; } }
    }
    if (this.rolling && !this.airMode) {                                                  // a roller run has a pace it is happy at: pumping gets you there, not past it
      this.pumpIn *= 1 - smooth(this.rollTop * 0.75, this.rollTop, sp); const a = clamp((this.rollTop - sp) * 1.4, -4, 0) * H, k = a / max(sp, 1); this.vx += this.vx * k; this.vy += this.vy * k; this.vz += this.vz * k;
    }
    if (this.pumpIn > 0.05 && !this.crashed) {                                            // the part of the work the simple leg model cannot pass on
      const a = 8.5 * this.pumpIn * H, k = a / max(sp, 1); this.vx += this.vx * k; this.vy += this.vy * k; this.vz += this.vz * k; this.pumpDv += a;
    }
    if (this.pumpDv > 0.28 && this.pumpIn < 0.05) { this.emit('pump', { energy: 200, quality: clamp(this.pumpDv, 0.4, 1.5), gain: this.pumpDv }); this.pumpDv = 0; this.pumpCd = 0.5; this.pumpE = 0; } else if (this.pumpIn < 0.05) this.pumpDv *= 1 - 1.5 * H;
    if (!this.airMode && this.hd > 0 && this.load > 1.15 && sp > 2.5) this.pumpE += this.legF * this.hd * H; else this.pumpE *= 1 - 5 * H;
    if (this.pumpE > 95 && this.pumpCd <= 0 && !this.pre) { this.emit('pump', { energy: this.pumpE, quality: clamp(this.pumpE / 260, 0.3, 1.5) }); this.pumpCd = 0.45; this.pumpE = 0; }
    const w = this.w, sl = max(w[1].tyre.use, w[0].tyre.use), on = (w[0].contact || w[1].contact) && sp > 2 && sl > 1.6;
    if (on) { if (this.skidT === 0) this.emit('skid', { speed: sp, rear: w[1].tyre.use > 1.6, angle: this.beta || 0 }); this.skidT = 0.25; } else this.skidT = max(0, this.skidT - H);
    for (let i = 0; i < 2; i++) { const q = w[i]; if (!q.rigid && q.x > q.travel * 0.975 && this.time - q.lastBottom > 0.5) { q.lastBottom = this.time; this.emit('bottomout', { wheel: i, load: q.N / q.N0 }); } }
  }

  // ---------------------------------------------------------------- public snapshot
  publish(a) {
    const st = this.state, R = this.R, q = this.q; this.toMatrix();
    st.pos.set(this.ppx + (this.cpx - this.ppx) * a, this.ppy + (this.cpy - this.ppy) * a, this.ppz + (this.cpz - this.ppz) * a);
    st.quat.copy(this.pq).slerp(q, a);
    st.vel.set(this.vx, this.vy, this.vz); st.angVel.set(this.ox, this.oy, this.oz); st.acc.set(this.axw || 0, this.ayw || 0, this.azw || 0);
    st.speed = sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
    st.airTime = this.airMode ? this.airT : 0; st.grounded = !this.airMode;
    for (let i = 0; i < 2; i++) {
      const w = this.w[i], o = st.wheels[i]; o.contact = w.contact; o.compression = w.rigid ? 0 : w.x / w.travel; o.spin = w.spin; o.omega = w.omega;
      o.slipLong = w.contact ? w.omega * w.r - w.vx : 0; o.slipLat = w.contact ? w.vlat : 0; o.load = w.N; o.surface = w.surface; o.point.set(w.px, w.py, w.pz); o.normal.set(w.nx, w.ny, w.nz);
    }
    st.steer = this.steer; st.lean = this.lean; st.crank = this.crankA; st.pedaling = !!this.pedalling;
    st.brakeF = this.bfOut || 0; st.brakeR = this.brOut || 0;
    const r = st.rider; r.fore = clamp(this.fore / 0.15, -1, 1); r.crouch = clamp(-this.h / 0.32 + 0.12, 0, 1); r.load = this.load;
    // In flat turns the bike goes down further than the body; over a whip the body stays above the path.
    const bank = atan2(this.gx * R[8] - this.gz * R[2], this.gy), rel = this.airMode ? 0 : this.lean - bank;
    r.side = clamp(this.airMode ? this.wh * 0.9 + this.tb * 0.8 : -rel * 0.9, -1, 1);
    r.look = clamp(this.airMode ? -(this.wh * WHIP_YAW) : (this.aCmd || 0) / max(3, st.speed) * 0.55 - (this.beta || 0) * -0.6, -1.1, 1.1);
    const tr = st.trick; tr.flip = this.airMode ? this.f.flip : 0; tr.spin = this.airMode ? this.f.spin : 0; tr.whip = this.airMode ? this.wh * WHIP_YAW : 0; tr.table = this.airMode ? this.tb : 0; tr.tail = this.airMode ? this.tw : 0; tr.bars = this.airMode ? this.bs : 0; tr.axis = this.airMode && abs(this.f.spin) > 0.6 ? (abs(this.axS) > 0.55 ? 'Flatspin' : this.axB > 0.35 ? 'Cork' : this.axB < -0.35 ? 'Bio' : '') : ''; if (!this.airMode) tr.style = null;
    if (this.airMode) {
      const act = this.flipDir !== 0 || this.spinDir !== 0 || abs(this.wh) > 0.35 || abs(this.tb) > 0.4; tr.active = act;
      tr.name = !act ? '' : this.flipDir > 0 ? 'Backflip' : this.flipDir < 0 ? 'Front Flip' : this.spinDir !== 0 ? 'Spin' : abs(this.tb) > 0.4 ? 'Tabletop' : 'Whip';
    } else { tr.active = this.manT > 0.35; tr.name = tr.active ? 'Manual' : ''; }
    st.footDown = this.dab > 0.5; st.foot = this.dab * this.dabSide; st.wobble = this.wob; st.slide = this.airMode ? 0 : this.beta || 0; st.stamina = this.stam; st.landIn = this.airMode ? this.tLand : -1; st.manual = this.manT;
  }
}
