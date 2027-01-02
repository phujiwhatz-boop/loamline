// Two sheets: Race (you against the locals) and Multiplayer (make or join a lobby and pick what to ride).
import { h, gradeMark, setText, fmtDist } from './dom.js';
import { MAP } from '../maps/current.js';
import { LEVELS, LOCALS } from '../game/rivals.js';

export function createRaceSheet(sheet, G) {
  const body = h('div', { class: 'sheet-body' }), el = sheet('race', 'Multiplayer', body), status = h('p', { class: 'note race-status', role: 'status' });
  const rBody = h('div', { class: 'sheet-body' }), rEl = sheet('rivals', 'Race the locals', rBody), solo = { trail: null, ...G.save.data.settings.race }; let code = '', filling = () => fill();
  const seg = (label, opts, get, set, off) => { const w = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }); w.append(...opts.map(([v, t]) => h('button', { type: 'button', role: 'radio', class: get() === v ? 'sel' : '', 'aria-checked': String(get() === v), disabled: off, onclick: () => { set(v); filling(); } }, t))); return h('div', { class: 'row' }, h('span', { class: 'lab' }, label), w); };
  const text = (label, val, max, on, ph) => { const i = h('input', { type: 'text', class: 'field', maxlength: max, value: val, placeholder: ph || '', 'aria-label': label, autocomplete: 'off', spellcheck: 'false', oninput: () => on(i.value, i) }); return i; };
  const courses = () => G.trails().slice().sort((a, b) => (b.race ? 1 : 0) - (a.race ? 1 : 0));
  const pick = (get, set, off) => h('div', { class: 'courses', role: 'radiogroup', 'aria-label': 'Course' }, courses().map(t => h('button', { type: 'button', role: 'radio', 'aria-checked': String(get() === t.id), class: 'course' + (get() === t.id ? ' sel' : ''), disabled: off, onclick: () => { set(t.id); filling(); } },
    h('span', { html: gradeMark(t.grade) }), h('strong', null, t.name), h('span', null, (t.race ? { '4x': 'Four-cross', slalom: 'Dual slalom', dh: 'Downhill', jump: 'Jump line', pump: 'Sprint' }[t.race.kind] + ', ' : '') + fmtDist(t.length, G.save.data.settings.units)))));
  const big = (t, fn, off) => h('button', { class: 'go', type: 'button', disabled: off, onclick: fn }, t), PACE = LEVELS.map(l => [l.pace, l.name]);
  function fillRivals(trail) {
    filling = fillRivals; if (trail !== undefined) solo.trail = trail; solo.trail ??= courses()[0].id; const keep = (k, v) => { solo[k] = v; G.save.data.settings.race = { bots: solo.bots, pace: solo.pace, close: solo.close }; G.save.touch(); }, at = rBody.scrollTop, list = rBody.querySelector('.courses')?.scrollTop, f = document.activeElement?.textContent;
    const book = G.save.data.rivals || {}, close = h('input', { type: 'checkbox', id: 'race-close', onchange: () => { keep('close', close.checked); G.click(); } }); close.checked = solo.close;
    rBody.replaceChildren(big('Race', () => G.soloRace({ ...solo })), seg('Level', PACE, () => solo.pace, v => keep('pace', v)), seg('Riders', [[1, '1'], [3, '3'], [5, '5'], [7, '7']], () => solo.bots, v => keep('bots', v)),
      h('div', { class: 'row check' }, close, h('label', { for: 'race-close' }, 'Keep it close', h('small', null, 'Riders far ahead ease off, riders far behind push harder'))),
      h('h3', null, 'Course'), h('p', { class: 'note' }, MAP.id === 'grandstand' ? 'Purpose-built courses, wide enough to pass on.' : 'Any trail on this mountain. Grandstand, in Mountains, is built for racing.'), pick(() => solo.trail, v => { solo.trail = v; }),
      h('h3', null, 'The locals'), h('ul', { class: 'locals' }, LOCALS.map(q => { const b = book[q.name]; return h('li', null, h('strong', null, q.name), h('span', null, q.says), h('b', null, b ? `You ${b[0]}, them ${b[1]}` : 'Not raced yet')); })));
    rBody.scrollTop = at; const c = rBody.querySelector('.courses'); if (c && list) c.scrollTop = list; if (f) [...rBody.querySelectorAll('button')].find(e => e.textContent === f)?.focus({ preventScroll: true });
  }
  function fill() {
    filling = fill;
    const L = G.lobby, keepScroll = body.scrollTop, f = document.activeElement?.getAttribute?.('aria-label'), at = document.activeElement?.selectionStart; setText(status, L.status || '');
    if (!L.active) {
      const jc = text('Lobby code', code, 5, (v, i) => { code = i.value = v.toUpperCase().replace(/[^A-Z0-9]/g, ''); }, 'Code'); jc.classList.add('code'); jc.addEventListener('keydown', e => { if (e.key === 'Enter') L.join(code); });
      body.replaceChildren(h('h3', null, 'Ride with friends'), h('div', { class: 'row' }, h('span', { class: 'lab' }, 'Your name'), text('Your name', L.name, 16, v => { L.name = v; })),
        h('div', { class: 'row lob' }, h('button', { class: 'go', type: 'button', disabled: L.busy, onclick: () => L.host() }, 'Make a lobby'), h('span', { class: 'note' }, 'or'), jc, h('button', { class: 'go', type: 'button', disabled: L.busy, onclick: () => L.join(code) }, 'Join')), status);
    } else {
      const s = L.settings, host = L.host, people = Object.entries(L.players), real = people.filter(([, p]) => !p.bot).length, copied = h('button', { class: 'text-btn', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(L.link); setText(copied, 'Copied'); } catch { setText(copied, 'Select the code instead'); } } }, 'Copy invite link');
      body.replaceChildren(h('div', { class: 'lobby-code' }, h('span', null, 'Lobby code'), h('strong', null, L.code), copied), status,
        h('ul', { class: 'who' }, people.map(([id, p]) => h('li', null, h('strong', null, p.name), h('span', null, [p.host ? 'host' : '', p.bot ? 'computer' : '', id === L.me ? 'you' : ''].filter(Boolean).join(', '))))),
        ...(host ? [seg('Riding', [['free', 'Anywhere'], ['race', 'Race']], () => s.mode, v => { L.set({ mode: v }); if (v === 'free') L.freeRide(); }),
          ...(s.mode === 'race' ? [h('h3', null, 'Course'), pick(() => s.trail, v => L.set({ trail: v })), seg('Computer riders', [[0, 'None'], [2, '2'], [4, '4'], [6, '6']].filter(([n]) => n + real <= 8), () => s.bots, v => L.set({ bots: v })), s.bots ? seg('Their pace', PACE, () => s.pace || 0.85, v => L.set({ pace: v })) : null, big(L.round ? 'Start another race' : 'Start the race', () => G.lobbyRace())] : [h('p', { class: 'note' }, 'Everyone rides the same mountain. Pick another one in Mountains and the lobby comes along.'), big('Ride', () => G.play())])]
          : [h('p', { class: 'note' }, s.mode === 'race' ? `The host is setting up a race on ${G.trails().find(t => t.id === s.trail)?.name || 'a trail'}.` : 'Everyone rides where they like.'), big('Ride', () => G.play())]),
        h('button', { class: 'text-btn danger', type: 'button', onclick: () => L.leave() }, host ? 'Close the lobby' : 'Leave the lobby'));
    }
    body.scrollTop = keepScroll; if (f) { const n = [...body.querySelectorAll('[aria-label]')].find(e => e.getAttribute('aria-label') === f && e.tagName === 'INPUT'); if (n) { n.focus(); try { n.setSelectionRange(at, at); } catch { /* not text */ } } }
  }
  G.lobby.on('change', () => { if (!el.hidden) fill(); }); G.lobby.on('invited', c => { code = c; });
  return { el, fill, rEl, fillRivals };
}
