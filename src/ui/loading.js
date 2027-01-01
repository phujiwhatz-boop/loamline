// The loading screen is a contour map with a trail being drawn down it: the line is the progress bar.
import { h, reducedMotion } from './dom.js';
import { contourLines } from './contours.js';
import { hash2, lerp } from '../core/rng.js';
import { MAP } from '../maps/current.js';

/** Shared between the loading screen and the game: whoever is built last hooks up the title. */
export const session = { showTitle: null };

export function ensureStyles() {
  if ([...document.styleSheets].some(s => /ui\/style\.css/.test(s.href || '')) || document.querySelector('link[href*="ui/style.css"]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('./style.css', import.meta.url).href }));
}
const noise = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), f = t => t * t * (3 - 2 * t), u = f(x - xi), v = f(y - yi); return lerp(lerp(hash2(xi, yi, 3), hash2(xi + 1, yi, 3), u), lerp(hash2(xi, yi + 1, 3), hash2(xi + 1, yi + 1, 3), u), v); };

export function createLoadingScreen(root) {
  ensureStyles();
  const canvas = h('canvas', { class: 'load-map' }), label = h('p', { class: 'load-label', role: 'status' }, 'Unfolding the map'), pct = h('span', { class: 'load-pct' }, '');
  const start = h('button', { class: 'board board-go load-start', type: 'button', hidden: true }, h('span', null, 'Ride'));
  const el = h('section', { class: 'load' }, canvas, h('div', { class: 'load-title' }, h('h1', { class: 'wordmark' }, 'Loamline'), h('p', { class: 'load-place' }, MAP.name), h('div', { class: 'load-row' }, label, pct), start));
  root.append(el);
  // An invented hill for the background: the real one doesn't exist yet at this point.
  const N = 96, M = 64, grid = new Float32Array(N * M);
  for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) {
    const x = i / (N - 1), y = j / (M - 1), d = Math.hypot((x - 0.66) * 1.5, (y - 0.12) * 0.95);
    grid[j * N + i] = 100 * Math.exp(-d * 1.75) + 17 * noise(x * 5, y * 3.4) + 7 * noise(x * 12 + 4, y * 8) - 9 * Math.abs(noise(x * 4 + 9, y * 2.500) - 0.5);
  }
  const lines = contourLines(grid, N, M, 3.4);
  // Trail: follow the fall line with a swing to it.
  const path = []; for (let t = 0; t <= 1.0001; t += 0.004) path.push([0.665 - 0.12 * t + Math.sin(t * 15 + 0.4) * 0.062 * (0.35 + t) + Math.sin(t * 37) * 0.008, 0.13 + t * 0.75]);
  const bg = document.createElement('canvas'); let W = 0, H = 0, dpr = 1, shown = 0, goal = 0, raf = 0, gone = false;
  function layout() {
    dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight; canvas.width = bg.width = W * dpr; canvas.height = bg.height = H * dpr;
    const g = bg.getContext('2d'); g.scale(dpr, dpr); g.fillStyle = '#d6dfd2'; g.fillRect(0, 0, W, H);
    g.lineJoin = 'round';
    for (const l of lines) { g.beginPath(); for (let i = 0; i < l.pts.length; i += 2) { const x = l.pts[i] / (N - 1) * W, y = l.pts[i + 1] / (M - 1) * H; i ? g.lineTo(x, y) : g.moveTo(x, y); } const idx = l.index % 5 === 0; g.strokeStyle = idx ? '#93a48f' : '#b4c1af'; g.lineWidth = (idx ? 1.5 : 0.9) * Math.max(1, H / 900); g.stroke(); }
  }
  function draw() {
    const g = canvas.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(bg, 0, 0); g.scale(dpr, dpr);
    const n = Math.max(2, Math.round(shown * (path.length - 1)) + 1), u = Math.max(1, H / 760);
    const trace = k => { g.beginPath(); for (let i = 0; i < k; i++) g.lineTo(path[i][0] * W, path[i][1] * H); };
    g.lineCap = g.lineJoin = 'round'; trace(path.length); g.setLineDash([1, 9 * u]); g.strokeStyle = '#7d907b'; g.lineWidth = 3 * u; g.stroke(); g.setLineDash([]);
    trace(n); g.strokeStyle = '#f7faf4'; g.lineWidth = 11 * u; g.stroke(); trace(n); g.strokeStyle = '#1b5cab'; g.lineWidth = 6 * u; g.stroke();
    const e = path[n - 1]; g.fillStyle = '#f7faf4'; g.beginPath(); g.arc(e[0] * W, e[1] * H, 11 * u, 0, 7); g.fill(); g.fillStyle = '#16241d'; g.beginPath(); g.arc(e[0] * W, e[1] * H, 7 * u, 0, 7); g.fill();
  }
  function tick() { if (gone) return; shown += (goal - shown) * (reducedMotion() ? 1 : 0.12); if (Math.abs(goal - shown) > 0.0015) { draw(); raf = requestAnimationFrame(tick); } else { shown = goal; draw(); raf = 0; } }
  const onResize = () => { layout(); draw(); }; addEventListener('resize', onResize); layout(); draw();
  const remove = () => { gone = true; removeEventListener('resize', onResize); el.classList.add('gone'); setTimeout(() => el.remove(), 900); };
  return {
    el,
    progress(p, text) { goal = Math.max(goal, Math.min(1, p)); if (text) label.textContent = text; pct.textContent = Math.round(goal * 100) + '%'; shown += (goal - shown) * 0.5; draw(); if (!raf) raf = requestAnimationFrame(tick); },
    /** Resolves when the player starts riding (always inside a user gesture). */
    done() {
      if (session.showTitle) { remove(); return session.showTitle(); }
      label.textContent = ''; pct.textContent = ''; start.hidden = false; start.focus();
      return new Promise(res => start.addEventListener('click', () => { remove(); res('ride'); }, { once: true }));
    },
  };
}
