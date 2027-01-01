#!/usr/bin/env python3
"""Foliage / bark / trim textures for the environment (run first; tools/build_env.py only builds geometry).

Every plant sprite is *modelled* as 3-D strokes and leaf patches (twigs, laterals, tens of thousands of needles) and then
rasterised orthographically with a z-buffer at 3x supersampling. That gives matching albedo / alpha / normal /
transmission without waiting for a path tracer, and keeps needles crisp.

Outputs (assets/env_tex/):
  tree_c.webp  2048x2048 RGBA   branch sprites + two bark strips that tile in U
  tree_n.webp  2048x2048 RGB    tangent normals
  tree_t.webp  1024x1024 L      transmission (needles/leaves bright, wood black)
  plant_c/n/t  1024x1024        fern, salal, grass, flowers
  trim_c/n/r   2048x1024        structure trim sheet: strips tile in U
  rock_c/n     1024x1024        granite, tiles both ways;  moss_c 512 tile
"""
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets', 'env_tex')
os.makedirs(OUT, exist_ok=True)
SS = 3
rng = np.random.default_rng(7)


def norm(v): return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)
def srgb(l): l = np.clip(l, 0, 1); return np.where(l <= .0031308, l * 12.92, 1.055 * l ** (1 / 2.4) - .055)
def lin(s): s = np.asarray(s, float); return np.where(s <= .04045, s / 12.92, ((s + .055) / 1.055) ** 2.4)
def rgb8(r, g, b): return lin(np.array([r, g, b]) / 255.)


