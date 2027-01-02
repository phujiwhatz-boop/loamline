// Everything the game remembers, in one localStorage entry. Storage can be missing or full (sandboxed
// frames, private windows): the game then simply plays without memory.
import { MAP, saveKey } from '../maps/current.js';
const KEY = 'loamline.save.v1', GHOST = 'loamline.ghost.';
const DEFAULTS = {
  bike: 'kestrel', colour: { kestrel: 0, torrent: 0, rook: 0, wren: 0 }, outfit: 0,
  best: {},            // trailId -> { time, splits:[a,b], medal, bike }
  tokens: {},          // token id -> 1
  done: {},            // challenge id -> 1
  stats: { whipM: 0, airS: 0, dist: 0, drop: 0, pumps: 0, carves: 0, runs: 0, crashes: 0, bestCombo: 0, bestAir: 0, topSpeed: 0, tricks: 0 },
  counts: {},          // trick name -> landed count
  rivals: {},          // local's name -> [times you beat them, times they beat you]
  hints: {}, lastSummit: -1,
  scores: {},           // trailId -> best score
  maps: {},            // the same four (best, tokens, scores, lastSummit) for every mountain but the first, which keeps them at the top level as always
  parts: {}, looks: {}, owned: {}, paid: {},      // workshop: bike -> { slot: option }, bike -> { c: colours, n: plate }, 'slot.option' -> 1, 'map:trail' -> medal points paid
  wallet: { open: 0, earned: 0, spent: 0 },
  settings: { race: { bots: 5, pace: 0.85, close: true }, guide: 0.4, steer: 1, spinKey: 'hold', quality: null, fov: 72, shake: 0.7, volume: 0.8, songs: 0.5, invertFlip: false, slowmo: true, ghost: true, units: 'kmh', view: 'chase', render: {} },
};
const PER_MAP = { best: {}, tokens: {}, scores: {}, lastSummit: -1 };
export function createSave() {
  let store = null; try { store = globalThis.localStorage; store.setItem('loamline.probe', '1'); store.removeItem('loamline.probe'); } catch { store = null; }
  const data = structuredClone(DEFAULTS);
  try {
    const raw = JSON.parse(store?.getItem(KEY) || 'null');
    if (raw) for (const k in DEFAULTS) {
      const v = raw[k]; if (v === undefined || v === null) continue;
      if (typeof DEFAULTS[k] === 'object') { if (typeof v === 'object') Object.assign(data[k], v); } else if (typeof v === typeof DEFAULTS[k]) data[k] = v;
    }
  } catch { /* corrupt save: start clean */ }
  // `view` is what the game reads and writes: per-mountain fields land in this mountain's own drawer, everything else is shared.
  const own = saveKey('') === '' ? data : data.maps[MAP.id] = { ...structuredClone(PER_MAP), ...data.maps[MAP.id] }, view = {};
  for (const k in DEFAULTS) { const from = k in PER_MAP ? own : data; Object.defineProperty(view, k, { enumerable: true, get: () => from[k], set: v => { from[k] = v; } }); }
  let dirty = false, wait = 0;
  const flush = () => { if (!dirty) return; dirty = false; try { store?.setItem(KEY, JSON.stringify(data)); } catch { /* full */ } };
  globalThis.addEventListener?.('pagehide', flush);
  return {
    data: view, persistent: !!store,
    /** Best times on any mountain, the current one included. */
    bestOn: (id, first) => (first ? data.best : data.maps[id]?.best) || {},
    golds: () => [data.best, ...Object.values(data.maps).map(m => m.best || {})].reduce((n, b) => n + Object.values(b).filter(v => v.medal === 'gold').length, 0),
    touch() { dirty = true; }, flush,
    update(dt) { wait += dt; if (wait > 2) { wait = 0; flush(); } },
    ghost(id) { try { return JSON.parse(store?.getItem(GHOST + saveKey(id)) || 'null'); } catch { return null; } },
    setGhost(id, g) { try { store?.setItem(GHOST + saveKey(id), JSON.stringify(g)); } catch { /* full: keep the time, lose the ghost */ } },
    wipe() { try { for (const k of Object.keys(store || {})) if (k.startsWith('loamline.')) store.removeItem(k); } catch { /* nothing to wipe */ } dirty = false; },
  };
}
