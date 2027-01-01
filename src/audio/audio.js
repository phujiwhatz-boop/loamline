// All sound is synthesised. createEngine(ctx) builds the graph on any BaseAudioContext, so the same code
// runs live and in an OfflineAudioContext for testing; createAudio() is the wrapper the game uses.
//
// What matters most, in order: tyre noise that dies the instant the wheels leave the ground, the freehub
// singing whenever you stop pedalling, wind that grows with speed, and landings with weight.
import { clamp, lerp, mulberry } from '../core/rng.js';

const TAU = Math.PI * 2;
// Freehub: points of engagement and the two resonances that give each hub its voice.
const HUB = {
  kestrel: { poe: 36, f: [2350, 4100, 6900], dec: 1.5, gain: 0.8, pitch: 1 },     // star ratchet: quick, even tick
  torrent: { poe: 24, f: [1750, 3100, 5400], dec: 2.1, gain: 0.85, pitch: 0.82 },    // big pawls, slower and chunkier
  rook: { poe: 30, f: [2900, 4900, 7900], dec: 1.2, gain: 0.7, pitch: 1.14 },        // small single-speed hub, light and crisp
  wren: { poe: 27, f: [3100, 5300, 8300], dec: 1.15, gain: 0.72, pitch: 1.22 },        // nine-tooth driver: higher and quicker
};
// Per surface: rumble cutoff (Hz at speed), rumble level, crackle level, crackle colour (0 soft loam .. 1 hard stone), resonance for wood
const SURF = [
  { cut: 420, low: 0.75, crack: 0.55, hard: 0.12, wood: 0 },   // 0 forest floor: twigs and duff
  { cut: 520, low: 0.85, crack: 0.42, hard: 0.18, wood: 0 },   // 1 loam trail
  { cut: 1300, low: 1.0, crack: 0.75, hard: 1.0, wood: 0 },    // 2 rock
  { cut: 360, low: 0.55, crack: 0.25, hard: 0.0, wood: 0 },    // 3 grass
  { cut: 700, low: 0.9, crack: 0.12, hard: 0.5, wood: 1 },     // 4 wood
  { cut: 1000, low: 0.8, crack: 1.0, hard: 0.75, wood: 0 },    // 5 gravel
  { cut: 900, low: 0.5, crack: 0.5, hard: 0.0, wood: 0 },      // 6 water and mud
];

