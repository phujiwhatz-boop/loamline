"""Geometry kit for build_bikes.py: signed-distance solids for organic / machined parts and exact generators for crisp ones.

Everything is in GAME space (x left, y up, z forward, metres). A `Part` is a triangle soup with explicit corner normals, a swatch
(material lookup in the atlas) and a tint; build_bikes.py merges Parts per node into Blender meshes.
SDF solids are meshed with marching cubes, decimated in Blender, and get their normals from the analytic field gradient - so a
14k-tri frame shades as smoothly as the 400k-tri original."""
import hashlib, os, pickle
import numpy as np
from numba import njit, prange
from skimage.measure import marching_cubes
import bpy

CACHE = '/tmp/bikecache'
os.makedirs(CACHE, exist_ok=True)
F32 = np.float32


def v3(*a): return np.array(a, float)
def unit(v): v = np.asarray(v, float); return v / np.linalg.norm(v)


def catmull(P, n, closed=False):
    """Centripetal-ish Catmull-Rom through rows of P (any width), n samples."""
    P = np.asarray(P, float)
    if len(P) == 2: t = np.linspace(0, 1, n)[:, None]; return P[0] * (1 - t) + P[1] * t
    Q = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    k = np.maximum(np.linalg.norm(np.diff(Q[:, :3], axis=0), axis=1), 1e-6) ** 0.5
    kn = np.concatenate([[0], np.cumsum(k)]); out = []
    for t in np.linspace(kn[1], kn[-2], n):
        i = min(max(np.searchsorted(kn, t, 'right') - 1, 1), len(P) - 1)
        t0, t1, t2, t3 = kn[i - 1:i + 3]; p0, p1, p2, p3 = Q[i - 1:i + 3]
        A1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1; A2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
        A3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
        B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2; B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3
        out.append((t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2)
    return np.array(out)


# ---------------------------------------------------------------- numba kernels
@njit(parallel=True, fastmath=True, cache=True)
def _tube(P, C, U, A, B, E, rnd):
    n = len(C); m = len(P); out = np.empty(m, np.float32)
    for q in prange(m):
        px, py, pz = P[q, 0], P[q, 1], P[q, 2]; bd = 1e9; bi = 0; bt = 0.0
        for i in range(n - 1):
            dx, dy, dz = C[i + 1, 0] - C[i, 0], C[i + 1, 1] - C[i, 1], C[i + 1, 2] - C[i, 2]
            l2 = dx * dx + dy * dy + dz * dz
            t = ((px - C[i, 0]) * dx + (py - C[i, 1]) * dy + (pz - C[i, 2]) * dz) / l2
            t = 0.0 if t < 0 else (1.0 if t > 1 else t)
            ex, ey, ez = px - C[i, 0] - t * dx, py - C[i, 1] - t * dy, pz - C[i, 2] - t * dz
            d = ex * ex + ey * ey + ez * ez
            if d < bd: bd = d; bi = i; bt = t
        i = bi; t = bt; j = i + 1
        dx, dy, dz = C[j, 0] - C[i, 0], C[j, 1] - C[i, 1], C[j, 2] - C[i, 2]
        L = np.sqrt(dx * dx + dy * dy + dz * dz); tx, ty, tz = dx / L, dy / L, dz / L
        ex, ey, ez = px - C[i, 0] - t * dx, py - C[i, 1] - t * dy, pz - C[i, 2] - t * dz
        ux, uy, uz = U[i, 0] * (1 - t) + U[j, 0] * t, U[i, 1] * (1 - t) + U[j, 1] * t, U[i, 2] * (1 - t) + U[j, 2] * t
        k = ux * tx + uy * ty + uz * tz; ux -= k * tx; uy -= k * ty; uz -= k * tz
        k = np.sqrt(ux * ux + uy * uy + uz * uz); ux /= k; uy /= k; uz /= k
        vx, vy, vz = ty * uz - tz * uy, tz * ux - tx * uz, tx * uy - ty * ux
        a = A[i] * (1 - t) + A[j] * t; b = B[i] * (1 - t) + B[j] * t; e = E[i] * (1 - t) + E[j] * t
        u, v, w = abs(ex * ux + ey * uy + ez * uz), abs(ex * vx + ey * vy + ez * vz), abs(ex * tx + ey * ty + ez * tz)
        end = (i == 0 and t <= 0) or (j == n - 1 and t >= 1); mn = min(a, b)
        if end and rnd:
            kk = ((u / a) ** e + (v / b) ** e + (w / mn) ** e) ** (1 / e); r = np.sqrt(u * u + v * v + w * w); end = False
        else:
            kk = ((u / a) ** e + (v / b) ** e) ** (1 / e); r = np.sqrt(u * u + v * v)
        d = -mn if kk < 1e-4 else r * (1 - 1 / kk)
        if d < -mn: d = -mn
        if end and w > 1e-7: d = np.sqrt(d * d + w * w) if d > 0 else w
        out[q] = d
    return out


@njit(parallel=True, fastmath=True, cache=True)
def _poly2(X, Y, V):
    m = len(X); n = len(V); out = np.empty(m, np.float32)
    for q in prange(m):
        x, y = X[q], Y[q]; d = 1e9; s = 1.0; j = n - 1
        for i in range(n):
            ex, ey = V[j, 0] - V[i, 0], V[j, 1] - V[i, 1]; wx, wy = x - V[i, 0], y - V[i, 1]
            t = (wx * ex + wy * ey) / (ex * ex + ey * ey); t = 0.0 if t < 0 else (1.0 if t > 1 else t)
            bx, by = wx - ex * t, wy - ey * t; d = min(d, bx * bx + by * by)
            c1, c2, c3 = y >= V[i, 1], y < V[j, 1], ex * wy > ey * wx
            if (c1 and c2 and c3) or (not c1 and not c2 and not c3): s = -s
            j = i
        out[q] = s * np.sqrt(d)
    return out


# ---------------------------------------------------------------- SDF node classes
class Sdf:
    margin = 0.03
    def key(s): return (type(s).__name__,) + tuple((k, _k(v)) for k, v in sorted(s.__dict__.items()) if not k.startswith('_'))
    def __call__(s, P):
        """Evaluate, but only where the point can matter; outside the padded bbox return the (valid) distance to the bbox."""
        lo, hi = s.bb(); m = s.margin
        q = np.maximum(np.maximum(lo - P, P - hi), 0); out = np.sqrt((q * q).sum(1)).astype(F32)
        near = out < m
        if near.any(): out[near] = s.ev(P[near])
        return out


def _k(v):
    if isinstance(v, Sdf): return v.key()
    if isinstance(v, np.ndarray): return tuple(np.round(v, 7).ravel().tolist())
    if isinstance(v, (list, tuple)): return tuple(_k(x) for x in v)
    return v


class Tube(Sdf):
    """Lofted superellipse along a spline. a = half size along `lat`, b = the other half size, p = superellipse exponent."""
    def __init__(s, pts, a, b=None, p=2, lat=(1, 0, 0), n=None, rnd=False):
        pts = np.asarray(pts, float); k = len(pts); f = lambda q: np.broadcast_to(np.asarray(q, float), (k,)).astype(float)
        a = f(a); b = a if b is None else f(b); p = f(p); n = n or (2 if k == 2 else 6 * k)
        S = catmull(np.column_stack([pts, a, b, p]), n)
        s.C = S[:, :3]; s.A, s.B, s.E = S[:, 3], S[:, 4], np.maximum(S[:, 5], 1.6); s.lat = np.asarray(lat, float); s.rnd = rnd; T = unit(s.C[-1] - s.C[0])
        if abs(unit(s.lat) @ T) > .97: s.lat = v3(0, 1, 0)      # section frame needs a lateral axis that is not the path itself
    def bb(s): r = np.maximum(s.A, s.B)[:, None]; return (s.C - r).min(0), (s.C + r).max(0)
    def ev(s, P):
        U = np.repeat(s.lat[None], len(s.C), 0)
        return _tube(P.astype(F32), s.C.astype(F32), U.astype(F32), s.A.astype(F32), s.B.astype(F32), s.E.astype(F32), s.rnd)


class Cyl(Sdf):
    def __init__(s, p0, p1, r0, r1=None, rnd=0.001, hole=0.0): s.p0, s.p1 = np.asarray(p0, float), np.asarray(p1, float); s.r0 = r0; s.r1 = r0 if r1 is None else r1; s.rnd = rnd; s.hole = hole
    def bb(s): r = max(s.r0, s.r1); return np.minimum(s.p0, s.p1) - r, np.maximum(s.p0, s.p1) + r
    def ev(s, P):
        d = s.p1 - s.p0; L = np.linalg.norm(d); d = d / L; q = P - s.p0; w = q @ d; r = np.sqrt(np.maximum((q * q).sum(1) - w * w, 0))
        rr = s.r0 + (s.r1 - s.r0) * np.clip(w / L, 0, 1); a = r - rr
        if s.hole: a = np.maximum(a, s.hole - r)
        a = a + s.rnd; b = np.abs(w - L / 2) - L / 2 + s.rnd
        return np.minimum(np.maximum(a, b), 0) + np.hypot(np.maximum(a, 0), np.maximum(b, 0)) - s.rnd


class Box(Sdf):
    def __init__(s, c, h, R=None, rnd=0.002): s.c = np.asarray(c, float); s.h = np.asarray(h, float); s.R = np.eye(3) if R is None else np.asarray(R, float); s.rnd = rnd
    def bb(s): e = np.abs(s.R) @ s.h; return s.c - e, s.c + e
    def ev(s, P):
        q = np.abs((P - s.c) @ s.R) - s.h + s.rnd
        return np.minimum(q.max(1), 0) + np.sqrt((np.maximum(q, 0) ** 2).sum(1)) - s.rnd


class Poly(Sdf):
    """Extruded 2D polygon. Default plane is the side view: 2D coords are (z, y), extruded +-half along x about x0."""
    def __init__(s, pts, x0=0.0, half=0.004, rad=0.0, rnd=0.0008, o=(0, 0, 0), ex=(0, 0, 1), ey=(0, 1, 0), ez=(1, 0, 0)):
        s.pts = np.asarray(pts, float); s.x0, s.half, s.rad, s.rnd = x0, half, rad, rnd; s.o, s.ex, s.ey, s.ez = [np.asarray(q, float) for q in (o, ex, ey, ez)]
    def bb(s):
        lo, hi = s.pts.min(0) - s.rad, s.pts.max(0) + s.rad
        c = np.array([s.o + s.ex * a + s.ey * b + s.ez * (s.x0 + w) for a in (lo[0], hi[0]) for b in (lo[1], hi[1]) for w in (-s.half, s.half)]); return c.min(0), c.max(0)
    def ev(s, P):
        q = P - s.o; a = _poly2((q @ s.ex).astype(F32), (q @ s.ey).astype(F32), s.pts.astype(F32)) - s.rad + s.rnd; b = np.abs(q @ s.ez - s.x0) - s.half + s.rnd
        return np.minimum(np.maximum(a, b), 0) + np.hypot(np.maximum(a, 0), np.maximum(b, 0)) - s.rnd


class Union(Sdf):
    def __init__(s, k, *parts): s.k = k; s.parts = [p for p in parts if p is not None]
    def bb(s): b = [p.bb() for p in s.parts]; return np.min([x[0] for x in b], 0) - s.k * .25, np.max([x[1] for x in b], 0) + s.k * .25
    def ev(s, P):
        d = s.parts[0](P)
        for p in s.parts[1:]:
            e = p(P)
            if s.k > 0: h = np.maximum(s.k - np.abs(d - e), 0) / s.k; d = np.minimum(d, e) - h * h * s.k * .25
            else: d = np.minimum(d, e)
        return d


class Sub(Sdf):
    def __init__(s, a, *cuts, k=0.001): s.a = a; s.cuts = list(cuts); s.k = k
    def bb(s): return s.a.bb()
    def ev(s, P):
        d = s.a(P)
        for c in s.cuts: e = -c(P); h = np.maximum(s.k - np.abs(d - e), 0) / s.k; d = np.maximum(d, e) + h * h * s.k * .25
        return d


class Weld(Sdf):
    """Bead along the curve where two solids' surfaces meet."""
    margin = 0.012
    def __init__(s, a, b, r=0.003): s.a, s.b, s.r = a, b, r
    def bb(s):
        (a0, a1), (b0, b1) = s.a.bb(), s.b.bb(); return np.maximum(a0, b0) - s.r, np.minimum(a1, b1) + s.r
    def ev(s, P): return np.hypot(s.a(P), s.b(P)) - s.r


class SymX(Sdf):
    def __init__(s, a): s.a = a
    def bb(s): lo, hi = s.a.bb(); m = max(abs(lo[0]), abs(hi[0])); return np.array([-m, lo[1], lo[2]]), np.array([m, hi[1], hi[2]])
    def ev(s, P): Q = P.copy(); Q[:, 0] = np.abs(Q[:, 0]); return s.a(Q)


# ---------------------------------------------------------------- Part
class Part:
    def __init__(s, V, F, N, sw='alu', col=(1, 1, 1), mat='parts', uv=None, dirt=None):
        s.V = np.asarray(V, float); s.F = np.asarray(F, int); s.N = np.asarray(N, float); s.sw, s.col, s.mat, s.uv, s.dirt = sw, col, mat, uv, dirt
    def copy(s, **k):
        p = Part(s.V.copy(), s.F.copy(), s.N.copy(), s.sw, s.col, s.mat, None if s.uv is None else s.uv.copy(), s.dirt); p.__dict__.update(k); return p
    def xf(s, R=None, t=(0, 0, 0)):
        R = np.eye(3) if R is None else np.asarray(R, float); p = s.copy(); p.V = p.V @ R.T + np.asarray(t, float); p.N = p.N @ R.T; return p
    def mirror(s):
        p = s.copy(); p.V[:, 0] *= -1; p.N[:, :, 0] *= -1; p.F = p.F[:, ::-1]; p.N = p.N[:, ::-1]
        if p.uv is not None: p.uv = p.uv[:, ::-1]
        return p


def merge(parts):
    """Same-material merge used for caching repeated detail."""
    V, F, N, o = [], [], [], 0
    for p in parts: V.append(p.V); F.append(p.F + o); N.append(p.N); o += len(p.V)
    return Part(np.vstack(V), np.vstack(F), np.vstack(N), parts[0].sw, parts[0].col, parts[0].mat)


def sdf_part(node, vox=0.002, tris=2000, sw='alu', col=(1, 1, 1), mat='parts', name=''):
    tris = int(tris * .76)                                          # global budget knob
    h = hashlib.md5(repr((node.key(), vox, tris, 8)).encode()).hexdigest(); fn = f'{CACHE}/{h}.pkl'
    if os.path.exists(fn): V, F, N = pickle.load(open(fn, 'rb'))
    else:
        V, F = _mesh(node, vox); n0 = len(F); V, F = decimate(V, F, tris); 
        g = gradient(node, V, vox * .6)
        # The marching-cubes winding is outward by construction; corner normals = vertex gradient unless the face disagrees strongly
        fn_ = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]); fn_ /= np.linalg.norm(fn_, axis=1)[:, None] + 1e-20
        N = g[F]; bad = (N * fn_[:, None]).sum(2) < .25; N[bad] = np.repeat(fn_[:, None], 3, 1)[bad]
        pickle.dump((V, F, N), open(fn, 'wb')); print(f'   sdf {name} {n0} -> {len(F)}', flush=True)
    return Part(V, F, N, sw, col, mat)


