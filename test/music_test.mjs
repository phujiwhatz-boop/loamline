// Shuffle rules: every song of a mood is heard before one repeats, and the two takes of the same song are never back to back. node test/music_test.mjs
import assert from 'node:assert'; import fs from 'node:fs'; import { registerHooks } from 'node:module';
registerHooks({ resolve(s, c, n) { return s === '../core/assets.js' ? { url: 'data:text/javascript,export const assetURL=n=>n;export const loadBinary=async()=>new ArrayBuffer(0)', shortCircuit: true } : n(s, c); } });
const { TRACKS, createQueue } = await import('../src/audio/music.js');
for (const t of TRACKS) assert(fs.existsSync(new URL(`../assets/music/${t.id}.mp3`, import.meta.url)), t.id);
for (let k = 0; k < 400; k++) { const q = createQueue(); for (const mood of ['ride', 'race']) { let last = null, n = {}; for (let i = 0; i < 40; i++) { const t = q(mood); assert(t.mood === mood); assert(t.title !== last, 'same title twice'); last = t.title; n[t.id] = (n[t.id] || 0) + 1; } const c = Object.values(n); assert(c.length === TRACKS.filter(t => t.mood === mood).length); assert(Math.max(...c) - Math.min(...c) < 9, JSON.stringify(n)); } assert(q('title').id === 'measured-silence'); }
console.log('music ok');
