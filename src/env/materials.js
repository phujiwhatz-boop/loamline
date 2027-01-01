// Environment materials. Everything is instanced through two vec4 attributes (iA: x y z scale, iB: yaw tint tiltX tiltZ), so one 32-byte record
// serves every plant, rock and impostor. Shading is delegated to RENDER's foliageMaterial / patchStandard; this module only injects instance
// placement, wind, LOD dithering, tint, ambient occlusion and moss, through the hook chain those functions document.
import * as THREE from 'three';
import { SUN_DIR } from '../core/config.js';

/** Shared uniforms. uCam is the *main* camera even while shadows or reflections render, so every pass picks the same LOD. */
export const ENV = {
  uCam: { value: new THREE.Vector3() }, uSun: { value: new THREE.Vector3(...SUN_DIR).normalize() },
  uTime: { value: 0 }, uFrame: { value: 0 }, uWindV: { value: new THREE.Vector4(0.8, 0.6, 0.6, 0) }, uPush: { value: new THREE.Vector4(0, -9999, 0, 0.9) },
};
let lib = null;
/** Use the render module when it loads, otherwise a plain PBR stand-in with the same signatures. */
export async function loadMaterialLib() {
  if (lib) return lib;
  try {
    const m = await import('../render/materials.js');
    ENV.uTime = m.LL.llTime; ENV.uFrame = m.LL.llFrame; ENV.uWindV = m.LL.llWind; ENV.uPush = m.LL.llPush;
    return lib = { foliage: m.foliageMaterial, standard: m.patchStandard, own: false };
  } catch (e) {
    console.warn('env: render materials unavailable, using fallback', e.message);
    const vars = m => { const f = m.onBeforeCompile; m.envBase = s => { f?.call(m, s); s.fragmentShader = s.fragmentShader.replace('void main() {', 'void main() {\n float llAmb = 1.0, llSunVis = 1.0;').replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= llAmb; reflectedLight.directDiffuse *= llSunVis;'); }; return m; };
    return lib = { own: true, standard: vars, foliage: ({ translucency, tint, thickness, wind, normalUp, pushable, shadowPush, sssPower, ...std }) => vars(new THREE.MeshStandardMaterial({ alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.75, ...std })) };
  }
}

// ------------------------------------------------------------------ GLSL
const COMMON_V = /* glsl */`
attribute vec4 iA; attribute vec4 iB;
uniform vec3 uCam; uniform vec4 uLod; uniform vec4 uSway; uniform float uTime; uniform vec4 uWindV; uniform vec4 uPush;
varying vec4 vFx;      // fade-in, fade-out, tint, AO
#ifndef ENV_IMPOSTOR
attribute vec4 aData;
varying vec4 vWn;      // world normal, moss
varying vec3 vPw; varying float vPh;   // position, per-bough brightness
mat3 envRot() {
  float c = cos(iB.x), s = sin(iB.x); vec3 X = vec3(c, 0.0, -s), Y = vec3(iB.z, 0.0, iB.w); Y.y = sqrt(max(1.0 - dot(Y, Y), 0.05)); Y = normalize(Y);
  X = normalize(X - Y * dot(X, Y)); return mat3(X, Y, cross(X, Y));
}
#endif
`;
// uSway: x sway at the top (m), y model height (m), z flutter gain, w 1 = bends away from the bike
const PLACE_V = /* glsl */`
{
  mat3 eR = envRot(); float s = iA.w, dist = distance(iA.xyz, uCam);
  vFx = vec4(smoothstep(uLod.x, uLod.y, dist), smoothstep(uLod.z, uLod.w, dist), iB.y, aData.r); vPh = mix(0.80, 1.18, fract(aData.b * 5.37));
  #ifdef ENV_SHRINK
    s *= 1.0 - vFx.y; vFx.y = 0.0;
  #endif
  vec3 q = position * s;
  float hh = clamp(position.y / uSway.y, 0.0, 1.2), gust = 0.55 + 0.45 * sin(uTime * 0.55 - dot(iA.xz, uWindV.xy) * 0.03), ph = dot(iA.xz, vec2(0.083, 0.057));
  float sway = sin(uTime * 1.25 + ph * 6.0) * 0.5 + sin(uTime * 2.1 + ph * 11.0) * 0.22 + 0.32;
  vec3 w = vec3(uWindV.x, 0.0, uWindV.y) * (sway * gust * hh * hh * uSway.x * s);
  float p2 = aData.b * 6.2832 + dot(iA.xz, vec2(1.3, 2.1));
  w += vec3(uWindV.x * 0.6, 1.0, uWindV.y * 0.6) * (sin(uTime * 2.6 + p2) * 0.65 + sin(uTime * 6.1 + p2 * 1.7) * 0.35 * gust) * aData.g * uSway.z * s;
  w *= uWindV.z * 1.4;
  #ifdef ENV_PUSH
    vec3 pd = eR * q + iA.xyz - uPush.xyz; float pr = length(pd.xz), pk = clamp(1.0 - pr / uPush.w, 0.0, 1.0) * step(abs(pd.y), 2.0);
    w += vec3(pd.x, -0.6 * pr, pd.z) / max(pr, 0.05) * pk * 0.42 * min(hh * 2.5, 1.0);
  #endif
  transformed = eR * q + iA.xyz + w; vPw = transformed;
  #ifndef ENV_DEPTH
    vWn = vec4(eR * normal, aData.a);
  #endif
  if (vFx.x <= 0.0 || vFx.y >= 1.0) transformed = iA.xyz;          // whole instance outside this LOD: degenerate, no fill
}
`;
const DITHER_F = /* glsl */`
uniform float uFrame;
varying vec4 vFx;
float envIGN(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void envDither() { float d = envIGN(gl_FragCoord.xy + 5.588238 * uFrame) * 0.998 + 0.001; if (d >= vFx.x || d < vFx.y) discard; }
// Averaging shrinks thin needles below the alpha threshold at distance: give the coverage back per mip.
float envAlpha(float a, vec2 uv, vec2 size) { vec2 dx = dFdx(uv) * size, dy = dFdy(uv) * size; float m = 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1.0)); return a * (1.0 + min(m, 5.0) * 0.16); }
vec3 envTint(float t) { return mix(vec3(0.86, 0.92, 1.0), vec3(1.16, 1.05, 0.80), t) * mix(0.84, 1.14, fract(t * 7.31)); }
float envN2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec4 h = fract(sin(vec4(dot(i, vec2(127.1, 311.7)), dot(i + vec2(1, 0), vec2(127.1, 311.7)), dot(i + vec2(0, 1), vec2(127.1, 311.7)), dot(i + 1.0, vec2(127.1, 311.7)))) * 43758.5453); return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y); }
`;
const NB = THREE.ShaderChunk.normal_fragment_begin;

/** Compose: base hook (RENDER or fallback) + ours + post step that scales transmission so bark does not glow. */
function inject(mat, uniforms, vertex, fragment, key, transExpr) {
  const ours = s => {
    Object.assign(s.uniforms, { uCam: ENV.uCam, uSun: ENV.uSun, uTime: ENV.uTime, uFrame: ENV.uFrame, uWindV: ENV.uWindV, uPush: ENV.uPush }, uniforms);
    s.vertexShader = vertex(s.vertexShader); s.fragmentShader = fragment(s.fragmentShader);
  };
  if (mat.llPatched) {
    mat.onBeforeCompile = ours; mat.customProgramCacheKey = () => key;
    const chained = mat.onBeforeCompile;                                   // RENDER's getter returns ours + theirs
    Object.defineProperty(mat, 'onBeforeCompile', { configurable: true, value: (s, r) => { chained(s, r); if (transExpr) s.fragmentShader = s.fragmentShader.replace('* llSSSp.x * llSSS *', `* llSSSp.x * (${transExpr}) * llSSS *`); } });
  } else { const base = mat.envBase; mat.onBeforeCompile = s => { base?.(s); ours(s); }; mat.customProgramCacheKey = () => 'fb|' + key; }
  return mat;
}
const vtx = v => v.replace('#include <common>', '#include <common>\n' + COMMON_V).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + PLACE_V)
  .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = envRot() * normal;');

/**
 * Leaves + bark sharing one atlas. o: {map, normalMap, sway:[top,height,flutter], push, shrink, barkV (uv.y above which texels are wood), atlas px}
 * Returns {mat, depth, lod(a,b,c,d) -> uniform holder}; call once per LOD since the fade distances are per material.
 */
export function foliage(L, o) {
  const u = { uLod: { value: new THREE.Vector4(-2, -1, 1e6, 1e6 + 1) }, uSway: { value: new THREE.Vector4(...o.sway, o.push ? 1 : 0) } };
  const mat = L.foliage({ map: o.map, normalMap: o.normalMap, normalScale: new THREE.Vector2(o.bump ?? 1, -(o.bump ?? 1)), alphaTest: 0.42, translucency: o.translucency ?? 1, tint: o.tint, thickness: 0.05, roughness: o.roughness ?? 0.78, envMapIntensity: 0.9, wind: 0, color: o.color ?? 0xffffff });
  const defs = (o.push ? '#define ENV_PUSH\n' : '') + (o.shrink ? '#define ENV_SHRINK\n' : ''), size = (o.size ?? 2048).toFixed(1), bark = (o.barkV ?? 2).toFixed(3);
  inject(mat, u, v => defs + vtx(v), f => f.replace('#include <common>', '#include <common>\n' + DITHER_F + 'varying vec4 vWn; varying vec3 vPw; varying float vPh;')
    .replace('#include <map_fragment>', /* glsl */`
      envDither();
      { vec4 t = texture2D(map, vMapUv); t.a = envAlpha(t.a, vMapUv, vec2(${size})); float wood = step(${bark}, vMapUv.y);
        if (wood > 0.5) t.a = 1.0;
        ${o.leaf ? `if (wood < 0.5) t.rgb = dot(t.rgb, vec3(0.4, 0.45, 0.15)) * vec3(${o.leaf.join(',')});` : ''}
        t.rgb *= mix(envTint(vFx.z) * vPh, vec3(mix(0.85, 1.12, vFx.z)), wood);
        float ms = vWn.w * smoothstep(0.25, 0.85, vWn.y * 0.75 + envN2(vPw.xz * 3.0 + vPw.y) * 0.7) * smoothstep(0.15, 0.5, t.g * 3.0 + 0.2);
        t.rgb = mix(t.rgb, vec3(0.062, 0.085, 0.020) * (0.6 + 0.9 * envN2(vPw.xz * 21.0 + vPw.yy * 13.0)), ms * wood);
        t.rgb *= mix(0.62, 1.0, vFx.w); diffuseColor *= t; llAmb = vFx.w; llSunVis = mix(0.55, 1.0, smoothstep(0.1, 0.7, vFx.w)); }`)
    .replace('#include <normal_fragment_begin>', NB.replace('normal *= faceDirection;', '')),
  `env-fol|${defs}|${size}|${bark}|${o.leaf || ''}`, o.barkV ? `(1.0 - step(${bark}, vMapUv.y)) * vFx.w` : 'vFx.w');
  const depth = depthMat(u, defs, { map: o.map, alphaTest: 0.42 }); return { mat, depth, uLod: u.uLod, uSway: u.uSway };
}

/** Granite with moss gathering on upward faces. */
export function rock(L, o) {
  const u = { uLod: { value: new THREE.Vector4(-2, -1, 1e6, 1e6 + 1) }, uSway: { value: new THREE.Vector4(0, 1, 0, 0) }, uMoss: { value: o.moss } };
  const mat = L.standard(new THREE.MeshStandardMaterial({ map: o.map, normalMap: o.normalMap, normalScale: new THREE.Vector2(1.1, -1.1), roughness: 0.88, color: o.color ?? 0xffffff }), {});
  inject(mat, u, vtx, f => f.replace('#include <common>', '#include <common>\n' + DITHER_F + 'varying vec4 vWn; varying vec3 vPw; uniform sampler2D uMoss; float envMs;')
    .replace('#include <map_fragment>', /* glsl */`
      envDither();
      { vec4 t = texture2D(map, vMapUv); float l = dot(t.rgb, vec3(0.33));
        envMs = smoothstep(0.62, 0.86, vWn.y * 0.80 + envN2(vPw.xz * 1.9 + vPw.y) * 0.34 + envN2(vPw.xz * 9.0 + vPw.y * 5.0) * 0.14 - l * 0.35) * vWn.w * step(0.25, vFx.z);
        t.rgb = mix(t.rgb * mix(0.72, 1.05, vFx.z), texture2D(uMoss, vPw.xz * 1.1).rgb, envMs * ${(o.mossK ?? 0.92).toFixed(2)}); diffuseColor.rgb *= t.rgb * mix(0.6, 1.0, vFx.w); llAmb = vFx.w; }`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.97, envMs);'), 'env-rock', null);
  return { mat, depth: depthMat(u, '', {}), uLod: u.uLod };
}

function depthMat(u, defs, params) {
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: params.map ? THREE.DoubleSide : THREE.FrontSide, ...params });
  d.onBeforeCompile = s => { Object.assign(s.uniforms, { uCam: ENV.uCam, uTime: ENV.uTime, uWindV: ENV.uWindV, uPush: ENV.uPush, uSway: u.uSway, uLod: { value: new THREE.Vector4(-2, -1, 1e6, 1e6 + 1) } });
    s.vertexShader = defs + '#define ENV_DEPTH\n' + s.vertexShader.replace('#include <common>', '#include <common>\n' + COMMON_V).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + PLACE_V); };
  d.customProgramCacheKey = () => 'env-depth|' + defs + (params.map ? 'm' : ''); return d;
}

