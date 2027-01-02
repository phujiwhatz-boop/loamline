// Things to find: gold loam tokens (over the big jumps, and tucked off the trail) and named viewpoints.
// All placed from the world data with a fixed seed, so everyone hunts for the same ones.
import * as THREE from 'three';
import { mulberry, clamp } from '../core/rng.js';
import { SEED as WORLD_SEED } from '../core/config.js';
import { isJump } from './challenges.js';
import { MAP } from '../maps/current.js';
import { NORTHFORK_FINDS } from './northfork_finds.js';

const VIEW_NAMES = {
  northfork: ['Glass Ridge', 'The Pulpit', 'Marmot Seat', 'Long Look', 'Cedar Balcony', 'Split Rock', 'Last Light', 'Raven Step'],
  redshelf: ['Kiln Top', 'The Anvil', 'Lizard Seat', 'Dry Pulpit', 'Juniper Ledge', 'Swallow Rim', 'The Hearth', 'Coyote Porch'],
  bluecow: ['Top Paddock', 'Milking Shed', 'The Salt Lick', 'Cud Corner', 'Long Grass', 'Bull Gate', 'The Trough', 'Moon View'],
  poplar: ['Road Wall', 'Shade Bench', 'The Shovel Shed', 'River Look', 'Shepherd Step', 'High Fence', 'Old Terrace', 'Hawk Post'],
  kettle: ['Cornice Seat', 'The Lid', 'Ptarmigan Step', 'Larch Gallery', 'Steam Point', 'Icefall Look', 'The Spout', 'Goat Terrace'],
};

/** The ids stay for ever; where a trail was rebuilt since, its token hangs over the nearest jump that is there now, and the rest sit back on the ground. */
function settle(world) {
  const used = new Set(), a = {};
  return NORTHFORK_FINDS.map((o, index) => {
    const g = world.heightAt(o.x, o.z); if (o.kind !== 'jump') return { ...o, index, y: g + (o.kind === 'view' ? 1.3 : 1.1) };
    const t = world.trails.find(q => o.hint.endsWith(q.name)); let best = null, bd = 1e9;
    for (const f of t?.features || []) if (isJump(f) && f.vLip && f.sLip !== undefined && !used.has(f)) { world.trailPoint(t.id, f.sLip, a); const d = (a.x - o.x) ** 2 + (a.z - o.z) ** 2; if (d < bd) { bd = d; best = f; } }
    if (!best) return { ...o, index, y: g + 1.6 }; used.add(best); world.trailPoint(t.id, best.sLip, a); const lip = world.heightAt(a.x, a.z), up = best.vLip * Math.sin(best.ang); world.trailPoint(t.id, best.sLip + up / 9.81 * best.vLip * Math.cos(best.ang), a);
    return { ...o, index, x: a.x, z: a.z, y: lip + up * up / 19.62 + 1.25 };
  });
}

