// Title and pause (a trailhead signpost), and the paper sheets: bike shop, goals, settings, photo strip.
import { h, gradeMark, fmtDist, medalMark, setText, toggle } from './dom.js';
import { BIKES, BIKE_ORDER } from '../bike/specs.js';
import { formatTime } from '../game/runs.js';
import { MAPS } from '../maps/index.js';
import { SLOTS, slotsFor, specWith, partsOf, PAINT, ZONES } from '../game/workshop.js';
import { createRaceSheet } from './racemenu.js';
import { MAP, gradesOf } from '../maps/current.js';

const focusables = root => [...root.querySelectorAll('button:not([disabled]),input,[tabindex="0"]')].filter(e => e.offsetParent !== null);

/** Arrow keys and d-pad move focus; left/right adjust sliders and segments. */
export function navigate(root, dir) {
  const list = focusables(root); if (!list.length) return; const cur = document.activeElement, i = list.indexOf(cur);
  if (dir === 'accept') { cur?.click?.(); return; }
  if ((dir === 'left' || dir === 'right') && cur?.type === 'range') { cur[dir === 'left' ? 'stepDown' : 'stepUp'](2); cur.dispatchEvent(new Event('input', { bubbles: true })); return; }
  let n; const seg = cur?.closest?.('.seg');
  if (seg && (dir === 'up' || dir === 'down')) { n = i; const d = dir === 'up' ? -1 : 1; do n += d; while (list[n] && list[n].closest('.seg') === seg); } else n = i < 0 ? 0 : i + (dir === 'up' || dir === 'left' ? -1 : 1);
  const el = list[(n + list.length) % list.length]; el?.focus(); el?.scrollIntoView?.({ block: 'nearest' });
}

