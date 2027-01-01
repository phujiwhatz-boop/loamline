// State shared by every material, pass and particle shader. Module-level singletons: materials patched before
// createRenderer() runs hold the same uniform objects, so they light up as soon as the renderer starts writing them.
import { MAP } from '../maps/current.js';
import * as THREE from 'three';
import { SUN_DIR } from '../core/config.js';

const V3 = THREE.Vector3, V4 = THREE.Vector4;

/** Uniform objects injected BY REFERENCE into all patched materials. Written once per frame by renderer.js / shadows.js. */
export const LL = {
  // cascaded shadow atlas (1 texture unit; hardware depth compare)
  llSM: { value: null },
  llLR: { value: new THREE.Matrix3() },                         // world -> light space rotation
  llCas: { value: [new V4(0, 0, 1, 0), new V4(0, 0, 1, 0), new V4(0, 0, 1, 0)] },   // light-space centre xy, radius, depth of near plane
  llCasB: { value: [new V4(1, 0, 0, 0), new V4(1, 1, 0, 0), new V4(1, 2, 0, 0)] },  // depth range, atlas slot, texel size (m), -
  llSMp: { value: new V4(0, 1 / 3, 1 / 2048, 8) },              // cascade count, 1/slots, 1/resolution, PCF taps
  // frame
  llTime: { value: 0 }, llFrame: { value: 0 },                  // llFrame = 0 when TAA is off so that noise stays put
  llSunCol: { value: new V3(1, 1, 1) },
  llSunDir: { value: new V3(...SUN_DIR) },
  // haze (same function in the composite pass, reflections, sky horizon and particles)
  llFogP: { value: new V4(MAP.theme.fog ?? 2.6e-4, 0.0021, 0, 0) },              // density at base, height falloff, base height, 1 = forward fog (reflection pass)
  llHazeCool: { value: new V3(...(MAP.theme.haze?.cool || [0.25, 0.42, 0.70])) },
  llHazeWarm: { value: new V3(...(MAP.theme.haze?.warm || [1.30, 0.92, 0.58])) },
  // wind + rider push for vegetation
  llWind: { value: new V4(0.8, 0.6, 0.6, 0) },                  // dir xz, strength, -
  llPush: { value: new V4(0, -9999, 0, 0.9) },                  // bike position, radius
  llFill: { value: new V3(...(MAP.theme.fill || [1.55, 1.25, 0.88])) },                   // light bounced between sunlit ground, trunks and crowns; strongest in shade
  llSSSk: { value: 1 },                                         // global subsurface multiplier (graphics menu)
  llDbg: { value: 0 },                                          // 0 normal, 1 SSS only, 2 cascade tint, 3 raw sun shadow
};

/** Scenes holding soft/transparent effects; the renderer draws them after fog with depth available as a texture. */
export const fxScenes = [];
/** Late-bound modules, so creation order does not matter. */
export const links = { reflections: null };
/** Uniforms available to fx materials. */
export const FX = {
  fxDepth: { value: null }, fxRes: { value: new THREE.Vector2(1, 1) }, fxNearFar: { value: new THREE.Vector2(0.1, 1000) },
};

export const GLSL_NOISE = /* glsl */`
float llIGN(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float llHash3(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float llNoise3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(llHash3(i), llHash3(i + vec3(1,0,0)), f.x), mix(llHash3(i + vec3(0,1,0)), llHash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(llHash3(i + vec3(0,0,1)), llHash3(i + vec3(1,0,1)), f.x), mix(llHash3(i + vec3(0,1,1)), llHash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
`;

// Height fog with per-channel extinction: blue is scattered in first, so far ridges go blue away from the sun and gold toward it.
export const GLSL_FOG = /* glsl */`
uniform vec3 llSunDir; uniform vec4 llFogP; uniform vec3 llHazeCool; uniform vec3 llHazeWarm;
float llHG(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-3), 1.5)); }
vec3 llHaze(vec3 rd) {
  float c = dot(rd, llSunDir), w = clamp(c * 0.5 + 0.5, 0.0, 1.0);
  return mix(llHazeCool, llHazeWarm, w * w * w) + llHazeWarm * 0.55 * llHG(c, 0.72);
}
float llFogDepth(vec3 ro, vec3 rd, float d) {
  float b = llFogP.y, k = b * rd.y * d;
  float integ = abs(k) > 1e-3 ? (1.0 - exp(-clamp(k, -12.0, 12.0))) / k : 1.0;
  return llFogP.x * exp(-b * clamp(ro.y - llFogP.z, -200.0, 2000.0)) * d * integ;
}
vec3 llFogT(vec3 ro, vec3 rd, float d) { return exp(-llFogDepth(ro, rd, d) * vec3(0.62, 0.86, 1.22)); }
vec3 llApplyFog(vec3 col, vec3 ro, vec3 rd, float d) { vec3 T = llFogT(ro, rd, d); return col * T + llHaze(rd) * (1.0 - T); }
`;

