"""Timber, steel and buildings for build_env.py -> assets/env_structures.glb.  One trim sheet (trim_c/n/r), vertex colour = paint tint x AO.
Y-up metres, forward +Z, origin on the ground. Objects ending in _glass get the lit-window material at run time."""
import math
import numpy as np
from build_env import Geo, wipe, export, norm

H = 1024.
# strip: first row, height, metres covered by the 2048 px of U, metres covered by the strip height
TRIM = dict(plank=(0, 256, 4.8, .60), fresh=(256, 128, 4., .25), log=(384, 128, 5., .30), roof=(512, 128, 7.2, 3.), steel=(640, 64, 6., .25), paint=(704, 64, 6., .3), shingle=(768, 128, 4., .5), ends=(896, 128, 16., 1.))
W = (1., 1., 1.); rng = np.random.default_rng(4)


def uvs(strip, u, v, row=None):
    y, h, mu, mv = TRIM[strip]
    if row is not None: y, h = y + 64 * row, 64                                         # single board out of the four
    return np.stack([np.asarray(u) / mu, (y + 2 + np.clip(v, 0, 1) * (h - 4)) / H], -1)


def rot(ax, a):
    c, s = math.cos(a), math.sin(a); return np.array({'x': [[1, 0, 0], [0, c, -s], [0, s, c]], 'y': [[c, 0, s], [0, 1, 0], [-s, 0, c]], 'z': [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[ax], float)


def box(g, size, pos, strip='plank', col=W, R=None, bev=None, row='rand', along=None, ao=(1, 1), us=None):
    """Chamfered box: each face keeps its flat normal, the chamfer strips between them shade as rounded arrises."""
    s = np.array(size, float) / 2; b = min(.012, s.min() * .35) if bev is None else bev; R = np.eye(3) if R is None else R; along = int(np.argmax(s)) if along is None else along
    row = int(rng.integers(0, 4)) if row == 'rand' and strip == 'plank' else (None if row == 'rand' else row); u0 = rng.random() * 3 if us is None else us
    V, N, U, D = [], [], [], []; idx = {}
    for ax in range(3):
        for sg in (1, -1):
            o = [a for a in range(3) if a != ax]
            for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = np.zeros(3); p[ax] = sg * s[ax]; p[o[0]] = i * (s[o[0]] - b); p[o[1]] = j * (s[o[1]] - b); n = np.zeros(3); n[ax] = sg; c = (sg if ax == 0 else i, (sg if ax == 1 else (i if ax == 0 else j)), sg if ax == 2 else j)
                idx[(ax, c)] = len(V); V.append(p); N.append(n)
                if ax == along: a_, b_ = o; U.append((u0 + p[a_] * .3, p[b_] / (2 * s[b_]) + .5))
                else: b_ = [a for a in o if a != along][0]; U.append((u0 + p[along], (p[b_] / (2 * s[b_]) + .5) * min(1, 2 * s[b_] / (TRIM[strip][3] / (4 if row is not None else 1)) if strip != 'plank' else 1)))
                D.append(np.r_[np.array(col) * (ao[0] if p[1] < 0 else ao[1]), 1])
    F = []
    C = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    for ax in range(3):
        o = [a for a in range(3) if a != ax]
        for sg in (1, -1):
            q = []
            for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1)): c = [0, 0, 0]; c[ax] = sg; c[o[0]] = i; c[o[1]] = j; q.append(idx[(ax, tuple(c))])
            F += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
    for a in range(3):                                                                   # edges parallel to axis a
        p, q = [x for x in range(3) if x != a]
        for i in (-1, 1):
            for j in (-1, 1):
                c0 = [0, 0, 0]; c0[a] = -1; c0[p] = i; c0[q] = j; c1 = list(c0); c1[a] = 1; A, B, C_, D_ = idx[(p, tuple(c0))], idx[(p, tuple(c1))], idx[(q, tuple(c1))], idx[(q, tuple(c0))]; F += [(A, B, C_), (A, C_, D_)]
    for c in C: F.append((idx[(0, c)], idx[(1, c)], idx[(2, c)]))
    V, N = np.array(V), np.array(N); FF = []
    for f in F:                                                                          # wind outward
        n = np.cross(V[f[1]] - V[f[0]], V[f[2]] - V[f[0]]); FF.append(f if n @ (N[f[0]] + N[f[1]] + N[f[2]]) > 0 else (f[0], f[2], f[1]))
    U = np.array(U); g.add(V @ R.T + np.array(pos), N @ R.T, uvs(strip, U[:, 0], U[:, 1], row), np.array(D), FF)


