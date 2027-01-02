// node test/game.mjs : rules of runs, scoring, discovery, contours. No DOM.
import assert from 'node:assert';
import { existsSync } from 'node:fs';
import { createRuns, targets, medalFor, formatTime } from '../src/game/runs.js';
import { createScore, trickName, trickKind } from '../src/game/score.js';
import { createSave } from '../src/game/save.js';
import { placeDiscoveries } from '../src/game/discover.js';
import { buildChallenges } from '../src/game/challenges.js';
import { contourLines } from '../src/ui/contours.js';
import { mockWorld } from './ui_mock.js';
const MAP_SMALL = ['grandstand', 'poplar', 'bluecow'].includes(process.env.LOAM_MAP);

const real = existsSync(new URL('../src/world/data.js', import.meta.url)) && !process.argv.includes('--mock');
const world = real ? (await import('../src/world/data.js')).createWorldData() : mockWorld(); console.log(real ? 'real world' : 'mock world');
const near = (x, z) => { const n = world.nearestTrail(x, z); return n && { id: n.id, s: n.s, d: Math.abs(n.d) }; };
{ // every trail: gate to finish starts one run, splits twice, finishes once
  const save = createSave(), log = [], runs = createRuns(world, save, (n, e) => log.push([n, e])), q = {};
  for (const t of world.trails) {
    log.length = 0; runs.forget(); runs.cancel('x'); log.length = 0;
    for (let s = 0.5; s < t.length; s += 1.2) { world.trailPoint(t.id, s, q); runs.update(0.1, q, 12, near(q.x, q.z)); }
    const ev = log.map(l => l[0]); console.log(String(t.name).padEnd(16), t.grade.padEnd(12), Math.round(t.length) + ' m', Math.round(t.drop) + ' down', JSON.stringify(targets(t)), ev.join(' '));
    assert.equal(ev.filter(e => e === 'finish').length, 1, t.name); assert.equal(ev.filter(e => e === 'split').length, 2);
  }
  // leaving the trail cancels
  const t = world.trails[0]; log.length = 0; runs.forget(); for (let s = 0.5; s < 60; s++) { world.trailPoint(t.id, s, q); runs.update(0.1, q, 10, near(q.x, q.z)); } assert(runs.active); const far = { x: q.x + 900, y: 0, z: q.z }; for (let i = 0; i < 70; i++) runs.update(0.1, far, 10, null); assert(!runs.active); assert.equal(log.at(-1)[0], 'runcancel');
}
{ const ev = [], s = createScore((n, e) => ev.push([n, e]));
  s.land({ airTime: 1.4, clean: true, tricks: [{ name: 'Backflip' }], score: 540 }); s.update(1, true, 10); s.land({ airTime: 1, clean: true, tricks: [{ name: '45° Whip' }], score: 200 }); assert(s.state.flow > 0.25 && s.state.mult > 1.4, 'two clean tricks build flow'); s.update(3.3, true, 10); assert.equal(ev.at(-1)[0], 'banked'); assert(ev.at(-1)[1].total >= 1000); assert(s.card.air > s.card.style && s.card.style > 0); s.land({ airTime: 1, clean: true, stomp: true, tricks: [{ name: 'Cork 360' }], score: 567 }); s.bank(); assert(s.card.stomp > 0);
  s.land({ airTime: 1, clean: true, tricks: [{ name: 'Front Flip' }], score: 600 }); s.bail(); assert.equal(ev.at(-1)[0], 'dropped'); assert.equal(trickName({ name: 'Double Front Flip' }), 'Double front flip'); assert.equal(trickKind('45° whip'), 'whip'); }
assert.equal(formatTime(92.04), '1:32.04'); assert.equal(formatTime(59.999), '0:59.99'); assert.equal(medalFor(10, { gold: 11, silver: 12, bronze: 13 }), 'gold');
{ const t0 = Date.now(), it = placeDiscoveries(world); console.log('discoveries', it.length, Date.now() - t0 + ' ms', it.map(i => `${i.kind}:${i.name || i.hint}@${Math.round(i.x)},${Math.round(i.y)},${Math.round(i.z)}`).join('\n  ')); assert(it.length >= (MAP_SMALL ? 5 : 18)); assert.equal(new Set(it.map(i => i.id)).size, it.length);
  const c = buildChallenges(world, createSave(), it.length); assert(c.every(k => Number.isFinite(k.value()))); assert.equal(new Set(c.map(k => k.id)).size, c.length); assert(c.every(k => k.trail === undefined || world.trails[k.trail].features.some(f => f.type === 'tabletop'))); assert(c.every(k => k.goal > 0)); assert(it.filter(i => i.kind === 'view').every(i => i.name)); assert(it.every(i => i.y - world.heightAt(i.x, i.z) > 0.5), 'finds sit above the ground'); console.log(c.length, 'goals'); }
{ const N = 40, g = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) g[y * N + x] = 20 - Math.hypot(x - 20, y - 20); const l = contourLines(g, N, N, 5); assert(l.filter(k => k.closed).length >= 3); }
{ // saves: one mountain never touches another, and an old save still reads the same on the home hill
  const { MAP, saveKey } = await import('../src/maps/current.js'), { MAPS } = await import('../src/maps/index.js'), home = MAP === MAPS[0], m = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } });
  const old = { bike: 'rook', best: { 2: { time: 99, splits: [], medal: 'gold' } }, tokens: { 'j-49_-443': 1 }, done: { tables: 1, whip: 1 }, lastSummit: 2, scores: { 2: 900 }, stats: { cleanTables: 1, runs: 3 } };
  m.set('loamline.save.v1', JSON.stringify(old)); m.set('loamline.ghost.2', '{"hz":10}');
  const a = createSave(); assert.equal(a.data.bike, 'rook'); assert.equal(a.golds(), 1); assert.equal(!!a.data.best[2], home); assert.equal(!!a.ghost(2), home); assert.equal(a.data.lastSummit, home ? 2 : -1);
  const it = placeDiscoveries(world), goals = buildChallenges(world, a, it.length); assert.equal(goals.find(c => c.tables).value(), home ? 1 : 0); if (home) assert(it.some(i => a.data.tokens[i.id]), 'old tokens still exist');
  a.data.best[1] = { time: 50, splits: [], medal: 'gold' }; a.data.tokens.q = 1; a.data.scores[1] = 5; a.data.lastSummit = 1; a.data.bike = 'torrent'; a.setGhost(1, { hz: 9 }); a.touch(); a.flush();
  const raw = JSON.parse(m.get('loamline.save.v1')), b = createSave(); assert.equal(raw.best[2].time, 99); assert.equal(raw.bike, 'torrent'); assert.equal('1' in raw.best, home); assert.equal(raw.lastSummit, home ? 1 : 2); assert.equal(b.data.best[1].time, 50); assert.equal(b.data.scores[1], 5); assert.equal(b.ghost(1).hz, 9); assert.equal(b.golds(), 2); assert(m.has('loamline.ghost.' + saveKey(1)));
}
console.log('ok');