def gradient(node, V, e):
    g = np.stack([node((V + np.eye(3)[i] * e).astype(F32)) - node((V - np.eye(3)[i] * e).astype(F32)) for i in range(3)], 1).astype(float)
    return g / (np.linalg.norm(g, axis=1)[:, None] + 1e-20)


def _mesh(node, vox):
    lo, hi = node.bb(); lo = np.asarray(lo) - 3 * vox; hi = np.asarray(hi) + 3 * vox
    B = 8; nb = np.ceil((hi - lo) / vox / B).astype(int); n = nb * B + 1
    ax = [lo[i] + np.arange(n[i]) * vox for i in range(3)]; D = np.empty(n, F32)
    # Block pass: evaluate block centres, then only refine blocks whose centre is closer than the block's half diagonal
    cs = [ax[i][:-1].reshape(nb[i], B).mean(1) + vox / 2 for i in range(3)]
    G = np.stack(np.meshgrid(*cs, indexing='ij'), -1).reshape(-1, 3).astype(F32); c = node(G).reshape(nb)
    D[:] = np.pad(np.repeat(np.repeat(np.repeat(c, B, 0), B, 1), B, 2), ((0, 1),) * 3, 'edge')
    hot = np.argwhere(np.abs(c) < vox * B * 1.7 + .001); off = np.stack(np.meshgrid(*[np.arange(B + 1)] * 3, indexing='ij'), -1).reshape(-1, 3)
    for s in range(0, len(hot), 1500):
        idx = (hot[s:s + 1500, None] * B + off[None]).reshape(-1, 3); D[idx[:, 0], idx[:, 1], idx[:, 2]] = node((lo + idx * vox).astype(F32))
    D[np.abs(D) < vox * 2e-3] = vox * 2e-3                      # grid-aligned zeros would make degenerate slivers that stall the decimator
    V, F, _, _ = marching_cubes(D, 0.0, spacing=(vox,) * 3, gradient_direction='ascent', allow_degenerate=False)
    V = V + np.random.default_rng(1).normal(0, vox * .004, V.shape); V = V + lo; F = F.astype(int)
    vol = np.einsum('ij,ij->i', V[F[:, 0]], np.cross(V[F[:, 1]], V[F[:, 2]])).sum()      # closed solid: signed volume tells the winding
    return V, (F if vol > 0 else F[:, ::-1])


