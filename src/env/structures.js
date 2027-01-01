// Built things: models for world.structures, plank decking laid along wooden trail sections, printed signs, turning chairlifts, village dressing.
import * as THREE from 'three';
import { loadGLB, loadTexture } from '../core/assets.js';
import { hash2, clamp } from '../core/rng.js';
import { MAP } from '../maps/current.js';

const GRADE = { green: '#3f8f4a', blue: '#2f69ad', black: '#17181a', doubleblack: '#17181a' };
const INK = '#efe6d2', PANEL = '#26221d', RUST = '#a5401f';
const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), E = new THREE.Euler();

/** Static instances of one model, culled by distance in coarse steps. */
class Lot {
  constructor(parent, geos, mats, list, range, cast = 1) {
    this.list = list; this.range = range; this.meshes = geos.map((g, i) => { const m = new THREE.InstancedMesh(g, mats[i], Math.max(1, list.length)); m.castShadow = cast > 0 && i === 0; m.receiveShadow = true; m.frustumCulled = false; m.count = 0; m.visible = false; m.name = 'env:struct'; parent.add(m); return m; });
  }
  update(c) {
    let n = 0; const r2 = this.range * this.range;
    for (const it of this.list) { const dx = it.x - c.x, dz = it.z - c.z; if (dx * dx + dz * dz > r2) continue; for (const m of this.meshes) it.m.toArray(m.instanceMatrix.array, n * 16); n++; }
    for (const m of this.meshes) { m.count = n; m.visible = n > 0; if (n) m.instanceMatrix.needsUpdate = true; }
  }
}
const place = (x, y, z, h, sx = 1, sy = sx, sz = sx, pitch = 0, roll = 0) => ({ x, z, m: new THREE.Matrix4().compose(V.set(x, y, z), Q.setFromEuler(E.set(pitch, h, roll, 'YXZ')), S.set(sx, sy, sz)) });
/** A board standing on edge, running along heading h at slope sl, its face to side k. */
const board = (x, y, z, h, len, sl, k) => ({ x, z, m: new THREE.Matrix4().compose(V.set(x, y, z), Q.setFromEuler(E.set(Math.PI / 2 * k, h - Math.PI / 2, sl, 'YZX')), S.set(len, 1, 1)) });

