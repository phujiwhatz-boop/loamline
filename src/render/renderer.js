/*
 * Frame:  shadow cascades -> planar mirrors (lake / nearest puddle) -> scene (HDR + depth) -> velocity (camera, then per object)
 *   -> GTAO + blur -> sun shafts + blur -> composite (AO, aerial perspective, shafts) -> particles -> TAA / temporal upsample
 *   -> motion blur (tile max, neighbour max, gather) -> bloom chain -> exposure -> ACES grade to canvas.
 * Everything up to TAA runs at internal resolution (output x R.stats.scale, driven by the frame-time controller); after it at output size.
 */
import * as THREE from 'three';
import { QUALITY } from '../core/config.js';
import { LL, FX, fxScenes, links } from './shared.js';
import { adoptScene } from './materials.js';
import { createShadows } from './shadows.js';
import { createSky } from './sky.js';
import { createReflections } from './reflection.js';
import { pass, draw, target } from './fsq.js';
import * as G from './post.glsl.js';

const SUN_I = 9.5, STEPS = [0.55, 0.62, 0.7, 0.78, 0.86, 0.93, 1.0];
const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
const JIT = Array.from({ length: 16 }, (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5]);
const DEBUG = ['none', 'ao', 'volumetric', 'depth', 'velocity', 'sss', 'cascades', 'shadow', 'reflection', 'bloom'];

// Per-object velocity: the mesh is drawn with where it is now and where it (or its bones) was last frame.
const VEL_VS = `
#include <common>
#include <skinning_pars_vertex>
uniform mat4 prevModel, prevVP, curVP, prevBind;
#ifdef USE_SKINNING
uniform highp sampler2D prevBones;
mat4 pb(const in float i) { int s = textureSize(prevBones, 0).x, j = int(i) * 4, x = j % s, y = j / s; return mat4(texelFetch(prevBones, ivec2(x, y), 0), texelFetch(prevBones, ivec2(x + 1, y), 0), texelFetch(prevBones, ivec2(x + 2, y), 0), texelFetch(prevBones, ivec2(x + 3, y), 0)); }
#endif
varying vec4 cA, cB; varying float vz;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  vec4 q = vec4(position, 1.0);
  #ifdef USE_SKINNING
    vec4 b = bindMatrix * q; q = prevBind * (pb(skinIndex.x) * b * skinWeight.x + pb(skinIndex.y) * b * skinWeight.y + pb(skinIndex.z) * b * skinWeight.z + pb(skinIndex.w) * b * skinWeight.w);
  #endif
  #include <skinning_vertex>
  vec4 w = modelMatrix * vec4(transformed, 1.0); cA = curVP * w; cB = prevVP * prevModel * q;
  vec4 v = viewMatrix * w; vz = -v.z; gl_Position = projectionMatrix * v;
}`;
const VEL_FS = `
varying vec4 cA, cB; varying float vz; uniform sampler2D tDepth; uniform vec2 px; uniform vec2 nf;
void main() {
  float d = textureLod(tDepth, gl_FragCoord.xy * px, 0.0).r, z = nf.x * nf.y / max(nf.y - d * (nf.y - nf.x), 1e-6);
  if (vz > z * 1.006 + 0.015) discard;                                       // hidden behind the world
  vec2 v = cB.w > 0.01 ? (cA.xy / cA.w - cB.xy / cB.w) * 0.5 : vec2(0.0);
  gl_FragColor = vec4(clamp(v, -1.0, 1.0), vz, 1.0);
}`;

