// Authoritative bike numbers. Metres, kg, N/m. Positions are bike-local (forward +Z, up +Y, left +X), unsagged.
const deg = Math.PI / 180;
// calm: how much of the chop a bike keeps from its rider, 0..1. grips_on / rolls_on: tyre grip and rolling drag by surface
// (forest floor, trail dirt, rock, grass, wood, gravel, water), 1 = the Kestrel.
export const BIKES = {
  torrent: { id: 'torrent', name: 'Torrent 200', kind: 'Downhill', blurb: 'Dual-crown race sled. Flattens everything, hates climbing.',
    wheelbase: 1.28, rF: 0.372, rR: 0.352, tireF: 0.032, tireR: 0.032, headAngle: 63 * deg, forkOffset: 0.052, forkTravel: 0.20, rearTravel: 0.20,
    dualCrown: true, bb: [0, 0.350, -0.195], pivot: [0, 0.405, -0.165], crank: 0.165, grips: { x: 0.395, y: 1.06, z: 0.235 }, saddle: [0, 0.80, -0.37],
    mass: 16.5, pop: 0.92, agility: 0.88, plush: 1.15, topPedal: 10.5, calm: 1.0, grips_on: [1.08, 0.97, 1.12, 1.05, 0.98, 1.08, 1], rolls_on: [0.85, 1.12, 0.80, 0.90, 1.12, 0.85, 0.9], likes: 'Irons out rocks and roots. Sluggish on smooth dirt and planks.', colors: ['#c8431f', '#1d3b34', '#d9d4c7'] },
  kestrel: { id: 'kestrel', name: 'Kestrel 160', kind: 'Enduro', blurb: 'Does all of it. Quick to turn, happy in the air.',
    wheelbase: 1.24, rF: 0.372, rR: 0.352, tireF: 0.031, tireR: 0.031, headAngle: 64 * deg, forkOffset: 0.044, forkTravel: 0.17, rearTravel: 0.16,
    dualCrown: false, bb: [0, 0.345, -0.185], pivot: [0, 0.395, -0.155], crank: 0.170, grips: { x: 0.390, y: 1.05, z: 0.225 }, saddle: [0, 0.82, -0.36],
    mass: 14.6, pop: 1.0, agility: 1.0, plush: 1.0, topPedal: 12.0, calm: 0.78, grips_on: [1, 1, 1, 1, 1, 1, 1], rolls_on: [1, 1, 1, 1, 1, 1, 1], likes: 'At home on everything, best at nothing.', colors: ['#3f5d6b', '#b9a25a', '#22252a'] },
  rook: { id: 'rook', name: 'Rook DJ', kind: 'Dirt jump', blurb: 'Hardtail. No forgiveness, all trick.',
    wheelbase: 1.07, rF: 0.335, rR: 0.335, tireF: 0.029, tireR: 0.029, headAngle: 69 * deg, forkOffset: 0.040, forkTravel: 0.10, rearTravel: 0.0,
    dualCrown: false, bb: [0, 0.315, -0.150], pivot: null, crank: 0.170, grips: { x: 0.375, y: 1.00, z: 0.215 }, saddle: [0, 0.62, -0.33],
    mass: 12.2, pop: 1.15, agility: 1.25, plush: 0.8, topPedal: 11.0, calm: 0.34, grips_on: [0.92, 1.04, 0.91, 0.92, 1.06, 0.92, 1], rolls_on: [1.25, 0.88, 1.20, 1.20, 0.85, 1.15, 1.1], likes: 'Quick on packed dirt and wood. Gets kicked about by rocks.', colors: ['#e4e0d6', '#7a1f24', '#2c4a3a'] },
  wren: { id: 'wren', name: 'Wren 20', kind: 'Dirt BMX', blurb: 'Tiny wheels, tall bars, no suspension. Spins like a coin, hates rocks.',
    wheelbase: 0.96, rF: 0.255, rR: 0.255, tireF: 0.027, tireR: 0.027, headAngle: 74.5 * deg, forkOffset: 0.030, forkTravel: 0.0, rearTravel: 0.0,
    dualCrown: false, bb: [0, 0.290, -0.125], pivot: null, crank: 0.170, grips: { x: 0.355, y: 0.925, z: 0.294 }, saddle: [0, 0.585, -0.255],
    mass: 11.0, pop: 1.18, agility: 1.36, plush: 0.72, topPedal: 10.0, calm: 0.0, grips_on: [0.82, 1.07, 0.80, 0.82, 1.10, 0.84, 0.9], rolls_on: [1.70, 0.82, 1.60, 1.55, 0.78, 1.40, 1.5], likes: 'Flies on packed dirt and wood. Rocks shake it to bits, grass and loam swallow the little wheels.', colors: ['#b3261e', '#d9d4c7', '#20242a'] },
};
export const BIKE_ORDER = ['kestrel', 'torrent', 'rook', 'wren'];
