// Tyre model: a relaxation-length ("bristle") slip state feeding a simplified Magic Formula.
// The deflection state means the same equations work from a parked bike (acts as a spring, holds on a slope)
// to 25 m/s (steady state: deflection / length == slip ratio, slip angle), with no low-speed singularity.
//                    forest loam  rock  grass wood  gravel mud
export const MU =    [0.78, 0.86, 0.82, 0.72, 0.66, 0.72, 0.52];
export const ROLL =  [0.046, 0.032, 0.022, 0.050, 0.020, 0.032, 0.085];
export const SLIDE = [0.86, 0.88, 0.80, 0.82, 0.78, 0.86, 0.85]; // sliding / peak friction
const RELAX = 0.22, PEAK = 0.19;

export class Tyre {
  constructor() { this.sx = 0; this.sy = 0; this.fx = 0; this.fy = 0; this.kappa = 0; this.alpha = 0; this.use = 0; }
  reset() { this.sx = this.sy = this.fx = this.fy = this.kappa = this.alpha = this.use = 0; }
  /** vsx, vsy: contact-patch sliding velocity; vRef: rolling speed; N load; N0 nominal load; mu peak friction. */
  update(dt, vsx, vsy, vRef, N, N0, mu, slide) {
    if (N <= 1) { this.sx *= 0.9; this.sy *= 0.9; this.fx = this.fy = 0; this.kappa = this.alpha = this.use = 0; return; }
    const decay = 1 / (1 + dt * vRef / RELAX);
    this.sx = (this.sx + vsx * dt) * decay; this.sy = (this.sy + vsy * dt) * decay;
    let k = this.sx / RELAX, a = this.sy / RELAX, rho = Math.sqrt(k * k + a * a);
    if (rho > 1) { const s = 1 / rho; this.sx *= s; this.sy *= s; k *= s; a *= s; rho = 1; }
    // Load sensitivity: a hard-pressed tyre gives proportionally less.
    const load = N / N0 - 1, m = mu * (load > 0 ? Math.max(0.8, 1 - 0.045 * load) : Math.min(1.06, 1 - 0.06 * load));
    const r = rho / PEAK;
    // sin(C atan(B r)) normalised so the peak is exactly 1 at r = 1, then eased to the sliding value.
    let mf = Math.sin(1.35 * Math.atan(2.32 * r));
    if (r > 1) mf = slide + (mf - slide) * Math.max(0, 1 - (r - 1) * 0.35);
    const F = m * N * mf, inv = rho > 1e-9 ? 1 / rho : 0;
    // Bristle damping: only matters near standstill, where the slip state alone would ring.
    const c = Math.min(110, N * 0.12) / (1 + vRef);
    let fx = -F * k * inv - c * vsx, fy = -F * a * inv - c * vsy;
    const f = Math.sqrt(fx * fx + fy * fy), lim = m * N;
    if (f > lim) { fx *= lim / f; fy *= lim / f; }
    this.fx = fx; this.fy = fy; this.kappa = k; this.alpha = a; this.use = r;
  }
}
