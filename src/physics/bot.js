// Autopilot. Rides a trail through the same input object a player uses; no hidden forces.
// Plan once per trail (a speed for every metre), then pure pursuit on the way down.
import { clamp } from '../core/rng.js';
const G = 9.81, wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/** Speed plan: what the corners allow, what the jumps need, and enough braking distance in between. */
export function planTrail(world, id, { pace = 1, vMax } = {}) {
  const tr = world.trails.find(t => t.id === id) || world.trails[id], big = !!tr.spec?.long, soft = big ? 2.6 : 1.4; vMax ??= big ? 20 : 17; const n = Math.floor(tr.points.length / 3), P = tr.points;
  const len = Math.min(n - 1, Math.floor(tr.length ?? n - 1)), v = new Float32Array(len + 1), vMin = new Float32Array(len + 1), K = new Float32Array(len + 1), y = new Float32Array(len + 1), bank = new Float32Array(len + 1);
  const a = {}, b = {}, c = {}, T = (s, o) => world.trailPoint(id, clamp(s, 0, len), o);
  for (let i = 0; i <= len; i++) {
    T(i, a); T(i - 2.5, b); T(i + 2.5, c);
    K[i] = wrap(Math.atan2(c.tx, c.tz) - Math.atan2(b.tx, b.tz)) / 5;               // + = left
    y[i] = world.heightAt(a.x, a.z);
    const lx = a.tz, lz = -a.tx, l = Math.hypot(lx, lz) || 1, e = 0.55;
    bank[i] = Math.atan((world.heightAt(a.x - lx / l * e, a.z - lz / l * e) - world.heightAt(a.x + lx / l * e, a.z + lz / l * e)) / (2 * e)); // + = tipped left
  }
  for (let i = 0; i <= len; i++) {
    let k = 0, bk = 0; for (let j = -2; j <= 2; j++) { const q = clamp(i + j, 0, len); if (Math.abs(K[q]) > Math.abs(k)) k = K[q]; bk += bank[q] / 5; }
    const help = clamp(k > 0 ? bk : -bk, -0.3, 0.95), aMax = Math.min(1.9 * G, G * Math.tan(help + 0.46)) * pace;
    v[i] = Math.min(vMax, Math.sqrt(Math.max(1, aMax) / Math.max(0.004, Math.abs(k))));
  }
  // Jumps: fly every take-off speed on paper, keep the range that lands softly.
  const park = tr.spec?.park ? tr.features.filter(f => f.sLip) : null;
  const jumps = [], hAt = s => { T(s, c); return world.heightAt(c.x, c.z); };
  if (park) for (const f of park) {                                     // dirt jumps: carry the speed each one was shaped for, no more, no less
    const e = f.vLip * f.vLip, top = T(f.sLip, c).y; for (let q = Math.max(0, Math.floor(f.s0) - 3); q <= Math.min(len, Math.ceil(f.sLip)); q++) { const u = Math.sqrt(Math.max(1, e + 2 * G * (top - y[q]))); v[q] = Math.min(v[q], u + 0.5); vMin[q] = u - 0.1; }
  }
  if (!park) for (let i = 3; i < len - 6; i++) {
    const up = (y[i] - y[i - 2]) / 2, dn = (y[i + 2] - y[i]) / 2; if (up - dn < 0.22) continue;
    // Lip angle right at the edge, not averaged over the metres before it.
    let edge = i, ang = -9; for (let q = i - 1.5; q <= i + 1.51; q += 0.25) { const g = (hAt(q) - hAt(q - 0.5)) / 0.5; if (g > ang && (hAt(q + 0.5) - hAt(q)) / 0.5 < g - 0.15) { ang = g; edge = q; } }
    let peak = true; for (let j = -3; j <= 3; j++) { const q = i + j; if (q < 2 || q > len - 3) continue; if (((y[q] - y[q - 2]) - (y[q + 2] - y[q])) / 2 > up - dn + 1e-6) peak = false; }
    if (!peak) continue;
    // Speeds that land softly come in windows: rolling off the edge is one, clearing the gap is another. Take the widest.
    let lo = 0, hi = 0, wLo = 0, wHi = 0, best = 3, bestH = 1e9, bestD = 0; const slope = ang > -9 ? hAt(edge) - hAt(edge - 1) : up, from = ang > -9 ? edge : i;
    const close = () => { if (wLo && wHi - wLo >= hi - lo) { lo = wLo; hi = wHi; } wLo = 0; };
    for (let sp = 3; sp <= vMax + 2; sp += 0.5) { const h = flightDrop(hAt, len, from, slope, sp); if (h.drop < bestH - 0.02) { bestH = h.drop; best = sp; } if (h.drop < soft) { if (!wLo) wLo = sp; wHi = sp; } else close(); }
    close(); if (lo) bestD = flightDrop(hAt, len, from, slope, lo).d;
    jumps.push({ s: i, best, lo, hi, drop: bestH, kick: Math.atan(up) });
    if (lo > 3) i = Math.floor(i + bestD * 0.9);                                       // whatever lies under the flight is not ours to ride
  }
  if (big) {                                                            // one long run of huge jumps: ride the speeds it was built for
    for (let i = 0; i <= len; i++) { v[i] = i > len - 60 ? 9 + (len - i) * 0.15 : tr.vexp[i] * 1.14; vMin[i] = i > len - 60 ? 0 : 20; }
    return { id, len, v, vMin, K, y, bank, jumps: [] };
  }
  for (const j of jumps) {
    // The highest speed that still lands softly, or the least bad one.
    let cap = j.lo ? j.hi : j.best + 0.5; for (let q = Math.max(0, j.s - 2); q <= Math.min(len, j.s + 1); q++) v[q] = Math.min(v[q], cap);
    if (j.lo > 3) for (let q = Math.max(0, j.s - 45); q <= j.s; q++) vMin[q] = Math.max(vMin[q], Math.min(j.lo + 0.8, v[q]));
  }
  for (let i = len - 1; i >= 0; i--) { const g = clamp((y[i] - y[i + 1]), -0.4, 0.7), dec = Math.max(1.2, 4.6 - G * g * 0.75); v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * dec)); }
  return { id, len, v, vMin, K, y, bank, jumps, park: !!park };
}
function flightDrop(hAt, len, i, slope, sp) {
  const c = 1 / Math.hypot(1, slope), vh = sp * c, vy = sp * slope * c, y0 = hAt(i);
  for (let d = 0.25; d < 45; d += 0.25) {
    const s = i + d; if (s >= len - 1) break;
    const t = d / vh, h = y0 + vy * t - 0.5 * G * t * t, g = hAt(s);
    if (h <= g) { const sl = hAt(s + 0.6) - hAt(s - 0.4), l = 1 / Math.hypot(1, sl), vv = vy - G * t, vn = -(vv * l - vh * sl * l); return { d, drop: Math.max(0, vn) ** 2 / (2 * G) }; }
  }
  return { d: 45, drop: 9 };
}

