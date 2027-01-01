// Starting grid: where each rider stands before the gate drops.
const tp = {};
/** n spawn slots behind trail `trailId`'s start line, front row first, each {x, z, heading}. Rows of `lanes` riders across the tread, the next row half a bike off behind them. */
export function startGrid(world, trailId, n = 8) {
  const t = world.trails[trailId], race = t.spec?.race, half = t.half[3] - 0.45, lanes = Math.max(1, Math.min(race?.lanes || 99, Math.floor(half * 2 / 1.0) + 1)), out = [];
  world.trailPoint(trailId, 2, tp); const l = Math.hypot(tp.tx, tp.tz), ux = tp.tx / l, uz = tp.tz / l, heading = Math.atan2(ux, uz);
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / lanes), k = i % lanes, cols = Math.min(lanes, n - row * lanes), pitch = cols > 1 ? Math.min(half * 2 / (lanes - 1 || 1), 1.3) : 0;
    const c = k % 2 ? (k + 1) / 2 : -k / 2, d = (c - (cols % 2 ? 0 : 0.5)) * pitch, back = row * 2.6 - 0.9;      // best lanes first: middle, then outwards
    out.push({ x: tp.x - ux * back + uz * d, z: tp.z - uz * back - ux * d, heading });
  }
  return out;
}
/** Arc length of the start line and of the finish line, the same ones the clock uses. */
export const raceLine = t => ({ start: 5, finish: t.length - 10 });
