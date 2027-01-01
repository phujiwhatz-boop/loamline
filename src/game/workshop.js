// The workshop: what can be bolted to a bike, what it does to the ride, what it costs, and how the result is described to other players.
// No DOM and no three.js in here, so the tests and the network code can use it as it is.
import { BIKES } from '../bike/specs.js';
import { MAPS } from '../maps/index.js';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// Effects are small offsets: plush, pop, agility, grip, roll (lower is faster), brake and power are added to 1-ish factors, top in m/s,
// mass in kg, fork and rear travel in metres, wide and rise in metres at the bar.
const o = (id, name, price, text, fx = {}) => ({ id, name, price, text, fx }), STOCK = text => o('stock', 'As built', 0, text);
export const SLOTS = [
  { id: 'fork', name: 'Fork', needsFork: true, options: [STOCK('The fork it came with.'),
    o('firm', 'Firm damper', 0, 'Holds you up on lips, passes on more of the rocks.', { pop: .04, plush: -.06 }),
    o('short', 'Short travel', 0, '20 mm less. Sharper, and it will tell you about it.', { travelF: -.02, agility: .03, plush: -.04, pop: .01 }),
    o('coil', 'Coil conversion', 700, 'Black legs, soft first inch. Swallows square edges.', { plush: .07, mass: .35 }),
    o('factory', 'Factory race', 1800, 'Violet legs. More give and more support at once.', { plush: .07, pop: .035, mass: -.1 })] },
  { id: 'shock', name: 'Shock', needsRear: true, options: [STOCK('The shock it came with.'),
    o('firm', 'Firm tune', 0, 'Pumps and pedals better, lands harder.', { pop: .04, plush: -.05, power: .02 }),
    o('coil', 'Coil', 700, 'Glued to the ground, a little lazy off it.', { plush: .07, grip: .01, pop: -.02, mass: .3 }),
    o('factory', 'Factory race', 1800, 'Everything the coil does, without the weight.', { plush: .06, pop: .035, grip: .01 })] },
  { id: 'wheels', name: 'Wheels', options: [STOCK('Strong, a bit heavy.'),
    o('light', 'Light alloy', 800, 'Bright spokes, quicker to lean over.', { agility: .03, mass: -.4, roll: -.02 }),
    o('carbon', 'Carbon', 2200, 'Gold hubs, black spokes. Light, stiff and fast rolling.', { agility: .05, mass: -.7, roll: -.08 })] },
  { id: 'tyres', name: 'Tyres', options: [STOCK('A bit of everything.'),
    o('fast', 'Low knob', 0, 'Rolls fast, lets go sooner.', { roll: -.12, grip: -.05 }),
    o('mud', 'Spike', 0, 'Tall knobs that bite in loam and drag on hardpack.', { grip: .05, roll: .15 }),
    o('race', 'Soft race', 1200, 'Sticky rubber that still rolls.', { grip: .05, roll: -.07 })] },
  { id: 'brakes', name: 'Brakes', options: [STOCK('They stop.'),
    o('four', 'Four piston', 600, 'Gold calipers, stronger at the lever.', { brake: .12 }),
    o('race', 'Race calipers', 1400, 'Red calipers. Brake later, for less time.', { brake: .25, mass: .1 })] },
  { id: 'drive', name: 'Drivetrain', options: [STOCK('Middle of the road gearing.'),
    o('tall', 'Tall ring', 0, 'Keeps pulling at speed, slower to get going.', { top: 1, power: -.05 }),
    o('light', 'Light cassette', 900, 'Quicker out of corners.', { power: .06, mass: -.2 }),
    o('race', 'Race drivetrain', 1900, 'Gold chain and cassette. Quicker everywhere you pedal.', { power: .14, top: .9, mass: -.3 })] },
  { id: 'bars', name: 'Bars', options: [STOCK('Standard width and rise.'),
    o('wide', 'Wide', 0, '30 mm more bar. Calmer when it gets rough, slower to flick.', { wide: .015, plush: .025, agility: -.025 }),
    o('narrow', 'Cut down', 0, '40 mm less bar. Flicks faster, less to hold on to.', { wide: -.02, agility: .035, plush: -.025 }),
    o('high', 'High rise', 0, 'Easier to lift the front and pop.', { rise: .025, pop: .025, agility: -.01 }),
    o('ti', 'Titanium', 900, 'Bare metal with a little spring in it.', { plush: .03, pop: .015, mass: -.15 })] },
  { id: 'saddle', name: 'Saddle', options: [STOCK('Out of the way.'),
    o('low', 'Slammed', 0, 'Right down on the frame. More room to move, worse to pedal.', { agility: .02, power: -.03, seat: -.03 }),
    o('tall', 'Raised', 0, 'Better pedalling, more in the way.', { agility: -.02, power: .03, seat: .035 }),
    o('dropper', 'Race dropper', 700, 'Up when you pedal, gone when you do not.', { power: .035, agility: .01 })] },
  { id: 'grips', name: 'Grips', options: [STOCK('Ribbed rubber.'), o('gum', 'Soft gum', 300, 'Takes the buzz out of your hands.', { plush: .02 })] },
  { id: 'pedals', name: 'Pedals', options: [STOCK('Flat, pinned.'), o('wide', 'Big platform', 400, 'More to stand on, more to push off.', { pop: .02, power: .01 })] },
  { id: 'frame', name: 'Frame tune', options: [STOCK('Ridden as designed.'),
    o('lively', 'Lively', 0, 'Springs off everything.', { pop: .04, plush: -.04 }),
    o('planted', 'Planted', 0, 'Sits into the trail and stays there.', { plush: .04, grip: .01, agility: -.03 }),
    o('light', 'Light layup', 2600, 'The good carbon. Lighter and quicker to turn.', { mass: -.9, agility: .03, pop: .02 })] },
];
const fits = (s, b) => (!s.needsRear || b.rearTravel > 0) && (!s.needsFork || b.forkTravel > 0);
export const slotsFor = id => SLOTS.filter(s => fits(s, BIKES[id]));
const optionOf = (slot, id) => slot.options.find(q => q.id === id) || slot.options[0];

