// Boot order and the frame loop. Everything interesting lives in the modules this wires together.
import * as THREE from 'three';
import { QUALITY } from './core/config.js';
import { createInput } from './core/input.js';
import { createWorld } from './world/world.js';
import { createEnvironment } from './env/environment.js';
import { createRenderer } from './render/renderer.js';
import { createParticles } from './render/particles.js';
import { createBike } from './physics/bike.js';
import { createCameraRig } from './physics/camera.js';
import { BIKES } from './bike/specs.js';
import { place, steerOf } from './bike/place.js';
import { createSave } from './game/save.js';
import { specWith, partsOf, bikeLook } from './game/workshop.js';
import { loadBike } from './bike/bikeRig.js';
import { createRider } from './rider/rider.js';
import { createGame, createLoadingScreen } from './game.js';

const q = new URLSearchParams(location.search);
const canvas = document.getElementById('view'), root = document.getElementById('ui');

function pickQuality() {
  let want = q.get('q'); if (!want) try { want = localStorage.getItem('loamline.quality'); } catch {}
  if (QUALITY[want]) return QUALITY[want];
  return matchMedia('(pointer: coarse)').matches || (navigator.hardwareConcurrency || 8) <= 4 ? QUALITY.low : QUALITY.medium;
}
const quality = pickQuality();
const loading = createLoadingScreen(root);
document.getElementById('boot').style.display = 'none';
const nextFrame = () => new Promise(r => setTimeout(r, 0));
const step = async (p, label) => { loading.progress(p, label); await nextFrame(); };

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(66, innerWidth / innerHeight, 0.08, 6000);
camera.layers.enable(1);

await step(0.02, 'Raising the mountain');
const world = await createWorld({ scene, quality, onProgress: p => loading.progress(0.02 + p * 0.33, 'Shaping berms') });
await step(0.36, 'Growing the forest');
const env = await createEnvironment({ scene, world, quality, onProgress: p => loading.progress(0.36 + p * 0.24, 'Growing the forest') });
await step(0.61, 'Building the bikes');
const input = createInput(canvas);
const cameraRig = createCameraRig(camera, world);

// The player: swapped as a unit whenever a different bike is picked.
const player = { id: null, rig: null, rider: null, sim: null };
const R = createRenderer({ canvas, scene, camera, world, quality });
const handlers = [], save = createSave();
async function loadBikeById(id) {
  const spec = specWith(BIKES[id], partsOf(save, id)), rig = await loadBike(id); rig.setLook(bikeLook(save, id)); const rider = await createRider(rig, spec);
  const sim = createBike(world, spec);
  sim.setColliders?.((x, z, r, out) => env.collidersNear(x, z, r, out));
  if (player.rig) { scene.remove(player.rig.object, player.rider.object); [...player.rig.dynamicMeshes, ...player.rider.dynamicMeshes].forEach(m => R.removeDynamic?.(m)); }
  scene.add(rig.object, rider.object);
  [...rig.dynamicMeshes, ...rider.dynamicMeshes].forEach(m => R.addDynamic(m));
  Object.assign(player, { id, spec, rig, rider, sim });
  sim.on('crash', () => rider.startRagdoll(sim.state.vel, sim.state.angVel, world));
  sim.on('reset', () => { rider.endRagdoll(); cameraRig.snap?.(sim.state); });
  handlers.forEach(h => h(player));
  return player;
}
await loadBikeById(q.get('bike') || 'kestrel');
const particles = createParticles({ scene, world, quality });
await step(0.8, 'Warming up the light');
player.sim.reset(world.spawns[0]);

const game = createGame({ save, world, env, R, particles, cameraRig, input, player, get sim() { return player.sim; }, get rider() { return player.rider; }, get rig() { return player.rig; },
  onPlayerChange: h => handlers.push(h), loadBikeById, quality, root, camera, scene });

const headM = new THREE.Matrix4();
function frame(dt, time) {
  const { sim, rig, rider } = player, st = sim.state;
  const inp = game.input ? game.input(dt) : input.poll();
  const sdt = dt * (game.timeScale ?? 1);
  if (!game.paused && sdt > 0) sim.step(sdt, inp);
  place(rig, rider, st);
  rig.pose({ steer: steerOf(st), forkComp: st.wheels[0].compression, rearComp: st.wheels[1].compression, wheelF: st.wheels[0].spin, wheelR: st.wheels[1].spin, crank: st.crank });
  rig.object.updateMatrixWorld(true);
  if (st.crashed) rider.updateRagdoll(sdt); else rider.update(sdt, st, rig);
  const mode = game.cameraMode || 'chase';
  rider.setHeadVisible(mode !== 'firstperson');
  if (mode === 'firstperson') cameraRig.setHead?.(rider.headMatrix(headM));
  cameraRig.update(dt, st, mode, st.crashed ? rider : null);
  camera.updateMatrixWorld();
  world.update(camera.position, dt); env.update(camera, dt, time);
  particles.update(sdt, st, camera);
  game.update(dt, time);
  R.render(dt, time);
}

// Settle streaming, then compile shaders behind the loading screen so the first run doesn't hitch.
for (let i = 0; i < 6; i++) { cameraRig.snap?.(player.sim.state); frame(1 / 60, i / 60); await step(0.8 + i * 0.03, 'Warming up the light'); }
addEventListener('resize', () => R.resize());

window.LOAM = { THREE, scene, camera, world, env, R, particles, cameraRig, game, input, player, frame, quality };
// ` shows the frame rate. If resolution scaling has run out and it is still slow, step the quality down once or twice by itself.
const meter = document.createElement('output'); meter.hidden = true; meter.style.cssText = 'position:fixed;left:12px;top:12px;z-index:50;font:600 14px/1.4 ui-monospace,monospace;color:#fff;background:#16241dcc;padding:6px 10px;white-space:pre;pointer-events:none'; document.body.append(meter);
addEventListener('keydown', e => { if (e.code === 'Backquote') meter.hidden = !meter.hidden; });
let fps = 60, slowFor = 0, showT = 0;
function watch(raw) {
  if (raw > 0.4 || game.away) return;                                     // tab was in the background
  fps += (1 / raw - fps) * Math.min(1, raw * 1.5); const s = R.stats;
  slowFor = game.playing && fps < 38 && s.scale < 0.62 ? slowFor + raw : 0;
  if (slowFor > 5) { slowFor = -8; const next = { high: 'medium', medium: 'low' }[game.quality]; if (next) game.setQuality(next); }
  if (!meter.hidden && (showT -= raw) < 0) { showT = 0.25; meter.textContent = `${fps.toFixed(0)} fps  ${game.quality}\n${s.width}x${s.height}  scale ${(+s.scale).toFixed(2)}\n${s.calls} draws  ${(s.tris / 1e6).toFixed(2)} M tris`; }
}
let last = performance.now(), time = 1, dimmed = null;
const loop = now => {
  requestAnimationFrame(loop);
  if (game.away) { if (now - last < 48) return; if (!dimmed) { dimmed = { dyn: R.params.dynRes, sc: R.params.renderScale }; R.params.dynRes = false; R.params.renderScale = 0.6; } }      // nobody is looking: 20 frames a second, fewer pixels
  else if (dimmed) { R.params.dynRes = dimmed.dyn; R.params.renderScale = dimmed.sc; dimmed = null; }
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)); watch((now - last) / 1000); last = now; time += dt;
  frame(dt, time);
};
loading.progress(1, 'Ready');
if (!q.has('manual')) requestAnimationFrame(loop);
window.__ready = true;
await loading.done();
game.start?.();