def decimate(V, F, tris):
    if len(F) <= tris: return V.astype(float), F
    me = bpy.data.meshes.new('d'); me.vertices.add(len(V)); me.vertices.foreach_set('co', V.astype(F32).ravel()); me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.ravel().astype(np.int32))
    me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(len(F), dtype=np.int32) * 3); me.update(calc_edges=True); me.validate()
    ob = bpy.data.objects.new('d', me); bpy.context.scene.collection.objects.link(ob)
    m = ob.modifiers.new('d', 'DECIMATE'); m.ratio = tris / len(F); dg = bpy.context.evaluated_depsgraph_get(); ev = ob.evaluated_get(dg); m2 = ev.to_mesh(); m2.calc_loop_triangles()
    V2 = np.empty(len(m2.vertices) * 3); m2.vertices.foreach_get('co', V2); F2 = np.empty(len(m2.loop_triangles) * 3, np.int32); m2.loop_triangles.foreach_get('vertices', F2)
    ev.to_mesh_clear(); bpy.data.objects.remove(ob); bpy.data.meshes.remove(me); return V2.reshape(-1, 3), F2.reshape(-1, 3).astype(int)


# ---------------------------------------------------------------- exact generators
@njit(cache=True)
def _corner_normals(F, FN, nv, cosang):
    m = len(F); cnt = np.zeros(nv + 1, np.int64)
    for i in range(m):
        for c in range(3): cnt[F[i, c] + 1] += 1
    st = np.cumsum(cnt); fill = st.copy(); inc = np.empty(3 * m, np.int64)
    for i in range(m):
        for c in range(3): inc[fill[F[i, c]]] = i; fill[F[i, c]] += 1
    N = np.zeros((m, 3, 3))
    for i in range(m):
        a = FN[i]; la = np.sqrt((a * a).sum()) + 1e-30
        for c in range(3):
            v = F[i, c]
            for k in range(st[v], st[v + 1]):
                b = FN[inc[k]]; lb = np.sqrt((b * b).sum()) + 1e-30
                if (a * b).sum() >= cosang * la * lb: N[i, c] += b
            l = np.sqrt((N[i, c] ** 2).sum()) + 1e-30; N[i, c] /= l
    return N