/** Base spec + { slot: option } -> the spec the simulator gets. Pure, and bounded: no pile of parts leaves the range the physics was tuned in. */
export function specWith(base, parts = {}) {
  const t = {}; for (const s of SLOTS) { if (!fits(s, base)) continue; const fx = optionOf(s, parts?.[s.id]).fx; for (const k in fx) t[k] = (t[k] || 0) + fx[k]; }
  const f = (k, lo, hi) => clamp(t[k] || 0, lo, hi), wide = f('wide', -.02, .015), rise = f('rise', 0, .025), seat = f('seat', base.dualCrown ? -.01 : -.03, .035);
  return { ...base, plush: base.plush * (1 + f('plush', -.14, .16)), pop: base.pop * (1 + f('pop', -.08, .12)), agility: base.agility * (1 + f('agility', -.08, .12)),
    mass: base.mass + f('mass', -2, 1), topPedal: base.topPedal + f('top', 0, 1.2), grip: 1 + f('grip', -.05, .07), roll: 1 + f('roll', -.2, .15), brake: 1 + f('brake', 0, .25), power: 1 + f('power', -.08, .2),
    forkTravel: base.forkTravel + (base.forkTravel > .12 ? f('travelF', -.02, 0) : 0),
    grips: { x: base.grips.x + wide, y: base.grips.y + rise + wide * .087, z: base.grips.z - wide * .14 }, saddle: [base.saddle[0], base.saddle[1] + seat, base.saddle[2]], wide, rise, seat };
}

// ---- looks
export const PAINT = ['#d9d4c7', '#9aa3a6', '#5d6468', '#1d1f22', '#7a1f24', '#c0281f', '#e0561b', '#f0a21a', '#f4d33c', '#b9a25a', '#7d8f3a', '#2f7a43', '#1d3b34', '#2aa39a', '#4aa3d8', '#2456a8', '#3f5d6b', '#4b3b8f', '#a3478f', '#ef8fb0'];
export const ZONES = [['frame', 'Frame'], ['decal', 'Decals'], ['fork', 'Fork'], ['rim', 'Rims'], ['wall', 'Tyre walls'], ['bar', 'Bar'], ['grip', 'Grips'], ['saddle', 'Saddle'], ['pedal', 'Pedals'], ['accent', 'Accents']];
const HEX = /^#[0-9a-f]{6}$/i;
/** Anything that did not come from this browser goes through here first. Always returns a complete, harmless look. */
export function cleanLook(l) {
  const b = Object.hasOwn(BIKES, l?.bike) ? l.bike : 'kestrel', c = {}, p = {}; for (const [z] of ZONES) if (typeof l?.c?.[z] === 'string' && HEX.test(l.c[z])) c[z] = l.c[z];
  for (const s of slotsFor(b)) { const q = s.options.find(q => q.id === l?.p?.[s.id]); if (q && q.id !== 'stock') p[s.id] = q.id; }
  return { bike: b, color: clamp(l?.color | 0, 0, 2), c, p, n: typeof l?.n === 'string' || typeof l?.n === 'number' ? String(l.n).replace(/\D/g, '').slice(0, 3) : '', outfit: clamp(l?.outfit | 0, 0, 2) };
}
export const partsOf = (save, id) => ({ ...save.data.parts[id] });
/** Small JSON for the network and for rig.setLook: bike, factory colour, c colours by zone, p parts, n plate number, outfit. About 450 bytes at most. */
export function bikeLook(save, id = save.data.bike) { const k = save.data.looks[id] || {}; return cleanLook({ bike: id, color: save.data.colour[id] || 0, c: k.c, p: save.data.parts[id], n: k.n, outfit: save.data.outfit }); }

