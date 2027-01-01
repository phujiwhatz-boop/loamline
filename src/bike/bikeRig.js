// Bike rig: loads assets/bike_<id>.glb and drives every moving part analytically.
// Side-plane maths is done in (z, y) pairs because that is how the kinematic points are stored in the GLB extras (tools/build_bikes.py).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { loadBinary } from '../core/assets.js';
import { BIKES } from './specs.js';
import { cleanLook, specWith } from '../game/workshop.js';
import { tagParts, PART, TINTS, reshape, createPlate } from './custom.js';

const HOSE_SEG = 20, HOSE_SIDES = 6, LINK_PITCH = 0.0254;
const MUD = new THREE.Color(0.060, 0.036, 0.021); // linear, chocolate loam

/** Procedural mud film shared by all bike materials. `dirt` is a baked per-vertex amount (low, underside and tyre-side areas are higher). */
function patchDirt(mat, shared) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.uniforms.uDirt = shared.dirt; sh.uniforms.uPart = shared.part; sh.uniforms.uMud = shared.mud;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float dirt; attribute vec2 part; varying float vDirt; varying vec3 vBikeP; flat varying float vPart; varying float vPartAO;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDirt = dirt; vBikeP = position; vPart = part.x; vPartAO = part.y / 255.0;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying float vDirt; varying vec3 vBikeP; flat varying float vPart; varying float vPartAO; uniform vec4 uPart[20]; uniform float uDirt; uniform vec3 uMud; float bikeMud = 0.0;
      float bkH(vec3 p){ p = fract(p * .3183099 + vec3(.1,.2,.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float bkN(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0-2.0*f);
        return mix(mix(mix(bkH(i),bkH(i+vec3(1,0,0)),f.x),mix(bkH(i+vec3(0,1,0)),bkH(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(bkH(i+vec3(0,0,1)),bkH(i+vec3(1,0,1)),f.x),mix(bkH(i+vec3(0,1,1)),bkH(i+vec3(1,1,1)),f.x),f.y),f.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      if (vPart > .5) { vec4 pc = uPart[int(vPart + .5)]; diffuseColor.rgb = mix(diffuseColor.rgb, pc.rgb * vPartAO, pc.a); }
      { float a = clamp(vDirt * uDirt, 0.0, 1.0);
        if (a > 0.01) { vec3 q = vBikeP + 3.7;
          float n = bkN(q * 48.0) * .42 + bkN(q * 170.0) * .33 + bkN(q * 610.0) * .25;   // blotches, splashes, grit
          bikeMud = smoothstep(0.92 - a * .85, 1.12 - a * .80, n + a * .12) * .92 + a * .10;
          diffuseColor.rgb = mix(diffuseColor.rgb, uMud * (.65 + .8 * n), bikeMud); } }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, .93, bikeMud);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - bikeMud;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - bikeMud;\n#endif');
  };
  const key = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => key() + '|bikeDirt';
}

/** GLB packs rgb = tint*AO, a = cleanliness. Split it so stock three materials never see the alpha. */
function splitColor(geo) {
  const c = geo.getAttribute('color'); if (!c) return;
  const n = c.count, rgb = new Uint16Array(n * 3), d = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    rgb[i * 3] = c.getX(i) * 65535; rgb[i * 3 + 1] = c.getY(i) * 65535; rgb[i * 3 + 2] = c.getZ(i) * 65535;
    d[i] = c.itemSize === 4 ? (1 - c.getW(i)) * 255 : 0;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3, true));
  geo.setAttribute('dirt', new THREE.BufferAttribute(d, 1, true));
}

const rot2 = (v, a, out) => { const c = Math.cos(a), s = Math.sin(a); out[0] = v[0] * c - v[1] * s; out[1] = v[0] * s + v[1] * c; return out; };

/** Faux-bar four-bar solver. All angles are counter-clockwise in the (z, y) plane; a rotation about +X is the negative of that. */
class Linkage {
  constructor(L, travel) {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], len = (v) => Math.hypot(v[0], v[1]);
    Object.assign(this, L); this.travel = travel;
    this.oa = sub(L.ax, L.O); this.lo = len(this.oa); this.a0 = Math.PI - Math.asin(this.oa[1] / this.lo);
    this.os = sub(L.S, L.O); this.st = len(sub(L.T, L.S)); this.rt = len(sub(L.T, L.R)); this.rf = sub(L.F, L.R);
    const rs = sub(L.R, L.S), ts = sub(L.T, L.S); this.side = Math.sign(rs[0] * ts[1] - rs[1] * ts[0]);
    this.r0 = Math.atan2(L.T[1] - L.R[1], L.T[0] - L.R[0]); this.s0 = Math.atan2(ts[1], ts[0]);
    this.e0 = len(sub(L.F, L.M)); this.f = [0, 0]; this.v = [0, 0]; this.swing = this.rock = this.stay = 0; this.e = this.e0;
  }
  solve(comp) {
    const { O, R, M, v, f } = this;
    this.swing = Math.PI - Math.asin((this.oa[1] + this.travel * comp) / this.lo) - this.a0;
    rot2(this.os, this.swing, v);
    const sx = O[0] + v[0], sy = O[1] + v[1], dx = R[0] - sx, dy = R[1] - sy, D = Math.hypot(dx, dy);
    const a = (this.st ** 2 - this.rt ** 2 + D * D) / (2 * D), h = Math.sqrt(Math.max(this.st ** 2 - a * a, 0)) * this.side;
    const tx = sx + (dx * a - dy * h) / D, ty = sy + (dy * a + dx * h) / D;
    this.rock = Math.atan2(ty - R[1], tx - R[0]) - this.r0; this.stay = Math.atan2(ty - sy, tx - sx) - this.s0;
    rot2(this.rf, this.rock, f); f[0] += R[0]; f[1] += R[1];
    this.e = Math.hypot(f[0] - M[0], f[1] - M[1]);
  }
}

