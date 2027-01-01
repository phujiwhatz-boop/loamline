// Lake and puddle surface shading. Depth under the surface comes from a baked bathymetry map (lake) or a vertex attribute (puddles),
// not from the depth buffer, so water can be drawn in the main pass, write depth, and get fog/AO/TAA like everything else.
import * as THREE from 'three';
import { LL, GLSL_FOG, GLSL_NOISE, GLSL_SHADOW } from './shared.js';

let waveTex = null;
/** Tileable slope map: many small sine waves with whole-number wave vectors, biased along the wind. rg = slope, b = height. */
function waves() {
  if (waveTex) return waveTex;
  const N = 128, d = new Uint8Array(N * N * 4), W = []; let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 42; i++) { const k = 2 + Math.floor(rnd() * rnd() * 22), a = 0.64 + (rnd() - 0.5) * 2.6; const kx = Math.round(k * Math.cos(a)), ky = Math.round(k * Math.sin(a)); W.push([kx, ky, rnd() * 6.283, 1 / (2 + Math.hypot(kx, ky)) ** 1.15]); }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let sx = 0, sy = 0, h = 0; for (const w of W) { const p = (w[0] * x + w[1] * y) / N * 6.283185 + w[2], c = Math.cos(p) * w[3]; sx += c * w[0]; sy += c * w[1]; h += Math.sin(p) * w[3]; }
    const o = (y * N + x) * 4; d[o] = Math.max(0, Math.min(255, 127.5 + sx * 21)); d[o + 1] = Math.max(0, Math.min(255, 127.5 + sy * 21)); d[o + 2] = Math.max(0, Math.min(255, 127.5 + h * 90)); d[o + 3] = 255;
  }
  waveTex = new THREE.DataTexture(d, N, N); waveTex.wrapS = waveTex.wrapT = THREE.RepeatWrapping; waveTex.magFilter = THREE.LinearFilter; waveTex.minFilter = THREE.LinearMipmapLinearFilter; waveTex.generateMipmaps = true; waveTex.anisotropy = 8; waveTex.needsUpdate = true;
  return waveTex;
}

const VERT = `
#ifdef PUDDLE
attribute vec3 pud; varying vec3 vP;   // depth, radius 0..1, plane height
#endif
varying vec3 vW;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
#ifdef PUDDLE
  vP = pud;
#endif
  gl_Position = projectionMatrix * viewMatrix * w; }`;