export function createRenderer({ canvas, scene, camera, world, quality = QUALITY.high }) {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  gl.toneMapping = THREE.NoToneMapping; gl.autoClear = false; gl.info.autoReset = false; gl.setClearColor(0x000000, 1); gl.setPixelRatio(1);
  const ctx = gl.getContext();

  let Q = quality;
  const sky = createSky(gl, scene), shadows = createShadows(gl, scene, SUN_I), refl = createReflections(gl, scene, world);
  links.reflections = refl;
  scene.environmentIntensity = 1.75;

  const params = {
    shadows: true, reflections: true, ao: true, aoStrength: 1.15, aoRadius: 1.4, sss: 1, volumetric: true, volStrength: 1, fog: true,
    taa: true, mblur: true, shutter: 0.5, bloom: 0.045, aces: true, exposure: 0.62, autoExposure: 1, saturation: 1.06, contrast: 1.17,
    sharpen: 0.55, chroma: 0.0022, vignette: 0.20, grain: 0.014, speedBlur: 0, particles: true, wind: 0.6,
    dynRes: true, renderScale: 1, targetMs: 16.7, debug: 'none',
  };
  const stats = { scale: 1, width: 0, height: 0, calls: 0, tris: 0, frameMs: 16.7, gpuMs: null, mirrors: refl.stats };
  const defaults = q => { params.ao = q.ao; params.volumetric = q.volumetric > 0; params.mblur = q.mblur; params.taa = q.taa; params.bloom = 0.045; };

  // ---- targets ----
  const rt = {}; let W = 0, H = 0, iw = 0, ih = 0, hist = 0;
  const kill = k => { const t = rt[k]; if (!t) return; (Array.isArray(t) ? t : [t]).forEach(x => { x.depthTexture?.dispose(); x.dispose(); }); delete rt[k]; };
  function sizeInternal(s) {
    iw = Math.max(16, Math.round(W * s)); ih = Math.max(16, Math.round(H * s)); stats.scale = s;
    ['scene', 'vel', 'ao', 'vol', 'lit', 'tile'].forEach(kill);
    const near = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }, hw = Math.ceil(iw / 2), hh = Math.ceil(ih / 2);
    const dt = new THREE.DepthTexture(iw, ih, THREE.UnsignedIntType);
    rt.scene = target(iw, ih, { ...near, depthBuffer: true, depthTexture: dt });
    rt.vel = target(iw, ih, { ...near, depthBuffer: true });
    rt.ao = [0, 1].map(() => target(hw, hh, { ...near, format: THREE.RGFormat }));
    rt.vol = [0, 1].map(() => target(hw, hh));
    rt.lit = target(iw, ih, near);
    rt.tile = [0, 1].map(() => target(Math.ceil(iw / 20), Math.ceil(ih / 20), near));
    cut = true;
  }
  function resize(w = innerWidth, h = innerHeight) {
    if (typeof w !== 'number') { w = innerWidth; h = innerHeight; }
    const pr = Math.min(devicePixelRatio || 1, Q.pixelRatio >= 1 ? Q.pixelRatio : 1) * (Q.pixelRatio < 1 ? Q.pixelRatio : 1);
    W = Math.max(16, Math.round(w * pr)); H = Math.max(16, Math.round(h * pr)); stats.width = W; stats.height = H;
    gl.setSize(W, H, false); canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    ['hist', 'mb', 'bloom'].forEach(kill);
    rt.hist = [target(W, H), target(W, H)]; const small = { format: THREE.RGBFormat, type: THREE.HalfFloatType, internalFormat: 'R11F_G11F_B10F' };
    rt.mb = target(W, H, small); rt.bloom = []; let bw = W >> 1, bh = H >> 1; for (let i = 0; i < 6 && bh > 6; i++) { rt.bloom.push(target(bw, bh, small)); bw >>= 1; bh >>= 1; }
    refl.resize(W * Q.reflection, H * Q.reflection); sizeInternal(stats.scale);
  }
  rt.exp = [target(1, 1), target(1, 1)];

  // ---- passes ----
  const u = v => ({ value: v }), V2 = (x = 0, y = 0) => u(new THREE.Vector2(x, y)), V4 = (x = 0, y = 0, z = 0, w = 0) => u(new THREE.Vector4(x, y, z, w));
  const proj = V4(), tDepth = u(null), camW = u(new THREE.Matrix4()), camP = u(new THREE.Vector3()), fogU = { llSunDir: LL.llSunDir, llFogP: LL.llFogP, llHazeCool: LL.llHazeCool, llHazeWarm: LL.llHazeWarm };
  const shU = { llSM: LL.llSM, llLR: LL.llLR, llCas: LL.llCas, llCasB: LL.llCasB, llSMp: LL.llSMp, llSunCol: LL.llSunCol }, frameU = LL.llFrame;
  const P = {
    vel: pass('velocity', G.VELOCITY, { tDepth, proj, reproj: u(new THREE.Matrix4()) }),
    ao: pass('gtao', G.GTAO, { tDepth, proj, px: V2(), frame: frameU, aoP: V2() }), aob: pass('aoBlur', G.AO_BLUR, { t0: u(null), px: V2() }),
    vol: pass('volumetric', G.VOLUME, { tDepth, proj, camW, camP, frame: frameU, time: LL.llTime, volP: V4(), ...fogU, ...shU }), volb: pass('volBlur', G.VOL_BLUR, { tDepth, proj, t0: u(null), dir: V2() }),
    comp: pass('composite', G.COMPOSITE, { tDepth, proj, camW, camP, tCol: u(null), tAO: u(null), tVol: u(null), on: V4(), lo: V4(), dbg: u(0), ...fogU }),
    taa: pass('taa', G.TAA, { tCol: u(null), tHist: u(null), tVel: u(null), inS: V4(), outS: V4(), jit: V2(), reset: u(0) }), up: pass('upscale', G.UPSCALE, { tCol: u(null) }),
    tile: pass('tileMax', G.TILE, { tVel: u(null), px: V2(), tile: u(20), aspect: V2(1, 1) }), neigh: pass('tileNeighbour', G.TILE_NEIGH, { t0: u(null), px: V2(), aspect: V2(1, 1) }),
    mb: pass('motionBlur', G.MBLUR, { tCol: u(null), tVel: u(null), tTile: u(null), outS: V4(), mb: V4(), frame: frameU, radial: V2() }),
    down: pass('bloomDown', G.BLOOM_DOWN, { t0: u(null), px: V2(), first: u(0) }), upb: pass('bloomUp', G.BLOOM_UP, { t0: u(null), px: V2(), k: u(1) }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true }),
    exp: pass('exposure', G.EXPOSE, { t0: u(null), tPrev: u(null), rate: u(1) }),
    fin: pass('final', G.FINAL, { tCol: u(null), tBloom: u(null), tExp: u(null), outS: V4(), lens: V4(), ex: V4(), gr: V4(), time: LL.llTime, mode: u(0),
      // cool, slightly lifted shadows against warm highlights
      lift: u(new THREE.Vector3(-0.004, 0.002, 0.010)), gam: u(new THREE.Vector3(1.0, 1.0, 0.992)), gain: u(new THREE.Vector3(1.012, 1.0, 0.978)) }),
  };

  // ---- per-object velocity ----
  const velScene = new THREE.Scene(); velScene.matrixWorldAutoUpdate = false; const dyn = new Map();
  const vU = { prevVP: u(new THREE.Matrix4()), curVP: u(new THREE.Matrix4()), tDepth, px: V2(), nf: V2() };
  function addDynamic(mesh) {
    if (!mesh || dyn.has(mesh)) return;
    if (!mesh.isMesh) { mesh.traverse?.(c => { if (c.isMesh) addDynamic(c); }); return; }
    const src = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const uni = { ...vU, prevModel: u(mesh.matrixWorld.clone()), prevBind: u(new THREE.Matrix4()), prevBones: u(null) };
    const mat = new THREE.ShaderMaterial({ name: 'objectVelocity', uniforms: uni, vertexShader: VEL_VS, fragmentShader: VEL_FS, side: src.side ?? THREE.DoubleSide, blending: THREE.NoBlending });
    const p = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(mesh.geometry, mat) : new THREE.Mesh(mesh.geometry, mat);
    p.frustumCulled = false; p.matrixAutoUpdate = p.matrixWorldAutoUpdate = false;
    if (mesh.isSkinnedMesh) { p.skeleton = mesh.skeleton; p.bindMode = mesh.bindMode; p.bindMatrix = mesh.bindMatrix; p.bindMatrixInverse = mesh.bindMatrixInverse; }
    velScene.add(p); dyn.set(mesh, { p, uni, bones: null, seen: false });
  }
  function removeDynamic(mesh) {
    const e = dyn.get(mesh); if (!e) { if (mesh && !mesh.isMesh) mesh.traverse?.(c => { if (c.isMesh) removeDynamic(c); }); return; }
    velScene.remove(e.p); e.p.material.dispose(); e.bones?.dispose(); dyn.delete(mesh);
  }
  const shown = o => { for (let n = o; n; n = n.parent) if (!n.visible) return false; return true; };
  function velocityPass(camJ) {
    for (const [m, e] of dyn) {
      e.p.visible = shown(m); if (e.p.geometry !== m.geometry) e.p.geometry = m.geometry; e.p.matrixWorld = m.matrixWorld;
      if (m.isSkinnedMesh) {
        const s = m.skeleton; e.p.skeleton = s;
        if (!s.boneTexture) s.computeBoneTexture();
        if (!e.bones || e.bones.image.data.length !== s.boneMatrices.length) { e.bones?.dispose(); const im = s.boneTexture.image; e.bones = new THREE.DataTexture(new Float32Array(s.boneMatrices), im.width, im.height, THREE.RGBAFormat, THREE.FloatType); e.bones.needsUpdate = true; e.uni.prevBones.value = e.bones; e.uni.prevBind.value.copy(m.bindMatrixInverse); }
      }
      if (!e.seen) e.uni.prevModel.value.copy(m.matrixWorld);
    }
    if (dyn.size) { gl.setRenderTarget(rt.vel); gl.clear(false, true, false); gl.render(velScene, camJ); }
    for (const [m, e] of dyn) {                    // remember this frame
      e.uni.prevModel.value.copy(m.matrixWorld); e.seen = e.p.visible;
      if (e.bones) { e.bones.image.data.set(m.skeleton.boneMatrices); e.bones.needsUpdate = true; e.uni.prevBind.value.copy(m.bindMatrixInverse); }
    }
  }

  // ---- frame-time controller ----
  const tq = ctx.getExtension('EXT_disjoint_timer_query_webgl2'), queries = []; let slow = 0, good = 0, hold = 60, wait = 240, lastT = 0, tried = 0;
  function govern(now) {
    const ms = Math.min(100, now - lastT); lastT = now; if (ms <= 0) return; stats.frameMs += (ms - stats.frameMs) * 0.06;
    if (tq && queries.length) { const q = queries[0]; if (ctx.getQueryParameter(q, ctx.QUERY_RESULT_AVAILABLE)) { queries.shift(); const bad = ctx.getParameter(tq.GPU_DISJOINT_EXT), v = ctx.getQueryParameter(q, ctx.QUERY_RESULT) / 1e6; ctx.deleteQuery(q); if (!bad && v > 0 && v < 500) stats.gpuMs = stats.gpuMs === null ? v : stats.gpuMs + (v - stats.gpuMs) * 0.08; } }
    if (!params.dynRes) { if (Math.abs(params.renderScale - stats.scale) > 1e-3) sizeInternal(params.renderScale); return; }
    if (hold-- > 0) return;
    const T = params.targetMs, g = stats.gpuMs, i = STEPS.findIndex(s => s >= stats.scale - 0.01);
    // Only a slow GPU is helped by fewer pixels; when timers say the GPU is idle the CPU is the problem.
    if (stats.frameMs > T * 1.12 && (g === null || g > T * 0.7)) { good = 0; if (++slow > 24 && i > 0) { if (tried > 0) wait = Math.min(3600, wait * 2); tried = 0; sizeInternal(STEPS[i - 1]); hold = 45; slow = 0; } }
    else { slow = Math.max(0, slow - 1); if (stats.frameMs < T * 1.06 && (g === null || g < T * 0.62)) { if (++good > wait && i < STEPS.length - 1) { sizeInternal(STEPS[i + 1]); tried = 240; hold = 45; good = 0; } } else good = 0; }
    if (tried > 0) tried--;
  }

  // ---- frame ----
  const pv = new THREE.Matrix4(), prevPV = new THREE.Matrix4(), inv = new THREE.Matrix4(), projKeep = new THREE.Matrix4(), projInvKeep = new THREE.Matrix4(), lastPos = new THREE.Vector3(1e9, 0, 0), pos = new THREE.Vector3();
  let cut = true, n = 0, setupFor = null;
  const set4 = (U, w, h) => U.value.set(w, h, 1 / w, 1 / h);

  function render(dt, time) {
    const now = performance.now(); if (lastT) govern(now); else lastT = now;
    gl.info.reset(); n++;
    if (n % 45 === 1) adoptScene(scene);
    const dbg = DEBUG.indexOf(params.debug), taa = params.taa && dbg <= 0;
    LL.llTime.value = time; LL.llFrame.value = taa ? 1 + (n % 64) : 0; LL.llSSSk.value = +params.sss; LL.llWind.value.z = params.wind;
    LL.llDbg.value = params.debug === 'sss' ? 1 : params.debug === 'cascades' ? 2 : params.debug === 'shadow' ? 3 : 0;
    camera.updateMatrixWorld(); pos.setFromMatrixPosition(camera.matrixWorld);
    if (pos.distanceToSquared(lastPos) > 64) cut = true; lastPos.copy(pos);
    let query = null; if (tq && queries.length < 4) { query = ctx.createQuery(); ctx.beginQuery(tq.TIME_ELAPSED_EXT, query); }

    shadows.enabled = params.shadows; shadows.update(camera);
    refl.update(camera, params.reflections);

    // main pass, jittered
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); if (cut) prevPV.copy(pv);
    projKeep.copy(camera.projectionMatrix); projInvKeep.copy(camera.projectionMatrixInverse);
    const j = JIT[n % (stats.scale < 0.8 ? 16 : 8)], jx = taa ? j[0] / iw : 0, jy = taa ? j[1] / ih : 0;      // image shift in uv
    camera.projectionMatrix.elements[8] -= jx * 2; camera.projectionMatrix.elements[9] -= jy * 2; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    gl.setRenderTarget(rt.scene); gl.clear(); gl.render(scene, camera); stats.calls = gl.info.render.calls; stats.tris = gl.info.render.triangles;

    tDepth.value = rt.scene.depthTexture; const pe = projKeep.elements; proj.value.set(1 / pe[0], 1 / pe[5], camera.near, camera.far); camW.value.copy(camera.matrixWorld); camP.value.copy(pos);
    P.vel.uniforms.reproj.value.copy(prevPV).multiply(inv.copy(pv).invert()); draw(gl, P.vel, rt.vel);
    vU.prevVP.value.copy(prevPV); vU.curVP.value.copy(pv); vU.px.value.set(1 / iw, 1 / ih); vU.nf.value.set(camera.near, camera.far);
    velocityPass(camera);

    const hw = rt.vol[0].width, hh = rt.vol[0].height;
    if (params.ao) { const a = P.ao.uniforms; a.px.value.set(1 / iw, 1 / ih); a.aoP.value.set(params.aoRadius, ih * 0.5 * pe[5]); draw(gl, P.ao, rt.ao[0]); P.aob.uniforms.t0.value = rt.ao[0].texture; P.aob.uniforms.px.value.set(1 / hw, 1 / hh); draw(gl, P.aob, rt.ao[1]); }
    const vol = params.volumetric && params.shadows;
    if (vol) { P.vol.uniforms.volP.value.set(Q.volumetric || 12, 130, 0.0042, 0); draw(gl, P.vol, rt.vol[0]); const b = P.volb.uniforms; b.t0.value = rt.vol[0].texture; b.dir.value.set(1 / hw, 0); draw(gl, P.volb, rt.vol[1]); b.t0.value = rt.vol[1].texture; b.dir.value.set(0, 1 / hh); draw(gl, P.volb, rt.vol[0]); }
    const c = P.comp.uniforms; c.tCol.value = rt.scene.texture; c.tAO.value = rt.ao[1].texture; c.tVol.value = rt.vol[0].texture; set4(c.lo, hw, hh);
    const raw = dbg >= 5; c.on.value.set(params.ao && !raw ? params.aoStrength : 0, vol && !raw ? params.volStrength : 0, params.fog && !raw ? 1 : 0, 0); c.dbg.value = dbg >= 1 && dbg <= 3 ? dbg : 0; draw(gl, P.comp, rt.lit);

    if (params.particles && dbg <= 0) { FX.fxDepth.value = tDepth.value; FX.fxRes.value.set(iw, ih); FX.fxNearFar.value.set(camera.near, camera.far); gl.setRenderTarget(rt.lit); const mask = camera.layers.mask; camera.layers.enableAll(); for (const s of fxScenes) gl.render(s, camera); camera.layers.mask = mask; }
    camera.projectionMatrix.copy(projKeep); camera.projectionMatrixInverse.copy(projInvKeep);

    // output resolution from here on
    let cur = rt.hist[hist ^= 1]; const prev = rt.hist[hist ^ 1];
    if (taa) { const a = P.taa.uniforms; a.tCol.value = rt.lit.texture; a.tHist.value = prev.texture; a.tVel.value = rt.vel.texture; set4(a.inS, iw, ih); set4(a.outS, W, H); a.jit.value.set(jx, jy); a.reset.value = cut ? 1 : 0; draw(gl, P.taa, cur); }
    else { P.up.uniforms.tCol.value = rt.lit.texture; draw(gl, P.up, cur); }

    if (params.mblur && dbg <= 0 && !cut) {
      const as = 1, a = W / H; P.tile.uniforms.tVel.value = rt.vel.texture; P.tile.uniforms.px.value.set(1 / iw, 1 / ih); P.tile.uniforms.aspect.value.set(a, as); draw(gl, P.tile, rt.tile[0]);
      P.neigh.uniforms.t0.value = rt.tile[0].texture; P.neigh.uniforms.px.value.set(1 / rt.tile[0].width, 1 / rt.tile[0].height); P.neigh.uniforms.aspect.value.set(a, as); draw(gl, P.neigh, rt.tile[1]);
      const m = P.mb.uniforms; m.tCol.value = cur.texture; m.tVel.value = rt.vel.texture; m.tTile.value = rt.tile[1].texture; set4(m.outS, W, H);
      m.mb.value.set(params.shutter * Math.min(2, Math.max(0.2, (1 / 60) / Math.max(dt, 1e-3))), H * 0.045, Q.id >= 2 ? 16 : 10, 0); m.radial.value.set(params.speedBlur * 0.09, 0); draw(gl, P.mb, rt.mb); cur = rt.mb;
    }
    const src = cur, B = rt.bloom;
    for (let i = 0; i < B.length; i++) { const d = P.down.uniforms, s = i ? B[i - 1] : src; d.t0.value = s.texture; d.px.value.set(1 / s.width, 1 / s.height); d.first.value = i ? 0 : 1; draw(gl, P.down, B[i]); }
    { const e = P.exp.uniforms, a = rt.exp[n & 1], b = rt.exp[(n + 1) & 1]; e.t0.value = B[Math.min(3, B.length - 1)].texture; e.tPrev.value = b.texture; e.rate.value = cut ? 1 : 1 - Math.exp(-dt * 1.1); draw(gl, P.exp, a); P.fin.uniforms.tExp.value = a.texture; }
    for (let i = B.length - 1; i > 0; i--) { const d = P.upb.uniforms; d.t0.value = B[i].texture; d.px.value.set(1 / B[i].width, 1 / B[i].height); d.k.value = 1; draw(gl, P.upb, B[i - 1]); }
    const f = P.fin.uniforms; f.tCol.value = src.texture; f.tBloom.value = B[0].texture; set4(f.outS, W, H); f.lens.value.set(params.sharpen, params.chroma * 4, params.vignette, params.grain);
    f.ex.value.set(params.exposure, params.autoExposure, 0.33, params.bloom / B.length * 1.6); f.gr.value.set(params.saturation, params.contrast, params.aces ? 1 : 0, 0); f.mode.value = 0;
    if (dbg > 0) { f.mode.value = dbg === 1 || dbg === 3 || dbg === 7 ? 3 : 1;
      if (params.debug === 'velocity') { velView.uniforms.t.value = rt.vel.texture; draw(gl, velView, rt.mb); f.tCol.value = rt.mb.texture; f.mode.value = 2; }
      if (params.debug === 'reflection') { const r = refl.stats.puddle ? refl.puddleRT : refl.lakeRT; if (r) f.tCol.value = r.texture; }
      if (params.debug === 'bloom') f.tCol.value = B[0].texture; }
    draw(gl, P.fin, null);

    prevPV.copy(pv); cut = false;
    if (query) { ctx.endQuery(tq.TIME_ELAPSED_EXT); queries.push(query); }
  }
  const velView = pass('velocityView', `uniform sampler2D t; void main() { vec4 v = textureLod(t, uv, 0.0); o = vec4(0.5 + v.xy * 6.0, v.a * 0.6 + 0.2, 1.0); }`, { t: u(null) });

  function setQuality(q) {
    Q = typeof q === 'string' ? QUALITY[q] : q; defaults(Q); if (setupFor !== Q) { shadows.configure(Q); setupFor = Q; }
    if (stats.scale < 0.99 || !W) stats.scale = 1; resize(canvas.clientWidth || innerWidth, canvas.clientHeight || innerHeight);
  }
  defaults(Q); shadows.configure(Q); setupFor = Q; resize(); adoptScene(scene);

  return { render, resize, setQuality, addDynamic, removeDynamic, stats, params, debugViews: DEBUG, gl, sun: shadows.light, sky, reflections: refl,
    /** Call when the camera teleports so TAA/motion blur do not smear across the jump (jumps over 8 m are detected anyway). */
    cut() { cut = true; } };
}
