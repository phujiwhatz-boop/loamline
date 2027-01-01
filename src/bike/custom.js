// What makes two bikes of the same model look different: which vertices belong to which part, the finish each part ships in,
// the few shapes that change (bar, saddle, tyre knobs), and the number plate.
import * as THREE from 'three';
// Finishes live in a strip of 16 swatches along the top of the atlas, so a vertex's texture coordinate says what it is made of.
const SWATCH = ['alu', 'ano', 'brush', 'gloss', 'satin', 'plastic', 'rubber', 'steel', 'kash', 'decal', 'print', 'pad'];
export const PART = { rim: 1, wall: 2, fork: 3, grip: 4, pedal: 5, accent: 6, leg: 7, caliper: 8, gears: 9, link: 10, saddle: 11, bar: 12, shock: 13, hub: 14, letters: 15, ring: 16, post: 17, crown: 18 };
export const TINTS = {
  'fork.firm': [[7, '#c9ccd0']], 'fork.coil': [[7, '#17181a']], 'fork.factory': [[7, '#7a5fe0']], 'shock.firm': [[13, '#c9ccd0']], 'shock.coil': [[13, '#d8531e']], 'shock.factory': [[13, '#7a5fe0']],
  'wheels.light': [[14, '#c9ccd0']], 'wheels.carbon': [[14, '#d9a12c']], 'tyres.fast': [[15, '#f4f4f0']], 'tyres.mud': [[15, '#e8c51e']], 'tyres.race': [[15, '#e0332b']],
  'brakes.four': [[8, '#d0982c']], 'brakes.race': [[8, '#c3221f']], 'drive.tall': [[16, '#c9ccd0']], 'drive.light': [[9, '#8f949b']], 'drive.race': [[9, '#dca73a'], [16, '#dca73a']],
  'bars.ti': [[12, '#b3a796']], 'saddle.dropper': [[17, '#7a5fe0']], 'grips.gum': [[4, '#8a4a22']], 'frame.lively': [[10, '#e0561b'], [18, '#e0561b']], 'frame.planted': [[10, '#2f6fb5'], [18, '#2f6fb5']], 'frame.light': [[10, '#d9dbde'], [18, '#d9dbde']],
};
const OWNERS = new Set(['chain', 'crank', 'pedal_l', 'pedal_r', 'frame', 'rocker', 'shock_body', 'shock_shaft', 'bars', 'fork_lower', 'fork_upper', 'wheel_f', 'wheel_r', 'cassette', 'seatstay', 'swingarm', 'spring']);
export const ownerOf = o => { while (o && !OWNERS.has(o.name)) o = o.parent; return o?.name || ''; };