export function createMenus(root, G) {
  const { save } = G; let current = null;
  const stage = h('div', { class: 'screens' }); root.append(stage);
  const fade = h('div', { class: 'fade' }); root.append(fade);
  const boards = (cls, items) => h('nav', { class: 'post ' + cls }, h('div', { class: 'post-wood' }), items.map(([label, fn, go]) => h('button', { class: 'board' + (go ? ' board-go' : ''), type: 'button', onclick: fn }, h('span', null, label))));

  // --- title and pause
  const title = h('section', { class: 'screen title', hidden: true }, h('div', { class: 'title-scrim' }), h('h1', { class: 'wordmark' }, 'Loamline'), h('p', { class: 'title-place' }, MAP.name),
    boards('title-post', [['Ride', () => G.play(), true], ['Race', () => G.open('rivals')], ['Multiplayer', () => G.open('race')], ['Trail map', () => G.open('map')], ['Mountains', () => G.open('mountains')], ['Workshop', () => G.open('garage')], ['Goals', () => G.open('goals')], ['Settings', () => G.open('settings')]]));
  const pauseInfo = h('p', { class: 'pause-info' });
  const restart = ['Restart trail', () => G.restartTrail()];
  const pause = h('section', { class: 'screen pause', hidden: true }, h('div', { class: 'title-scrim' }), h('h2', { class: 'wordmark small' }, 'Paused'), pauseInfo,
    boards('pause-post', [['Keep riding', () => G.play(), true], ['Trail map', () => G.open('map')], restart, ['Race', () => G.open('rivals')], ['Multiplayer', () => G.open('race')], ['Mountains', () => G.open('mountains')], ['Workshop', () => G.open('garage')], ['Goals', () => G.open('goals')], ['Settings', () => G.open('settings')], ['Photo', () => G.open('photo')]]));
  const restartBtn = pause.querySelectorAll('.board')[2];

  const sheet = (name, heading, body) => h('section', { class: 'screen sheet ' + name, hidden: true }, h('header', null, h('h2', null, heading), h('button', { class: 'text-btn', type: 'button', onclick: () => G.back() }, 'Back')), body);

  // --- mountains: one row per map. Trail counts come from each map's small recipe file, never its terrain.
  const mBody = h('div', { class: 'sheet-body' }), mountains = sheet('mountains', 'Mountains', mBody);
  function fillMountains() {
    const units = save.data.settings.units;
    mBody.replaceChildren(h('p', { class: 'note' }, 'Each mountain keeps its own times, tokens and ghosts. Your bike and your tricks come with you.'), ...MAPS.map((m, i) => {
      const here = m.id === MAP.id, marks = h('span', { class: 'mount-trails' }), rode = h('span', { class: 'mount-rode' });
      gradesOf(m.id).then(g => {
        const count = {}; for (const k of g) count[k] = (count[k] || 0) + 1;
        marks.replaceChildren(...['green', 'blue', 'black', 'doubleblack'].filter(k => count[k]).map(k => h('span', null, h('span', { html: gradeMark(k) }), String(count[k]))));
        const n = Object.keys(save.bestOn(m.id, i === 0)).length; setText(rode, `${n ? n + ' of ' : ''}${g.length} trails${n ? ' finished' : ''}`);
      }).catch(() => {});
      return h('button', { class: 'mount' + (here ? ' sel' : ''), type: 'button', 'aria-current': here ? 'true' : null, onclick: () => here ? G.back() : G.travel(m.id) },
        h('span', { class: 'mount-head' }, h('strong', null, m.name), h('span', null, here ? 'You are here' : fmtDist(m.size, units) + ' across')), h('span', { class: 'mount-blurb' }, m.blurb), h('span', { class: 'mount-foot' }, marks, rode));
    }));
  }

  // --- workshop: pick a bike, bolt parts to it, paint it. The bike on the stand always wears whatever has the focus.
  const bikes = h('div', { class: 'bikes' }), stats = h('dl', { class: 'spec' }), purse = h('p', { class: 'purse' }), slots = h('div', { class: 'slots' }), zones = h('div', { class: 'zones', role: 'group', 'aria-label': 'What to paint' }), paints = h('div', { class: 'paints' }), plateRow = h('div', { class: 'plate-row' }), outfits = h('div', { class: 'swatches' }), shopNote = h('p', { class: 'note', role: 'status' });
  const garage = sheet('garage', 'Workshop', h('div', { class: 'sheet-body' }, bikes, stats, shopNote, h('div', { class: 'head-row' }, h('h3', null, 'Parts'), purse), slots, h('h3', null, 'Paint'), zones, paints, h('h3', null, 'Number plate'), plateRow, h('h3', null, 'Kit'), outfits));
  const KIT = [['Sand', '#bfb8a6'], ['Slate', '#5d7486'], ['Barn red', '#6e2a26']], shop = G.workshop;
  let openSlot = null, zone = 'frame', arm = null, trying = false;
  const bikeId = () => G.player.id || save.data.bike, now = () => specWith(BIKES[bikeId()], partsOf(save, bikeId()));
  const BARS = [['Absorbs', s => s.plush, 0.66, 1.34], ['Turns', s => s.agility, 0.8, 1.4], ['Pops', s => s.pop, 0.84, 1.29], ['Pedals', s => s.topPedal * (0.5 + 0.5 * s.power), 9.5, 14.6], ['Grips', s => s.grip, 0.9, 1.08], ['Rolls', s => 2 - s.roll, 0.8, 1.21], ['Stops', s => s.brake, 0.7, 1.26]];
  /** Bars show the bike as it is; while an option is being looked at, what it would win or lose is drawn on top. */
  function fillStats(next) {
    const a = now(), b = next || a, pc = (f, lo, hi, s) => 6 + 94 * Math.max(0, Math.min(1, (f(s) - lo) / (hi - lo)));
    stats.replaceChildren(h('p', { class: 'blurb' }, a.blurb), ...BARS.flatMap(([n, f, lo, hi]) => { const x = pc(f, lo, hi, a), y = pc(f, lo, hi, b), up = y > x + 0.4, dn = y < x - 0.4; return [h('dt', null, n), h('dd', { class: up ? 'up' : dn ? 'dn' : null, 'aria-label': up ? 'better' : dn ? 'worse' : 'same' }, h('i', { style: `width:${Math.min(x, y).toFixed(1)}%` }), up || dn ? h('b', { style: `left:${Math.min(x, y).toFixed(1)}%;width:${Math.abs(y - x).toFixed(1)}%` }) : null)]; }),
      h('p', { class: 'facts' }, b.likes || ''), h('p', { class: 'facts' }, `${b.forkTravel ? Math.round(b.forkTravel * 1000) + ' mm front, ' + (b.rearTravel ? Math.round(b.rearTravel * 1000) + ' mm rear' : 'no rear suspension') : 'No suspension at all'}. ${b.mass.toFixed(1)} kg.`));
  }
  const look = (slot, opt) => { trying = true; fillStats(specWith(BIKES[bikeId()], { ...partsOf(save, bikeId()), [slot]: opt })); shop.preview(bikeId(), slot, opt); };
  function unlook() { if (arm) { arm = null; labelPrices(); } if (!trying) return; trying = false; fillStats(); shop.endPreview(); }
  const price = (slot, q) => shop.fitted(bikeId(), slot) === q.id ? 'Fitted' : shop.owns(slot, q.id) ? 'Fit' : arm === slot + '.' + q.id ? `Buy for ${q.price.toLocaleString('en')}?` : q.price.toLocaleString('en');
  function labelPrices() {
    slots.querySelectorAll('.opt').forEach(e => { const s = e.dataset.slot, q = SLOTS.find(k => k.id === s).options.find(k => k.id === e.dataset.opt); setText(e.querySelector('.opt-price'), price(s, q)); toggle(e, 'sel', shop.fitted(bikeId(), s) === q.id); toggle(e, 'poor', !shop.owns(s, q.id) && q.price > shop.points); toggle(e, 'arm', arm === s + '.' + q.id); });
    setText(purse, `${shop.points.toLocaleString('en')} points to spend`);
  }
  function choose(slot, q) {
    const id = bikeId(), k = slot + '.' + q.id; setText(shopNote, '');
    if (!shop.owns(slot, q.id)) {
      if (shop.points < q.price) { G.click(); setText(shopNote, `${q.name} costs ${q.price.toLocaleString('en')}. You are ${(q.price - shop.points).toLocaleString('en')} short. Finish trails, win medals, race and bank lines to earn more.`); shopNote.scrollIntoView({ block: 'nearest' }); return; }
      if (arm !== k) { arm = k; G.click(); labelPrices(); return; }
      shop.buy(slot, q.id); G.bought();
    } else G.click();
    arm = null; trying = false; shop.fit(id, slot, q.id); fillStats(); labelPrices(); setText(slots.querySelector(`[data-head="${slot}"] .slot-now`), q.name);
  }
  function openUp(id) { unlook(); openSlot = openSlot === id ? null : id; G.click(); fillSlots(); const b = slots.querySelector(`[data-head="${id}"]`); b.focus(); (b.nextElementSibling || b).scrollIntoView({ block: 'nearest' }); }
  function fillSlots() {
    const id = bikeId();
    slots.replaceChildren(...slotsFor(id).map(s => {
      const open = openSlot === s.id, cur = s.options.find(q => q.id === shop.fitted(id, s.id));
      return h('div', { class: 'slot' + (open ? ' open' : '') }, h('button', { class: 'slot-head', type: 'button', 'data-head': s.id, 'aria-expanded': String(open), onclick: () => openUp(s.id) }, h('strong', null, s.name), h('span', { class: 'slot-now' }, cur.name)),
        open ? h('div', { class: 'opts' }, s.options.map(q => h('button', { class: 'opt', type: 'button', 'data-slot': s.id, 'data-opt': q.id, onfocus: () => look(s.id, q.id), onpointerenter: e => { if (e.pointerType === 'mouse') look(s.id, q.id); }, onpointerleave: e => { if (e.pointerType === 'mouse') unlook(); }, onblur: unlook, onclick: () => choose(s.id, q) },
          h('span', { class: 'opt-head' }, h('strong', null, q.name), h('span', { class: 'opt-price' })), h('span', { class: 'opt-text' }, q.text)))) : null);
    })); labelPrices();
  }
  function fillPaint() {
    const id = bikeId(), cur = shop.colour(id, zone), stock = zone === 'frame' ? BIKES[id].colors : [null], ci = save.data.colour[id] || 0, own = cur && !PAINT.includes(cur);
    zones.replaceChildren(...ZONES.map(([z, n]) => h('button', { type: 'button', class: 'zone' + (z === zone ? ' sel' : ''), 'aria-pressed': String(z === zone), onclick: () => { zone = z; G.click(); fillPaint(); zones.querySelector('.sel').focus(); } }, n)));
    const sw = (col, name, sel, fn) => h('button', { class: 'swatch' + (sel ? ' sel' : '') + (col ? '' : ' none'), type: 'button', style: col ? `--c:${col}` : null, 'aria-label': name, title: name, 'aria-pressed': String(!!sel), onclick: e => { const i = [...paints.children].indexOf(e.currentTarget); fn(); G.click(); fillPaint(); paints.children[i].focus(); } });
    const pick = h('input', { type: 'color', 'aria-label': 'Any colour', value: cur || '#c8431f', oninput: () => { shop.paint(id, zone, pick.value); pick.parentElement.style.setProperty('--c', pick.value); }, onchange: fillPaint });
    paints.replaceChildren(...stock.map((c, i) => sw(c, c ? `Factory colour ${i + 1}` : 'As it comes', !cur && (!c || i === ci), () => { shop.paint(id, zone, null); if (c) G.pickColour(i); })), ...PAINT.map((c, i) => sw(c, `Colour ${i + 1}`, cur === c, () => shop.paint(id, zone, c))),
      h('label', { class: 'swatch any' + (own ? ' sel' : ''), style: `--c:${own ? cur : 'transparent'}` }, pick, h('span', null, 'Any')));
  }
  function fillPlate() {
    const id = bikeId(), box = h('input', { type: 'text', inputmode: 'numeric', maxlength: 3, class: 'plate-in', 'aria-label': 'Plate number, up to three digits', placeholder: 'None', value: shop.number(id), oninput: () => { box.value = box.value.replace(/\D/g, ''); shop.setNumber(id, box.value); } });
    const by = d => () => { box.value = String(((+box.value || 0) + d + 1000) % 1000); shop.setNumber(id, box.value); G.tick(); };
    plateRow.replaceChildren(h('button', { type: 'button', class: 'step', 'aria-label': 'Number down', onclick: by(-1) }, '−'), box, h('button', { type: 'button', class: 'step', 'aria-label': 'Number up', onclick: by(1) }, '+'), h('button', { type: 'button', class: 'text-btn', onclick: () => { box.value = ''; shop.setNumber(id, ''); G.click(); } }, 'No plate'));
  }
  function fillGarage() {
    const id = bikeId(); trying = false; arm = null;
    bikes.replaceChildren(...BIKE_ORDER.map(b => h('button', { class: 'bike-tab' + (b === id ? ' sel' : ''), type: 'button', 'aria-pressed': String(b === id), onclick: () => G.pickBike(b) }, h('strong', null, BIKES[b].name), h('span', null, BIKES[b].kind))));
    fillStats(); fillSlots(); fillPaint(); fillPlate();
    outfits.replaceChildren(...KIT.map(([n, col], i) => h('button', { class: 'swatch' + (i === save.data.outfit ? ' sel' : ''), type: 'button', style: `--c:${col}`, 'aria-label': n + ' kit', 'aria-pressed': String(i === save.data.outfit), onclick: () => { G.pickOutfit(i); fillGarage(); outfits.children[i].focus(); } })));
  }

  // --- goals: a punch card
  const goals = sheet('goals', 'Goals', h('div', { class: 'sheet-body' })), gBody = goals.querySelector('.sheet-body');
  function fillGoals() {
    const list = G.challenges, done = list.filter(c => save.data.done[c.id]).length, st = save.data.stats, mph = save.data.settings.units === 'mph';
    gBody.replaceChildren(h('p', { class: 'note' }, done === list.length ? 'Every hole punched. The mountain is yours.' : `${done} of ${list.length} punched`),
      h('ul', { class: 'card' }, list.map(c => {
        const v = Math.min(c.goal, c.value()), ok = !!save.data.done[c.id], f = c.goal >= 10 ? Math.floor(v) : Math.round(v * 10) / 10;
        return h('li', { class: ok ? 'done' : '' }, h('span', { class: 'punch', 'aria-label': ok ? 'done' : 'not done' }), h('div', null, h('strong', null, c.name), h('span', { class: 'text' }, c.text)),
          c.goal > 1 && !ok ? h('span', { class: 'count' }, `${f} / ${c.goal}${c.unit ? ' ' + c.unit : ''}`) : null, c.goal > 1 && !ok ? h('i', { class: 'fill', style: `width:${(v / c.goal * 100).toFixed(1)}%` }) : null);
      })),
      h('h3', null, 'So far'), h('p', { class: 'facts' }, `${(st.dist / (mph ? 1609 : 1000)).toFixed(1)} ${mph ? 'miles' : 'km'} ridden, ${Math.round(st.drop * (mph ? 3.281 : 1)).toLocaleString('en')} ${mph ? 'feet' : 'metres'} dropped, ${Math.round(st.airS)} seconds in the air, ${st.tricks} tricks landed, ${st.crashes} ${st.crashes === 1 ? 'crash' : 'crashes'}.`));
  }

  // --- settings
  const settings = sheet('settings', 'Settings', h('div', { class: 'sheet-body' })), sBody = settings.querySelector('.sheet-body');
  let uid = 0;
  const seg = (label, opts, get, set) => { const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }); const fill = () => { [...wrap.children].forEach((b, i) => { b.classList.toggle('sel', opts[i][0] === get()); b.setAttribute('aria-checked', String(opts[i][0] === get())); }); }; opts.forEach(([v, t]) => wrap.append(h('button', { type: 'button', role: 'radio', onclick: () => { set(v); fill(); G.click(); } }, t))); fill(); return h('div', { class: 'row' }, h('span', null, label), wrap); };
  const range = (label, min, max, step, get, set, fmt) => { const id = 'r' + uid++, val = h('output', null, fmt(get())), i = h('input', { type: 'range', min, max, step, id, value: get(), oninput: () => { set(+i.value); setText(val, fmt(+i.value)); i.style.setProperty('--p', (i.value - min) / (max - min) * 100 + '%'); } }); i.style.setProperty('--p', (get() - min) / (max - min) * 100 + '%'); return h('div', { class: 'row' }, h('label', { for: id }, label), i, val); };
  const check = (label, get, set, note) => { const id = 'c' + uid++, i = h('input', { type: 'checkbox', id, onchange: () => { set(i.checked); G.click(); } }); i.checked = !!get(); return h('div', { class: 'row check' }, i, h('label', { for: id }, label, note ? h('small', null, note) : null)); };
  let wipeArmed = false;
  function fillSettings() {
    const s = save.data.settings, set = (k, v) => { s[k] = v; save.touch(); G.applySettings(k); }, pct = v => Math.round(v * 100) + '%'; wipeArmed = false;
    const wipe = h('button', { class: 'text-btn danger', type: 'button', onclick: () => { if (!wipeArmed) { wipeArmed = true; setText(wipe, 'Erase all times, tokens and goals? Press again to confirm'); } else G.wipe(); } }, 'Erase progress');
    const isTouch = G.input.touchActive;
    const link = (href, t) => h('a', { href, target: '_blank', rel: 'noopener' }, t);
    sBody.replaceChildren(...[
      h('h3', null, 'Ride'),
      seg('Camera', [['chase', 'Close'], ['far', 'Far'], ['firstperson', 'Helmet']], () => s.view, v => set('view', v)),
      range('Steering', 0.6, 1.6, 0.05, () => s.steer, v => set('steer', v), pct),
      range('Trail guidance', 0, 1, 0.05, () => s.guide, v => set('guide', v), v => v === 0 ? 'Off' : pct(v)),
      h('p', { class: 'note' }, 'How much the bike helps when you turn on a trail. Above 75% it also follows the trail with no keys pressed.'),
      range('Field of view', 55, 100, 1, () => s.fov, v => set('fov', v), v => v + '°'),
      range('Camera shake', 0, 1, 0.05, () => s.shake, v => set('shake', v), pct),
      seg('Units', [['kmh', 'km/h'], ['mph', 'mph']], () => s.units, v => set('units', v)),
      seg('Spin with', [['hold', 'Hold A or D'], ['space', 'Space + A or D']], () => s.spinKey, v => set('spinKey', v)),
      check('Swap flip directions', () => s.invertFlip, v => set('invertFlip', v), 'Up and down trade places in the air'),
      check('Slow the clock on huge jumps', () => s.slowmo, v => set('slowmo', v), 'Never during a timed run'),
      check('Race the ghost of my best run', () => s.ghost, v => set('ghost', v)),
      h('h3', null, 'Sound'),
      range('Volume', 0, 1, 0.05, () => s.volume, v => set('volume', v), pct),
      range('Music', 0, 1, 0.05, () => s.songs, v => set('songs', v), v => v ? pct(v) : 'Off'),
      h('h3', null, 'Picture'),
      seg('Quality', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], () => G.quality, v => { s.quality = v; save.touch(); G.setQuality(v); fillSettings(); }),
      G.qualityNote ? h('p', { class: 'note' }, G.qualityNote) : null,
      ...G.renderToggles.map(t => check(t.label, t.get, v => { t.set(v); s.render[t.key] = v; save.touch(); })),
      isTouch ? null : h('h3', null, 'Controls'), isTouch ? null : h('dl', { class: 'keys' }, KEYS.flatMap(([k, a, b]) => [h('dt', null, k.map(x => h('kbd', null, x))), h('dd', null, a, b ? h('small', null, b) : null)])),
      h('h3', null, 'Save'), save.persistent ? wipe : h('p', { class: 'note' }, 'This browser window is not keeping saves, so progress lasts until you close it.'),
      h('h3', null, 'Music'), h('p', { class: 'note credits' }, 'Songs by ', link('https://suno.com/playlist/1e5df8a5-4e09-4922-a09a-320d5314b298', '@phujiwhatz'), ', made with Suno.'),
      h('h3', null, 'Sound credits'), h('p', { class: 'note credits' }, 'Freehub clicks cut and filtered from ', link('https://freesound.org/people/stereostereo/sounds/124503/', 'st_bike.aiff'), ' by stereostereo, ', link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0'),
        '. Tyres by ', link('https://freesound.org/people/chilsville/sounds/574119/', 'Chilsville'), ' and skids by ', link('https://freesound.org/people/garuda1982/sounds/524276/', 'Garuda1982'), ', both CC0.')].filter(Boolean));
  }
  const KEYS = [[['W'], 'Pedal and pump', 'Front flip in the air'], [['S'], 'Brake', 'Backflip in the air'], [['A', 'D'], 'Steer', 'Tap in the air to line up, hold to spin'], [['A', 'S'], 'Cork', 'Spin and lean back. Lean forward for a bio'], [['A', 'Q'], 'Flatspin', 'Spin and pull sideways'], [['Space'], 'Hold through rollers and berms to pump', 'Let go at a lip to pop'], [['Q', 'E'], 'Whip left or right, in the air'], [['F'], 'Tabletop in the air', 'Manual on the ground'], [['Shift'], 'No-hander in the air', 'Rear brake skid on the ground'], [['Z'], 'Tailwhip', 'Hold for doubles and triples'], [['B'], 'Barspin', 'Hold for more'], [['G'], 'Superman'], [['V'], 'No-footer'], [['R'], 'Back to the top of the trail', 'Or back on your feet after a crash'], [['X'], 'Back to the last checkpoint'], [['C'], 'Change camera'], [['M'], 'Trail map'], [['T'], 'Ride the lift, from the village'], [['P'], 'Photo mode'], [['N'], 'Next song'], [['Esc'], 'Pause']];

  // --- photo strip
  const photo = h('section', { class: 'screen photo', hidden: true }, h('div', { class: 'photo-strip' },
    h('label', null, 'Zoom', h('input', { type: 'range', min: 15, max: 95, step: 1, class: 'ph-fov', oninput: e => { G.photo.fov = 110 - +e.target.value; } })),
    h('label', null, 'Height', h('input', { type: 'range', min: 0, max: 2.4, step: 0.05, class: 'ph-lift', oninput: e => { G.photo.lift = +e.target.value; } })),
    h('label', null, 'Tilt', h('input', { type: 'range', min: -0.6, max: 0.6, step: 0.02, class: 'ph-roll', oninput: e => { G.photo.roll = +e.target.value; } })),
    h('button', { class: 'text-btn', type: 'button', onclick: () => { photo.classList.add('clean'); } }, 'Hide this strip'),
    h('button', { class: 'text-btn', type: 'button', onclick: () => G.savePhoto() }, 'Save picture'),
    h('button', { class: 'text-btn', type: 'button', onclick: () => G.back() }, 'Done')));
  photo.addEventListener('pointerdown', e => { if (photo.classList.contains('clean') && e.target === photo) photo.__peek = [e.clientX, e.clientY]; });
  photo.addEventListener('click', e => { const p = photo.__peek; if (p && Math.hypot(e.clientX - p[0], e.clientY - p[1]) < 5) photo.classList.remove('clean'); photo.__peek = null; });

  // --- finish card
  const finish = h('section', { class: 'finish off', role: 'status' }); root.append(finish);
  /** The judges' card: where the points came from. */
  function cardOf(c) {
    const n = v => v.toLocaleString('en'), row = (k, v) => h('div', { class: 'jc-row' }, h('span', null, k), h('i', { style: `--w:${(v / Math.max(1, c.air, c.style, c.flow, c.stomp) * 100).toFixed(0)}%` }), h('b', null, n(v)));
    return h('div', { class: 'jcard' }, c.judges ? h('div', { class: 'judges' }, ...c.judges.map(s => h('b', null, s.toFixed(2))), h('strong', null, (c.judges.reduce((a, b) => a + b, 0) / 3).toFixed(2))) : null, row('Air and rotation', c.air), row('Style', c.style), row('Berms and pumps', c.flow), row('Stomped landings', c.stomp), h('div', { class: 'jc-total' }, h('span', null, c.record ? 'Best score on this trail' : `Best line ${n(c.best)}`), h('b', null, n(c.total))));
  }
  function showFinish(r) {
    const d = r.prev !== null ? r.time - r.prev : null, tg = r.targets, next = r.medal === 'gold' ? null : r.medal === 'silver' ? ['Gold', tg.gold] : r.medal === 'bronze' ? ['Silver', tg.silver] : ['Bronze', tg.bronze];
    finish.replaceChildren(...[h('div', { class: 'finish-medal', html: medalMark(r.medal) }), h('div', null, h('span', { class: 'finish-name' }, r.trail.name), h('span', { class: 'finish-time' }, formatTime(r.time)),
      h('span', { class: 'finish-note' }, d === null ? (next ? `First time down. ${next[0]} is ${formatTime(next[1], true)}.` : 'First time down, and it is gold.') : d < 0 ? `New best, by ${(-d).toFixed(2)} s.${next ? ` ${next[0]} is ${formatTime(next[1], true)}.` : ''}` : `${d.toFixed(2)} s slower than your best.`)), r.card && r.card.total ? cardOf(r.card) : null].filter(Boolean));
    toggle(finish, 'off', false); clearTimeout(finish.__h); finish.__h = setTimeout(() => toggle(finish, 'off', true), 9000);
  }

  const race = createRaceSheet(sheet, G);
  const screens = { race: race.el, rivals: race.rEl, title, pause, mountains, garage, goals, settings, photo };
  stage.append(race.el, race.rEl, title, pause, mountains, garage, goals, settings, photo);
  if (G.map) stage.append(G.map.el);
  // native keyboard: arrows inside menus
  stage.addEventListener('keydown', e => { const d = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key]; if (!d || current === 'photo') return; if (e.target.type === 'range' && (d === 'left' || d === 'right')) return; e.preventDefault(); navigate(rootOf(), d); });
  stage.addEventListener('click', e => { if (e.target.closest('button')) G.click(); });
  stage.addEventListener('focusin', e => { if (e.target.matches?.(':focus-visible')) G.tick(); });
  const rootOf = () => current === 'map' ? G.map.el : screens[current] || stage;

  return {
    finish: showFinish, hideFinish: () => toggle(finish, 'off', true), nav: d => navigate(rootOf(), d),
    refresh() { if (current === 'garage') fillGarage(); },
    shopBusy(t) { setText(shopNote, t || ''); },
    show(name, opt = {}) {
      for (const k in screens) screens[k].hidden = k !== name; if (name !== 'map') G.map?.close();
      current = name; if (!name) { document.activeElement?.blur?.(); return; }
      if (name === 'race') race.fill(); if (name === 'rivals') race.fillRivals(opt.near); if (name === 'mountains') fillMountains(); if (name === 'garage') fillGarage(); if (name === 'goals') fillGoals(); if (name === 'settings') fillSettings();
      if (name === 'pause') { setText(pauseInfo, opt.info || ''); restartBtn.hidden = !opt.canRestart; }
      if (name === 'photo') { photo.classList.remove('clean'); photo.querySelector('.ph-fov').value = 65; photo.querySelector('.ph-lift').value = 0.8; photo.querySelector('.ph-roll').value = 0; return; }
      if (name === 'map') return;
      const f = screens[name].querySelector(name === 'title' || name === 'pause' ? '.board' : name === 'garage' ? '.bike-tab.sel' : name === 'mountains' ? '.mount.sel' : '.sheet-body button, .sheet-body input') || focusables(screens[name])[0]; f?.focus({ preventScroll: true });
    },
    /** Dip to a flat colour, run fn while nothing is visible, come back. */
    async fade(fn, ms = 260) { fade.classList.add('on'); await new Promise(r => setTimeout(r, ms)); try { await fn(); } finally { await new Promise(r => setTimeout(r, ms * 0.9)); fade.classList.remove('on'); } },
    photoEl: photo,
  };
}