def hard(V, polys, ang=35, **k):
    """Polygons (tri/quad fans) -> Part with split normals at creases sharper than `ang` (area weighted)."""
    F = np.array([(p[0], p[i], p[i + 1]) for p in polys for i in range(1, len(p) - 1)], int); V = np.asarray(V, float)
    FN = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]); ok = np.linalg.norm(FN, axis=1) > 1e-14; F, FN = F[ok], FN[ok]
    return Part(V, F, _corner_normals(F, FN, len(V), np.cos(np.radians(ang))), **k)


def basis(d, up=(0, 1, 0)):
    """Right-handed frame with columns (e1, e2, d)."""
    d = unit(d); up = np.asarray(up, float)
    if abs(d @ up) > .95: up = v3(0, 0, 1)
    e1 = unit(np.cross(up, d)); return np.column_stack([e1, np.cross(d, e1), d])


def lathe(prof, p0, d, seg=20, ang=35, up=(0, 1, 0), closed=False, **k):
    """Revolve [(radius, height)...] about the axis p0 + h*d. Profile runs so that the outside is to the right of travel going +h.
    Radius 0 collapses to a pole."""
    B = basis(d, up); V, P, rows = [], [], []; th = np.arange(seg) * 2 * np.pi / seg; cs = np.column_stack([np.cos(th), np.sin(th)])
    for r, h in prof:
        if r < 1e-7: rows.append([len(V)] * seg); V.append(np.asarray(p0) + B[:, 2] * h)
        else: rows.append(list(range(len(V), len(V) + seg))); V.extend(np.asarray(p0) + r * cs @ B[:, :2].T + B[:, 2] * h)
    pr = list(zip(rows, rows[1:])) + ([(rows[-1], rows[0])] if closed else [])
    for a, b in pr:
        for i in range(seg):
            j = (i + 1) % seg; q = [a[i], a[j], b[j], b[i]]; q = [x for n, x in enumerate(q) if x != q[n - 1]]
            if len(q) > 2: P.append(q)
    return hard(V, P, ang, **k)


