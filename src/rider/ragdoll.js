/*
 * Crash ragdoll: 16 position-based particles. Verlet integration, distance + joint-limit constraints, spheres against the terrain
 * and vertical tree / post capsules. No physics engine, no allocations after construction.
 * It is a stuntman, not a doll: he tucks, keeps his muscles on so nothing flops or bends the wrong way, then sits up and waves.
 */
const N = 16;
export const P = { hipL: 0, hipR: 1, shL: 2, shR: 3, neck: 4, head: 5, elL: 6, elR: 7, haL: 8, haR: 9, knL: 10, knR: 11, anL: 12, anR: 13, toL: 14, toR: 15 };
// body thickness and inverse mass per particle: the pelvis and chest carry the rider, hands and feet just follow
const RADIUS = [0.13, 0.13, 0.115, 0.115, 0.11, 0.17, 0.055, 0.055, 0.05, 0.05, 0.075, 0.075, 0.055, 0.055, 0.045, 0.045];
const MASS = [13, 13, 11, 11, 6, 7, 2.4, 2.4, 1.6, 1.6, 6, 6, 3.4, 3.4, 1, 1];
const H = 1 / 120;

export function createRagdoll() {
  const p = new Float64Array(N * 3), q = new Float64Array(N * 3), w = MASS.map(m => 1 / m);
  const links = [], limits = [];      // [i, j, rest, stiffness]   |  [i, j, min, max]
  const tuck = [], rest = {}; let sitT = -1, sit = null;
  const hits = []; let world = null, collide = null, acc = 0, quiet = 0, asleep = false, time = 0;

  const dist = (i, j) => Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);
  function link(i, j, k = 1) { links.push([i, j, dist(i, j), k]); }

  /** Particles must already be in `p`. Lengths come from the live pose, so nothing snaps on the first frame. */
  function start(vel, ang, w_, colliders) {
    world = w_; collide = colliders; links.length = limits.length = tuck.length = 0; sitT = -1; acc = 0; quiet = 0; asleep = false; time = 0;
    const { hipL, hipR, shL, shR, neck, head, elL, elR, haL, haR, knL, knR, anL, anR, toL, toR } = P;
    link(hipL, hipR); link(shL, shR); link(shL, neck); link(shR, neck); link(neck, head);
    for (const [a, b] of [[hipL, shL], [hipR, shR], [hipL, shR], [hipR, shL], [hipL, neck], [hipR, neck]]) link(a, b, 0.55);      // the spine gives a little
    link(shL, elL); link(elL, haL); link(shR, elR); link(elR, haR); link(hipL, knL); link(knL, anL); link(hipR, knR); link(knR, anR);
    link(anL, toL); link(anR, toR); link(toL, knL, 0.35); link(toR, knR, 0.35);
    // min keeps folded joints from passing through themselves, max keeps them from hyper-extending
    for (const [a, b, lo, hi] of [[hipL, anL, 0.26, 0.855], [hipR, anR, 0.26, 0.855], [shL, haL, 0.17, 0.555], [shR, haR, 0.17, 0.555],
      [knL, shL, 0.24, 0.93], [knR, shR, 0.24, 0.93], [knL, shR, 0.28, 0.99], [knR, shL, 0.28, 0.99], [knL, knR, 0.15, 0.55], [anL, anR, 0.12, 0.75], [head, shL, 0.25, 0.315], [head, shR, 0.25, 0.315], [head, hipL, 0.60, 0.84], [head, hipR, 0.60, 0.84],
      [elL, hipL, 0.20, 0.85], [elR, hipR, 0.20, 0.85], [elL, elR, 0.30, 1.0], [haL, head, 0.20, 2], [haR, head, 0.20, 2], [haL, hipL, 0.15, 2], [haR, hipR, 0.15, 2], [haL, haR, 0.10, 2]]) limits.push([a, b, Math.min(lo, dist(a, b)), hi]);
    // the shape he pulls himself into: knees up, heels in, hands by the helmet
    tuck.push([knL, shL, 0.44], [knR, shR, 0.44], [anL, hipL, 0.46], [anR, hipR, 0.46], [haL, head, 0.27], [haR, head, 0.27], [elL, knL, 0.26], [elR, knR, 0.26], [knL, knR, 0.24], [anL, anR, 0.22]);
    Object.assign(rest, { hw: dist(hipL, hipR) / 2, sw: dist(shL, shR) / 2, back: dist(hipL, shL), nk: dist(shL, neck), hd: dist(neck, head), th: dist(hipL, knL), sh: dist(knL, anL), ua: dist(shL, elL), fa: dist(elL, haL), toe: dist(anL, toL) });
    const v0 = Math.hypot(vel.x, vel.y, vel.z), ease = v0 > 0 ? Math.min(0.82, 8.5 / v0) : 1;
    let cx = 0, cy = 0, cz = 0, m = 0; for (let i = 0; i < N; i++) { const k = MASS[i]; cx += p[i * 3] * k; cy += p[i * 3 + 1] * k; cz += p[i * 3 + 2] * k; m += k; } cx /= m; cy /= m; cz /= m;
    const ax = clampA(ang.x), ay = clampA(ang.y), az = clampA(ang.z);
    for (let i = 0; i < N; i++) {
      const o = i * 3, rx = p[o] - cx, ry = p[o + 1] - cy, rz = p[o + 2] - cz, k = ease;
      q[o] = p[o] - (vel.x * k + ay * rz - az * ry) * H; q[o + 1] = p[o + 1] - (vel.y * k + 0.5 + az * rx - ax * rz) * H; q[o + 2] = p[o + 2] - (vel.z * k + ax * ry - ay * rx) * H;
    }
  }
  const clampA = v => Math.max(-2.6, Math.min(2.6, (v || 0) * 0.5));

  function pull(i, j, len, k) {
    const a = i * 3, b = j * 3, dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], d = Math.hypot(dx, dy, dz) || 1e-6, s = (d - len) / d / (w[i] + w[j]) * k, u = s * w[i], v = s * w[j];
    p[a] += dx * u; p[a + 1] += dy * u; p[a + 2] += dz * u; p[b] -= dx * v; p[b + 1] -= dy * v; p[b + 2] -= dz * v;
  }
  /** Hinge direction: knees must stay on the front of the hip-ankle line, elbows behind the shoulder-hand line. */
  function hinge(top, mid, end, sign) {
    const L = P.hipL * 3, R = P.hipR * 3, n = P.neck * 3, xx = p[L] - p[R], xy = p[L + 1] - p[R + 1], xz = p[L + 2] - p[R + 2];
    const ux = p[n] - (p[L] + p[R]) / 2, uy = p[n + 1] - (p[L + 1] + p[R + 1]) / 2, uz = p[n + 2] - (p[L + 2] + p[R + 2]) / 2;
    let fx = xy * uz - xz * uy, fy = xz * ux - xx * uz, fz = xx * uy - xy * ux; const l = (Math.hypot(fx, fy, fz) || 1) * sign; fx /= l; fy /= l; fz /= l;
    const t = top * 3, m = mid * 3, e = end * 3; let dx = p[e] - p[t], dy = p[e + 1] - p[t + 1], dz = p[e + 2] - p[t + 2]; const dl = Math.hypot(dx, dy, dz) || 1e-6; dx /= dl; dy /= dl; dz /= dl;
    const k = fx * dx + fy * dy + fz * dz; fx -= dx * k; fy -= dy * k; fz -= dz * k; const fl = Math.hypot(fx, fy, fz); if (fl < 0.25) return;      // limb points along "forward": the hinge axis is undefined, leave it
    const c = ((p[m] - p[t]) * fx + (p[m + 1] - p[t + 1]) * fy + (p[m + 2] - p[t + 2]) * fz) / fl; if (c > 0.012) return;
    const s = (0.012 - c) / fl * 0.5; p[m] += fx * s; p[m + 1] += fy * s; p[m + 2] += fz * s; p[t] -= fx * s * 0.2; p[t + 1] -= fy * s * 0.2; p[t + 2] -= fz * s * 0.2; p[e] -= fx * s * 0.4; p[e + 1] -= fy * s * 0.4; p[e + 2] -= fz * s * 0.4;
  }
  /** Push out along the normal and bleed tangential speed (Coulomb, using this step's push as the normal impulse). */
  function contact(o, nx, ny, nz, depth, mu) {
    p[o] += nx * depth; p[o + 1] += ny * depth; p[o + 2] += nz * depth;
    const vx = p[o] - q[o], vy = p[o + 1] - q[o + 1], vz = p[o + 2] - q[o + 2], vn = vx * nx + vy * ny + vz * nz; let tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz;
    const tl = Math.hypot(tx, ty, tz), cut = tl > 1e-9 ? Math.min(1, (mu * depth + 0.0009) / tl) : 0;
    q[o] += tx * cut; q[o + 1] += ty * cut; q[o + 2] += tz * cut;
    if (vn > 0) { const r = vn * 0.86; q[o] += nx * r; q[o + 1] += ny * r; q[o + 2] += nz * r; }          // dirt barely bounces
  }
  function collisions() {
    for (let i = 0; i < N; i++) {
      const o = i * 3, r = RADIUS[i], g = world.heightAt(p[o], p[o + 2]); if (p[o + 1] - r > g + 0.25) continue;
      const e = 0.18, nx0 = (world.heightAt(p[o] - e, p[o + 2]) - world.heightAt(p[o] + e, p[o + 2])) / (2 * e), nz0 = (world.heightAt(p[o], p[o + 2] - e) - world.heightAt(p[o], p[o + 2] + e)) / (2 * e), l = 1 / Math.hypot(nx0, 1, nz0);
      const depth = r - (p[o + 1] - g) * l; if (depth > 0) contact(o, nx0 * l, l, nz0 * l, Math.min(depth, 0.12), 0.75);
    }
    for (let h = 0; h < hits.n; h++) {
      const c = hits[h], cr = c.r ?? 0.2;
      for (let i = 0; i < N; i++) {
        const o = i * 3; if (p[o + 1] < (c.y0 ?? -1e9) - 0.1 || p[o + 1] > (c.y1 ?? 1e9)) continue;
        const dx = p[o] - c.x, dz = p[o + 2] - c.z, d = Math.hypot(dx, dz) || 1e-5, depth = cr + RADIUS[i] - d; if (depth > 0) contact(o, dx / d, 0, dz / d, Math.min(depth, 0.2), 0.45);
      }
      for (const [a, b] of BODY) {              // torso and thighs as capsules, so a trunk cannot slip between two particles
        const i = a * 3, j = b * 3, mx = (p[i] + p[j]) / 2, my = (p[i + 1] + p[j + 1]) / 2, mz = (p[i + 2] + p[j + 2]) / 2; if (my < (c.y0 ?? -1e9) || my > (c.y1 ?? 1e9)) continue;
        const dx = mx - c.x, dz = mz - c.z, d = Math.hypot(dx, dz) || 1e-5, depth = cr + 0.1 - d; if (depth > 0) { contact(i, dx / d, 0, dz / d, Math.min(depth, 0.2), 0.45); contact(j, dx / d, 0, dz / d, Math.min(depth, 0.2), 0.45); }
      }
    }
  }
  const BODY = [[P.hipL, P.shL], [P.hipR, P.shR], [P.hipL, P.knL], [P.hipR, P.knR], [P.knL, P.anL], [P.knR, P.anR]];
  hits.n = 0;

  function substep() {
    let e = 0; const drag = time > 0.9 ? 0.978 : 0.994, tone = time < 1.3 ? 0.075 : 0.03;
    for (let i = 0; i < N * 3; i++) { let v = (p[i] - q[i]) * drag; v = Math.max(-0.3, Math.min(0.3, v)); e += v * v; q[i] = p[i]; p[i] += v - (i % 3 === 1 ? 9.81 * H * H : 0); }
    for (const l of tuck) pull(l[0], l[1], l[2], tone);
    for (let it = 0; it < 7; it++) {
      for (const l of links) pull(l[0], l[1], l[2], l[3]);
      for (const l of limits) { const d = dist(l[0], l[1]); if (d < l[2]) pull(l[0], l[1], l[2], 0.7); else if (d > l[3]) pull(l[0], l[1], l[3], 0.7); }
      if (it % 3 === 0) { hinge(P.hipL, P.knL, P.anL, 1); hinge(P.hipR, P.knR, P.anR, 1); hinge(P.shL, P.elL, P.haL, -1); hinge(P.shR, P.elR, P.haR, -1); }
      if (it % 3 === 0 || it === 6) collisions();
    }
    const rms = Math.sqrt(e / N) / H; quiet = rms < 0.12 ? quiet + H : 0; if (quiet > 0.6 || time > 12) asleep = true;
    const g = world.heightAt((p[0] + p[3]) / 2, (p[2] + p[5]) / 2); if (asleep || time > 4 || (time > 0.8 && (p[1] + p[4]) / 2 - g < 0.5 && (rms < 0.9 || time > 2.1))) startSit();
  }
  // ---- "I'm OK": from wherever he stopped, he sits up on the spot, one hand on a knee, and waves with the other
  const T = new Float64Array(N * 3), set = (i, x, y, z) => { T[i * 3] = x; T[i * 3 + 1] = y; T[i * 3 + 2] = z; };
  function startSit() {
    sitT = 0; asleep = false; let lx = p[0] - p[3], lz = p[2] - p[5], fx, fz; const n = P.neck * 3, hx = (p[0] + p[3]) / 2, hz = (p[2] + p[5]) / 2;
    if (Math.hypot(lx, lz) > 0.11) { fx = -lz; fz = lx; } else { fx = hx - p[n]; fz = hz - p[n + 2]; }          // face the way that needs no roll: his left stays on his left
    const l = Math.hypot(fx, fz) || 1; sit = { from: Float64Array.from(p), x: hx, z: hz, fx: fx / l, fz: fz / l };
    // stopped against a tree: shuffle clear of it while getting up, so nobody sits inside a trunk
    const m = collide ? collide(hx, hz, 2, hits) || 0 : 0;
    sit.m = m; for (let pass = 0; pass < 4; pass++) for (let i = 0; i < m; i++) { const c = hits[i]; if (c.y1 < world.heightAt(c.x, c.z) + 0.2) continue; for (const f of [-0.35, 0, 0.35, 0.75]) { const dx = sit.x + sit.fx * f - c.x, dz = sit.z + sit.fz * f - c.z, d = Math.hypot(dx, dz) || 1e-3, o = c.r + 0.36 - d; if (o > 0) { sit.x += dx / d * o; sit.z += dz / d * o; } } }
  }
  function within(a, b, len) { const o = a * 3, e = b * 3, dx = T[e] - T[o], dy = T[e + 1] - T[o + 1], dz = T[e + 2] - T[o + 2], k = Math.min(1, len / (Math.hypot(dx, dy, dz) || 1e-6)); set(b, T[o] + dx * k, T[o + 1] + dy * k, T[o + 2] + dz * k); }
  function bend(a, b, la, lb, px, py, pz, out) {          // middle joint between two points, bent toward a pole direction
    const o = a * 3, e = b * 3, dx = T[e] - T[o], dy = T[e + 1] - T[o + 1], dz = T[e + 2] - T[o + 2], d = Math.min(Math.hypot(dx, dy, dz), (la + lb) * 0.995) || 1e-6, L = Math.hypot(dx, dy, dz) || 1e-6, ux = dx / L, uy = dy / L, uz = dz / L, c = (d * d + la * la - lb * lb) / (2 * d), h = Math.sqrt(Math.max(0, la * la - c * c));
    const k = px * ux + py * uy + pz * uz; px -= ux * k; py -= uy * k; pz -= uz * k; const q0 = Math.hypot(px, py, pz) || 1; set(out, T[o] + ux * c + px / q0 * h, T[o + 1] + uy * c + py / q0 * h, T[o + 2] + uz * c + pz / q0 * h);
  }
  function sitStep(dt) {
    sitT += dt; const { x, z, fx, fz, from } = sit, lx = fz, lz = -fx, R = rest, at = (f, l) => [x + fx * f + lx * l, z + fz * f + lz * l], put = (i, f, l, y) => { const [a, b] = at(f, l); set(i, a, y, b); };
    const g0 = world.heightAt(x, z), lean = 0.16 + 0.02 * Math.sin(sitT * 2.1), up = Math.cos(lean), bk = Math.sin(lean), hy = g0 + RADIUS[0], sy = hy + R.back * up, sf = -R.back * bk, rise = Math.sqrt(Math.max(0.001, R.nk * R.nk - R.sw * R.sw));
    put(P.hipL, 0, R.hw, hy); put(P.hipR, 0, -R.hw, hy); put(P.shL, sf, R.sw, sy); put(P.shR, sf, -R.sw, sy); put(P.neck, sf + 0.01, 0, sy + rise); put(P.head, sf + 0.05, 0, sy + rise + R.hd * 0.97);
    for (const [an, kn, to, hip, s, reach] of [[P.anL, P.knL, P.toL, P.hipL, 1, 0.56], [P.anR, P.knR, P.toR, P.hipR, -1, 0.70]]) { const l = s * (R.hw + 0.07), [a, b] = at(reach, l), g = world.heightAt(a, b); set(an, a, g + 0.085, b); const [c, d] = at(reach + R.toe * 0.8, l + s * 0.03); set(to, c, g + 0.085 + R.toe * 0.55, d); within(hip, an, (R.th + R.sh) * 0.97); bend(hip, an, R.th, R.sh, fx * 0.3 + lx * s * 0.25, 1, fz * 0.3 + lz * s * 0.25, kn); }
    const k = P.knL * 3; set(P.haL, T[k] - fx * 0.05 + lx * 0.02, T[k + 1] + 0.10, T[k + 2] - fz * 0.05 + lz * 0.02); within(P.shL, P.haL, (R.ua + R.fa) * 0.97); bend(P.shL, P.haL, R.ua, R.fa, lx - fx * 0.3, -0.5, lz - fz * 0.3, P.elL);
    const w = smooth((sitT - 0.55) / 0.35) * (1 - smooth((sitT - 2.5) / 0.5)), sw = Math.sin(sitT * 11) * 0.10, j = P.knR * 3, a = at(sf + 0.20, -R.sw - 0.20 + sw), b = [T[j] - fx * 0.05, T[j + 1] + 0.10, T[j + 2] - fz * 0.05];
    set(P.haR, b[0] + (a[0] - b[0]) * w, b[1] + (sy + 0.40 - b[1]) * w, b[2] + (a[1] - b[2]) * w); within(P.shR, P.haR, (R.ua + R.fa) * 0.97); bend(P.shR, P.haR, R.ua, R.fa, -lx - fx * 0.2, -0.7, -lz - fz * 0.2, P.elR);
    const u = smooth(sitT / 0.85), legs = smooth(sitT / 0.6); for (let i = 0; i < N; i++) { const e = i > 9 ? legs : u, o = i * 3; for (let c = 0; c < 3; c++) p[o + c] = from[o + c] + (T[o + c] - from[o + c]) * e; }
    if (u < 1) for (let it = 0; it < 10; it++) { for (const l of links) pull(l[0], l[1], l[2], l[3]); for (let i = 0; i < N; i++) { const o = i * 3, g = world.heightAt(p[o], p[o + 2]) + RADIUS[i] * 0.9; if (p[o + 1] < g) p[o + 1] = g; for (let j = 0; j < sit.m; j++) { const c = hits[j], dx = p[o] - c.x, dz = p[o + 2] - c.z, d = Math.hypot(dx, dz) || 1e-3, n = c.r + 0.05 - d; if (n > 0 && p[o + 1] < c.y1) { p[o] += dx / d * n; p[o + 2] += dz / d * n; } } } }
    q.set(p);
  }
  const smooth = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
  function step(dt) {
    if (sitT >= 0) { sitStep(Math.min(dt, 0.05)); return; } if (asleep) return; hits.n = 0; if (collide) { const n = collide(p[0], p[2], 2.5, hits); hits.n = n ?? hits.length; }
    acc = Math.min(acc + dt, 0.1); while (acc >= H) { acc -= H; time += H; substep(); if (asleep || sitT >= 0) break; }
  }
  return { p, start, step, get asleep() { return asleep && sitT < 0; }, /** seconds since he sat up, negative before that */ get okFor() { return sitT < 0 ? -1 : sitT - 0.7; }, get speed() { let s = 0; for (let i = 0; i < 6; i++) s = Math.max(s, Math.abs(p[i] - q[i])); return s / H; } };
}