def cyl(g, p0, p1, r0, r1=None, n=10, strip='steel', col=W, caps=False, ends='ends'):
    p0, p1 = np.array(p0, float), np.array(p1, float); r1 = r0 if r1 is None else r1; d = p1 - p0; L = np.linalg.norm(d); T = d / L; X = norm(np.cross(T, [0.3, .1, 1] if abs(T[2]) < .9 else [1, 0, 0])); Y = np.cross(T, X); a = np.arange(n + 1) / n * 2 * np.pi
    o = X * np.cos(a)[:, None] + Y * np.sin(a)[:, None]; V = np.vstack([p0 + o * r0, p1 + o * r1]); v = 1 - np.abs(np.arange(n + 1) / n * 2 - 1); uv = np.vstack([uvs(strip, np.zeros(n + 1), v), uvs(strip, np.full(n + 1, L), v)]); D = np.r_[np.array(col), 1]
    i = np.arange(n); g.add(V, np.vstack([o, o]), uv, D, np.concatenate([np.stack([i, i + 1, i + n + 1], 1), np.stack([i + 1, i + n + 2, i + n + 1], 1)]))
    if caps:
        for P, nn, r in ((p0, -T, r0), (p1, T, r1)):
            V = np.vstack([P[None], P + o[:-1] * r]); u = np.vstack([[.5, .5], np.stack([.5 + .46 * np.cos(a[:-1]), .5 + .46 * np.sin(a[:-1])], 1)]); uv = np.stack([(u[:, 0] * 128) / 2048., (896 + u[:, 1] * 128) / H], 1) if ends == 'ends' else uvs(strip, u[:, 0] * .1, u[:, 1]); f = [(0, 1 + k, 1 + (k + 1) % n) for k in range(n)]; f = f if nn @ T > 0 else [(a_, c, b) for a_, b, c in f]; g.add(V, nn, uv, D, f)


def slab(g, quad, strip, um, vm, col=W, thick=None, u0=0):
    """Quad a,b,c,d (ccw from outside); U along ab in metres, V 0..1 along ad."""
    q = np.array(quad, float); n = norm(np.cross(q[1] - q[0], q[3] - q[0])); L = np.linalg.norm(q[1] - q[0]); g.add(q, n, uvs(strip, [u0, u0 + L * um, u0 + L * um, u0], [0, 0, vm, vm]), np.r_[np.array(col), 1], [(0, 1, 2), (0, 2, 3)])


def lap(g, side, s, half, y, h, off, strip, col, at):
    """One course of lap siding: tilted face plus the shadowed underside. side 'x' or 'z', s = +-1, half = half length along the wall."""
    lo, hi = off + .034, off + .006; row = int(rng.integers(0, 4)); u0 = rng.random() * 3
    P = (lambda a, yy, o: (at[0] + a * s, at[1] + yy, at[2] + s * o)) if side == 'z' else (lambda a, yy, o: (at[0] + s * o, at[1] + yy, at[2] - a * s))
    for q, v, c in (([P(-half, y, lo), P(half, y, lo), P(half, y + h, hi), P(-half, y + h, hi)], 1, col), ([P(-half, y, hi), P(half, y, hi), P(half, y, lo), P(-half, y, lo)], .2, tuple(x * .4 for x in col))):
        q = np.array(q, float); n = norm(np.cross(q[1] - q[0], q[3] - q[0])); g.add(q, n, uvs(strip, [u0, u0 + 2 * half, u0 + 2 * half, u0], [v, v, 0, 0], row), np.r_[np.array(col if v == 1 else c), 1], [(0, 1, 2), (0, 2, 3)])


FRESH, OLD, DARK = (.95, .9, .85), (1., 1., 1.), (.55, .5, .46)
RUST, CREAM, SPRUCE, CHAR = (.50, .16, .08), (.92, .88, .76), (.16, .25, .19), (.13, .12, .115)