export async function createStructures({ scene, world, L, quality }) {
  const [glb, c, n, r] = await Promise.all([loadGLB('env_structures.glb'), ...[['trim_c.webp', true], ['trim_n.webp'], ['trim_r.webp']].map(([f, srgb]) => loadTexture('env_tex/' + f, { srgb, aniso: 8 }).then(t => { t.flipY = false; return t; }))]);
  const geo = {}; glb.scene.traverse(o => { if (o.isMesh) geo[o.name] = o.geometry; });
  const std = p => { const m = L.standard(new THREE.MeshStandardMaterial(p), {}); if (m.envBase) m.onBeforeCompile = m.envBase; return m; };
  const trim = std({ map: c, normalMap: n, normalScale: new THREE.Vector2(0.9, -0.9), roughnessMap: r, metalnessMap: r, roughness: 1, metalness: 1, vertexColors: true });
  const glass = std({ color: 0x0c0f12, roughness: 0.08, metalness: 0, envMapIntensity: 1.6, emissive: 0xff9a45, emissiveIntensity: 0.07 });
  const root = new THREE.Group(); root.name = 'structures'; scene.add(root); const lots = [], H = world.heightAt;
  const lot = (names, list, range, cast) => { if (list.length) lots.push(new Lot(root, names.map(k => geo[k]), names.map(k => k.endsWith('_glass') ? glass : trim), list, range, cast)); };
  const by = {}; for (const s of world.structures ?? []) (by[s.type] ??= []).push(s); const all = (...t) => t.flatMap(k => by[k] ?? []);

  // ---------------------------------------------------------------- printed faces: one canvas atlas, one draw
  const AW = 2048, AH = 2048, cv = Object.assign(document.createElement('canvas'), { width: AW, height: AH }), g = cv.getContext('2d'); g.fillStyle = PANEL; g.fillRect(0, 0, AW, AH);
  try { await document.fonts.load('700 60px "National Park"'); } catch { /* falls back to the system face */ }
  const FONT = '"National Park","Avenir Next Condensed","Roboto Condensed","Arial Narrow",sans-serif';
  const badge = (grade, x, y, s) => {                                  // standard North American trail symbols
    g.save(); g.translate(x, y); g.lineWidth = s * 0.10; g.strokeStyle = INK; g.fillStyle = GRADE[grade] ?? '#555'; const dia = o => { g.beginPath(); g.moveTo(o, -s * 0.52); g.lineTo(o + s * 0.40, 0); g.lineTo(o, s * 0.52); g.lineTo(o - s * 0.40, 0); g.closePath(); g.stroke(); g.fill(); };
    if (grade === 'green') { g.beginPath(); g.arc(0, 0, s * 0.42, 0, 7); g.stroke(); g.fill(); } else if (grade === 'blue') { g.beginPath(); g.rect(-s * 0.38, -s * 0.38, s * 0.76, s * 0.76); g.stroke(); g.fill(); } else if (grade === 'doubleblack') { dia(-s * 0.30); dia(s * 0.30); } else dia(0); g.restore();
  };
  const wear = (x, y, w, h, seed) => { g.save(); g.globalAlpha = 0.10; for (let i = 0; i < 90; i++) { const a = hash2(i, seed, 1), b = hash2(i, seed, 2), q = hash2(i, seed, 3); g.fillStyle = q > 0.5 ? '#000' : '#cbb48c'; g.fillRect(x + a * w, y + b * h, 2 + q * 60, 1 + q * 2); } g.restore(); };
  const fit = (t, px, max, weight = 700) => { do { g.font = `${weight} ${px}px ${FONT}`; px -= 2; } while (g.measureText(t).width > max && px > 10); };
  const cells = new Map(); let cy = 0;
  const trailCell = s => { const k = 't' + s.trailId; if (cells.has(k)) return cells.get(k); const K = 0.664, X0 = (cells.size % 3) * 682, Y0 = cy; if (cells.size % 3 === 2) cy += 138; const w = 1024, h = 196, x = 0, y = 0; g.save(); g.translate(X0, Y0); g.scale(K, K);
    g.fillStyle = PANEL; g.fillRect(x, y, w, h); g.fillStyle = GRADE[s.grade]; g.fillRect(x, y + h - 22, w, 22); g.strokeStyle = INK; g.lineWidth = 5; g.strokeRect(x + 9, y + 9, w - 18, h - 18); badge(s.grade, x + 112, y + h * 0.48, 108); g.fillStyle = INK; g.textAlign = 'left'; g.textBaseline = 'middle'; fit(s.name.toUpperCase(), 104, w - 260); g.fillText(s.name.toUpperCase(), x + 208, y + h * 0.5); wear(x, y, w, h, s.trailId); g.restore(); const c = [X0, Y0, w * K, h * K]; cells.set(k, c); return c; };
  const starts = all('trail_sign', 'start_gate', 'sign').filter(s => s.name); starts.forEach(trailCell); if (cells.size % 3) cy += 138;
  const fcell = new Map(); let fx = 0; const featureCell = s => { const label = (s.label ?? 'gap').toUpperCase(), k = label + s.grade; if (fcell.has(k)) return fcell.get(k); if (fx + 200 > AW) { fx = 0; cy += 200; } const x = fx, y = cy, w = 196, h = 196; fx += 200;
    g.fillStyle = '#d8a02a'; g.fillRect(x, y, w, h); g.strokeStyle = '#1b1917'; g.lineWidth = 6; g.strokeRect(x + 8, y + 8, w - 16, h - 16); g.fillStyle = '#1b1917'; const gap = /GAP|DOUBLE|CANYON|HIP|STEP/.test(label);
    // side-on takeoff and landing, the way real features are flagged
    g.beginPath(); if (gap) { g.moveTo(24, 122); g.quadraticCurveTo(62, 118, 78, 66); g.lineTo(78, 122); g.closePath(); g.moveTo(118, 122); g.lineTo(118, 74); g.quadraticCurveTo(146, 112, 174, 122); g.closePath(); } else { g.moveTo(24, 70); g.lineTo(104, 70); g.lineTo(104, 104); g.quadraticCurveTo(140, 118, 174, 122); g.lineTo(24, 122); g.closePath(); }
    g.save(); g.translate(x, y); g.fill(); g.setLineDash([8, 7]); g.lineWidth = 5; g.beginPath(); g.moveTo(80, 58); g.quadraticCurveTo(112, 22, 150, 88); g.stroke(); g.restore(); g.textAlign = 'center'; g.textBaseline = 'middle'; fit(label, 40, 164); g.fillText(label, x + 98, y + 154); const c = [x, y, w, h]; fcell.set(k, c); return c; };
  all('feature_sign').forEach(featureCell); if (fx) { cy += 200; fx = 0; }
  // trail map: contours and every line in its grade colour
  const mapCell = [0, cy, 1024, 768]; {
    const [mx, my, mw, mh] = mapCell, ex = 1500 * MAP.size / 4096, hz = (world.hubs ?? []).map(h => h.z), ez0 = Math.min(-1500, ...hz) - 180, ez1 = Math.max(1650, ...hz) + 180, lim = MAP.size / 2 - 48, sx = x => mx + mw * (0.5 + x / ex * 0.5 * 0.62), sz = z => my + 96 + (mh - 130) * (z - ez0) / (ez1 - ez0);
    g.save(); g.beginPath(); g.rect(mx, my, mw, mh); g.clip(); g.fillStyle = '#e7dfc9'; g.fillRect(mx, my, mw, mh); const st = 8;
    for (let py = my + 90; py < my + mh; py += st) for (let px = mx; px < mx + mw; px += st) { const wx = ((px - mx) / mw - 0.5) / 0.31 * ex, wz = ez0 + (py - my - 96) / (mh - 130) * (ez1 - ez0), h = (world.groundAt ?? H)(clamp(wx, -lim, lim), clamp(wz, -lim, lim)), h2 = (world.groundAt ?? H)(clamp(wx + 40, -lim, lim), clamp(wz + 25, -lim, lim)); g.fillStyle = `rgb(${[202, 208, 178].map(v => Math.round(clamp(v + (h - h2) * 1.7, 120, 246))).join()})`; g.fillRect(px, py, st, st); if (Math.floor(h / 50) !== Math.floor(h2 / 50)) { g.fillStyle = 'rgba(120,98,60,.30)'; g.fillRect(px, py, st, 2); } }
    if (world.lake) { g.fillStyle = '#7ea6b4'; g.beginPath(); g.ellipse(sx(world.lake.x), sz(world.lake.z), world.lake.rx / ex * mw * 0.31, world.lake.rz / (ez1 - ez0) * (mh - 130), 0, 0, 7); g.fill(); }
    for (const l of world.lifts ?? []) { g.strokeStyle = '#3a3430'; g.lineWidth = 2; g.setLineDash([3, 6]); g.beginPath(); g.moveTo(sx(l.x0), sz(l.z0)); g.lineTo(sx(l.x1), sz(l.z1)); g.stroke(); g.setLineDash([]); }
    for (const t of world.trails) for (const [w, col] of [[8, '#f6f0df'], [4.5, GRADE[t.grade]]]) { g.strokeStyle = col; g.lineWidth = w; g.lineJoin = 'round'; g.beginPath(); for (let i = 0; i < t.points.length; i += 24) g.lineTo(sx(t.points[i]), sz(t.points[i + 2])); g.stroke(); }
    g.fillStyle = PANEL; g.fillRect(mx, my, mw, 84); g.fillStyle = INK; g.textAlign = 'left'; g.textBaseline = 'middle'; g.font = `700 58px ${FONT}`; g.fillText(`${MAP.name.toUpperCase()} BIKE PARK`, mx + 30, my + 44);
    world.trails.forEach((t, i) => { const y = my + 128 + i * 46; badge(t.grade, mx + 44, y, 30); g.fillStyle = PANEL; g.font = `700 29px ${FONT}`; g.fillText(t.name, mx + 78, y); }); g.restore();
  }
  const banner = [1024, cy, 1024, 150]; g.fillStyle = RUST; g.fillRect(...banner); g.fillStyle = INK; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `700 112px ${FONT}`; g.fillText('LOAMLINE', 1536, cy + 80);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.anisotropy = 8; const printed = std({ map: tex, roughness: 0.62 }), faces = [];
  const face = (cell, w, h, m, z) => { const p = new THREE.PlaneGeometry(w, h).translate(...z), u = p.attributes.uv; for (let i = 0; i < 4; i++) u.setXY(i, (cell[0] + u.getX(i) * cell[2]) / AW, (cell[1] + (1 - u.getY(i)) * cell[3]) / AH); faces.push(p.applyMatrix4(m)); };

  // ---------------------------------------------------------------- start gates, signs, map boards
  lot(['start_gate'], all('start_gate', 'gate').map(s => { const k = ((s.width ?? 3.6) + 1.2) / 4.9, it = place(s.x, s.y, s.z, s.heading, k, 1, 1); if (s.name) face(trailCell(s), 3.0, 0.52, place(s.x, s.y, s.z, s.heading + Math.PI).m, [0, 2.86, 0.08]); return it; }), 700);
  lot(['sign'], all('trail_sign', 'sign').map(s => { const it = place(s.x, H(s.x, s.z), s.z, s.heading); if (s.name) face(trailCell(s), 1.06, 0.375, it.m, [0, 1.548, 0.032]); return it; }), 260);
  lot(['feature'], all('feature_sign').map(s => { const it = place(s.x, H(s.x, s.z), s.z, s.heading); face(featureCell(s), 0.39, 0.39, it.m, [0, 1.18, 0.022]); return it; }), 170);
  lot(['trail_map'], all('trail_map').map(s => { const it = place(s.x, s.y, s.z, s.heading); face(mapCell, 1.72, 1.29, it.m, [0, 1.6, 0.026]); return it; }), 420);
  // finish arch over the village run-in, banner both sides
  const vil = world.hubs?.find(h => h.name === 'village') ?? world.hubs?.at(-1) ?? { x: 0, z: 0 }, vy = H(vil.x, vil.z);
  if (world.trails.length) { const T = world.trails.reduce((a, b) => { const e = t => Math.hypot(t.points.at(-3) - vil.x, t.points.at(-1) - vil.z); return e(b) < e(a) ? b : a; }), p = T.points, k = p.length - 3 * 7, x = p[k], z = p[k + 2], h = Math.atan2(p[k + 6] - x, p[k + 8] - z), it = place(x, H(x, z), z, h); lot(['arch'], [it], 900); face(banner, 6.3, 0.92, it.m, [0, 4.02, 0.05]); face(banner, 6.3, 0.92, place(x, H(x, z), z, h + Math.PI).m, [0, 4.02, 0.05]); }

  // ---------------------------------------------------------------- buildings
  const kinds = { cabin_a: [], cabin_b: [], lodge: [], hut: [] }; let bigDone = false;
  all('cabin', 'lodge', 'hut').forEach((s, i) => { const big = s.type === 'lodge' || (!bigDone && (s.scale ?? 1) >= 1.35), k = big ? 'lodge' : s.role || s.type === 'hut' ? 'hut' : i & 1 ? 'cabin_b' : 'cabin_a'; if (big) bigDone = true; const sc = big ? 1 : k === 'hut' ? 1 : clamp(s.scale ?? 1, 0.9, 1.15);
    let y = 1e9; for (const [a, b] of [[-3, -3], [3, -3], [3, 3], [-3, 3]]) y = Math.min(y, H(s.x + a, s.z + b)); kinds[k].push(place(s.x, Math.max(y, s.y - 0.45), s.z, s.heading, sc)); });
  for (const k in kinds) lot([k, k + '_glass'], kinds[k], 1500);

  // ---------------------------------------------------------------- lifts: towers, terminals, cables, moving chairs
  lot(['lift_tower'], all('lift_tower', 'tower').map(s => place(s.x, s.y, s.z, s.heading, 1, (s.height ?? 12) / 12, 1)), 1700); lot(['lift_station'], all('lift_station', 'station').map(s => place(s.x, s.y, s.z, s.heading)), 1500);
  const loops = []; const cableMat = std({ color: 0x15171a, roughness: 0.6, metalness: 0.4 });
  for (const l of world.lifts ?? []) {
    const dx = l.x1 - l.x0, dz = l.z1 - l.z0, len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len, pts = [{ t: 0, x: l.x0, y: H(l.x0, l.z0) + 3.9, z: l.z0 }];
    for (const s of all('lift_tower', 'tower')) { const t = (s.x - l.x0) * ux + (s.z - l.z0) * uz, off = Math.abs((s.x - l.x0) * uz - (s.z - l.z0) * ux); if (off < 3 && t > 5 && t < len - 5) pts.push({ t, x: s.x, y: s.y + 11.66 * (s.height ?? 12) / 12, z: s.z }); }
    pts.push({ t: len, x: l.x1, y: H(l.x1, l.z1) + 3.9, z: l.z1 }); pts.sort((a, b) => a.t - b.t);
    const path = []; for (let i = 0; i + 1 < pts.length; i++) { const a = pts[i], b = pts[i + 1], sp = b.t - a.t, k = Math.max(2, Math.ceil(sp / 9)), sag = sp * sp * 0.00042; for (let j = i ? 1 : 0; j <= k; j++) { const f = j / k; path.push(new THREE.Vector3(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f - 4 * sag * f * (1 - f), a.z + (b.z - a.z) * f)); } }
    for (const side of [-1, 1]) { const P = path.map((p, i) => { const e = Math.min(i, path.length - 1 - i), o = side * (e < 1 ? 2.25 : 2.3); return new THREE.Vector3(p.x + uz * o, p.y, p.z - ux * o); }); const m = new THREE.Mesh(cable(P, 0.032), cableMat); m.name = 'env:cable'; m.castShadow = false; root.add(m); loops.push({ P, side, h: Math.atan2(ux, uz) + (side > 0 ? 0 : Math.PI) }); }
  }
  for (const l of loops) { l.L = [0]; for (let i = 1; i < l.P.length; i++) l.L.push(l.L[i - 1] + l.P[i].distanceTo(l.P[i - 1])); l.len = l.L.at(-1); l.n = Math.floor(l.len / 42); }
  const maxChair = Math.min(90, loops.reduce((a, l) => a + l.n, 0)), chairs = new THREE.InstancedMesh(geo.chair, trim, Math.max(1, maxChair)); chairs.frustumCulled = false; chairs.castShadow = true; chairs.count = 0; chairs.name = 'env:chairs'; root.add(chairs);

  // ---------------------------------------------------------------- decking on ladder bridges, drops, wallrides
  const planks = [], beams = [], posts = [], o = {};
  const deck = (id, s0, s1, w) => {
    const T = world.trails[id]; if (!T) return; const step = 0.205; s0 = Math.max(1, s0); s1 = Math.min(T.points.length / 3 - 2, s1); let side = -1;
    for (let s = s0, i = 0; s < s1; s += step, i++) { world.trailPoint(id, s, o); const h = Math.atan2(o.tx, o.tz), y = H(o.x, o.z), j = hash2(i, id, 5), ww = (w ?? o.width) + 0.16 + 0.12 * j; const q = ww * 0.42, cx = Math.cos(h) * q, cz = -Math.sin(h) * q, yl = H(o.x + cx, o.z + cz), yr = H(o.x - cx, o.z - cz);      // boards follow the cross-slope of banked decks
      planks.push(place(o.x, Math.max(y, (yl + yr) / 2) + 0.012, o.z, h + (j - 0.5) * 0.05, ww, 1, 1 - 0.06 * j, -Math.asin(clamp(o.ty, -0.9, 0.9)), Math.abs(yl - yr) < q ? Math.atan2(yl - yr, 2 * q) : 0)); }
    for (let s = s0; s < s1; s += 1.5) { world.trailPoint(id, Math.min(s + 0.75, s1), o); const h = Math.atan2(o.tx, o.tz), pitch = -Math.asin(clamp(o.ty, -0.9, 0.9)), hw = (w ?? o.width) / 2 - 0.12, y = H(o.x, o.z); side = -side;
      for (const k of [-1, 1]) { const x = o.x + Math.cos(h) * hw * k, z = o.z - Math.sin(h) * hw * k; beams.push(place(x, y - 0.045, z, h, 1, 1, 1.56, pitch)); const gy = H(o.x + Math.cos(h) * (hw + 1.2) * k, o.z - Math.sin(h) * (hw + 1.2) * k), tall = Math.max(0.5, y - gy + 0.6); if ((s - s0) % 3 < 1.5) posts.push(place(x + Math.cos(h) * 0.08 * k, y - 0.1, z - Math.sin(h) * 0.08 * k, h, 1, tall, 1)); } }
  };
  for (const s of all('bridge', 'ladder_drop')) { const nt = world.nearestTrail(s.x, s.z); if (nt) deck(s.trailId ?? nt.id, nt.s - s.length / 2, nt.s + s.length / 2, s.width); }
  // Raised woodwork: decked on top, boarded down the sides where it stands solid, left open on legs where it is a trestle.
  const logs = [], rootsL = [];
  for (const s of all('woodwork')) { const T = world.trails[s.trailId]; if (!T) continue; deck(s.trailId, s.s0, s.s1, T.half[Math.round((s.s0 + s.s1) / 2)] * 2 + 0.36);
    for (let q = s.s0 + 0.75; q < s.s1; q += 1.5) { const len = Math.min(1.5, s.s1 - q + 0.75); world.trailPoint(s.trailId, q, o); const h = Math.atan2(o.tx, o.tz), i = Math.min(T.n - 1, Math.round(q)), hw = T.half[i] + 0.27, tall = T.side[i], sl = Math.asin(clamp(o.ty, -0.9, 0.9)); if (tall < 0.12) continue;
      for (const k of [-1, 1]) for (let r = 0; r * 0.19 < tall + 0.1; r++) planks.push(board(o.x + Math.cos(h) * hw * k, H(o.x, o.z) - 0.10 - r * 0.19, o.z - Math.sin(h) * hw * k, h, len * (0.98 + 0.05 * hash2(r, i, 6)), sl, k)); } }
  for (const s of all('skinny')) { if (s.log) { for (let q = s.s0 + 2; q < s.s1 - 2; q += 3) { world.trailPoint(s.trailId, q + 1.5, o); const h = Math.atan2(o.tx, o.tz); logs.push(place(o.x, H(o.x, o.z) - 0.27, o.z, h, 1.12, 1, 3.06, -Math.asin(clamp(o.ty, -0.9, 0.9)))); } } else deck(s.trailId, s.s0 + 0.5, s.s1 - 0.5, 0.62); }
  for (const s of all('roots')) { const T = world.trails[s.trailId]; for (const R of world.rootLines(s.trailId, s.s0, s.s1)) { world.trailPoint(s.trailId, R.c, o); const h = Math.atan2(o.tx, o.tz), w = T.half[Math.round(R.c)] * 2 + 1.3; rootsL.push(place(o.x, H(o.x, o.z) - 0.02 - R.h * 0.4, o.z, h + Math.PI / 2 - Math.atan(R.m), 0.16 + R.h, 0.16 + R.h * 1.2, w)); } }
  { const bc = Object.assign(document.createElement('canvas'), { width: 256, height: 128 }), b = bc.getContext('2d'); b.fillStyle = '#6b5744'; b.fillRect(0, 0, 256, 128);      // weathered bark: long cracked strips and a few pale scars
    for (let i = 0; i < 620; i++) { const x = hash2(i, 1, 51) * 256, y = hash2(i, 2, 51) * 128, q = hash2(i, 3, 51); b.fillStyle = q < 0.55 ? 'rgba(34,24,16,.55)' : q < 0.9 ? 'rgba(140,116,92,.4)' : 'rgba(196,170,132,.5)'; b.fillRect(x, y, 1 + q * 3, 8 + hash2(i, 4, 51) * 42); }
    const bt = new THREE.CanvasTexture(bc); bt.colorSpace = THREE.SRGBColorSpace; bt.wrapS = bt.wrapT = THREE.RepeatWrapping; bt.anisotropy = 4; const bark = std({ map: bt, roughness: 0.95 }), dark = std({ map: bt, color: 0x8a7a6c, roughness: 0.9 }), cut = new THREE.CylinderGeometry(0.34, 0.37, 1, 12).rotateX(Math.PI / 2), rt = new THREE.CylinderGeometry(0.28, 0.5, 1, 6, 9).rotateX(Math.PI / 2); { const a = rt.attributes.position; for (let i = 0; i < a.count; i++) { const z = a.getZ(i); a.setX(i, a.getX(i) + 1.1 * Math.sin(z * 7) + 0.5 * Math.sin(z * 17)); a.setY(i, a.getY(i) - 1.4 * Math.max(0, Math.abs(z) - 0.38) * 4); } rt.computeVertexNormals(); } if (logs.length) lots.push(new Lot(root, [cut], [bark], logs, 170)); if (rootsL.length) lots.push(new Lot(root, [rt], [dark], rootsL, 90, 0)); }
  for (const s of all('wallride')) { // boards run up the face, following whatever curve the berm has
    const T = world.trails[s.trailId], f = T?.features.find(k => (k.type === 'wallride' || k.type === 'berm') && k.wood && k.s0 === s.s0); if (!f) continue; const dir = -Math.sign(f.dir || 1);                 // the wall stands on the outside of the turn
    for (const sgn of [dir]) for (let q = s.s0 + 1; q < s.s1 - 1; q += 0.205) { world.trailPoint(s.trailId, q, o); const h = Math.atan2(o.tx, o.tz), X = d => o.x + Math.cos(h) * d * sgn, Z = d => o.z - Math.sin(h) * d * sgn; let d = 0.3, y = H(X(d), Z(d)); for (let k = 0; k < 11; k++) { const W0 = 0.56, d2 = d + W0, y2 = H(X(d2), Z(d2)); if (y2 < y + 0.03) { d = d2; y = y2; if (k > 1) break; continue; } const a = Math.atan2(y2 - y, W0), L2 = Math.hypot(y2 - y, W0); planks.push(place(X(d + W0 / 2), (y + y2) / 2 + 0.02, Z(d + W0 / 2), h, L2 * 1.03, 1, 0.98, 0, sgn * a)); d = d2; y = y2; } }
  }
  lot(['plank'], planks, 130); lot(['beam'], beams, 130); lot(['post'], posts, 130);

  // ---------------------------------------------------------------- village dressing: fences, racks, benches, all on open ground
  const free = (x, z, p) => (world.edgeAt ? world.edgeAt(x, z) : 20) > p, fence = [], racks = [], benches = [];
  for (let i = 0; i < 74; i++) { const a = i / 74 * Math.PI * 2, R = 60 + 7 * Math.sin(a * 3), x = vil.x + Math.sin(a) * R, z = vil.z + Math.cos(a) * R, a2 = (i + 1) / 74 * Math.PI * 2, R2 = 60 + 7 * Math.sin(a2 * 3), x2 = vil.x + Math.sin(a2) * R2, z2 = vil.z + Math.cos(a2) * R2, y = H(x, z), y2 = H(x2, z2); if (!free(x, z, 4) || !free(x2, z2, 4) || i % 19 < 3 || y < (world.LAKE_Y ?? -99) + 0.5) continue; const L2 = Math.hypot(x2 - x, z2 - z); fence.push(place(x, y, z, Math.atan2(-(z2 - z), x2 - x), L2 / 3, 1, 1, 0, Math.atan2(y2 - y, L2))); }
  for (const s of all('cabin', 'lodge').slice(0, 5)) for (const [a, d, l] of [[1, 0, racks], [-1, 0.5, benches]]) { const h = s.heading, fx = Math.sin(h), fz = Math.cos(h), x = s.x + fx * (12.5 + d) + fz * 5 * a, z = s.z + fz * (12.5 + d) - fx * 5 * a; if (free(x, z, 1.5)) l.push(place(x, H(x, z), z, h)); }
  for (const h of world.hubs ?? []) if (h.name !== 'village') { const x = h.x + 12, z = h.z - 9; if (free(x, z, 1)) racks.push(place(x, H(x, z), z, 0.4)); }
  lot(['fence'], fence, 420); lot(['bike_rack'], racks, 260); lot(['bench'], benches, 220);

  if (faces.length) { const P = mergeFaces(faces), m = new THREE.Mesh(P, printed); m.name = 'env:signs'; m.receiveShadow = true; m.frustumCulled = false; root.add(m); }

  const last = new THREE.Vector3(1e9, 0, 0); let clock = 0;
  const pointAt = (l, d, out) => { let lo = 0, hi = l.L.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (l.L[m] <= d) lo = m; else hi = m; } return out.lerpVectors(l.P[lo], l.P[hi], (d - l.L[lo]) / Math.max(1e-4, l.L[hi] - l.L[lo])); };
  function update(c, dt = 0) {
    if (last.distanceToSquared(c) > 225) { last.copy(c); for (const l of lots) l.update(c); }
    if (!maxChair) return; clock += dt; let k = 0;
    for (const l of loops) for (let i = 0; i < l.n && k < maxChair; i++) { let d = (i * 42 + clock * 2.4) % (l.n * 42); if (l.side < 0) d = l.len - d; if (d < 7 || d > l.len - 7) continue; pointAt(l, d, V); if (V.distanceToSquared(c) > 700 * 700) continue; M4.compose(V, Q.setFromEuler(E.set(Math.sin(clock * 0.9 + i * 2.1) * 0.035, l.h, 0, 'YXZ')), S.set(1, 1, 1)); M4.toArray(chairs.instanceMatrix.array, k++ * 16); }
    chairs.count = k; chairs.visible = k > 0; if (k) chairs.instanceMatrix.needsUpdate = true;
  }
  return { root, update, lots, chairs, signTexture: tex };
}

