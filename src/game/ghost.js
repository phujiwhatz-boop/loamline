// Your best run, replayed. Poses are stored at 10 Hz as integers (cm, 1/1000 quaternion) to stay small.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const HZ = 10, MAX = HZ * 60 * 8;
export function createGhost(scene, save) {
  let rec = null, play = null, mesh = null, acc = 0, forId = null;
  const mat = new THREE.MeshBasicMaterial({ color: 0xf3efe0, transparent: true, opacity: 0.3, depthWrite: false, fog: true });
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), pa = new THREE.Vector3(), pb = new THREE.Vector3();
  // The whole bike baked into a single positions-only mesh: one draw call, no textures.
  function build(rig) {
    const inv = new THREE.Matrix4().copy(rig.object.matrixWorld).invert(), geos = [], m = new THREE.Matrix4();
    rig.object.updateMatrixWorld(true);
    rig.object.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position || o.isSkinnedMesh) return;
      let g = new THREE.BufferGeometry(); const src = o.geometry.attributes.position, a = new Float32Array(src.count * 3);
      for (let i = 0; i < src.count; i++) { a[i * 3] = src.getX(i); a[i * 3 + 1] = src.getY(i); a[i * 3 + 2] = src.getZ(i); }
      g.setAttribute('position', new THREE.BufferAttribute(a, 3)); if (o.geometry.index) g.setIndex(Array.from(o.geometry.index.array)); if (g.index) g = g.toNonIndexed();
      geos.push(g.applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld)));
    });
    const g = geos.length ? mergeGeometries(geos) : new THREE.SphereGeometry(0.4, 16, 12).translate(0, 0.8, 0);
    mesh = new THREE.Mesh(g, mat); mesh.castShadow = false; mesh.renderOrder = 5; mesh.layers.set(1); mesh.visible = false; scene.add(mesh);
  }
  return {
    get mesh() { return mesh; },
    start(id, rig, show) {
      rec = []; acc = 1; forId = id; play = show ? save.ghost(id) : null;
      if (play && !(play.p?.length > 14)) play = null;
      if (play && !mesh) try { build(rig); } catch (e) { play = null; }
    },
    stop() { rec = play = null; if (mesh) mesh.visible = false; },
    commit() { if (rec && rec.length > 20) save.setGhost(forId, { hz: HZ, p: rec }); },
    update(dt, t, pos, quat) {
      if (rec && rec.length < MAX * 7) { acc += dt; if (acc >= 1 / HZ) { acc = Math.min(acc - 1 / HZ, 1 / HZ); rec.push(Math.round(pos.x * 100), Math.round(pos.y * 100), Math.round(pos.z * 100), Math.round(quat.x * 1000), Math.round(quat.y * 1000), Math.round(quat.z * 1000), Math.round(quat.w * 1000)); } }
      if (!play || !mesh) return;
      const p = play.p, n = p.length / 7, f = t * play.hz, i = Math.min(n - 2, Math.floor(f)), k = Math.min(1, f - i), a = i * 7, b = a + 7;
      if (f >= n) { mesh.visible = false; return; }
      pa.set(p[a], p[a + 1], p[a + 2]).multiplyScalar(0.01); pb.set(p[b], p[b + 1], p[b + 2]).multiplyScalar(0.01);
      qa.set(p[a + 3], p[a + 4], p[a + 5], p[a + 6]).normalize(); qb.set(p[b + 3], p[b + 4], p[b + 5], p[b + 6]).normalize();
      mesh.position.lerpVectors(pa, pb, k); mesh.quaternion.slerpQuaternions(qa, qb, k);
      const d = mesh.position.distanceTo(pos); mesh.visible = d > 2.2; mat.opacity = 0.34 * Math.min(1, (d - 2.2) / 5);   // fade out rather than ride inside it
    },
  };
}