def start_gate():
    """4.6 m wide timber portal with a slatted roll-in deck lip and stub rails."""
    g = Geo(); w = 2.45
    for s in (-1, 1):
        cyl(g, (s * w, -.8, 0), (s * w, 3.35, 0), .125, .11, 14, 'log', caps=True); cyl(g, (s * (w + .55), -.6, -.9), (s * w, 2.2, -.05), .07, .065, 10, 'log')
        cyl(g, (s * w, .75, 0), (s * (w + .05), .75, 3.0), .06, .055, 10, 'log', caps=True); cyl(g, (s * (w + .05), -.5, 2.8), (s * (w + .05), 1.0, 2.8), .08, .075, 10, 'log', caps=True); cyl(g, (s * w, .32, 0), (s * (w + .05), .32, 3.0), .045, .045, 8, 'log')
        for y in (2.62, 3.12): box(g, (.03, .09, .09), (s * w, y, .13), 'steel', (.5, .5, .5), rot('y', math.pi / 2))
    cyl(g, (-w - .45, 3.12, 0), (w + .45, 3.12, 0), .12, .11, 14, 'log', caps=True); cyl(g, (-w, 2.52, 0), (w, 2.52, 0), .055, .05, 10, 'log'); return g


def sign_post(h=1.75, w=1.1):
    """Two round posts and a backing board; the printed face is added at run time at z = +0.03."""
    g = Geo()
    for s in (-1, 1): cyl(g, (s * w * .40, -.5, -.05), (s * w * .40, h + .12, -.05), .055, .05, 10, 'log', caps=True)
    for i in range(2): box(g, (w, .2, .032), (0, h - .10 - i * .205, .012), 'fresh', (.8, .74, .66))
    return g


def feature_post():
    g = Geo(); box(g, (.09, 1.7, .05), (0, .55, -.03), 'fresh', (.75, .68, .6)); box(g, (.42, .42, .018), (0, 1.18, .01), 'paint', (.75, .72, .64), R=rot('z', 0)); return g


def trail_map():
    g = Geo()
    for s in (-1, 1): cyl(g, (s * 1.15, -.7, 0), (s * 1.15, 2.75, 0), .11, .10, 12, 'log', caps=True)
    for i in range(6): box(g, (2.25, .235, .04), (0, .98 + i * .24, 0), 'plank')
    for y in (.82, 2.36): box(g, (2.4, .10, .10), (0, y, .02), 'log')
    for s in (-1, 1):                                                                     # little gabled roof
        slab(g, [(-1.6, 2.66, s * .62), (1.6, 2.66, s * .62), (1.6, 3.02, 0), (-1.6, 3.02, 0)] if s > 0 else [(1.6, 2.66, -.62), (-1.6, 2.66, -.62), (-1.6, 3.02, 0), (1.6, 3.02, 0)], 'roof', 1, .5); slab(g, [(1.6, 2.64, s * .62), (-1.6, 2.64, s * .62), (-1.6, 3.0, 0), (1.6, 3.0, 0)] if s > 0 else [(-1.6, 2.64, -.62), (1.6, 2.64, -.62), (1.6, 3.0, 0), (-1.6, 3.0, 0)], 'plank', 1, 1, DARK)
        box(g, (.09, .09, 1.2), (s * 1.15, 2.68, 0), 'log')
    return g