// ------------------------------------------------------------------ impostors
export const IMP = { AZ: 8, FW: 128, FH: 256, W: 2048, H: 2560, EL0: 0.10, EL1: 0.66 };
const IMP_V = /* glsl */`
#define ENV_IMPOSTOR
uniform vec3 uSun; uniform vec4 uKeep; uniform vec4 uImp[IMP_N];
varying vec4 vIm;      // uv inside the frame, azimuth frame + fraction, elevation blend
varying vec4 vIr;      // yaw cos/sin, atlas cell x/y in frames
varying float vHy;
` + COMMON_V;
const IMP_PLACE = /* glsl */`
{
  vec4 T = uImp[int(iB.z + 0.5)]; float s = iA.w, dist = distance(iA.xyz, uCam); vec3 c = iA.xyz + vec3(0.0, T.y * s, 0.0);
  #ifdef ENV_DEPTH
    vec3 toC = uSun; float keep = 1.0; vFx = vec4(1.0, 0.0, iB.y, 1.0);
  #else
    vec3 toC = cameraPosition - c;
    // Thin out with distance by rank; survivors swell a little, so the canopy keeps its cover without a visible change.
    float keep = mix(1.0, uKeep.z, smoothstep(uKeep.x, uKeep.y, dist)) * uKeep.w;
    vFx = vec4(smoothstep(uLod.x, uLod.y, dist) * clamp((keep - iB.w) * 14.0, 0.0, 1.0), 0.0, iB.y, 1.0);
  #endif
  float hl = max(length(toC.xz), 1e-3); vec2 h = toC.xz / hl; float e = clamp(atan(toC.y, hl), 0.0, 1.1);
  vec3 rt = vec3(h.y, 0.0, -h.x), up = vec3(-sin(e) * h.x, cos(e), -sin(e) * h.y);
  float hh = position.y * 0.5 + 0.5, gust = 0.55 + 0.45 * sin(uTime * 0.55 - dot(iA.xz, uWindV.xy) * 0.03), ph = dot(iA.xz, vec2(0.083, 0.057));
  float sway = (sin(uTime * 1.25 + ph * 6.0) * 0.5 + sin(uTime * 2.1 + ph * 11.0) * 0.22 + 0.32) * gust * hh * hh * T.z * s * uWindV.z * 1.4;
  transformed = c + rt * position.x * T.x * s * (1.0 + 0.75 * (1.0 - keep)) + up * position.y * T.y * s + vec3(uWindV.x, 0.0, uWindV.y) * sway;
  float cy = cos(iB.x), sy = sin(iB.x); vec2 l = vec2(h.x * cy - h.y * sy, h.x * sy + h.y * cy);
  vIm = vec4(position.xy * 0.5 + 0.5, atan(l.x, l.y) / 6.2831853 * 8.0 + 8.0, clamp((e - 0.10) / 0.56, 0.0, 1.0));
  vIr = vec4(cy, sy, mod(iB.z + 0.25, 2.0) < 1.0 ? 0.0 : 8.0, floor(iB.z * 0.5 + 0.01) * 2.0); vHy = hh;
  #ifdef ENV_DEPTH
    if (dist > uKeep.x) transformed = iA.xyz;
  #else
    if (vFx.x <= 0.0) transformed = iA.xyz;
  #endif
}
`;
const IMP_F = /* glsl */`
varying vec4 vIm; varying vec4 vIr; varying float vHy;
vec2 envFrame(float k, float el) { vec2 uv = vec2(clamp(vIm.x, 0.012, 0.988), clamp(1.0 - vIm.y, 0.006, 0.994)); return (vec2(vIr.z + mod(k, 8.0), vIr.w + el) + uv) * vec2(${(IMP.FW / IMP.W).toFixed(6)}, ${(IMP.FH / IMP.H).toFixed(6)}); }
`;

