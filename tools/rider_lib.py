"""Numeric toolbox for build_rider.py: sparse SDF fields, relaxed marching cubes, an XPBD-ish cloth
solver with SDF collision, UV rasterising and texture baking. Coordinates are game space (Y up, Z forward, X left)."""
import numpy as np
from scipy import ndimage, sparse
from scipy.spatial import cKDTree
from skimage import measure

V = lambda *a: np.array(a, float)
nrm = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-12)
def sstep(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
def smin(a, b, k): h = np.clip(.5 + .5 * (b - a) / k, 0, 1); return b + (a - b) * h - k * h * (1 - h)
def smax(a, b, k): return -smin(-a, -b, k)

# ---------- primitives -------------------------------------------------------------------------
def loft(P, C, a, bf, bb, front, n=2.0, res=18, cap=.75):
    """Tube through centres C with elliptical sections: a = half width, bf/bb = front/back depth."""
    from scipy.interpolate import PchipInterpolator as I
    C = np.asarray(C, float); s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
    q = np.linspace(0, s[-1], res); f = lambda y: I(s, np.asarray(y, float))(q)
    c, a, bf, bb = f(C), f(np.broadcast_to(a, len(C))), f(np.broadcast_to(bf, len(C))), f(np.broadcast_to(bb, len(C)))
    fr = np.asarray(front, float); fr = f(fr) if fr.ndim == 2 else np.broadcast_to(fr, c.shape)
    best = np.full(len(P), 1e9); T = np.zeros(len(P))
    for i in range(res - 1):
        e = c[i + 1] - c[i]; t = np.clip(((P - c[i]) @ e) / (e @ e), 0, 1)
        d = ((P - c[i] - t[:, None] * e) ** 2).sum(1); m = d < best; best[m] = d[m]; T[m] = i + t[m]
    i = np.minimum(T.astype(int), res - 2); t = (T - i)[:, None]; L = lambda y: y[i] * (1 - t) + y[i + 1] * t
    tg = nrm(np.gradient(c, axis=0)); q0 = P - L(c); tan = nrm(L(tg)); F = L(np.asarray(fr))
    F = nrm(F - (F * tan).sum(1)[:, None] * tan); S = np.cross(tan, F)
    w, u, v = (q0 * tan).sum(1), (q0 * S).sum(1), (q0 * F).sum(1); t = t[:, 0]
    A = a[i] * (1 - t) + a[i + 1] * t; Bf = bf[i] * (1 - t) + bf[i + 1] * t; Bb = bb[i] * (1 - t) + bb[i + 1] * t
    B = np.where(v > 0, Bf, Bb); ends = (T <= 0) | (T >= res - 1.001)
    rho = ((np.abs(u) / A) ** n + (np.abs(v) / B) ** n) ** (1 / n)
    rho = np.where(ends, np.sqrt(rho ** 2 + (w / (np.minimum(A, B) * cap)) ** 2), rho)
    l = np.sqrt(u * u + v * v + np.where(ends, w * w, 0)) + 1e-9
    return l - l / np.maximum(rho, 1e-6), T / (res - 1)
def capsule(P, a, b, ra, rb=None):
    rb = ra if rb is None else rb; e = b - a; t = np.clip(((P - a) @ e) / (e @ e), 0, 1)
    return np.linalg.norm(P - a - t[:, None] * e, axis=1) - (ra + (rb - ra) * t)
def ellipsoid(P, c, r):
    q = P - np.asarray(c, float); r = np.asarray(r, float); k0 = np.linalg.norm(q / r, axis=1); k1 = np.linalg.norm(q / r ** 2, axis=1)
    return k0 * (k0 - 1) / (k1 + 1e-9)
def box(P, c, h, r=0.0, R=None):
    q = P - np.asarray(c, float)
    if R is not None: q = q @ R
    q = np.abs(q) - (np.asarray(h, float) - r)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - r

# ---------- fields ------------------------------------------------------------------------------
class Field:
    """Sampled SDF; only the band near the surface is evaluated at full resolution."""
    def __init__(s, fn, lo, hi, h, coarse=4):
        s.lo, s.h = np.asarray(lo, float), h; n = np.ceil((np.asarray(hi) - s.lo) / h / coarse).astype(int) + 1
        ax = [s.lo[k] + np.arange(n[k]) * h * coarse for k in range(3)]
        def ev(P): return np.concatenate([fn(P[i:i + 400000]) for i in range(0, len(P), 400000)]) if len(P) else np.zeros(0)
        c = ev(np.stack(np.meshgrid(*ax, indexing='ij'), -1).reshape(-1, 3)).reshape(n)
        N = (n - 1) * coarse + 1; g = np.meshgrid(*[np.arange(k) / coarse for k in N], indexing='ij')
        v = ndimage.map_coordinates(c, g, order=1).astype(np.float32); del g
        m = np.abs(v) < h * coarse * 1.3; I = np.argwhere(m)
        v[m] = ev(s.lo + I * h); s.v = v
    def __call__(s, P): return ndimage.map_coordinates(s.v, ((P - s.lo) / s.h).T, order=1, mode='nearest')
    def grad(s, P, e=None):
        e = e or s.h; return nrm(np.stack([s(P + d) - s(P - d) for d in np.eye(3) * e], 1))
    def mesh(s, iso=0.0):
        v, f, _, _ = measure.marching_cubes(np.pad(s.v, 1, constant_values=1.0), iso); return v * s.h + s.lo - s.h, f.astype(int)   # outward winding

def edges(F): e = np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), 1); return np.unique(e, axis=0)
def vnormals(X, F):
    n = np.cross(X[F[:, 1]] - X[F[:, 0]], X[F[:, 2]] - X[F[:, 0]]); N = np.zeros_like(X)
    for k in range(3):
        for c in range(3): N[:, c] += np.bincount(F[:, k], n[:, c], len(X))
    return nrm(N)