def lift_tower():
    """12 m galvanised monotube: concrete plinth, ladder, crossarm with sheave trains. Cable height 11.6 at x = +-2.3."""
    g = Geo(); cyl(g, (0, -1.5, 0), (0, .55, 0), .75, .70, 16, 'paint', (.62, .61, .58), caps=True, ends=None); cyl(g, (0, .5, 0), (0, 11.4, 0), .34, .24, 16, 'steel', (.85, .88, .88)); cyl(g, (0, .5, 0), (0, .62, 0), .52, .52, 16, 'steel', caps=True, ends=None)
    box(g, (5.3, .28, .30), (0, 11.42, 0), 'steel', (.8, .83, .83)); box(g, (1.5, .5, .06), (0, 11.15, .16), 'steel', (.7, .72, .72))
    for x in (-.19, .19): cyl(g, (x, 1.8, -.42), (x, 11.6, -.36), .02, .02, 5, 'steel', (.9, .75, .3))
    for i in range(24): cyl(g, (-.19, 2.0 + i * .4, -.42 + i * .0024), (.19, 2.0 + i * .4, -.42 + i * .0024), .012, .012, 4, 'steel', (.9, .75, .3))
    for s in (-1, 1):
        x = s * 2.3; box(g, (.10, .16, 2.6), (x + s * .12, 11.55, 0), 'steel', (.42, .44, .44)); box(g, (.9, .05, 2.2), (s * 1.95, 11.95, 0), 'steel', (.6, .62, .62), bev=.004)
        for k in range(6): z = -1.15 + k * .46; cyl(g, (x - .05, 11.44, z), (x + .05, 11.44, z), .19, .19, 14, 'paint', (.10, .10, .11), caps=True, ends=None)
        for a in (-1, 1): cyl(g, (s * 1.5, 11.95, a * 1.05), (s * 1.5, 12.95, a * 1.05), .02, .02, 5, 'steel', (.9, .75, .3)); cyl(g, (s * 2.35, 11.95, a * 1.05), (s * 2.35, 12.95, a * 1.05), .02, .02, 5, 'steel', (.9, .75, .3))
        cyl(g, (s * 2.35, 12.95, -1.05), (s * 2.35, 12.95, 1.05), .02, .02, 5, 'steel', (.9, .75, .3))
    return g


def chair():
    """Quad chair hanging from a grip at the origin, facing +Z, with a bike hook tray on the back."""
    g = Geo(); S = (.70, .72, .74); box(g, (.12, .12, .42), (0, -.02, 0), 'steel', (.35, .36, .37)); cyl(g, (0, 0, .0), (0, -.9, -.38), .032, .032, 8, 'steel', S); cyl(g, (0, -.9, -.38), (0, -2.1, -.42), .032, .032, 8, 'steel', S)
    cyl(g, (-1.1, -2.1, -.42), (1.1, -2.1, -.42), .03, .03, 8, 'steel', S)
    for s in (-1, 1): cyl(g, (s * 1.1, -2.1, -.42), (s * 1.1, -3.0, -.30), .026, .026, 8, 'steel', S); cyl(g, (s * 1.1, -3.0, -.30), (s * 1.1, -3.05, .25), .026, .026, 8, 'steel', S); cyl(g, (s * 1.1, -2.72, -.33), (s * 1.1, -2.72, .22), .02, .02, 6, 'steel', S)
    box(g, (2.16, .07, .50), (0, -3.0, .0), 'paint', RUST, bev=.025); box(g, (2.16, .52, .06), (0, -2.66, -.33), 'paint', RUST, rot('x', -.12), bev=.025); cyl(g, (-1.0, -2.55, .30), (1.0, -2.55, .30), .02, .02, 6, 'steel', S)
    for x in (-.55, .0, .55): cyl(g, (x, -2.35, -.40), (x, -2.35, -.85), .015, .015, 5, 'steel', S); cyl(g, (x, -2.35, -.85), (x, -2.2, -.92), .015, .015, 5, 'steel', S)
    return g


def lift_station():
    """Drive terminal: low concrete pad, two legs, long clad hood, bullwheel, operator shack. Cable enters toward +Z."""
    g = Geo(); box(g, (6.4, .5, 9.), (0, .02, 0), 'paint', (.55, .54, .51), bev=.03, along=2)
    for z in (-2.4, 2.2): box(g, (.7, 4.0, .9), (0, 2.1, z), 'steel', (.62, .65, .65), bev=.05); box(g, (1.3, .12, 1.4), (0, .3, z), 'steel', (.5, .5, .5))
    prof = [(-1.9, 0), (-2.05, .55), (-1.75, 1.25), (-.9, 1.6), (.9, 1.6), (1.75, 1.25), (2.05, .55), (1.9, 0)]; z0, z1 = -4.4, 4.6; y = 4.05
    for i in range(len(prof) - 1):
        a, b = prof[i], prof[i + 1]; paint = SPRUCE if i in (0, 1, 5, 6) else CREAM; slab(g, [(a[0], y + a[1], z0), (a[0], y + a[1], z1), (b[0], y + b[1], z1), (b[0], y + b[1], z0)], 'roof' if i in (2, 3, 4) else 'paint', 1, 1, paint if i not in (2, 3, 4) else (.95, .95, .9))
    for z, f in ((z0, -1), (z1, 1)):
        V = np.array([(0, y + .8, z)] + [(x, y + h, z) for x, h in prof]); n = len(prof); g.add(V, (0, 0, f), uvs('paint', V[:, 0], (V[:, 1] - y) / 1.7), np.r_[np.array(SPRUCE), 1], [(0, i + 1, i + 2) if f < 0 else (0, i + 2, i + 1) for i in range(n - 1)] )
    slab(g, [(1.9, y, z0), (1.9, y, z1), (-1.9, y, z1), (-1.9, y, z0)], 'steel', 1, 1, (.4, .4, .4))
    cyl(g, (0, 3.55, -1.4), (0, 3.72, -1.4), 2.3, 2.3, 32, 'steel', (.5, .52, .52), caps=True, ends=None); cyl(g, (0, 3.45, -1.4), (0, 4.1, -1.4), .28, .28, 12, 'steel', (.8, .6, .2), caps=True, ends=None)
    house(g, 2.1, 2.4, 2.35, .7, (5.2, .1, -1.5), 'plank', base=.12); return g


