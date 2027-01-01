// The printed trail map: hillshade, forest tint, contours, trails with names set along them. Drawn from the
// live height function, so it is a true map of the mountain. Sampling is sliced across frames.
import { h, drawGradeMark, gradeMark, medalMark, GRADE_COLOR, GRADE_NAME, fmtDist, fmtHeight, setText } from './dom.js';
import { contourLines } from './contours.js';
import { clamp } from '../core/rng.js';
import { WORLD_SIZE } from '../core/config.js';
import { MAP } from '../maps/current.js';
import { formatTime } from '../game/runs.js';

const N = 513, HALF = WORLD_SIZE / 2, CELL = WORLD_SIZE / (N - 1), DN = 257, INTERVAL = 20;
const INK = '#16241d';

export function createMapData(world) {
  const grid = new Float32Array(N * N), tree = new Float32Array(DN * DN), den = {}; let row = 0, drow = 0, built = null;
  function sampleRow() {
    if (row < N) { const z = -HALF + row * CELL; for (let i = 0; i < N; i++) grid[row * N + i] = world.heightAt(clamp(-HALF + i * CELL, -HALF + 0.5, HALF - 0.5), clamp(z, -HALF + 0.5, HALF - 0.5)); row++; return true; }
    if (drow < DN) { const z = -HALF + drow * CELL * 2; for (let i = 0; i < DN; i++) { world.density(clamp(-HALF + i * CELL * 2, -HALF + 1, HALF - 1), clamp(z, -HALF + 1, HALF - 1), den); tree[drow * DN + i] = Math.max(den.conifer || 0, (den.broadleaf || 0) * 0.8); } drow++; return true; }
    return false;
  }
  function build() {
    while (sampleRow());
    const S = 1024, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'), img = g.createImageData(S, S), px = img.data;
    const at = (a, w, x, y) => { const xi = Math.min(w - 2, x | 0), yi = Math.min(w - 2, y | 0), u = x - xi, v = y - yi, i = yi * w + xi; return (a[i] * (1 - u) + a[i + 1] * u) * (1 - v) + (a[i + w] * (1 - u) + a[i + w + 1] * u) * v; };
    const desert = !!MAP.theme.desert, snow = MAP.theme.snow; // the paper is tinted for the country it shows
    const lake = world.LAKE_Y ?? -1e9, lk = world.lake, inLake = (wx, wz) => !lk || ((wx - lk.x) / (lk.rx * 1.25)) ** 2 + ((wz - lk.z) / (lk.rz * 1.25)) ** 2 < 1;
    // Printed-map light comes from the upper left whatever the real sun does; relief reads inverted otherwise.
    const lx = -0.55, ly = 0.62, lz = -0.56;
    let top = -1e9, low = 1e9; for (const v of grid) { if (v > top) top = v; if (v < low) low = v; }
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const gx = x / (S - 1) * (N - 1), gy = y / (S - 1) * (N - 1), hC = at(grid, N, gx, gy);
      const dx = (at(grid, N, Math.min(N - 1.001, gx + 1), gy) - at(grid, N, Math.max(0, gx - 1), gy)) / (2 * CELL), dz = (at(grid, N, gx, Math.min(N - 1.001, gy + 1)) - at(grid, N, gx, Math.max(0, gy - 1))) / (2 * CELL);
      const il = 1 / Math.hypot(dx, 1, dz), sh = clamp((-dx * lx + ly - dz * lz) * il / 0.86, 0.25, 1.35);
      const t = at(tree, DN, gx / 2, gy / 2), alt = clamp((hC - low) / (top - low), 0, 1);
      let r = 226 - 8 * alt, gg = 231 - 4 * alt, b = 214 + 12 * alt;                 // open ground: pale, cooler with height
      if (desert) { r = 236 - 6 * alt; gg = 217 - 14 * alt; b = 190 - 20 * alt; } else if (snow) { const w = clamp((hC - snow[0]) / (snow[1] - snow[0]), 0, 1); r += (246 - r) * w; gg += (249 - gg) * w; b += (252 - b) * w; }
      const f = clamp(t * 1.25, 0, 1) * 0.86; r += (166 - r) * f; gg += (194 - gg) * f; b += (160 - b) * f;
      const wx = -HALF + x / (S - 1) * WORLD_SIZE, wz = -HALF + y / (S - 1) * WORLD_SIZE;
      if (hC < lake && inLake(wx, wz)) { r = 151; gg = 186; b = 201; const e = clamp((lake - hC) / 6, 0, 1); r -= 14 * e; gg -= 12 * e; b -= 6 * e; }
      else { const s = sh - 0.88, k = s < 0 ? s * 0.92 : s * 0.42; r *= 1 + k; gg *= 1 + k * 0.94; b *= 1 + k * 0.78; }
      const i = (y * S + x) * 4; px[i] = clamp(r, 0, 252); px[i + 1] = clamp(gg, 0, 252); px[i + 2] = clamp(b, 0, 250); px[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const thin = new Path2D(), thick = new Path2D(), labels = [];
    // Light 3x3 blur first: jumps and berms are finer than the grid and would make the lines jitter.
    const sm = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let a = 0, w = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= N || Y >= N) continue; const k = (i ? 1 : 2) * (j ? 1 : 2); a += grid[Y * N + X] * k; w += k; } sm[y * N + x] = a / w; }
    for (const l of contourLines(sm, N, N, INTERVAL, lake > -1e8 ? lake : undefined)) {
      if (l.pts.length < 24) continue; const p = l.index % 5 === 0 ? thick : thin;
      for (let i = 0; i < l.pts.length; i += 2) { const x = l.pts[i] * CELL - HALF, y = l.pts[i + 1] * CELL - HALF; i ? p.lineTo(x, y) : p.moveTo(x, y); }
      if (l.index % 5 === 0 && l.pts.length > 160) for (let i = 60; i < l.pts.length - 20; i += 420) labels.push({ x: l.pts[i] * CELL - HALF, y: l.pts[i + 1] * CELL - HALF, a: Math.atan2(l.pts[i + 9] - l.pts[i - 7], l.pts[i + 8] - l.pts[i - 8]), t: String(Math.round(l.level)) });
    }
    built = { base: c, thin, thick, labels, top, low };
    return built;
  }
  // Trail paths in world units, decimated; plus a smoothed copy for lettering.
  const trails = world.trails.map(t => {
    const p = t.points, n = p.length / 3, line = new Path2D(), xs = [];
    for (let i = 0; i < n; i += 3) { const x = p[i * 3], z = p[i * 3 + 2]; i ? line.lineTo(x, z) : line.moveTo(x, z); xs.push(x, z); }
    line.lineTo(p[(n - 1) * 3], p[(n - 1) * 3 + 2]);
    return { t, line, xs, end: [p[(n - 1) * 3], p[(n - 1) * 3 + 2]] };
  });
  return { get ready() { return !!built; }, work(ms) { const t0 = performance.now(); while (performance.now() - t0 < ms) if (!sampleRow()) return; }, get() { return built || build(); }, trails };
}

