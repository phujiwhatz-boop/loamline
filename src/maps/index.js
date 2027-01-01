// The catalogue of mountains. Only this small file is read at start-up; heights, routes and trail shapes of a map are fetched when it is picked.
const rad = Math.PI / 180;
export const MAPS = [
  { id: 'northfork', name: 'Northfork', blurb: 'The home hill. Fir forest, dark loam, and a lake to fall into at the bottom.', size: 4096, lake: { x: 560, z: 1745, rx: 330, rz: 185 }, lakeY: 18,
    lifts: [['village', 'mid'], ['mid', 'summit']], pads: { summit: 34, upper: 38, mid: 40, yard: 36, park: 26, village: 90 },
    theme: { sun: [235 * rad, 24 * rad], sunColor: [1.0, 0.80, 0.56], treeline: [770, 880], crag: [790, 905], dens: {}, fog: 2.6e-4 },
    load: () => Promise.all([import('./northfork.js'), import('./northfork_plan.js')]) },
  { id: 'redshelf', name: 'Redshelf', blurb: 'Desert mesas and slickrock. No trees to hide behind, a lot of sky to fall through.', size: 4096, lake: null, lakeY: -40,
    lifts: [['village', 'summit']], pads: { summit: 46, shelf: 40, wash: 38, village: 90 },
    theme: { sun: [222 * rad, 33 * rad], sunColor: [1.0, 0.88, 0.70], haze: { cool: [0.36, 0.42, 0.56], warm: [1.25, 0.86, 0.56] }, fill: [1.75, 1.15, 0.78],
      look: { tree: [0.46, 0.58, 0.33], grass: [1.75, 1.35, 0.70], bush: [1.15, 1.25, 0.95], rock: [1.75, 0.95, 0.62], moss: 0 }, treeline: [2000, 2100], crag: [2000, 2100], fog: 1.5e-4, desert: true,
      dens: { conifer: 0.10, broadleaf: 0, fern: 0, grass: 0.45, rock: 1.0, bush: 1.0 }, wander: 0.55,
      tint: [[1.72, 1.08, 0.76], [2.1, 1.75, 1.5], [1.35, 1.25, 1.1], [1.42, 0.80, 0.52], [1.5, 0.98, 0.72]] },
    load: () => Promise.all([import('./redshelf.js'), import('./redshelf_plan.js')]) },
  { id: 'kettle', name: 'Kettle Pass', blurb: 'The big one. Snow on top, larch gold in the middle, a mile of vertical to lose.', size: 6144, lake: { x: -760, z: 2640, rx: 420, rz: 230 }, lakeY: 18,
    lifts: [['village', 'mid'], ['mid', 'upper'], ['upper', 'summit']], pads: { summit: 38, upper: 42, mid: 44, yard: 38, village: 90 },
    theme: { sun: [205 * rad, 30 * rad], sunColor: [1.0, 0.87, 0.70], treeline: [960, 1110], crag: [1080, 1260], fog: 1.7e-4, snow: [1180, 1330], larch: 1,
      dens: { conifer: 0.9 }, tint: [[1, 1, 1], [1, 1, 1], [1.05, 1.02, 0.85], [0.86, 0.96, 1.14], [0.9, 0.97, 1.08]] },
    load: () => Promise.all([import('./kettle.js'), import('./kettle_plan.js')]) },
];