def house(g, w, d, h, rise, at=(0, 0, 0), wall='plank', base=.5, eave=.35, roof='roof', col=W, roofcol=W, glass=None, wins=(), porch=False):
    """Gabled shell, ridge along Z. wins: (side, along, sill, width, height) with side in 'x+','x-','z+','z-'."""
    x0, y0, z0 = at; hw, hd = w / 2, d / 2; P = lambda x, y, z: (x0 + x, y0 + y, z0 + z)
    if base: box(g, (w + .1, base + .8, d + .1), P(0, base / 2 - .4, 0), 'paint', (.42, .40, .37), bev=.03, along=2)
    if wall == 'log':
        n = int(round(h / .27)); q = h / n
        for i in range(n):
            y = base + (i + .5) * q; e = .28
            for s in (-1, 1): cyl(g, P(-hw - e, y, s * hd), P(hw + e, y, s * hd), .142, .142, 9, 'log', col, caps=True); cyl(g, P(s * hw, y + q * .5 * (i < n - 1), -hd - e), P(s * hw, y + q * .5 * (i < n - 1), hd + e), .142, .142, 9, 'log', col, caps=True)
    else:
        n = int(round(h / .16)); q = h / n                                                 # lap siding
        for i in range(n):
            y = base + (i + .5) * q
            for s in (-1, 1): lap(g, 'z', s, hw, y - q / 2, q, hd, wall, col, at); lap(g, 'x', s, hd, y - q / 2, q, hw, wall, col, at)
        for sx in (-1, 1):
            for sz in (-1, 1): box(g, (.14, h + .05, .14), P(sx * hw, base + h / 2, sz * hd), 'log', col)
    m = max(3, int(rise / .16)); t = base + h                                              # gable cladding
    for i in range(m):
        f = (i + .5) / m; ww = w * (1 - f)
        for s in (-1, 1): lap(g, 'z', s, ww / 2 + .05, t + rise * i / m, rise / m, hd + (.05 if wall == 'log' else 0), 'plank' if wall == 'log' else wall, col, at)
    sl = math.atan2(rise, hw); Lr = math.hypot(hw, rise) + eave; ov = .55 + (1.6 if porch else 0)
    for s in (-1, 1):
        c, n_ = math.cos(sl), math.sin(sl); ridge = (0, t + rise + .10, 0); ex = s * c * Lr; ey = t + rise + .10 - n_ * Lr; za, zb = -hd - .55, hd + ov
        up = [P(ex, ey, za), P(ex, ey, zb), P(0, ridge[1], zb), P(0, ridge[1], za)]; q = up if s < 0 else [up[1], up[0], up[3], up[2]]; q = q[::1]
        slab(g, [q[1], q[0], q[3], q[2]] if np.cross(np.subtract(q[1], q[0]), np.subtract(q[3], q[0]))[1] < 0 else q, roof, 1, 1, roofcol); dn = [(p[0], p[1] - .09, p[2]) for p in up]; dn = dn if np.cross(np.subtract(dn[1], dn[0]), np.subtract(dn[3], dn[0]))[1] < 0 else [dn[1], dn[0], dn[3], dn[2]]; slab(g, dn, 'plank', 1, 1, DARK)
        for z in (za, zb): box(g, (Lr + .04, .20, .05), P(ex / 2, (ey + ridge[1]) / 2 - .06, z), 'log', col, rot('z', -s * sl), bev=.006)
        box(g, (.05, .16, zb - za), P(ex, ey - .06, (za + zb) / 2), 'log', col, bev=.006)
        k = int(d / 1.1)
        for i in range(k + 1): box(g, (Lr - .1, .13, .09), P(ex / 2, (ey + ridge[1]) / 2 - .16, -hd + d * i / k), 'log', col, rot('z', -s * sl), bev=.006)
    box(g, (.26, .05, za * -1 + zb), P(0, t + rise + .12, (za + zb) / 2), 'steel', (.5, .52, .5), bev=.01)
    if porch:
        zz = hd + ov - .35
        for sx in (-1, 0, 1): cyl(g, P(sx * (hw - .15), 0, zz), P(sx * (hw - .15), t + (rise if sx == 0 else .1) - .05, zz), .10, .10, 10, 'log', col)
        for i in range(int((ov + .2) / .145)): box(g, (w + .3, .045, .135), P(0, base - .06, hd + .1 + i * .145), 'plank', bev=.005)
        box(g, (w + .3, .22, .08), P(0, base - .2, hd + ov + .1), 'log')
        for s in (-1, 1): box(g, (.07, .07, ov - .3), P(s * (hw - .15), base + .92, hd + ov / 2), 'log'); box(g, (.05, .05, ov - .3), P(s * (hw - .15), base + .5, hd + ov / 2), 'log')
        for i in range(3): box(g, (1.5, .06, .28), P(0, base - .2 - i * .19, hd + ov + .25 + i * .28), 'plank')
    for (side, a, sill, ww, hh) in wins:
        s = 1 if side[1] == '+' else -1; off = .17 if wall == 'log' else .05; y = base + sill + hh / 2
        def part(size, p, strip, c, gg=g):
            if side[0] == 'z': box(gg, size, P(a * s + p[0] * s, y + p[1], s * (hd + off + p[2])), strip, c, bev=.004)
            else: box(gg, (size[2], size[1], size[0]), P(s * (hw + off + p[2]), y + p[1], a + p[0]), strip, c, bev=.004)
        tr = CREAM if wall != 'log' else (.30, .12, .07)
        part((ww + .2, .1, .07), (0, hh / 2 + .05, 0), 'paint', tr); part((ww + .28, .07, .12), (0, -hh / 2 - .035, .02), 'paint', tr)
        for q in (-1, 1): part((.1, hh, .07), (q * (ww / 2 + .05), 0, 0), 'paint', tr)
        if glass is not None:
            part((ww, hh, .01), (0, 0, -.015), 'paint', W, glass); part((.035, hh, .03), (0, 0, 0), 'paint', tr)
            if hh > .9: part((ww, .035, .03), (0, hh * .1, 0), 'paint', tr)
        else: part((ww, hh, .05), (0, 0, -.01), 'plank', col)


