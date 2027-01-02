// Puts a bike where the simulation says it is. In a tailwhip the frame swings right round the steering axis while the bars stay in the rider's
// hands, so the rider keeps the frame of reference the bike had before it was kicked away.
import * as THREE from 'three';
const TAU = Math.PI * 2, A = new THREE.Vector3(), P = new THREE.Vector3(), Q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
const swing = st => st.crashed ? 0 : (st.trick?.tail || 0) % TAU;
export const steerOf = st => st.steer - swing(st) + (st.crashed ? 0 : (st.trick?.bars || 0) % TAU);
export function place(rig, rider, st) {
  const o = rig.object, w = swing(st); o.position.copy(st.pos); o.quaternion.copy(st.quat); rider.frame = null; if (!w) return;
  rider.frame = { position: st.pos, quaternion: st.quat }; P.copy(rig.nodes.steer.position); A.copy(Y).applyQuaternion(rig._steer0); Q.setFromAxisAngle(A, w);
  o.quaternion.multiply(Q); A.copy(P).applyQuaternion(Q).negate().add(P).applyQuaternion(st.quat); o.position.add(A);          // turned about the head tube, not about the middle of the bike
}
