// The game itself: state machine (title, riding, menus), timed runs, tricks, discovery, hints, and the
// glue between simulation events and the interface and sound. main.js owns the frame loop and calls
// input(dt) before the physics step and update(dt, time) after the camera has been placed.
import { MAP, travel, saveKey } from './maps/current.js';
import { createSave } from './game/save.js';
import { createRuns, formatTime } from './game/runs.js';
import { createScore, trickKind } from './game/score.js';
import { buildChallenges, checkChallenges, isJump } from './game/challenges.js';
import { placeDiscoveries, createDiscoveryMeshes } from './game/discover.js';
import { createGhost } from './game/ghost.js';
import { createWorkshop, specWith, partsOf, bikeLook } from './game/workshop.js';
import { BIKES } from './bike/specs.js';
import { createCameras } from './game/cameras.js';
import { createHints } from './game/hints.js';
import { createLobby, pack } from './net/lobby.js';
import { createRemotes } from './net/remotes.js';
import { createRace } from './game/race.js';
import { pickBots } from './game/rivals.js';
import { createHud } from './ui/hud.js';
import { createMenus } from './ui/menus.js';
import { createMapData, createMapScreen } from './ui/mapview.js';
import { session, ensureStyles } from './ui/loading.js';
import { gradeMark, medalMark, reducedMotion } from './ui/dom.js';
import { createAudio } from './audio/audio.js';
import { QUALITY } from './core/config.js';
import { clamp, damp } from './core/rng.js';
export { createLoadingScreen } from './ui/loading.js';

const JUDGE = 32000;      // points that earn 63 out of 100 on the contest hill; three times that is 95
const MENUS = new Set(['race', 'rivals', 'title', 'pause', 'mountains', 'garage', 'goals', 'settings', 'photo', 'map']);
// Renderer switches we know how to name. Whatever the renderer doesn't expose simply isn't listed.
const RENDER_TOGGLES = [
  [/^(motionBlur|mblur)$/i, 'Motion blur'], [/^(volumetrics?|shafts|godrays)$/i, 'Sun shafts'], [/^reflections?$/i, 'Lake and puddle reflections'],
  [/^(ao|gtao)$/i, 'Contact shadows'], [/^bloom$/i, 'Glow around bright light'], [/^(filmGrain|grain)$/i, 'Film grain'],
];
const TREE_ICON = '<svg viewBox="0 0 24 24" fill="#16241d" aria-hidden="true"><path d="M12 1 6 9h3l-5 7h7v7h2v-7h7l-5-7h3Z"/></svg>';
const COIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#d39a17"/><path d="M12 4 8 10h2l-4 5h5v4h2v-4h5l-4-5h2Z" fill="#fff3d0"/></svg>';
const PUNCH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#14402f"/><path d="m6.500 12.500 3.700 3.700 7.300-8" fill="none" stroke="#f4b81c" stroke-width="3"/></svg>';