def door(g, x, z, y0, w=.95, h=2.05, col=RUST):
    for i in range(6): box(g, (w / 6 - .008, h, .05), (x + (i - 2.5) * w / 6, y0 + h / 2, z), 'plank', tuple(min(1, c * 1.6 + .1) for c in col), bev=.004)
    for s in (-1, 1): box(g, (.11, h + .1, .08), (x + s * (w / 2 + .055), y0 + h / 2, z), 'log')
    box(g, (w + .3, .12, .09), (x, y0 + h + .1, z), 'log'); cyl(g, (x + w * .36, y0 + 1.0, z + .03), (x + w * .36, y0 + 1.0, z + .11), .025, .025, 8, 'steel', caps=True, ends=None)


def chimney(g, x, z, y0, y1, r=.42):
    n = int((y1 - y0) / .22); q = np.random.default_rng(9)
    for i in range(n):
        for k in range(2): j = q.uniform(-.03, .03, 2); c = q.uniform(.28, .5); box(g, (r * (1.05 if k == i % 2 else .95) + j[0], .215, r * 1.5), (x + (k - .5) * r + j[1] * .3, y0 + (i + .5) * .22, z), 'paint', (c, c * .96, c * .9), bev=.025)
    box(g, (r * 2.5, .10, r * 1.9), (x, y0 + n * .22 + .04, z), 'paint', (.45, .44, .42), bev=.02)


