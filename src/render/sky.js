/*
 * Late-afternoon sky. A small lookup table holds a real Rayleigh + Mie + ozone single-scattering integral for the fixed sun;
 * the visible sky samples it and adds the sun disc and two sheets of drifting cloud lit from the sun's side.
 * The same shader, with a wooded horizon and ground, is prefiltered (PMREM) into scene.environment, so ambient light matches what you see.
 */
import * as THREE from 'three';
import { pass, draw, target } from './fsq.js';
import { LL, GLSL_FOG } from './shared.js';
import { SUN_DIR } from '../core/config.js';

const LUT = `
uniform vec3 sun; const float PI = 3.14159265;
const float RE = 6360e3, RA = 6440e3; const vec3 BR = vec3(5.8, 13.5, 33.1) * 1e-6; const float BM = 6.0e-6; const vec3 BO = vec3(0.65, 1.88, 0.085) * 1e-6;
float top(vec3 p, vec3 d, float r) { float b = dot(p, d), c = dot(p, p) - r * r, h = b * b - c; return h < 0.0 ? -1.0 : -b + sqrt(h); }
vec3 dens(float h) { return vec3(exp(-h / 8000.0), exp(-h / 1200.0), max(0.0, 1.0 - abs(h - 25000.0) / 15000.0)); }
vec3 ext(vec3 od) { return exp(-(BR * od.x + BM * 1.1 * od.y + BO * od.z)); }
void main() {
  float az = uv.x * PI, el = uv.y * uv.y * PI * 0.5;           // azimuth measured from the sun, more rows near the horizon
  vec3 s = vec3(cos(asin(sun.y)), sun.y, 0.0), d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 p0 = vec3(0.0, RE + 600.0, 0.0); float L = min(top(p0, d, RA), 180e3), t0 = 0.0;
  vec3 od = vec3(0.0), R = vec3(0.0), M = vec3(0.0), A = vec3(0.0);
  for (int i = 0; i < 40; i++) {
    float t1 = L * pow(float(i + 1) / 40.0, 2.0), dt = t1 - t0; vec3 p = p0 + d * (t0 + dt * 0.5); t0 = t1;
    vec3 dn = dens(length(p) - RE) * dt; od += dn;
    float Ls = top(p, s, RA); vec3 ol = vec3(0.0);
    for (int j = 0; j < 10; j++) ol += dens(length(p + s * Ls * (float(j) + 0.5) / 10.0) - RE) * Ls / 10.0;
    vec3 T = ext(od + ol); R += T * dn.x; M += T * dn.y; A += ext(od) * dn.x * ext(ol * 0.35);
  }
  float mu = dot(d, s), g = 0.78, g2 = g * g;
  float pr = 3.0 / (16.0 * PI) * (1.0 + mu * mu), pm = 3.0 / (8.0 * PI) * (1.0 - g2) * (1.0 + mu * mu) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
  o = vec4(R * BR * pr + M * BM * pm + A * BR * 0.016, 1.0);  // last term stands in for multiple scattering
}`;

// Tileable noise: R billowy cloud shape, G fine erosion, B wispy streaks.
const NOISE = `
float h(vec2 p, float per, float s) { p = mod(p, per); return fract(sin(dot(p, vec2(12.9898, 78.233)) + s) * 43758.5453); }
float n(vec2 x, float per, float s) { vec2 i = floor(x), f = fract(x); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); return mix(mix(h(i, per, s), h(i + vec2(1, 0), per, s), f.x), mix(h(i + vec2(0, 1), per, s), h(i + vec2(1, 1), per, s), f.x), f.y); }
float w(vec2 x, float per, float s) { vec2 i = floor(x), f = fract(x); float m = 1.0; for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) { vec2 g = vec2(a, b); vec2 q = g + vec2(h(i + g, per, s), h(i + g, per, s + 3.7)) - f; m = min(m, dot(q, q)); } return 1.0 - sqrt(m); }
void main() {
  float a = 0.0, k = 0.5, f = 4.0; for (int i = 0; i < 6; i++) { a += n(uv * f, f, 1.0 + float(i)) * k; k *= 0.52; f *= 2.0; }
  float b = w(uv * 6.0, 6.0, 2.0) * 0.55 + w(uv * 12.0, 12.0, 5.0) * 0.28 + w(uv * 25.0, 25.0, 6.0) * 0.17;
  float d = w(uv * 20.0, 20.0, 9.0) * 0.6 + n(uv * 64.0, 64.0, 4.0) * 0.4;
  vec2 q = uv + 0.05 * vec2(n(uv * 3.0, 3.0, 11.0), n(uv * 3.0, 3.0, 12.0)); float c = 0.0; k = 0.5; vec2 e = vec2(3.0, 18.0);
  for (int i = 0; i < 5; i++) { c += n(q * e, 288.0, 20.0 + float(i)) * k; k *= 0.55; e *= 2.0; }
  o = vec4(clamp(a * 0.55 + b * 0.55, 0.0, 1.0), d, c, 1.0);
}`;

