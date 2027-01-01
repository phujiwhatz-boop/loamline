// Stand-in world for the renderer: a slope with a berm, conifers made of cards, a spinning wheel, skin/cloth forms, a lake, puddles.
import * as THREE from 'three';
import { QUALITY, SUN_DIR } from '../src/core/config.js';
import { mulberry } from '../src/core/rng.js';
import { foliageMaterial, foliageMesh, patchStandard, skinClothMaterial, terrainMaterial } from '../src/render/materials.js';
import { createRenderer } from '../src/render/renderer.js';
import { createParticles } from '../src/render/particles.js';
const Q = new URLSearchParams(location.search), q = QUALITY[Q.get('q') || 'medium'], rnd = mulberry(5);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(66, innerWidth / innerHeight, 0.08, 6000); camera.layers.enable(1);
const sm = (a, b, v) => { v = Math.min(1, Math.max(0, (v - a) / (b - a))); return v * v * (3 - 2 * v); };
const trailX = z => 6 * Math.sin(z * 0.045);
function heightAt(x, z) {
  let h = -z * 0.12 + 3 * Math.sin(x * 0.03) * Math.cos(z * 0.021) + 0.5 * Math.sin(x * 0.21 + z * 0.13);
  const d = x - trailX(z), side = Math.sign(Math.cos(z * 0.045 + 1.6) || 1); h = h + (-0.35 + 1.5 * sm(1.0, 3.0, d * side) * sm(5.5, 3.6, d * side)) * sm(6, 1.5, Math.abs(d)) ;
  const lx = (x - 30) / 60, lz = (z - 150) / 45, l = Math.hypot(lx, lz); h -= 7 * sm(1.25, 0.5, l);
  h += 260 * sm(400, 1500, Math.hypot(x, z)) * (0.6 + 0.4 * Math.sin(x * 0.004 + 1) * Math.cos(z * 0.005)); return h;
}
const LAKE_Y = -21, puddles = [{ x: trailX(18), z: 18, r: 1.5 }, { x: trailX(27) + .3, z: 27, r: 1.1 }].map(p => ({ ...p, y: Math.min(heightAt(p.x - .5, p.z), heightAt(p.x + .5, p.z), heightAt(p.x, p.z + .5)) + .03 }));
const world = { heightAt, LAKE_Y, lake: { x: 30, z: 150, rx: 75, rz: 56 }, puddles };
// ground
function ground(size, seg, skip) { const g = new THREE.PlaneGeometry(size, size, seg, seg).rotateX(-Math.PI / 2), p = g.attributes.position, c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); let y = heightAt(x, z); if (skip && Math.max(Math.abs(x), Math.abs(z)) < skip) y -= 4; p.setY(i, y); const t = sm(2.2, 1.2, Math.abs(x - trailX(z))); const n = .8 + .4 * rnd(), far = sm(80, 300, Math.hypot(x, z)); const a = [.115 * n, .10 * n, .042 * n], b = [.062 * n, .036 * n, .021 * n], f = [.04, .06, .026]; for (let k = 0; k < 3; k++) c[i * 3 + k] = (a[k] * (1 - t) + b[k] * t) * (1 - far) + f[k] * far; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.computeVertexNormals(); return g; }
const tm = terrainMaterial({ vertexColors: true });
tm.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_maps>', 'normal = normalize( normal + 0.35 * ( vec3( llNoise3( llWP * 9.0 ), llNoise3( llWP * 9.0 + 40.0 ), llNoise3( llWP * 9.0 + 80.0 ) ) - 0.5 ) );'); };
for (const [s, n, k] of [[240, 480, 0], [5000, 160, 100]]) { const m = new THREE.Mesh(ground(s, n, k), tm); m.castShadow = m.receiveShadow = true; scene.add(m); }
// conifers
function needleTex() { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); g.clearRect(0, 0, 256, 256); for (let i = 0; i < 1500; i++) { const t = rnd(), y = 250 - t * 240, w = (1 - t) * 120 + 6, s = rnd() < .5 ? -1 : 1, l = w * (.3 + .7 * rnd()); g.strokeStyle = `rgb(${50 + rnd() * 45},${85 + rnd() * 60},${32 + rnd() * 25})`; g.lineWidth = 2.6; g.beginPath(); g.moveTo(128 + s * l * rnd() * .8, y); g.lineTo(128 + s * l, y + 12 + 14 * rnd()); g.stroke(); } g.strokeStyle = '#4a3320'; g.lineWidth = 5; g.beginPath(); g.moveTo(128, 256); g.lineTo(128, 20); g.stroke(); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; }
const fol = foliageMaterial({ map: needleTex(), wind: { strength: 0.35, height: 14, flutter: 0.02 }, normalUp: 0.4, translucency: 1 });
const cards = []; for (let l = 0; l < 9; l++) for (let a = 0; a < 6; a++) { const y = 2.2 + l * 1.4, r = 3.0 * (1 - l / 10), g = new THREE.PlaneGeometry(r * 1.1, r); g.translate(0, r / 2, 0); g.rotateX(1.95); g.rotateY(a / 6 * 6.283 + l); g.translate(0, y + .9, 0); cards.push(g); }
const { mergeGeometries } = await import('three/addons/utils/BufferGeometryUtils.js');
const N = +(Q.get('trees') || 260), crown = foliageMesh(new THREE.InstancedMesh(mergeGeometries(cards), fol, N)), trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(.05, .24, 14, 8).translate(0, 7, 0), patchStandard(new THREE.MeshStandardMaterial({ color: 0x4d3a2b, roughness: .95 })), N);
const M = new THREE.Matrix4(); for (let i = 0; i < N; i++) { let x, z; do { x = (rnd() - .5) * 150; z = (rnd() - .4) * 190; } while (Math.abs(x - trailX(z)) < 5 || heightAt(x, z) < LAKE_Y + .4); const s = .8 + rnd() * .9; M.makeRotationY(rnd() * 6).scale(new THREE.Vector3(s, s, s)).setPosition(x, heightAt(x, z) - .1, z); crown.setMatrixAt(i, M); trunk.setMatrixAt(i, M); }
crown.castShadow = trunk.castShadow = true; crown.frustumCulled = trunk.frustumCulled = false; scene.add(crown, trunk);
// grass on layer 1
const gm = foliageMaterial({ color: 0x6d7a2c, wind: { strength: .1, height: .35, flutter: .01 }, normalUp: .8, pushable: true }), gg = new THREE.PlaneGeometry(.02, .35, 1, 3).translate(0, .175, 0), GN = 14000, grass = foliageMesh(new THREE.InstancedMesh(gg, gm, GN));
for (let i = 0; i < GN; i++) { let x, z; do { x = (rnd() - .5) * 30; z = rnd() * 44 - 4; } while (Math.abs(x - trailX(z)) < 1.7); M.makeRotationY(rnd() * 6).setPosition(x, heightAt(x, z) - .02, z); grass.setMatrixAt(i, M); } grass.layers.set(1); grass.frustumCulled = false; grass.castShadow = true; scene.add(grass);
// "bike": spoked wheels + painted box, skin sphere and ear, cloth, a skinned arm
const bike = new THREE.Group(), rubber = patchStandard(new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: .9 }), { mud: .45 }), metal = patchStandard(new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 1, roughness: .28 }));
const wheel = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.TorusGeometry(.34, .032, 12, 48).rotateY(Math.PI / 2), rubber), new THREE.Mesh(new THREE.TorusGeometry(.3, .012, 8, 48).rotateY(Math.PI / 2), metal)); for (let i = 0; i < 12; i++) g.add(new THREE.Mesh(new THREE.CylinderGeometry(.0035, .0035, .6, 5).rotateX(i / 12 * Math.PI), metal)); return g; };
const wf = wheel(), wr = wheel(); wf.position.set(0, .37, .62); wr.position.set(0, .37, -.62); bike.add(wf, wr);
const paint = patchStandard(new THREE.MeshPhysicalMaterial({ color: 0xc8431f, roughness: .45, clearcoat: 1, clearcoatRoughness: .08 }), { mud: .25, mudHeight: .8 }); const tube = (a, b, r) => { const d = b.clone().sub(a), m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 16), paint); m.position.copy(a).addScaledVector(d, .5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); return m; };
const v = (y, z) => new THREE.Vector3(0, y, z); bike.add(tube(v(.4, -.18), v(.92, .34), .034), tube(v(.8, -.3), v(.94, .3), .026), tube(v(.4, -.18), v(.8, -.32), .022), tube(v(.37, -.62), v(.42, -.18), .018), tube(v(.37, .62), v(1.0, .33), .026));
const head = new THREE.Mesh(new THREE.SphereGeometry(.13, 40, 28), skinClothMaterial({ kind: 'skin' })); head.position.set(0, 1.62, .1); const ear = new THREE.Mesh(new THREE.SphereGeometry(.05, 20, 16).scale(.25, 1, .8), head.material); ear.position.set(.135, 1.62, .08); const ear2 = ear.clone(); ear2.position.x = -.135;
const torso = new THREE.Mesh(new THREE.CapsuleGeometry(.17, .42, 8, 24), skinClothMaterial({ color: 0x2c4a57 })); torso.position.set(0, 1.2, -.08); torso.rotation.x = .5; bike.add(head, ear, ear2, torso);
const ag = new THREE.CylinderGeometry(.045, .05, .6, 14, 10).translate(0, .3, 0), si = [], sw = []; for (let i = 0; i < ag.attributes.position.count; i++) { const k = ag.attributes.position.getY(i) / .6; si.push(0, 1, 0, 0); sw.push(1 - k, k, 0, 0); } ag.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); ag.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
const b0 = new THREE.Bone(), b1 = new THREE.Bone(); b0.add(b1); b1.position.y = .3; const arm = new THREE.SkinnedMesh(ag, skinClothMaterial({ kind: 'skin' })); arm.add(b0); arm.bind(new THREE.Skeleton([b0, b1])); arm.position.set(.2, 1.35, 0); arm.rotation.x = 1.5; bike.add(arm);
bike.traverse(m => { if (m.isMesh) { m.castShadow = m.receiveShadow = true; m.frustumCulled = !m.isSkinnedMesh; } }); scene.add(bike);

