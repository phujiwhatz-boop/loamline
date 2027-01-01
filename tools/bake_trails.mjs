// node tools/bake_trails.mjs — solves every trail's long profile (jump search takes a while) -> assets/world/trails.bin
// Run after build_mountain.py / build_trails.py or any change to trailSpecs.js, trailBuild.js, ballistics.js.
import fs from 'node:fs';
globalThis.LOAMLINE_BAKE = true;
const { createWorldData } = await import('../src/world/data.js');
const t0 = performance.now(), W = createWorldData(), H = [], parts = [];
const r = v => typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v;
// arrays need 4-byte alignment only for the slice copy, which does not care
for (const t of W.trails) { const s = t.solved; H.push({ n: t.n, jumps: s.jumps.map(f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, r(v)]))) }); parts.push(Buffer.from(s.y.buffer), Buffer.from(s.vexp.buffer), Buffer.from(s.wood.buffer), Buffer.from(Uint8Array.from(s.kick)), Buffer.from(Uint8Array.from(s.rocky, v => v * 255)), Buffer.from(Uint8Array.from(s.pit, v => v * 255)), Buffer.from(Uint8Array.from(s.slab))); }
const js = Buffer.from(JSON.stringify(H)), len = Buffer.alloc(4); len.writeUInt32LE(js.length);
fs.writeFileSync(new URL(`../assets/world/${process.env.LOAM_MAP || 'northfork'}/trails.bin`, import.meta.url), Buffer.concat([len, js, ...parts]));
console.log(`baked ${W.trails.length} trails, ${W.trails.reduce((a, t) => a + t.solved.jumps.length, 0)} built features in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
