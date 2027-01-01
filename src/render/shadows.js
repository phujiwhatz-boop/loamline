/*
 * One sun, 2-3 cascades, one atlas. We reuse three's own shadow pass (so instancing, skinning and customDepthMaterial just work) by giving the
 * light's shadow several viewports, each with its own orthographic camera. The atlas' depth texture is bound with hardware comparison.
 * Cascade 0 is redrawn every frame, the outer ones take turns. Each cascade keeps the matrix it was drawn with, so nothing swims.
 */
import * as THREE from 'three';
import { SUN_DIR, SUN_COLOR } from '../core/config.js';
import { LL } from './shared.js';

const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(...SUN_DIR).normalize(), c = new THREE.Vector3(), fwd = new THREE.Vector3();
X.crossVectors(new THREE.Vector3(0, 1, 0), Z).normalize(); Y.crossVectors(Z, X);
const BASIS = new THREE.Matrix4().makeBasis(X, Y, Z);
const PV = new THREE.Matrix4();

export function createShadows(renderer, scene, SUN_I) {
  LL.llLR.value.set(X.x, X.y, X.z, Y.x, Y.y, Y.z, Z.x, Z.y, Z.z);
  const light = new THREE.DirectionalLight(new THREE.Color(...SUN_COLOR), SUN_I);
  light.name = 'sun'; light.position.copy(Z).multiplyScalar(100); light.castShadow = true;
  scene.add(light, light.target);
  LL.llSunCol.value.set(...SUN_COLOR).multiplyScalar(SUN_I);

  const sh = light.shadow, frustum = new THREE.Frustum();
  let cams = [], slots = [], todo = [0], n = 0, size = 0, frame = 0, enabled = true;
  const last = new THREE.Vector3(1e9, 0, 0);
  const proxy = new THREE.Camera();          // only its layer mask matters: which objects may cast into the cascade being drawn

  sh.getViewportCount = () => todo.length;
  sh.getViewport = vp => sh._vp.set(slots[todo[vp]], 0, 1, 1); sh._vp = new THREE.Vector4();
  sh.getFrustum = () => frustum;
  sh.updateMatrices = (l, vp) => {
    const i = todo[vp], cam = cams[i]; sh.camera = cam;
    frustum.setFromProjectionMatrix(PV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    proxy.layers.mask = i === 0 ? 3 : 1;
  };
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  const base = renderer.shadowMap.render, only = [light];
  renderer.shadowMap.render = (lights, sc) => base.call(renderer.shadowMap, only, sc, proxy);

  function configure(q) {
    n = q.cascades; size = Math.min(q.shadow, Math.floor(renderer.capabilities.maxTextureSize / n));
    const R = n === 2 ? [15, 105] : [11, 44, 200];
    slots = n === 2 ? [1, 0] : [1, 0, 2];     // cascade 0 sits in the middle so any update pair is one contiguous scissor box
    cams = R.map((r, i) => { const back = r + (i === 0 ? 200 : i === 1 ? 260 : 420), range = back + r + 70;
      const k = new THREE.OrthographicCamera(-r, r, r, -r, 0, range); k.updateProjectionMatrix(); k.userData = { cascade: i, r, back, range }; k.matrixAutoUpdate = false; return k; });
    sh.map?.depthTexture?.dispose(); sh.map?.dispose();
    const dt = new THREE.DepthTexture(size * n, size, q.id === 0 ? THREE.UnsignedShortType : THREE.UnsignedIntType);
    dt.compareFunction = THREE.LessEqualCompare; dt.minFilter = dt.magFilter = THREE.LinearFilter;
    // Colour is a throwaway attachment, kept to one byte per texel.
    sh.map = new THREE.WebGLRenderTarget(size * n, size, { format: THREE.RedFormat, type: THREE.UnsignedByteType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: dt });
    sh.mapSize.set(size, size); sh.map.scissorTest = true;
    LL.llSM.value = dt; LL.llSMp.value.set(n, 1 / n, 1 / size, q.id === 0 ? 5 : q.id === 1 ? 7 : 9);
    last.set(1e9, 0, 0);
  }

  function fit(i, cam) {
    const k = cams[i], { r, back, range } = k.userData, texel = 2 * r / size;
    c.copy(cam.position).addScaledVector(fwd, r * 0.72);
    let x = c.dot(X), y = c.dot(Y), z = c.dot(Z);
    x = Math.round(x / texel) * texel; y = Math.round(y / texel) * texel; z = Math.round(z / 2) * 2 + back;
    k.matrixWorld.copy(BASIS).setPosition(X.x * x + Y.x * y + Z.x * z, X.y * x + Y.y * y + Z.y * z, X.z * x + Y.z * y + Z.z * z);
    k.matrixWorldInverse.copy(k.matrixWorld).invert();
    LL.llCas.value[i].set(x, y, r, -z); LL.llCasB.value[i].set(range, slots[i], texel, 0);
  }

  /** Fit cascades and arm the shadow pass for the next renderer.render(). */
  function update(cam) {
    LL.llSMp.value.x = enabled ? n : 0; if (!enabled) return;
    cam.getWorldDirection(fwd);
    const jump = last.distanceToSquared(cam.position) > 64; last.copy(cam.position); frame++;
    todo = jump ? [...cams.keys()] : n === 2 ? (frame & 1 ? [0] : [0, 1]) : [0, 1 + (frame & 1)];
    let lo = 9, hi = 0; for (const i of todo) { fit(i, cam); lo = Math.min(lo, slots[i]); hi = Math.max(hi, slots[i]); }
    sh.map.scissor.set(lo * size, 0, (hi - lo + 1) * size, size);
    renderer.shadowMap.needsUpdate = true;
  }
  return { light, configure, update, set enabled(v) { if (v && !enabled) last.set(1e9, 0, 0); enabled = v; }, get enabled() { return enabled; } };
}