# ------------------------------------------------------------------ sprite rasteriser
class Sprite:
    """Collects point samples (position in metres, x right / y up / z toward viewer) and resolves them to maps."""
    def __init__(s, w, h, scale, origin):
        s.w, s.h, s.k, s.o = w, h, scale * SS, origin          # origin: pixel of (0,0), y measured from the bottom
        s.P, s.C, s.N, s.T = [], [], [], []

    def add(s, P, C, N, T):
        s.P.append(P.astype(np.float32)); s.C.append(np.broadcast_to(C, P.shape).astype(np.float32))
        s.N.append(N.astype(np.float32)); s.T.append(np.broadcast_to(T, P.shape[:1]).astype(np.float32))

    def strokes(s, a, b, ra, rb, ca, cb, trans, up=None):
        """Tapered cylinders a->b (n,3). ra/rb radii, ca/cb colours (n,3) linear."""
        n = len(a); ra = np.broadcast_to(ra, n).astype(float); rb = np.broadcast_to(rb, n).astype(float)
        ca = np.broadcast_to(ca, (n, 3)); cb = np.broadcast_to(cb, (n, 3)); trans = np.broadcast_to(trans, n)
        d = b - a; L2 = np.linalg.norm(d[:, :2], axis=1); T = norm(d)
        S = np.stack([-T[:, 1], T[:, 0], np.zeros(n)], 1); S = norm(S + 1e-6)
        nl = np.maximum(2, np.ceil(L2 * s.k * 1.4)).astype(int)
        nw = np.maximum(1, np.ceil(2 * np.maximum(ra, rb) * s.k * 1.4)).astype(int)
        cnt = nl * nw; idx = np.repeat(np.arange(n), cnt)
        k = np.arange(cnt.sum()) - np.repeat(np.cumsum(cnt) - cnt, cnt)
        t = (k // nw[idx]) / (nl[idx] - 1.); u = np.where(nw[idx] > 1, (k % nw[idx] + .5) / nw[idx] * 2 - 1, 0.)
        r = ra[idx] * (1 - t) + rb[idx] * t
        cz = np.sqrt(np.maximum(0, 1 - u * u))
        P = a[idx] + d[idx] * t[:, None] + S[idx] * (u * r)[:, None]; P[:, 2] += cz * r
        Z = np.array([0, 0, 1.]); Nz = norm(Z - T * T[:, 2:3])
        N = S[idx] * u[:, None] * .9 + Nz[idx] * cz[:, None]
        s.add(P, ca[idx] * (1 - t)[:, None] + cb[idx] * t[:, None], norm(N), trans[idx])

    def leaves(s, base, T, S, length, width, shape, col, trans, vein=.25, cup=.25, serr=0., droop=.0):
        """Flat blades: base (n,3), unit dirs T (along) S (across). shape(t)->half width 0..1; lobes via callable on (t,v)."""
        n = len(base); length = np.broadcast_to(length, n); width = np.broadcast_to(width, n)
        gl = int(np.max(length) * s.k * 1.5) + 2; gw = int(np.max(width) * s.k * 1.5) + 2
        t, v = np.meshgrid(np.linspace(0, 1, gl), np.linspace(-1, 1, gw), indexing='ij'); t, v = t.ravel(), v.ravel()
        inside = shape(t, v); t, v = t[inside], v[inside]
        Nn = norm(np.cross(T, S)); flip = np.where(Nn[:, 2:3] < 0, -1, 1); Nn = Nn * flip
        P = base[:, None] + T[:, None] * (t[None] * length[:, None])[..., None] + S[:, None] * (v[None] * width[:, None] * .5)[..., None]
        P = P + Nn[:, None] * ((v * v * cup)[None] * width[:, None] * .5)[..., None]
        P[..., 2] -= droop * length[:, None] * t[None] ** 2
        side = np.abs(((t * 9 - np.abs(v) * 2.2) % 1) - .5) * 2                     # secondary veins
        N = Nn[:, None] + S[:, None] * (-v * cup * 1.6 + np.sign(v) * vein * (side - .5) * .5)[None, :, None]
        mid = np.exp(-(v * 14) ** 2)
        c = col[:, None] * (1 - vein * .35 * (1 - side) + mid * .5 * vein * 2)[None, :, None]
        s.add(P.reshape(-1, 3), c.reshape(-1, 3), norm(N).reshape(-1, 3), np.repeat(np.broadcast_to(trans, n), len(t)))

    def resolve(s, ao=.55, ao_r=.05):
        W, H = s.w * SS, s.h * SS
        P = np.concatenate(s.P); C = np.concatenate(s.C); N = np.concatenate(s.N); T = np.concatenate(s.T)
        ix = np.floor(P[:, 0] * s.k + s.o[0] * SS).astype(int); iy = np.floor(H - 1 - (P[:, 1] * s.k + s.o[1] * SS)).astype(int)
        m = 2 * SS                                                                    # keep a clean border so mips do not bleed
        ok = (ix >= m) & (ix < W - m) & (iy >= m) & (iy < H - m)
        ix, iy, P, C, N, T = ix[ok], iy[ok], P[ok], C[ok], N[ok], T[ok]
        o = np.argsort(P[:, 2], kind='stable'); f = (iy * W + ix)[o]
        z = np.full(W * H, np.nan, np.float32); c = np.zeros((W * H, 3), np.float32); nn = np.zeros((W * H, 3), np.float32); tt = np.zeros(W * H, np.float32)
        z[f] = P[o, 2]; c[f] = C[o]; nn[f] = N[o]; tt[f] = T[o]
        a = np.isfinite(z).astype(np.float32).reshape(H, W); z = z.reshape(H, W)
        # sprite-scale occlusion: how far a texel lies beneath the blurred canopy top above it
        r = max(3, int(ao_r * s.k)); zf = np.where(a > 0, z, np.nanmin(z))
        top = ndi.gaussian_filter(ndi.maximum_filter(zf, r), r * .5)
        occ = np.clip((top - zf) / (ao_r * 1.2), 0, 1); shade = (1 - ao * occ)[..., None]
        c = c.reshape(H, W, 3) * shade; nn = nn.reshape(H, W, 3); tt = tt.reshape(H, W) * (1 - .5 * occ)
        box = lambda x: x.reshape(s.h, SS, s.w, SS, -1).mean((1, 3))
        A = box(a)[..., 0]; C = box(c * a[..., None]); N = box(nn * a[..., None]); T = box(tt * a)[..., 0]
        d = np.maximum(A, 1e-4)
        return C / d[..., None], A, norm(N / d[..., None] + [0, 0, 1e-3]), T / d


def dilate(C, A, others=()):
    """Bleed colour far into transparent texels: no pale fringe at any mip."""
    m = A > .15; idx = ndi.distance_transform_edt(~m, return_distances=False, return_indices=True)
    return [x[idx[0], idx[1]] for x in (C, *others)]


# ------------------------------------------------------------------ plant modelling helpers
def polyline(p, ang, L, n, bend=0., wig=.04, z0=0., zslope=0., zdroop=0., grav=0.):
    """2-D meandering twig with a z profile. grav pulls the heading toward -y (hanging sprays)."""
    pts = [np.array([p[0], p[1], z0])]; h = ang
    for i in range(n):
        h += bend / n + rng.normal(0, wig)
        if grav: h += grav / n * np.sin(-np.pi / 2 - h)
        t = (i + 1) / n
        q = pts[-1] + np.array([np.cos(h), np.sin(h), 0]) * L / n; q[2] = z0 + zslope * L * t - zdroop * L * t * t; pts.append(q)
    return np.array(pts)


def at(poly, t):
    x = np.clip(np.asarray(t), 0, .9999) * (len(poly) - 1); i = x.astype(int); f = (x - i)[..., None]
    return poly[i] * (1 - f) + poly[i + 1] * f, norm(poly[i + 1] - poly[i])


def needles(sp, poly, per_m, length, base, tip, rad=.0012, ang=(38, 74), flat=.45, trans=1., t0=0., fresh=None):
    """Needles around a twig. flat<1 squashes them toward the spray plane (two-ranked look of fir / hemlock)."""
    L = np.linalg.norm(np.diff(poly, axis=0), axis=1).sum(); n = int(L * per_m * (1 - t0))
    if n < 2: return
    t = t0 + (1 - t0) * rng.random(n); p, T = at(poly, t); S = norm(np.stack([-T[:, 1], T[:, 0], np.zeros(n)], 1)); Z = np.cross(T, S)
    al = np.radians(rng.uniform(*ang, n)) * (1 - .45 * np.clip((t - .85) / .15, 0, 1))
    ph = rng.random(n) * 2 * np.pi; s = np.cos(ph); s = np.sign(s) * np.abs(s) ** flat; z = np.sin(ph) * .75
    d = T * np.cos(al)[:, None] + (S * s[:, None] + Z * z[:, None]) * np.sin(al)[:, None]
    ln = length * rng.uniform(.7, 1.1, n) * (1 - .35 * np.clip((t - .8) / .2, 0, 1))
    jit = rng.normal(1, .16, (n, 1)); f = np.clip(t * 1.1 - .1, 0, 1)[:, None] if fresh is None else fresh
    c = (base * (1 - f) + tip * f) * jit * (1 + rng.normal(0, .05, (n, 3)))
    # needles curve slightly: two strokes
    m = p + d * (ln * .55)[:, None]; e = m + norm(d + T * .25) * (ln * .45)[:, None]
    sp.strokes(p, m, rad, rad * .95, c * .8, c, trans); sp.strokes(m, e, rad * .95, rad * .3, c, c * 1.12, trans)


def wood(sp, poly, r0, r1, col):
    n = len(poly) - 1; t = np.linspace(0, 1, n + 1); r = r0 + (r1 - r0) * t
    sp.strokes(poly[:-1], poly[1:], r[:-1], r[1:], col * rng.uniform(.85, 1.15, (n, 1)), col, 0.)


FIR_OLD, FIR_NEW = rgb8(56, 74, 42), rgb8(104, 124, 62)
HEM_OLD, HEM_NEW = rgb8(58, 82, 44), rgb8(120, 142, 72)
TWIG = rgb8(92, 72, 52)


def fir_bough(w, h, metres, old, new, lat_ang=52, n_lat=30, side_len=.42, seed=0, nlen=.026, dens=520, droop=.35, gap=.0):
    """Top view of a full conifer bough. The spray is roughly a long diamond/ellipse, denser toward the tip."""
    global rng; rng = np.random.default_rng(seed)
    sp = Sprite(w, h, w / metres * .97, (w * .012, h * .5)); L = metres * .955
    axis = polyline((0, 0), 0, L, 16, bend=rng.normal(0, .08), wig=.025, z0=0, zslope=.02)
    wood(sp, axis, .016, .003, TWIG)
    needles(sp, axis, dens * .7, nlen, old, new, t0=.35)
    ts = np.linspace(.05, .965, n_lat) + rng.normal(0, .008, n_lat)
    for i, t in enumerate(ts):
        for side in (1, -1):
            if rng.random() < gap: continue
            tt = np.clip(t + rng.normal(0, .009), .02, .98); p, T = at(axis, np.array([tt])); p, T = p[0], T[0]
            env = (np.sin(np.pi * np.clip(tt * .86 + .10, 0, 1)) ** .75) * (1.05 - .35 * tt)     # spray outline
            l = side_len * metres * .5 * env * rng.uniform(.5, 1.25) + .04
            a = np.arctan2(T[1], T[0]) + side * np.radians(lat_ang + rng.normal(0, 6) - 14 * tt)
            z = -.01 + rng.normal(0, .012)
            lat = polyline(p[:2], a, l, 9, bend=-side * .35, wig=.05, z0=z, zslope=-.02, zdroop=droop * .6)
            wood(sp, lat, .006, .0016, TWIG * .9)
            needles(sp, lat, dens, nlen, old, new)
            ns = int(l / .052)
            for j in range(ns):
                u = (j + .8) / (ns + .6); q, TT = at(lat, np.array([u])); q, TT = q[0], TT[0]
                for s2 in (1, -1):
                    if rng.random() < .24: continue
                    l2 = (.07 + .30 * l * (1 - u) ** .8) * rng.uniform(.6, 1.1) * (.75 if s2 == side else 1)
                    b = np.arctan2(TT[1], TT[0]) + s2 * np.radians(44 + rng.normal(0, 8))
                    tw = polyline(q[:2], b, l2, 5, bend=-s2 * .3, wig=.05, z0=q[2] - .004, zdroop=droop)
                    wood(sp, tw, .002, .0009, TWIG)
                    needles(sp, tw, dens, nlen * .92, old, new)
    return sp.resolve()


def curtain(w, h, metres, old, new, seed=3, nlen=.022, dens=480):
    """Side view: branchlets hanging beneath the bough axis (axis along the top edge)."""
    global rng; rng = np.random.default_rng(seed)
    sp = Sprite(w, h, w / metres * .97, (w * .012, h * .93)); L = metres * .955
    axis = polyline((0, 0), 0, L, 14, wig=.02); wood(sp, axis, .012, .003, TWIG); needles(sp, axis, dens, nlen, old, new)
    for t in np.linspace(.03, .985, 62):
        t = np.clip(t + rng.normal(0, .006), 0, .99); p, _ = at(axis, np.array([t])); p = p[0]
        l = (h / w * metres * .86) * (np.sin(np.pi * np.clip(t * .8 + .16, 0, 1)) ** .7) * rng.uniform(.45, 1.05)
        z = rng.normal(0, .05); hang = polyline(p[:2], -np.radians(rng.uniform(25, 75)), l, 9, wig=.06, z0=z, grav=1.6)
        wood(sp, hang, .003, .001, TWIG); needles(sp, hang, dens, nlen, old, new)
        ns = int(l / .05)
        for j in range(ns):
            u = (j + .6) / ns; q, TT = at(hang, np.array([u])); q, TT = q[0], TT[0]; s2 = 1 if j % 2 else -1
            tw = polyline(q[:2], np.arctan2(TT[1], TT[0]) + s2 * np.radians(38), (.05 + .26 * l * (1 - u)) * rng.uniform(.6, 1.1), 5, z0=z + rng.normal(0, .02), wig=.05, grav=.8)
            needles(sp, tw, dens, nlen, old, new)
    return sp.resolve()


def cedar_bough(w, h, metres, seed=5):
    """Western red cedar: flat, ferny, hanging scale-leaf sprays (strokes with short overlapping scales)."""
    global rng; rng = np.random.default_rng(seed)
    old, new = rgb8(56, 74, 40), rgb8(112, 124, 62)
    sp = Sprite(w, h, w / metres * .97, (w * .012, h * .52)); L = metres * .955
    axis = polyline((0, 0), 0, L, 14, wig=.03); wood(sp, axis, .015, .003, rgb8(104, 74, 54))
    def spray(p, a, l, z, lvl):
        tw = polyline(p, a, l, 7, wig=.05, z0=z, zdroop=.2, bend=rng.normal(0, .15)); n = len(tw) - 1; r = [.0075, .0052, .0036][lvl]
        c = old * .9 + (new - old) * rng.uniform(.1, .8); wood(sp, tw, r * .6, r * .3, c * .8)
        # scale leaves: short fat strokes alternating along the twig
        m = int(l / .006) + 2; u = np.linspace(0, .98, m); q, T = at(tw, u); S = norm(np.stack([-T[:, 1], T[:, 0], 0 * u], 1)) * np.where(np.arange(m) % 2, 1, -1)[:, None]
        e = q + T * .011 + S * r * 1.5; sp.strokes(q, e, r * .85, r * .4, c * rng.uniform(.75, 1.1, (m, 1)), c * 1.15, .9)
        if lvl < 2:
            k = max(2, int(l / (.045 if lvl == 0 else .026)))
            for j in range(k):
                u = (j + .7) / (k + .5); q, T = at(tw, np.array([u])); s = 1 if j % 2 else -1
                spray(q[0][:2], np.arctan2(T[0][1], T[0][0]) + s * np.radians(rng.uniform(34, 50)), l * (.52 if lvl == 0 else .42) * (1 - u * .7) * rng.uniform(.7, 1.1), q[0][2] + rng.normal(0, .006), lvl + 1)
    for i, t in enumerate(np.linspace(.04, .98, 34)):
        for side in (1, -1):
            p, T = at(axis, np.array([np.clip(t + rng.normal(0, .008), 0, .99)]))
            env = np.sin(np.pi * np.clip(t * .85 + .11, 0, 1)) ** .7 * (1.05 - .3 * t)
            spray(p[0][:2], np.arctan2(T[0][1], T[0][0]) + side * np.radians(58 - 18 * t + rng.normal(0, 7)), h / w * metres * .5 * env * rng.uniform(.7, 1.05), rng.normal(0, .03), 0)
    return sp.resolve(ao=.7, ao_r=.04)


def larch_bough(w, h, metres, seed=9):
    """Golden autumn larch: airy twigs with rosettes of soft needles."""
    global rng; rng = np.random.default_rng(seed); old, new = rgb8(150, 112, 42), rgb8(196, 156, 66)
    sp = Sprite(w, h, w / metres * .97, (w * .015, h * .5)); L = metres * .95
    def rosettes(tw, l):
        k = max(2, int(l / .032)); u = (np.arange(k) + rng.random(k) * .6) / k; p, T = at(tw, u); m = 26; n = k * m
        P = np.repeat(p, m, 0); d = rng.normal(0, 1, (n, 3)); d[:, 2] = np.abs(d[:, 2]) * .7; d = norm(norm(d) + np.repeat(T, m, 0) * .35)
        f = rng.random((n, 1)); c = (old * (1 - f) + new * f) * rng.normal(1, .1, (n, 1))
        sp.strokes(P, P + d * (.030 * rng.uniform(.7, 1.1, n))[:, None], .0013, .0006, c * .85, c * 1.1, 1.)
    axis = polyline((0, 0), 0, L, 14, wig=.03); wood(sp, axis, .012, .003, rgb8(110, 92, 72)); rosettes(axis, L)
    for t in np.linspace(.05, .97, 24):
        for side in (1, -1):
            p, T = at(axis, np.array([np.clip(t + rng.normal(0, .012), 0, .99)])); env = np.sin(np.pi * np.clip(t * .85 + .1, 0, 1)) ** .8
            l = h / w * metres * .48 * env * rng.uniform(.6, 1.05); lat = polyline(p[0][:2], side * np.radians(58 + rng.normal(0, 9)), l, 8, bend=-side * .4, wig=.07, zdroop=.3)
            wood(sp, lat, .004, .0014, rgb8(120, 98, 74)); rosettes(lat, l)
            for u in np.arange(.25, .9, .22):
                q, TT = at(lat, np.array([u])); tw = polyline(q[0][:2], np.arctan2(TT[0][1], TT[0][0]) + rng.choice([-1, 1]) * .8, l * .35, 5, wig=.06, z0=q[0][2]); wood(sp, tw, .002, .001, rgb8(120, 98, 74)); rosettes(tw, l * .35)
    return sp.resolve()


def ovate(t, v): w = np.sin(np.pi * np.clip(t, 0, 1) ** .8) ** .8 * (1 + .05 * np.sin(t * 70)); return (np.abs(v) < w)
def pal(t, v):                                                                  # vine-maple leaf: 7 pointed lobes about the petiole
    x, y = t - .32, v * .5; a = np.arctan2(y, x); r = np.hypot(x, y); lob = np.abs(((a * 7 / (2 * np.pi * .86)) % 1) - .5) * 2
    lob = np.abs(np.mod(a / np.radians(44) + .5, 1) - .5) * 2; R = (.30 + .34 * (1 - lob) ** 1.1) * (1 - .32 * (np.abs(a) / np.pi) ** 2) * (np.abs(a) < 2.75)
    return r < R


def leaf_branch(w, h, metres, cols, shape, size, aspect, n_side=9, per=.055, seed=0, trans=1., stem=rgb8(98, 84, 66)):
    global rng; rng = np.random.default_rng(seed); sp = Sprite(w, h, w / metres * .97, (w * .02, h * .5)); L = metres * .80
    axis = polyline((0, 0), 0, L, 10, wig=.07); twigs = [(axis, L, .01)]
    for t in np.linspace(.10, .95, n_side):
        for side in (1, -1):
            p, T = at(axis, np.array([np.clip(t + rng.normal(0, .02), 0, .99)])); env = np.sin(np.pi * np.clip(t * .8 + .15, 0, 1)) ** .7
            l = h / w * metres * .36 * env * rng.uniform(.7, 1.1); twigs.append((polyline(p[0][:2], side * np.radians(52 + rng.normal(0, 9)), l, 7, bend=-side * .4, wig=.08, z0=rng.normal(0, .04), zdroop=.2), l, .004))
    for tw, l, r in twigs:
        wood(sp, tw, r, .0012, stem); k = max(3, int(l / per)); u = np.linspace(.12, 1, k); p, T = at(tw, u)
        p = np.repeat(p, 2, 0); T = np.repeat(T, 2, 0); n = len(p); sd = np.tile([1, -1], k)
        a = np.arctan2(T[:, 1], T[:, 0]) + sd * np.radians(rng.normal(48, 16, n)); tilt = rng.normal(-.25, .35, n)
        d = norm(np.stack([np.cos(a), np.sin(a), tilt], 1)); S = norm(np.cross(np.array([0, 0, 1.]), d) + rng.normal(0, .35, (n, 3))); S = norm(S - d * (S * d).sum(1, keepdims=True))
        c = cols[rng.integers(0, len(cols), n)] * rng.normal(1, .13, (n, 1)); ln = size * rng.uniform(.65, 1.15, n)
        b = p + d * .012; b[:, 2] += rng.random(n) * .05
        sp.strokes(p, b + d * .004, .0012, .001, stem, stem, .2); sp.leaves(b, d, S, ln, ln * aspect, shape, c, trans, droop=.15)
    return sp.resolve(ao=.45, ao_r=.06)


def dead_branch(w, h, metres, seed=2):
    """Bare grey twigs with hanks of pale old-man's-beard lichen."""
    global rng; rng = np.random.default_rng(seed); sp = Sprite(w, h, w / metres * .97, (w * .015, h * .56)); grey = rgb8(118, 106, 94)
    axis = polyline((0, 0), -.05, metres * .93, 14, wig=.07); wood(sp, axis, .015, .003, grey)
    def rec(tw, l, lvl):
        for u in np.linspace(.1, .95, max(3, int(l / .09))):
            q, T = at(tw, np.array([u])); l2 = l * rng.uniform(.2, .5) * (1.15 - u); a = np.arctan2(T[0][1], T[0][0]) + rng.choice([-1, 1]) * rng.uniform(.5, 1.1)
            k = polyline(q[0][:2], a, l2, 6, wig=.14, z0=rng.normal(0, .02), grav=.35); wood(sp, k, .0055 / (lvl + 1), .0013, grey * rng.uniform(.8, 1.1))
            if lvl < 1: rec(k, l2, lvl + 1)
            if rng.random() < .42:
                m = 34; b, _ = at(k, rng.random(m)); ln = rng.uniform(.03, .13, m); e = b + np.stack([rng.normal(0, .018, m), -ln, rng.normal(0, .01, m)], 1); c = rgb8(142, 150, 108) * rng.normal(1, .1, (m, 1)); sp.strokes(b, e, .0013, .0008, c, c * 1.1, .6)
    rec(axis, metres * .93, 0); return sp.resolve(ao=.3)


# ------------------------------------------------------------------ tiling noise and bark
def tnoise(h, w, fy, fx, seed, oct=5, gain=.5):
    """Periodic gradient-ish noise built in the frequency domain-free way: periodic value noise, cubic interpolated."""
    r = np.random.default_rng(seed); out = np.zeros((h, w)); amp = 1; tot = 0
    for o in range(oct):
        gy, gx = max(1, int(fy * 2 ** o)), max(1, int(fx * 2 ** o))
        if gy > h or gx > w: break
        g = r.random((gy, gx)); y = np.arange(h) / h * gy; x = np.arange(w) / w * gx
        out += amp * ndi.map_coordinates(g, np.meshgrid(y, x, indexing='ij'), order=3, mode='grid-wrap'); tot += amp; amp *= gain
    return out / tot


def nrm_from_h(H, k):
    dx = (np.roll(H, -1, 1) - np.roll(H, 1, 1)) * k; dy = (np.roll(H, -1, 0) - np.roll(H, 1, 0)) * k
    return norm(np.stack([-dx, dy, np.ones_like(H)], -1))


def warp(img, dy, dx):
    h, w = img.shape[:2]; Y, X = np.meshgrid(np.arange(h), np.arange(w), indexing='ij')
    return ndi.map_coordinates(img, [Y + dy, X + dx], order=1, mode='grid-wrap')


def bark(h, w, seed, kind):
    """Bark strip: U runs along the trunk (tiles), V around it (tiles too)."""
    a = tnoise(h, w, 9, 14, seed, 4); b = tnoise(h, w, 20, 26, seed + 1, 4); d = tnoise(h, w, 64, 64, seed + 2, 3)
    if kind == 'fir':                                                           # deep interlacing vertical furrows, corky plates
        wob = (tnoise(h, w, 3, 9, seed + 3, 4) - .5) * 64; Y = (np.arange(h)[:, None] + wob) / h
        f1 = np.abs(((Y * 9 + (a - .5) * 2.0) % 1) - .5) * 2; f2 = np.abs(((Y * 14 + 4.5 * (tnoise(h, w, 4, 16, seed + 4, 4) - .5) + .3) % 1) - .5) * 2; fib = tnoise(h, w, 80, 40, seed + 9, 2)
        crack = np.minimum(f1, f2 * 1.1 + .15 + .5 * b); H = np.clip(crack * 1.7, 0, 1) ** .8 * (.55 + .7 * fib)
        cross = np.abs(tnoise(h, w, 10, 60, seed + 5, 2) - .5) * 2; H *= .72 + .28 * np.clip(cross * 5, 0, 1)
        H = H * (.7 + .5 * b) + (d - .5) * .25
        lo, mid, hi = rgb8(40, 30, 25), rgb8(92, 76, 63), rgb8(138, 123, 108); t = np.clip(H, 0, 1)[..., None]
        c = np.where(t < .45, lo + (mid - lo) * (t / .45), mid + (hi - mid) * ((t - .45) / .55)) * (.8 + .4 * a)[..., None]
        mos = np.clip((tnoise(h, w, 5, 7, seed + 6, 5) - .6) * 7, 0, 1)[..., None] * np.clip(t * 1.6, .2, 1) * .5
        c = c * (1 - mos) + rgb8(84, 88, 54) * (.7 + .6 * d[..., None]) * mos; return c, H, 9.
    # alder/grey: smooth pale bark, lenticels and lichen blotches
    ln = np.clip((tnoise(h, w, 10, 80, seed + 3, 2) - .62) * 9, 0, 1); bl = np.clip((tnoise(h, w, 5, 22, seed + 4, 6, .65) - .5) * 3, 0, 1)
    H = .5 + (a - .5) * .5 - ln * .5 + (d - .5) * .2; c = rgb8(128, 122, 110) * (.75 + .5 * b)[..., None]
    c = c * (1 - bl[..., None] * .5) + rgb8(172, 172, 158) * bl[..., None] * .5; c *= (1 - .6 * ln)[..., None]; return c, H, 5.


def save_rgb(name, a, q=88): Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(OUT, name), quality=q, method=6)