const VS = `varying vec3 vD; void main() { vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`;
const FS = `
varying vec3 vD; uniform sampler2D lut; uniform sampler2D noiseT; uniform float llTime; uniform vec3 llSunCol; uniform float skyGain; uniform float disc;
${GLSL_FOG}
vec3 atmos(vec3 d) {
  vec2 a = normalize(d.xz + 1e-5), s = normalize(llSunDir.xz); float az = acos(clamp(dot(a, s), -1.0, 1.0)) / 3.14159265;
  return texture2D(lut, vec2(az, sqrt(clamp(asin(clamp(d.y, 0.0, 1.0)) / 1.5707963, 0.0, 1.0)))).rgb * skyGain;
}
float shape(vec2 p, float lod) {
  vec4 n = texture2DLodEXT(noiseT, p, lod); float e = texture2DLodEXT(noiseT, p * 3.7 + 0.31, lod).g, big = texture2DLodEXT(noiseT, p * 0.23 + 0.17, 0.0).r;
  return smoothstep(0.0, 0.30, n.r - (1.0 - e) * 0.17 - mix(0.82, 0.50, smoothstep(0.38, 0.66, big)));
}
void main() {
  vec3 d = normalize(vD); float mu = dot(d, llSunDir); vec3 u = normalize(vec3(d.x, max(d.y, 0.004), d.z));
  vec3 c = atmos(u); float sunVis = 1.0;
  if (d.y > 0.015) {
    // high thin streaks
    vec2 q = u.xz / (u.y + 0.12); vec2 pc = q * 0.055 + llTime * vec2(0.00022, 0.00010);
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8); float ci = texture2D(noiseT, rot * pc).b, cm = texture2D(noiseT, pc * 0.4 + 0.4).r;
    float cir = smoothstep(0.46, 0.80, ci) * smoothstep(0.42, 0.66, cm) * 0.38 * smoothstep(0.02, 0.2, d.y);
    vec3 litc = llSunCol * (0.11 + 0.45 * llHG(mu, 0.6));
    c = mix(c, litc + c * 0.35, cir);
    // broken fair-weather cumulus, shaded by stepping the density toward the sun
    vec2 p = u.xz / (u.y + 0.05) * 0.115 + llTime * vec2(0.00050, 0.00022) + 0.37; float lod = clamp(log2(0.10 / (u.y + 0.02)), 0.0, 4.0);
    float dn = shape(p, lod) * smoothstep(0.03, 0.14, d.y);
    if (dn > 0.002) {
      vec2 sd = normalize(llSunDir.xz) * 0.011; float od = shape(p + sd, lod + 0.5) * 0.9 + shape(p + sd * 2.6, lod + 1.0) * 0.8;
      float sh = exp(-od * 1.5), powder = 1.0 - exp(-dn * 3.0);
      vec3 lit = llSunCol * (0.045 + 0.24 * sh * (0.6 + 0.4 * powder) + sh * (1.0 - dn) * 0.55 * llHG(mu, 0.72));
      vec3 amb = vec3(0.27, 0.35, 0.47) * (0.75 + 0.25 * (1.0 - dn));
      float al = 1.0 - exp(-dn * 3.4); c = mix(c, lit + amb, al); sunVis *= 1.0 - al * 0.96;
    }
    sunVis *= 1.0 - cir * 0.5;
  }
  #ifndef ENV
    float a = acos(clamp(mu, -1.0, 1.0)), rim = clamp(a / 0.0072, 0.0, 1.0);
    c += llSunCol * disc * (1.0 - smoothstep(0.86, 1.0, rim)) * (0.45 + 0.55 * sqrt(max(1.0 - rim * rim, 0.0))) * 3.2 * sunVis;
    c += llSunCol * disc * 0.05 * exp(-a * 34.0) * (0.3 + 0.7 * sunVis);
    c = llApplyFog(c, vec3(cameraPosition.x, clamp(cameraPosition.y, 0.0, 1200.0), cameraPosition.z), normalize(vec3(d.x, max(d.y, -0.02), d.z)), 30000.0);
  #else
    c = llApplyFog(c, vec3(0.0, 350.0, 0.0), u, 30000.0);
    // what a rider actually has around them: dark conifers up to ~12 degrees, brown-green ground below, lit from the sun's far side
    float tree = 1.0 - smoothstep(0.02, 0.22, d.y + 0.05 * sin(atan(d.z, d.x) * 23.0) * sin(atan(d.z, d.x) * 7.0));
    vec3 wood = mix(vec3(0.085, 0.105, 0.085), vec3(0.24, 0.20, 0.11), clamp(-mu * 0.6 + 0.35, 0.0, 1.0));
    vec3 soil = vec3(0.24, 0.185, 0.115); c = mix(c, wood, tree * 0.80); c = mix(c, soil, 1.0 - smoothstep(-0.12, 0.0, d.y));
  #endif
  gl_FragColor = vec4(min(c, vec3(60.0)), 1.0);
}`.replaceAll('texture2DLodEXT', 'textureLod');

