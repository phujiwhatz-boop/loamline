import { MAP, saveKey } from '../maps/current.js';
// Long-running goals. Each reads a number out of saved progress and compares it with a target.
const sum = (o, re) => Object.entries(o).reduce((a, [k, v]) => a + (re.test(k) ? v : 0), 0);
export const isJump = f => f.type === 'tabletop' || f.type === 'gap' || f.type === 'stepdown' || f.type === 'stepup';

export function buildChallenges(world, save, tokenCount) {
  const d = save.data, st = d.stats, c = d.counts;
  const tables = t => t.features.filter(f => f.type === 'tabletop').length;
  // A dozen tables is a stiff but fair test; the longest jump line has far more than that.
  const jumpTrail = world.trails.filter(tables).sort((a, b) => Math.abs(tables(a) - 12) - Math.abs(tables(b) - 12))[0] || world.trails[0];
  const done = g => world.trails.filter(t => t.grade === g && d.best[t.id]).length;
  const flag = k => st[k] ? 1 : 0;
  return [
    { id: 'first', name: 'First tracks', text: 'Ride any trail from gate to finish', goal: 1, value: () => Math.min(1, st.runs) },
    { id: saveKey('tables'), tables: true, name: `Clean ${jumpTrail.name}`, text: `Clear every tabletop on ${jumpTrail.name} without casing one`, goal: 1, value: () => flag(saveKey('cleanTables')), trail: jumpTrail.id },
    { id: 'whip', name: 'Sideways', text: 'Whip for 30 metres in total', goal: 30, unit: 'm', value: () => st.whipM },
    { id: 'back', name: 'Upside down', text: 'Land a backflip', goal: 1, value: () => sum(c, /back ?flip/i) },
    { id: 'front', name: 'Over the bars, on purpose', text: 'Land a front flip', goal: 1, value: () => sum(c, /front ?flip/i) },
    { id: 'spin', name: 'Full turn', text: 'Land three 360s', goal: 3, value: () => sum(c, /360|540|720|1080/) },
    { id: 'tailwhip', name: 'Kick it round', text: 'Land a tailwhip', goal: 1, value: () => sum(c, /tailwhip/i) },
    { id: 'double', name: 'Twice is nice', text: 'Land a double flip', goal: 1, value: () => sum(c, /(double|triple|quad) ?(back|front)/i) },
    { id: 'chain', name: 'Four in a row', text: 'Chain four tricks before the clock runs out', goal: 4, value: () => st.bestCombo },
    { id: 'air', name: 'Hang time', text: 'Stay off the ground for 2.5 seconds and land it', goal: 2.5, unit: 's', value: () => st.bestAir },
    { id: 'pump', name: 'Pump track lungs', text: 'Pump 50 rollers and backsides', goal: 50, value: () => st.pumps },
    { id: 'carve', name: 'Rail rider', text: 'Carve 40 berms from entry to exit', goal: 40, value: () => st.carves },
    { id: 'speed', name: 'Top gear', text: 'Reach 70 km/h', goal: 70, unit: 'km/h', value: () => st.topSpeed * 3.6 },
    { id: 'black', name: 'Steep enough', text: 'Finish a black or double black trail', goal: 1, value: () => done('black') + done('doubleblack') },
    { id: 'clean', name: 'Rubber side down', text: 'Drop 600 metres without crashing or resetting', goal: 600, unit: 'm', value: () => st.cleanDrop || 0 },
    { id: 'gold', name: 'Three golds', text: 'Win gold on three different trails', goal: 3, value: save.golds },
    { id: saveKey('all'), name: `Know ${MAP.name}`, text: `Finish every trail on ${MAP.name}`, goal: world.trails.length, value: () => world.trails.filter(t => d.best[t.id]).length },
    { id: saveKey('tokens'), name: 'Loam collector', text: `Find every gold token and viewpoint on ${MAP.name}`, goal: tokenCount, value: () => Object.keys(d.tokens).length },
  ];
}
export function checkChallenges(list, save, emit) {
  for (const ch of list) if (!save.data.done[ch.id] && ch.value() >= ch.goal) { save.data.done[ch.id] = 1; save.touch(); emit('challenge', ch); }
}
