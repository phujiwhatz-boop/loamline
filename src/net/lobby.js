// Ride and race together. Peer to peer over WebRTC (PeerJS), the same shape as Ridgeline: the host's browser is the hub, everyone sends
// their state to it and it sends everyone's back. No game server; PeerJS's free broker only introduces the browsers. No DOM in here.
const PREFIX = 'loamline-mtb-v1-', VERSION = '5', MAX = 8, SEND_HZ = 15;
const KEY_NAME = 'loamline.rider', KEY_RESUME = 'loamline.lobby';
const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
// STUN finds each player's public address; TURN relays when a router or school network blocks direct connections.
const ICE = { iceServers: [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  { urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp'], username: 'openrelayproject', credential: 'openrelayproject' }] };
// ?peerhost=localhost&peerport=9000 points at your own PeerJS server, for testing.
const OPTS = q.get('peerhost') ? { host: q.get('peerhost'), port: +(q.get('peerport') || 9000), path: '/', secure: false, debug: 1, config: { iceServers: [] } } : { debug: 1, config: ICE };
export const cleanName = s => String(s || '').replace(/[^\p{L}\p{N} _\-.!?']/gu, '').trim().slice(0, 16) || 'Rider';
const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
const code5 = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 5; i++) s += A[Math.random() * A.length | 0]; return s; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const num = v => Number.isFinite(v) ? v : 0;
const safeState = s => Array.isArray(s) && s.length <= 40 && s.length >= 20 && s.every(Number.isFinite) ? s : null;
const safeLook = l => { try { const t = JSON.stringify(l || {}); return t.length < 2000 ? JSON.parse(t) : {}; } catch { return {}; } };

export function createLobby({ mapId, mapName, getLook, travel }) {
  const L = { active: false, host: false, code: null, me: null, players: {}, round: null, settings: { mode: 'free', trail: 0, bots: 0, pace: 0.95 }, results: {}, status: '', busy: false, retry: 0 };
  const subs = new Map(), conns = new Map(); let peer = null, up = null, clockOff = 0, sendT = 0, mine = null, extra = {}, leaving = false, token = 0;
  const on = (n, f) => { if (!subs.has(n)) subs.set(n, []); subs.get(n).push(f); }, emit = (n, a) => subs.get(n)?.forEach(f => f(a));
  const say = t => { L.status = t; emit('change'); };
  let name = ''; try { name = cleanName(localStorage.getItem(KEY_NAME) || ''); } catch { name = 'Rider'; }
  const keep = (k, v) => { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* nothing to resume, then */ } };

  async function open(id) {
    if (!globalThis.Peer) await import('../../vendor/peerjs.min.js');
    const P = globalThis.Peer || globalThis.peerjs?.Peer; if (!P) throw new Error('no peer');
    return new Promise((res, rej) => {
      let done = false; const p = id ? new P(id, OPTS) : new P(OPTS), fail = e => { if (done) return; done = true; try { p.destroy(); } catch { /* already gone */ } rej(e); };
      p.on('open', () => { if (!done) { done = true; res(p); } }); p.on('error', fail); setTimeout(() => fail(new Error('timeout')), 12000);
    });
  }
  const why = e => e?.type === 'browser-incompatible' ? 'This browser cannot connect players directly.'
    : globalThis.LOAM_PACKED ? 'This copy of the game is not allowed to reach other players. Racing the locals works here; to ride with friends, open phujiwhatz.github.io/loamline instead.'
    : e?.type === 'network' || e?.type === 'server-error' || e?.type === 'socket-error' || e?.message === 'timeout' ? 'Could not reach the lobby service (0.peerjs.com). Check your internet; some networks block it.' : 'Could not connect: ' + (e?.type || e?.message || e);

  const sendAll = (m, except) => { for (const [id, c] of conns) if (id !== except && c.open) try { c.send(m); } catch { /* closing */ } };
  const toHost = m => { if (up?.open) try { up.send(m); } catch { /* closing */ } };
  const pub = () => { const o = {}; for (const id in L.players) { const { name, look, host, bot } = L.players[id]; o[id] = { name, look, host, bot }; } return o; };
  const state = () => ({ t: 'lobby', settings: L.settings, players: pub(), results: L.results, map: mapId, round: L.round });
  const hostNow = () => performance.now() + clockOff;

  // ---- host
  async function host(resume) {
    if (L.active || L.busy) return; L.busy = true; const k = ++token; say(resume ? `Bringing your lobby to ${mapName}…` : 'Making your lobby…');
    let p = null, code = null, err = null;
    for (let i = 0; i < (resume ? 14 : 4) && !p; i++) { code = resume ? resume.code : code5(); try { p = await open(PREFIX + code); } catch (e) { err = e; if (e?.type !== 'unavailable-id') break; if (resume) await wait(2000); } }
    if (k !== token) { p?.destroy(); return; }
    L.busy = false; if (!p) { say(why(err)); return; }
    peer = p; clockOff = 0; Object.assign(L, { active: true, host: true, code, me: 'host', results: {}, round: null }); if (resume) Object.assign(L.settings, resume.settings);
    L.players = { host: { name, look: getLook(), host: true } };
    p.on('connection', c => {
      c.on('data', m => { try { hostHear(c, m); } catch (e) { console.warn('lobby message ignored', e); } }); c.on('close', () => drop(c.peer)); c.on('error', () => drop(c.peer));
      setTimeout(() => { if (!c.open && L.active) say('Someone tried to join but the connection was blocked, often by school wifi. A phone hotspot usually works.'); }, 30000);
    });
    p.on('disconnected', () => { if (!leaving) try { p.reconnect(); } catch { /* players already connected stay connected */ } });
    say(''); emit('joined');
  }
  function hostHear(c, m) {
    const id = c.peer; if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      const shut = o => { c.send(o); setTimeout(() => c.close(), 600); };
      if (m.ver !== VERSION) return shut({ t: 'ver' });
      if (m.map !== mapId) return shut({ t: 'map', id: mapId, name: mapName });
      if (Object.values(L.players).filter(p => !p.bot).length >= MAX) return shut({ t: 'full' });
      conns.set(id, c); L.players[id] = { name: cleanName(m.name), look: safeLook(m.look) };
      c.send({ ...state(), t: 'welcome', id, now: performance.now(), echo: m.now }); sendAll(state(), id); emit('say', L.players[id].name + ' joined'); emit('change'); return;
    }
    const p = L.players[id]; if (!p) return;
    if (m.t === 'st') { const s = safeState(m.s); if (s) hear(id, s, performance.now()); }
    else if (m.t === 'look') { p.look = safeLook(m.look); emit('look', id); sendAll(state()); emit('change'); }
    else if (m.t === 'fin') result(id, m);
    else if (m.t === 'ping') c.send({ t: 'pong', echo: num(m.now), now: performance.now() });
  }
  function drop(id) { const p = L.players[id]; if (!p) return; delete L.players[id]; conns.delete(id); emit('gone', id); emit('say', p.name + ' left'); sendAll(state()); emit('change'); }
  function result(id, m) { if (!L.round || m.round !== L.round.n || L.results[id]) return; L.results[id] = { time: Math.max(0, num(m.time)) }; sendAll({ t: 'results', results: L.results, round: L.round.n }); emit('results'); }

  // ---- guest
  async function join(code0, resume) {
    if (L.active || L.busy) return; const code = cleanCode(code0); if (code.length !== 5) { say('Lobby codes are five letters and numbers.'); return; }
    L.busy = true; const k = ++token; say('Contacting the lobby service…'); let p;
    try { p = await open(); } catch (e) { if (k === token) { L.busy = false; say(why(e)); } return; }
    if (k !== token) { p.destroy(); return; } peer = p; say(`Looking for lobby ${code}…`);
    let opened = false, over = false; const stop = t => { if (opened || over) return; over = true; try { p.destroy(); } catch { /* gone */ } if (k !== token) return; peer = null; L.busy = false; if (resume > 0) { say('Waiting for the host to arrive…'); setTimeout(() => { if (k === token && !L.active) join(code, resume - 1); }, 3000); } else say(t); };
    p.on('error', e => { if (e?.type === 'peer-unavailable') stop(`No lobby called ${code}. Check the code, and that the host still has the game open.`); });
    const c = p.connect(PREFIX + code, { reliable: true });
    c.on('iceStateChanged', s => { if (opened) return; if (s === 'checking') say('Found it. Connecting to the host…'); if (s === 'failed') stop('Found the lobby, but one of your networks blocks player-to-player connections (often school wifi, or a VPN). Try a phone hotspot.'); });
    c.on('open', () => { opened = true; if (k !== token) { p.destroy(); return; } up = c; L.code = code; c.send({ t: 'hello', ver: VERSION, map: mapId, name, look: getLook(), now: performance.now() }); });
    c.on('data', m => { try { guestHear(m); } catch (e) { console.warn('lobby message ignored', e); } });
    c.on('close', () => { if (L.active && !leaving) { leave(); say('The host closed the lobby.'); } });
    setTimeout(() => stop('Found no way through to the host. A VPN (Opera has one built in), a firewall or school wifi can block it. Try Chrome, or a phone hotspot.'), 30000);
  }
  function guestHear(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'welcome') { L.me = String(m.id); clockOff = num(m.now) - performance.now() + (performance.now() - num(m.echo)) / 2; Object.assign(L, { active: true, host: false, busy: false }); apply(m); say(''); emit('joined'); if (L.round && m.round) emit('late'); }
    else if (m.t === 'lobby') apply(m);
    else if (m.t === 'snap') { const now = performance.now(); for (const id in m.p) if (id !== L.me) { const s = safeState(m.p[id]); if (s) hear(id, s, now); } }
    else if (m.t === 'start') { L.round = m.round; L.results = {}; emit('round', { ...m.round, at: num(m.round.at) - clockOff }); emit('change'); }
    else if (m.t === 'results') { if (L.round && m.round === L.round.n) { L.results = m.results || {}; emit('results'); } }
    else if (m.t === 'free') { L.round = null; emit('free'); emit('change'); }
    else if (m.t === 'pong') { const rtt = performance.now() - num(m.echo); clockOff = num(m.now) - performance.now() + rtt / 2; }
    else if (m.t === 'travel') { keep(KEY_RESUME, { role: 'guest', code: L.code }); leaving = true; emit('say', 'Following the lobby to ' + cleanName(m.name)); setTimeout(() => travel(String(m.id)), 900); }
    else if (m.t === 'map') { keep(KEY_RESUME, { role: 'guest', code: L.code }); leaving = true; say(`That lobby is at ${cleanName(m.name)}. Going there…`); setTimeout(() => travel(String(m.id)), 900); }
    else if (m.t === 'ver') { leave(); say('Your game and the host\'s are different versions. Both of you reload the page.'); }
    else if (m.t === 'full') { leave(); say(`That lobby is full (${MAX} riders).`); }
  }
  function apply(m) {
    const old = L.players, now = {}; for (const id in m.players || {}) { const p = m.players[id]; now[id] = { ...old[id], name: cleanName(p.name), host: !!p.host, bot: !!p.bot, look: safeLook(p.look) }; if (old[id] && JSON.stringify(old[id].look) !== JSON.stringify(now[id].look)) { L.players[id] = now[id]; emit('look', id); } }
    for (const id in old) if (!now[id]) emit('gone', id); L.players = now; if (m.settings) L.settings = { mode: m.settings.mode === 'race' ? 'race' : 'free', trail: num(m.settings.trail) | 0, bots: num(m.settings.bots) | 0, pace: num(m.settings.pace) }; L.results = m.results || {}; if (!m.round) L.round = null; else if (!L.round) L.round = m.round; emit('change');
  }
  function hear(id, s, t) { const p = L.players[id]; if (!p) return; (p.buf ||= []).push({ t, s }); if (p.buf.length > 12) p.buf.shift(); p.heard = t; }

  function leave() {
    token++; leaving = true; keep(KEY_RESUME, null); for (const id in L.players) if (id !== L.me) emit('gone', id);
    try { peer?.destroy(); } catch { /* gone */ } peer = up = null; conns.clear(); Object.assign(L, { active: false, host: false, busy: false, code: null, me: null, players: {}, results: {}, round: null }); leaving = false; emit('left'); say('');
  }
  const more = {
    on, host: () => host(), join: c => join(c, 0), leave, say, max: MAX, hostNow,
    get name() { return name; }, set name(v) { name = cleanName(v); try { localStorage.setItem(KEY_NAME, name); } catch { /* asked again next time */ } if (L.active && L.players[L.me]) { L.players[L.me].name = name; } },
    get link() { const u = new URL(location.href); u.search = ''; u.searchParams.set('map', mapId); u.searchParams.set('join', L.code || ''); return u.href; },
    /** Host only: change what is being ridden. */
    set(o) { if (!L.host) return; Object.assign(L.settings, o); sendAll(state()); emit('change'); },
    /** Host only. Bots are riders like any other to the guests: the host simulates them and sends their state along. */
    start(grid, bots) {
      for (const id in L.players) if (L.players[id].bot) { delete L.players[id]; emit('gone', id); }
      bots.forEach((b, i) => { L.players['bot' + i] = { name: b.name, look: b.look, bot: true }; });
      const order = Object.keys(L.players); L.results = {}; L.round = { n: (L.round?.n || L.last || 0) + 1, trail: L.settings.trail, order, at: performance.now() + 5200 }; L.last = L.round.n;
      sendAll(state()); sendAll({ t: 'start', round: L.round }); emit('round', { ...L.round }); emit('change');
    },
    freeRide() { if (!L.host) return; for (const id in L.players) if (L.players[id].bot) { delete L.players[id]; emit('gone', id); } L.round = null; L.results = {}; sendAll(state()); sendAll({ t: 'free' }); emit('free'); emit('change'); },
    finish(time, id = L.me) { if (!L.round) return; if (L.host) result(id, { round: L.round.n, time }); else toHost({ t: 'fin', round: L.round.n, time }); },
    look() { const p = L.players[L.me]; if (!p) return; p.look = getLook(); if (L.host) { sendAll(state()); } else toHost({ t: 'look', look: p.look }); },
    /** Host takes everyone to another mountain; the same code opens again on the other side. */
    travel(id, title) { if (L.active && L.host) { sendAll({ t: 'travel', id, name: title }); keep(KEY_RESUME, { role: 'host', code: L.code, settings: { ...L.settings, trail: 0 } }); leaving = true; setTimeout(() => { try { peer?.destroy(); } catch { /* gone */ } travel(id); }, 500); } else { if (L.active) leave(); travel(id); } },
    /** Called with this rider's packed state, and the host's bots'. */
    share(s, bots) { mine = s; extra = bots || {}; },
    resume() {
      let r = null; try { r = JSON.parse(sessionStorage.getItem(KEY_RESUME)); } catch { /* fresh start */ } keep(KEY_RESUME, null);
      const inv = q.get('join'); if (inv) try { const u = new URL(location.href); u.searchParams.delete('join'); history.replaceState(null, '', u); } catch { /* framed */ }
      if (r?.role === 'host') { host(r); return true; } if (r?.code) { join(r.code, 12); return true; } if (inv) { emit('invited', cleanCode(inv)); return true; } return false;
    },
  };
  const api = Object.defineProperties(L, Object.getOwnPropertyDescriptors(more));      // not Object.assign: that would freeze the getters at their first value
  // A timer, not the frame loop: a host looking at another window must not freeze everybody else.
  let pingT = 0; if (typeof window !== 'undefined') setInterval(() => {
    if (!L.active || !mine) return; const now = performance.now();
    if (L.host) { const p = { host: mine, ...extra }; for (const id in L.players) { const b = L.players[id].buf; if (b?.length && !L.players[id].bot) p[id] = b[b.length - 1].s; } sendAll({ t: 'snap', p }); }
    else { toHost({ t: 'st', s: mine }); if (now - pingT > 5000) { pingT = now; toHost({ t: 'ping', now }); } }
  }, 1000 / SEND_HZ);
  return api;
}

// ---- a rider's pose on the wire: short, absolute, numbers only
const r2 = v => Math.round(v * 100) / 100, r3 = v => Math.round(v * 1000) / 1000, STYLES = [null, 'nohander', 'superman', 'nofooter'];
export function pack(st) {
  const r = st.rider, t = st.trick, w = st.wheels;
  return [r2(st.pos.x), r2(st.pos.y), r2(st.pos.z), r3(st.quat.x), r3(st.quat.y), r3(st.quat.z), r3(st.quat.w), r2(st.vel.x), r2(st.vel.y), r2(st.vel.z), r2(st.steer), r2(st.lean), r2(st.crank % (Math.PI * 200)),
    r3(w[0].compression), r3(w[1].compression), r2(r.crouch || 0), r2(r.fore || 0), r2(r.side || 0), r2(r.load ?? 1), (st.grounded ? 1 : 0) | (st.pedaling ? 2 : 0) | (st.crashed ? 4 : 0) | (st.footDown ? 8 : 0),
    r2(t.flip || 0), r2(t.spin || 0), r2(t.whip || 0), r2(t.table || 0), Math.max(0, STYLES.indexOf(t.style || null)), r2(st.airTime || 0), r2(st.landIn ?? -1), r2(st.foot || 0), r2(st.manual || 0), r2(t.tail || 0), r2(t.bars || 0)];
}
/** Write packed states a→b at fraction k into a sim-like state object the rig and rider already understand. */
export function unpack(a, b, k, o) {
  const L = i => a[i] + (b[i] - a[i]) * k; o.pos.set(L(0), L(1), L(2)); o.vel.set(L(7), L(8), L(9)); o.quat.set(a[3], a[4], a[5], a[6]); o.q2.set(b[3], b[4], b[5], b[6]); if (o.quat.lengthSq() < 0.5) o.quat.identity(); if (o.q2.lengthSq() < 0.5) o.q2.copy(o.quat); o.quat.normalize().slerp(o.q2.normalize(), k).normalize();
  o.steer = L(10); o.lean = L(11); o.crank = Math.abs(b[12] - a[12]) > 3 ? b[12] : L(12); o.wheels[0].compression = L(13); o.wheels[1].compression = L(14); o.rider.crouch = L(15); o.rider.fore = L(16); o.rider.side = L(17); o.rider.load = L(18);
  const f = b[19] | 0; o.grounded = !!(f & 1); o.pedaling = !!(f & 2); o.crashed = !!(f & 4); o.footDown = !!(f & 8); o.trick.flip = L(20); o.trick.spin = L(21); o.trick.whip = L(22); o.trick.table = L(23); for (const [n, i] of [['tail', 29], ['bars', 30]]) { const p = a[i] || 0, q = b[i] || 0; o.trick[n] = q < p ? q : p + (q - p) * k; } o.trick.style = STYLES[b[24] | 0] || null; o.trick.active = !o.grounded && (Math.abs(o.trick.flip) + Math.abs(o.trick.spin) > 0.3);
  o.airTime = L(25); o.landIn = b[26]; o.foot = L(27); o.manual = L(28); o.speed = o.vel.length(); return o;
}