def cabin_a():                                                                            # log cabin with a deep porch
    g, gl = Geo(), Geo(); house(g, 6.4, 7.6, 2.6, 2.1, wall='log', porch=True, glass=gl, wins=[('x+', -1.8, .85, 1.3, 1.15), ('x+', 1.6, .85, 1.3, 1.15), ('x-', 0, .85, 1.5, 1.15), ('z+', 1.9, .75, 1.2, 1.25), ('z-', 0, .9, 1.4, 1.1), ('z+', 0, 2.95, 1.1, .9)])
    door(g, -.9, 3.95, .5); chimney(g, -3.55, -1.4, -.3, 5.9); return g, gl


def cabin_b():                                                                            # board-sided chalet, painted
    g, gl = Geo(), Geo(); c = (.62, .55, .47); house(g, 5.6, 6.8, 3.1, 2.5, wall='plank', col=c, roofcol=(.75, .45, .36), porch=True, glass=gl, wins=[('x+', -1.6, .9, 1.1, 1.3), ('x+', 1.4, .9, 1.1, 1.3), ('x-', -1.2, .9, 1.1, 1.3), ('x-', 1.6, .9, 1.1, 1.3), ('z+', 1.5, .8, 1.2, 1.4), ('z+', 0, 3.4, 1.5, 1.2), ('z-', 0, 1., 1.4, 1.3)])
    door(g, -1.1, 3.47, .5, col=SPRUCE); cyl(g, (1.4, 4.2, -1.5), (1.4, 6.8, -1.5), .13, .13, 12, 'steel', (.4, .4, .4)); cyl(g, (1.4, 6.8, -1.5), (1.4, 6.95, -1.5), .24, .10, 12, 'steel', (.4, .4, .4)); return g, gl


def lodge():                                                                             # village lodge: big gable, glass front, wing, deck
    g, gl = Geo(), Geo()
    W3 = [('z+', x, y, 1.35, 1.5) for x in (-2.6, -1.0, 1.0, 2.6) for y in (.5,)] + [('z+', x, 2.55, 1.35, 1.7) for x in (-1.0, 1.0)] + [('z+', x, 2.55, 1.35, 1.1) for x in (-2.6, 2.6)] + [('z+', x, 4.6, 1.3, 1.1) for x in (-.8, .8)] + [('x+', z, .9, 1.4, 1.3) for z in (-3.6, -1.2, 1.2, 3.6)] + [('x-', z, .9, 1.4, 1.3) for z in (2.8,)] + [('x+', z, 2.7, 1.2, .9) for z in (-2.4, 0., 2.4)]
    house(g, 9.0, 11., 3.9, 3.6, wall='log', glass=gl, porch=False, wins=W3, eave=.8); house(g, 6.0, 8.0, 2.6, 1.9, (-7.2, 0, -1.2), 'plank', col=(.6, .52, .44), glass=gl, wins=[('z+', -1.5, .8, 1.4, 1.3), ('z+', 1.2, .8, 1.4, 1.3), ('x-', -1.8, .8, 1.3, 1.2), ('x-', 1.8, .8, 1.3, 1.2)])
    door(g, 0, 5.78, .5, 1.1, 2.1); chimney(g, 4.95, -2.2, -.3, 9.2, .55)
    for i in range(26): box(g, (12.5, .05, .14), (-1.4, .46, 5.75 + i * .148), 'plank', bev=.005)
    for x in np.linspace(-7.5, 4.7, 7): cyl(g, (x, -.6, 9.45), (x, 1.45, 9.45), .07, .065, 9, 'log', caps=True)
    for y in (1.35, .95, .72): box(g, (12.4, .07 if y > 1 else .04, .07), (-1.4, y, 9.45), 'log')
    for k in range(3):                                                                    # picnic tables
        x = -5.6 + k * 3.0; box(g, (1.7, .05, .75), (x, 1.22, 7.9), 'plank', FRESH)
        for s in (-1, 1): box(g, (1.7, .05, .26), (x, .93, 7.9 + s * .68), 'plank', FRESH); box(g, (.08, .78, .08), (x + s * .6, .84, 7.9), 'log')
    return g, gl