class Atlas:
    def __init__(s, w, h): s.C = np.zeros((h, w, 3)); s.A = np.zeros((h, w)); s.N = np.zeros((h, w, 3)); s.N[..., 2] = 1; s.T = np.zeros((h, w))
    def put(s, x, y, maps):
        C, A, N, T = maps; h, w = A.shape; C, N, T = dilate(C, A, (N, T)); sl = (slice(y, y + h), slice(x, x + w))
        s.C[sl], s.A[sl], s.N[sl], s.T[sl] = C, A, N, T
    def save(s, pre, q=86, nscale=1):
        rgba = np.dstack([srgb(s.C), s.A]); Image.fromarray((np.clip(rgba, 0, 1) * 255 + .5).astype(np.uint8), 'RGBA').save(f'{OUT}/{pre}_c.webp', quality=q, alpha_quality=92, method=6, exact=True)
        n = Image.fromarray(((s.N * .5 + .5) * 255 + .5).astype(np.uint8)); n.resize((n.width // nscale, n.height // nscale), Image.LANCZOS).save(f'{OUT}/{pre}_n.webp', quality=82, method=6)



def tree_atlas():
    a = Atlas(2048, 2048)
    a.put(0, 0, fir_bough(1024, 512, 3.0, FIR_OLD, FIR_NEW, n_lat=23, seed=11))
    a.put(1024, 0, fir_bough(1024, 512, 2.8, HEM_OLD, HEM_NEW, lat_ang=62, n_lat=25, seed=12, nlen=.018, dens=700, droop=.6, gap=.08))
    a.put(0, 512, curtain(1024, 512, 2.4, FIR_OLD, FIR_NEW))
    a.put(1024, 512, cedar_bough(1024, 512, 2.6))
    a.put(0, 1024, larch_bough(512, 512, 1.5))
    alder = np.array([rgb8(92, 116, 48), rgb8(118, 134, 52), rgb8(146, 142, 54), rgb8(74, 98, 44)])
    maple = np.array([rgb8(196, 84, 34), rgb8(178, 56, 30), rgb8(214, 128, 44), rgb8(150, 128, 50), rgb8(204, 104, 36)])
    a.put(512, 1024, leaf_branch(512, 512, 1.15, alder, ovate, .095, .62, seed=21))
    a.put(1024, 1024, leaf_branch(512, 512, 1.0, maple, pal, .105, 1., seed=22, stem=rgb8(120, 72, 52)))
    a.put(1536, 1024, dead_branch(512, 512, 1.5))
    for y, h, kind, sd in ((1536, 336, 'fir', 40), (1872, 176, 'grey', 60)):
        c, H, k = bark(h, 2048, sd, kind); a.C[y:y + h] = c; a.A[y:y + h] = 1; a.N[y:y + h] = nrm_from_h(ndi.gaussian_filter(H, .7, mode='wrap'), k * .5)
    # cut-end disc for logs and stumps, tucked into the empty corner of the dead-branch cell (see DISC in build_env.py)
    Y, X = np.mgrid[-56:56, -56:56] / 52.; r = np.hypot(X, Y); th = np.arctan2(Y, X); ring = .5 + .5 * np.sin(r * 46 + 1.6 * np.sin(th * 2 + r * 3)); chk = np.clip(1 - np.abs(np.sin(th * 3.5 + 1)) * 12, 0, 1) * (r > .2)
    c = rgb8(150, 124, 92)[None, None] * (.55 + .45 * ring - .4 * chk)[..., None]; c = np.where((r > .9)[..., None], rgb8(52, 40, 32), c); sl = (slice(1455 - 56, 1455 + 56), slice(1980 - 56, 1980 + 56)); a.C[sl] = c; a.A[sl] = 1; a.T[sl] = 0; a.N[sl] = (0, 0, 1)
    a.save('tree')


# ------------------------------------------------------------------ ground plants
def fern_frond(w, h, metres, seed=1):
    """Sword fern: straight rachis, ~45 pairs of simple serrate pinnae, each with an auricle at the base."""
    global rng; rng = np.random.default_rng(seed); sp = Sprite(w, h, w / metres * .97, (w * .01, h * .5)); L = metres * .97
    ax = polyline((0, 0), 0, L, 16, wig=.006); wood(sp, ax, .004, .0012, rgb8(120, 108, 60)); n = 54
    t = .06 + .93 * np.linspace(0, 1, n) ** .92; p, T = at(ax, t); env = np.sin(np.pi * np.clip(t * .82 + .16, 0, 1)) ** .62 * (1 - .55 * np.clip((t - .75) / .25, 0, 1))
    def pin(u, v): return np.abs(v) < np.where(u < .12, .75 + 2 * u, 1.) * (1 - u ** 2.6) * (.88 + .12 * np.abs(((u * 26) % 1) - .5) * 2)
    for s in (1, -1):
        a = s * np.radians(78 - 22 * t + rng.normal(0, 3, n)); d = norm(np.stack([np.cos(a), np.sin(a), rng.normal(-.12, .08, n)], 1)); S = norm(np.cross(np.array([0, 0, 1.]), d) + np.array([0, 0, .25]) * s)
        S = norm(S - d * (S * d).sum(1, keepdims=True)); ln = h / w * metres * .47 * env * rng.uniform(.92, 1.04, n)
        c = (rgb8(58, 80, 38) * (1 - t[:, None]) + rgb8(102, 120, 54) * t[:, None]) * rng.normal(1, .08, (n, 1))
        sp.leaves(p, d, S, ln, np.full(n, .0165 * metres / .9), pin, c, 1., cup=.2)
    return sp.resolve(ao=.3, ao_r=.02)


def salal(w, h, metres, seed=4):
    c = np.array([rgb8(58, 84, 40), rgb8(74, 100, 46), rgb8(92, 116, 54), rgb8(112, 118, 52), rgb8(104, 74, 46)])
    return leaf_branch(w, h, metres, c, ovate, .085, .60, n_side=6, per=.05, seed=seed, trans=.55, stem=rgb8(122, 70, 48))


def grass_card(w, h, metres, seed=6, heads=True, dry=.35):
    global rng; rng = np.random.default_rng(seed); sp = Sprite(w, h, h / metres * .97, (w * .5, 3)); ww = w / h * metres
    for i in range(120):
        dryk = rng.random() < dry; b = rgb8(150, 136, 82) if dryk else rgb8(84, 108, 46); x = np.clip(rng.normal(0, .13), -.3, .3) * ww; l = metres * rng.uniform(.4, .98) ; a = np.pi / 2 - x / ww * .8 + rng.normal(0, .12)
        p = polyline((x, 0), a, l, 9, bend=rng.normal(0, .6), wig=.02, z0=rng.normal(0, .06)); p[:, 1] = np.maximum(p[:, 1], 0); r = np.linspace(1, .12, len(p)) * .0042 * metres / .7; c = b * rng.normal(1, .12) ; g = np.linspace(.55, 1.15, len(p))[:, None]
        sp.strokes(p[:-1], p[1:], r[:-1], r[1:], c * g[:-1], c * g[1:], 1.)
        if heads and rng.random() < .22:
            m = 40; q, T = at(p, rng.uniform(.80, 1, m)); e = q + norm(T + rng.normal(0, .5, (m, 3))) * .022; sp.strokes(q, e, .0022, .001, rgb8(168, 142, 90), rgb8(190, 166, 112), .8)
    return sp.resolve(ao=.35, ao_r=.03)


def flower(w, h, metres, kind, seed):
    global rng; rng = np.random.default_rng(seed); sp = Sprite(w, h, h / metres * .97, (w * .5, 3)); g = rgb8(92, 114, 54)
    for s in range(5 if kind != 'arnica' else 6):
        x = (rng.random() - .5) * .07; p = polyline((x, 0), np.pi / 2 - x * 1.5 + rng.normal(0, .06), metres * rng.uniform(.6, .95), 9, bend=rng.normal(0, .3), wig=.02, z0=rng.normal(0, .04)); wood(sp, p, .0032, .0022, g)
        m = 7; q, T = at(p, rng.uniform(.05, .5, m)); a = np.where(np.arange(m) % 2, 1, -1) * rng.uniform(.6, 1.1, m) + np.pi / 2
        if kind == 'lupine':
            for k in range(m):                                                # palmate leaflets
                b = q[k] + np.array([np.cos(a[k]), np.sin(a[k]), .1]) * .05; sp.strokes(q[k:k + 1], b[None], .0014, .001, g, g, .4); aa = a[k] + np.linspace(-1.9, 1.9, 8); d = norm(np.stack([np.cos(aa), np.sin(aa), 0 * aa + .15], 1)); S = np.stack([-d[:, 1], d[:, 0], 0 * aa], 1); sp.leaves(np.repeat(b[None], 8, 0), d, S, .045, .012, ovate, np.repeat(g[None], 8, 0), 1.)
            m = 90; t = rng.uniform(.55, 1, m); q, T = at(p, t); r = .021 * (1.12 - (t - .55) / .45); ph = rng.random(m) * 2 * np.pi; e = q + np.stack([np.cos(ph) * r, 0 * r + .006, np.sin(ph) * r], 1); c = rgb8(84, 78, 168) * (1 + rng.normal(0, .14, (m, 1))) ; c = np.where(rng.random((m, 1)) < .25, rgb8(150, 140, 205), c); sp.strokes(q, e, .003, .0062, c * .7, c, .8)
        else:
            d = norm(np.stack([np.cos(a), np.sin(a), rng.normal(.1, .2, m)], 1)); S = norm(np.stack([-d[:, 1], d[:, 0], rng.normal(0, .3, m)], 1)); sp.leaves(q, d, S, .07, .016 if kind == 'paint' else .028, ovate, np.repeat(g[None], m, 0) * rng.normal(1, .1, (m, 1)), 1.)
            if kind == 'paint':
                m = 46; t = rng.uniform(.74, 1, m); q, T = at(p, t); ph = rng.random(m) * 2 * np.pi; d = norm(np.stack([np.cos(ph) * .8, 0 * ph + .9, np.sin(ph) * .8], 1)); S = norm(np.cross(d, np.array([0, 0, 1.])) + 1e-3); c = rgb8(204, 58, 34) * (1 + rng.normal(0, .12, (m, 1))); sp.leaves(q, d, S, .034, .011, ovate, c, 1.)
            else:
                q, T = at(p, np.array([.999])); m = 13; ph = np.linspace(0, 2 * np.pi, m, endpoint=False); d = norm(np.stack([np.cos(ph), np.sin(ph) * .55, .25 + .4 * np.sin(ph)], 1)); S = norm(np.cross(d, np.array([0, .5, .85]))); sp.leaves(np.repeat(q, m, 0) + [0, 0, .01], d, S, .036, .014, ovate, np.repeat(rgb8(232, 178, 40)[None], m, 0) * rng.normal(1, .06, (m, 1)), 1.); sp.strokes(q + [-.007, 0, .02], q + [.007, 0, .02], .008, .008, rgb8(150, 92, 30), rgb8(150, 92, 30), 0.)
    return sp.resolve(ao=.25, ao_r=.02)


def plant_atlas():
    a = Atlas(1024, 1024)
    a.put(0, 0, fern_frond(1024, 224, 1.0)); a.put(0, 224, salal(400, 400, .62)); a.put(400, 224, grass_card(400, 400, .85))
    a.put(800, 224, flower(224, 400, .75, 'lupine', 3)); a.put(0, 624, flower(200, 400, .55, 'paint', 4)); a.put(200, 624, flower(200, 400, .6, 'arnica', 5))
    a.put(400, 624, grass_card(400, 400, .6, seed=16, heads=False, dry=.15))
    # plain blade swatch for geometry grass: midrib + fibre streaks, V along the blade
    h, w = 400, 224; v = np.linspace(-1, 1, w)[None]; st = tnoise(h, w, 2, 50, 77, 3); c = rgb8(98, 120, 52) * ((.8 + .4 * st) * (1 + .25 * np.exp(-(v * 9) ** 2)))[..., None]; sl = (slice(624, 1024), slice(800, 1024))
    a.C[sl] = c; a.A[sl] = 1; a.T[sl] = 1; n = np.zeros((h, w, 3)); n[..., 0] = v * .55; n[..., 2] = 1; a.N[sl] = norm(n)
    a.save('plant', q=88)


# ------------------------------------------------------------------ rock, moss, trim
def rock_tiles():
    n = 1024; a = tnoise(n, n, 4, 4, 100, 7, .55); g = tnoise(n, n, 150, 150, 101, 2); sp = np.random.default_rng(3).random((n, n)); sp = ndi.gaussian_filter(sp, 1.1, mode='wrap'); sp = (sp - sp.min()) / np.ptp(sp)
    r1 = 1 - np.abs(tnoise(n, n, 5, 5, 103, 5) - .5) * 2; crack = np.clip((r1 - .965) * 30, 0, 1); lich = np.clip((tnoise(n, n, 7, 7, 104, 6, .6) - .57) * 9, 0, 1)
    H = a * .9 + g * .10 - crack * .22; c = rgb8(122, 119, 113) * (.62 + .75 * a)[..., None] * (.86 + .28 * (g > .5))[..., None]
    c = np.where((sp > .64)[..., None], c * .45, c); c = np.where((sp < .33)[..., None], c * 1.35 + .02, c); warm = np.clip((tnoise(n, n, 3, 3, 105, 4) - .5) * 5, 0, 1)[..., None]
    c = c * (1 - warm * .4 * np.array([.05, .35, .7])); c *= (1 - .65 * crack)[..., None]; c = c * (1 - .55 * lich[..., None]) + rgb8(150, 154, 134) * .55 * lich[..., None]
    save_rgb('rock_c.webp', srgb(c), 84); save_rgb('rock_n.webp', nrm_from_h(ndi.gaussian_filter(H, .8, mode='wrap'), 7) * .5 + .5, 80)
    n = 512; m = tnoise(n, n, 40, 40, 110, 4, .7); b = tnoise(n, n, 8, 8, 111, 4); c = (rgb8(52, 62, 24) * (1 - m) + rgb8(136, 142, 56) * m) .reshape(-1) if 0 else rgb8(50, 60, 24)[None, None] * (1 - m[..., None]) + rgb8(138, 144, 58)[None, None] * m[..., None]
    save_rgb('moss_c.webp', srgb(c * (.6 + .8 * b)[..., None]), 84)


# trim sheet rows (y0, height): every strip tiles in U. Order is mirrored in tools/build_env.py TRIM.
def trim_sheet():
    W, HH = 2048, 1024; C = np.zeros((HH, W, 3)); N = np.zeros((HH, W, 3)); N[..., 2] = 1; R = np.full((HH, W), .85); M = np.zeros((HH, W))
    def put(y, c, H, k, r, m=0.):
        h = H.shape[0]; C[y:y + h] = c; N[y:y + h] = nrm_from_h(H, k); R[y:y + h] = r; M[y:y + h] = m
    def grain(h, w, seed, cols, rough=.8):
        # long fibres along U with knots deflecting them
        rr = np.random.default_rng(seed); wob = (tnoise(h, w, 2, 5, seed, 3) - .5) * 26; kn = np.zeros((h, w)); Y, X = np.mgrid[0:h, 0:w]
        for _ in range(9): ky, kx = rr.random() * h, rr.random() * w; dx = (X - kx + w / 2) % w - w / 2; d2 = (dx / 26) ** 2 + ((Y - ky) / 9) ** 2; kn += np.exp(-d2); wob = wob + np.sign(Y - ky) * 7 * np.exp(-((dx / 55) ** 2 + ((Y - ky) / 26) ** 2))
        f = warp(tnoise(h, w, h // 5, 4, seed + 1, 4, .65), wob, 0 * wob); g = tnoise(h, w, h // 2, 9, seed + 2, 1); t = np.clip((f - .5) * 1.7 + .5 + (g - .5) * .5, 0, 1)
        c = cols[0] * (1 - t[..., None]) + cols[1] * t[..., None]; c = c * (1 - .65 * np.clip(kn, 0, 1))[..., None]; return c, t * .6 + g * .4 - kn * .2, kn
    # 0: weathered grey-brown planks: 4 boards (256)
    c = np.zeros((256, W, 3)); H = np.zeros((256, W))
    for i in range(4):
        cc, hh, _ = grain(64, W, 200 + i, (rgb8(74, 60, 48), rgb8(158, 138, 114))); e = np.minimum(np.arange(64), np.arange(64)[::-1]); ed = np.clip(e / 3.5, 0, 1)[:, None]; c[i * 64:i * 64 + 64] = cc * (.25 + .75 * ed)[..., None] * (.85 + .1 * i); H[i * 64:i * 64 + 64] = hh * .5 + ed * 1.2
    put(0, c, H, 2.2, .84)
    # 256: fresh cut fir timber (128)
    cc, hh, _ = grain(128, W, 220, (rgb8(136, 108, 78), rgb8(188, 162, 124))); put(256, cc, hh, 1.6, .72)
    # 384: log cabin / bark-stripped log, dark stained (128)
    cc, hh, _ = grain(128, W, 230, (rgb8(62, 46, 34), rgb8(122, 96, 72))); v = np.linspace(-1, 1, 128)[:, None]; put(384, cc * (.35 + .65 * np.sqrt(np.clip(1 - v ** 4, 0, 1)))[..., None], hh * .5 + 6 * np.sqrt(np.clip(1 - v * v, 0, 1)), 1.6, .7)
    # 512: standing-seam metal roof, dark green-grey (128): one seam per 256 px of U
    x = np.arange(W) % 128; seam = np.exp(-((x - 64) / 4.) ** 2)[None]; n1 = tnoise(128, W, 4, 60, 240, 4); put(512, (rgb8(66, 74, 68)[None, None] * (.75 + .5 * n1)[..., None]), seam * 5 + n1 * .15, 1., np.full((128, W), .42) + n1 * .2, .6)
    # 640: galvanised steel (64), 704: painted neutral white metal/wood with chips (64)
    n2 = tnoise(64, W, 6, 190, 250, 4); put(640, rgb8(146, 150, 152) * (.7 + .5 * n2)[..., None], n2 * .3, 1., .38 + n2 * .25, .85)
    n3 = tnoise(64, W, 5, 160, 251, 5); chip = np.clip((n3 - .66) * 14, 0, 1); put(704, rgb8(214, 210, 200) * (.85 + .25 * n2)[..., None] * (1 - .6 * chip)[..., None], n3 * .4 - chip, 1., .5 + .3 * chip)
    # 768: cedar shingles (128)
    c = np.zeros((128, W, 3)); H = np.zeros((128, W)); rr = np.random.default_rng(5); cc, hh, _ = grain(128, W, 260, (rgb8(70, 52, 40), rgb8(140, 112, 88)))
    for row in range(2):
        x = 0; y0 = row * 64
        while x < W:
            wd = min(W - x, int(rr.uniform(22, 50))); wd = W - x if W - x - wd < 14 else wd; s = (slice(y0, y0 + 64), slice(x, x + wd)); g = np.linspace(.75, 1.1, 64)[:, None]; e = np.clip(np.minimum(np.arange(wd), np.arange(wd)[::-1]) / 2., 0, 1)[None]
            c[s] = (tnoise(64, wd, 2, max(2, wd // 6), 300 + x, 3)[..., None] * .8 + .55) * rgb8(118, 94, 74) * rr.uniform(.6, 1.2) * (g * (.3 + .7 * e))[..., None]; H[s] = np.linspace(0, 5, 64)[:, None] + e * 1.4; x += wd
    put(768, c, H, .7, .88)
    # 896: end grain rings (128 square cells x 16; same disc), 
    Y, X = np.mgrid[0:128, 0:W]; X = X % 128; r = np.hypot(X - 64, Y - 64) * (1 + .06 * np.sin(np.arctan2(Y - 64, X - 64) * 3)); ring = .5 + .5 * np.sin(r * 1.15 + 2 * tnoise(128, W, 4, 64, 270, 3)); rad = np.clip(1 - np.abs(np.sin(np.arctan2(Y - 64, X - 64) * 7 + 1)) * 14, 0, 1) * (r > 8)
    c = rgb8(196, 154, 104) * (.62 + .4 * ring)[..., None] * (1 - .55 * rad)[..., None]; c = np.where((r > 58)[..., None], rgb8(58, 42, 32), c); put(896, c, ring * .4 - rad, 1.2, .85)
    save_rgb('trim_c.webp', srgb(C), 86); save_rgb('trim_n.webp', N * .5 + .5, 82); orm = np.dstack([np.ones_like(R), np.clip(R, 0, 1), M]); Image.fromarray((orm * 255).astype(np.uint8)).resize((1024, 512), Image.LANCZOS).save(f'{OUT}/trim_r.webp', quality=82, method=6)


if __name__ == '__main__':
    what = sys.argv[1:] or ['tree', 'plant', 'rock', 'trim']
    if 'tree' in what: tree_atlas()
    if 'plant' in what: plant_atlas()
    if 'rock' in what: rock_tiles()
    if 'trim' in what: trim_sheet()
    for f in sorted(os.listdir(OUT)): print(f, os.path.getsize(f'{OUT}/{f}') // 1024, 'KB')