export function createGame(ctx) {
  const { world, env, R, particles, cameraRig, input, loadBikeById, root, camera, scene } = ctx;
  const player = ctx.player || { get sim() { return ctx.sim; }, get rig() { return ctx.rig; }, get rider() { return ctx.rider; }, id: 'kestrel' };
  ensureStyles();
  const save = ctx.save || createSave(), S = save.data.settings, stats = save.data.stats;
  const audio = createAudio(); audio.setVolume(S.volume); audio.setMusic(S.songs);
  const listeners = new Map(), emit = (n, a) => listeners.get(n)?.forEach(f => f(a)), on = (n, f) => { if (!listeners.has(n)) listeners.set(n, []); listeners.get(n).push(f); };

  const runs = createRuns(world, save, emit), score = createScore(emit);
  const items = placeDiscoveries(world), challenges = buildChallenges(world, save, items.length);
  const coins = scene ? createDiscoveryMeshes(scene, items, save.data.tokens, world, !!R?.sun) : null, ghost = scene ? createGhost(scene, save) : null;
  const cams = createCameras({ camera, world, cut: () => R?.cut?.() });
  const hud = createHud(root, save), mapData = createMapData(world), hints = createHints(save, input, hud);

  let mode = 'title', playing = false, resolveTitle = null, parked = false, time = 0, bot = null, near = null, nearT = 0, crashT = 0, slow = 1, slowArmed = false, qualityId = ctx.quality?.name || 'medium', qualityNote = '';
  let lastTrail = null, berm = null, cleanDrop = 0, lastY = null, busy = false, checkT = 0, tableRun = null;
  let away = false;                                                 // window lost focus mid-ride: frozen, cinematic, and cheap to draw
  const stack = [];
  const sim = () => player.sim, st = () => player.sim.state;

  // ---- renderer switches
  const renderToggles = [];
  for (const [re, label] of RENDER_TOGGLES) {
    const key = R?.params && Object.keys(R.params).find(k => re.test(k)); if (!key) continue;
    const p = R.params, onValue = typeof p[key] === 'number' ? p[key] || 1 : true;
    const get = () => { const v = p[key]; return typeof v === 'object' && v ? v.enabled !== false : !!v; };
    const set = v => { if (typeof p[key] === 'object' && p[key]) p[key].enabled = v; else p[key] = typeof onValue === 'number' ? (v ? onValue : 0) : v; };
    if (key in S.render) set(S.render[key]);
    renderToggles.push({ key, label, get, set });
  }

  // ---- what the menus are allowed to do
  const look = () => bikeLook(save, player.id || save.data.bike);
  const lobby = createLobby({ mapId: MAP.id, mapName: MAP.name, getLook: look, travel: id => { save.flush(); travel(id); } });
  const remotes = scene ? createRemotes({ scene, R, world, camera, root }) : null;
  /** Put parts and paint on the bike that is out. With `parts` it is only being looked at; without, it is what is really fitted, and others get to see it. */
  let showT = 0; const showOthers = () => { clearTimeout(showT); showT = setTimeout(() => lobby.look(), 500); };
  function refit(parts) {
    const id = player.id; if (!BIKES[id]) return; const p = parts || partsOf(save, id), spec = specWith(BIKES[id], p);
    player.spec = spec; sim().setSpec?.(spec); player.rig?.setLook?.({ ...look(), p }); if (player.rig) player.rider?.fit?.(player.rig, spec); if (!parts) showOthers();
  }
  const workshop = createWorkshop(save, { refit });
  const G = {
    workshop, bought: () => audio.play('bank', { n: 2 }), lobby, soloRace, lobbyRace, trails: () => world.trails.map(t => ({ id: t.id, name: t.name, grade: t.grade, length: t.length, race: t.race || t.spec?.race })),
    save, input, challenges, player, renderToggles, photo: cams.ph, map: null,
    get quality() { return qualityId; }, get qualityNote() { return qualityNote; },
    click: () => audio.play('click'), tick: () => audio.play('tick'),
    play, open, back, pickBike, pickColour, pickOutfit, applySettings, setQuality, restartTrail, wipe() { save.wipe(); location.reload(); }, savePhoto,
    travel(id) { if (busy) return; busy = true; save.flush(); audio.play('lift'); menus.fade(() => lobby.travel(id, '')); },
  };
  G.map = createMapScreen({ world, data: mapData, save, items, onRide: id => rideTrail(id), onClose: back });
  const menus = createMenus(root, G);

  function play() {
    audio.unlock(); stack.length = 0;
    if (!playing) { playing = true; menus.fade(() => { sim().reset(home()); runs.forget(); setMode('ride'); }); const r = resolveTitle; resolveTitle = null; r?.('ride'); return; }
    if (parked) { parked = false; }
    setMode('ride');
  }
  function open(name) {
    audio.unlock(); if (name === mode) return; if (mode !== 'ride') stack.push(mode);
    if (name === 'garage') { if (!playing) { sim().reset(home()); parked = true; } } if (name === 'photo') cams.startPhoto(st());
    setMode(name);
  }
  function back() { const to = stack.pop(); if (to) setMode(to); else if (playing) play(); else setMode('title'); }
  /** A menu opened mid-ride gets the slow camera moves round the bike that losing focus gets. Photo mode and the bike shop have cameras of their own. */
  const menuShot = () => playing && MENUS.has(mode) && mode !== 'photo' && mode !== 'garage';
  function setMode(m) {
    const was = menuShot(); mode = m; if (menuShot() && !was) cams.idleStart(); const menu = MENUS.has(m);
    input.uiMode = menu; hud.show(!menu); toggleTouch(!menu);
    if (menu) { hints.hide(); menus.hideFinish(); }
    const run = runs.active;
    menus.show(menu ? m : null, { info: run ? `${run.trail.name}, ${formatTime(run.time, true)}` : near ? `Near ${runs.trail(near.id).name}` : '', canRestart: !!(run || near), near: run?.trail.id ?? (near && near.d < 30 ? near.id : undefined) });
    if (m === 'map') G.map.open(st(), run?.trail.id || near?.id, !playing);
    if (m === 'title') { if (parked) { parked = false; newBot(); } cams.cut(); }
  }
  function toggleTouch(v) { root.querySelector('.touch')?.classList.toggle('off', !v); }

  // ---- moving the player about
  function teleport(spawn, after, racing) {
    if (busy) return; if (!racing) race?.stop(); busy = true; audio.play('whoosh');
    const wasPlaying = playing; playing = true;
    menus.fade(() => {
      runs.cancel('travel'); runs.forget(); score.reset(); cleanDrop = 0; lastY = null; stack.length = 0; parked = false;
      sim().reset(spawn); setMode('ride'); hud.setTrail(null); after?.(); busy = false;
      if (!wasPlaying) { const r = resolveTitle; resolveTitle = null; r?.('ride'); }
    }, 300);
  }
  const startOf = t => ({ x: t.start.x, z: t.start.z, heading: t.start.heading, trailId: t.id });
  function rideTrail(id) { audio.unlock(); const t = runs.trail(id); teleport(startOf(t), () => hud.setTrail(t, true)); }
  function restartTrail() { const id = runs.active?.trail.id ?? near?.id; if (id !== undefined) rideTrail(id); }
  const hub = n => world.hubs?.find(o => o.name.toLowerCase() === n) || world.spawns.find(o => o.name.toLowerCase() === n);
  const village = hub('village') || world.spawns[world.spawns.length - 1];
  const bottoms = [{ x: village.x, z: village.z, r: 75 }, ...(world.lifts || []).map(l => ({ x: l.x0, z: l.z0, r: 32 }))];
  const nearLift = () => { const p = st().pos; return bottoms.some(o => (p.x - o.x) ** 2 + (p.z - o.z) ** 2 < o.r * o.r); };
  // First day out starts on the gentlest trail off the summit; after that, on the last summit trail ridden.
  const topY = Math.max(...world.trails.map(t => t.start.y)), summitTrails = world.trails.filter(t => t.start.y > topY - 40), ease = { green: 0, blue: 1, black: 2, doubleblack: 3 };
  const firstTrail = summitTrails.slice().sort((a, b) => ease[a.grade] - ease[b.grade])[0];
  const home = () => startOf(summitTrails.find(t => t.id === save.data.lastSummit) || firstTrail);
  function lift() { if (nearLift()) { audio.play('lift'); teleport(home()); } else open('map'); }

  // ---- bike shop
  async function pickBike(id) {
    if (busy || id === player.id) return; busy = true; menus.shopBusy('Fetching the bike'); const p = st().pos, q = st().quat, heading = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)), at = { x: p.x, z: p.z, heading };
    try { runs.cancel('bike'); await loadBikeById(id); save.data.bike = id; save.touch(); parked = true; sim().reset(at); menus.shopBusy(''); audio.play('freehub'); }
    catch (e) { console.error(e); menus.shopBusy('That bike did not load. Pick it again to retry.'); }
    busy = false; menus.refresh();
  }
  function pickColour(i) { const id = player.id; save.data.colour[id] = i; save.touch(); refit(); }
  function pickOutfit(i) { save.data.outfit = i; save.touch(); player.rider?.setOutfit?.(i); showOthers(); }

  /** The player's own guidance setting while they ride; full guidance for the attract-mode rider behind the title. */
  function steerHelp() { const q = sim(); if (q) { q.guide = playing ? S.guide : 1; q.sens = playing ? S.steer : 1; } input.sens = S.steer; input.spinKey = S.spinKey; input.freeTricks = S.guide <= 0.8; }
  function applySettings(k) {
    if (!k || k === 'volume') audio.setVolume(S.volume); if (!k || k === 'songs') { audio.setMusic(S.songs); songPill(); }
    input.invertFlip = S.invertFlip; steerHelp();
    const cp = cameraRig?.params; if (cp) { cp.shake = S.shake / 0.7; if (reducedMotion()) { cp.fovKick = 0.4; cp.bank = 0.3; } }
  }
  function setQuality(name) {
    qualityId = name; try { localStorage.setItem('loamline.quality', name); } catch { /* not kept */ }
    R?.setQuality?.(QUALITY[name]); qualityNote = 'Tree and grass density change the next time the game loads.';
    for (const t of renderToggles) if (t.key in S.render) t.set(S.render[t.key]);
  }
  function savePhoto() {
    menus.photoEl.classList.add('clean'); R.render(1e-4, time);
    try { R.canvas ??= document.getElementById('view'); (R.canvas || document.querySelector('canvas')).toBlob(b => { if (!b) return; const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'loamline.png'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }); audio.play('shutter'); } catch (e) { console.warn('Picture not saved', e); }
    setTimeout(() => menus.photoEl.classList.remove('clean'), 500);
  }

  // ---- one bike's worth of wiring: repeated whenever the bike changes
  function wire(p) {
    const s = p.sim; const live = f => e => { if (s === player.sim) f(e || {}); }, riding = f => live(e => { if (playing && mode === 'ride') f(e); });
    s.on('takeoff', live(e => { audio.event('takeoff', e); slowArmed = e.airTime > 1.9 && !lobby.active && !race?.on && S.slowmo && !runs.active && !reducedMotion(); }));
    s.on('land', live(e => {
      slowArmed = false; audio.event('land', e); if (!playing) return;
      stats.airS += e.airTime || 0; if (e.stomp) stats.stomps = (stats.stomps || 0) + 1; if (e.clean && e.airTime > stats.bestAir) stats.bestAir = e.airTime;
      const r = score.land(e); if (r) for (const n of r.tricks) { stats.tricks++; const k = trickKind(n); save.data.counts[k] = (save.data.counts[k] || 0) + 1; }
      if (e.impact > 5) input.rumble(clamp(e.impact / 14, 0.2, 1), 120); hints.did('land', e); save.touch(); judgeTable();
    }));
    s.on('crash', live(e => { audio.event('crash', e); if (!playing) return; crashT = 0; stats.crashes++; cleanDrop = 0; if (runs.active) runs.active.crashed = true; score.bail(); input.rumble(1, 260); hints.did('crash'); save.touch(); }));
    s.on('pump', riding(e => { score.pump(e.quality ?? 1, e.gain || 0); stats.pumps++; if (e.gain) { hud.pumped(e.gain); audio.play('tick'); } hints.did('pump'); }));
    s.on('bottomout', live(e => { audio.event('bottomout', e); input.rumble(0.7, 90); }));
    s.on('bash', live(e => audio.event('bash', e))); s.on('scrape', live(e => audio.event('bash', e)));
    s.on('skid', live(e => audio.event('skid', e)));
    s.on('reset', live(() => { crashT = 0; if (saidOk) audio.hush(); saidOk = false; berm = null; lastY = null; slowArmed = false; if (playing) { cleanDrop = 0; score.reset(); } }));
    refit(); p.rider?.setOutfit?.(save.data.outfit); audio.setBike(p.spec || p.id);
    if (!playing && bot?.drive && !parked) newBot();
  }
  wire(player); ctx.onPlayerChange?.(p => wire(p || player));

  // ---- interface reactions
  on('runstart', r => { score.reset(); score.newCard(); if (summitTrails.includes(r.trail)) save.data.lastSummit = r.trail.id; hud.setTrail(r.trail, true); hud.clockStart(r); audio.play('gate'); tableRun = { list: r.trail.features.filter(f => f.type === 'tabletop'), i: 0, ok: 0, hit: false }; if (ghost) ghost.start(r.trail.id, player.rig, S.ghost); });
  on('split', e => { hud.split(e); audio.play('split'); });
  on('runcancel', () => { hud.clockStop(); ghost?.stop(); });
  on('finish', r => {
    hud.clockStop(r); score.bank(); r.card = { ...score.card }; const best = (save.data.scores ||= {}); r.card.total = r.card.air + r.card.style + r.card.flow + r.card.stomp; if (r.trail.spec?.contest) { const s = 100 * (1 - Math.exp(-r.card.total / JUDGE)); r.card.judges = [-1.4, 0.3, 1.1].map(d => clamp(Math.round((s + d * Math.min(1, (100 - s) / 12)) * 4) / 4, 0, 100)); } r.card.record = r.card.total > (best[r.trail.id] || 0); if (r.card.record) best[r.trail.id] = r.card.total; stats.runs++; workshop.finished(MAP.id, r.trail.id, r.medal); if (r.record) ghost?.commit(); ghost?.stop(); if (!race?.on) menus.finish(r); audio.play(r.medal ? 'medal' : 'finish');
    if (tableRun && r.trail.id === challenges.find(c => c.tables).trail && tableRun.list.length && tableRun.ok === tableRun.list.length) stats[saveKey('cleanTables')] = 1; save.touch();
  });
  on('landed', r => { hud.landed(r); if (r.label || r.stomp) audio.play('trick', { n: score.state.hits }); });
  on('banked', r => { hud.banked(r); workshop.banked(r.total || 0); stats.bestCombo = Math.max(stats.bestCombo, r.count); audio.play('bank', { n: r.count }); save.touch(); });
  on('dropped', r => hud.dropped(r));
  on('challenge', c => { hud.toast(c.name, 'Goal done: ' + c.text.charAt(0).toLowerCase() + c.text.slice(1), PUNCH_ICON); audio.play('stamp'); });

  // A tabletop is cleared if the wheels come down on or past the far edge of the deck.
  function judgeTable() {
    const run = runs.active; if (!run || !tableRun) return; const f = tableRun.list[tableRun.i]; if (!f) return;
    const deckEnd = f.sKnuckle ?? f.s0 + (f.s1 - f.s0) * 0.58; if (run.s >= f.s0 && run.s <= f.s1 + 25 && run.s >= deckEnd - 0.8) tableRun.hit = true;
  }
  function trackTables(run) { const t = tableRun, f = t?.list[t.i]; if (f && run.s > f.s1 + 12 && st().grounded) { if (t.hit) t.ok++; t.hit = false; t.i++; } }

  // A berm is carved when you stay on it, leaned over and moving, from entry to exit.
  function trackBerm(s, dt) {
    const t = near && near.d < 6 ? runs.trail(near.id) : null; if (!t) { berm = null; return; }
    if (berm) {
      berm.t += dt; if (s.grounded && Math.abs(s.lean) > 0.3 && s.speed > 5.5) berm.on += dt;
      if (near.id !== berm.id || near.s > berm.f.s1 || near.s < berm.f.s0 - 3) { if (near.id === berm.id && near.s > berm.f.s1 && berm.t > 0.5 && berm.on / berm.t > 0.5) { score.carve(clamp(s.speed / 12, 0.5, 1.4)); stats.carves++; hints.did('carve'); save.touch(); } berm = null; }
    } else for (const f of t.features) if (f.type === 'berm' && near.s >= f.s0 && near.s < f.s0 + (f.s1 - f.s0) * 0.3) { berm = { f, id: t.id, t: 0, on: 0 }; break; }
  }
  function discover(s) {
    for (let i = 0; i < items.length; i++) {
      const o = items[i]; if (save.data.tokens[o.id]) continue; const dx = s.pos.x - o.x, dy = s.pos.y + 0.9 - o.y, dz = s.pos.z - o.z; if (dx * dx + dz * dz + dy * dy > o.r * o.r) continue;
      save.data.tokens[o.id] = 1; workshop.token(); save.touch(); coins?.collect(i); audio.play(o.kind === 'view' ? 'view' : 'token'); const n = Object.keys(save.data.tokens).length;
      if (o.kind === 'view') hud.toast(o.name, `Viewpoint, ${Math.round(world.heightAt(o.x, o.z))} m up. ${n} of ${items.length} found`, TREE_ICON); else hud.toast('Loam token', `${n} of ${items.length} found`, COIN_ICON);
    }
  }

  // ---- riding with other people, real or not
  const race = scene ? createRace({ world, root, player, env, remotes, lobby, audio, save, teleport: (s, f) => teleport(s, f, true), onEnd: () => { if (lobby.active && lobby.host) lobby.freeRide(); }, onAgain: () => { if (lobby.active) lobbyRace(); else if (lastSolo) soloRace(lastSolo); } }) : null;
  let lastSolo = null;
  const byId = id => world.trails.find(t => t.id === id) || world.trails[0];
  function soloRace(o) {
    lastSolo = o; if (lobby.active) lobby.leave(); const bots = pickBots(o.bots, o.pace).map((b, i) => ({ id: 'bot' + i, ...b })), at = bots.length >> 1;
    runs.cancel('race'); runs.forget(); race.begin({ trail: byId(o.trail), simulate: true, close: o.close, riders: [...bots.slice(0, at), { id: 'me', name: lobby.name === 'Rider' ? 'You' : lobby.name, me: true }, ...bots.slice(at)] });
  }
  let hostBots = [];
  function lobbyRace() { if (!lobby.host) return; const real = Object.values(lobby.players).filter(p => !p.bot).length; hostBots = pickBots(Math.max(0, Math.min(lobby.settings.bots, lobby.max - real)), lobby.settings.pace || 0.85); lobby.start(null, hostBots); }
  lobby.on('round', r => {
    const riders = r.order.filter(id => lobby.players[id]).map(id => ({ id, name: lobby.players[id].name, look: lobby.players[id].look, me: id === lobby.me, ...(lobby.host && id.startsWith('bot') ? hostBots[+id.slice(3)] : { pace: 0 }), id, name: lobby.players[id].name, look: lobby.players[id].look }));
    if (!riders.some(x => x.me)) return; runs.cancel('race'); runs.forget(); race.begin({ trail: byId(r.trail), at: r.at, simulate: lobby.host, riders });
  });
  function meet() { if (!remotes) return; for (const id in lobby.players) { const p = lobby.players[id]; if (id === lobby.me || remotes.all.has(id) || (p.bot && lobby.host)) continue; remotes.add(id, p.name, p.look); } }
  lobby.on('change', meet); lobby.on('look', id => { if (id !== lobby.me && !(lobby.players[id]?.bot && lobby.host)) { remotes?.remove(id); meet(); } });
  lobby.on('gone', id => { remotes?.remove(id); race?.gone(id); }); lobby.on('left', () => { remotes?.clear(); race?.stop(); });
  lobby.on('results', () => race?.results(lobby.results)); lobby.on('free', () => race?.stop()); lobby.on('say', t => hud.toast(t, ''));
  lobby.on('late', () => hud.toast('A race is on', 'You are in the next one. Ride where you like until then.'));
  lobby.on('invited', () => { lobby.say('You have an invite. Check your name, then press Join.'); if (mode === 'title') open('race'); });

  // ---- soundtrack
  const pill = document.createElement('button'); pill.type = 'button'; pill.className = 'song off'; pill.addEventListener('click', () => { audio.skipSong(); pill.blur(); }); root.append(pill); let pillT = 0;
  function songPill() { const t = audio.song; if (!t || !S.songs) { pill.classList.add('off'); return; } const title = document.createElement('span'), act = document.createElement('small'); title.textContent = '\u266a ' + t.title; act.textContent = 'Skip (N)'; pill.replaceChildren(title, act); pill.setAttribute('aria-label', `Now playing ${t.title}. Skip`); }
  audio.onSong(() => { pillT = 5; songPill(); }); input.on('song', () => { if (S.songs) audio.skipSong(); });
  function soundtrack(dt) {
    const menu = MENUS.has(mode) && mode !== 'photo', racing = race?.on || MAP.id === 'poplar' || MAP.id === 'bluecow'; audio.score(!playing ? 'title' : racing ? 'race' : 'ride', playing && (menu || away) || saidOk && st().crashed);
    pillT = Math.max(0, pillT - dt); const show = S.songs > 0 && !!audio.song && (pillT > 0 && mode !== 'map' || mode === 'pause' || mode === 'title' || mode === 'settings'); pill.classList.toggle('off', !show); pill.classList.toggle('live', menu);
  }

  // ---- "I'm OK!"
  let saidOk = false; const bubble = document.createElement('div'), bubbleAt = player.sim.state.pos.clone(); bubble.className = 'bubble off'; bubble.textContent = "I'm OK!"; root.append(bubble);
  function speech() {
    const on = saidOk && st().crashed && mode === 'ride' && !away; bubble.classList.toggle('off', !on); if (!on || !camera) return;
    player.rider.ragdollHead(bubbleAt); bubbleAt.y += 0.3; bubbleAt.project(camera); bubble.style.left = (bubbleAt.x * 50 + 50).toFixed(2) + '%'; bubble.style.top = (50 - bubbleAt.y * 50).toFixed(2) + '%';
  }

  // ---- buttons that work anywhere
  input.bind(() => player.sim?.state);
  input.on('menu', src => { if (busy) return; if (mode === 'ride') { if (playing) { audio.play('click'); setMode('pause'); } } else if (mode === 'photo' && menus.photoEl.classList.contains('clean')) menus.photoEl.classList.remove('clean'); else if (mode !== 'title') back(); });
  input.on('map', () => { if (busy) return; if (mode === 'ride') open('map'); else if (mode === 'map') back(); });
  input.on('photo', () => { if (busy) return; if (mode === 'ride') open('photo'); else if (mode === 'photo') back(); });
  input.on('lift', () => { if (!busy && mode === 'ride') lift(); });
  input.on('camera', () => { if (mode === 'ride') { S.view = { chase: 'far', far: 'firstperson' }[S.view] || 'chase'; save.touch(); audio.play('tick'); } });
  // L at the top of a trail: a race down it against whoever is hanging about, at the level last picked.
  const atGate = () => playing && mode === 'ride' && !race?.on && !lobby.active && !st().crashed && near && near.s < 14 && near.d < 6 && st().speed < 4 ? near.id : -1;
  input.on('locals', () => { if (busy || mode !== 'ride' || !playing || race?.on || lobby.active) return; const g = atGate(); if (g >= 0) soloRace({ trail: g, ...S.race }); else open('rivals'); });
  input.on('ui', a => { if (a === 'back') { if (mode !== 'title') back(); } else menus.nav(a); });
  for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => audio.unlock(), { passive: true });
  // R: on your feet it is a fresh run from the top; on the floor it just stands you back up.
  input.on('restart', () => { if (mode !== 'ride' || busy || !playing) return; if (race?.active) { input.askReset(); return; } if (st().crashed) { input.askReset(); return; } const t = runs.active?.trail || (near && near.d < 30 ? runs.trail(near.id) : lastTrail); if (t) { lastTrail = t; teleport(startOf(t), () => hud.setTrail(t, true)); } else input.askReset(); });
  function leave() { if (lobby.active || race?.on) return; if (mode !== 'ride' || !playing || busy || away) return; away = true; cams.idleStart(); hud.show(false); toggleTouch(false); hints.hide(); input.clear(); awayEl.classList.remove('off'); }
  function comeBack() { if (!away) return; away = false; awayEl.classList.add('off'); input.clear(); slow = 0.12; if (mode === 'ride') { hud.show(true); toggleTouch(true); } R?.cut?.(); }
  const awayEl = document.createElement('div'); awayEl.className = 'away off'; awayEl.textContent = 'Paused. Click or press any key to ride on'; root.append(awayEl);
  addEventListener('blur', () => { if (!document.hasFocus()) leave(); }); addEventListener('focus', () => setTimeout(comeBack, 60));
  for (const e of ['pointerdown', 'keydown']) addEventListener(e, comeBack, { passive: true });
  document.addEventListener('visibilitychange', () => { audio.suspend(document.hidden); if (document.hidden) { save.flush(); leave(); } });
  if (input.wantsTouch()) {
    root.classList.add('is-touch'); input.mountTouch(root);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'touch-btn touch-small touch-pause'; b.innerHTML = '<span>Menu</span>'; b.addEventListener('click', () => { if (mode === 'ride') setMode('pause'); }); root.querySelector('.touch').append(b);
  }
  // photo mode pointer control
  { const el = menus.photoEl, ptr = new Map(); let pinch = 0;
    el.addEventListener('pointerdown', e => { if (e.target !== el) return; ptr.set(e.pointerId, [e.clientX, e.clientY]); el.setPointerCapture?.(e.pointerId); pinch = 0; });
    el.addEventListener('pointermove', e => { const p = ptr.get(e.pointerId); if (!p) return; if (ptr.size === 1) { cams.ph.yaw -= (e.clientX - p[0]) * 0.005; cams.ph.pitch += (e.clientY - p[1]) * 0.004; } p[0] = e.clientX; p[1] = e.clientY; if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) cams.ph.dist *= pinch / d; pinch = d; } });
    for (const n of ['pointerup', 'pointercancel']) el.addEventListener(n, e => { ptr.delete(e.pointerId); pinch = 0; });
    el.addEventListener('wheel', e => { e.preventDefault(); cams.ph.dist *= Math.exp(clamp(e.deltaY, -200, 200) * 0.0015); }, { passive: false }); }

  // The chase camera belongs to the physics module. When a different camera is wanted it is swapped in at
  // the same point of the frame, so streaming and culling see the view that is actually drawn.
  const rigUpdate = cameraRig.update.bind(cameraRig);
  let borrowed = false, rawFov = 0;
  cameraRig.update = (dt, s, m, rag) => {
    const f = away ? cams.idleShot : menuShot() ? (d, st, calm) => cams.idleShot(d, st, calm, 0.24) : mode === 'photo' ? cams.photo : mode === 'garage' ? cams.garage : !playing ? cams.attract : null;
    if (f) { borrowed = true; f(dt, s, reducedMotion()); return; }
    if (borrowed) { borrowed = false; camera.up.set(0, 1, 0); rawFov = 66; cameraRig.snap?.(s); }
    // The rig eases its own lens with speed. The player's field-of-view setting scales the result.
    if (rawFov) camera.fov = rawFov; rigUpdate(dt, s, m, rag); rawFov = camera.fov;
    const f2 = clamp(rawFov * S.fov / 72, 30, 120); if (Math.abs(f2 - camera.fov) > 1e-3) { camera.fov = f2; camera.updateProjectionMatrix(); }
  };

  // Title: a bot rides the mountain behind the menu, if the physics module ships one.
  let attractN = 0;
  function newBot() {
    if (!bot?.create || playing) return;
    try { const pool = world.trails.filter(t => t.grade !== 'doubleblack'), t = pool[(attractN++ * 3 + 1) % pool.length]; bot.drive = bot.create(world, sim(), { trick: true }); bot.drive.start(t.id, Math.min(60, t.length * 0.05)); cams.cut(); }
    catch (e) { console.warn('attract ride skipped', e); bot = null; }
  }
  import('./physics/bot.js').then(m => { if (m.createBot) { bot = { create: m.createBot, drive: null }; if (mode !== 'garage') newBot(); } }).catch(() => { bot = null; });

  const idleInput = { steer: 0, throttle: 0, brakeF: 0.6, brakeR: 1, lean: 0, preload: false, whip: 0, spin: 0, flip: 0, grab: false, reset: false };
  session.showTitle = () => { setMode('title'); setTimeout(() => lobby.resume(), 50); return new Promise(r => { resolveTitle = r; if (playing) r('ride'); }); };
  applySettings();
  input.uiMode = true; hud.show(false); toggleTouch(false);
  const wantBike = save.data.bike; if (wantBike !== player.id && loadBikeById && !new URLSearchParams(location.search).has('bike')) loadBikeById(wantBike).then(() => { if (!playing && !bot?.drive) sim().reset(home()); }).catch(() => {});

  const hudState = { speed: 0, units: 'kmh', flow: 0, run: null, trailS: 0, onTrail: false, combo: score.state, airTime: 0, riding: true };
  const extra = { paused: false, riding: false, slow: 1, lake: 1e9, canopy: 0.5, camera, run: false };
  const den = {}; let envT = 0;

  const api = {
    get away() { return away || (!playing && !document.hasFocus()); },
    get paused() { return race?.on && lobby.active ? false : away || MENUS.has(mode) && playing && !parked || mode === 'photo'; },
    get timeScale() { return api.paused ? 1e-4 : slow; },
    get cameraMode() { return playing && !away && !MENUS.has(mode) ? S.view : 'chase'; },
    get state() { return mode; }, get playing() { return playing; }, 
    lobby, race, remotes, soloRace, runs, score, save, items, challenges, audio, menus, hud, open, back, play, teleport, rideTrail, setQuality, get quality() { return qualityId; },
    start() { if (!playing && mode === 'title' && !resolveTitle) { playing = true; setMode('ride'); } },
    input(dt) {
      const i = input.poll(st());                                    // always polled: menus need the gamepad too
      steerHelp();
      if (!playing && !parked && bot?.drive) { if (bot.drive.done || bot.drive.crashes > 2) newBot(); if (bot?.drive) return bot.drive.update(dt); }
      if (race?.held && !busy) { race.hold.reset = false; return race.hold; }
      if (mode !== 'ride' || busy) return idleInput;
      if (st().crashed && (player.rider.okFor > (race?.active ? 0.9 : 1.9) || crashT > 8)) i.reset = true;              // he has sat up and said so: back on the bike
      return i;
    },
    update(dt, t) {
      race?.update(dt, api.paused); if (remotes) { lobby.share(pack(st()), lobby.active && lobby.host && race?.on ? Object.fromEntries(Object.entries(race.bots()).map(([k, v]) => [k, pack(v)])) : null); remotes.update(dt, lobby.players, mode !== 'ride'); }
      speech(); soundtrack(dt); time = t; const s = st(), riding = playing && mode === 'ride' && !away;
      nearT -= dt; if (nearT <= 0) { nearT = 0.08; const n = world.nearestTrail(s.pos.x, s.pos.z); near = n && Math.abs(n.d) < 60 ? { id: n.id, s: n.s, d: Math.abs(n.d) } : null; }
      const simDt = dt * slow;
      if (riding) {
        if (s.crashed) { crashT += dt; if (!saidOk && player.rider.okFor > 0) { saidOk = true; audio.say("I'm OK!"); } }
        runs.update(simDt, s.pos, s.speed, near && near.d < 30 ? near : null);
        const run = runs.active; if (run) { ghost?.update(simDt, run.time, s.pos, s.quat); trackTables(run); }
        score.update(simDt, s.grounded && !s.crashed, s.speed); trackBerm(s, simDt); discover(s);
        // slow time a little in the middle of very big airs, never while the clock runs
        const wantSlow = slowArmed && !s.grounded && s.airTime > 0.35 && (s.landIn < 0 || s.landIn > 0.5); slow = damp(slow, wantSlow ? 0.5 : 1, wantSlow ? 5 : slow < 0.45 ? 2.2 : 9, dt); if (slow > 0.985) slow = 1;
        // running totals
        stats.dist += s.speed * simDt; if (s.speed > stats.topSpeed && !s.crashed) stats.topSpeed = s.speed;
        if (!s.grounded && Math.abs(s.trick?.whip || 0) > 0.35) stats.whipM += s.speed * simDt;
        if (lastY !== null) { const d = lastY - s.pos.y; if (d > 0 && d < 5 && !s.crashed) { stats.drop += d; cleanDrop += d; if (cleanDrop > (stats.cleanDrop || 0)) stats.cleanDrop = cleanDrop; } } lastY = s.pos.y;
        checkT -= dt; if (checkT <= 0) { checkT = 1; save.touch(); if (!s.crashed && s.grounded) checkChallenges(challenges, save, emit); }
        const trail = run ? run.trail : near && near.d < 9 ? runs.trail(near.id) : null; if (trail) { hud.setTrail(trail); if (s.grounded) lastTrail = trail; }
        hudState.speed = s.crashed ? 0 : s.speed; hudState.units = S.units; hudState.trick = s.trick; hudState.run = run; hudState.onTrail = !!trail; hudState.trailS = run ? run.s : near ? near.s : 0; hudState.airTime = s.grounded ? 0 : s.airTime;
        hud.update(dt, hudState); hints.update(dt, { s, near, trail, nearLift: nearLift(), gate: atGate() >= 0 ? runs.trail(near.id).name : '', lifts: !!world.lifts?.length, run, busy: busy || !!race?.on });
      } else { slow = 1; if (!MENUS.has(mode)) hud.update(dt, hudState); }
      coins?.update(dt, t, camera.position); mapData.work(riding ? 0.6 : 3); save.update(dt);
      envT -= dt; if (envT <= 0) { envT = 0.5; world.density(s.pos.x, s.pos.z, den); extra.canopy = damp(extra.canopy, clamp((den.conifer || 0) + (den.broadleaf || 0), 0, 1), 1.5, 0.5); const L = world.lake; extra.lake = L ? Math.max(0, Math.hypot((s.pos.x - L.x) / L.rx, (s.pos.z - L.z) / L.rz) - 1) * Math.min(L.rx, L.rz) : 1e9; }
      extra.paused = api.paused; extra.riding = playing; extra.title = !playing; extra.slow = slow; audio.update(dt, s, extra);
    },
  };
  return api;
}