def cyl(p0, p1, r, seg=16, bev=0.0008, **k):
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float); L = np.linalg.norm(p1 - p0)
    pr = [(0, 0), (r - bev, 0), (r, bev), (r, L - bev), (r - bev, L), (0, L)] if bev else [(0, 0), (r, 0), (r, L), (0, L)]
    return lathe(pr, p0, p1 - p0, seg, **k)


def bolt(p, d, r=0.004, h=0.004, seg=12, sock=.55, **k):
    """Socket-cap bolt head: chamfered head with a hex recess (outline deliberately 6-sided via ring reuse)."""
    k.setdefault('sw', 'steel'); return lathe([(r, -.002), (r, h * .7), (r * .84, h), (r * sock, h), (r * sock * .92, h * .35), (0, h * .35)], p, d, seg, 25, **k)


def sweep(path, r, sides=8, caps=True, ang=50, lat=(1, 0, 0), flat=1.0, **k):
    """Round (or flattened) bar along a polyline using parallel transport."""
    P = np.asarray(path, float); n = len(P); r = np.broadcast_to(np.asarray(r, float), (n,)); T = np.gradient(P, axis=0); T /= np.linalg.norm(T, axis=1)[:, None]
    u = np.asarray(lat, float); 
    if abs(u @ T[0]) > .9: u = v3(0, 1, 0)
    V, Q = [], []; th = np.arange(sides) * 2 * np.pi / sides
    for i in range(n):
        u = unit(u - T[i] * (u @ T[i])); w = np.cross(T[i], u); V.extend(P[i] + r[i] * (np.outer(np.cos(th), u) + flat * np.outer(np.sin(th), w)))
    for i in range(n - 1):
        for j in range(sides): a, b = i * sides + j, i * sides + (j + 1) % sides; Q.append([a, b, b + sides, a + sides])
    if caps: Q.append(list(range(sides))[::-1]); Q.append([(n - 1) * sides + j for j in range(sides)])
    return hard(V, Q, ang, **k)


