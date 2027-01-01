// Forest test bench. query: q=low|medium|high  w=fake  plain (skip RENDER, simple shadows)  only=<type> (one tree of each LOD in a row)
import * as THREE from 'three';
import { createEnvironment } from '../src/env/environment.js';
import { ENV } from '../src/env/materials.js';
import { QUALITY, SUN_DIR } from '../src/core/config.js';
import { clamp } from '../src/core/rng.js';
import { fakeWorld } from './env_world.js';
const P = new URLSearchParams(location.search), quality = QUALITY[P.get('q') ?? 'high'], canvas = document.getElementById('c'), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.15, 6000); camera.layers.enable(1);
let world = null, haveMesh = false, tw = performance.now();
if (P.get('w') !== 'fake') try {
  const m = await import('../src/world/data.js'); world = m.createWorldData();
  try { const W = await import('../src/world/world.js'); world = await W.createWorld({ scene, quality }); haveMesh = true; } catch (e) { console.log('no world mesh yet:', e.message); }
} catch (e) { console.log('fake world because', e.message); }
world ??= fakeWorld(); console.log('world ms', performance.now() - tw | 0, 'mesh', haveMesh);

let R = null; if (!P.has('plain')) try { const m = await import('../src/render/renderer.js'); R = m.createRenderer({ canvas, scene, camera, world, quality }); window.R = R; } catch (e) { console.log('plain renderer because', e.stack); }
if (!R) {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true }); gl.setSize(innerWidth, innerHeight); gl.toneMapping = THREE.ACESFilmicToneMapping; gl.shadowMap.enabled = true; scene.background = new THREE.Color(0.45, 0.6, 0.85); scene.fog = new THREE.FogExp2(0x9fb4cc, 0.0004);
  const s = new THREE.DirectionalLight(new THREE.Color(1, 0.8, 0.56), 7); s.castShadow = true; s.shadow.mapSize.set(2048, 2048); Object.assign(s.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 500 }); s.shadow.camera.userData.cascade = 1; scene.add(s, s.target, new THREE.HemisphereLight(0x9fc0ff, 0x4a3a28, 1.3));
  R = { render() { s.target.position.copy(camera.position); s.position.copy(camera.position).add(new THREE.Vector3(...SUN_DIR).multiplyScalar(200)); gl.render(scene, camera); }, gl, stats: {} };
}
// crude ground when WORLD's mesh is missing: fine patch near the camera, coarse sheet beyond
let ground = null; const lib = await import('../src/render/materials.js').catch(() => null), gm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }); lib?.patchStandard?.(gm, {});
function groundPatch(size, n, cx, cz, drop, hole) {
  const g = new THREE.PlaneGeometry(size, size, n, n).rotateX(-Math.PI / 2), p = g.attributes.position, c = new Float32Array(p.count * 3), d = {};
  for (let i = 0; i < p.count; i++) { const x = p.getX(i) + cx, z = p.getZ(i) + cz; let y = world.heightAt(x, z) - drop; if (hole && Math.max(Math.abs(x - cx), Math.abs(z - cz)) < hole) y -= 3; p.setXYZ(i, x, y, z); world.density(x, z, d); const k = d.conifer * 0.7 + 0.3, t = d.grass < 0.02 && d.conifer < 0.02 && !d.rock ? 1 : 0, r = d.rock > 0.6 ? 1 : 0, gr = clamp(d.grass, 0, 1) * (1 - t) * (1 - r); const f = [0.055, 0.042, 0.026], G = [0.10, 0.115, 0.042], T = [0.075, 0.045, 0.026], K = [0.2, 0.19, 0.18]; for (let q = 0; q < 3; q++) c[i * 3 + q] = t ? T[q] : r ? K[q] : f[q] * (1 - gr) + G[q] * gr; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, gm); m.receiveShadow = true; m.frustumCulled = false; return m;
}
function setGround(x, z) { if (haveMesh) return; ground?.children.forEach(m => m.geometry.dispose()); if (ground) scene.remove(ground); ground = new THREE.Group(); ground.add(groundPatch(90, 300, x, z, 0), groundPatch(700, 280, x, z, 0.02, 42), groundPatch(4090, 300, 0, 0, 2.5)); scene.add(ground); }

tw = performance.now(); const env = window.env = await createEnvironment({ scene, world, quality }); console.log('env ms', performance.now() - tw | 0, 'trees', env.treeCount);
let time = 10;
/** Render `n` frames so TAA settles, then report. */
function settle(n) { ENV.uWindV.value.w = 0; for (let i = 0; i < n; i++) { time += 1 / 60; world.update?.(camera.position, 1 / 60); env.update(camera, i ? 0 : 1 / 60, 10); R.render(1 / 60, 10); } return { ...env.stats, frames: n }; }
window.shot = (x, y, z, tx, ty, tz, n = 10, fov = 72) => { camera.fov = fov; camera.updateProjectionMatrix(); camera.position.set(x, y, z); camera.lookAt(tx, ty, tz); setGround(x, z); world.update?.(camera.position, 1); return JSON.stringify(settle(n)); };
/** Rider's eye on a trail, `up` metres above it, looking `ahead` metres down the line. */
window.ride = (id, s, up = 1.75, ahead = 14, n = 10, side = 0, fov = 80) => { const a = world.trailPoint(id, s, {}), b = world.trailPoint(id, s + ahead, {}); return shot(a.x + a.tz * side, a.y + up, a.z - a.tx * side, b.x, b.y + 1.1, b.z, n, fov); };
window.at = (x, z, up, dx, dy, dz, n = 10, fov = 72) => { const y = world.heightAt(x, z) + up; return shot(x, y, z, x + dx, y + dy, z + dz, n, fov); };
Object.assign(window, { world, scene, camera, THREE, ENV, settle });
/** CPU cost of env.update along a trail at v m/s, no rendering. */
window.sprint = (id, s0, n = 240, v = 15) => { const a = {}, b = {}, ms = []; for (let i = 0; i < n; i++) { const s = s0 + i * v / 60; world.trailPoint(id, s, a); world.trailPoint(id, s + 12, b); camera.position.set(a.x, a.y + 1.7, a.z); camera.lookAt(b.x, b.y + 1, b.z); const t = performance.now(); env.update(camera, 1 / 60, i / 60); ms.push(performance.now() - t); } const first = ms.shift(); ms.sort((p, q) => p - q); return `first ${first.toFixed(1)} median ${ms[n >> 1].toFixed(2)} p95 ${ms[n * 0.95 | 0].toFixed(2)} max ${ms.at(-1).toFixed(2)} ms`; };
window.__ready = true;
/** Middle of the widest grassy opening within reach of (x,z). */
window.meadow = (x, z, r = 500) => { let b = [0, x, z]; const d = {}; for (let i = -r; i <= r; i += 20) for (let j = -r; j <= r; j += 20) { let g = 0; for (const [a, c] of [[0, 0], [18, 0], [-18, 0], [0, 18], [0, -18]]) g += world.density(x + i + a, z + j + c, d).grass; if (g > b[0]) b = [g, x + i, z + j]; } return b; };
