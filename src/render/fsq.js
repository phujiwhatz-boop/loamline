// Fullscreen-triangle passes. GLSL ES 3.00, `in vec2 uv`, `out vec4 o`.
import * as THREE from 'three';
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const scene = new THREE.Scene(); scene.matrixWorldAutoUpdate = false;
const tri = new THREE.Mesh(geo); tri.frustumCulled = false; scene.add(tri);
const VERT = `in vec3 position; out vec2 uv; void main() { uv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
export function pass(name, frag, uniforms = {}, extra = {}) {
  const m = new THREE.RawShaderMaterial({ name, glslVersion: THREE.GLSL3, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    vertexShader: `precision highp float;\n${VERT}`,
    fragmentShader: `precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DShadow;\nin vec2 uv; layout(location = 0) out vec4 o;\n${frag}`, ...extra });
  return m;
}
export function draw(renderer, material, target) { tri.material = material; renderer.setRenderTarget(target); renderer.render(scene, cam); }
export function target(w, h, o = {}) {
  return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false, ...o });
}
