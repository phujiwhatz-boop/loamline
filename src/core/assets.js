import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const base = new URL('../../assets/', import.meta.url).href;
const cache = new Map(), gltf = new GLTFLoader(), tex = new THREE.TextureLoader();
export const assetURL = n => base + n;
/** Binary asset as an ArrayBuffer. Some hosts refuse to serve .glb/.bin to visitors, so the packaged build ships them as base64 in .json (tools/dist.mjs). */
export async function loadBinary(name) {
  const packed = globalThis.LOAM_PACKED, r = await fetch(base + name + (packed ? '.json' : '')); if (!r.ok) throw new Error(`${name}: ${r.status}`);
  if (!packed) return r.arrayBuffer();
  const t = await r.json(); if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t).buffer;
  const b = atob(t), a = new Uint8Array(b.length); for (let i = 0; i < a.length; i++) a[i] = b.charCodeAt(i); return a.buffer;
}
export function loadGLB(name) { if (!cache.has(name)) cache.set(name, loadBinary(name).then(b => gltf.parseAsync(b, base))); return cache.get(name); }
export async function loadTexture(name, { srgb = false, repeat = true, aniso = 8 } = {}) {
  const t = await tex.loadAsync(base + name); if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; return t;
}
