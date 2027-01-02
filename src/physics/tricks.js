// Names and scores for one flight. Pure functions of the accumulated rotations, so they are easy to test.
const DEG = 180 / Math.PI;
const STYLES = { nohander: ['No-hander', 220], superman: ['Superman', 360], nofooter: ['No-footer', 200] };
const MULT = ['', '', 'Double ', 'Triple ', 'Quad '];

/** Rotations count once they are within ~110 degrees of a full turn: a flip starts nose-up off the lip and ends
 * nose-down on the landing, so a finished one is always short of 360. Landing it is judged separately. */
export function countTurns(rad) { return Math.trunc((Math.abs(rad) + 1.95) / (2 * Math.PI)); }

/** f: {flip (+back, rad), spin (+left, rad), whip (peak, rad), table (peak rad), nose, tail, airTime, height} -> tricks[] of {name, points} */
export function nameTricks(f, out) {
  out.length = 0;
  const flips = countTurns(f.flip), half = Math.floor((Math.abs(f.spin) + 0.75) / Math.PI);
  const whipDeg = Math.round(Math.abs(f.whip) * DEG / 5) * 5, tableDeg = Math.abs(f.table) * DEG;
  if (flips > 0) {
    const back = f.flip > 0, base = back ? 500 : 620;
    out.push({ name: `${MULT[Math.min(4, flips)]}${back ? 'Backflip' : 'Front Flip'}`, points: Math.round(base * (flips === 1 ? 1 : flips * 1.45)) });
  }
  if (half >= 2) {
    const d = (half - half % 2) * 180, w = Math.max(0.01, f.axW || 0), b = (f.axB || 0) / w, sd = (f.axS || 0) / w, ax = sd > 0.5 ? 'Flatspin ' : b > 0.32 ? 'Cork ' : b < -0.32 ? 'Bio ' : '';
    out.push({ name: `${ax}${d}`, points: Math.round((d === 360 ? 420 : d === 720 ? 1000 : d * 1.6) * (ax ? 1.35 : 1)) });
  }
  if (f.style && f.styleT > 0.18) { const S = STYLES[f.style]; if (S) out.push({ name: S[0], points: Math.round(S[1] * (0.6 + Math.min(1, f.styleT / 0.8))) }); }
  if (tableDeg > 48) out.push({ name: 'Tabletop', points: Math.round(180 + tableDeg * 1.6) });
  else if (whipDeg >= 30) out.push({ name: `${whipDeg}° Whip`, points: Math.round(60 + whipDeg * 3.6) });
  for (const [v, n, p] of [[f.tail, 'Tailwhip', 600], [f.bars, 'Barspin', 380]]) { const k = Math.round((v || 0) / (2 * Math.PI)); if (k > 0) out.push({ name: (MULT[Math.min(4, k)] || '') + n, points: Math.round(p * k * (1 + 0.25 * (k - 1))) }); }
  if (out.length > 1) out[0].combo = true;
  if (!out.length && f.airTime > 1.25) out.push({ name: 'Big Air', points: Math.round(f.airTime * 110) });
  return out;
}

export function scoreFlight(tricks, airTime, height, quality, hold = 0) {
  let p = 0; for (const t of tricks) p += t.points;
  if (tricks.length > 1) p *= 1 + 0.25 * (tricks.length - 1);        // doing two things at once is the hard part
  p *= 1 + 0.5 * Math.min(1, hold / 0.9);                            // a style held through the rotation is worth half as much again
  if (tricks.length) p += Math.max(0, airTime - 0.6) * 90 + Math.max(0, height - 1.5) * 20;
  return Math.round(p * (0.6 + 0.6 * quality) / 10) * 10;             // quality 1 = perfect landing, 0 = barely saved
}
