// Which mountain this page is riding. Decided once, before anything reads the world; changing mountain reloads the page, which also gives
// every byte of the old one back.
import { MAPS } from './index.js';
const KEY = 'loamline.map';
function wanted() {
  if (typeof process !== 'undefined' && process.versions?.node) return process.env.LOAM_MAP;
  const q = new URLSearchParams(location.search).get('map'); if (q) return q;
  try { const v = localStorage.getItem(KEY); if (v) return v; } catch { /* no storage here */ }
  return /^loam:(\w+)$/.exec(window.name)?.[1];
}
const want = wanted(), picked = MAPS.find(m => m.id === want) || MAPS[0];
// A mountain that will not load must not lock anyone out of the game: fall back to the home hill.
async function open(m) { try { return [m, await m.load()]; } catch (e) { if (m === MAPS[0] || typeof location === 'undefined') throw e; console.error(e); return [MAPS[0], await MAPS[0].load()]; } }
export const [MAP, [{ SPECS }, { HUBS, PLAN }]] = await open(picked);
/** Saved progress is kept per mountain. The first one keeps its old plain keys, so nobody loses a time. */
export const saveKey = id => MAP === MAPS[0] ? id : MAP.id + ':' + id;
/** Grades of every trail on a mountain, read from its recipe file alone. */
const recipes = { northfork: () => import('./northfork.js'), redshelf: () => import('./redshelf.js'), kettle: () => import('./kettle.js'), grandstand: () => import('./grandstand.js'), poplar: () => import('./poplar.js'), bluecow: () => import('./bluecow.js') };
export const gradesOf = async id => (await recipes[id]()).SPECS.map(t => t.grade);
export function travel(id) {
  try { localStorage.setItem(KEY, id); } catch { /* window.name carries it instead */ } window.name = 'loam:' + id;
  try { const u = new URL(location.href); if (u.searchParams.has('map')) { u.searchParams.delete('map'); history.replaceState(null, '', u); } } catch { /* framed page: the address stays */ }
  location.reload();
}