export function placeDiscoveries(world) {
  if (MAP.id === 'northfork' && world.trails[0]?.name === 'Long Division') return settle(world);
  const rnd = mulberry(WORLD_SEED * 31 + 5), list = [], tp = {}, sm = {}, den = {}, half = MAP.size / 2;
  const h = (x, z) => world.heightAt(x, z);
  const far = (x, z, r) => list.every(o => (o.x - x) ** 2 + (o.z - z) ** 2 > r * r);
  const lake = world.LAKE_Y ?? -1e9;

  // Over the biggest jumps: hang the token on the arc a rider actually flies.
  const jumps = [];
  for (const t of world.trails) for (const f of t.features) if (isJump(f)) jumps.push({ t, f });
  jumps.sort((a, b) => (b.f.size || 0) - (a.f.size || 0));
  const perTrail = new Map();
  for (const { t, f } of jumps) {
    if (list.length >= 8) break; if ((perTrail.get(t.id) || 0) >= 2) continue;
    const mid = f.s0 + (f.s1 - f.s0) * 0.45; world.trailPoint(t.id, mid, tp);
    if (!far(tp.x, tp.z, 60)) continue;
    perTrail.set(t.id, (perTrail.get(t.id) || 0) + 1);
    if (f.vLip && f.sLip !== undefined) {                       // the world knows the design flight: use its highest point, at chest height
      const up = f.vLip * Math.sin(f.ang), run = up / 9.81 * f.vLip * Math.cos(f.ang); world.trailPoint(t.id, f.sLip, tp); const lipY = h(tp.x, tp.z);
      world.trailPoint(t.id, f.sLip + run, tp); list.push({ kind: 'jump', x: tp.x, y: lipY + up * up / 19.62 + 1.25, z: tp.z, r: 1.9, hint: `Over a jump on ${t.name}` }); continue;
    }
    let top = -1e9; for (let s = f.s0; s <= mid + 1; s += 0.5) { const q = world.trailPoint(t.id, s, {}); top = Math.max(top, h(q.x, q.z)); }
    list.push({ kind: 'jump', x: tp.x, y: top + 1.5 + clamp((f.s1 - f.s0) * 0.05, 0.3, 1.8), z: tp.z, r: 2.6, hint: `Over a jump on ${t.name}` });
  }
  // Off the trail: a short detour from the tread, in a gap between trees, on ground you can roll onto.
  let guard = 0;
  while (list.length < 16 && guard++ < 4000) {
    const t = world.trails[Math.floor(rnd() * world.trails.length)], s = (0.08 + rnd() * 0.84) * t.length, side = rnd() < 0.5 ? -1 : 1, off = 16 + rnd() * 22;
    world.trailPoint(t.id, s, tp); const x = tp.x + tp.tz * off * side, z = tp.z - tp.tx * off * side;
    if (!far(x, z, 260)) continue;
    const near = world.nearestTrail(x, z); if (!near || Math.abs(near.d) < 12) continue;
    world.sample(x, z, sm); if (sm.ny < 0.86 || sm.surface === 6 || sm.y < lake + 0.5) continue;
    world.density(x, z, den); if ((den.conifer || 0) > 0.75) continue;
    list.push({ kind: 'hidden', x, y: sm.y + 1.1, z, r: 2.6, hint: `Off the side of ${t.name}` });
  }
  // Viewpoints: local high ground within reach of a trail, picked by how far it stands above its surroundings.
  const cand = [];
  for (let i = 0; i < 4000; i++) {
    const x = (rnd() * 2 - 1) * half * 0.83, z = (rnd() * 2 - 1) * half * 0.855, y = h(x, z); if (y < lake + 8) continue;
    const n = world.nearestTrail(x, z); if (!n || Math.abs(n.d) < 18 || Math.abs(n.d) > 170) continue;
    let above = 0; for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; above += y - h(x + Math.sin(a) * 55, z + Math.cos(a) * 55); }
    world.sample(x, z, sm); if (sm.ny < 0.82 || sm.surface === 6) continue;
    cand.push({ x, y, z, score: above / 8 + rnd(), id: n.id });
  }
  cand.sort((a, b) => b.score - a.score);
  let v = 0; for (const c of cand) { if (v >= 8) break; if (!far(c.x, c.z, v < 5 ? 360 : 230)) continue; list.push({ kind: 'view', x: c.x, y: c.y + 1.3, z: c.z, r: 9, hint: `High ground near ${world.trails.find(t => t.id === c.id)?.name}` }); v++; }
  list.filter(o => o.kind === 'view').sort((a, b) => b.y - a.y).forEach((o, i) => { o.name = (VIEW_NAMES[MAP.id] || VIEW_NAMES.northfork)[i]; });
  list.forEach((o, i) => { o.id = o.kind[0] + Math.round(o.x) + '_' + Math.round(o.z); o.index = i; });
  return list;
}