def hut():                                                                               # patrol hut: board and shingle, radio mast
    g, gl = Geo(), Geo(); house(g, 4.6, 5.4, 2.5, 1.7, wall='plank', col=(.46, .30, .22), porch=True, glass=gl, wins=[('x+', 0, .8, 1.5, 1.2), ('x-', -.9, .8, 1.1, 1.2), ('x-', 1.1, .8, 1.1, 1.2), ('z+', 1.2, .8, 1.1, 1.2)])
    door(g, -.7, 2.77, .5, col=SPRUCE); cyl(g, (-1.9, 0, -2.9), (-1.9, 8.2, -2.9), .045, .03, 8, 'steel'); cyl(g, (-2.35, 7.2, -2.9), (-1.45, 7.2, -2.9), .014, .014, 5, 'steel'); cyl(g, (-2.2, 7.7, -2.9), (-1.6, 7.7, -2.9), .014, .014, 5, 'steel'); return g, gl


def fence():                                                                             # 3 m split-rail bay, post at x = 0
    g = Geo(); cyl(g, (0, -.6, 0), (0, 1.15, 0), .075, .07, 9, 'log', (.8, .78, .75), caps=True)
    for y, d in ((.95, .04), (.55, -.03)): cyl(g, (-.08, y, .07), (3.08, y + d, .07), .052, .046, 8, 'log', (.85, .83, .8), caps=True)
    return g


def bike_rack():
    g = Geo()
    for s in (-1, 1): box(g, (.12, .95, .12), (s * 1.6, .45, 0), 'log'); box(g, (.12, .10, .9), (s * 1.6, .05, 0), 'log')
    cyl(g, (-1.85, .92, 0), (1.85, .92, 0), .055, .055, 10, 'log', caps=True)
    for i in range(6): x = -1.25 + i * .5; cyl(g, (x, .92, 0), (x, .30, .34), .016, .016, 6, 'steel'); cyl(g, (x, .30, .34), (x, .06, .1), .016, .016, 6, 'steel')
    return g


def bench():
    g = Geo()
    for s in (-1, 1): cyl(g, (s * .65, 0, -.18), (s * .65, 0, .20), .19, .19, 12, 'log', caps=True)
    for i in range(2): box(g, (1.9, .06, .19), (0, .22 + .0, -.09 + i * .2), 'fresh', (.8, .75, .66), bev=.012)
    return g


def plank():
    g = Geo(); box(g, (1, .045, .19), (0, -.0225, 0), 'plank', bev=.006, row=1); return g      # stretched across the deck at run time


def beam():
    g = Geo(); box(g, (.12, .16, 1), (0, -.08, 0), 'log', bev=.012); return g


def post():
    g = Geo(); cyl(g, (0, -1, 0), (0, 0, 0), .075, .07, 9, 'log', caps=True); return g


def arch():
    """Finish arch: steel truss legs and header; banner face is printed at run time (6.2 x 0.9 m at y 4.0)."""
    g = Geo()
    for s in (-1, 1):
        for dx in (-.16, .16):
            for dz in (-.16, .16): cyl(g, (s * 3.3 + dx, -.3, dz), (s * 3.3 + dx, 4.7, dz), .03, .03, 6, 'steel')
        for i in range(10): y = .1 + i * .46; k = 1 if i % 2 else -1; cyl(g, (s * 3.3 - .16 * k, y, .16), (s * 3.3 + .16 * k, y + .46, .16), .014, .014, 5, 'steel'); cyl(g, (s * 3.3 - .16 * k, y, -.16), (s * 3.3 + .16 * k, y + .46, -.16), .014, .014, 5, 'steel')
        box(g, (.8, .08, .8), (s * 3.3, .02, 0), 'steel', (.5, .5, .5))
    for y in (3.45, 4.6): cyl(g, (-3.3, y, 0), (3.3, y, 0), .035, .035, 8, 'steel')
    return g


def build_structures():
    wipe(); rep = {}
    for n, f in dict(start_gate=start_gate, sign=sign_post, feature=feature_post, trail_map=trail_map, lift_tower=lift_tower, chair=chair, lift_station=lift_station, cabin_a=cabin_a, cabin_b=cabin_b, lodge=lodge, hut=hut, fence=fence, bike_rack=bike_rack, bench=bench, plank=plank, beam=beam, post=post, arch=arch).items():
        r = f(); r = r if isinstance(r, tuple) else (r,)
        for g, s in zip(r, ('', '_glass')): g.object(n + s); rep[n + s] = g.tris
    print(rep); export('env_structures.glb')
