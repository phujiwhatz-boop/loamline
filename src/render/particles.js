/*
 * Particles: a fixed pool simulated on the CPU (gravity, drag, curl drift, ground bounce through world.heightAt) and drawn as one
 * instanced, soft, sun-lit, shadowed draw call after fog. Also the tyre-track ribbons pressed into the dirt.
 */
import * as THREE from 'three';
import { LL, FX, fxScenes, GLSL_FOG, GLSL_NOISE, GLSL_SHADOW } from './shared.js';
import { mulberry, clamp } from '../core/rng.js';

const DIRT = 0, DUST = 1, LEAF = 2, DROP = 3, MIST = 4, POLLEN = 5, BUG = 6;
const KINDS = { dirt: DIRT, dust: DUST, leaves: LEAF, needles: LEAF, splash: DROP, drop: DROP, mist: MIST, pollen: POLLEN, insects: BUG };
//            gravity drag  bounce ground-aware
const PHYS = [[1, 0.25, 0.28, 1], [-0.012, 1.9, 0, 0], [0.32, 2.6, 0.05, 1], [1, 0.12, 0, 1], [0.12, 2.2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
// what each ground gives up: chunk colour, dust colour, clod rate, dust rate, leaf rate
const GROUND = [
  { c: [0.060, 0.040, 0.024], d: [0.36, 0.27, 0.18], clod: 0.7, dust: 0.45, leaf: 1.0 },
  { c: [0.052, 0.031, 0.018], d: [0.36, 0.25, 0.155], clod: 1.0, dust: 0.75, leaf: 0.12 },
  { c: [0.16, 0.15, 0.135], d: [0.42, 0.38, 0.32], clod: 0.10, dust: 0.35, leaf: 0 },
  { c: [0.075, 0.085, 0.028], d: [0.34, 0.31, 0.18], clod: 0.6, dust: 0.25, leaf: 0.5 },
  { c: [0.17, 0.115, 0.065], d: [0.40, 0.31, 0.21], clod: 0.04, dust: 0.10, leaf: 0 },
  { c: [0.19, 0.17, 0.145], d: [0.48, 0.42, 0.34], clod: 0.9, dust: 1.0, leaf: 0 },
  { c: [0.040, 0.027, 0.017], d: [0.30, 0.30, 0.30], clod: 0.5, dust: 0.0, leaf: 0 },
];

const VS = `
precision highp sampler2DShadow;
attribute vec4 iA, iB, iC; attribute vec4 iD;            // pos,size | vel,kind | colour,alpha | rot,seed,age 0..1,-
uniform float llTime; uniform vec3 camVel; uniform float shut; uniform vec2 fxNearFar;
varying vec2 q; varying vec4 col; varying vec4 inf; varying float vz; varying float sun; varying vec3 vW; varying vec2 cs;
${GLSL_SHADOW}
void main() {
  vec3 p = iA.xyz; float s = iA.w, kind = iB.w; q = position.xy;
  vec4 v = viewMatrix * vec4(p, 1.0); vec3 vv = mat3(viewMatrix) * (iB.xyz - camVel) * shut;
  cs = vec2(cos(iD.x), sin(iD.x)); vec2 o = mat2(cs.x, cs.y, -cs.y, cs.x) * q;
  if (kind > 1.5 && kind < 2.5) o = mat2(cs.x, cs.y, -cs.y, cs.x) * (q * vec2(1.0, 0.25 + 0.75 * abs(sin(iD.x * 1.7 + iD.y))));   // tumbling
  o *= s; float sl = 0.0;
  if (kind < 0.5 || (kind > 1.5 && kind < 3.5)) {         // fast solids streak along their own screen motion
    vec2 d = vv.xy + v.xy / max(-v.z, 0.1) * vv.z; sl = length(d); if (sl > s * 0.25) { vec2 dn = d / sl; sl = min(sl, 0.5); o += dn * (dot(o, dn) > 0.0 ? 1.0 : -1.0) * sl * 0.5; }
  }
  v.xy += o; vz = -v.z; col = iC; col.a *= s / (s + sl * 0.45); inf = vec4(kind, iD.y, iD.z, sl / s); vW = p;
  sun = llShadow1(p + llLR[0] * 0.0, 0.5);
  float nearF = kind == 1.0 || kind == 4.0 ? smoothstep(0.5, 2.6, vz) : smoothstep(0.12, 0.45, vz); col.a *= nearF;
  gl_Position = col.a < 0.003 || vz < fxNearFar.x ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * v;
}`;
const FS = `
varying vec2 q; varying vec4 col; varying vec4 inf; varying float vz; varying float sun; varying vec3 vW; varying vec2 cs;
uniform sampler2D fxDepth; uniform vec2 fxRes; uniform vec2 fxNearFar; uniform vec3 llSunCol;
${GLSL_NOISE}${GLSL_FOG}
void main() {
  float d = textureLod(fxDepth, gl_FragCoord.xy / fxRes, 0.0).r, z = fxNearFar.x * fxNearFar.y / max(fxNearFar.y - d * (fxNearFar.y - fxNearFar.x), 1e-6);
  float gap = z - vz, k = inf.x, r = length(q), a = col.a; vec3 c = vec3(0.0); vec3 rd = normalize(vW - cameraPosition); float mu = dot(rd, llSunDir);
  vec3 amb = vec3(0.60, 0.72, 0.88), S = llSunCol * sun;
  if (k < 0.5) {                                          // clod: lumpy outline, faceted shading
    float an = atan(q.y, q.x), e = 0.80 + 0.10 * sin(an * 2.0 + inf.y * 40.0) + 0.06 * sin(an * 5.0 - inf.y * 71.0); if (r > e || gap < -0.03) discard;
    vec3 n = normalize(vec3(floor(q * 2.2 + inf.y * 9.0) * 0.32 - inf.y * 2.88 * 0.32 + q * 0.5, 0.55)); n = vec3(mat2(cs.x, cs.y, -cs.y, cs.x) * n.xy, n.z);
    vec3 L = (viewMatrix * vec4(llSunDir, 0.0)).xyz, U = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
    c = col.rgb * (S * max(dot(n, L), 0.0) + amb * 2.4 * (0.6 + 0.4 * dot(n, U))) * 0.3183;
  } else if (k < 1.5 || (k > 3.5 && k < 4.5)) {           // dust / mist: soft volume, glows when the sun is behind it
    float n = llNoise3(vec3(q * 1.7 + inf.y * 31.0, inf.z * 1.6 + inf.y * 7.0)) * 0.6 + llNoise3(vec3(q * 4.3 - inf.y * 17.0, inf.z * 2.4)) * 0.4;
    a *= smoothstep(1.0, 0.0, r + (n - 0.5) * 0.75) * clamp(gap / 0.55, 0.0, 1.0); if (a < 0.002) discard;
    c = col.rgb * (S * (0.10 + 0.95 * llHG(mu, 0.55)) + amb * 0.36);
  } else if (k < 2.5) {                                   // leaf or needle
    float w = inf.y > 0.55 ? abs(q.y) * 7.0 : length(vec2(q.x, q.y * (1.9 + q.x * 0.6))); if (w > 0.95 || abs(q.x) > 0.95 || gap < -0.02) discard;
    c = col.rgb * (S * (0.35 + 1.1 * pow(max(mu, 0.0), 4.0)) + amb * 1.5) * 0.3183;
  } else if (k < 3.5) {                                   // water or mud drop
    if (r > 0.9 || gap < -0.02) discard; a *= smoothstep(0.9, 0.4, r) * 0.85;
    c = col.rgb * (S * 0.5 + amb * 1.4) * 0.3183 + S * (0.05 + 0.9 * pow(max(mu, 0.0), 10.0)) * smoothstep(0.5, 0.1, length(q - vec2(-0.25, 0.3))) * 0.6 + amb * 0.10;
  } else if (k < 5.5) {                                   // pollen: only matters in sun shafts
    a *= smoothstep(1.0, 0.0, r) * clamp(gap * 3.0, 0.0, 1.0); c = vec3(1.0, 0.9, 0.66) * (S * (0.02 + 0.85 * llHG(mu, 0.62)) + amb * 0.03);
  } else { a *= smoothstep(1.0, 0.3, r) * step(0.0, gap); c = vec3(0.05, 0.045, 0.04) * amb + S * vec3(1.0, 0.86, 0.6) * (0.03 + 0.55 * llHG(mu, 0.6)); }
  vec3 T = llFogT(cameraPosition, rd, vz); c = c * T + llHaze(rd) * (1.0 - T);
  gl_FragColor = vec4(c * a, a);
}`;

const TRACK_VS = `attribute vec4 tr; uniform float head, cap; varying vec4 vT; varying float fade; varying float vz;   // across, along (m), strength, index
void main() { vT = tr; float age = mod(head - tr.w + cap, cap) / cap; fade = 1.0 - smoothstep(0.75, 0.98, age); vec4 v = viewMatrix * vec4(position, 1.0); vz = -v.z; v.xyz *= 0.9985; gl_Position = projectionMatrix * v; }`;
const TRACK_FS = `varying vec4 vT; varying float fade; varying float vz;
${GLSL_NOISE}
void main() { float x = abs(vT.x), s = vT.z * fade * (1.0 - smoothstep(35.0, 60.0, vz)); if (s < 0.01) discard;
  float row = fract(vT.y * 26.0), side = fract(vT.y * 26.0 + 0.5), lod = clamp(1.0 - vz * 0.09, 0.0, 1.0);
  float knob = x < 0.42 ? smoothstep(0.12, 0.22, row) * smoothstep(0.88, 0.70, row) * smoothstep(0.40, 0.33, x) : smoothstep(0.10, 0.2, side) * smoothstep(0.8, 0.65, side) * smoothstep(0.44, 0.5, x) * smoothstep(0.80, 0.72, x);
  float n = llNoise3(vec3(vT.y * 9.0, vT.x * 2.0, 3.0)), skid = smoothstep(0.55, 0.95, vT.z);
  float dark = mix(mix(0.22, knob * 0.50, lod), 0.40 + 0.18 * n, skid) * smoothstep(1.0, 0.72, x + (n - 0.5) * 0.25 * skid);
  float rim = smoothstep(0.74, 0.86, x) * smoothstep(1.0, 0.9, x) * 0.16 * (0.4 + n);
  gl_FragColor = vec4(vec3(1.0) - (dark * vec3(0.92, 0.97, 1.0) - rim) * s, 1.0); }`;

export function createParticles({ scene, world, quality }) {
  const MAX = quality.id === 0 ? 1600 : quality.id === 1 ? 3600 : 5600, AMB = quality.id === 0 ? 60 : quality.id === 1 ? 180 : 320, BUGS = quality.id === 0 ? 8 : 26;
  const rnd = mulberry(77), f = () => new Float32Array(MAX);
  const x = f(), y = f(), z = f(), vx = f(), vy = f(), vz = f(), life = f(), max = f(), size = f(), grow = f(), rot = f(), spin = f(), seed = f(), cr = f(), cg = f(), cb = f(), al = f(), gy = f(), kind = new Uint8Array(MAX), rest = new Uint8Array(MAX);
  const FIX = AMB + BUGS; let next = FIX, tick = 0, live = 0;

  const geo = new THREE.InstancedBufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)); geo.setIndex([0, 1, 2, 0, 2, 3]);
  const buf = ['iA', 'iB', 'iC', 'iD'].map(n => { const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4); a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(n, a); return a; });
  const [A, B, C, D] = buf.map(b => b.array);
  const mat = new THREE.ShaderMaterial({ name: 'particles', vertexShader: VS, fragmentShader: FS, uniforms: { ...LL, ...FX, camVel: { value: new THREE.Vector3() }, shut: { value: 1 / 110 } },
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; const fx = new THREE.Scene(); fx.add(mesh); fxScenes.push(fx);

  // ---- tyre tracks: two ring-buffer ribbons in one mesh ----
  const CAP = quality.id === 0 ? 512 : 1400, tp = new Float32Array(CAP * 2 * 2 * 3), ta = new Float32Array(CAP * 2 * 2 * 4), idx = new Uint32Array(CAP * 2 * 6);
  for (let w = 0; w < 2; w++) for (let i = 0; i < CAP; i++) { const a = (w * CAP + i) * 2, b = (w * CAP + (i + 1) % CAP) * 2; idx.set([a, a + 1, b, a + 1, b + 1, b], (w * CAP + i) * 6); }
  const tg = new THREE.BufferGeometry(), tpA = new THREE.BufferAttribute(tp, 3), taA = new THREE.BufferAttribute(ta, 4); tpA.setUsage(THREE.DynamicDrawUsage); taA.setUsage(THREE.DynamicDrawUsage); tg.setAttribute('position', tpA); tg.setAttribute('tr', taA); tg.setIndex(new THREE.BufferAttribute(idx, 1));
  const tm = [0, 1].map(() => new THREE.ShaderMaterial({ name: 'tyreTrack', vertexShader: TRACK_VS, fragmentShader: TRACK_FS, uniforms: { head: { value: 0 }, cap: { value: CAP } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor }));
  tg.addGroup(0, CAP * 6, 0); tg.addGroup(CAP * 6, CAP * 6, 1);
  const tracks = new THREE.Mesh(tg, tm); tracks.name = 'tyreTracks'; tracks.frustumCulled = false; tracks.renderOrder = -5; tracks.layers.set(1); scene.add(tracks);
  const T = [0, 1].map(() => ({ head: 0, lx: 0, ly: 0, lz: 0, along: 0, on: false }));
  function stamp(w, px, py, pz, nx, ny, nz, dx, dz, halfW, strength) {
    const t = T[w], i = (w * CAP + t.head) * 2, l = Math.hypot(dx, dz) || 1, sx = dz / l, sz = -dx / l, sy = -(sx * nx + sz * nz) / Math.max(ny, 0.2), o = 0.012;
    for (let s = 0; s < 2; s++) { const k = s ? halfW : -halfW, a = (i + s) * 3, b = (i + s) * 4; tp[a] = px + sx * k + nx * o; tp[a + 1] = py + sy * k + ny * o; tp[a + 2] = pz + sz * k + nz * o; ta[b] = s ? 1 : -1; ta[b + 1] = t.along; ta[b + 2] = strength; ta[b + 3] = t.head; }
    // the quad that leaves the head joins the oldest stamp: keep that one invisible
    const nx2 = (w * CAP + (t.head + 1) % CAP) * 2; ta[nx2 * 4 + 2] = 0; ta[nx2 * 4 + 6] = 0;
    tpA.addUpdateRange(i * 3, 6); taA.addUpdateRange(i * 4, 8); taA.addUpdateRange(nx2 * 4, 8); tpA.needsUpdate = taA.needsUpdate = true;
    tm[w].uniforms.head.value = t.head; t.head = (t.head + 1) % CAP; t.lx = px; t.ly = py; t.lz = pz;
  }

  function spawn(k, px, py, pz, ux, uy, uz, lf, sz, gr, c, a, gnd) {
    let i = -1; for (let t = 0; t < 12; t++) { const j = next; next = next + 1 >= MAX ? FIX : next + 1; i = j; if (life[j] <= 0) break; }   // when full the oldest go first
    kind[i] = k; x[i] = px; y[i] = py; z[i] = pz; vx[i] = ux; vy[i] = uy; vz[i] = uz; life[i] = max[i] = lf; size[i] = sz; grow[i] = gr; rot[i] = rnd() * 6.283; spin[i] = (rnd() - 0.5) * (k === DUST || k === MIST ? 0.8 : 26); seed[i] = rnd(); rest[i] = 0;
    const v = 0.75 + rnd() * 0.5; cr[i] = c[0] * v; cg[i] = c[1] * v; cb[i] = c[2] * v; al[i] = a; gy[i] = gnd;
  }
  const LEAVES = [[0.30, 0.19, 0.05], [0.24, 0.12, 0.04], [0.20, 0.20, 0.06], [0.14, 0.09, 0.05]], WATER = [0.16, 0.19, 0.20], MUD = [0.050, 0.034, 0.022];
  const r2 = s => (rnd() - 0.5) * 2 * s;

  /** One puff/handful. k = strength 0..1+, n = count. */
  function burst(k, n, px, py, pz, ux, uy, uz, spread, G, scale = 1) {
    for (let i = 0; i < n; i++) {
      const a = r2(spread), b = r2(spread), c = rnd() * spread;
      if (k === DIRT) { const s = (0.006 + 0.022 * rnd() ** 3) * scale; spawn(DIRT, px + r2(0.05), py + 0.03, pz + r2(0.05), ux + a, uy + c * 0.9, uz + b, 1.3 + rnd() * 1.4, s, 0, G.c, 1, py); }
      else if (k === DUST) spawn(DUST, px + r2(0.12), py + 0.08 + rnd() * 0.1, pz + r2(0.12), ux + a * 0.5, uy + c * 0.35, uz + b * 0.5, 1.3 + rnd() * 1.9, (0.14 + rnd() * 0.16) * scale, 0.75 + rnd() * 0.7, G.d, 0.20 + rnd() * 0.16, py);
      else if (k === LEAF) spawn(LEAF, px + r2(0.25), py + 0.05, pz + r2(0.25), ux + a * 0.8, uy + 0.4 + c * 0.9, uz + b * 0.8, 1.6 + rnd() * 1.8, 0.016 + rnd() * 0.022, 0, LEAVES[(rnd() * 4) | 0], 1, py);
      else if (k === DROP) spawn(DROP, px + r2(0.08), py + 0.03, pz + r2(0.08), ux + a, uy + c * 1.3, uz + b, 0.9 + rnd() * 0.7, (0.006 + 0.016 * rnd() ** 2) * scale, 0, G === GROUND[6] && rnd() < 0.5 ? MUD : WATER, 0.9, py);
      else if (k === MIST) spawn(MIST, px + r2(0.15), py + 0.1, pz + r2(0.15), ux * 0.6 + a * 0.4, uy * 0.4 + c * 0.4, uz * 0.6 + b * 0.4, 0.6 + rnd() * 0.6, 0.12 + rnd() * 0.14, 1.1, [0.55, 0.60, 0.63], 0.16, py);
    }
  }
  /** Public: emit('dirt', { pos, vel, n, spread, scale, surface }) */
  function emit(name, o = {}) {
    const k = KINDS[name] ?? DUST, p = o.pos, v = o.vel, G = GROUND[o.surface ?? (k === DROP ? 6 : 1)] || GROUND[1]; if (!p) return;
    burst(k, o.n ?? o.count ?? 12, p.x, p.y, p.z, v?.x ?? 0, v?.y ?? 0, v?.z ?? 0, o.spread ?? 1.5, G, o.scale ?? 1);
    if (name === 'splash') burst(MIST, Math.ceil((o.n ?? 12) / 6), p.x, p.y, p.z, v?.x ?? 0, v?.y ?? 0, v?.z ?? 0, o.spread ?? 1.5, G);
  }

  // ambient motes live in a box that wraps around the camera
  const BOX = 26; for (let i = 0; i < FIX; i++) { kind[i] = i < AMB ? POLLEN : BUG; x[i] = rnd() * BOX; y[i] = rnd() * 9; z[i] = rnd() * BOX; life[i] = max[i] = 1; size[i] = i < AMB ? 0.0045 + rnd() * 0.0065 : 0.007 + rnd() * 0.006; seed[i] = rnd(); al[i] = 0.9; cr[i] = cg[i] = cb[i] = 1; }

  const acc = new Float32Array(8), air = [false, false], cam0 = new THREE.Vector3(1e9, 0, 0), cv = mat.uniforms.camVel.value; let time = 0, wantRefl = null;
  const take = (i, rate, dt) => { acc[i] += rate * dt; const n = acc[i] | 0; acc[i] -= n; return Math.min(n, 40); };

  function fromBike(dt, st) {
    const V = st.vel, sp = st.speed ?? Math.hypot(V.x, V.y, V.z), hs = Math.hypot(V.x, V.z);
    LL.llPush.value.set(st.pos.x, st.pos.y, st.pos.z, 0.9);
    for (let w = 0; w < 2; w++) {
      const W = st.wheels[w], p = W.point, n = W.normal, t = T[w], was = air[w]; air[w] = !W.contact;
      if (!W.contact || !p) { t.on = false; continue; }
      const G = GROUND[W.surface] || GROUND[1], wet = W.surface === 6, lat = Math.abs(W.slipLat || 0), lon = Math.abs(W.slipLong || 0), slip = clamp(Math.hypot(lat, lon) * 1.6, 0, 1) * clamp(hs / 3, 0, 1), load = clamp((W.load || 500) / 900, 0.2, 2.2), k = w * 3;
      const nx = n?.x ?? 0, ny = n?.y ?? 1, nz = n?.z ?? 0, ix = hs > 0.1 ? V.x / hs : 0, iz = hs > 0.1 ? V.z / hs : 1, side = Math.sign(W.slipLat || 0);
      const roll = clamp((sp - 3) / 14, 0, 1);
      // roost: thrown back along the tyre and out of the turn
      const ox = -ix * (0.4 + 1.8 * lon) + iz * side * slip * 1.6, oz = -iz * (0.4 + 1.8 * lon) - ix * side * slip * 1.6;
      const ux = V.x * 0.42 + ox + nx, uy = V.y * 0.42 + 0.9 + slip * 2.0 + roll * 0.7, uz = V.z * 0.42 + oz + nz;
      if (!wet) {
        let c = take(k, (roll * 9 + slip * slip * 210 * load) * G.clod, dt); if (c) burst(DIRT, c, p.x, p.y, p.z, ux, uy, uz, 0.8 + slip * 1.7, G, 0.85 + slip * 0.5);
        c = take(k + 1, (roll * 7 * (w ? 1 : 0.35) + slip * 34) * G.dust, dt); if (c) burst(DUST, c, p.x, p.y, p.z, V.x * 0.16 + ox * 0.4, 0.35 + slip * 0.6, V.z * 0.16 + oz * 0.4, 0.8 + slip, G, 0.8 + slip * 0.7);
        c = take(k + 2, (roll * 10 + slip * 26) * G.leaf, dt); if (c) burst(LEAF, c, p.x, p.y, p.z, V.x * 0.3 + ox, 0.7 + slip, V.z * 0.3 + oz, 1.3, G);
      } else { const c = take(k, roll * 150 + slip * 60, dt); if (c) { burst(DROP, c, p.x, p.y, p.z, V.x * 0.5 + iz * r2(1.4), 1.2 + roll * 2.2, V.z * 0.5 - ix * r2(1.4), 1.7, G); if (rnd() < 0.25) burst(MIST, 1, p.x, p.y, p.z, V.x * 0.3, 0.6, V.z * 0.3, 1, G); } if (hs > 0.5) wantRefl?.splash(p.x, p.z, clamp(hs / 8, 0.2, 1)); }
      if (was && sp > 2) {                                 // touchdown: a skirt of dirt pushed out sideways
        const hit = clamp((-(V.y) + load * 1.5) / 7, 0.1, 1.4), N = Math.round(26 * hit);
        for (let i = 0; i < N; i++) { const a = rnd() * 6.283, s = 0.8 + rnd() * 2.2 * hit; if (wet) burst(DROP, 2, p.x, p.y, p.z, V.x * 0.35 + Math.cos(a) * s, 1 + hit * 2, V.z * 0.35 + Math.sin(a) * s, 0.8, G, 1.2); else { if (rnd() < G.clod) burst(DIRT, 1, p.x, p.y, p.z, V.x * 0.4 + Math.cos(a) * s, 0.9 + hit * 1.6, V.z * 0.4 + Math.sin(a) * s, 0.7, G, 1.1); if (i % 3 === 0 && rnd() < G.dust + 0.2) burst(DUST, 1, p.x, p.y, p.z, V.x * 0.22 + Math.cos(a) * s * 0.7, 0.4, V.z * 0.22 + Math.sin(a) * s * 0.7, 0.4, G, 1.25); } }
      }
      // tracks
      const soft = [0.45, 1, 0, 0.35, 0, 0.55, 0.3][W.surface] ?? 0.6;
      if (soft > 0) {
        const dx = p.x - t.lx, dz = p.z - t.lz, dl = Math.hypot(dx, p.y - t.ly, dz), str = clamp(soft * (0.40 + 0.18 * load + slip * 0.6), 0, 1), hw = 0.027 * (1 + 0.8 * slip * (lat > lon ? 1 : 0.3));
        if (!t.on || dl > 1.8) { t.along += 0.1; stamp(w, p.x, p.y, p.z, nx, ny, nz, ix, iz, hw, 0); t.on = true; }
        else if (dl > 0.10) { t.along += dl; stamp(w, p.x, p.y, p.z, nx, ny, nz, dx, dz, hw, str); }
      } else t.on = false;
    }
  }

  function update(dt, st, camera) {
    tick++; const cp = camera.position; if (dt > 0) { time += dt; if (cam0.x < 1e8 && cam0.distanceToSquared(cp) < 25) cv.set((cp.x - cam0.x) / dt, (cp.y - cam0.y) / dt, (cp.z - cam0.z) / dt); else cv.set(0, 0, 0); if (st?.wheels) fromBike(Math.min(dt, 0.05), st); }
    cam0.copy(cp); const wx = LL.llWind.value.x * 0.7, wz = LL.llWind.value.y * 0.7; let o = 0; live = 0; dt = Math.min(dt, 0.05);
    for (let i = 0; i < MAX; i++) {
      if (life[i] <= 0) continue; const k = kind[i]; let a = al[i], s = size[i], age = 0;
      if (i < FIX) {
        const q = time * (k === BUG ? 1.9 : 0.35) + seed[i] * 40;
        if (k === POLLEN) { x[i] += (wx * 0.35 + Math.sin(q + y[i] * 0.7) * 0.16) * dt; y[i] += Math.sin(q * 1.3 + x[i]) * 0.07 * dt; z[i] += (wz * 0.35 + Math.cos(q * 0.8 + x[i] * 0.6) * 0.16) * dt; }
        else { vx[i] = Math.sin(q * 3.1) * 0.9 + Math.sin(q * 7.7 + seed[i] * 9) * 0.7; vy[i] = Math.sin(q * 4.3 + 1) * 0.5 + Math.cos(q * 9.1) * 0.35; vz[i] = Math.cos(q * 2.7) * 0.9 + Math.cos(q * 8.3) * 0.7; x[i] += vx[i] * dt; y[i] += vy[i] * dt; z[i] += vz[i] * dt; }
        // wrap to the camera's neighbourhood without popping: fade at the box edge
        let dx = x[i] - cp.x, dy = y[i] - cp.y, dz = z[i] - cp.z; dx -= Math.round(dx / BOX) * BOX; dz -= Math.round(dz / BOX) * BOX; dy -= Math.round(dy / 9) * 9; x[i] = cp.x + dx; y[i] = cp.y + dy; z[i] = cp.z + dz;
        a *= clamp((BOX * 0.5 - Math.hypot(dx, dz)) / 3, 0, 1) * clamp((4.5 - Math.abs(dy)) / 1.2, 0, 1);
      } else {
        life[i] -= dt; if (life[i] <= 0) { life[i] = 0; continue; } age = 1 - life[i] / max[i]; const P = PHYS[k];
        if (!rest[i]) {
          const dr = Math.exp(-P[1] * dt); vx[i] *= dr; vz[i] *= dr; vy[i] = (vy[i] - 9.81 * P[0] * dt) * dr;
          if (k === DUST || k === MIST || k === LEAF) { const g = k === LEAF ? 2.2 : 1.1, t = time * 0.9; vx[i] += (wx * 0.5 + Math.sin(z[i] * 1.3 + t) * Math.cos(y[i] * 1.7)) * g * dt; vy[i] += Math.sin(x[i] * 1.1 - t) * Math.cos(z[i] * 1.5) * g * 0.35 * dt; vz[i] += (wz * 0.5 + Math.cos(x[i] * 1.2 + t) * Math.sin(y[i] * 1.9)) * g * dt; }
          x[i] += vx[i] * dt; y[i] += vy[i] * dt; z[i] += vz[i] * dt; rot[i] += spin[i] * dt;
          if (P[3]) {
            if (((i + tick) & 3) === 0 && y[i] - gy[i] < 1.5) gy[i] = world.heightAt(x[i], z[i]);        // terrain lookups are spread over four frames
            if (y[i] < gy[i] + s * 0.5) { y[i] = gy[i] + s * 0.5; if (k === DROP) { life[i] = 0; continue; } if (vy[i] < -0.7 && P[2] > 0.1) { vy[i] *= -P[2] * (0.6 + rnd() * 0.8); vx[i] *= 0.55; vz[i] *= 0.55; spin[i] *= 0.6; } else { rest[i] = 1; vx[i] = vy[i] = vz[i] = 0; life[i] = Math.min(life[i], 1.6); } }
          }
        }
        s *= 1 + grow[i] * age * max[i]; if (k === DUST || k === MIST) a *= Math.min(age * 9, 1) * (1 - age) * (1 - age * 0.5); else a *= Math.min(1, (1 - age) * 6);
      }
      const q = o * 4; A[q] = x[i]; A[q + 1] = y[i]; A[q + 2] = z[i]; A[q + 3] = s; B[q] = vx[i]; B[q + 1] = vy[i]; B[q + 2] = vz[i]; B[q + 3] = k; C[q] = cr[i]; C[q + 1] = cg[i]; C[q + 2] = cb[i]; C[q + 3] = a; D[q] = rot[i]; D[q + 1] = seed[i]; D[q + 2] = age; D[q + 3] = 0; o++;
    }
    live = o; geo.instanceCount = o; for (const b of buf) { b.clearUpdateRanges(); b.addUpdateRange(0, o * 4); b.needsUpdate = true; }
  }
  return { emit, update, mesh, tracks, get live() { return live; }, /** Optional: lets wheels send rings across the nearest puddle. */ linkReflections(r) { wantRefl = r; },
    clear() { for (let i = FIX; i < MAX; i++) life[i] = 0; ta.fill(0); taA.clearUpdateRanges(); taA.needsUpdate = true; } };
}