def polar_plate(radii, nt, mask, x0, x1, c=(0, 0, 0), twist=None, **k):
    """Flat annular plate normal to x built on a polar grid (2D angle measured from +z toward +y); mask(band, i) keeps a cell.
    radii: list of floats or per-angle arrays. twist(r)-> angle shear for swept arms. Rotors, chainrings, sprockets, spiders."""
    nr = len(radii); R = np.array([np.broadcast_to(np.asarray(r, float), (nt,)) for r in radii]); th = np.arange(nt) * 2 * np.pi / nt
    TH = np.array([th + (0 if twist is None else twist(R[b])) for b in range(nr)]); z, y = R * np.cos(TH) + c[2], R * np.sin(TH) + c[1]
    V = np.concatenate([np.stack([np.full_like(z, x), y, z], -1).reshape(-1, 3) for x in (x0, x1)]); off = nr * nt; id_ = lambda b, i, s: b * nt + i % nt + s * off
    M = np.array([[bool(mask(b, i)) for i in range(nt)] for b in range(nr - 1)]); Q = []
    for b in range(nr - 1):
        for i in range(nt):
            if not M[b, i]: continue
            Q.append([id_(b, i, 1), id_(b, i + 1, 1), id_(b + 1, i + 1, 1), id_(b + 1, i, 1)][::-1]); Q.append([id_(b, i, 0), id_(b, i + 1, 0), id_(b + 1, i + 1, 0), id_(b + 1, i, 0)])
            for (p, q, open_) in (((b, i), (b, i + 1), b == 0 or not M[b - 1, i]), ((b + 1, i + 1), (b + 1, i), b == nr - 2 or not M[b + 1, i]),
                                  ((b, i + 1), (b + 1, i + 1), not M[b, (i + 1) % nt]), ((b + 1, i), (b, i), not M[b, (i - 1) % nt])):
                if open_: Q.append([id_(*q, 0), id_(*p, 0), id_(*p, 1), id_(*q, 1)][::-1])
    V = V + v3(c[0], 0, 0); used = np.unique(np.array(Q)); remap = np.full(len(V), -1); remap[used] = np.arange(len(used))
    p = hard(V[used], [[remap[i] for i in q] for q in Q], 30, **k)
    a, b, d = (p.V[p.F[:, k]] - p.V.mean(0) for k in range(3))
    if np.einsum('ij,ij->', a, np.cross(b, d)) < 0: p.F = p.F[:, ::-1]; p.N = -p.N[:, ::-1]      # negative volume = inside out
    return p


def surf(fn, nu, nv, uv=None, **k):
    """Param surface patch; fn(u,v)->pos; smooth normals from finite differences. uv rect = (u0,v0,u1,v1)."""
    us, vs = np.linspace(0, 1, nu), np.linspace(0, 1, nv); e = 1e-3; V, N, T = [], [], []
    for u in us:
        for v in vs:
            V.append(fn(u, v)); a, b = min(u + e, 1), max(u - e, 0); c, d = min(v + e, 1), max(v - e, 0)
            N.append(unit(np.cross(fn(a, v) - fn(b, v), fn(u, c) - fn(u, d)) + 1e-15)); T.append((u, v))
    F = []
    for i in range(nu - 1):
        for j in range(nv - 1): a = i * nv + j; F += [(a, a + nv, a + nv + 1), (a, a + nv + 1, a + 1)]
    F = np.array(F); N = np.array(N)[F]; T = np.array(T)[F]
    if uv is not None: u0, v0, u1, v1 = uv; T = np.stack([u0 + T[..., 0] * (u1 - u0), v0 + T[..., 1] * (v1 - v0)], -1)
    return Part(np.array(V), F, N, uv=T if uv is not None else None, **k)