export function createEngine(ctx, seed = 11) {
  const rnd = mulberry(seed), sr = ctx.sampleRate, now = () => ctx.currentTime;
  const out = ctx.createGain(); out.gain.value = 0.8;
  const limit = ctx.createDynamicsCompressor(); limit.threshold.value = -9; limit.knee.value = 8; limit.ratio.value = 12; limit.attack.value = 0.003; limit.release.value = 0.16;
  const trim = ctx.createGain(); trim.gain.value = 0.8; out.connect(limit); limit.connect(trim); trim.connect(ctx.destination);
  const world = ctx.createGain(), ui = ctx.createGain(), music = ctx.createGain(); world.connect(out); ui.connect(out); music.connect(out); music.gain.value = 0;
  // A short, dark forest echo for one-shots
  const verb = ctx.createConvolver(), verbIn = ctx.createGain(), verbOut = ctx.createGain(); verbOut.gain.value = 0.5; verb.buffer = impulse(1.5); verbIn.connect(verb); verb.connect(verbOut); verbOut.connect(world);

  function buf(sec, fn, ch = 1) { const b = ctx.createBuffer(ch, Math.ceil(sec * sr), sr); for (let c = 0; c < ch; c++) fn(b.getChannelData(c), c); return b; }
  function impulse(sec) { return buf(sec, d => { let l = 0; for (let i = 0; i < d.length; i++) { const t = i / sr, k = 0.35 * Math.exp(-t * 2); l += (rnd() * 2 - 1 - l) * k; d[i] = l * Math.exp(-t * 4.5) * (t < 0.012 ? 0 : 1) * 0.7; } }, 2); }
  // Loop without a click: crossfade the tail into the head.
  const seamless = d => { const n = Math.min(4096, d.length >> 2); for (let i = 0; i < n; i++) { const k = i / n; d[i] = d[i] * Math.sqrt(k) + d[d.length - n + i] * Math.sqrt(1 - k); } };
  const loopEnd = b => b.duration - Math.min(4096, b.length >> 2) / sr;
  const pink = buf(5, d => { let a = 0, b = 0, c = 0; for (let i = 0; i < d.length; i++) { const w = rnd() * 2 - 1; a = 0.99765 * a + w * 0.099; b = 0.963 * b + w * 0.2965; c = 0.57 * c + w * 1.0527; d[i] = (a + b + c + w * 0.1848) * 0.16; } seamless(d); }, 2);
  const white = buf(2, d => { for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1; seamless(d); });
  // Granular dirt: thousands of tiny decaying knocks, soft (loam) or hard (stone), with natural clumping.
  const grains = (rate, lo, hi, dec, clump) => buf(3, d => {
    const n = rate * 3; for (let g = 0; g < n; g++) {
      let t = rnd(); t = (t + clump * 0.03 * Math.sin(t * TAU * 9 + 1.3 * Math.sin(t * TAU * 4))) % 1; const at = Math.floor(Math.abs(t) * (d.length - 2000)), f = lerp(lo, hi, rnd() ** 2), a = rnd() ** 4 * 0.9 + 0.05, k = 1 / (dec * (0.5 + rnd()) * sr), ph = rnd() * TAU, len = Math.min(1800, 5 / k);
      for (let i = 0; i < len; i++) d[at + i] += a * Math.exp(-i * k) * (Math.sin(ph + i / sr * TAU * f) * 0.6 + (rnd() * 2 - 1) * 0.5) * Math.min(1, i / 12);
    } let m = 0; for (const v of d) m = Math.max(m, Math.abs(v)); for (let i = 0; i < d.length; i++) d[i] *= 0.8 / m; seamless(d);
  });
  const softGrain = grains(520, 220, 2400, 0.004, 1), hardGrain = grains(260, 900, 4200, 0.0022, 1);

  const loop = (b, rate = 1) => { const s = ctx.createBufferSource(); s.buffer = b; s.loop = true; s.loopEnd = loopEnd(b); s.playbackRate.value = rate; s.start(0, rnd() * 1.2); return s; };
  const filt = (type, f, q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; };
  const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
  const pan = v => { const p = ctx.createStereoPanner(); p.pan.value = v; return p; };
  const to = (param, v, tc = 0.04) => param.setTargetAtTime(v, now(), tc);

  // ---- continuous layers
  const tyreBus = gain(1); tyreBus.connect(world);
  const rumbleF = filt('lowpass', 300, 0.6), rumbleG = gain(); chain(loop(pink, 0.8), rumbleF, rumbleG, tyreBus);
  const bodyF = filt('bandpass', 95, 1.1), bodyG = gain(); chain(loop(pink, 0.5), bodyF, bodyG, tyreBus);             // weight of the bike through the ground
  const soft = loop(softGrain), softF = filt('lowpass', 2200), softG = gain(); chain(soft, softF, softG, tyreBus);
  const hard = loop(hardGrain), hardG = gain(); chain(hard, filt('highpass', 500), hardG, tyreBus);
  const woodF = filt('bandpass', 210, 5), woodF2 = filt('bandpass', 430, 6), woodG = gain(), woodSrc = loop(softGrain, 0.7); woodSrc.connect(woodF); woodSrc.connect(woodF2); woodF.connect(woodG); woodF2.connect(woodG); woodG.connect(tyreBus);
  const splashG = gain(); chain(loop(white), filt('bandpass', 1900, 0.6), splashG, tyreBus);

  const windL = filt('bandpass', 500, 0.5), windG = gain(), windHi = filt('highpass', 1400, 0.4), windHiG = gain();
  { const s = loop(pink); chain(s, windL, windG, world); chain(s, windHi, windHiG, world); }

  // Freehub: separate metal ticks, never a tone. Each tick is a tiny burst of steel; they are laid into short buffers at the exact wheel
  // phase, so the rate follows the wheel while the sound of one tick stays the same. Every tooth and pawl differs a little.
  const hubG = gain(), SR = ctx.sampleRate; chain(hubG, filt('highpass', 700), filt('lowpass', 8500, 0.5), world);
  const tickLen = Math.floor(SR * 0.021); let ticks = [], teeth = null, hubPhase = 0, hubNext = 0, hubLast = -1;
  // Recorded sounds (see CREDITS.md). Until they have loaded, or if they cannot, the synthesised versions below carry on alone.
  let rec = null, realTicks = null; const tyreRecF = filt('lowpass', 3000, 0.5), tyreRecG = gain(), tyreRec2 = gain(), skidRecG = gain(), skidRecG2 = gain(); chain(tyreRecF, tyreBus); tyreRecG.connect(tyreRecF); tyreRec2.connect(tyreRecF); skidRecG.connect(world); skidRecG2.connect(world);
  function useRecordings(b) {
    const play = (buf, g, at) => { const n = ctx.createBufferSource(); n.buffer = buf; n.loop = true; n.loopStart = 0.03; n.loopEnd = buf.duration - 0.03; n.connect(g); n.start(now(), at); return n; };
    rec = { t1: play(b.tyre, tyreRecG, 0.1), t2: play(b.tyre, tyreRec2, b.tyre.duration * 0.47), s1: play(b.skid, skidRecG, 0.05), s2: play(b.skid2, skidRecG2, 0.05) };
    const d = b.ticks.getChannelData(0), N = Math.floor(d.length / 24); realTicks = Array.from({ length: 24 }, (_, i) => d.slice(i * N, (i + 1) * N)); forgeTicks(hub);
  }
  function forgeTicks(h) {
    if (realTicks) { teeth = Float32Array.from({ length: h.poe }, () => 0.7 + Math.random() * 0.3); ticks = realTicks.map(q => { const a = new Float32Array(tickLen), k = h.pitch; for (let i = 0; i < tickLen; i++) { const u = i * k, j = u | 0; a[i] = (j + 1 < q.length ? q[j] + (q[j + 1] - q[j]) * (u - j) : 0) * Math.min(1, (tickLen - i) / (SR * 0.002)); } return a; }); return; }
    ticks = Array.from({ length: 10 }, () => { const a = new Float32Array(tickLen), d = h.f.map((f, k) => ({ w: TAU * f * (0.95 + Math.random() * 0.1) / SR, p: Math.random() * TAU, a: [1, 0.75, 0.4][k] * (0.75 + Math.random() * 0.5), t: h.dec * [1.5, 1, 0.6][k] * SR / 1000 })); let e = 0;
      for (let i = 0; i < tickLen; i++) { let v = 0; for (const m of d) v += Math.sin(m.w * i + m.p) * m.a * Math.exp(-i / m.t); const n = (Math.random() * 2 - 1) * Math.exp(-i / (SR * 0.00035)) * 1.1; v = (v * 0.55 + n) * Math.min(1, i / (SR * 0.00008)) * Math.min(1, (tickLen - i) / (SR * 0.002)); a[i] = v; e = Math.max(e, Math.abs(v)); }
      for (let i = 0; i < tickLen; i++) a[i] /= e; return a; });
    teeth = Float32Array.from({ length: h.poe }, () => 0.6 + Math.random() * 0.4);
  }
  function spinHub(t, rate) {                                 // rate = ticks per second; keeps ~90 ms queued
    if (rate < 0.5) { hubNext = 0; return; }
    if (hubNext < t + 0.005) hubNext = t + 0.02;
    while (hubNext < t + 0.09) {
      const D = 0.05, n = Math.ceil(D * SR), b = ctx.createBuffer(1, n + tickLen, SR), o = b.getChannelData(0); let ph = hubPhase, k = Math.ceil(ph);
      for (; k < ph + rate * D; k++) { const at = Math.max(0, Math.min(n - 1, Math.round(((k - ph) / rate + (Math.random() - 0.5) * Math.min(0.0011, 0.14 / rate)) * SR))), g = teeth[((k % teeth.length) + teeth.length) % teeth.length] * (0.8 + Math.random() * 0.2); let i = Math.floor(Math.random() * ticks.length); if (i === hubLast) i = (i + 1) % ticks.length; hubLast = i; const q = ticks[i]; for (let m = 0; m < tickLen; m++) o[at + m] += q[m] * g; }
      hubPhase = (ph + rate * D) % (teeth.length * 1000); const src = ctx.createBufferSource(); src.buffer = b; src.connect(hubG); src.start(hubNext); hubNext += n / SR;
    }
  }
  let hub = HUB.kestrel; forgeTicks(hub);

  // drivetrain under load, brakes, skids
  const chainF = filt('bandpass', 2600, 2.5), chainG = gain(); chain(loop(hardGrain, 1.6), chainF, chainG, world);
  const rubG = gain(); chain(loop(white), filt('bandpass', 3100, 2.2), rubG, world);
  const sq1 = ctx.createOscillator(), sq2 = ctx.createOscillator(), sqG = gain(), sqTrem = gain(0.6); sq1.type = 'triangle'; sq1.frequency.value = 1180; sq2.frequency.value = 2395; sq1.start(); sq2.start(); sq1.connect(sqTrem); { const h = gain(0.4); sq2.connect(h); h.connect(sqTrem); } sqTrem.connect(sqG); sqG.connect(world); { const l = loop(pink, 0.4), lg = gain(1.1); l.connect(lg); lg.connect(sqTrem.gain); }
  const skidF = filt('bandpass', 800, 0.8), skidG = gain(); chain(loop(softGrain, 1.9), skidF, skidG, world); const skid2 = gain(); chain(loop(pink, 1.3), filt('bandpass', 420, 0.8), skid2, skidG);

  // ---- ambience
  const amb = gain(1); amb.connect(out);
  const leafG = gain(0), leafF = filt('bandpass', 1500, 0.35); { const s = loop(pink, 0.9), l = pan(-0.4); chain(s, leafF, leafG, l, amb); }
  const creekG = gain(0); { const s = loop(white, 0.6); for (const [f, q, g, p] of [[420, 3, 0.5, -0.3], [780, 5, 0.4, 0.25], [1350, 4, 0.3, 0.1], [2600, 2, 0.12, -0.1]]) { const b = filt('bandpass', f, q), gg = gain(g), lfo = ctx.createOscillator(), lg = gain(f * 0.16); lfo.frequency.value = 0.7 + rnd() * 2.6; lfo.start(); lfo.connect(lg); lg.connect(b.frequency); chain(s, b, gg, pan(p), creekG); } creekG.connect(amb); }

  // ---- one-shot building blocks
  function noiseHit(t, { f = 800, q = 0.8, type = 'bandpass', a = 0.4, dec = 0.12, att = 0.002, f2, src = white, rate = 1, dest = world, wet = 0, p = 0 }) {
    const s = ctx.createBufferSource(); s.buffer = src; s.playbackRate.value = rate; const fl = filt(type, f, q), g = gain(0), pn = pan(p);
    if (f2) { fl.frequency.setValueAtTime(f, t); fl.frequency.exponentialRampToValueAtTime(f2, t + dec); }
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + att); g.gain.exponentialRampToValueAtTime(1e-4, t + att + dec);
    chain(s, fl, g, pn, dest); if (wet) { const w = gain(wet); pn.connect(w); w.connect(verbIn); } s.start(t, rnd() * (src.duration - 0.6)); s.stop(t + att + dec + 0.03);
  }
  function tone(t, { f = 440, f2, a = 0.2, dec = 0.2, att = 0.003, type = 'sine', dest = world, wet = 0, p = 0 }) {
    const o = ctx.createOscillator(), g = gain(0), pn = pan(p); o.type = type; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dec);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + att); g.gain.exponentialRampToValueAtTime(1e-4, t + att + dec); chain(o, g, pn, dest); if (wet) { const w = gain(wet); pn.connect(w); w.connect(verbIn); } o.start(t); o.stop(t + att + dec + 0.03);
  }
  const slap = (t, a) => { const n = 1 + Math.floor(rnd() * 3); for (let i = 0; i < n; i++) { const k = t + i * (0.012 + rnd() * 0.02), g = a * (1 - i * 0.25); noiseHit(k, { f: 2300 + rnd() * 1500, q: 3, a: g * 0.5, dec: 0.03 }); tone(k, { f: 1500 + rnd() * 900, a: g * 0.1, dec: 0.035, type: 'triangle' }); } };
  const squish = (t, a, up) => noiseHit(t, { f: up ? 900 : 1700, f2: up ? 2100 : 600, q: 1.6, a: a * 0.16, dec: 0.13, att: 0.02, src: pink });
  function thud(t, k, surface = 1) {                                          // k 0..1.5
    const hardS = SURF[surface]?.hard ?? 0.2, wood = SURF[surface]?.wood ?? 0;
    tone(t, { f: 108 - k * 14, f2: 40, a: 0.4 + 0.75 * k, dec: 0.13 + 0.15 * k, att: 0.002 });
    noiseHit(t, { type: 'lowpass', f: 420 + 700 * hardS, f2: 120, a: 0.45 + 0.8 * k, dec: 0.09 + 0.1 * k, src: pink, q: 0.6, wet: 0.12 + 0.12 * k });
    noiseHit(t + 0.004, { f: 1300 + 1500 * hardS, a: 0.25 + 0.4 * k, dec: 0.07, src: softGrain, rate: 1.5, q: 0.6 });
    if (wood) tone(t, { f: 196, f2: 172, a: 0.3 * k, dec: 0.2, type: 'triangle', wet: 0.3 });
    if (k > 0.35) slap(t + 0.018, 0.35 + k * 0.4); if (k > 0.25) squish(t + 0.01, 0.6 + k * 0.8, false);
    for (let i = 0; i < 3 + k * 6; i++) noiseHit(t + 0.05 + rnd() * 0.32, { f: 700 + rnd() * 2200, q: 2, a: 0.05 * k, dec: 0.025, p: rnd() * 1.2 - 0.6 });   // thrown dirt pattering down
  }
  function crash(t, k) {
    thud(t, 0.5 * k + 0.2); for (let i = 0; i < 4; i++) { const d = t + 0.09 + i * 0.13 + rnd() * 0.08; noiseHit(d, { type: 'lowpass', f: 520, f2: 180, a: k * (0.3 - i * 0.06), dec: 0.13, src: pink, p: rnd() - 0.5 }); }        // a tumble in loose dirt: soft, no clatter
    noiseHit(t + 0.1, { f: 900, f2: 350, a: 0.3 * k, dec: 0.7, att: 0.05, src: softGrain, rate: 1.4, q: 0.6 });
  }

  // ---- birds: three singers, rarely together, further off when you are moving fast
  const BIRDS = [
    (t, a, p) => { const f = 3300 + rnd() * 500; for (let i = 0; i < 2 + rnd() * 2; i++) bird(t + i * 0.32, f * (i ? 0.84 : 1), f * (i ? 0.83 : 0.99), 0.24, a, p, 4); },                                       // chickadee: two clear falling notes
    (t, a, p) => { let f = 4200 + rnd() * 900; for (let i = 0; i < 6 + rnd() * 7; i++) { bird(t + i * 0.085, f, f * (0.72 + rnd() * 0.6), 0.055, a * 0.8, p, 40); f *= 0.98; } },                                   // warbler trill
    (t, a, p) => { const f = 2300 + rnd() * 700, n = 3 + Math.floor(rnd() * 3); let k = t; for (let i = 0; i < n; i++) { const d = 0.1 + rnd() * 0.16; bird(k, f * (0.9 + rnd() * 0.5), f * (0.9 + rnd() * 0.6), d, a, p, 12); k += d + 0.05; } }, // thrush phrase
  ];
  function bird(t, f, f2, d, a, p, trem) {
    const o = ctx.createOscillator(), g = gain(0), m = ctx.createOscillator(), mg = gain(f * 0.012), pn = pan(p), w = gain(0.9); m.frequency.value = trem; m.connect(mg); mg.connect(o.frequency);
    o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f2, t + d); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + d * 0.25); g.gain.linearRampToValueAtTime(a * 0.7, t + d * 0.7); g.gain.linearRampToValueAtTime(0, t + d);
    chain(o, g, pn, amb); pn.connect(w); w.connect(verbIn); o.start(t); o.stop(t + d + 0.02); m.start(t); m.stop(t + d + 0.02);
  }
  let birdAt = 1.5;

  // ---- music: slow plucked figures over a held fifth, only if asked for
  let beat = 0, nextNote = 0, musicOn = false; const SCALE = [0, 2, 3, 5, 7, 9, 10], ROOTS = [0, 0, -4, 3, -2, -2, 5, 0];
  const musicVerb = gain(0.5); musicVerb.connect(verbIn);
  const hz = n => 110 * 2 ** (n / 12);
  function musicStep(t) {
    const bar = Math.floor(beat / 8) % ROOTS.length, root = ROOTS[bar], b = beat % 8;
    if (b === 0) for (const [n, a] of [[root - 12, 0.13], [root + 7 - 12, 0.07], [root + 12, 0.035]]) { const o = ctx.createOscillator(), g = gain(0), f = filt('lowpass', 420, 0.5); o.type = 'sawtooth'; o.frequency.value = hz(n); o.detune.value = rnd() * 8 - 4; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + 1.4); g.gain.linearRampToValueAtTime(0, t + 5.4); chain(o, f, g, music); g.connect(musicVerb); o.start(t); o.stop(t + 5.5); }
    if (rnd() < (b % 2 ? 0.3 : 0.62)) { const deg = SCALE[Math.floor(rnd() * SCALE.length)], n = (rnd() < 0.3 ? 24 : 12) + deg + (rnd() < 0.5 ? root : 0); tone(t, { f: hz(n), a: 0.075, dec: 1.3, att: 0.006, type: 'triangle', dest: music, p: rnd() * 0.8 - 0.4, wet: 0.35 * music.gain.value }); tone(t, { f: hz(n + 12), a: 0.02, dec: 0.5, dest: music }); }
    beat++;
  }

  // ---- per-frame
  let prevF = 0, prevR = 0, slapT = 0, squishT = 0, wasGround = true, skidHold = 0;
  function update(dt, s, x = {}) {
    if (!s) return; const t = now(), wheelsF = s.wheels[0], wheelsR = s.wheels[1], active = x.paused ? 0 : 1, title = x.title ? 0.45 : 1;
    const v = s.speed || 0, contacts = ((wheelsF.contact ? 0.45 : 0) + (wheelsR.contact ? 0.55 : 0)) * (s.crashed ? 0 : 1), sf = SURF[(wheelsR.contact ? wheelsR : wheelsF).surface] || SURF[1], sp = clamp(v / 14, 0, 1.6);
    to(world.gain, active * title, 0.06);
    // Tyres. Contact drives the bus with a very short time constant: silence under you is what sells a jump.
    to(tyreBus.gain, contacts, contacts > 0 ? 0.012 : 0.022);
    const load = clamp(((wheelsF.load || 0) + (wheelsR.load || 0)) / 900, 0.4, 1.7), lv = isFinite(load) ? load : 1;
    to(rumbleG.gain, sf.low * 0.36 * Math.pow(sp, 0.9) * (0.7 + 0.3 * lv)); to(rumbleF.frequency, 130 + sf.cut * (0.25 + 0.9 * sp));
    to(bodyG.gain, 0.38 * Math.pow(sp, 1.1) * lv); to(bodyF.frequency, 62 + 60 * sp);
    to(softG.gain, (1 - sf.hard) * sf.crack * 1.7 * Math.pow(sp, 0.75)); to(soft.playbackRate, 0.45 + sp * 0.75); to(softF.frequency, 1400 + 4600 * sp);
    to(hardG.gain, sf.hard * sf.crack * 0.95 * Math.pow(sp, 0.75)); to(hard.playbackRate, 0.5 + sp * 0.7);
    to(woodG.gain, sf.wood * 1.5 * Math.pow(sp, 0.7)); to(woodSrc.playbackRate, 0.4 + sp * 0.7);
    if (rec) {          // the real thing leads, the synthesised grain only adds what changes with the surface
      const dirt = (1 - sf.wood * 0.8) * (0.55 + 0.6 * sf.crack + 0.25 * sf.hard), g = 1.5 * dirt * Math.pow(sp, 0.8) * (0.75 + 0.25 * lv); to(tyreRecG.gain, g * 0.75); to(tyreRec2.gain, g * 0.5 * clamp(sp * 1.4 - 0.2, 0, 1));
      to(rec.t1.playbackRate, 0.72 + sp * 0.5); to(rec.t2.playbackRate, 0.84 + sp * 0.62); to(tyreRecF.frequency, 1500 + 8000 * clamp(sp, 0, 1.2));
      for (const q of [softG, hardG]) to(q.gain, q.gain.value * 0.0 + (q === softG ? (1 - sf.hard) * sf.crack * 0.55 : sf.hard * sf.crack * 0.4) * Math.pow(sp, 0.75));
    }
    to(splashG.gain, wheelsR.surface === 6 && wheelsR.contact ? 0.2 * clamp(v / 6, 0, 1) : 0, 0.05);
    // Wind: quadratic with speed, brighter and closer in the air.
    const air = s.grounded ? 0 : 1, w = clamp(v / 20, 0, 1.4) ** 2; to(windG.gain, 0.62 * w * (1 + air * 0.7) + 0.04 * air, 0.12); to(windL.frequency, 300 + 38 * v, 0.15); to(windHiG.gain, 0.12 * w * (1 + air * 0.9), 0.12);
    // Freehub
    const rps = Math.abs(wheelsR.omega || 0) / TAU, coasting = !s.pedaling && rps > 0.12 && !s.crashed && active; spinHub(t, coasting ? rps * hub.poe : 0);
    // present when rolling slowly or in the air, tucked under the tyres at speed
    to(hubG.gain, coasting ? hub.gain * (realTicks ? 0.26 : 0.17) * (1 - 0.35 * clamp(v / 14, 0, 1)) * (1 + air * 0.45) : 0, coasting ? 0.03 : 0.015);
    to(chainG.gain, s.pedaling ? 0.1 * clamp(v / 5, 0.2, 1) : 0, 0.05);
    // Brakes and slides
    const br = Math.max(s.brakeF || 0, s.brakeR || 0), locked = (s.brakeR || 0) > 0.3 && v > 1.5 && Math.abs(wheelsR.omega || 0) * 0.35 < v * 0.55, slip = clamp((Math.abs(wheelsR.slipLat || 0) + Math.abs(wheelsF.slipLat || 0) * 0.6) - 0.16, 0, 1);
    to(rubG.gain, 0.045 * br * clamp(v / 6, 0, 1) * (locked ? 0.3 : 1)); to(sqG.gain, br > 0.75 && !locked && v > 5 ? 0.028 * clamp((v - 5) / 8, 0, 1) : 0, 0.12); to(sq1.frequency, 1130 + v * 6); to(sq2.frequency, 2290 + v * 12);
    skidHold = Math.max(0, skidHold - dt); const sk = contacts * Math.max(locked ? 1 : 0, skidHold > 0 ? 0.7 : 0, slip * 0.8) * clamp(v / 7, 0, 1); to(skidG.gain, (rec ? 0.22 : 0.95) * sk, 0.03); if (rec) { const side = clamp(slip * 1.5, 0, 1); to(skidRecG.gain, 1.25 * sk * (1 - 0.6 * side), 0.03); to(skidRecG2.gain, 1.15 * sk * side, 0.04); to(rec.s1.playbackRate, 0.8 + 0.028 * v); to(rec.s2.playbackRate, 0.82 + 0.03 * v); } to(skidF.frequency, 520 + 40 * v + 700 * sf.hard);
    // Suspension and chain, from how fast the wheels are moving through their travel
    if (dt > 0 && active) {
      const cf = (wheelsF.compression - prevF) / dt, cr = (wheelsR.compression - prevR) / dt; slapT -= dt; squishT -= dt; const big = Math.max(Math.abs(cr), Math.abs(cf) * 0.7);
      if (wasGround && s.grounded && slapT <= 0 && big > 3.2 && v > 3) { slap(t, clamp((big - 2) / 14, 0.12, 0.6)); slapT = 0.07 + rnd() * 0.12; }
      if (squishT <= 0 && Math.max(cf, cr) > 2.6) { squish(t, clamp(Math.max(cf, cr) / 10, 0.2, 1), false); squishT = 0.2; } else if (squishT <= 0 && Math.min(cf, cr) < -4) { squish(t, 0.35, true); squishT = 0.25; }
      wasGround = s.grounded;
    } prevF = wheelsF.compression; prevR = wheelsR.compression;
    // Forest: masked by your own noise at speed
    const calm = 1 - clamp(v / 16, 0, 0.8), can = x.canopy ?? 0.5; to(amb.gain, x.paused ? 0.4 : 1, 0.4); to(leafG.gain, (0.045 + 0.06 * can) * (0.7 + 0.5 * Math.sin(t * 0.31) * Math.sin(t * 0.13 + 1)) * (0.5 + 0.5 * calm), 0.6);
    to(creekG.gain, 0.3 * Math.exp(-(x.lake ?? 1e9) / 55), 0.5);
    if (t > birdAt) { const far = 0.3 + rnd() * 0.7; BIRDS[Math.floor(rnd() * BIRDS.length)](t + 0.05, 0.05 * far * (0.35 + 0.65 * calm) * (0.35 + can), rnd() * 1.7 - 0.85); birdAt = t + 1.6 + rnd() ** 2 * 9; }
    if (musicOn) { if (nextNote < t) nextNote = t + 0.05; while (nextNote < t + 0.12) { musicStep(nextNote); nextNote += 0.68; } }
  }

  function event(name, e = {}) {
    const t = now() + 0.002;
    if (name === 'land') { const k = clamp((e.impact || 3) / 9, 0.12, 1.4); thud(t, k, e.surface ?? 1); }
    else if (name === 'crash') crash(t, 1); else if (name === 'bottomout') { tone(t, { f: 150, f2: 70, a: 0.4, dec: 0.09, type: 'triangle' }); noiseHit(t, { f: 1100, a: 0.22, dec: 0.05, q: 1.5 }); }
    else if (name === 'bash') { noiseHit(t, { f: 1500, a: 0.28, dec: 0.07, q: 1.2, wet: 0.15 }); tone(t, { f: 640, f2: 520, a: 0.12, dec: 0.12, type: 'triangle' }); }
    else if (name === 'skid') skidHold = 0.25; else if (name === 'takeoff') squish(t, 0.7, true);
  }
  // Interface sounds are knocks on wood and enamel, not beeps.
  const knock = (t, f, a, dec = 0.05) => { tone(t, { f, f2: f * 0.86, a, dec, type: 'triangle', dest: ui }); noiseHit(t, { f: f * 3.2, q: 1.5, a: a * 0.5, dec: 0.018, dest: ui }); };
  const bell = (t, f, a, dec = 0.9) => { for (const [m, k, d] of [[1, 1, 1], [2.01, 0.45, 0.6], [2.98, 0.22, 0.4], [5.1, 0.1, 0.2]]) tone(t, { f: f * m, a: a * k, dec: dec * d, dest: ui, wet: 0.2 }); };
  function play(name, o = {}) {
    const t = now() + 0.002;
    switch (name) {
      case 'tick': knock(t, 760, 0.05, 0.03); break; case 'click': knock(t, 420, 0.16); break;
      case 'whoosh': noiseHit(t, { f: 300, f2: 1100, a: 0.14, att: 0.16, dec: 0.3, src: pink, q: 0.7, dest: ui }); break;
      case 'gate': knock(t, 300, 0.3, 0.08); knock(t + 0.09, 230, 0.26, 0.1); noiseHit(t, { f: 2600, a: 0.1, dec: 0.12, dest: ui }); break;                       // start gate dropping
      case 'split': bell(t, 1244, 0.07, 0.4); break;
      case 'finish': bell(t, 659, 0.12); break; case 'medal': [523, 659, 784, 1046].forEach((f, i) => bell(t + i * 0.11, f, 0.1, 1.2)); break;
      case 'trick': knock(t, 520 * 2 ** (Math.min(7, o.n || 1) / 12), 0.17, 0.08); break;
      case 'bank': for (let i = 0; i < Math.min(5, o.n || 1) + 1; i++) knock(t + i * 0.055, 440 * 2 ** (i * 2 / 12), 0.13, 0.07); break;
      case 'token': bell(t, 1568, 0.09, 0.9); bell(t + 0.08, 2093, 0.08, 1.1); break;                                                                             // coin
      case 'view': bell(t, 440, 0.1, 1.8); bell(t + 0.22, 659, 0.08, 1.8); break;
      case 'stamp': knock(t, 170, 0.4, 0.1); noiseHit(t, { type: 'lowpass', f: 1200, a: 0.25, dec: 0.05, dest: ui }); bell(t + 0.12, 880, 0.06, 0.8); break;
      case 'lift': for (let i = 0; i < 4; i++) knock(t + i * 0.13, 190 + (i % 2) * 40, 0.16, 0.09); noiseHit(t, { f: 240, a: 0.12, att: 0.2, dec: 0.7, src: pink, dest: ui }); break;
      case 'shutter': knock(t, 1500, 0.12, 0.02); knock(t + 0.05, 1100, 0.12, 0.025); break;
      case 'freehub': for (let i = 0; i < 16; i++) noiseHit(t + i * 0.028 * (1 + i * 0.05), { f: hub.f[0], q: 4, a: 0.14 * (1 - i / 20), dec: 0.01, dest: ui }); break;
    }
  }
  return {
    update, event, play, limit, out,
    useRecordings, setHub(h) { hub = h; forgeTicks(h); },
    setVolume(v) { to(out.gain, 0.8 * v * v * 1.25, 0.03); },
    setMusic(v) { musicOn = v > 0; to(music.gain, v * 0.8, 0.4); },
  };
}