const R = createRenderer({ canvas: document.getElementById('c'), scene, camera, world, quality: q }); R.params.dynRes = false; R.addDynamic(bike);
const P = createParticles({ scene, world, quality: q }); P.linkReflections(R.reflections);
const st = { pos: bike.position, vel: new THREE.Vector3(), speed: 0, wheels: [0, 1].map(() => ({ contact: true, slipLat: 0, slipLong: 0, load: 700, surface: 1, omega: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0) })) };
let time = 1, S = { z: 0, speed: 12, slip: .3, view: 'chase' };
function place(dt) {
  S.z += S.speed * dt * .98; const x = trailX(S.z), dx = trailX(S.z + .1) - trailX(S.z - .1), h = Math.atan2(dx, .2); bike.position.set(x, heightAt(x, S.z), S.z); const sl = (heightAt(trailX(S.z + .6), S.z + .6) - heightAt(trailX(S.z - .6), S.z - .6)) / 1.2;
  bike.rotation.set(-Math.atan(sl), h, 0, 'YXZ'); wf.rotation.x += S.speed / .37 * dt; wr.rotation.x += S.speed / .37 * dt; b1.rotation.x = .5 + .5 * Math.sin(time * 9); bike.updateMatrixWorld(true);
  st.vel.set(Math.sin(h) * S.speed, sl * S.speed, Math.cos(h) * S.speed); st.speed = S.speed; [wf, wr].forEach((w, i) => { const p = st.wheels[i].point; p.setFromMatrixPosition(w.matrixWorld); p.y = heightAt(p.x, p.z); st.wheels[i].slipLat = S.slip; });
}
const fwd = new THREE.Vector3(); const cams = {
  chase() { fwd.set(0, 0, 1).applyQuaternion(bike.quaternion); camera.position.copy(bike.position).addScaledVector(fwd, -3.4); camera.position.y = Math.max(camera.position.y + 1.7, heightAt(camera.position.x, camera.position.z) + 1); camera.lookAt(bike.position.x + fwd.x * 3, bike.position.y + 1 + fwd.y, bike.position.z + fwd.z * 3); },
  side() { fwd.set(1, 0, 0).applyQuaternion(bike.quaternion); camera.position.copy(bike.position).addScaledVector(fwd, 2.6); camera.position.y += .9; camera.lookAt(bike.position.x, bike.position.y + .75, bike.position.z); },
  face() { fwd.set(-SUN_DIR[0], 0, -SUN_DIR[2]).normalize(); camera.position.copy(bike.position).add(new THREE.Vector3(.25, 1.66, .1)).addScaledVector(fwd, .85); camera.lookAt(bike.position.x, bike.position.y + 1.45, bike.position.z); },
  roost() { fwd.set(.45, 0, -.9).applyQuaternion(bike.quaternion); camera.position.copy(bike.position).addScaledVector(fwd, 3.2); camera.position.y += .7; camera.lookAt(bike.position.x, bike.position.y + .5, bike.position.z); },
  sun() { camera.position.set(trailX(40) + 1, heightAt(trailX(40), 40) + 1.6, 40); camera.lookAt(camera.position.x + SUN_DIR[0], camera.position.y + .16, camera.position.z + SUN_DIR[2]); },
  lake() { camera.position.set(30, LAKE_Y + 2.2, 112); camera.lookAt(30, LAKE_Y + 3, 200); },
  puddle() { camera.position.set(puddles[0].x + .6, puddles[0].y + 1.0, puddles[0].z - 4.2); camera.lookAt(puddles[0].x, puddles[0].y + .2, puddles[0].z + 1); },
  vista() { camera.position.set(0, 60, -120); camera.lookAt(20, 20, 300); },
};
// step(n): n frames at 60 Hz, returns stats
window.step = (n = 1, o = {}) => { Object.assign(S, o); Object.assign(R.params, o.p || {}); for (let i = 0; i < n; i++) { const dt = 1 / 60; time += dt; place(o.freeze ? 0 : dt); cams[S.view](); P.update(dt, st, camera); R.render(dt, time); } return JSON.stringify({ ...R.stats, live: P.live }); };
window.T = { R, P, scene, camera, S, THREE };
step(2); window.__ready = true;
// Samplers per program + any info-log noise, for the texture-unit budget.
window.units = () => R.gl.info.programs.map(p => { const g = R.gl.getContext(), n = g.getProgramParameter(p.program, g.ACTIVE_UNIFORMS); let c = 0; for (let i = 0; i < n; i++) { const u = g.getActiveUniform(p.program, i); if ([g.SAMPLER_2D, g.SAMPLER_CUBE, g.SAMPLER_2D_SHADOW, g.SAMPLER_3D].includes(u.type)) c += u.size; } return p.name + ':' + c + (g.getProgramInfoLog(p.program) || ''); }).join(' ');