// ---- money
const MEDAL = { bronze: 80, silver: 180, gold: 350 }, TOKEN = 40, FINISH = 50, RACE = 80, WIN = 120;
/** What someone who already has a save has earned so far. Everyone gets enough for one small thing. */
export function startingPoints(save) {
  const s = save.data.stats; let n = 300 + (s.tricks || 0) * 6 + (s.dist || 0) / 1000 * 15 + (s.pumps || 0) * .5 + (s.carves || 0) * 2 + (s.races || 0) * RACE + (s.raceWins || 0) * WIN;
  MAPS.forEach((m, i) => { for (const b of Object.values(save.bestOn(m.id, i === 0))) n += MEDAL[b.medal] || 30; }); n += Object.keys(save.data.tokens).length * TOKEN;
  return Math.round(Math.min(5000, n) / 10) * 10;
}
/** refit(parts?) is called whenever the bike on the stand has to change; with parts it is only a preview. */
export function createWorkshop(save, { refit = () => {}, onEarn = () => {} } = {}) {
  const d = save.data, W = d.wallet;
  if (!W.open) { W.open = 1; W.earned = startingPoints(save); W.races = d.stats.races || 0; W.wins = d.stats.raceWins || 0; MAPS.forEach((m, i) => { for (const [t, b] of Object.entries(save.bestOn(m.id, i === 0))) d.paid[m.id + ':' + t] = MEDAL[b.medal] || 0; }); save.touch(); }
  const key = (s, q) => s + '.' + q, ws = {
    get points() { return Math.max(0, Math.floor(W.earned - W.spent + ((d.stats.races || 0) - (W.races || 0)) * RACE + ((d.stats.raceWins || 0) - (W.wins || 0)) * WIN)); },      // races are counted in the stats, so they pay by themselves,
    earn(n) { n = Math.round(n); if (n > 0) { W.earned += n; save.touch(); onEarn(n); } return n; },
    /** A finished line, a finished trail (each medal pays once per trail), a token. All return what was paid. */
    banked: total => ws.earn(Math.min(150, total / 80)), token: () => ws.earn(TOKEN),
    finished(map, trail, medal) { const k = map + ':' + trail, m = MEDAL[medal] || 0, more = Math.max(0, m - (d.paid[k] || 0)); if (more) d.paid[k] = m; return ws.earn(FINISH + more); },
    owns(slot, opt) { const q = optionOf(SLOTS.find(s => s.id === slot), opt); return !q.price || !!d.owned[key(slot, opt)]; },
    fitted: (id, slot) => optionOf(SLOTS.find(s => s.id === slot), d.parts[id]?.[slot]).id,
    buy(slot, opt) { const q = optionOf(SLOTS.find(s => s.id === slot), opt); if (ws.owns(slot, opt)) return true; if (ws.points < q.price) return false; W.spent += q.price; d.owned[key(slot, opt)] = 1; save.touch(); return true; },
    fit(id, slot, opt) { if (!ws.owns(slot, opt)) return false; (d.parts[id] ||= {})[slot] = opt; save.touch(); refit(); return true; },
    preview(id, slot, opt) { refit({ ...partsOf(save, id), [slot]: opt }); }, endPreview() { refit(); },
    colour: (id, zone) => d.looks[id]?.c?.[zone] || null,
    paint(id, zone, hex) { const k = d.looks[id] ||= {}; k.c ||= {}; if (hex) k.c[zone] = hex; else delete k.c[zone]; save.touch(); refit(); },
    number: id => d.looks[id]?.n || '', setNumber(id, n) { (d.looks[id] ||= {}).n = String(n).replace(/\D/g, '').slice(0, 3); save.touch(); refit(); },
  };
  return ws;
}
