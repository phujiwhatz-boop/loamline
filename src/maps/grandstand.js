// The race park. Same fields as northfork.js, plus race: how many start, how many lanes the gate has, and what sort of race it is.
const T = (kind, L, th, x = {}) => ({ kind, L, th, ...x });
export const SPECS = [
  { id: 'holeshot', name: 'Holeshot', grade: 'blue', color: '#2f6fb5', cruise: 11.8, half: 4.4, gmax: 0.24, berm: 1.5, load: 1.5, eMax: 1.3, rest: 0.8, race: { riders: 8, lanes: 8, kind: '4x' },
    blurb: 'Four-cross, wide enough for everybody. Win the gate or find another way round the next berm.',
    cycle: [T('roller', 3, 0), T('tabletop', 8, 0.40), T('stepdown', 9, 0.16, { h: 1.2 }), T('tabletop', 9, 0.42)] },
  { id: 'coin-flip', name: 'Coin Flip', grade: 'blue', color: '#2f6fb5', cruise: 9.4, half: 3.2, gmax: 0.24, berm: 1.0, load: 1.3, eMax: 1.1, rest: 0.5, race: { riders: 8, lanes: 4, kind: 'slalom' },
    blurb: 'Slalom. Left, right, left, right, all the way down, and no time to think in between.',
    cycle: [T('roller', 2, 0)] },
  { id: 'photo-finish', name: 'Photo Finish', grade: 'black', color: '#1b1b1d', cruise: 11.6, half: 2.4, gmax: 0.27, berm: 1.15, load: 1.5, eMax: 1.6, rest: 0.8, race: { riders: 8, lanes: 4, kind: 'dh' },
    blurb: 'The downhill. Rocks, drops and doubles from the top deck to the arena floor.',
    cycle: [T('rockgarden', 20, 0), T('drop', 7, 0, { h: 1.7 }), T('gap', 10, 0.44), T('rockgarden', 16, 0), T('stepdown', 11, 0.16, { h: 1.8 }), T('slab', 0, 0.5, { h: 2.2 })] },
  { id: 'main-event', name: 'Main Event', grade: 'black', color: '#1b1b1d', cruise: 12.0, half: 3.6, gmax: 0.24, berm: 1.45, load: 1.65, eMax: 1.8, rest: 0.75, race: { riders: 8, lanes: 6, kind: 'jump' },
    blurb: 'Head to head down a jump line. Whoever lets go of the brakes wins.',
    cycle: [T('tabletop', 11, 0.54), T('gap', 11, 0.54, { wood: 1 }), T('tabletop', 12, 0.56), T('stepup', 9, 0.58, { h: 0.7 })] },
  { id: 'boardwalk', name: 'Boardwalk', grade: 'green', color: '#3f8f4a', cruise: 9.6, half: 3.0, gmax: 0.2, berm: 1.15, load: 1.25, eMax: 0.9, rest: 0.5, clear: 0, woodberm: 2, race: { riders: 8, lanes: 6, kind: 'pump' },
    blurb: 'A sprint over planks and rollers. Pump everything, touch the brakes never.',
    cycle: [T('coaster', 4, 0, { h: 0.6 }), T('roller', 4, 0), T('bridge', 16, 0), T('coaster', 3, 0, { h: 0.7 }), T('tabletop', 5, 0.28, { wood: 1 })] },
];
