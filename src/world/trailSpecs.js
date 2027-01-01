// What each trail is supposed to feel like. The builder reads these; the routing lives in trailPlan.js.
// cruise: speed a competent rider settles at (m/s). half: tread half width. gmax: steepest unbuilt grade.
// berm: scale on berm height. cycle: feature order on the straights. rest: seconds between features.
const T = (kind, L, th, x = {}) => ({ kind, L, th, ...x });
export const SPECS = [
  { id: 'long-division', name: 'Long Division', grade: 'black', color: '#1b1b1d', cruise: 11.8, half: 1.7, gmax: 0.24, berm: 1.35, load: 1.55, eMax: 1.6, rest: 0.9,
    blurb: 'Down the spine of the spur, one stacked berm into the next. Look up, there is always another wall coming.',
    cycle: [T('tabletop', 9, 0.42), T('stepdown', 11, 0.16, { h: 1.8 }), T('roller', 2), T('gap', 10, 0.42)] },
  { id: 'fine-print', name: 'Fine Print', grade: 'black', color: '#1b1b1d', cruise: 8.6, half: 1.0, gmax: 0.27, berm: 0.85, load: 1.3, eMax: 1.4, rest: 0.8,
    blurb: 'Rock, ledges and ladder drops. Read it before you agree to it.',
    cycle: [T('rockgarden', 22), T('drop', 5.5, 0, { h: 1.3 }), T('rockgarden', 16), T('bridge', 15), T('drop', 7, 0, { h: 1.9 }), T('stepdown', 8, 0.12, { h: 1.5 })] },
  { id: 'easement', name: 'Easement', grade: 'green', color: '#3f8f4a', cruise: 8.6, half: 1.7, gmax: 0.13, berm: 1.0, load: 1.2, eMax: 0.9, rest: 0.7,
    blurb: 'The way everybody comes down first. Rollers, round berms, no surprises.',
    cycle: [T('roller', 4), T('roller', 5), T('bridge', 14), T('roller', 3), T('tabletop', 4.5, 0.24)] },
  { id: 'load-bearing', name: 'Load Bearing', grade: 'doubleblack', color: '#1b1b1d', cruise: 15.6, half: 2.1, gmax: 0.27, berm: 1.25, load: 1.6, eMax: 2.4, rest: 1.0,
    blurb: 'The pro line. Doubles the size of buses, spaced so there is no time to think about it.',
    cycle: [T('gap', 15, 0.42), T('gap', 18, 0.44), T('stepdown', 18, 0.16, { h: 2.8 }), T('gap', 21, 0.46), T('stepup', 14, 0.52, { h: 0.9 }), T('gap', 22, 0.44)] },
  { id: 'night-shift', name: 'Night Shift', grade: 'green', color: '#3f8f4a', cruise: 8.8, half: 1.6, gmax: 0.135, berm: 1.0, load: 1.2, eMax: 0.9, rest: 0.7,
    blurb: 'Long, quiet and mostly in the trees. Pump it and you will not need the pedals.',
    cycle: [T('roller', 5), T('tabletop', 4.5, 0.24), T('roller', 4), T('bridge', 16), T('roller', 3)] },
  { id: 'carry-the-one', name: 'Carry the One', grade: 'blue', color: '#2f6fb5', cruise: 11.2, half: 1.8, gmax: 0.17, berm: 1.1, load: 1.5, eMax: 1.15, rest: 0.9,
    blurb: 'Tabletops end to end. Every one rolls, every one is better if you do not.',
    cycle: [T('tabletop', 6, 0.36), T('tabletop', 7.5, 0.42), T('tabletop', 9, 0.44), T('roller', 3), T('stepdown', 8, 0.14, { h: 1.2 }), T('tabletop', 8, 0.44)] },
  { id: 'tailings', name: 'Tailings', grade: 'black', color: '#1b1b1d', cruise: 12.8, half: 1.8, gmax: 0.24, berm: 1.2, load: 1.55, eMax: 1.7, rest: 1.0, wallride: 3,
    blurb: 'Old quarry spoil: hips, wallrides and doubles cut into the bank.',
    cycle: [T('gap', 11, 0.44), T('tabletop', 12, 0.46, { hip: true }), T('stepup', 10, 0.5, { h: 0.7 }), T('stepdown', 13, 0.16, { h: 2.0 }), T('gap', 13, 0.46, { hip: true })] },
  { id: 'surplus', name: 'Surplus', grade: 'blue', color: '#2f6fb5', cruise: 10.6, half: 1.8, gmax: 0.17, berm: 1.15, load: 1.45, eMax: 1.1, rest: 0.8, wallride: 5,
    blurb: 'More berms than anyone asked for, all the way to the lake road.',
    cycle: [T('roller', 3), T('tabletop', 6.5, 0.38), T('tabletop', 8, 0.42), T('stepdown', 7.5, 0.13, { h: 1.1 }), T('roller', 4)] },
  { id: 'short-notice', name: 'Short Notice', grade: 'black', color: '#1b1b1d', cruise: 10.6, half: 2.2, gmax: 0.15, berm: 1.2, load: 1.7, eMax: 1.5, rest: 0.6,
    blurb: 'Slopestyle above the village. Lips are steep, landings are close, people are watching.',
    cycle: [T('tabletop', 7.5, 0.56), T('gap', 7, 0.56), T('tabletop', 8.5, 0.56), T('stepup', 7, 0.6, { h: 0.6 }), T('tabletop', 8, 0.58, { hip: true })] },
];