/** Square-section ribbon tube: cheap, and thick enough to survive anti-aliasing at 300 m. */
function cable(P, r) {
  const n = P.length, v = new Float32Array(n * 12), nn = new Float32Array(n * 12), ix = [], t = new THREE.Vector3(), a = new THREE.Vector3();
  for (let i = 0; i < n; i++) { t.subVectors(P[Math.min(n - 1, i + 1)], P[Math.max(0, i - 1)]).normalize(); a.crossVectors(t, UP).normalize(); const b = [[a.x, a.y, a.z], [0, 1, 0], [-a.x, -a.y, -a.z], [0, -1, 0]]; for (let k = 0; k < 4; k++) { const j = (i * 4 + k) * 3; for (let q = 0; q < 3; q++) { v[j + q] = P[i].getComponent(q) + b[k][q] * r; nn[j + q] = b[k][q]; } if (i < n - 1) { const A = i * 4 + k, B = i * 4 + (k + 1) % 4; ix.push(A, B, A + 4, B, B + 4, A + 4); } } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(v, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nn, 3)); g.setIndex(ix); return g;
}
function mergeFaces(list) {
  const n = list.length, g = new THREE.BufferGeometry(), ix = []; for (const [k, s] of [['position', 3], ['normal', 3], ['uv', 2]]) { const a = new Float32Array(n * 4 * s); list.forEach((p, i) => a.set(p.attributes[k].array, i * 4 * s)); g.setAttribute(k, new THREE.BufferAttribute(a, s)); }
  for (let i = 0; i < n; i++) ix.push(i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 1); g.setIndex(ix); return g;
}