def adj(F, n):
    e = edges(F); A = sparse.coo_matrix((np.ones(len(e) * 2), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()
    return sparse.diags(1 / np.maximum(A.sum(1).A1 if hasattr(A.sum(1), 'A1') else np.asarray(A.sum(1)).ravel(), 1)) @ A
def relax(X, F, field=None, iso=0., it=8, lam=.6):
    """Tangential smoothing + reprojection: turns marching-cubes slivers into near-equilateral triangles."""
    A = adj(F, len(X))
    for _ in range(it):
        X = X + lam * (A @ X - X)
        if field is not None:
            for _ in range(2): X = X - field.grad(X) * (field(X) - iso)[:, None]
    return X
def compact(X, F, *att):
    u, i = np.unique(F, return_inverse=True); return (X[u], i.reshape(F.shape)) + tuple(a[u] for a in att)
def components(F, n):
    e = edges(F); return sparse.csgraph.connected_components(sparse.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), (n, n)), False)[1]

# ---------- cloth ---------------------------------------------------------------------------------
def cloth(X, F, body, stretch, axis, pin, force, steps=160, iters=14, bend=.25, gap=.004, dt=1 / 60, maxout=None, damp=.85, fric=.5, tether=.012):
    """Grow the garment's rest lengths (stretch = along, around the limb `axis` field) and let it buckle against the body
    SDF under gravity + wind. Growth + collision is what makes believable compression folds. pin: 0 free .. 1 fixed."""
    n = len(X); e = edges(F); d = X[e[:, 1]] - X[e[:, 0]]; L = np.linalg.norm(d, axis=1)
    ax = nrm(axis[e].mean(1)); c2 = ((d / L[:, None]) * ax).sum(1) ** 2; st = stretch[e].mean(1)
    rest = L * (1 + st[:, 0] * c2 + st[:, 1] * (1 - c2))
    he = np.concatenate([F[:, [0, 1, 2]], F[:, [1, 2, 0]], F[:, [2, 0, 1]]]); k = np.sort(he[:, :2], 1); key = k[:, 0] * n + k[:, 1]
    o = np.argsort(key, kind='stable'); m = key[o][1:] == key[o][:-1]; b = np.stack([he[o][:-1][m, 2], he[o][1:][m, 2]], 1)
    d = X[b[:, 1]] - X[b[:, 0]]; Lb = np.linalg.norm(d, axis=1); c2 = ((d / Lb[:, None]) * nrm(axis[b].mean(1))).sum(1) ** 2; st = stretch[b].mean(1)
    restb = Lb * (1 + st[:, 0] * c2 + st[:, 1] * (1 - c2))
    E = np.concatenate([e, b]); R = np.r_[rest, restb]; K = np.r_[np.ones(len(e)), np.full(len(b), bend)]
    W = 1 - pin; wi, wj = W[E[:, 0]], W[E[:, 1]]; sw = wi + wj + 1e-9; m = len(E); r = np.arange(m)
    cnt = np.bincount(E.ravel(), np.r_[K, K].reshape(2, -1).T.ravel(), n) + 1e-9
    S = (sparse.coo_matrix((np.r_[wi / sw, -wj / sw], (np.r_[E[:, 0], E[:, 1]], np.r_[r, r])), (n, m)).tocsr()); S = sparse.diags(1.5 / cnt) @ S
    X0, P = X.copy(), X.copy(); rng = np.random.default_rng(3); P += rng.normal(0, .0006, P.shape) * W[:, None]; Vv = np.zeros_like(X)
    for s in range(steps):
        g = min(1, (s + 1) / (steps * .6)); Rt = R * g + np.r_[L, Lb] * (1 - g)
        old = P.copy(); Vv = Vv * damp + force * dt * W[:, None]; P = P + Vv * dt
        for it in range(iters):
            D = P[E[:, 1]] - P[E[:, 0]]; l = np.sqrt((D * D).sum(1)) + 1e-9; P = P + S @ (D * (K * (l - Rt) / l)[:, None])
            if it % 4 == 3 or it == iters - 1:
                q = body(P); hit = q < gap
                if hit.any(): P[hit] += body.grad(P[hit]) * ((gap - q)[hit])[:, None] * W[hit][:, None]
                if maxout is not None:
                    o = q > maxout; P[o] -= body.grad(P[o]) * ((q - maxout)[o] * .5 * W[o])[:, None]
        near = q < gap + .003; P[near] -= ((P - old) * fric)[near] * W[near][:, None]                      # skin/under-layer friction
        P += (X0 - P) * tether * W[:, None]                                                            # keeps the garment from creeping round the body
        Vv = (P - old) / dt; sp = np.linalg.norm(Vv, axis=1, keepdims=True); Vv *= np.minimum(1, .8 / (sp + 1e-9))
    return P

