// Everything the game remembers, in one localStorage entry. Storage can be missing or full (sandboxed
// frames, private windows): the game then simply plays without memory.
const KEY = 'loamline.save.v1', GHOST = 'loamline.ghost.';
const DEFAULTS = {
  bike: 'kestrel', colour: { kestrel: 0, torrent: 0, rook: 0 }, outfit: 0,
  best: {},            // trailId -> { time, splits:[a,b], medal, bike }
  tokens: {},          // token id -> 1
  done: {},            // challenge id -> 1
  stats: { whipM: 0, airS: 0, dist: 0, drop: 0, pumps: 0, carves: 0, runs: 0, crashes: 0, bestCombo: 0, bestAir: 0, topSpeed: 0, tricks: 0 },
  counts: {},          // trick name -> landed count
  hints: {}, lastSummit: -1,
  scores: {},           // trailId -> best score
  settings: { guide: 0.4, spinKey: 'hold', quality: null, fov: 72, shake: 0.7, volume: 0.8, music: 0, invertFlip: false, slowmo: true, ghost: true, units: 'kmh', view: 'chase', render: {} },
};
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
  let dirty = false, wait = 0;
  const flush = () => { if (!dirty) return; dirty = false; try { store?.setItem(KEY, JSON.stringify(data)); } catch { /* full */ } };
  globalThis.addEventListener?.('pagehide', flush);
  return {
    data, persistent: !!store,
    touch() { dirty = true; }, flush,
    update(dt) { wait += dt; if (wait > 2) { wait = 0; flush(); } },
    ghost(id) { try { return JSON.parse(store?.getItem(GHOST + id) || 'null'); } catch { return null; } },
    setGhost(id, g) { try { store?.setItem(GHOST + id, JSON.stringify(g)); } catch { /* full: keep the time, lose the ghost */ } },
    wipe() { try { for (const k of Object.keys(store || {})) if (k.startsWith('loamline.')) store.removeItem(k); } catch { /* nothing to wipe */ } dirty = false; },
  };
}
