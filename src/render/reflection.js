/*
 * Planar reflections. The scene is drawn again from below the water with an oblique near plane, layer 0 only, at reduced size.
 * Lake: full mirror, refreshed every frame when near, every 2nd/4th frame when it is a far patch in the valley.
 * Puddles: one shared mirror whose plane follows the nearest visible puddle; others keep an analytic sky reflection.
 */
import * as THREE from 'three';
import { waterMaterial } from './water.js';
import { LL } from './shared.js';
import { target } from './fsq.js';

const refP = new THREE.Vector3(), look = new THREE.Vector3(), up = new THREE.Vector3(), plane = new THREE.Plane(), cp = new THREE.Vector4(), qv = new THREE.Vector4(), n3 = new THREE.Vector3(0, 1, 0), pt = new THREE.Vector3();
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

export function createReflections(renderer, scene, world) {
  const cam = new THREE.PerspectiveCamera(); cam.layers.set(0); cam.matrixAutoUpdate = true;
  const group = new THREE.Group(); group.name = 'water'; scene.add(group);
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4();
  let lake = null, pud = null, W = 0, H = 0, frame = 0;
  const stats = { lake: 0, puddle: 0 };

  if (world?.lake) {
    const { x, z, rx, rz } = world.lake, Y = world.LAKE_Y, N = 256, m = 1.35, sx = rx * 2 * m, sz = rz * 2 * m, d = new Uint16Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) d[j * N + i] = THREE.DataUtils.toHalfFloat(Math.max(-20, Math.min(60, Y - world.heightAt(x - sx / 2 + (i + 0.5) / N * sx, z - sz / 2 + (j + 0.5) / N * sz))));
    const t = new THREE.DataTexture(d, N, N, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
    const mat = waterMaterial({ bathy: t, bbox: new THREE.Vector4(x - sx / 2, z - sz / 2, sx, sz) });
    const g = new THREE.PlaneGeometry(sx, sz, 8, 8).rotateX(-Math.PI / 2); const mesh = new THREE.Mesh(g, mat);
    mesh.position.set(x, Y, z); mesh.name = 'lake'; mesh.updateMatrixWorld(); group.add(mesh);
    lake = { mesh, mat, y: Y, box: new THREE.Box3().setFromObject(mesh), rt: null, m: mat.uniforms.reflM.value, center: new THREE.Vector3(x, Y, z), fresh: false };
  }
  if (world?.puddles?.length) {
    const P = world.puddles, seg = 20, ring = 4, pos = [], att = [], idx = [];
    for (const p of P) {
      const b = pos.length / 3, y = p.y + 0.012;
      for (let r = 0; r <= ring; r++) for (let s = 0; s < seg; s++) {
        const rr = r / ring, a = s / seg * Math.PI * 2, x = p.x + Math.cos(a) * rr * p.r, z = p.z + Math.sin(a) * rr * p.r;
        pos.push(x, y, z); att.push(Math.max(-0.2, y - world.heightAt(x, z)), rr, y);
        if (r < ring) { const i = b + r * seg + s, j = b + r * seg + (s + 1) % seg; idx.push(i, j, i + seg, j, j + seg, i + seg); }
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('pud', new THREE.Float32BufferAttribute(att, 3)); g.setIndex(idx); g.computeBoundingSphere();
    const mat = waterMaterial({ puddle: true }), mesh = new THREE.Mesh(g, mat); mat.side = THREE.DoubleSide; mesh.name = 'puddles'; group.add(mesh);
    pud = { mesh, mat, list: P, rt: null, m: mat.uniforms.reflM.value };
  }

  function mirror(src, y, rt, M, far) {
    src.updateMatrixWorld(); refP.setFromMatrixPosition(src.matrixWorld);
    src.getWorldDirection(look); up.setFromMatrixColumn(src.matrixWorld, 1);
    look.add(refP); refP.y = 2 * y - refP.y; look.y = 2 * y - look.y; up.y = -up.y; up.negate();
    cam.position.copy(refP); cam.up.copy(up); cam.lookAt(look);
    cam.fov = src.fov; cam.aspect = src.aspect; cam.near = 0.1; cam.far = far; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    M.copy(BIAS).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    // Lengyel oblique near plane: nothing under the water leaks into the mirror
    plane.setFromNormalAndCoplanarPoint(n3, pt.set(0, y - 0.03, 0)).applyMatrix4(cam.matrixWorldInverse);
    cp.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant); const e = cam.projectionMatrix.elements;
    qv.set((Math.sign(cp.x) + e[8]) / e[0], (Math.sign(cp.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    cp.multiplyScalar(2 / cp.dot(qv)); e[2] = cp.x; e[6] = cp.y; e[10] = cp.z + 1; e[14] = cp.w;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    group.visible = false; LL.llFogP.value.w = 1; const f = LL.llFrame.value; LL.llFrame.value = 0;
    renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
    group.visible = true; LL.llFogP.value.w = 0; LL.llFrame.value = f;
  }

  return {
    group, stats, get lakeRT() { return lake?.rt; }, get puddleRT() { return pud?.rt; },
    resize(w, h) {
      const nw = Math.max(64, Math.round(w)), nh = Math.max(64, Math.round(h)); if (nw === W && nh === H) return; W = nw; H = nh;
      const o = { depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter };
      if (lake) { lake.rt?.dispose(); lake.rt = target(W, H, o); lake.mat.uniforms.refl.value = lake.rt.texture; lake.fresh = false; }
      if (pud) { pud.rt?.dispose(); pud.rt = target(W * 0.75 | 0, H * 0.75 | 0, o); pud.mat.uniforms.refl.value = pud.rt.texture; }
    },
    splash(x, z, strength) { pud?.mat.uniforms.ripple.value.set(x, z, LL.llTime.value, strength); },
    /** Refresh whatever is visible. Runs before the main pass. */
    update(camera, on) {
      frame++; stats.lake = stats.puddle = 0;
      frustum.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const cy = camera.matrixWorld.elements[13], cx = camera.matrixWorld.elements[12], cz = camera.matrixWorld.elements[14]; let puddleBusy = false;
      if (pud) {
        const P = pud.mat.uniforms.reflP.value; let best = null, bd = 42 * 42; P.x = 0;
        if (on) for (const p of pud.list) { const d = (p.x - cx) ** 2 + (p.z - cz) ** 2 + (p.y - cy) ** 2; if (d < bd && cy > p.y && frustum.intersectsSphere(sph.set(pt.set(p.x, p.y, p.z), p.r))) { bd = d; best = p; } }
        if (best) { mirror(camera, best.y + 0.012, pud.rt, pud.m, 140); P.x = 1 - Math.max(0, Math.sqrt(bd) - 32) / 10; P.y = best.y + 0.012; P.z = 7; stats.puddle = 1; puddleBusy = true; }
      }
      if (lake) {
        const P = lake.mat.uniforms.reflP.value, vis = frustum.intersectsBox(lake.box) && cy > lake.y; lake.mesh.visible = true;
        const dist = Math.max(0, lake.box.distanceToPoint(pt.set(cx, cy, cz))), every = dist < 250 ? (puddleBusy ? 2 : 1) : dist < 700 ? 2 : 5;
        if (!on) { P.x = 0; lake.fresh = false; }
        else if (vis && (!lake.fresh || frame % every === 0)) { mirror(camera, lake.y, lake.rt, lake.m, 2600); P.x = 1; P.y = lake.y; P.z = 8; lake.fresh = true; stats.lake = 1; }
        else if (!vis) lake.fresh = false;
      }
    },
  };
}
const sph = new THREE.Sphere();