export function createSky(renderer, scene) {
  const lut = target(256, 128, { wrapS: THREE.ClampToEdgeWrapping });
  const noise = target(512, 512, { type: THREE.UnsignedByteType, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const m1 = pass('skyLUT', LUT, { sun: { value: new THREE.Vector3(...SUN_DIR) } }), m2 = pass('cloudNoise', NOISE);
  draw(renderer, m1, lut); draw(renderer, m2, noise);

  const uni = () => ({ lut: { value: lut.texture }, noiseT: { value: noise.texture }, skyGain: { value: 34 }, disc: { value: 1 }, llTime: LL.llTime, llSunCol: LL.llSunCol, llSunDir: LL.llSunDir, llFogP: LL.llFogP, llHazeCool: LL.llHazeCool, llHazeWarm: LL.llHazeWarm });
  const mat = new THREE.ShaderMaterial({ name: 'sky', uniforms: uni(), vertexShader: VS, fragmentShader: FS, side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessEqualDepth });
  const geo = new THREE.BoxGeometry(2, 2, 2);
  const mesh = new THREE.Mesh(geo, mat); mesh.name = 'sky'; mesh.frustumCulled = false; mesh.renderOrder = 1000; mesh.matrixAutoUpdate = false; mesh.castShadow = false;
  scene.add(mesh);                                              // drawn last among opaques: only pays for pixels that show sky

  const envScene = new THREE.Scene(), em = new THREE.ShaderMaterial({ name: 'skyEnv', defines: { ENV: '' }, uniforms: uni(), vertexShader: VS, fragmentShader: FS, side: THREE.BackSide, depthWrite: false });
  const eb = new THREE.Mesh(geo, em); eb.frustumCulled = false; envScene.add(eb);
  const pm = new THREE.PMREMGenerator(renderer), rt = pm.fromScene(envScene, 0.02, 0.1, 10);
  pm.dispose(); em.dispose();
  scene.environment = rt.texture; scene.background = null;
  return { mesh, material: mat, env: rt.texture, noise: noise.texture };
}
