// Small DOM helpers and the drawn symbols shared by every screen.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k]; if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v; else if (k === 'html') el.innerHTML = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}
/** Write text only when it changed: the HUD runs every frame and must not thrash layout. */
export const setText = (el, t) => { if (el.__t !== t) { el.__t = t; el.textContent = t; } };
export const toggle = (el, c, on) => { const k = '__' + c; if (el[k] !== on) { el[k] = on; el.classList.toggle(c, on); } };

export const GRADE_NAME = { green: 'Green', blue: 'Blue', black: 'Black', doubleblack: 'Double black' };
export const GRADE_COLOR = { green: '#2a8748', blue: '#1b5cab', black: '#17191b', doubleblack: '#17191b' };
const shape = {
  green: '<circle cx="12" cy="12" r="9.2"/>', blue: '<rect x="3.4" y="3.4" width="17.2" height="17.2" rx=".8"/>',
  black: '<path d="M12 .9 23.1 12 12 23.1.9 12Z"/>', doubleblack: '<path d="M10.5 2.5 20 12l-9.500 9.500L1 12Z"/><path d="M25.500 2.5 35 12l-9.500 9.500L16 12Z"/>',
};
/** The real trail-difficulty marks, with a white keyline so black still reads on dark enamel. */
export const gradeMark = g => `<svg class="mark" viewBox="0 0 ${g === 'doubleblack' ? 36 : 24} 24" role="img" aria-label="${GRADE_NAME[g]}" fill="${GRADE_COLOR[g]}" stroke="#fff" stroke-width="1.8" stroke-linejoin="round">${shape[g]}</svg>`;
export function drawGradeMark(g, grade, x, y, r) {
  g.save(); g.translate(x, y); g.fillStyle = GRADE_COLOR[grade]; g.strokeStyle = '#fff'; g.lineWidth = r * 0.28; g.lineJoin = 'round';
  const dia = cx => { g.beginPath(); g.moveTo(cx, -r); g.lineTo(cx + r, 0); g.lineTo(cx, r); g.lineTo(cx - r, 0); g.closePath(); g.stroke(); g.fill(); };
  if (grade === 'green') { g.beginPath(); g.arc(0, 0, r * 0.85, 0, 7); g.stroke(); g.fill(); }
  else if (grade === 'blue') { g.beginPath(); g.rect(-r * 0.78, -r * 0.78, r * 1.56, r * 1.56); g.stroke(); g.fill(); }
  else if (grade === 'black') dia(0); else { dia(-r * 0.72); dia(r * 0.72); }
  g.restore();
}
/** Medal: a flat enamel disc on a ribbon notch, not a trophy emoji. */
export const medalMark = m => m ? `<svg class="medal medal-${m}" viewBox="0 0 24 28" role="img" aria-label="${m} medal"><path d="M6 1h12v9H6Z" class="rib"/><circle cx="12" cy="17" r="9.500"/><path d="M12 11.200 14 15.200l4.300.5-3.200 3 .9 4.300-4-2.200-4 2.200.9-4.300-3.200-3 4.300-.5Z" class="star"/></svg>`
  : `<svg class="medal medal-none" viewBox="0 0 24 28" aria-hidden="true"><circle cx="12" cy="17" r="9"/></svg>`;
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const fmtDist = (m, units) => units === 'mph' ? (m * 0.000621371 >= 0.2 ? (m * 0.000621371).toFixed(1) + ' mi' : Math.round(m * 3.281) + ' ft') : m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m';
export const fmtHeight = (m, units) => units === 'mph' ? Math.round(m * 3.281) + ' ft' : Math.round(m) + ' m';