export function createMapScreen({ world, data, save, items, onRide, onClose, onSpawn }) {
  const canvas = h('canvas', { class: 'map-canvas', tabindex: -1, 'aria-label': 'Trail map. Drag to move, scroll to zoom.' });
  const list = h('div', { class: 'map-list' }), detail = h('div', { class: 'map-detail' });
  const foot = h('div', { class: 'map-foot' });
  const el = h('section', { class: 'map', hidden: true, 'aria-label': 'Trail map' }, canvas,
    h('aside', { class: 'map-side' }, h('header', null, h('h2', null, MAP.name), h('button', { class: 'text-btn', type: 'button', onclick: () => onClose() }, 'Close')), list, detail, foot));
  const view = { x: 0, z: 0, k: 0.2 }; let sel = null, hover = null, st = null, raf = 0, open = false, dpr = 1, W = 1, H = 1, side = 0, pulse = 0;
  const labelCache = new Map(); let hits = [];

  const rows = new Map();
  function fillList() {
    list.replaceChildren(); rows.clear();
    const order = ['green', 'blue', 'black', 'doubleblack'];
    for (const t of world.trails.slice().sort((a, b) => order.indexOf(a.grade) - order.indexOf(b.grade) || b.length - a.length)) {
      const best = save.data.best[t.id];
      const b = h('button', { class: 'map-row', type: 'button', onclick: () => select(t.id, true), onpointerenter: () => { hover = t.id; paint(); }, onpointerleave: () => { hover = null; paint(); }, onfocus: () => select(t.id, false) },
        h('span', { html: gradeMark(t.grade), class: 'cell-mark' }), h('span', { class: 'name' }, t.name), h('span', { class: 'time' }, best ? formatTime(best.time, true) : ''), h('span', { html: best ? medalMark(best.medal) : '', class: 'cell-medal' }));
      rows.set(t.id, b); list.append(b);
    }
  }
  function select(id, focusMap) {
    sel = id; for (const [k, b] of rows) b.classList.toggle('sel', k === id);
    const t = world.trails.find(t => t.id === id); if (!t) { detail.replaceChildren(); return; }
    const jumps = t.features.filter(f => /tabletop|gap|stepdown|stepup|drop/.test(f.type)).length, berms = t.features.filter(f => f.type === 'berm').length;
    const units = save.data.settings.units, pts = t.points, n = pts.length / 3, y0 = pts[1], y1 = pts[(n - 1) * 3 + 1];
    let d = 'M0 0'; for (let i = 0; i <= 80; i++) { const k = Math.round(i / 80 * (n - 1)); d += `L${(i / 80 * 300).toFixed(1)} ${((y0 - pts[k * 3 + 1]) / Math.max(1, y0 - y1) * 56 + 2).toFixed(1)}`; }
    detail.replaceChildren(h('p', { class: 'blurb' }, t.blurb || `${GRADE_NAME[t.grade]} trail.`),
      h('div', { class: 'profile', html: `<svg viewBox="0 0 300 62" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="${d}L300 62L0 62Z"/><path class="line" d="${d}" stroke="${GRADE_COLOR[t.grade]}"/></svg>` }),
      h('p', { class: 'facts' }, `${fmtDist(t.length, units)} long, ${fmtHeight(t.drop, units)} down. ${jumps ? jumps + (jumps === 1 ? ' jump' : ' jumps') : 'No jumps'}, ${berms ? berms + (berms === 1 ? ' berm' : ' berms') : 'no berms'}.`),
      h('button', { class: 'board board-go', type: 'button', onclick: () => onRide(id) }, h('span', null, 'Ride from the top')));
    if (focusMap) fit(t); paint();
  }
  // --- view
  const sx = x => (x - view.x) * view.k + side + (W - side) / 2, sy = z => (z - view.z) * view.k + H / 2;
  function limit() { const kMin = Math.min(H / WORLD_SIZE, (W - side) / WORLD_SIZE) * 0.98; view.k = clamp(view.k, kMin, 2.4); const m = HALF; view.x = clamp(view.x, -m, m); view.z = clamp(view.z, -m, m); }
  function fit(t) { let a = 1e9, b = -1e9, c = 1e9, d = -1e9; const p = t.points; for (let i = 0; i < p.length; i += 30) { a = Math.min(a, p[i]); b = Math.max(b, p[i]); c = Math.min(c, p[i + 2]); d = Math.max(d, p[i + 2]); } goTo((a + b) / 2, (c + d) / 2, Math.min((W - side) * 0.7 / Math.max(80, b - a), H * 0.76 / Math.max(80, d - c))); }
  let anim = null; function goTo(x, z, k) { anim = { x0: view.x, z0: view.z, k0: view.k, x, z, k, t: 0 }; paint(); }
  function size() { const r = canvas.getBoundingClientRect(); dpr = Math.min(2, devicePixelRatio || 1); W = r.width || innerWidth; H = r.height || innerHeight; canvas.width = W * dpr; canvas.height = H * dpr; side = el.querySelector('.map-side').getBoundingClientRect().width || 0; limit(); }

  function paint() { if (open && !raf) raf = requestAnimationFrame(draw); }
  function draw() {
    raf = 0; if (!open) return; const m = data.get(), g = canvas.getContext('2d');
    if (anim) { anim.t = Math.min(1, anim.t + 0.07); const e = 1 - (1 - anim.t) ** 3; view.x = anim.x0 + (anim.x - anim.x0) * e; view.z = anim.z0 + (anim.z - anim.z0) * e; view.k = anim.k0 * (anim.k / anim.k0) ** e; if (anim.t >= 1) anim = null; limit(); paint(); }
    const u = clamp(H / 900, 0.72, 2.2), k = view.k; hits = [];
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#dbe3d6'; g.fillRect(0, 0, W, H);
    g.save(); g.translate(sx(0), sy(0)); g.scale(k, k); g.imageSmoothingQuality = 'high'; g.drawImage(m.base, -HALF, -HALF, WORLD_SIZE, WORLD_SIZE);
    g.lineJoin = 'round'; g.strokeStyle = 'rgba(96,82,58,.30)'; if (k > 0.2) { g.lineWidth = 0.8 * u / k; g.stroke(m.thin); } g.strokeStyle = 'rgba(96,82,58,.52)'; g.lineWidth = 1.15 * u / k; g.stroke(m.thick);
    // lifts
    g.lineCap = 'butt'; for (const l of lifts) { g.strokeStyle = 'rgba(22,36,29,.75)'; g.lineWidth = 2 * u / k; g.beginPath(); g.moveTo(l.a.x, l.a.z); g.lineTo(l.b.x, l.b.z); g.stroke(); g.lineWidth = 7 * u / k; g.setLineDash([1.6 * u / k, 16 * u / k]); g.stroke(); g.setLineDash([]); }
    g.lineCap = 'round'; const focus = hover || sel, w = clamp(3.4 * u * Math.sqrt(k / 0.25), 3 * u, 9 * u);
    const order = data.trails.slice().sort((a, b) => (a.t.id === focus) - (b.t.id === focus));
    for (const { t, line } of order) { const f = t.id === focus; g.strokeStyle = '#fbfdf8'; g.lineWidth = (w + (f ? 8 : 4) * u) / k; g.stroke(line); }
    for (const { t, line } of order) { const f = t.id === focus; g.strokeStyle = GRADE_COLOR[t.grade]; g.lineWidth = (w + (f ? 1.5 * u : 0)) / k; g.stroke(line); if (t.grade === 'doubleblack') { g.strokeStyle = '#fbfdf8'; g.lineWidth = w * 0.26 / k; g.setLineDash([w * 1.6 / k, w * 1.8 / k]); g.stroke(line); g.setLineDash([]); } }
    g.restore();
    // neatline: the sheet has an edge
    g.strokeStyle = INK; g.lineWidth = 1.5 * u; g.strokeRect(sx(-HALF), sy(-HALF), WORLD_SIZE * k, WORLD_SIZE * k);
    if (k > 0.3) { g.font = `500 ${10.5 * u}px "National Park"`; g.textAlign = 'center'; g.textBaseline = 'middle'; for (const l of m.labels) { const x = sx(l.x), y = sy(l.y); if (x < side || x > W || y < 0 || y > H) continue; let a = l.a; if (Math.cos(a) < 0) a += Math.PI; g.save(); g.translate(x, y); g.rotate(a); g.lineWidth = 3.5 * u; g.strokeStyle = 'rgba(214,223,206,.95)'; g.strokeText(l.t, 0, 0); g.fillStyle = 'rgba(84,70,46,.95)'; g.fillText(l.t, 0, 0); g.restore(); } }
    if (k > 0.5) features(g, u, focus);
    const boxes = [];
    for (const tr of order.slice().reverse()) name(g, tr, u, boxes);
    // discoveries: only the ones already found are printed on the map
    for (const o of items) if (save.data.tokens[o.id] && (o.kind === 'view' || k > 0.3)) { const x = sx(o.x), y = sy(o.z); if (o.kind === 'view') { g.fillStyle = INK; g.beginPath(); g.moveTo(x, y - 6 * u); g.lineTo(x + 6 * u, y + 4.5 * u); g.lineTo(x - 6 * u, y + 4.5 * u); g.fill(); if (k > 0.28) text(g, o.name, x + 9 * u, y + 1 * u, 12.5 * u, 600, INK, 'left'); } else { g.fillStyle = '#c98f12'; g.strokeStyle = '#fff'; g.lineWidth = 1.5 * u; g.beginPath(); g.arc(x, y, 4 * u, 0, 7); g.fill(); g.stroke(); } }
    for (const p of places) { const x = sx(p.x), y = sy(p.z); g.fillStyle = INK; g.strokeStyle = '#fbfdf8'; g.lineWidth = 2 * u; g.beginPath(); g.rect(x - 5 * u, y - 5 * u, 10 * u, 10 * u); g.stroke(); g.fill(); if (p.side) text(g, p.name, x + p.side * 10 * u, y, 15 * u, 700, INK, p.side > 0 ? 'left' : 'right'); else text(g, p.name, x, y - 24 * u, 15 * u, 700, INK, 'center'); }
    // trailheads last: they are the buttons
    const used = [];
    for (const { t } of data.trails) { let x = sx(t.start.x), y = sy(t.start.z); const r = 11 * u; let n = 0; while (used.some(q => Math.hypot(q[0] - x, q[1] - y) < r * 2.3) && n++ < 8) x += r * 2.4; used.push([x, y]); g.save(); g.shadowColor = 'rgba(22,36,29,.35)'; g.shadowBlur = 0; g.shadowOffsetY = 1.5 * u; g.restore(); drawGradeMark(g, t.grade, x, y, t.id === focus ? r * 1.25 : r); hits.push({ id: t.id, x, y, r: r * 1.8 }); }
    if (st) me(g, u); compass(g, u, k);
    if (open && st) { pulse += 0.05; }
  }
  function text(g, t, x, y, px, wt, col, align) { g.font = `${wt} ${px}px "National Park"`; g.textAlign = align; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = px * 0.3; g.strokeStyle = 'rgba(238,243,234,.96)'; g.strokeText(t, x, y); g.fillStyle = col; g.fillText(t, x, y); }
  function features(g, u, focus) {
    const q = {};
    for (const { t } of data.trails) for (const f of t.features) {
      if (f.type === 'berm' || f.type === 'roller') continue; world.trailPoint(t.id, (f.s0 + f.s1) / 2, q); const x = sx(q.x), y = sy(q.z); if (x < side - 20 || x > W + 20 || y < -20 || y > H + 20) continue;
      g.save(); g.translate(x, y); g.rotate(Math.atan2(q.tz, q.tx)); g.strokeStyle = '#fbfdf8'; g.lineWidth = 2 * u; const L = Math.max(4 * u, (f.s1 - f.s0) * view.k / 2);
      if (/tabletop|gap|step|drop/.test(f.type)) { g.beginPath(); g.moveTo(-L, 3 * u); g.lineTo(-L * 0.4, -3 * u); if (f.type !== 'gap') g.lineTo(L * 0.4, -3 * u); else g.moveTo(L * 0.4, -3 * u); g.lineTo(L, 3 * u); g.stroke(); }
      g.restore(); if (view.k > 1.1 && t.id === focus) text(g, f.label || f.type, x + 12 * u, y, 11.5 * u, 500, INK, 'left');
    }
  }
  /** Is any trail line within r pixels of this point? Uses the decimated paths, so it is cheap enough per label. */
  function inkAt(x, y, r) { for (const t of data.trails) for (let i = 0; i < t.xs.length; i += 4) if (Math.abs(sx(t.xs[i]) - x) < r && Math.abs(sy(t.xs[i + 1]) - y) < r) return true; return false; }
  // Letters set one by one along a smoothed copy of the trail, on the straightest free stretch.
  function name(g, tr, u, boxes) {
    const px = (tr.t.id === (hover || sel) ? 17 : 15) * u; g.font = `700 ${px}px "National Park"`;
    const zq = Math.round(Math.log2(view.k) * 6), key = `${tr.t.id}/${zq}/${Math.round(px)}`; let L = labelCache.get(key);
    const adv = [...tr.t.name].map(c => g.measureText(c).width + px * 0.045), total = adv.reduce((a, b) => a + b, 0);
    if (!L) {
      const k = 2 ** (zq / 6), xs = tr.xs, n = xs.length / 2, r = Math.max(2, Math.round(total / k / 3 * 0.22)), sm = [];
      for (let i = 0; i < n; i++) { let a = 0, b = 0, c = 0; for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) { a += xs[j * 2]; b += xs[j * 2 + 1]; c++; } sm.push(a / c, b / c); }
      const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(sm[i * 2] - sm[i * 2 - 2], sm[i * 2 + 1] - sm[i * 2 - 1]));
      labelCache.set(key, L = { sm, cum, n, spot: null });
    }
    const len = total / view.k, end = L.cum[L.n - 1]; if (len > end * 0.92) return;
    const P = d => { let lo = 0, hi = L.n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; L.cum[m] <= d ? lo = m : hi = m; } const t = (d - L.cum[lo]) / Math.max(1e-6, L.cum[hi] - L.cum[lo]); return [L.sm[lo * 2] + (L.sm[hi * 2] - L.sm[lo * 2]) * t, L.sm[lo * 2 + 1] + (L.sm[hi * 2 + 1] - L.sm[lo * 2 + 1]) * t]; };
    let best = null;
    for (let i = 1; i < 26; i++) {
      const d = i / 26 * (end - len); let bend = 0, pa = null; const sc = [];
      for (let j = 0; j <= 6; j++) { const a = P(d + len * j / 6), b = P(Math.min(end, d + len * j / 6 + 4)), an = Math.atan2(b[1] - a[1], b[0] - a[0]); if (pa !== null) bend += Math.abs(Math.atan2(Math.sin(an - pa), Math.cos(an - pa))); pa = an; sc.push([sx(a[0]), sy(a[1])]); }
      const off = sc.some(p => p[0] < side + 10 || p[0] > W - 10 || p[1] < 10 || p[1] > H - 10), clash = sc.some(p => boxes.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < px * 1.9));
      const steep = Math.abs(sc[6][1] - sc[0][1]) / total;                     // sideways names read more easily
      const cost = bend * 1.1 + steep * 0.35 + (off ? 6 : 0) + (clash ? 20 : 0) + Math.abs(i / 26 - 0.42) * 0.7; if (!best || cost < best.cost) best = { cost, d, sc, bend };
    }
    if (!best) return;
    // Nothing straight enough to follow: set the name level, beside a bend that has room.
    if (best.bend > 1.5 || best.cost > 15) {
      const c = tr.t.grade === 'green' ? '#1c6a36' : tr.t.grade === 'blue' ? '#154b90' : INK; let spot = null;
      for (let i = 2; i < 24 && !spot; i++) for (const sd of [1, -1]) { const a = P(i / 26 * end), x = sx(a[0]) + sd * (px * 0.8 + 6 * u), y = sy(a[1]), pts = [0, 0.25, 0.5, 0.75, 1].map(k => [x + sd * total * k, y]);
        if (pts.some(p => p[0] < side + 10 || p[0] > W - 60 || p[1] < 12 || p[1] > H - 12) || pts.some(p => boxes.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < px * 1.5)) || pts.slice(1).some(p => inkAt(p[0], p[1], 9 * u))) continue; spot = { x, y, sd, pts }; break; }
      if (!spot) return; boxes.push(...spot.pts); text(g, tr.t.name, spot.x, spot.y, px, 700, c, spot.sd > 0 ? 'left' : 'right'); return;
    }
    boxes.push(...best.sc);
    const flip = best.sc[6][0] < best.sc[0][0]; let c = 0; const side1 = px * 0.95;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    for (const pass of [0, 1]) { c = 0; [...tr.t.name].forEach((ch, i) => {
      const at = (c + adv[i] / 2) / view.k; c += adv[i]; const d = best.d + (flip ? len - at : at), a = P(Math.max(0, d - 3)), b = P(Math.min(end, d + 3)), an = Math.atan2(b[1] - a[1], b[0] - a[0]) + (flip ? Math.PI : 0), p = P(d);
      g.save(); g.translate(sx(p[0]), sy(p[1])); g.rotate(an); if (pass === 0) { g.lineWidth = px * 0.34; g.strokeStyle = 'rgba(243,247,239,.97)'; g.strokeText(ch, 0, -side1); } else { g.fillStyle = tr.t.grade === 'green' ? '#1c6a36' : tr.t.grade === 'blue' ? '#154b90' : INK; g.fillText(ch, 0, -side1); } g.restore(); }); }
  }
  function me(g, u) {
    const x = sx(st.pos.x), y = sy(st.pos.z), q = st.quat, hd = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    g.save(); g.translate(x, y); g.rotate(-hd); g.beginPath(); g.moveTo(0, 17 * u); g.lineTo(10 * u, -9 * u); g.lineTo(0, -4 * u); g.lineTo(-10 * u, -9 * u); g.closePath(); g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = 5 * u; g.stroke(); g.fillStyle = '#f4b81c'; g.fill(); g.restore();
    text(g, 'You', x + 15 * u, y - 14 * u, 14 * u, 700, INK, 'left');
  }
  function compass(g, u, k) {
    const metric = save.data.settings.units !== 'mph', nice = metric ? [100, 200, 500, 1000] : [152.4, 304.8, 804.7, 1609.3], names = metric ? ['100 m', '200 m', '500 m', '1 km'] : ['500 ft', '1000 ft', '½ mile', '1 mile'];
    let i = nice.findIndex(v => v * k > 80 * u); if (i < 0) i = 3; const w = nice[i] * k, x = W - 26 * u - w, y = H - 26 * u;
    g.strokeStyle = INK; g.lineWidth = 2 * u; g.lineCap = 'butt'; g.beginPath(); g.moveTo(x, y - 5 * u); g.lineTo(x, y); g.lineTo(x + w, y); g.lineTo(x + w, y - 5 * u); g.stroke(); text(g, names[i], x + w / 2, y - 11 * u, 12.5 * u, 600, INK, 'center');
    const cx = W - 34 * u, cy = 44 * u; g.fillStyle = INK; g.beginPath(); g.moveTo(cx, cy - 20 * u); g.lineTo(cx + 7 * u, cy + 8 * u); g.lineTo(cx, cy + 3 * u); g.lineTo(cx - 7 * u, cy + 8 * u); g.fill(); text(g, 'N', cx, cy + 18 * u, 14 * u, 700, INK, 'center');
  }

  // Lifts and named places, from structures when the world has them
  const lifts = [], places = [];
  if (world.lifts?.length) for (const l of world.lifts) lifts.push({ a: { x: l.x0, z: l.z0 }, b: { x: l.x1, z: l.z1 } });
  else { const s = (world.structures || []).filter(o => /station/i.test(o.type)).sort((a, b) => a.y - b.y); if (s.length > 1) lifts.push({ a: s[0], b: s[s.length - 1] }); }
  const PLACE = { summit: ['Summit', 0], shelf: ['The Shelf', -1], wash: ['The Wash', -1], upper: ['Upper bench', -1], mid: ['Mid station', 1], yard: ['The Yard', -1], park: ['Jump park', 1], village: ['Village', 1] };
  for (const o of world.hubs || world.spawns.filter(o => /village|summit/i.test(o.name))) { const n = PLACE[o.name.toLowerCase()] || [o.name[0].toUpperCase() + o.name.slice(1), 1]; places.push({ name: n[0], x: o.x, z: o.z, side: n[1], r: o.r || 0 }); }

  // --- pointers
  const ptr = new Map(); let moved = 0, pinch = 0;
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture?.(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; anim = null; pinch = 0; });
  canvas.addEventListener('pointermove', e => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, p = ptr.get(e.pointerId);
    if (!p) { const hit = hits.find(o => Math.hypot(o.x - x, o.y - y) < o.r)?.id || null; if (hit !== hover) { hover = hit; canvas.style.cursor = hit ? 'pointer' : ''; paint(); } return; }
    if (ptr.size === 1) { view.x -= (e.clientX - p[0]) / view.k; view.z -= (e.clientY - p[1]) / view.k; moved += Math.abs(e.clientX - p[0]) + Math.abs(e.clientY - p[1]); }
    p[0] = e.clientX; p[1] = e.clientY;
    if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch); pinch = d; moved = 99; }
    limit(); paint();
  });
  const up = e => { if (!ptr.delete(e.pointerId)) return; pinch = 0; if (moved < 8 && e.type === 'pointerup') { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, hit = hits.find(o => Math.hypot(o.x - x, o.y - y) < o.r) || lineHit(x, y); if (hit) { if (hit.id === sel && hit.r) onRide(hit.id); else select(hit.id, false); } } };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  function lineHit(x, y) { const wx = (x - side - (W - side) / 2) / view.k + view.x, wz = (y - H / 2) / view.k + view.z, n = world.nearestTrail(wx, wz); return n && Math.abs(n.d) * view.k < 14 ? { id: n.id } : null; }
  function zoom(x, y, f) { const bx = view.x + (x - side - (W - side) / 2) / view.k, bz = view.z + (y - H / 2) / view.k; view.k *= f; limit(); view.x = bx - (x - side - (W - side) / 2) / view.k; view.z = bz - (y - H / 2) / view.k; limit(); paint(); }
  canvas.addEventListener('wheel', e => { e.preventDefault(); anim = null; zoom(e.clientX, e.clientY, Math.exp(-clamp(e.deltaY, -240, 240) * 0.0022)); }, { passive: false });
  addEventListener('resize', () => { if (open) { size(); paint(); } });

  return {
    el, select,
    open(state, id, first) {
      open = true; st = first ? null : state; el.hidden = false; fillList(); setText(foot, `${Object.keys(save.data.tokens).length} of ${items.length} tokens and viewpoints found`);
      size(); if (first || !view.set) { view.x = 0; view.z = 0; view.k = 0; limit(); view.set = 1; } if (!first && state) { view.x = 0; view.z = 0; view.k = 0; limit(); }
      select(id || world.trails[0].id, false); (rows.get(id || world.trails[0].id) || canvas).focus({ preventScroll: true }); paint();
      document.fonts?.load?.('700 15px "National Park"').then(paint);
    },
    close() { open = false; el.hidden = true; },
  };
}