/** One instanced draw call for the coins, one for the viewpoint cairn posts. */
export function createDiscoveryMeshes(scene, items, found, world, patch) {
  const coinGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.075, 40, 1); coinGeo.rotateX(Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ color: 0xd9a32b, metalness: 1, roughness: 0.32, emissive: 0x6b4205, emissiveIntensity: 0.55, bumpScale: 2 });
  if (typeof document !== 'undefined') mat.bumpMap = coinBump();
  // Patched like every other material so cascaded shadows and aerial haze apply; harmless if RENDER isn't there.
  if (patch) import('../render/materials.js').then(m => { m.patchStandard?.(mat, {}); m.patchStandard?.(post, {}); }).catch(() => {});
  const post = new THREE.MeshStandardMaterial({ color: 0x8d8577, roughness: 0.95 });
  const coins = new THREE.InstancedMesh(coinGeo, mat, items.length); coins.frustumCulled = false; coins.castShadow = true;
  const views = items.filter(i => i.kind === 'view');
  const rock = new THREE.DodecahedronGeometry(0.5, 1); const p = rock.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) * 0.42 + Math.sin(p.getX(i) * 7 + p.getZ(i) * 5) * 0.03); rock.computeVertexNormals();
  const stones = 5, cairn = new THREE.InstancedMesh(rock, post, Math.max(1, views.length * stones)); cairn.castShadow = cairn.receiveShadow = true; cairn.frustumCulled = false;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  views.forEach((o, i) => { let y = world.heightAt(o.x, o.z) - 0.05; for (let k = 0; k < stones; k++) { const s = 1.25 - k * 0.2; y += 0.17 * s; m.compose(v.set(o.x + Math.sin(k * 2.4 + i) * 0.05, y, o.z + Math.cos(k * 1.9 + i) * 0.05), q.setFromAxisAngle(up, k * 2.1 + i), sc.set(s, s, s)); cairn.setMatrixAt(i * stones + k, m); y += 0.17 * s; } });
  scene.add(coins, cairn);
  const pop = new Float32Array(items.length);                       // 0 = there, >0 = being collected
  return {
    coins, cairn, collect(i) { pop[i] = 0.001; },
    update(dt, time, cam) {
      for (let i = 0; i < items.length; i++) {
        const o = items[i]; let s = o.kind === 'view' ? 0 : found[o.id] ? 0 : 1, lift = 0, spin = time * 1.4 + i;
        if (pop[i] > 0 && pop[i] < 1) { pop[i] = Math.min(1, pop[i] + dt * 1.8); s = o.kind === 'view' ? 0 : Math.sin(Math.PI * Math.min(1, 0.5 + pop[i] * 0.5)) * 1.25; lift = pop[i] * 1.6; spin += pop[i] * 14; }
        const dx = cam.x - o.x, dz = cam.z - o.z; if (dx * dx + dz * dz > 400 * 400) s = 0;
        m.compose(v.set(o.x, o.y + lift + Math.sin(time * 1.7 + i) * 0.08, o.z), q.setFromAxisAngle(up, spin), sc.setScalar(Math.max(1e-4, s))); coins.setMatrixAt(i, m);
      }
      coins.instanceMatrix.needsUpdate = true;
    },
  };
}
// A struck rim and a conifer in relief, painted to a small bump map.
function coinBump() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#777'; g.fillRect(0, 0, 128, 128); g.strokeStyle = '#fff'; g.lineWidth = 9; g.beginPath(); g.arc(64, 64, 55, 0, 7); g.stroke();
  g.fillStyle = '#eee'; for (const [y, w, hh] of [[22, 16, 26], [40, 24, 28], [60, 32, 30]]) { g.beginPath(); g.moveTo(64, y); g.lineTo(64 + w, y + hh); g.lineTo(64 - w, y + hh); g.fill(); } g.fillRect(59, 88, 10, 14);
  return new THREE.CanvasTexture(c);
}
