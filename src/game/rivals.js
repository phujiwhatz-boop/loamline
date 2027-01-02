// The locals: computer riders you can race. Each has a bike, a way of riding and a memory of how your races went.
import { clamp } from '../core/rng.js';

/** pace: how hard they corner. push: how fast they still pedal (m/s). wait: how long they sleep at the gate (s). About 1.25, 1.1, 1.0 and 0.94 times the gold time. */
export const LEVELS = [{ pace: 0.6, name: 'Easy', wait: 1.1 }, { pace: 0.85, name: 'Even', wait: 0.6 }, { pace: 1.12, name: 'Fast', wait: 0.3 }, { pace: 1.4, name: 'Pro', wait: 0.12 }];
const pushOf = pace => 6.5 + (pace - 0.6) * 9.4;

export const LOCALS = [
  { name: 'Marge', bike: 'torrent', color: 1, outfit: 0, quick: 0.05, line: -0.5, says: 'Steady as a truck. Never misses a braking point.' },
  { name: 'Dutch', bike: 'kestrel', color: 2, outfit: 1, quick: 0.08, line: 0, says: 'Quickest out of the gate.', wait: 0.3 },
  { name: 'Ollie', bike: 'rook', color: 0, outfit: 2, quick: -0.03, line: 0.6, tricks: true, says: 'Would rather look good than win.' },
  { name: 'Pike', bike: 'kestrel', color: 0, outfit: 2, quick: 0.03, line: 0.5, says: 'Hugs the inside. Will not move over.' },
  { name: 'Juno', bike: 'wren', color: 1, outfit: 1, quick: 0, line: -0.6, tricks: true, says: 'Brought a BMX. Flips everything.' },
  { name: 'Cass', bike: 'torrent', color: 0, outfit: 2, quick: 0.02, line: 0.3, says: 'Lives for the rough stuff.' },
  { name: 'Birdie', bike: 'kestrel', color: 1, outfit: 0, quick: -0.05, line: -0.3, says: 'Sunday rider. Chatty at the top.', wait: 1.6 },
  { name: 'Moss', bike: 'torrent', color: 2, outfit: 1, quick: -0.02, line: 0, says: 'Has ridden here since before the lift.' },
  { name: 'Teddy', bike: 'rook', color: 2, outfit: 0, quick: -0.06, line: 0.4, tricks: true, says: 'First season. Very keen.' },
  { name: 'Roux', bike: 'kestrel', color: 2, outfit: 2, quick: 0.06, line: -0.4, says: 'Counts pedal strokes.' },
  { name: 'Hank', bike: 'torrent', color: 1, outfit: 1, quick: 0.01, line: 0.6, says: 'Big bike, big lines.' },
  { name: 'Lark', bike: 'wren', color: 0, outfit: 0, quick: -0.01, line: 0.2, tricks: true, says: 'Pump track champion, by her own count.' },
];

/** n of them, quickest first on the grid, riding at about `pace`. */
export function pickBots(n, pace) {
  const lv = LEVELS.reduce((a, b) => Math.abs(b.pace - pace) < Math.abs(a.pace - pace) ? b : a);
  return LOCALS.slice().sort(() => Math.random() - 0.5).slice(0, n).sort((a, b) => b.quick - a.quick).map(q => {
    const p = clamp(pace * (1 + q.quick + (Math.random() - 0.5) * 0.05), 0.5, 1.45);
    return { name: q.name, says: q.says, pace: p, push: pushOf(p), wait: lv.wait * (q.wait ?? 1) * (0.6 + Math.random() * 0.8), line: q.line, tricks: !!q.tricks, look: { bike: q.bike, color: q.color, outfit: q.outfit } };
  });
}

/** Win or lose against each of them, kept in the save. Returns the one worth a line on the results board. */
export function settle(save, riders) {
  const book = (save.data.rivals ||= {}), me = riders.find(r => r.me); if (!me) return ''; let best = null;
  for (const r of riders) { if (r.me || !r.bot) continue; const b = (book[r.name] ||= [0, 0]); const won = me.time !== null && (r.time === null || me.time < r.time); b[won ? 0 : 1]++; if (!best || b[0] + b[1] > best.b[0] + best.b[1]) best = { r, b }; }
  save.touch(); if (!best || best.b[0] + best.b[1] < 2) return '';
  const [w, l] = best.b, n = best.r.name; return w > l ? `You lead ${n} ${w} to ${l}.` : w < l ? `${n} leads you ${l} to ${w}.` : `You and ${n} are level, ${w} each.`;
}
