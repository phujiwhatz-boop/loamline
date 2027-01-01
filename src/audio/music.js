// The soundtrack: songs made by the owner of the game, one loaded at a time. Three moods (title, riding, racing), shuffled, cross-faded.
import { assetURL, loadBinary } from '../core/assets.js';
export const TRACKS = [
  { id: 'measured-silence', title: 'Measured Silence', mood: 'title' },
  { id: 'fast-feet-soft-heart', title: 'Fast Feet, Soft Heart', mood: 'ride' }, { id: 'buant-two-step', title: 'Buant Two-Step', mood: 'ride' }, { id: 'fluid-breakbeats', title: 'Fluid Breakbeats', mood: 'ride' },
  { id: 'take-the-long-way', title: 'Take the Long Way', mood: 'ride' }, { id: 'take-the-long-way-2', title: 'Take the Long Way', mood: 'ride' },
  { id: 'arcade-aggression', title: 'Arcade Aggression', mood: 'race' }, { id: 'still-out-front', title: 'Still Out Front', mood: 'race' }, { id: 'still-coming-around', title: 'Still Coming Around', mood: 'race' },
];
const FADE = 1.8;

/** Next song of a mood: every one is heard before any comes round again, and never the same title twice running. */
export function createQueue(rnd = Math.random) {
  const bags = {}; let last = null;
  return mood => {
    const pool = TRACKS.filter(t => t.mood === mood); let bag = bags[mood]; if (!bag?.length) bag = bags[mood] = pool.map(t => [rnd(), t]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    let i = bag.findIndex(t => t.title !== last); if (i < 0) { const other = pool.filter(t => t.title !== last); if (other.length) { bag.push(other[Math.floor(rnd() * other.length)]); i = bag.length - 1; } else i = 0; }
    const t = bag.splice(i, 1)[0]; last = t.title; return t;
  };
}

/** ctx: AudioContext; dest: node to play into. onSong(track) is called when a new one starts. */
export function createMusic(ctx, dest, onSong) {
  const bus = ctx.createGain(), soft = ctx.createBiquadFilter(), next = createQueue(); bus.gain.value = 0; soft.type = 'lowpass'; soft.frequency.value = 20000; soft.Q.value = 0.3; soft.connect(bus); bus.connect(dest);
  let level = 0, mood = '', deck = null, loading = false, turn = 0, fails = 0, held = false, duck = 1;
  const to = (p, v, k) => p.setTargetAtTime(v, ctx.currentTime, k);

  /** A song as something with play / pause / left, streamed where the host lets us and decoded in memory where it does not. */
  async function open(track) {
    const g = ctx.createGain(); g.gain.value = 0; g.connect(soft); const name = `music/${track.id}.mp3`; let bytes = null, url = assetURL(name), blob = null;
    if (globalThis.LOAM_PACKED) { bytes = await loadBinary(name); url = blob = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' })); }
    try {
      const el = new Audio(); el.preload = 'auto'; el.src = url;
      await new Promise((ok, no) => { el.addEventListener('canplay', ok, { once: true }); el.addEventListener('error', () => no(new Error('media ' + (el.error?.code || ''))), { once: true }); setTimeout(() => no(new Error('slow')), 25000); el.load(); });
      const src = ctx.createMediaElementSource(el); src.connect(g); bytes = null;
      return { track, g, play: () => el.play(), pause: () => el.pause(), left: () => el.ended ? 0 : (el.duration || 1e9) - el.currentTime, close() { el.pause(); src.disconnect(); g.disconnect(); el.removeAttribute('src'); el.load(); if (blob) URL.revokeObjectURL(blob); } };
    } catch (e) {
      if (blob) URL.revokeObjectURL(blob); const buf = await ctx.decodeAudioData(bytes || await loadBinary(name)); let src = null, at = 0, t0 = 0;
      const stop = () => { if (!src) return; at += ctx.currentTime - t0; src.stop(); src.disconnect(); src = null; };
      return { track, g, play() { if (src) return; src = ctx.createBufferSource(); src.buffer = buf; src.connect(g); t0 = ctx.currentTime; src.start(0, at); }, pause: stop, left: () => buf.duration - at - (src ? ctx.currentTime - t0 : 0), close() { stop(); g.disconnect(); } };
    }
  }
  function drop(d, k = FADE) { to(d.g.gain, 0, k / 3); d.gone = true; setTimeout(() => d.close(), k * 1000 + 300); }
  async function change() {
    const ticket = ++turn, track = next(mood); loading = true;
    try {
      const d = await open(track); if (ticket !== turn || !level) { d.close(); return; }
      if (deck) drop(deck); deck = d; if (!held) await d.play(); to(d.g.gain, 1, FADE / 4); fails = 0; loading = false; onSong?.(track);
    } catch (e) { if (ticket !== turn) return; loading = false; if (++fails < 4) setTimeout(() => { if (level && !loading) change(); }, 1500 * fails); else console.warn('Music did not load', e); }
  }
  return {
    get track() { return deck && !deck.gone ? deck.track : null; },
    /** 0 = off (nothing is downloaded), 1 = full. */
    setLevel(v) { const was = level; level = v; to(bus.gain, v ** 1.5 * duck, 0.15); if (!v) { turn++; loading = false; if (deck) { drop(deck, 0.5); deck = null; } } else if (!was && mood) { fails = 0; change(); } },
    skip() { if (level && mood && !loading) { fails = 0; change(); } },
    /** Frozen with the page: nothing moves on while nobody is listening. */
    hold(v) { held = v; if (deck) { if (v) deck.pause(); else Promise.resolve(deck.play()).catch(() => {}); } },
    /** quiet: a menu is open, or the rider is speaking. */
    update(want, quiet) {
      if (!level) { mood = want; return; }
      if (want !== mood) { mood = want; change(); } else if (deck && !loading && !held && deck.left() < FADE) change();
      const q = quiet ? 0.5 : 1; if (q !== duck) { duck = q; to(bus.gain, level ** 1.5 * duck, 0.25); to(soft.frequency, quiet ? 1400 : 20000, 0.2); }
    },
  };
}
