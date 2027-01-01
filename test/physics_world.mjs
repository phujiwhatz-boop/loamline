// A synthetic proving ground: h(x,z) analytic, optional single trail along +Z.
export function makeWorld(h, { surface = 1, grip = 1, trail = null, rough = 0 } = {}) {
  const w = {
    heightAt: h, spawns: [{ x: 0, z: 0, heading: 0, name: 't', trailId: -1 }], trails: [],
    sample(x, z, o) {
      const e = 0.05, dx = (h(x + e, z) - h(x - e, z)) / (2 * e), dz = (h(x, z + e) - h(x, z - e)) / (2 * e), l = 1 / Math.hypot(1, dx, dz);
      o.y = h(x, z); o.nx = -dx * l; o.ny = l; o.nz = -dz * l; o.surface = surface; o.grip = grip; o.rough = rough; o.trailId = -1; o.s = 0; o.d = 0; if (trail) trail.locate(x, z, o); return o;
    },
    trailPoint(id, s, o) { return trail ? trail.point(s, o, h) : o; }, nearestTrail() { return null; },
  };
  return w;
}
export const input = o => ({ steer: 0, throttle: 0, brakeF: 0, brakeR: 0, lean: 0, preload: false, whip: 0, spin: 0, flip: 0, grab: false, reset: false, ...o });
export const flat = () => 0;
export const slope = g => (x, z) => -z * g;
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Tabletop on an incline: run-in, radiused lip of height hgt over len, deck, landing ramp. */
export const tabletop = (g, z0, len, hgt, deck, land, k = 1.8) => (x, z) => {
  const u = z - z0; let b = 0;
  if (u > 0 && u < len) b = hgt * Math.pow(u / len, k); else if (u >= len && u < len + deck) b = hgt; else if (u >= len + deck && u < len + deck + land) b = hgt * (1 - ss(0, 1, (u - len - deck) / land));
  return -z * g + b;
};
/** 180-degree left-hand berm: in along +Z at x=0, round (R, Z0), out along -Z at x=2R. Wall steepens outward. */
export const bermWorld = (R, Z0, wall, width = 1.5, drop = 0) => {
  const len = Math.PI * R;
  const loc = (x, z, o) => {
    if (z < Z0) { if (x < R) { o.s = z; o.d = x; } else { o.s = Z0 + len + (Z0 - z); o.d = 2 * R - x; } }
    else { const a = Math.atan2(z - Z0, R - x); o.s = Z0 + a * R; o.d = R - Math.hypot(x - R, z - Z0); }     // d + = left (inside)
    o.trailId = Math.abs(o.d) < 4 ? 0 : -1; return o;
  };
  const t = {}, h = (x, z) => { loc(x, z, t); const f = ss(Z0 - 5, Z0 + 1, t.s) * (1 - ss(Z0 + len - 1, Z0 + len + 5, t.s)), u = Math.max(0, width - t.d); return -t.s * drop + f * wall * u * u / (2 * width); };
  const trail = { locate: loc, point(s, o) {
    if (s < Z0) { o.x = 0; o.z = s; o.tx = 0; o.tz = 1; } else if (s < Z0 + len) { const a = (s - Z0) / R; o.x = R - R * Math.cos(a); o.z = Z0 + R * Math.sin(a); o.tx = Math.sin(a); o.tz = Math.cos(a); } else { o.x = 2 * R; o.z = Z0 - (s - Z0 - len); o.tx = 0; o.tz = -1; }
    o.y = h(o.x, o.z); o.ty = 0; o.width = 3; return o; } };
  const w = makeWorld(h, { trail }); w.len = Z0 + len; w.end = Z0 + len; return w;
};
export const rollers = (A, L, z0, n) => (x, z) => z < z0 || z > z0 + n * L ? 0 : A * (1 - Math.cos((z - z0) / L * 2 * Math.PI)) / 2;