/** What a local named in rivals.js does on trail t. Huge jump lines have a speed they need, and small dirt jumps have no room for showing off. */
export const ridingLike = (r, t) => { const must = t.spec?.long || t.grade === 'doubleblack' && !t.spec?.park, pace = must ? Math.max(r.pace, 0.85) : r.pace; return { pace, push: must ? Math.max(9, r.push ?? 9) : r.push ?? 9, vMax: 17 * Math.sqrt(pace) + 1, trick: !!r.tricks && !t.spec?.race && (!t.spec?.park || !!t.spec?.contest), line: (r.line ?? 0) * Math.min(1, (t.width || 2) * 0.2) * (t.spec?.park ? 0.4 : 1) }; };

export function createBot(world, sim, opts = {}) {
  const o = { pace: 1, vMax: 17, push: 9, trick: false, ease: 1, line: 0, look: 0.8, lead: 0.18, ...opts };
  const input = { steer: 0, throttle: 0, brakeF: 0, brakeR: 0, lean: 0, preload: false, whip: 0, spin: 0, flip: 0, grab: false, reset: false };
  const tp = {}, plans = new Map();
  const bot = { input, plan: null, trailId: -1, s: 0, d: 0, done: false, crashes: 0, time: 0, start, update, opts: o };
  let crashT = 0, trick = null, trickN = 0, wasAir = false, stuck = 0, steer = 0;

  function start(id, s = 0, place = true) {
    if (!plans.has(id)) plans.set(id, planTrail(world, id, o));
    bot.plan = plans.get(id); bot.trailId = id; bot.s = s; bot.done = false; bot.time = 0; bot.crashes = 0; crashT = 0; trick = null; stuck = 0; steer = 0;
    if (place) { world.trailPoint(id, s, tp); sim.reset({ x: tp.x, z: tp.z, heading: Math.atan2(tp.tx, tp.tz) }); }
    return bot;
  }
  // Track our own arc length: robust where trails cross or run close together.
  function locate(st) {
    let best = bot.s, bd = 1e9; const x = st.pos.x, z = st.pos.z, n = bot.plan.len;
    for (let s = Math.max(0, bot.s - 4); s <= Math.min(n, bot.s + 9); s += 1) { world.trailPoint(bot.trailId, s, tp); const d = (tp.x - x) ** 2 + (tp.z - z) ** 2; if (d < bd) { bd = d; best = s; } }
    world.trailPoint(bot.trailId, best, tp); const l = Math.hypot(tp.tx, tp.tz) || 1, tx = tp.tx / l, tz = tp.tz / l;
    bot.s = clamp(best + clamp((x - tp.x) * tx + (z - tp.z) * tz, -1, 1), 0, n); bot.d = (x - tp.x) * tz - (z - tp.z) * tx; // + = left of centre
  }
  function update(dt) {
    const st = sim.state, p = bot.plan; input.reset = false; if (!p) return input;
    bot.time += dt;
    if (st.crashed) { if (crashT === 0) bot.crashes++; crashT += dt; input.steer = input.throttle = input.brakeF = input.brakeR = 0; if (crashT > 1.2) { input.reset = true; crashT = 0; const cp = st.checkpoint; if (cp && cp.trailId === bot.trailId) bot.s = cp.s;
        const again = cp && Math.abs((bot.fellAt ?? -99) - cp.s) < 4; bot.fellAt = cp?.s; bot.fells = again ? (bot.fells || 1) + 1 : 1; if (bot.fells > 2) { bot.fells = 0; world.trailPoint(bot.trailId, 1, tp); sim.reset({ x: tp.x, z: tp.z, heading: Math.atan2(tp.tx, tp.tz) }); bot.s = 1; input.reset = false; } } return input; }
    crashT = 0; locate(st);
    if (bot.s > p.len - 6) bot.done = true;
    const v = Math.max(st.speed, 1), i = Math.floor(bot.s), air = !st.grounded;
    // --- steering: aim at a point on the centreline ahead, relative to where we are actually travelling
    const Ld = 2.6 + o.look * v; world.trailPoint(bot.trailId, Math.min(p.len, bot.s + Ld), tp);
    const lx = tp.x + tp.tz * o.line - st.pos.x, lz = tp.z - tp.tx * o.line - st.pos.z, L = Math.hypot(lx, lz) || 1;
    const dir = st.speed > 1.5 ? Math.atan2(st.vel.x, st.vel.z) : Math.atan2(2 * (st.quat.x * st.quat.z + st.quat.w * st.quat.y), 1 - 2 * (st.quat.x ** 2 + st.quat.y ** 2));
    // Leaning takes a third of a second: steer for the heading the current lean is about to give us.
    const lead = air || v < 4 ? 0 : clamp(Math.tan(clamp(st.lean, -1.1, 1.1)) * G / v * o.lead, -0.25, 0.25);
    const al = wrap(Math.atan2(lx, lz) - dir - lead), kap = 2 * Math.sin(clamp(al, -1.4, 1.4)) / L, want = v * v * kap;
    // In a berm the bike follows the bank by itself; only steer for the difference.
    const k = p.K[Math.min(p.len, i + 1)], bk = p.bank[i] ?? 0, inBerm = clamp((Math.abs(bk) - 0.18) / 0.3, 0, 1) * (bk * k > 0 ? 1 : 0), auto = inBerm * v * v * k;
    const lim = v < 5 ? Math.min(6.8, 0.3 * v * v) : 6.8; let u = clamp((want - auto) / lim, -1, 1); u = Math.sign(u) * Math.min(1, Math.abs(u) * 1.25);
    steer += (u - steer) * Math.min(1, dt * 14); input.steer = air ? 0 : -steer;
    // --- speed
    const look = Math.min(p.len, i + 1 + Math.floor(v * 0.25)), vm = p.vMin[look], vt = Math.max(Math.min(p.v[i], p.v[look]) * o.ease, Math.min(vm, p.v[look])), over = st.speed - vt;
    input.throttle = !air && st.speed < Math.max(vm, Math.min(vt - 1.0, o.push * o.ease)) ? 1 : 0;
    const b = !air && over > 0.15 ? clamp(0.25 + over * 0.45, 0, 1) : 0, soft = 1 - 0.45 * Math.abs(steer); input.brakeF = b * soft * 0.9; input.brakeR = b * 0.45 * soft;
    input.lean = 0; input.preload = false; if (p.park) { input.throttle = air ? 0 : 1; input.brakeF = input.brakeR = 0; }      // dirt jumps: stay on the pump and off the brakes
    // --- a push where the plan says we are short of a gap
    const nj = o.pop !== false && p.jumps.find(j => j.s > bot.s && j.s < bot.s + v * 0.5 && j.lo > 3);
    if (nj && st.speed < nj.lo + 0.4) input.preload = nj.s - bot.s > v * 0.07;
    // --- tricks, only when there is clearly time
    input.flip = input.spin = input.whip = 0; input.grab = false;
    if (air && !wasAir) trick = null;
    if (air && o.trick && !trick && st.airTime > 0.05 && st.landIn > 0.2) { const T = st.landIn + st.airTime, list = T > 1.12 ? ['flip', 'spin', 'whip', 'front', 'table'] : T > 0.75 ? ['whip', 'table'] : ['none']; trick = list[trickN % list.length]; if (T > 0.75) trickN++; }
    if (air && trick) { const on = st.landIn > 0.3; if (trick === 'flip') input.flip = on ? 1 : 0; if (trick === 'front') input.flip = on ? -1 : 0; if (trick === 'spin') input.spin = on ? 1 : 0; if (trick === 'whip') input.whip = on ? (trickN % 2 ? 1 : -1) : 0; if (trick === 'table') input.grab = on; }
    wasAir = air;
    // --- wedged against something, or lost in the trees: start again from the last checkpoint
    stuck = (st.speed < 0.5 || Math.abs(bot.d) > 14) && bot.time > 3 ? stuck + dt : 0; if (stuck > 4) { stuck = 0; input.reset = true; bot.stucks = (bot.stucks || 0) + 1; const cp = st.checkpoint; if (cp && cp.trailId === bot.trailId) bot.s = cp.s; }
    return input;
  }
  return bot;
}
