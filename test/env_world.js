// Stand-in mountain with the WorldData API, for when src/world cannot be loaded. ?w=fake forces it.
import { smoothstep, clamp } from '../src/core/rng.js';
export function fakeWorld() {
  const cx = z => 60 * Math.sin(z / 90) + 18 * Math.sin(z / 31), base = (x, z) => 480 - z * 0.23 + 28 * Math.sin(x / 210) * Math.cos(z / 260) + 5 * Math.sin(x / 41 + z / 57) + Math.abs(x) * 0.03, d = (x, z) => Math.abs(x - cx(z)) * 0.86;
  const heightAt = (x, z) => { const e = d(x, z); return base(cx(z), z) * (1 - smoothstep(2.4, 12, e)) + base(x, z) * smoothstep(2.4, 12, e) + 0.05 * smoothstep(1.4, 1.9, e) * (1 - smoothstep(1.9, 3, e)); };
  const pts = new Float32Array(3600 * 3); for (let i = 0; i < 3600; i++) { const z = -1800 + i, x = cx(z); pts.set([x, heightAt(x, z), z], i * 3); }
  const glade = (x, z) => Math.sin(x / 130 + 1) * Math.cos(z / 170) + 0.4 * Math.sin(x / 47 - z / 39);
  const density = (x, z, o = {}) => { const e = d(x, z) - 1.2, g = smoothstep(0.55, 0.95, glade(x, z)), f = (1 - g) * smoothstep(1.2, 3, e), l = 1 - smoothstep(4, 13, e); o.conifer = f; o.broadleaf = 0.12 * f; o.fern = (1 - g) * smoothstep(0.6, 1.5, e) * (0.4 + 0.5 * l); o.grass = smoothstep(0.3, 1, e) * (0.15 + 0.85 * g); o.rock = 0.15 * smoothstep(1.5, 3, e); o.bush = 0.3 * smoothstep(1, 2.4, e); return o; };
  const T = { id: 0, name: 'Fake', grade: 'blue', points: pts, widths: null, width: 2.4, features: [] };
  return { heightAt, density, trails: [T], structures: [], spawns: [{ x: 0, z: -1500 }], LAKE_Y: 5, hubs: [], lifts: [], nearestTrail: () => null, trailPoint(id, s, o = {}) { const i = clamp(s | 0, 0, 3598) * 3; o.x = pts[i]; o.y = pts[i + 1]; o.z = pts[i + 2]; const dx = pts[i + 3] - o.x, dy = pts[i + 4] - o.y, dz = pts[i + 5] - o.z, l = Math.hypot(dx, dy, dz); o.tx = dx / l; o.ty = dy / l; o.tz = dz / l; o.width = 2.4; return o; } };
}
