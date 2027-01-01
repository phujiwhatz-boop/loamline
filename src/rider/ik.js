/*
 * Analytic IK for limbs. Works on anything with x,y,z; allocates nothing.
 *
 * A limb is root -> mid -> end with fixed lengths l1, l2. The bend plane contains the target line and the pole vector, so as long as
 * the pole does not line up with the limb the mid joint moves continuously: no knee or elbow pops.
 */

/** Longest / shortest root-target distance we ever solve for, as a share of l1 + l2 (and of |l1 - l2|). */
export const MAX_REACH = 0.98;

/**
 * Two-bone solve. Writes the middle joint to `mid` and the reached end point to `end` (== target whenever it is in range).
 * Returns the unclamped reach |target - root| / (l1 + l2), so callers can move the body before a hand ever leaves the bar.
 */
export function solveTwoBone(root, target, l1, l2, pole, mid, end) {
  let dx = target.x - root.x, dy = target.y - root.y, dz = target.z - root.z;
  const D = Math.hypot(dx, dy, dz) || 1e-6, L = l1 + l2, d = Math.min(Math.max(D, Math.abs(l1 - l2) * 1.05 + 1e-3), L * MAX_REACH);
  dx /= D; dy /= D; dz /= D;
  // pole made perpendicular to the limb axis; degenerate poles fall back to whichever axis is least aligned
  let k = pole.x * dx + pole.y * dy + pole.z * dz, px = pole.x - k * dx, py = pole.y - k * dy, pz = pole.z - k * dz, pl = Math.hypot(px, py, pz);
  if (pl < 1e-5) { const ax = Math.abs(dx) < 0.6 ? 1 : 0, ay = 1 - ax; k = ax * dx + ay * dy; px = ax - k * dx; py = ay - k * dy; pz = -k * dz; pl = Math.hypot(px, py, pz); }
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a * a)) / pl;
  mid.x = root.x + dx * a + px * h; mid.y = root.y + dy * a + py * h; mid.z = root.z + dz * a + pz * h;
  end.x = root.x + dx * d; end.y = root.y + dy * d; end.z = root.z + dz * d;
  return D / L;
}

/** Writes a rigid frame into a column-major 4x4 `e`: +Y along `a -> b`, +Z towards `pole`, origin at `a`. */
export function limbFrame(e, a, b, pole) {
  let yx = b.x - a.x, yy = b.y - a.y, yz = b.z - a.z; const l = 1 / (Math.hypot(yx, yy, yz) || 1e-9); yx *= l; yy *= l; yz *= l;
  const k = pole.x * yx + pole.y * yy + pole.z * yz; let zx = pole.x - k * yx, zy = pole.y - k * yy, zz = pole.z - k * yz, zl = Math.hypot(zx, zy, zz);
  if (zl < 1e-6) { zx = -yx * yz; zy = -yy * yz; zz = 1 - yz * yz; zl = Math.hypot(zx, zy, zz) || 1; }
  zx /= zl; zy /= zl; zz /= zl;
  e[0] = yy * zz - yz * zy; e[1] = yz * zx - yx * zz; e[2] = yx * zy - yy * zx; e[3] = 0;
  e[4] = yx; e[5] = yy; e[6] = yz; e[7] = 0; e[8] = zx; e[9] = zy; e[10] = zz; e[11] = 0; e[12] = a.x; e[13] = a.y; e[14] = a.z; e[15] = 1;
  return e;
}

/** Pulls `p` towards `anchor` so that |p + off - anchor| stays within [min, max]; returns the correction applied. */
export function keepInReach(p, ox, oy, oz, anchor, min, max, w = 1) {
  const dx = anchor.x - p.x - ox, dy = anchor.y - p.y - oy, dz = anchor.z - p.z - oz, d = Math.hypot(dx, dy, dz) || 1e-6;
  const c = d > max ? d - max : d < min ? d - min : 0; if (c === 0) return 0;
  const s = c / d * w; p.x += dx * s; p.y += dy * s; p.z += dz * s; return Math.abs(c);
}

/** Semi-implicit second-order spring; stable at any dt because the stiffness is folded into the damping. */
export function spring(s, target, omega, zeta, dt) {
  const f = 1 + 2 * dt * zeta * omega, oo = omega * omega, hoo = dt * oo, det = 1 / (f + dt * hoo);
  const x = (f * s.x + dt * s.v + dt * hoo * target) * det; s.v = (s.v + hoo * (target - s.x)) * det; s.x = x; return x;
}
