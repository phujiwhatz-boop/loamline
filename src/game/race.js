// Everyone on one start line. Used for both a race against computer riders and a race in a lobby; the only difference is whose clock counts.
import { h, setText, toggle } from '../ui/dom.js';
import { project, formatTime } from './runs.js';
import { startGrid } from './grid.js';
import { createBike } from '../physics/bike.js';
import { createBot } from '../physics/bot.js';
import { BIKES } from '../bike/specs.js';
import { clamp } from '../core/rng.js';

const NAMES = ['Marge', 'Dutch', 'Wren', 'Ollie', 'Pike', 'Juno', 'Cass', 'Birdie', 'Moss', 'Teddy', 'Roux', 'Hank'];
const FINISH = 10, AFTER = 60;        // metres short of the end that count as the line; seconds the others get once somebody is home
const ord = n => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

export function pickBots(n, pace) {
  const names = NAMES.slice().sort(() => Math.random() - 0.5), bikes = Object.keys(BIKES);
  return Array.from({ length: n }, (_, i) => ({ name: names[i], pace: clamp(pace * (1 - 0.018 * i + Math.random() * 0.02), 0.7, 1.12), look: { bike: bikes[i % bikes.length], color: i % 3, outfit: (i + 1) % 3 } }));
}

export function createRace({ world, root, player, env, remotes, lobby, teleport, audio, save, onEnd, onAgain }) {
  let R = null; const pr = { s: 0, d: 0 }, hold = { steer: 0, throttle: 0, brakeF: 1, brakeR: 1, lean: 0, preload: false, whip: 0, spin: 0, flip: 0, grab: false, reset: false };
  const count = h('div', { class: 'race-count off', role: 'status' }), place = h('div', { class: 'race-place' }), list = h('ol', { class: 'race-list' }), side = h('div', { class: 'race-side off' }, place, list);
  const bTitle = h('h2', null), bList = h('ol', { class: 'board-list' }), bNote = h('p', null), again = h('button', { class: 'text-btn', type: 'button', onclick: () => onAgain() }, 'Race again'), done = h('button', { class: 'text-btn', type: 'button', onclick: () => { stop(); onEnd(); } }, 'Ride on');
  const board = h('section', { class: 'race-board off' }, bTitle, bList, bNote, h('div', { class: 'race-acts' }, again, done)); root.append(count, side, board);

  function stop() { if (!R) return; for (const r of R.riders) if (r.sim) remotes.remove(r.id); R = null; toggle(count, 'off', true); toggle(side, 'off', true); toggle(board, 'off', true); }
  /** o: {trail, riders: [{id, name, me?, pace?, look?}] in grid order, at?: local performance.now() of the gun (lobby race), simulate: run the bots here} */
  function begin(o) {
    stop(); const grid = startGrid(world, o.trail.id, o.riders.length), mine = o.riders.findIndex(r => r.me);
    R = { trail: o.trail, net: o.at !== undefined, at: o.at, clock: -4.2, last: 9, riders: o.riders.map((r, i) => ({ ...r, s: 0, time: null, slot: grid[i] })), first: null, over: false, t: 0, mineDone: false, hinted: 0 };
    const me = R; teleport(grid[mine], () => {
      if (R !== me) return; for (const r of R.riders) if (r.pace && o.simulate) {
        const sim = createBike(world, BIKES[r.look?.bike] || BIKES.kestrel); sim.setColliders?.((x, z, q, out) => env.collidersNear(x, z, q, out)); sim.guide = 1;
        const i = R.riders.indexOf(r), bot = createBot(world, sim, { pace: r.pace, vMax: 17.5 * r.pace, line: ((i % 3) - 1) * Math.min(0.7, (o.trail.width || 2) * 0.12) }); bot.start(o.trail.id, 0, false); sim.reset(r.slot); r.sim = sim; r.bot = bot;
        remotes.add(r.id, r.name, r.look, () => sim.state);
      }
    });
    toggle(side, 'off', false); toggle(board, 'off', true); toggle(count, 'off', false); setText(count, ''); list.__k = ''; toggle(again, 'hide', R.net && !lobby.host); audio.play('gate');
  }
  function finishMe(r) { const me = R; r.time = me.clock; me.mineDone = true; if (me.net) lobby.finish(r.time); const st = save.data.stats; st.races = (st.races || 0) + 1; if (!me.riders.some(q => q !== r && q.time !== null && q.time < r.time)) st.raceWins = (st.raceWins || 0) + 1; save.touch(); audio.play('bank', { n: 4 }); }
  /** Elbows: riders who overlap are eased apart sideways. Nobody gets knocked down by it. Each browser only moves the bikes it simulates. */
  function rub(dt) {
    for (const r of R.riders) { const sim = r.me ? player.sim : r.sim; if (!sim || sim.state.crashed || !sim.state.grounded || r.time !== null) continue; const p = sim.state.pos;
      for (const q of R.riders) { if (q === r || q.time !== null) continue; const o = (q.me ? player.sim.state : remotes.stateOf(q.id)); if (!o || o.crashed) continue; const dx = p.x - o.pos.x, dz = p.z - o.pos.z, d = Math.hypot(dx, dz); if (d > 1.6 || Math.abs(p.y - o.pos.y) > 1) continue;
        const v = Math.hypot(sim.vx, sim.vz) || 1, lx = sim.vz / v, lz = -sim.vx / v, side = dx * lx + dz * lz, w = 0.85 - Math.abs(side); if (w <= 0) continue; const a = (side === 0 ? (r.id < q.id ? 1 : -1) : Math.sign(side)) * w * 9 * (1 - d / 1.6) * dt; sim.vx += lx * a; sim.vz += lz * a; } }
  }
  const sorted = () => R.riders.slice().sort((a, b) => a.time !== null || b.time !== null ? (a.time ?? 1e9) - (b.time ?? 1e9) : b.s - a.s);
  function paint() {
    const o = sorted(), pos = o.findIndex(r => r.me) + 1, lead = o[0]; setText(place, `${ord(pos)} of ${o.length}`);
    const row = (r, i) => r.time !== null ? formatTime(r.time) : r.gone ? 'out' : i === 0 || R.clock < 2 ? '' : lead.time !== null ? '' : '+' + Math.max(0, lead.s - r.s).toFixed(0) + ' m';
    const key = o.map((r, i) => r.id + row(r, i)).join('|'); if (list.__k !== key) { list.__k = key; list.replaceChildren(...o.map((r, i) => h('li', { class: r.me ? 'me' : '' }, h('span', null, r.name), h('b', null, row(r, i))))); }
    if (R.mineDone || R.over) {
      setText(bTitle, R.over ? (pos === 1 ? 'You won' : `You finished ${ord(pos)}`) : `${ord(pos)} so far`); setText(bNote, R.over ? R.trail.name : 'Waiting for the others to come home');
      if (bList.__k !== key) { bList.__k = key; bList.replaceChildren(...o.map(r => h('li', { class: r.me ? 'me' : '' }, h('span', null, r.name), h('b', null, r.time !== null ? formatTime(r.time) : R.over ? 'did not finish' : 'riding')))); } toggle(board, 'off', false); toggle(side, 'off', true);
    }
  }
  return {
    begin, stop, get on() { return !!R; }, get active() { return !!R && !R.over && !R.mineDone; }, get racing() { return R; },
    /** True while the gate is up: the bike stands on its brakes whatever the player presses. */
    get held() { return !!R && R.clock < 0; }, hold,
    bots() { const o = {}; if (R) for (const r of R.riders) if (r.sim) o[r.id] = r.sim.state; return o; },
    results(map) { if (!R) return; for (const r of R.riders) if (map[r.id] && r.time === null) r.time = map[r.id].time; },
    gone(id) { const r = R?.riders.find(q => q.id === id); if (r) r.gone = true; },
    update(dt, paused) {
      if (!R) return; if (R.net) R.clock = (performance.now() - R.at) / 1000; else if (!paused) R.clock += dt;
      if (paused && !R.net) return;
      const left = Math.ceil(-R.clock); if (left !== R.last) { R.last = left; if (left > 0 && left <= 3) { setText(count, String(left)); count.classList.remove('hit'); void count.offsetWidth; count.classList.add('hit'); audio.play('tick'); } if (left === 0) { setText(count, 'Go'); audio.play('gate'); } if (left < 0) toggle(count, 'off', true); }
      const L = R.trail.length; if (R.clock > 1) rub(Math.min(0.05, dt));
      for (const r of R.riders) {
        if (r.sim) { const i = R.clock < 0 || r.time !== null ? hold : r.bot.update(Math.min(0.05, dt)); r.sim.step(Math.min(0.05, dt), i); }
        const st = r.me ? player.sim.state : remotes.stateOf(r.id); if (!st || R.clock < 0 || r.time !== null || r.gone) continue;
        project(R.trail, st.pos.x, st.pos.z, r.s, 45, pr); if (pr.d < 30) r.s = Math.max(r.s - 30, pr.s);
        if (r.me) { R.lost = pr.d > 30 ? (R.lost || 0) + dt : 0; }
        if (r.s >= L - FINISH) { if (r.me) finishMe(r); else if (r.sim) { r.time = R.clock; if (R.net) lobby.finish(r.time, r.id); } }      // friends report their own time
      }
      if (R.first === null && R.riders.some(r => r.time !== null)) R.first = R.clock;
      if (!R.over && (R.riders.every(r => r.time !== null || r.gone) || (R.first !== null && R.clock > R.first + AFTER))) R.over = true;
      if ((R.t -= dt) < 0) { R.t = 0.25; paint(); }
    },
  };
}