/** Once per model: part number and baked shade for every vertex of the shared geometry. */
export function tagParts(mesh, spec) {
  const g = mesh.geometry, name = ownerOf(mesh), P = g.getAttribute('position'), U = g.getAttribute('uv'), C = g.getAttribute('color'), n = P.count, out = new Uint8Array(n * 2), all = [], lum = new Float32Array(n);
  const R = name === 'wheel_f' ? spec.rF : spec.rR, rb = R - (R > 0.34 ? 0.0605 : 0.0555), bmx = spec.id === 'wren', rook = spec.id === 'rook' || bmx;
  for (let i = 0; i < n; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i), ax = Math.abs(x), sw = U && U.getY(i) < 0.0625 ? SWATCH[Math.floor(U.getX(i) * 16)] : 'text', cr = C.getX(i), cg = C.getY(i), cb = C.getZ(i);
    lum[i] = Math.max(cr, cg, cb); const vivid = lum[i] > 0.01 && Math.min(cr, cg, cb) / lum[i] < 0.45; let k = 0;
    if (name === 'wheel_f' || name === 'wheel_r') {
      const r = Math.hypot(y, z);
      if (sw === 'text') k = r > rb + 0.004 ? PART.letters : 0;
      else if (sw === 'rubber') k = ax > 0.013 && r < R - 0.0165 ? PART.wall : 0;
      else if (r > rb - 0.03 && r < rb + 0.008 && (sw === 'satin' || sw === 'ano')) k = PART.rim; else if (r < 0.032 && ax < 0.034 && sw === 'ano') k = PART.hub;
    } else if (name === 'fork_lower') { if (sw === 'gloss') k = bmx || z > -0.012 ? PART.fork : PART.caliper; else if (sw === 'ano' && vivid) k = PART.accent; }
    else if (name === 'fork_upper') k = sw === 'kash' || rook && sw === 'steel' ? PART.leg : sw === 'satin' ? PART.crown : sw === 'ano' && vivid ? PART.accent : 0;
    else if (name === 'bars') k = sw === 'rubber' ? PART.grip : sw === 'gloss' ? PART.caliper : sw === (rook ? 'alu' : 'satin') ? PART.bar : sw === 'ano' && (vivid || ax > 0.25 && !rook) ? PART.accent : 0;
    else if (name === 'pedal_l' || name === 'pedal_r') k = sw === 'ano' ? PART.pedal : 0;
    else if (name === 'crank') k = sw === 'ano' ? (x < -0.04 && Math.hypot(y, z) < 0.085 ? PART.ring : vivid ? PART.accent : 0) : 0;
    else if (name === 'cassette' || name === 'chain') k = sw === 'steel' ? PART.gears : 0;
    else if (name === 'swingarm') k = sw === 'gloss' ? PART.caliper : sw === 'ano' && vivid ? PART.accent : 0;
    else if (name === 'rocker') k = sw === 'ano' || sw === 'alu' ? PART.link : 0;
    else if (name === 'shock_body' || name === 'shock_shaft') k = sw === 'kash' || sw === 'ano' ? PART.shock : 0; else if (name === 'spring') k = PART.shock;
    else if (name === 'frame') { const seat = spec.saddle; if (sw === 'satin' && y > seat[1] - 0.07 && z < seat[2] + 0.2) k = PART.saddle; else if (sw === 'kash') k = PART.post; else if (rook && sw === 'gloss') k = PART.caliper; else if (sw === 'ano' && vivid) k = PART.accent; }
    out[i * 2] = k; if (k) (all[k] ||= []).push(lum[i]);
  }
  const full = all.map(a => a.sort((p, q) => p - q)[Math.floor(a.length * 0.6)] || 1);      // open surface of each part: shade is measured against that, so a colour arrives as picked
  for (let i = 0; i < n; i++) { const k = out[i * 2]; out[i * 2 + 1] = k ? 255 * Math.min(1, Math.max(0.3, lum[i] / full[k])) : 255; }
  g.setAttribute('part', new THREE.BufferAttribute(out, 2, false));
}