/** Live wrapper: silent and harmless until unlock() is called from a user gesture. */
export async function loadRecordings(ctx) {
  const { loadBinary } = await import('../core/assets.js'), out = {};
  await Promise.all([['tyre', 'mp3'], ['skid', 'mp3'], ['skid2', 'mp3'], ['ticks', 'wav']].map(async ([n, x]) => { const d = await loadBinary(`audio/${n}.${x}`); out[n] = await new Promise((ok, no) => { const p = ctx.decodeAudioData(d, ok, no); p?.then?.(ok, no); }); })); return out;
}
/** A few spoken words in the browser's own voice. Quietly does nothing where there is none. */
function speak(text, volume) {
  try { const S = globalThis.speechSynthesis; if (!S || volume <= 0.01) return; S.cancel(); const u = new SpeechSynthesisUtterance(text), v = S.getVoices().filter(x => /^en/i.test(x.lang)); u.voice = v.find(x => /^(Daniel|Alex|Evan|Nathan|Aaron|Reed|Google UK English Male|Microsoft (Guy|David))/i.test(x.name)) || v[0] || null; u.lang = u.voice?.lang || 'en-US'; u.rate = 1.05; u.pitch = 1.15; u.volume = Math.min(1, volume * 1.1); S.speak(u); } catch { /* no voice here */ }
}

