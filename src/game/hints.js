// First-minute teaching. Each lesson appears once, at the moment it is useful, one at a time,
// and goes away as soon as the player does the thing.
import { isJump } from './challenges.js';

const WORDS = {
  keyboard: { pedal: ['W'], steer: [['A'], ' ', ['D']], brake: ['S'], pop: ['Space'], flip: ['S'], whip: [['Q'], ' or ', ['E']], tail: ['Z'], bars: ['B'], reset: ['R'], map: ['M'], lift: ['T'] },
  gamepad: { pedal: ['RT'], steer: ['Left stick'], brake: ['LT'], pop: ['A'], flip: ['Left stick down'], whip: [['LB'], ' or ', ['RB']], tail: ['Right stick click'], bars: ['Left stick click'], reset: ['D-pad down'], map: ['View'], lift: ['D-pad up'] },
  touch: { pedal: ['Pedal'], steer: ['Left thumb'], brake: ['Brake'], pop: ['Pop'], flip: ['Left thumb down'], whip: [['Whip left'], ' or ', ['Whip right']], reset: ['Reset'], map: ['Menu'], lift: ['Menu'] },
};
export function createHints(save, input, hud) {
  const seen = save.data.hints, did = { land: 0, pump: 0, carve: 0, crash: 0 };
  let cur = null, t = 0, gap = 1.2, ride = 0, liftOn = false;
  const w = k => { const v = WORDS[input.device]?.[k] || WORDS.keyboard[k]; return Array.isArray(v[0]) ? v : [v]; };
  const ahead = (c, test, d) => c.trail && c.near && c.trail.features.find(f => test(f) && f.s0 > c.near.s + 6 && f.s0 < c.near.s + d);
  const LESSONS = [
    { id: 'pedal', when: c => c.s.speed < 2.5, text: () => ['Hold ', ...w('pedal'), ' to pedal, ', ...w('steer'), ' to steer'], done: c => c.s.speed > 5, max: 14 },
    { id: 'berm', when: c => c.s.speed > 4 && ahead(c, f => f.type === 'berm', 30), text: () => ['Keep turning until the berm runs out and it carries you round'], done: () => did.carve > 0, max: 6 },
    { id: 'park', when: c => c.trail?.spec?.park && c.near?.s < 14, text: () => ['Dirt jumps: roll in and you pump by yourself, no keys needed. Your hands are free for tricks'], done: c => c.near?.s > 60, max: 9 },
    { id: 'contest', when: c => c.trail?.spec?.contest && c.near?.s < 30, text: () => ['Three seconds of air: hold ', ...w('flip'), ' for a double flip, ', ...w('tail'), ' for a tailwhip, ', ...w('bars'), ' for a barspin. Mix them'], done: c => c.near?.s > 100, max: 10 },
    { id: 'pop', when: c => c.s.speed > 5 && ahead(c, isJump, 55), text: () => ['Hold ', ...w('pop'), ' before the lip, let go on it to pop'], done: (c) => c.s.airTime > 0.5, max: 7 },
    { id: 'brake', when: c => c.s.speed > 15 && !c.trail?.spec?.park, text: () => [...w('brake'), ' to brake. Do it before the turn, not in it'], done: c => c.s.brakeR > 0.4, max: 5 },
    { id: 'pump2', when: c => c.s.speed > 4 && ahead(c, f => f.type === 'roller', 26), text: () => ['Rollers: keep ', ...w('pedal'), ' held and you pump them for speed. Add ', ...w('pop'), ' through the dips for more'], done: () => did.pump > 1, max: 7 },
    { id: 'pump3', when: c => did.pump > 1 && c.s.speed > 5 && ahead(c, f => f.type === 'berm', 24), text: () => ['Berms pump too. Hold ', ...w('pop'), ' while you lean and you come out faster'], done: () => false, max: 5 },
    { id: 'flip', when: () => did.land >= 2, text: () => ['In the air, hold ', ...w('flip'), ' for a backflip. Let go to land'], done: c => Math.abs(c.s.trick?.flip || 0) > 1.5, max: 7 },
    { id: 'spin', when: () => did.land >= 4, text: () => ['Hold ', ...w('steer'), ' in the air to spin. Add ', ...w('flip'), ' and it becomes a cork'], done: c => Math.abs(c.s.trick?.spin || 0) > 3, max: 7 },
    { id: 'whip', when: () => did.land >= 7, text: () => [...w('whip'), ' in the air throws a whip'], done: c => Math.abs(c.s.trick?.whip || 0) > 0.4, max: 7 },
    { id: 'flow', when: () => did.land + did.carve + did.pump >= 5, text: () => ['The bar under your speed is flow. Pump, carve and land clean to fill it and your points multiply. A crash empties it'], done: () => false, max: 9 },
    { id: 'restart', when: () => ride > 70, text: () => [...w('reset'), ' puts you back at the top of the trail for another go'], done: () => false, max: 5 },
    { id: 'map', when: () => ride > 100, text: () => [...w('map'), ' opens the trail map. Start any trail from there'], done: () => false, max: 6 },
  ];
  const show = (id, parts) => { cur = id; t = 0; hud.hint(parts); };
  return {
    did(k) { did[k]++; }, hide() { cur = null; liftOn = false; hud.hint(null); },
    update(dt, c) {
      ride += dt; t += dt; gap -= dt; if (c.busy) return;
      if (c.s.crashed) { if (cur !== 'crash') show('crash', [...w('reset'), ' to get back on']); return; }
      if (cur === 'crash') { this.hide(); gap = 0.6; }
      const l = cur && LESSONS.find(o => o.id === cur);
      if (l) { if (t > 1.6 && l.done(c) || t > l.max) { seen[cur] = 1; save.touch(); this.hide(); gap = 2.5; } return; }
      if (c.nearLift && c.s.speed < 6) { if (!liftOn) { show('lift', input.device === 'touch' ? ['Open the map to ride back up'] : [...w('lift'), c.lifts ? ' to ride the lift back to the summit' : ' takes you back up to the roll-ins']); liftOn = true; } return; }
      if (c.gate && input.device === 'keyboard') { if (!liftOn) { show('gate', [['L'], ` to race the locals down ${c.gate}`]); liftOn = true; } return; }
      if (liftOn) { this.hide(); return; }
      if (gap > 0) return;
      const n = LESSONS.find(o => !seen[o.id] && o.when(c)); if (n) show(n.id, n.text());
    },
  };
}