const loader = new GLTFLoader(), cache = new Map();
const fetchGLB = (id) => {
  if (!cache.has(id)) cache.set(id, loadBinary(`bike_${id}.glb`).then(b => loader.parseAsync(b, '')));
  return cache.get(id);
};

export async function loadBike(id) {
  const gltf = await fetchGLB(id), spec = BIKES[id];
  const object = gltf.scene.getObjectByName('bike').clone(true); object.removeFromParent(); object.position.set(0, 0, 0);
  return new BikeRig(object, spec);
}

class BikeRig {
  constructor(object, spec) {
    this.object = object; this.spec = spec; this.dynamicMeshes = []; this.colorIndex = 0;
    const data = this.data = JSON.parse(object.userData.rig);
    const N = this.nodes = {}; object.traverse((o) => { if (o.name && !N[o.name]) N[o.name] = o; });
    this._materials();
    for (const k in N) { const o = N[k]; if (!o.isMesh) o.matrixAutoUpdate = true; }
    this._steer0 = N.steer.quaternion.clone(); this._q = new THREE.Quaternion(); this._Y = new THREE.Vector3(0, 1, 0);
    this._pose = { steer: 0, forkComp: 0, rearComp: 0, wheelF: 0, wheelR: 0, crank: 0, pedalTilt: 0 };
    this.link = data.link ? new Linkage(data.link, spec.rearTravel) : null;
    this._chain(); this._hoses(); this._blur();
    this.plate = createPlate(this.spec); N.steer.add(this.plate.mesh); this.dynamicMeshes.push(this.plate.mesh); this._hose0 = data.hoses.map(h => [h.pa.slice(), h.pb.slice()]);
    this._m = new THREE.Matrix4(); this._dirtyHose = this._dirtyChain = true; this.pose({});
  }