# ---------- baking ----------------------------------------------------------------------------------
def raster(uv, tri_uv, size):
    """tri_uv (m,3,2) -> per texel triangle id (-1 empty) and barycentrics. Slightly over-covers edges."""
    ID = np.full((size, size), -1, int); BC = np.zeros((size, size, 3)); T = tri_uv * size - .5
    lo = np.maximum(np.floor(T.min(1) - .6).astype(int), 0); hi = np.minimum(np.ceil(T.max(1) + .6).astype(int), size - 1)
    for i in range(len(T)):
        a, b, c = T[i]; x = np.arange(lo[i, 0], hi[i, 0] + 1); y = np.arange(lo[i, 1], hi[i, 1] + 1)
        if not len(x) or not len(y): continue
        gx, gy = np.meshgrid(x, y); D = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(D) < 1e-9: continue
        w1 = ((gx - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (gy - a[1])) / D; w2 = ((b[0] - a[0]) * (gy - a[1]) - (gx - a[0]) * (b[1] - a[1])) / D
        w0 = 1 - w1 - w2; m = (np.minimum(np.minimum(w0, w1), w2) > -.18)
        yy, xx = gy[m], gx[m]; strict = np.minimum(np.minimum(w0, w1), w2)[m] >= 0; ok = strict | (ID[yy, xx] < 0)
        yy, xx = yy[ok], xx[ok]; ID[yy, xx] = i; BC[yy, xx] = np.stack([w0, w1, w2], -1)[m][ok]
    return ID, BC
def dilate(img, mask):
    i = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True); return img[tuple(i)]
def vnoise(P, f, seed=0):
    """Smooth value noise in 3D, range about -1..1."""
    g = np.random.default_rng(seed).uniform(-1, 1, (32, 32, 32)); return ndimage.map_coordinates(g, (np.asarray(P) * f % 32).T, order=1, mode='grid-wrap') * 1.6
