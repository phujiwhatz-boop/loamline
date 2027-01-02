// The contest hill. Same fields as poplar.js; reach: metres of flight the jump builder may plan for. lead: metres of start hill before the first lip. contest: judges score the run at the bottom.
const T = (kind, L, th, x = {}) => ({ kind, L, th, ...x }), P = { park: 1, sculpt: 1, berm: 1, runout: 1, fill: 9, reach: 90, lead: 92, contest: 1 };
export const SPECS = [
  { ...P, id: 'calf-crossing', name: 'Calf Crossing', grade: 'blue', color: '#2f6fb5', cruise: 12, half: 2.4, gmax: 0.5, load: 1.4, eMax: 3, rest: 0.9, tower: 1.1,
    blurb: 'The small one, which is to say the size of a bus. All tables, so nothing bites if you come up short.',
    cycle: [T('tabletop', 2.2, 0.66), T('tabletop', 2.5, 0.70)] },
  { ...P, id: 'milk-run', name: 'Milk Run', grade: 'black', color: '#1b1b1d', cruise: 16, half: 2.6, gmax: 0.5, load: 1.4, eMax: 3, rest: 0.8, tower: 1.1,
    blurb: 'Two seconds of air, again and again. The line to learn a double on.',
    cycle: [T('tabletop', 3.9, 0.74), T('gap', 4.1, 0.76)] },
  { ...P, id: 'holy-cow', name: 'Holy Cow', grade: 'black', color: '#1b1b1d', cruise: 19, half: 2.7, gmax: 0.5, load: 1.4, eMax: 3, rest: 0.8, tower: 1.1,
    blurb: 'The trick line. Lips like walls throw you straight up, and there is nothing to do up there except show off.',
    cycle: [T('gap', 6.4, 0.89), T('tabletop', 6.8, 0.91)] },
  { ...P, id: 'udder-chaos', name: 'Udder Chaos', grade: 'doubleblack', color: '#1b1b1d', cruise: 21, half: 3.0, gmax: 0.5, load: 1.4, eMax: 3, rest: 0.7, tower: 1.1,
    blurb: 'Doubles you could drive a tractor through. Thirty metres, lip to landing, one after another.',
    cycle: [T('gap', 6.4, 0.78), T('gap', 6.8, 0.80)] },
  { ...P, id: 'over-the-moon', name: 'Over the Moon', grade: 'doubleblack', color: '#1b1b1d', cruise: 26, half: 3.6, gmax: 0.5, load: 1.4, eMax: 3, rest: 0.6, tower: 1.1,
    blurb: 'The biggest jumps in the game. Named after what the cow did.',
    cycle: [T('gap', 9.0, 0.80), T('gap', 9.6, 0.82)] },
];