/** One quad per tree; two azimuth frames cross-faded, elevation picked per pixel by dither. imp: vec4[] {halfW, halfH, sway, -} */
export function impostor(L, o) {
  const n = o.types.length, uImp = { value: o.types }, uKeep = { value: new THREE.Vector4(700, 3200, 0.42, 1) }, uLod = { value: new THREE.Vector4(-2, -1, 1e6, 1e6 + 1) }, uN = { value: o.normalMap };
  const mat = L.foliage({ map: o.map, alphaTest: 0.42, translucency: 0.75, tint: o.tint, color: o.color ?? 0xffffff, thickness: 0.05, roughness: 0.85, envMapIntensity: 0.9, wind: 0 });
  const v0 = s => s.replace('#include <common>', '#include <common>\n' + IMP_V.replace('IMP_N', n)).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + IMP_PLACE);
  inject(mat, { uImp, uKeep, uLod, uImpN: uN }, v => v0(v).replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);'),
    f => f.replace('#include <common>', '#include <common>\n' + DITHER_F + IMP_F + 'uniform sampler2D uImpN; vec4 envNm;')
      .replace('#include <map_fragment>', /* glsl */`
        envDither();
        { float k = floor(vIm.z), w = smoothstep(0.15, 0.85, fract(vIm.z)), dn = envIGN(gl_FragCoord.yx + 3.7 + 2.9 * uFrame), el = step(dn, vIm.w);
          vec2 a = envFrame(k, el), b = envFrame(k + 1.0, el); // the frame switches per pixel (dithered elevation), so implicit derivatives would pick the 1 px mip: pass the real ones
          vec2 gs = vec2(${(IMP.FW / IMP.W).toFixed(6)}, ${(IMP.FH / IMP.H).toFixed(6)}), gx = dFdx(vIm.xy) * gs, gy = dFdy(vIm.xy) * gs; vec4 ta = textureGrad(map, a, gx, gy), tb = textureGrad(map, b, gx, gy), t = mix(ta, tb, w);
          t.rgb = (ta.rgb * ta.a * (1.0 - w) + tb.rgb * tb.a * w) / max(t.a, 1e-3);
          envNm = textureGrad(uImpN, w < 0.5 ? a : b, gx, gy); t.a = min(t.a * 1.4, envAlpha(t.a, vIm.xy, vec2(${IMP.FW}.0, ${IMP.FH}.0)));
          ${o.leaf ? `t.rgb = dot(t.rgb, vec3(0.4, 0.45, 0.15)) * vec3(${o.leaf.join(',')});` : ''}
          float ao = envNm.a; t.rgb *= envTint(vFx.z) * mix(0.62, 1.0, ao); diffuseColor *= t; llAmb = ao;
          // stand shadowing: no tree casts onto these beyond the last cascade, and deep crowns never see the sun
          llSunVis = mix(0.25, 1.0, smoothstep(0.25, 0.85, ao)) * mix(0.30, 1.0, smoothstep(0.10, 0.75, vHy)); }`)
      .replace('#include <normal_fragment_begin>', 'vec3 envL = envNm.xyz * 2.0 - 1.0; vec3 normal = normalize((viewMatrix * vec4(envL.x * vIr.x + envL.z * vIr.y, envL.y, -envL.x * vIr.y + envL.z * vIr.x, 0.0)).xyz); vec3 nonPerturbedNormal = normal;')
      .replace('#include <normal_fragment_maps>', ''), 'env-imp' + n, 'envNm.a');
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: o.map, alphaTest: 0.3, side: THREE.DoubleSide }), dk = { value: new THREE.Vector4(420, 0, 0, 1) };
  depth.onBeforeCompile = s => { Object.assign(s.uniforms, { uCam: ENV.uCam, uSun: ENV.uSun, uTime: ENV.uTime, uWindV: ENV.uWindV, uPush: ENV.uPush, uImp, uKeep: dk, uLod, uSway: { value: new THREE.Vector4() } });
    s.vertexShader = '#define ENV_DEPTH\n' + v0(s.vertexShader);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + IMP_F).replace('#include <map_fragment>', 'diffuseColor = texture2D(map, envFrame(floor(vIm.z + 0.5), step(0.5, vIm.w)));'); };
  depth.customProgramCacheKey = () => 'env-imp-depth' + n;
  return { mat, depth, uKeep, uLod };
}