  // ---- materials -----------------------------------------------------------------------------
  _materials() {
    this.uniforms = { dirt: { value: 0.75 }, mud: { value: MUD.clone() }, part: { value: Array.from({ length: 20 }, () => new THREE.Vector4()) } }; const M = this.materials = {};
    this.object.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.geometry.getAttribute('dirt')) { splitColor(o.geometry); if (o.material.name === 'parts') tagParts(o, this.spec, this.data); }
      const n = o.material.name; let m = M[n];
      if (!m) {
        m = M[n] = o.material.clone(); m.name = n; m.vertexColors = true; m.side = THREE.FrontSide;
        if (n !== 'paint') { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -2; m.alphaTest = 0.45; m.transparent = false; if (m.map) m.map.anisotropy = 8; }
        patchDirt(m, this.uniforms);
      }
      o.material = m; o.castShadow = o.receiveShadow = true; this.dynamicMeshes.push(o);
    });
    this.setColor(0);
  }
  /** Recolour the frame; decals flip to a contrasting tint chosen per colourway. */
  setColor(i) {
    this.colorIndex = i = ((i % this.spec.colors.length) + this.spec.colors.length) % this.spec.colors.length;
    this.materials.paint.color.set(this.spec.colors[i]); this.materials.decal?.color.set(this.data.decal[i]);
  }
  /** Derived numbers from the workshop (fork travel, bar width and rise, saddle height). Ids and wheel sizes must match this bike. */
  setSpec(spec) {
    this.spec = spec; reshape(this, spec); this._dirtyHose = true;
    for (const [n, s] of [['grip_l', 1], ['grip_r', -1]]) { const g = this.nodes[n]; g.userData.p0 ||= g.position.clone(); g.position.copy(g.userData.p0); g.position.x += s * spec.wide; g.position.y += spec.rise + spec.wide * 0.087; g.position.z -= spec.wide * 0.14; }
    this.data.hoses.forEach((h, i) => { for (const [k, n, j] of [['pa', 'a', 0], ['pb', 'b', 1]]) { const p = h[k], q = this._hose0[i][j]; p[0] = q[0]; p[1] = q[1]; p[2] = q[2]; if ((h[n] === 'steer' || h[n] === 'bars') && Math.abs(q[0]) > 0.1) { p[0] += Math.sign(q[0]) * spec.wide; p[1] += spec.rise + spec.wide * 0.087; p[2] -= spec.wide * 0.14; } } });
  }
  /** Colours, fitted parts and plate number, as made by bikeLook(). Takes anything: what is not a valid look is ignored. */
  setLook(raw) {
    const look = this.look = cleanLook({ ...raw, bike: this.spec.id }); this.setSpec(specWith(BIKES[this.spec.id], look.p)); this.setColor(look.color); const c = look.c || {}, p = look.p || {}, U = this.uniforms.part.value, C = new THREE.Color();
    for (const u of U) u.w = 0; const put = (id, hex) => { if (!hex || !id) return; C.set(hex); U[id].set(C.r, C.g, C.b, 1); };
    for (const slot in p) for (const [id, hex] of TINTS[slot + '.' + p[slot]] || []) put(id, hex);          // what the part looks like out of the box
    for (const z in c) put(PART[z], c[z]);                                                                     // and what it was painted since
    if (c.frame) this.materials.paint.color.set(c.frame); if (c.decal) this.materials.decal?.color.set(c.decal); else if (c.frame) { const q = C.set(c.frame).getHSL({}); this.materials.decal?.color.set(q.l > 0.42 ? '#20262b' : '#eae6da'); }
    this.materials.spokes?.color.set({ light: '#ffffff', carbon: '#1c1c1e' }[p.wheels] || this._spoke0 || (this._spoke0 = '#' + this.materials.spokes.color.getHexString()));
    const w = p.pedals === 'wide' ? 1.13 : 1; for (const n of ['pedal_l', 'pedal_r']) this.nodes[n].scale.set(1, 1, w);
    reshape(this, this.spec, p); this.plate.set(look.n || '', c.accent || '#f0a21a');
  }
  /** 0 = showroom, 1 = end of a wet day. */
  setDirt(v) { this.uniforms.dirt.value = v; }

  // ---- chain: 59-ish instances of a two-pitch link, positions follow swingarm and derailleur exactly ------------------------------------
  _chain() {
    const c = this.data.chain, src = this.nodes.chain, n = c.pts.length / 4;
    const im = this.chain = new THREE.InstancedMesh(src.geometry, src.material, c.links); im.name = 'chain_links'; im.castShadow = im.receiveShadow = true; im.frustumCulled = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); src.parent.add(im); src.visible = false;
    this.dynamicMeshes.splice(this.dynamicMeshes.indexOf(src), 1, im);
    this._cp = Float32Array.from(c.pts); this._cq = new Float32Array(n * 3); this._cn = n;
  }
  _updateChain(swing) {
    const p = this._cp, q = this._cq, n = this._cn, O = this.data.link?.O;
    for (let i = 0; i < n; i++) { // blend rest position with the swingarm-carried one
      const x = p[i * 4], y = p[i * 4 + 1], z = p[i * 4 + 2], w = p[i * 4 + 3]; let y2 = y, z2 = z;
      if (O && w > 0) { const c = Math.cos(swing), s = Math.sin(swing), dz = z - O[0], dy = y - O[1]; z2 = z + (O[0] + dz * c - dy * s - z) * w; y2 = y + (O[1] + dz * s + dy * c - y) * w; }
      q[i * 3] = x; q[i * 3 + 1] = y2; q[i * 3 + 2] = z2;
    }
    const L = this.chain.count, a = this.chain.instanceMatrix.array, per = n / L;
    let ph = -this._pose.crank * this.data.ringR / LINK_PITCH; ph -= Math.floor(ph);
    for (let k = 0; k < L; k++) {
      const s0 = (k + ph) * per, s1 = s0 + per * 0.5, sm = s0 - per * 0.5;
      const bx = this._cs(s0, 0), by = this._cs(s0, 1), bz = this._cs(s0, 2);
      let tx = this._cs(s1, 0) - this._cs(sm, 0), ty = this._cs(s1, 1) - this._cs(sm, 1), tz = this._cs(s1, 2) - this._cs(sm, 2);
      const l = 1 / Math.hypot(tx, ty, tz); tx *= l; ty *= l; tz *= l;
      const h = 1 / Math.hypot(ty, tz), ux = 0, uy = tz * h, uz = -ty * h; // up = T x X, so plates stay parallel to the bike's side plane
      const rx = uy * tz - uz * ty, ry = uz * tx - ux * tz, rz = ux * ty - uy * tx, o = k * 16;
      a[o] = rx; a[o + 1] = ry; a[o + 2] = rz; a[o + 3] = 0; a[o + 4] = ux; a[o + 5] = uy; a[o + 6] = uz; a[o + 7] = 0; a[o + 8] = tx; a[o + 9] = ty; a[o + 10] = tz; a[o + 11] = 0; a[o + 12] = bx; a[o + 13] = by; a[o + 14] = bz; a[o + 15] = 1;
    }
    this.chain.instanceMatrix.needsUpdate = true;
  }
  _cs(s, k) { const n = this._cn, q = this._cq; s = ((s % n) + n) % n; const i = Math.floor(s), f = s - i, j = (i + 1) % n; return q[i * 3 + k] * (1 - f) + q[j * 3 + k] * f; }

  // ---- hoses: every line that crosses a joint is a Hermite arc re-swept on the CPU when the pose changes ---------------------
  _hoses() {
    const H = this.data.hoses, vn = H.length * (HOSE_SEG + 1) * HOSE_SIDES, idx = [];
    for (let h = 0; h < H.length; h++) for (let i = 0; i < HOSE_SEG; i++) for (let j = 0; j < HOSE_SIDES; j++) {
      const b = h * (HOSE_SEG + 1) * HOSE_SIDES, p = b + i * HOSE_SIDES + j, q = b + i * HOSE_SIDES + (j + 1) % HOSE_SIDES; idx.push(p, q, q + HOSE_SIDES, p, q + HOSE_SIDES, p + HOSE_SIDES);
    }
    const g = new THREE.BufferGeometry(); g.setIndex(idx);
    for (const [n, s] of [['position', 3], ['normal', 3]]) { const at = new THREE.BufferAttribute(new Float32Array(vn * s), s); at.setUsage(THREE.DynamicDrawUsage); g.setAttribute(n, at); }
    g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(vn * 3).fill(4), 3, true)); g.setAttribute('dirt', new THREE.BufferAttribute(new Uint8Array(vn).fill(25), 1, true));
    const m = new THREE.MeshStandardMaterial({ name: 'hose', roughness: 0.42, metalness: 0, vertexColors: true }); patchDirt(m, this.uniforms); this.materials.hose = m;
    const mesh = this.hoses = new THREE.Mesh(g, m); mesh.name = 'hoses'; mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; this.object.add(mesh); this.dynamicMeshes.push(mesh);
    this._hv = [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Vector3()); this._hm = new THREE.Matrix4();
  }
  _toRoot(name, out) { // node -> bike space, walking the short parent chain
    let o = this.nodes[name]; out.identity();
    while (o && o !== this.object) { o.updateMatrix(); out.premultiply(o.matrix); o = o.parent; }
    return out;
  }
  _updateHoses() {
    const [A, DA, B, DB, P, T, U] = this._hv, pos = this.hoses.geometry.attributes.position, nor = this.hoses.geometry.attributes.normal, pa = pos.array, na = nor.array; let w = 0;
    for (const h of this.data.hoses) {
      this._toRoot(h.a, this._hm); A.fromArray(h.pa).applyMatrix4(this._hm); DA.fromArray(h.da).transformDirection(this._hm).multiplyScalar(Math.hypot(...h.da));
      this._toRoot(h.b, this._hm); B.fromArray(h.pb).applyMatrix4(this._hm); DB.fromArray(h.db).transformDirection(this._hm).multiplyScalar(Math.hypot(...h.db));
      U.set(0.3, 1, 0.2);
      for (let i = 0; i <= HOSE_SEG; i++) {
        const t = i / HOSE_SEG, t2 = t * t, t3 = t2 * t, a = 2 * t3 - 3 * t2 + 1, b = t3 - 2 * t2 + t, c = -2 * t3 + 3 * t2, d = t3 - t2;
        P.set(0, 0, 0).addScaledVector(A, a).addScaledVector(DA, b).addScaledVector(B, c).addScaledVector(DB, d);
        T.set(0, 0, 0).addScaledVector(A, 6 * t2 - 6 * t).addScaledVector(DA, 3 * t2 - 4 * t + 1).addScaledVector(B, 6 * t - 6 * t2).addScaledVector(DB, 3 * t2 - 2 * t).normalize();
        U.addScaledVector(T, -U.dot(T)).normalize(); // parallel transport
        const vx = T.y * U.z - T.z * U.y, vy = T.z * U.x - T.x * U.z, vz = T.x * U.y - T.y * U.x;
        for (let j = 0; j < HOSE_SIDES; j++, w += 3) {
          const an = j / HOSE_SIDES * 6.283185, co = Math.cos(an), si = Math.sin(an), nx = U.x * co + vx * si, ny = U.y * co + vy * si, nz = U.z * co + vz * si;
          na[w] = nx; na[w + 1] = ny; na[w + 2] = nz; pa[w] = P.x + nx * h.r; pa[w + 1] = P.y + ny * h.r; pa[w + 2] = P.z + nz * h.r;
        }
      }
    }
    pos.needsUpdate = nor.needsUpdate = true;
  }

  // ---- fast-wheel aid: discrete spokes strobe at 60 fps, so swap them for a faint revolved haze -----------------------------
  _blur() {
    this._wheel = [];
    for (const [name, R] of [['wheel_f', this.spec.rF], ['wheel_r', this.spec.rR]]) {
      const w = this.nodes[name]; let spokes = null; w.traverse((o) => { if (o.isMesh && o.material.name === 'spokes') spokes = o; });
      const r1 = R - 0.083, r0 = 0.026, n = 48, rings = 5, P = [], C = [], I = [], sg = [0.027, -0.027];
      for (const x of sg) { const b = P.length / 3; for (let i = 0; i <= rings; i++) for (let j = 0; j < n; j++) { const r = r0 + (r1 - r0) * (i / rings), a = j / n * Math.PI * 2; P.push(x * (1 - 0.9 * i / rings), r * Math.cos(a), r * Math.sin(a)); C.push(1, 1, 1, Math.min(0.032 / r, 0.6)); }
        for (let i = 0; i < rings; i++) for (let j = 0; j < n; j++) { const a = b + i * n + j, c = b + i * n + (j + 1) % n; I.push(a, c, c + n, a, c + n, a + n); } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 4)); g.setIndex(I); g.computeVertexNormals();
      const m = new THREE.MeshStandardMaterial({ name: 'spoke_blur', color: 0x6a6a6c, roughness: 0.6, metalness: 0.4, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0 });
      const d = new THREE.Mesh(g, m); d.name = name + '_blur'; d.visible = false; w.add(d); this._wheel.push({ spokes, disc: d, last: 0, f: 0 });
    }
  }
  _spin(i, node, ang, local) {
    node.rotation.x = local; const W = this._wheel[i], d = Math.abs(ang - W.last); W.last = ang;
    if (d > 3) return; // teleport / reset, not real speed
    const k = Math.min(Math.max((d - 0.07) / 0.08, 0), 1); W.f += (k - W.f) * 0.25;
    if (W.f < 0.01) W.f = 0; W.disc.visible = W.f > 0; W.disc.material.opacity = W.f; if (W.spokes) W.spokes.visible = W.f < 0.6;
  }

  // ---- public ----------------------------------------------------------------------------------------------------------------
  /** steer rad (+left), forkComp/rearComp 0..1, wheelF/wheelR/crank angles rad (+ = rolling forward), pedalTilt rad (+ = toes down). Omitted fields keep their value. */
  pose(p) {
    const c = this._pose, N = this.nodes; let hose = this._dirtyHose, chain = this._dirtyChain;
    if (p.steer !== undefined && Math.abs(p.steer - c.steer) > 1e-4) { c.steer = p.steer; hose = true; }
    if (p.forkComp !== undefined && Math.abs(p.forkComp - c.forkComp) > 5e-4) { c.forkComp = p.forkComp; hose = true; }
    if (p.rearComp !== undefined && Math.abs(p.rearComp - c.rearComp) > 5e-4) { c.rearComp = p.rearComp; hose = chain = true; }
    if (p.crank !== undefined && p.crank !== c.crank) { c.crank = p.crank; chain = true; }
    if (p.wheelF !== undefined) c.wheelF = p.wheelF; if (p.wheelR !== undefined) c.wheelR = p.wheelR; if (p.pedalTilt !== undefined) c.pedalTilt = p.pedalTilt;

    N.steer.quaternion.copy(this._steer0).multiply(this._q.setFromAxisAngle(this._Y, c.steer));
    N.fork_lower.position.y = this.spec.forkTravel * c.forkComp;
    let swing = 0;
    if (this.link) {
      const K = this.link; K.solve(c.rearComp); swing = K.swing;
      N.swingarm.rotation.x = -K.swing; N.seatstay.rotation.x = K.swing - K.stay; N.rocker.rotation.x = -K.rock;
      const [bz, by, sz, sy] = K.body === 'frame' ? [K.M[0], K.M[1], K.f[0], K.f[1]] : [K.f[0], K.f[1], K.M[0], K.M[1]];
      N.shock_body.position.set(0, by, bz); N.shock_body.rotation.set(Math.atan2(sz - bz, sy - by), 0, 0);
      N.shock_shaft.position.set(0, sy, sz); N.shock_shaft.rotation.set(Math.atan2(bz - sz, by - sy), 0, 0);
      if (N.spring) N.spring.scale.y = (this.data.spring[1] + K.e - K.e0) / this.data.spring[1];
    }
    this._spin(0, N.wheel_f, c.wheelF, c.wheelF); this._spin(1, N.wheel_r, c.wheelR, c.wheelR + swing); // +swing cancels the arm's own rotation
    N.crank.rotation.x = c.crank; N.pedal_l.rotation.x = N.pedal_r.rotation.x = c.pedalTilt - c.crank;
    N.cassette.rotation.x = c.crank * this.data.ringR / this.data.cogR + swing;
    if (chain) this._updateChain(swing); if (hose) this._updateHoses();
    this._dirtyHose = this._dirtyChain = false;
  }
  /** World matrix of a named node / empty ('grip_l', 'grip_r', 'pedal_l', 'pedal_r', 'saddle', 'bb', ...). Grip frames: +X along the bar toward the rider's left, +Y up, +Z forward. */
  anchor(name, out) { const o = this.nodes[name]; o.updateWorldMatrix(true, false); return out.copy(o.matrixWorld); }
  dispose() { this.object.removeFromParent(); this.plate.dispose(); this.hoses.geometry.dispose(); for (const w of this._wheel) { w.disc.geometry.dispose(); w.disc.material.dispose(); } for (const k in this.materials) this.materials[k].dispose(); this.chain.dispose(); }
}