export function createAudio() {
  let ctx = null, eng = null, vol = 0.8, mus = 0, hubId = 'kestrel', failed = false;
  return {
    get ready() { return !!eng; }, get context() { return ctx; },
    unlock() {
      if (failed) return; if (ctx) { if (ctx.state === 'suspended' && !document.hidden) ctx.resume?.().catch(() => {}); return; }
      try { const C = globalThis.AudioContext || globalThis.webkitAudioContext; if (!C) { failed = true; return; } ctx = new C({ latencyHint: 'interactive' }); eng = createEngine(ctx); eng.setHub(HUB[hubId]); loadRecordings(ctx).then(b => eng.useRecordings(b)).catch(e => console.warn('Recorded sounds did not load; using synthesised ones', e)); eng.out.gain.value = 0; eng.setVolume(vol); eng.setMusic(mus); ctx.resume?.().catch(() => {}); }
      catch (e) { failed = true; ctx = eng = null; console.warn('Sound is unavailable', e); }
    },
    suspend(v) { if (!ctx) return; (v ? ctx.suspend() : ctx.resume()).catch(() => {}); },
    update(dt, s, x) { if (eng && ctx.state === 'running') eng.update(dt, s, x); },
    event(n, e) { if (eng && ctx.state === 'running') eng.event(n, e); }, play(n, o) { if (eng && ctx.state === 'running') eng.play(n, o); },
    say(text) { speak(text, vol); }, hush() { try { globalThis.speechSynthesis?.cancel(); } catch { /* no voice */ } },
    setVolume(v) { vol = v; eng?.setVolume(v); }, setMusic(v) { mus = v; eng?.setMusic(v); },
    setBike(b) { hubId = HUB[b?.id || b] ? b.id || b : 'kestrel'; eng?.setHub(HUB[hubId]); },
  };
}
export { HUB };