const FRAG = `
precision highp sampler2DShadow;
varying vec3 vW;
#ifdef PUDDLE
varying vec3 vP;
#else
uniform sampler2D bathy; uniform vec4 bbox;     // min xz, size xz
#endif
uniform sampler2D waveT; uniform sampler2D refl; uniform mat4 reflM; uniform vec4 reflP;  // on 0..1, plane y, max mip, -
uniform float llTime; uniform float llFrame; uniform vec3 llSunCol; uniform float llDbg; uniform vec3 deepCol; uniform vec4 ripple;
${GLSL_NOISE}${GLSL_FOG}${GLSL_SHADOW}
vec2 slope(vec2 p) { return texture2D(waveT, p).rg * 2.0 - 1.0; }
void main() {
  vec3 V = cameraPosition - vW; float dist = length(V); V /= dist; float t = llTime, dn = llIGN(gl_FragCoord.xy + 5.588 * llFrame);
#ifdef PUDDLE
  float edge = llNoise3(vec3(vW.xz * 3.1, 1.0)) * 0.55 + llNoise3(vec3(vW.xz * 8.7, 2.0)) * 0.25;
  float depth = min(vP.x, 0.12) + (0.62 - vP.y * vP.y * 0.9 - edge * 0.42) * 0.10;
  if (depth < 0.0 || vP.y > 0.995) discard;
  vec2 sl = (slope(vW.xz * 0.9 + t * vec2(0.05, 0.03)) + slope(vW.zx * 1.7 - t * vec2(0.04, 0.06))) * 0.010;
  vec2 rd2 = vW.xz - ripple.xy; float rl = length(rd2), age = t - ripple.z;   // wheel strike rings
  sl += rd2 / max(rl, 0.02) * sin(rl * 34.0 - age * 22.0) * exp(-rl * 2.2 - age * 2.4) * step(rl, age * 1.4 + 0.1) * 0.16 * ripple.w;
  vec3 deep = vec3(0.030, 0.020, 0.012), bed = vec3(0.055, 0.034, 0.020); float absb = 14.0, soft = 0.022, rough = 0.03;
#else
  vec2 bu = (vW.xz - bbox.xy) / bbox.zw; float depth = texture2D(bathy, bu).r;
  if (depth < 0.0 || any(greaterThan(abs(bu - 0.5), vec2(0.5)))) discard;
  float calm = smoothstep(0.0, 2.5, depth), patch1 = texture2D(waveT, vW.xz * 0.0021 + t * 0.0007).b;
  float amp = mix(0.35, 1.0, calm) * mix(0.35, 1.25, smoothstep(0.35, 0.7, patch1));
  vec2 sl = slope(vW.xz * 0.028 + t * vec2(0.010, 0.007)) * 0.55 + slope(vW.zx * vec2(-0.071, 0.071) + t * vec2(-0.013, 0.021)) * 0.6 + slope(vW.xz * 0.23 + t * vec2(0.045, 0.026)) * 0.5;
  float df = 1.0 / (1.0 + dist * 0.006); sl *= 0.11 * amp;
  vec3 deep = deepCol, bed = vec3(0.17, 0.145, 0.095); float absb = 0.85, soft = 0.10, rough = mix(0.11, 0.07, df);
#endif
  vec3 N = normalize(vec3(-sl.x, 1.0, -sl.y));
  float nv = clamp(dot(N, V), 0.02, 1.0), F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  vec3 R = reflect(-V, N); R.y = abs(R.y);
  float shade = llShadow1(vW + vec3(0.0, 0.1, 0.0), dn);
  // Body: bed seen through the water, plus light scattered back by the water itself.
  float path = depth * (1.0 + 0.8 / max(nv, 0.25)); vec3 Tw = exp(-path * absb * vec3(1.0, 0.52, 0.62));
  vec3 E = llSunCol * max(llSunDir.y, 0.0) * shade + vec3(0.95, 1.15, 1.45);
  vec3 body = (bed * Tw + deep * (1.0 - Tw)) * E * 0.3183;
  // Planar reflection: the mirrored view, displaced by the surface slope. Mips stand in for roughness.
  vec3 sky = llHaze(normalize(vec3(R.x, max(R.y, 0.02), R.z))) * mix(1.0, 0.62, clamp(R.y * 1.6, 0.0, 1.0)); vec3 mir = sky;
  #ifdef PUDDLE
  float use = reflP.x * (1.0 - smoothstep(0.04, 0.20, abs(vP.z - reflP.y)));
  #else
  float use = reflP.x;
  #endif
  if (use > 0.001) {
    vec4 q = reflM * vec4(vW.x, reflP.y, vW.z, 1.0); vec2 ru = q.xy / q.w + vec2(sl.x, sl.y) * vec2(0.55, 1.1) * min(1.0, 14.0 / dist + 0.25);
    float lod = clamp(reflP.z * rough * 3.2, 0.0, 4.0);
    vec3 m = textureLod(refl, clamp(ru, 0.002, 0.998), lod).rgb; vec2 st = vec2(sl.y, 0.012 + abs(sl.x)) * 0.25;
    m = m * 0.5 + 0.25 * (textureLod(refl, clamp(ru + st, 0.002, 0.998), lod + 0.5).rgb + textureLod(refl, clamp(ru - st, 0.002, 0.998), lod + 0.5).rgb);   // vertical smear, as wavelets do
    mir = mix(sky, m, use);
  }
  vec3 H = normalize(V + llSunDir); float nh = clamp(dot(N, H), 0.0, 1.0), a2 = pow(rough, 2.6), dg = nh * nh * (a2 - 1.0) + 1.0;
  float Fh = 0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);
  vec3 glint = llSunCol * min(a2 / (3.14159 * dg * dg) * 0.25, 22.0) * Fh * shade * step(0.0, llSunDir.y) * 0.5;
  vec3 col = body * (1.0 - F) + mir * F + glint;
  float alpha = smoothstep(0.0, soft, depth);
#ifndef PUDDLE
  float swash = 0.16 + 0.10 * sin(t * 0.9 + texture2D(waveT, vW.xz * 0.011).b * 14.0), fo = texture2D(waveT, vW.xz * 0.33 + t * 0.02).b * 0.6 + texture2D(waveT, vW.xz * 0.9 - t * 0.03).b * 0.5;
  float foam = smoothstep(0.52, 0.70, fo) * (1.0 - smoothstep(swash * 0.4, swash * 1.5, depth)) * smoothstep(0.0, 0.05, depth);
  col = mix(col, E * 0.62 * 0.3183, foam * 0.6);
#endif
  if (llDbg > 0.5) col = llDbg > 1.5 ? vec3(shade) : vec3(0.0);
  gl_FragColor = vec4(min(col, vec3(40.0)), alpha);
}`;

/** opts: { puddle: bool, bathy, bbox } */
export function waterMaterial({ puddle = false, bathy = null, bbox = new THREE.Vector4() } = {}) {
  return new THREE.ShaderMaterial({
    name: puddle ? 'puddle' : 'lake', defines: puddle ? { PUDDLE: '' } : {}, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: true,
    polygonOffset: puddle, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    uniforms: { ...LL, waveT: { value: waves() }, bathy: { value: bathy }, bbox: { value: bbox }, refl: { value: null }, reflM: { value: new THREE.Matrix4() }, reflP: { value: new THREE.Vector4(0, 0, 8, 0) },
      deepCol: { value: new THREE.Color(0.020, 0.052, 0.050) }, ripple: { value: new THREE.Vector4(0, 0, -99, 0) } },
  });
}
