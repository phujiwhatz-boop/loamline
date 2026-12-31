import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const base = new URL('../../assets/', import.meta.url).href;
const cache = new Map(), gltf = new GLTFLoader(), tex = new THREE.TextureLoader();
export const assetURL = n => base + n;
export function loadGLB(name) { if (!cache.has(name)) cache.set(name, gltf.loadAsync(base + name)); return cache.get(name); }
export async function loadTexture(name, { srgb = false, repeat = true, aniso = 8 } = {}) {
  const t = await tex.loadAsync(base + name); if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; return t;
}
