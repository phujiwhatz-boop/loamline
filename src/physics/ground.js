// Terrain access for the tyres.
// world.heightAt is a few µs and the wheels need ~60 reads per substep, so reads go through a small
// direct-mapped cache of a 12.5 cm lattice, reconstructed with a quadratic B-spline. That is C1 (no normal popping)
// and its slight smoothing is what a 2.4" casing does to a sharp edge anyway. Values are pure functions of position,
// so cache state never affects results (determinism).
const CELL = 0.125, INV = 1 / CELL, N = 1024, MASK = N - 1;

export class Ground {
  constructor(world) {
    this.world = world;
    this.kx = new Int32Array(N).fill(0x7fffffff); this.kz = new Int32Array(N);
    this.v = new Float64Array(N);
    this.y = 0; this.nx = 0; this.ny = 1; this.nz = 0; // outputs of probe()
    this.misses = 0;
  }
  node(ix, iz) {
    const k = ((ix * 31) ^ (iz * 57 + (iz >> 5))) & MASK;
    if (this.kx[k] === ix && this.kz[k] === iz) return this.v[k];
    this.misses++;
    this.kx[k] = ix; this.kz[k] = iz;
    return (this.v[k] = this.world.heightAt(ix * CELL, iz * CELL));
  }
  height(x, z) {
    const gx = x * INV, gz = z * INV, ix = Math.round(gx), iz = Math.round(gz), fx = gx - ix, fz = gz - iz;
    const a0 = 0.5 * (0.5 - fx) * (0.5 - fx), a1 = 0.75 - fx * fx, a2 = 0.5 * (0.5 + fx) * (0.5 + fx);
    const b0 = 0.5 * (0.5 - fz) * (0.5 - fz), b1 = 0.75 - fz * fz, b2 = 0.5 * (0.5 + fz) * (0.5 + fz);
    return b0 * (a0 * this.node(ix - 1, iz - 1) + a1 * this.node(ix, iz - 1) + a2 * this.node(ix + 1, iz - 1))
         + b1 * (a0 * this.node(ix - 1, iz) + a1 * this.node(ix, iz) + a2 * this.node(ix + 1, iz))
         + b2 * (a0 * this.node(ix - 1, iz + 1) + a1 * this.node(ix, iz + 1) + a2 * this.node(ix + 1, iz + 1));
  }
  /** Height and unit normal, left in this.y / nx / ny / nz. */
  probe(x, z) {
    const gx = x * INV, gz = z * INV, ix = Math.round(gx), iz = Math.round(gz), fx = gx - ix, fz = gz - iz;
    const a0 = 0.5 * (0.5 - fx) * (0.5 - fx), a1 = 0.75 - fx * fx, a2 = 0.5 * (0.5 + fx) * (0.5 + fx);
    const b0 = 0.5 * (0.5 - fz) * (0.5 - fz), b1 = 0.75 - fz * fz, b2 = 0.5 * (0.5 + fz) * (0.5 + fz);
    const d0 = fx - 0.5, d1 = -2 * fx, d2 = fx + 0.5;
    const n00 = this.node(ix - 1, iz - 1), n10 = this.node(ix, iz - 1), n20 = this.node(ix + 1, iz - 1);
    const n01 = this.node(ix - 1, iz), n11 = this.node(ix, iz), n21 = this.node(ix + 1, iz);
    const n02 = this.node(ix - 1, iz + 1), n12 = this.node(ix, iz + 1), n22 = this.node(ix + 1, iz + 1);
    const r0 = a0 * n00 + a1 * n10 + a2 * n20, r1 = a0 * n01 + a1 * n11 + a2 * n21, r2 = a0 * n02 + a1 * n12 + a2 * n22;
    this.y = b0 * r0 + b1 * r1 + b2 * r2;
    const gX = (b0 * (d0 * n00 + d1 * n10 + d2 * n20) + b1 * (d0 * n01 + d1 * n11 + d2 * n21) + b2 * (d0 * n02 + d1 * n12 + d2 * n22)) * INV;
    const gZ = ((fz - 0.5) * r0 - 2 * fz * r1 + (fz + 0.5) * r2) * INV;
    const l = 1 / Math.sqrt(1 + gX * gX + gZ * gZ);
    this.nx = -gX * l; this.ny = l; this.nz = -gZ * l;
    return this.y;
  }
}