const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const KNOB = { fast: 0.35, mud: 1.55, race: 1.15 };
/** Bar, saddle and tread are bent out of the shared model. Each rig gets its own copy of those few meshes the first time it differs from stock. */
export function reshape(rig, spec, parts) {
  if (parts) rig._tread = KNOB[parts.tyres] || 1;
  const wide = spec.wide || 0, rise = spec.rise || 0, seat = spec.seat || 0, tread = rig._tread || 1, want = [wide, rise, seat, tread].join(); if (want === (rig._shape || '0,0,0,1')) return; rig._shape = want;
  for (const o of rig.dynamicMeshes) {
    if (o.material !== rig.materials.parts) continue; const name = ownerOf(o), wheel = name === 'wheel_f' || name === 'wheel_r'; if (!(name === 'bars' || name === 'frame' || wheel)) continue;
    if (!o.userData.base) { const g = o.userData.base = o.geometry, c = new THREE.BufferGeometry(); c.index = g.index; Object.assign(c.attributes, g.attributes); c.boundingSphere = g.boundingSphere?.clone() || null; c.setAttribute('position', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 3), 3)); o.geometry = c; }
    const A = o.userData.base.getAttribute('position'), T = o.userData.base.getAttribute('part'), B = o.geometry.getAttribute('position'), b = B.array, S = spec.saddle, sy = S[1] - seat, R = name === 'wheel_f' ? spec.rF : spec.rR, bmx = spec.id === 'wren', hk = spec.id === 'rook' || bmx ? 0.0030 : 0.0046, crown = R - hk;
    for (let i = 0; i < A.count; i++) {
      let x = A.getX(i), y = A.getY(i), z = A.getZ(i);
      if (name === 'bars') { const ax = Math.abs(x), w = bmx ? ss(0.165, 0.195, ax) : ss(0.100, 0.135, ax); if (bmx ? y > 0.486 : ax > 0.06) { const u = bmx ? ss(0.486, 0.59, y) : ss(0.060, 0.105, ax); y += rise * u + wide * 0.087 * w; z -= wide * 0.14 * w; x += Math.sign(x) * wide * w; } }
      else if (name === 'frame') { const k = T.getX(i); if (k === PART.saddle || (y > sy - 0.085 && Math.abs(z - S[2]) < 0.13 && y < sy + 0.02)) y += seat; }
      else { const r = Math.hypot(y, z); if (r > crown + 0.0004) { const q = (crown + (r - crown) * tread) / r; y *= q; z *= q; } }
      b[i * 3] = x; b[i * 3 + 1] = y; b[i * 3 + 2] = z;
    }
    B.needsUpdate = true; o.geometry.computeBoundingSphere();
  }
}

/** A race plate on the bar. Hidden until it has a number. */
export function createPlate(spec) {
  const w = 0.094, hh = 0.082, s = new THREE.Shape(); s.moveTo(-w * 0.78, hh); s.lineTo(w * 0.78, hh); s.quadraticCurveTo(w, hh, w, hh * 0.7); s.lineTo(w * 0.8, -hh * 0.7); s.quadraticCurveTo(w * 0.72, -hh, w * 0.5, -hh); s.lineTo(-w * 0.5, -hh); s.quadraticCurveTo(-w * 0.72, -hh, -w * 0.8, -hh * 0.7); s.lineTo(-w, hh * 0.7); s.quadraticCurveTo(-w, hh, -w * 0.78, hh);
  const g = new THREE.ShapeGeometry(s, 6), P = g.getAttribute('position'), UV = g.getAttribute('uv'); for (let i = 0; i < P.count; i++) { UV.setXY(i, P.getX(i) / (2 * w) + 0.5, P.getY(i) / (2 * hh) + 0.5); P.setZ(i, -1.6 * P.getX(i) ** 2); } g.computeVertexNormals();
  const cv = typeof document === 'undefined' ? null : Object.assign(document.createElement('canvas'), { width: 256, height: 224 }), tex = cv && new THREE.CanvasTexture(cv); if (tex) { tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; }
  const m = new THREE.MeshStandardMaterial({ name: 'plate', map: tex, roughness: 0.5, side: THREE.DoubleSide }), mesh = new THREE.Mesh(g, m); mesh.name = 'number_plate'; mesh.castShadow = true; mesh.visible = false;
  const [y, z] = { torrent: [0.700, 0.098], kestrel: [0.672, 0.098], rook: [0.600, 0.096], wren: [0.625, 0.078] }[spec.id]; mesh.position.set(0, y, z); mesh.rotation.x = -0.20; let now = null;
  return { mesh, dispose() { g.dispose(); m.dispose(); tex?.dispose(); }, set(n, color) {
    mesh.visible = !!n; const k = n + color; if (!n || !cv || k === now) return; now = k; const c = cv.getContext('2d'); c.fillStyle = '#f2efe4'; c.fillRect(0, 0, 256, 224); c.fillStyle = color; c.fillRect(0, 0, 256, 34); c.fillRect(0, 196, 256, 28);
    c.fillStyle = '#16181a'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `900 ${[0, 170, 150, 112][n.length]}px "Plate Numerals", "Arial Black", sans-serif`; c.fillText(n, 128, 120); tex.needsUpdate = true;
  } };
}