/*
 * Sun visibility. Cascades are chosen by position in light space (not view depth) so the same function serves the main view,
 * mirrored views, the volumetric march and particles. The seam between cascades is dithered and then resolved by TAA.
 */
export const GLSL_SHADOW = /* glsl */`
uniform highp sampler2DShadow llSM; uniform mat3 llLR; uniform vec4 llCas[3]; uniform vec4 llCasB[3]; uniform vec4 llSMp;
// xyz = coords inside cascade (uv 0..1, depth 0..1)
vec3 llCasCoord(int i, vec3 lp) {
  vec4 a = llCas[i];
  return vec3((lp.xy - a.xy) / (2.0 * a.z) + 0.5, (-lp.z - a.w) / llCasB[i].x);
}
float llEdge(vec3 c) { vec2 m = abs(c.xy - 0.5) * 2.0; return max(m.x, m.y); }
float llTap(vec3 c, vec2 off, float slot, float bias) {
  vec2 uv = clamp(c.xy + off, vec2(llSMp.z * 1.5), vec2(1.0 - llSMp.z * 1.5));
  return texture(llSM, vec3((uv.x + slot) * llSMp.y, uv.y, clamp(c.z - bias, 0.0, 0.99999)));
}
int llPick(vec3 lp, float dither, out vec3 c) {
  int n = int(llSMp.x + 0.5); float lim = 0.97 - 0.12 * dither;
  c = llCasCoord(0, lp); if (n > 0 && llEdge(c) < lim) return 0;
  if (n > 1) { c = llCasCoord(1, lp); if (llEdge(c) < lim) return 1; }
  if (n > 2) { c = llCasCoord(2, lp); if (llEdge(c) < lim) return 2; }
  return -1;
}
float llShadow1(vec3 wp, float dither) {   // single tap: fog march, particles
  vec3 c = vec3(0.0); int i = llPick(llLR * wp, dither, c);
  if (i < 0) return 1.0;
  return llTap(c, vec2(0.0), llCasB[i].y, 0.05 / llCasB[i].x);
}
float llShadow(vec3 wp, vec3 n, float noise, float push) {
  vec3 lp = llLR * wp, c = vec3(0.0); int i = llPick(lp, noise, c);
  if (i < 0) return 1.0;
  vec4 a = llCas[i], b = llCasB[i];
  // receiver offset along the normal, sized by the texel footprint, replaces large depth bias (no peter-panning under tyres)
  vec3 ln = llLR * n; float sl = sqrt(clamp(1.0 - ln.z * ln.z, 0.0, 1.0));
  lp += ln * b.z * (0.6 + 1.6 * sl) + vec3(0.0, 0.0, push);
  c = llCasCoord(i, lp);
  float inv = 0.5 / a.z, bias = b.z * 0.5 / b.x, phi = noise * 6.2831853;
  // Penumbra estimate with the compare sampler alone: "is anything in the way that is at least 1 / 4 / 14 m closer to the sun?"
  vec2 r0 = vec2(cos(phi), sin(phi));
  float o1 = 1.0 - llTap(c, r0 * 0.05 * inv, b.y, 1.0 / b.x);
  float o2 = 1.0 - llTap(c, vec2(-r0.y, r0.x) * 0.10 * inv, b.y, 4.0 / b.x);
  float o3 = 1.0 - llTap(c, -r0 * 0.18 * inv, b.y, 14.0 / b.x);
  float rad = max(0.012 + 0.025 * o1 + 0.055 * o2 + 0.13 * o3, b.z * 1.4) * inv;
  float s = 0.0, cnt = 0.0;
  for (int k = 0; k < 12; k++) {
    if (float(k) >= llSMp.w) break;
    float t = phi + float(k) * 2.3999632, r = sqrt((float(k) + 0.5) / llSMp.w);
    s += llTap(c, vec2(cos(t), sin(t)) * r * rad, b.y, bias * (1.0 + r)); cnt += 1.0;
  }
  s /= max(cnt, 1.0);
  bool last = float(i) > llSMp.x - 1.5;
  return last ? mix(s, 1.0, smoothstep(0.75, 0.95, llEdge(c))) : s;
}
`;
