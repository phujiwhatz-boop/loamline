// Marching squares, with the loose segments joined into polylines so they can be labelled and stroked cleanly.
/** grid is row-major w*h. Returns [{level, index, pts:Float32Array[x,y,...] in grid units, closed}]. */
export function contourLines(grid, w, h, interval, min = -Infinity) {
  let lo = Infinity, hi = -Infinity; for (const v of grid) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const out = [], first = Math.max(Math.ceil(lo / interval), Math.ceil(min / interval)), last = Math.floor(hi / interval), E = w * h;
  const seg = new Map(); // level index -> flat list of edge id pairs
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x, a = grid[i], b = grid[i + 1], c = grid[i + w + 1], d = grid[i + w];
    const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
    for (let k = Math.max(first, Math.ceil(mn / interval)), ke = Math.min(last, Math.floor(mx / interval)); k <= ke; k++) {
      const L = k * interval + 1e-4, code = (a > L ? 1 : 0) | (b > L ? 2 : 0) | (c > L ? 4 : 0) | (d > L ? 8 : 0); if (code === 0 || code === 15) continue;
      const T = i, R = E + i + 1, B = i + w, Lf = E + i;       // horizontal edges 0..E, vertical edges E..2E
      let l = seg.get(k); if (!l) seg.set(k, l = []);
      switch (code) {
        case 1: case 14: l.push(Lf, T); break; case 2: case 13: l.push(T, R); break; case 3: case 12: l.push(Lf, R); break;
        case 4: case 11: l.push(R, B); break; case 6: case 9: l.push(T, B); break; case 7: case 8: l.push(Lf, B); break;
        case 5: l.push(Lf, T, R, B); break; case 10: l.push(T, R, Lf, B); break;
      }
    }
  }
  for (const [k, l] of seg) {
    const L = k * interval + 1e-4, link = new Map();
    for (let i = 0; i < l.length; i += 2) { for (const [p, q] of [[l[i], l[i + 1]], [l[i + 1], l[i]]]) { const e = link.get(p); if (e) e.push(q); else link.set(p, [q]); } }
    const pt = e => { if (e < E) { const a = grid[e], b = grid[e + 1]; return [e % w + (L - a) / (b - a), Math.floor(e / w)]; } const i = e - E, a = grid[i], b = grid[i + w]; return [i % w, Math.floor(i / w) + (L - a) / (b - a)]; };
    const walk = (start) => { const ids = [start]; let cur = start; for (;;) { const n = link.get(cur); if (!n || !n.length) break; const nx = n.pop(), back = link.get(nx), j = back.indexOf(cur); if (j >= 0) back.splice(j, 1); ids.push(nx); cur = nx; if (cur === start) break; } return ids; };
    const emit = ids => { if (ids.length < 2) return; const pts = new Float32Array(ids.length * 2); ids.forEach((e, i) => { const p = pt(e); pts[i * 2] = p[0]; pts[i * 2 + 1] = p[1]; }); out.push({ level: k * interval, index: k, pts, closed: ids[0] === ids[ids.length - 1] }); };
    for (const [e, n] of link) if (n.length === 1) emit(walk(e));
    for (const [e, n] of link) if (n.length) emit(walk(e));
  }
  return out;
}
