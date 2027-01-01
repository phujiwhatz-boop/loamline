#!/usr/bin/env python3
"""Environment geometry -> assets/env_trees.glb, env_plants.glb, env_structures.glb  (textures come from tools/build_env_tex.py).

Usage: python3 tools/build_env.py [trees|plants|structures ...]

GLBs hold geometry only; src/env/environment.js owns the materials. Shapes are authored Y-up in metres (game space) and
converted when the Blender mesh is made. Per-vertex data travels as COLOR_0 (renamed aData on load):
   r ambient occlusion | g flex (m of flutter at full wind) | b random phase | a moss affinity
Naming: <type>_0 near LOD, <type>_1 mid LOD, <type>_s shadow proxy.
"""
import bpy, os, sys, math
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rng = np.random.default_rng(1)
norm = lambda v: v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)
lerp = lambda a, b, t: a + (b - a) * t
def sstep(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)


# ------------------------------------------------------------------ mesh accumulator
class Geo:
    def __init__(s): s.v, s.n, s.uv, s.d, s.f, s.k = [], [], [], [], [], 0

    def add(s, V, N, UV, D, F):
        V = np.asarray(V, float); m = len(V)
        D = np.broadcast_to(D, (m, 4)).astype(float).copy(); D[:, 2] = np.where((D[:, 2] > 1) | (D[:, 2] < 0), D[:, 2] % 1, D[:, 2])   # phases wrap; paint tints (<= 1) must survive
        s.v.append(V); s.n.append(np.broadcast_to(N, (m, 3)).astype(float)); s.uv.append(np.asarray(UV, float))
        s.d.append(D); s.f.append(np.asarray(F, int) + s.k); s.k += m

    def grid(s, V, N, UV, D, rows, cols):
        i = np.arange((rows - 1) * cols).reshape(rows - 1, cols)[:, :-1].ravel()
        s.add(V, N, UV, D, np.concatenate([np.stack([i, i + cols, i + 1], 1), np.stack([i + 1, i + cols, i + cols + 1], 1)]))

    @property
    def tris(s): return sum(len(f) for f in s.f)

    def object(s, name):
        V, N, UV, D, F = (np.concatenate(x) for x in (s.v, s.n, s.uv, s.d, s.f))
        B = lambda a: np.stack([a[:, 0], -a[:, 2], a[:, 1]], 1)                         # game Y-up -> Blender Z-up
        me = bpy.data.meshes.new(name); me.from_pydata(B(V).tolist(), [], F.tolist())
        me.polygons.foreach_set('use_smooth', np.ones(len(F), bool))
        loops = np.zeros(len(me.loops), int); me.loops.foreach_get('vertex_index', loops)
        uv = me.uv_layers.new(name='UVMap'); uv.data.foreach_set('uv', np.stack([UV[loops, 0], 1 - UV[loops, 1]], 1).ravel())
        ca = me.color_attributes.new('Data', 'FLOAT_COLOR', 'POINT'); ca.data.foreach_set('color', D.astype(np.float32).ravel()); me.color_attributes.active_color = ca
        me.normals_split_custom_set_from_vertices(norm(B(N)).tolist())
        ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob); return ob


def wipe(): bpy.ops.wm.read_factory_settings(use_empty=True)


def export(fn):
    p = os.path.join(ROOT, 'assets', fn)
    bpy.ops.export_scene.gltf(filepath=p, export_format='GLB', export_yup=True, export_materials='NONE', export_vertex_color='ACTIVE', export_all_vertex_colors=False,
                              export_normals=True, export_tangents=False, export_animations=False, export_apply=False)
    print(fn, os.path.getsize(p) // 1024, 'KB')


# ------------------------------------------------------------------ tree atlas cells: x, y, w, h (pixels of 2048, top-left origin)
A = 2048.
CELL = dict(fir=(0, 0, 1024, 512), hem=(1024, 0, 1024, 512), curtain=(0, 512, 1024, 512), cedar=(1024, 512, 1024, 512), larch=(0, 1024, 512, 512),
            alder=(512, 1024, 512, 512), maple=(1024, 1024, 512, 512), dead=(1536, 1024, 512, 512))
BARK = dict(fir=(1536, 336), grey=(1872, 176)); DISC = (1980, 1455, 52)               # centre x,y and radius of the cut-end disc
CROP = dict(fir=.13, hem=.11, cedar=.04, larch=.02, alder=.12, maple=.06, dead=.05)   # blank rows trimmed off card edges


def cuv(cell, u, v, crop=0.):
    x, y, w, h = CELL[cell]; v = crop + np.asarray(v) * (1 - 2 * crop); return np.stack([(x + np.asarray(u) * w) / A, (y + np.asarray(v) * h) / A], -1)


def tube(g, path, radii, sides, bark='fir', wraps=1, along=6., d=(1, 0, 0, 0), lobes=None, cap=None, ao=None, flex=None, vshift=0.):
    """Bark-skinned tube. path (n,3). U runs along the trunk and tiles; V wraps `wraps` times with duplicated seams."""
    path = np.asarray(path, float); n = len(path); T = norm(np.gradient(path, axis=0)); ref = np.array([1., 0, 0]) if abs(T[0, 0]) < .8 else np.array([0, 0, 1.])
    X = norm(np.cross(T, ref)); Y = np.cross(T, X); y0, bh = BARK[bark]
    cols = []                                                                          # (angle, v) incl. seam duplicates per wrap
    per = sides // wraps
    for w in range(wraps):
        for i in range(per + 1): cols.append(((w * per + i) / (per * wraps) * 2 * np.pi, i / per))
    cols = np.array(cols); c = len(cols); L = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))])
    a = cols[:, 0]; dirs = X[:, None] * np.cos(a)[None, :, None] + Y[:, None] * np.sin(a)[None, :, None]
    R = np.asarray(radii, float)[:, None] * np.ones(c); R = R * lobes(L, a) if lobes else R
    V = path[:, None] + dirs * R[..., None]; dr = np.gradient(R, axis=0) / np.maximum(np.gradient(L)[:, None], 1e-4)
    N = norm(dirs - T[:, None] * np.clip(dr, -1.5, 1.5)[..., None])
    pad = 4; uv = np.stack([np.repeat(((L / along + vshift))[:, None], c, 1), np.repeat(((y0 + pad + cols[:, 1] * (bh - 2 * pad)) / A)[None], n, 0)], -1)
    D = np.ones((n, c, 4)) * np.asarray(d, float)
    if ao is not None: D[..., 0] = np.asarray(ao)[:, None]
    if flex is not None: D[..., 1] = np.asarray(flex)[:, None]
    # cols contain duplicated seam pairs; skip the zero-width strip between wraps
    f = []
    for r in range(n - 1):
        for i in range(c - 1):
            if (i + 1) % (per + 1) == 0: continue
            q = r * c + i; f += [(q, q + 1, q + c), (q + 1, q + c + 1, q + c)]
    g.add(V.reshape(-1, 3), N.reshape(-1, 3), uv.reshape(-1, 2), D.reshape(-1, 4), f)
    for end in (cap or ()):                                                            # flat cut ends using the ring disc
        k = 0 if end == 0 else n - 1; nn = -T[k] if end == 0 else T[k]; m = min(sides, 14); aa = np.arange(m) / m * 2 * np.pi
        rr = np.interp(aa, a, R[k]); P = path[k] + (X[k] * np.cos(aa)[:, None] + Y[k] * np.sin(aa)[:, None]) * rr[:, None]; P = np.vstack([path[k][None], P])
        u = np.stack([DISC[0] + np.r_[0, np.cos(aa)] * DISC[2], DISC[1] + np.r_[0, np.sin(aa)] * DISC[2]], 1) / A
        ff = [(0, 1 + i, 1 + (i + 1) % m) if end else (0, 1 + (i + 1) % m, 1 + i) for i in range(m)]; g.add(P, nn, u, (.9, 0, 0, d[3] * .5), ff)


def ribbon(g, P, S, half, cell, ny, ao, flex, phase, segs, fold=.35, crop=None, flip=False, u0=0., u1=1.):
    """Bough card along curve P (k+1,3): three columns, edges folded down so the spray has a body from every angle."""
    n = len(P); crop = CROP.get(cell, 0.) if crop is None else crop; h = np.asarray(half)[:, None]
    dn = np.array([0, -1., 0]); lft = P + S * h * math.cos(fold) + dn * h * math.sin(fold); rgt = P - S * h * math.cos(fold) + dn * h * math.sin(fold)
    V = np.stack([lft, P, rgt], 1); u = np.linspace(u0, u1, n); vv = np.array([1., .5, 0.]) if flip else np.array([0., .5, 1.])
    uv = np.stack([cuv(cell, u, np.full(n, q), crop) for q in vv], 1)
    N = np.stack([norm(ny + S * .45), ny, norm(ny - S * .45)], 1)
    D = np.zeros((n, 3, 4)); D[..., 0] = np.clip(np.stack([ao * 1.0, ao * .92, ao * 1.0], 1), 0, 1); D[..., 1] = np.asarray(flex)[:, None]; D[..., 2] = phase
    g.grid(V.reshape(-1, 3), N.reshape(-1, 3), uv.reshape(-1, 2), D.reshape(-1, 4), n, 3)


# ------------------------------------------------------------------ conifers
def bough_curve(p0, az, L, pitch, droop, tip, n, sweep=0.):
    """Heading angle starts at pitch, sags by `droop`, then the outer third curls by `tip` (up for fir, down for hemlock)."""
    k = 12; s = (np.arange(k) + .5) / k; th = pitch - droop * s ** .8 + tip * np.clip((s - .55) / .45, 0, 1) ** 1.5; a = az + sweep * s
    d = np.stack([np.cos(th) * np.cos(a), np.sin(th), np.cos(th) * np.sin(a)], 1) * L / k; q = np.vstack([p0, p0 + np.cumsum(d, 0)]); x = np.linspace(0, k, n + 1)
    return np.stack([np.interp(x, np.arange(k + 1), q[:, i]) for i in range(3)], 1)


CON = {
    # H height, cb crown base fraction, R max crown radius, step whorl spacing, k boughs per whorl, pitch at base/top of crown, droop, tip
    'firA':   dict(H=30, cb=.10, R=4.7, step=.68, k=5, pitch=(-.10, .75), droop=.42, tip=.55, cell='fir', bark='fir', r0=.46, prof=.80, wide=1.55, curtain=1., dead=8, seed=1),
    'firB':   dict(H=36, cb=.36, R=4.5, step=.74, k=5, pitch=(-.16, .70), droop=.55, tip=.5, cell='fir', bark='fir', r0=.52, prof=.70, wide=1.6, curtain=1., dead=26, seed=2, gaps=.16),
    'hemlock': dict(H=27, cb=.14, R=4.3, step=.60, k=5, pitch=(.12, .62), droop=.95, tip=-.45, cell='hem', bark='fir', r0=.38, prof=.88, wide=1.7, curtain=.8, dead=8, seed=3, nod=.7),
    'cedar':  dict(H=25, cb=.07, R=4.1, step=.60, k=5, pitch=(-.28, .55), droop=.50, tip=.95, cell='cedar', bark='fir', r0=.56, prof=.95, wide=1.25, curtain=0., dead=5, seed=4, flare=1.1, taper=1.0),
    'subalpine': dict(H=17, cb=.02, R=1.9, step=.46, k=6, pitch=(-.42, .35), droop=.40, tip=.25, cell='fir', bark='grey', r0=.23, prof=.62, wide=1.8, curtain=1.2, dead=0, seed=5),
    'larch':  dict(H=24, cb=.20, R=3.3, step=.66, k=5, pitch=(.10, .7), droop=.45, tip=.35, cell='larch', bark='fir', r0=.36, prof=.80, wide=1.0, curtain=0., dead=8, seed=6),
    'sapling': dict(H=4.2, cb=.03, R=1.15, step=.24, k=5, pitch=(.05, .9), droop=.55, tip=.2, cell='hem', bark='grey', r0=.05, prof=.9, wide=1.7, curtain=0., dead=0, seed=7, nod=.3),
}


def conifer(name, lod):
    c = CON[name]; r = np.random.default_rng(c['seed']); g = Geo(); H, R = c['H'], c['R']; hb = H * c['cb']; small = H < 8
    lean = r.normal(0, .012, 2) * H; nod = c.get('nod', 0)
    def axis(y): t = np.clip(np.asarray(y) / H, 0, 1); return np.stack([lean[0] * t ** 1.6 + nod * np.clip((t - .93) / .07, 0, 1) ** 2, y - .5 * nod * np.clip((t - .95) / .05, 0, 1) ** 2, lean[1] * t ** 1.6], -1)
    rad = lambda y: c['r0'] * np.clip(1 - np.asarray(y) / H, .0, 1) ** c.get('taper', 1.12) * .97 + .012
    # ---- trunk
    if lod == 0: ys = np.r_[-.7, 0, .25, .7, 1.5, 3, np.linspace(5, H * .999, 8)] if not small else np.r_[-.3, 0, np.linspace(.6, H, 4)]
    elif lod == 1: ys = np.r_[-.7, .4, 2, H * .35, H * .7, H * .99] if not small else np.r_[-.3, H * .5, H]
    else: ys = np.r_[0, H * .5, H]
    sides = {0: 12, 1: 6, 2: 3}[lod] if not small else 3 if lod else 5; fl = c.get('flare', .55)
    ph = r.random() * 6; lob = (lambda L, a: 1 + fl * np.exp(-np.maximum(ys, 0) / .55)[:, None] * (.55 + .45 * np.sin(a * 5 + ph) * np.sin(a * 2 + ph * 2))[None]) if not small else None
    tube(g, axis(ys), rad(np.maximum(ys, 0)), sides, c['bark'], wraps=2 if lod == 0 and not small else 1, ao=.45 + .5 * np.clip((hb - ys) / H + .3, 0, 1), lobes=lob, d=(1, 0, 0, .8 if not small else 0), vshift=r.random())
    # ---- boughs: the same random list for every LOD; coarser LODs keep fewer and widen them
    y = hb; list_ = []; az0 = r.random() * 6.28; w = 0
    while y < H - .25:
        t = (y - hb) / (H - hb); prof = max(1 - t, .0) ** c['prof'] * lerp(.62, 1, sstep(0, .16, t)); k = c['k'] if t < .85 else max(3, c['k'] - 1); az0 += 2.4 + r.normal(0, .3)
        for i in range(k + (0 if small else 3)):
            e = r.random(8); fill = i >= k; e[3] = r.random() if fill else e[3]; keep = e[0] > c.get('gaps', .06) * (1.6 - t)
            side = 1 + .16 * math.sin(az0 * 0 + i / k * 6.283 + y * .35 + c['seed'])                 # crowns lean toward their light
            L = R * prof * (lerp(.60, 1.16, e[1] ** .8) * side if not fill else lerp(.28, .55, e[1])) + .30 * (1 - t) + (.16 if not small else .10)
            list_.append((w, i, y + (e[2] - .5) * c['step'] * 1.6, az0 + i / k * 6.283 + (e[3] - .5) * (.9 if not fill else 6), L, t, e, keep))
        y += c['step'] * lerp(1.12, .62, t); w += 1
    every = {0: 1, 1: 3.0 if not small else 2, 2: 5.2 if not small else 5}[lod]; wd = {0: 1, 1: 1.75, 2: 2.3}[lod]; acc = 0.
    for (w, i, y, az, L, t, e, keep) in list_:
        if not keep: continue
        acc += 1
        if acc < every: continue
        acc -= every
        base = axis(np.array([y]))[0]; pitch = lerp(*c['pitch'], t ** 1.3) + (e[4] - .5) * .28; droop = c['droop'] * lerp(1.1, .6, t) * (.75 + .5 * e[5])
        n = {0: 3 if L > 1.4 else 2, 1: 2, 2: 1}[lod]; P = bough_curve(base, az, L * (1 if lod == 0 else 1.04), pitch, droop, c['tip'] * (.6 + .8 * e[6]), n, sweep=(e[7] - .5) * .5)
        out = np.array([math.cos(az), 0, math.sin(az)]); S = np.array([-math.sin(az), 0, math.cos(az)]); s = np.linspace(0, 1, n + 1)
        roll = (e[4] - .5) * .8; S = norm(S * math.cos(roll) + np.array([0, 1., 0]) * math.sin(roll))
        Rh = R * max(1 - t, .04) ** c['prof'] + .4; rr = np.hypot(P[:, 0] - base[0], P[:, 2] - base[2]) / Rh
        ny = norm(out * lerp(.25, .95, np.clip(rr, 0, 1))[:, None] + np.array([0, 1., 0]) * lerp(.95, .55, np.clip(rr, 0, 1))[:, None])
        ao = np.clip(lerp(.22, 1.0, np.clip(rr * 1.05, 0, 1) ** 1.15) * lerp(.78, 1.05, t), 0, 1); flex = s ** 1.4 * L * .028; ph = e[3]
        asp = CELL[c['cell']][3] / CELL[c['cell']][2] * (1 - 2 * CROP[c['cell']]); half = np.full(n + 1, L * asp * .5 * c['wide'] * wd)
        if L < 1.2: half = half * 1.25
        ribbon(g, P, S, half, c['cell'], ny, ao, flex, ph, n, fold=.70 if lod < 2 else .35, flip=e[0] > .55)
        if lod == 0 and L > 1.9 and not small:                                                 # side boughs break up the ribbon silhouette
            for sd in (1, -1):
                f = .30 + .22 * e[(1 if sd > 0 else 4)]; q = np.array([np.interp(f * n, np.arange(n + 1), P[:, j]) for j in range(3)]); l2 = L * lerp(.42, .6, e[5 if sd > 0 else 6]); a2 = az + sd * (.72 + .3 * e[2])
                Q = bough_curve(q, a2, l2, pitch - droop * .5, droop * .7, c['tip'] * .5, 1, 0); S2 = np.array([-math.sin(a2), 0, math.cos(a2)]); r2 = np.hypot(Q[:, 0] - base[0], Q[:, 2] - base[2]) / Rh
                ny2 = norm(out * .7 + np.array([math.cos(a2), 0, math.sin(a2)]) * .3 + np.array([0, .65, 0])); a_ = np.clip(lerp(.2, .95, np.clip(r2, 0, 1)) * lerp(.78, 1.05, t), 0, 1)
                ribbon(g, Q, S2, np.full(2, l2 * asp * .5 * c['wide'] * 1.1), c['cell'], np.stack([ny2, ny2]), a_, np.linspace(.3, 1, 2) * l2 * .03, ph + .3 * sd, 1, fold=.62, flip=e[1] > .5)
        cu = c['curtain']
        if cu and L > 1.2 and ((lod == 0) or (lod == 1 and w % 2 == 0)):                          # hanging branchlets under the axis
            dep = L * .40 * cu * lerp(1.1, .7, t); m = n + 1; low = P - np.array([0, 1., 0]) * dep * np.linspace(1., .55, m)[:, None] + S * (e[6] - .5) * dep * .6
            V = np.concatenate([P + [0, .02, 0], low]); u = np.linspace(.0, 1, m); uv = np.concatenate([cuv('curtain', u, np.full(m, .03)), cuv('curtain', u, np.full(m, .96))])
            N = np.concatenate([ny, norm(ny + np.array([0, -.35, 0]))]); D = np.zeros((2 * m, 4)); D[:, 0] = np.r_[ao * .8, ao * .72]; D[:, 1] = np.r_[flex, flex * 1.6 + .01]; D[:, 2] = ph
            g.grid(V, N, uv, D, 2, m)
    # ---- leader and dead lower branches
    if lod < 2:
        top = axis(np.array([H * .985 if not small else H * .9]))[0]; l = 2.0 if not small else .7
        for q in range(2 if lod == 0 else 1):
            a = q * 1.57 + .4; S = np.array([math.cos(a), 0, math.sin(a)]); P = np.stack([top - [0, l * .55, 0], top + [nod * .22, l * .45, 0]]); ribbon(g, P, S, np.full(2, l * .17), c['cell'], np.tile([[S[2] * .5, .8, S[0] * .5]], (2, 1)), np.array([.8, 1]), np.array([.0, .03]), .5, 1, fold=.0)
        for q in range(c['dead'] if lod == 0 else c['dead'] // 4):
            y = r.uniform(min(2.2, hb * .5), max(hb * 1.12, 3.5)); a = r.random() * 6.28; l = r.uniform(.7, 1.9) * (1 if lod == 0 else 1.3); o = np.array([math.cos(a), r.uniform(-.35, .1), math.sin(a)]); up = np.array([0, 1., 0]) * l * .5
            p = axis(np.array([y]))[0] + o * rad(y) * .7; V = np.stack([p + up, p - up, p + o * l + up, p + o * l - up]); g.grid(V, norm(o + [0, .5, 0]), np.concatenate([cuv('dead', [0, 0], [.08, .70]), cuv('dead', [1, 1], [.08, .70])]), np.array([[.6, 0, a, 0]] * 2 + [[.75, .02, a, 0]] * 2), 2, 2)
    return g


# ------------------------------------------------------------------ broadleaf, snag, logs
def leafcards(g, r, centre, rad3, count, size, cell, crown_c, crown_r, lod):
    """Leaf sprays oriented loosely outward from a blob, shaded as one soft volume."""
    for _ in range(count):
        d = norm(r.normal(0, 1, 3)); p = centre + d * rad3 * r.uniform(.35, 1.) ** .6; o = norm(d * [1, .35, 1] + r.normal(0, .45, 3) + [0, -.12, 0]); up = norm(r.normal(0, .5, 3) + [0, 1, 0]); S = norm(np.cross(o, up)); l = size * r.uniform(.75, 1.2)
        s = np.linspace(0, 1, 3 if lod == 0 else 2); P = p + o * l * (s[:, None] - .35) - np.array([0, 1., 0]) * (s[:, None] ** 2) * l * .28; q = (P - crown_c) / crown_r; rr = np.linalg.norm(q, axis=1); ny = norm(norm(q) * .9 + [0, .45, 0])
        ao = np.clip(lerp(.3, 1., np.clip(rr, 0, 1) ** 1.4) * lerp(.72, 1, np.clip(q[:, 1] * .5 + .5, 0, 1)), 0, 1); ribbon(g, P, S, np.full(len(s), l * .5), cell, ny, ao, .02 + s * .05, r.random(), len(s) - 1, fold=.25, flip=r.random() > .5)


def broadleaf(kind, lod):
    r = np.random.default_rng(31 if kind == 'alder' else 41); g = Geo(); s_ = {0: 7, 1: 4, 2: 3}[lod]
    if kind == 'alder':                                                                        # red alder: slim pale trunk, airy ovoid crown
        H = 15.; cc = np.array([0, 10., 0]); cr = np.array([2.9, 5.2, 2.9]); ys = np.r_[-.5, 0, .5, 3, 6, 10, 13] if lod == 0 else np.r_[-.5, 3, 8, 13]
        ax = lambda y: np.stack([.35 * np.sin(np.asarray(y) * .3), y, .25 * np.sin(np.asarray(y) * .23 + 1)], -1); tube(g, ax(ys), .17 * np.clip(1 - ys / 15, .1, 1.05) + .10 * np.exp(-np.maximum(ys, 0) * 2.5), s_, 'grey', d=(.8, 0, 0, .5)); blobs = []
        for i in range(17):
            y = lerp(4.6, 13., (i / 16) ** .9); a = i * 2.4 + r.normal(0, .3); l = 2.6 * math.sin(math.pi * (.18 + .72 * i / 16)) * r.uniform(.75, 1.1) + .3; b = ax(np.array([y]))[0]; e = b + np.array([math.cos(a) * l, l * .75, math.sin(a) * l])
            if lod < 2: tube(g, np.stack([b, (b + e) / 2 + [0, -.08 * l, 0], e]), [.055, .035, .012], 4 if lod == 0 else 3, 'grey', d=(.6, .01, a, 0))
            blobs.append((lerp(b, e, .72), l))
        for (b, l) in blobs: leafcards(g, r, b, np.array([.95, .75, .95]) * (.5 + l * .33), {0: 15, 1: 5, 2: 2}[lod], {0: 1.1, 1: 1.85, 2: 2.6}[lod], 'alder', cc, cr, lod)
    else:                                                                                      # vine maple: several arching stems, tiers of leaves
        cc = np.array([0, 1.8, 0]); cr = np.array([3., 2.9, 3.]); blobs = []
        for i in range(6):
            a = i / 6 * 6.28 + r.normal(0, .3); l = r.uniform(1.6, 2.7); h = r.uniform(2.8, 4.6); o = np.array([math.cos(a), 0, math.sin(a)]); s = np.linspace(0, 1, 5 if lod == 0 else 3)[:, None]; P = o * l * s ** 1.5 + np.array([0, 1., 0]) * (h * np.sin(s * 1.75) / math.sin(1.55)) + [0, -.2, 0]
            if lod < 2: tube(g, P, np.linspace(.055, .014, len(P)), 5 if lod == 0 else 3, 'grey', d=(.55, .005, a, .6))
            for t in (.5, .68, .85, 1.): blobs.append((np.array([np.interp(t, s[:, 0], P[:, j]) for j in range(3)]) + r.normal(0, .25, 3) * [1, .3, 1], .75))
        for (b, l) in blobs: leafcards(g, r, b, np.array([1., .32, 1.]) * l, {0: 10, 1: 3, 2: 1}[lod], {0: .85, 1: 1.5, 2: 2.4}[lod], 'maple', cc, cr, lod)
    return g


def snag(lod):
    r = np.random.default_rng(51); g = Geo(); H = 13.5; ys = np.r_[-.6, 0, .4, 1.5, 4, 8, 11, 12.6, H] if lod == 0 else np.r_[-.6, .5, 6, H]
    ax = lambda y: np.stack([.25 * np.sin(np.asarray(y) * .25), y, .02 * np.asarray(y)], -1); R = .34 * (1 - ys / 24) + .22 * np.exp(-np.maximum(ys, 0) * 1.8); R[-1] = .06 if lod == 0 else .12
    tube(g, ax(ys), R, {0: 12, 1: 6, 2: 3}[lod], 'grey', wraps=1, d=(.95, 0, 0, .7), lobes=(lambda L, a: 1 + (.13 * np.sin(a * 3 + 1) + .08 * np.sin(a * 7))[None] * np.ones((len(ys), 1))) if lod == 0 else None)
    for i in range(24 if lod == 0 else 9 if lod == 1 else 0):
        y = r.uniform(2.6, 12.6); a = r.random() * 6.28; l = r.uniform(.4, 2.3) * (1 - y / 24); o = np.array([math.cos(a), r.uniform(-.3, .25), math.sin(a)]); p = ax(np.array([y]))[0]
        if lod == 0: tube(g, np.stack([p, p + o * l * .55 + [0, -.05, 0], p + o * l * 1.0 + [0, -.18 * l, 0]]), [.05, .03, .008], 4, 'grey', d=(.85, 0, 0, 0))
        if i % 2 or lod: V = np.stack([p + [0, l * .5, 0], p - [0, l * .5, 0], p + o * l * 1.25 + [0, l * .5, 0], p + o * l * 1.25 - [0, l * .5, 0]]); g.grid(V, norm(o + [0, .5, 0]), np.concatenate([cuv('dead', [0, 0], [.08, .70]), cuv('dead', [1, 1], [.08, .70])]), np.array([[.8, 0, a, 0]] * 2 + [[.9, .02, a, 0]] * 2), 2, 2)
    return g


def log(lod, seed, L=8.5, r0=.36, stubs=5):
    """Fallen trunk lying along X, centred, slightly sunk; broken branch stubs, mossy back."""
    r = np.random.default_rng(seed); g = Geo(); n = 9 if lod == 0 else 4; x = np.linspace(-L / 2, L / 2, n); P = np.stack([x, r0 * .72 + .06 * np.sin(x * .6 + seed), .10 * np.sin(x * .45 + 1)], 1); R = r0 * np.linspace(1.05, .66, n) * (1 + r.normal(0, .025, n))
    tube(g, P, R, 12 if lod == 0 else 6, 'fir', d=(.95, 0, 0, 1), cap=(0, 1), wraps=1, along=4.5, lobes=(lambda s, a: 1 + (.05 * np.sin(a * 3 + 1) + .03 * np.sin(a * 5 + s[:, None])))); 
    for i in range(stubs if lod == 0 else 0):
        xx = r.uniform(-.4, .45) * L; a = r.uniform(-.3, 3.4); o = np.array([r.normal(0, .3), math.sin(a), math.cos(a)]); p = np.array([xx, r0 * .72, 0]); l = r.uniform(.35, 1.1); tube(g, np.stack([p, p + o * (r0 * .8 + l * .5), p + o * (r0 * .8 + l)]), [.06, .04, .012], 5, 'grey', d=(.9, 0, 0, .4))
    # soft contact darkening on the underside
    v = np.concatenate(g.v); d = np.concatenate(g.d); d[:, 0] *= np.clip(.35 + v[:, 1] / (r0 * 1.5), .35, 1); g.d = [d]; return g


def stump(lod, seed, cut=True):
    r = np.random.default_rng(seed); g = Geo(); h = .62 if cut else 1.5; ys = np.r_[-.4, 0, .15, .35, h] if lod == 0 else np.r_[-.4, .1, h]; m = 16 if lod == 0 else 7
    lob = lambda L, a: 1 + np.exp(-np.maximum(ys, 0) / .28)[:, None] * (.75 + .65 * np.sin(a * 5 + seed) * np.sin(a * 2 + 2))[None]
    tube(g, np.stack([ys * .04, ys, ys * 0], 1), .40 * np.linspace(1.08, .95, len(ys)), m, 'fir', d=(1, 0, 0, 1), lobes=lob, cap=(1,), wraps=1, along=3.); v = np.concatenate(g.v); d = np.concatenate(g.d); d[:, 0] *= np.clip(.45 + v[:, 1] * 1.6, .45, 1); g.d = [d]; return g


def roots(lod):
    """Surface roots fanning over the soil; scattered across trail edges and around trunks."""
    r = np.random.default_rng(61); g = Geo(); n = 7 if lod == 0 else 4
    for i in range(6 if lod == 0 else 4):
        a = -.9 + i * .36 + r.normal(0, .1); L = r.uniform(1.3, 2.4); s = np.linspace(0, 1, n); wig = np.cumsum(r.normal(0, .32, n)); x = np.cumsum(np.cos(a + wig) * L / n); z = np.cumsum(np.sin(a + wig) * L / n); y = .035 + .045 * np.sin(s * 9 + i) - .10 * s ** 3 - .02
        tube(g, np.stack([x - .8, y, z], 1), np.linspace(.075, .018, n), 6 if lod == 0 else 4, 'fir', d=(.85, 0, 0, .35), along=3.)
    return g


# ------------------------------------------------------------------ rocks: directional function so every LOD samples the same stone
def ico(sub):
    t = (1 + 5 ** .5) / 2; V = [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]
    F = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    V = [np.array(v) / math.hypot(1, t) for v in V]
    for _ in range(sub):
        c = {}; G = []
        def mid(a, b):
            k = (min(a, b), max(a, b))
            if k not in c: m = V[a] + V[b]; V.append(m / np.linalg.norm(m)); c[k] = len(V) - 1
            return c[k]
        for a, b, d in F: x, y, z = mid(a, b), mid(b, d), mid(d, a); G += [(a, x, z), (b, y, x), (d, z, y), (x, y, z)]
        F = G
    return np.array(V), np.array(F)


def lump(seed, freq, n=14):
    r = np.random.default_rng(seed); K = norm(r.normal(0, 1, (n, 3))) * freq * r.uniform(.6, 1.6, (n, 1)); P = r.random(n) * 6.28; return lambda d: np.sin(d @ K.T + P).sum(1) / n ** .5


def stone(seed, dims, planes=15, sharp=.80, rough=.05):
    r = np.random.default_rng(seed); n = norm(r.normal(0, 1, (planes, 3)) + [0, .15, 0]); off = r.uniform(sharp - .16, sharp + .1, planes); l1, l2, l3 = lump(seed + 1, 2.2), lump(seed + 2, 6), lump(seed + 3, 15); dims = np.array(dims)
    def surf(d):
        # support-plane cut of a sphere gives big fractured faces; low + high noise keeps them from looking machined
        c = np.maximum(d @ n.T, 1e-3); rad = np.minimum(1.0, (off / c)); k = 26; rr = -np.log(np.exp(-k * rad).sum(1) + math.e ** -k) / k + math.log(3) / k
        rr = rr * (1 + rough * 1.3 * l1(d) + rough * .55 * l2(d) + rough * .22 * l3(d)); p = d * rr[:, None] * dims; return p
    return surf


def rock(parts, sub):
    g = Geo()
    for (surf, off) in parts:
        D, F = ico(sub); P = surf(D); e = .02; t1 = norm(np.cross(D, [.3, 1, .2])); t2 = np.cross(D, t1); N = norm(np.cross(surf(norm(D + t2 * e)) - surf(norm(D - t2 * e)), surf(norm(D + t1 * e)) - surf(norm(D - t1 * e)))); N *= np.sign((N * P).sum(1, keepdims=True) + 1e-9); P = P + off
        fn = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]); ax = np.abs(fn).argmax(1); lo = P[:, 1].min(); ao = np.clip(.42 + (P[:, 1] + .05) * 1.1, .38, 1)
        for a in range(3):                                                                    # box-projected UVs, vertices split where the axis changes
            f = F[ax == a]
            if not len(f): continue
            u, inv = np.unique(f, return_inverse=True); q = P[u]; uv = q[:, [[2, 1], [0, 2], [0, 1]][a]] / 1.7 + a * .37; g.add(q, N[u], uv, np.stack([ao[u], 0 * ao[u], 0 * ao[u], np.ones(len(u))], 1), inv.reshape(-1, 3))
    return g


ROCKS = {
    'rock_a': lambda s: rock([(stone(1, (1.0, .78, .9)), np.array([0, .25, 0]))], s),
    'rock_b': lambda s: rock([(stone(2, (1.25, .62, .85), 12, .74), np.array([0, .18, 0]))], s),
    'rock_c': lambda s: rock([(stone(3, (.8, 1.15, .75), 13, .76), np.array([0, .45, 0]))], s),
    'slab':   lambda s: rock([(stone(4, (2.1, .42, 1.5), 16, .80, .035), np.array([0, .10, 0]))], s),
    'cobbles': lambda s: rock([(stone(5, (.34, .24, .3)), np.array([0, .08, 0])), (stone(6, (.22, .17, .2)), np.array([.46, .05, .16])), (stone(7, (.17, .12, .2)), np.array([-.12, .04, .44]))], max(1, s - 1)),
    'outcrop': lambda s: rock([(stone(8, (2.6, 1.7, 2.0), 18, .78), np.array([0, .4, 0])), (stone(9, (1.6, 1.1, 1.5), 14, .78), np.array([2.1, .1, .7]))], s),
}


# ------------------------------------------------------------------ ground plants (plant atlas, 1024)
def puv(x, y, w, h, u, v): return np.stack([(x + np.asarray(u) * w) / 1024., (y + np.asarray(v) * h) / 1024.], -1)


def fern(lod):
    r = np.random.default_rng(71); g = Geo(); n = 15 if lod == 0 else 7; k = 5 if lod == 0 else 2
    for i in range(n):
        inner = i % 3 == 0; a = i / n * 6.28 * (1 if lod == 0 else 1) + r.normal(0, .22); L = r.uniform(.62, .95) * (.8 if inner else 1); P = bough_curve(np.array([math.cos(a) * .03, .0, math.sin(a) * .03]), a, L, 1.25 if inner else r.uniform(.85, 1.1), r.uniform(1.2, 1.7), -.5, k, r.normal(0, .25)); s = np.linspace(0, 1, k + 1); S = np.array([-math.sin(a), 0, math.cos(a)]); o = np.array([math.cos(a), 0, math.sin(a)])
        h = L * .112 * (1 if lod == 0 else 1.8); dn = np.array([0, -1., 0]); V = np.stack([P + S * h * .93 + dn * -h * .3, P, P - S * h * .93 + dn * -h * .3], 1); uv = np.stack([puv(0, 0, 1024, 224, s, np.full(k + 1, q)) for q in (.04, .5, .96)], 1)
        N = norm(o * .35 + np.array([0, 1., 0]) + 0 * P); N = np.stack([norm(N - S * .3), N, norm(N + S * .3)], 1); D = np.zeros((k + 1, 3, 4)); D[..., 0] = lerp(.30, 1., s ** .8)[:, None]; D[..., 1] = (s ** 1.5 * .035)[:, None]; D[..., 2] = r.random(); g.grid(V.reshape(-1, 3), N.reshape(-1, 3), uv.reshape(-1, 2), D.reshape(-1, 4), k + 1, 3)
    return g


def bush(lod):
    """Salal / huckleberry thicket: leathery sprays radiating from a low dome."""
    r = np.random.default_rng(81); g = Geo(); n = 30 if lod == 0 else 9
    for i in range(n):
        d = norm(np.array([r.normal(), r.uniform(.1, 1.3), r.normal()])); p = d * [.55, .42, .55] * r.uniform(.3, 1.); o = norm(d + r.normal(0, .35, 3)); S = norm(np.cross(o, [0, 1, .01]) + r.normal(0, .25, 3)); l = r.uniform(.45, .7) * (1 if lod == 0 else 1.7); s = np.linspace(0, 1, 3 if lod == 0 else 2)
        P = p + o * l * (s[:, None] - .2) - np.array([0, 1., 0]) * s[:, None] ** 2 * l * .25; h = l * .36; rr = np.linalg.norm(P / [1., .85, 1.], axis=1); V = np.stack([P + S * h, P - S * h], 1); uv = np.stack([puv(0, 224, 400, 400, s, np.full(len(s), .14)), puv(0, 224, 400, 400, s, np.full(len(s), .86))], 1); N = np.repeat(norm(norm(P + [0, .25, 0]) + [0, .5, 0])[:, None], 2, 1); D = np.zeros((len(s), 2, 4)); D[..., 0] = np.clip(lerp(.25, 1, rr), 0, 1)[:, None]; D[..., 1] = (s * .015)[:, None]; D[..., 2] = r.random(); g.grid(V.reshape(-1, 3), N.reshape(-1, 3), uv.reshape(-1, 2), D.reshape(-1, 4), len(s), 2)
    return g


def cross(cell, w, h, n, flex=.05):
    g = Geo()
    for i in range(n):
        a = i / n * math.pi + .2; S = np.array([math.cos(a), 0, math.sin(a)]) * w * .5; f = np.array([-math.sin(a), 0, math.cos(a)]) * .06; V = np.stack([-S, S, -S + [0, h, 0] + f, S + [0, h, 0] + f]); g.grid(V, norm(np.array([0, 1., 0]) + f * 2), puv(*cell, [0.01, .99, .01, .99], [.995, .995, .01, .01]), np.array([[.45, 0, 0, 0]] * 2 + [[1, flex, 0, 0]] * 2), 2, 2)
    return g


def tuft(seed, n=9, hgt=.42):
    """Real blades for the grass around the wheels: 3 tris each, tapered, bent outward."""
    r = np.random.default_rng(seed); g = Geo()
    for i in range(n):
        a = r.random() * 6.28; o = np.array([math.cos(a), 0, math.sin(a)]); S = np.array([-o[2], 0, o[0]]); b = o * r.uniform(0, .13) + np.array([r.normal(0, .05), 0, r.normal(0, .05)]); h = hgt * r.uniform(.55, 1.15); lean = r.uniform(.15, .75); w = r.uniform(.0045, .0075)
        P = [b, b + o * h * lean * .3 + [0, h * .62, 0], b + o * h * lean + [0, h * (1 - lean * .22), 0]]; V = np.array([P[0] - S * w, P[0] + S * w, P[1] - S * w * .8, P[1] + S * w * .8, P[2]]); u = r.uniform(.1, .9); x = lambda q, v: puv(800, 624, 224, 400, q, v)
        uv = np.concatenate([x([u - .08, u + .08], [.95, .95]), x([u - .08, u + .08], [.5, .5]), x([u], [.05])]); D = np.array([[.30, 0, a, 0]] * 2 + [[.75, .02, a, 0]] * 2 + [[1.0, .06, a, 0]]); g.add(V, norm(o * .35 + [0, 1, 0]), uv, D, [(0, 1, 2), (1, 3, 2), (2, 3, 4)])
    return g


def build_trees():
    wipe(); rep = {}
    def put(name, fn, lods=3):
        for l in range(lods): g = fn(l); nm = f"{name}_{['0', '1', 's'][l]}"; g.object(nm); rep[nm] = g.tris
    for n in CON: put(n, lambda l, n=n: conifer(n, l))
    put('alder', lambda l: broadleaf('alder', l)); put('maple', lambda l: broadleaf('maple', l)); put('snag', snag)
    put('log_a', lambda l: log(l, 3), 2); put('log_b', lambda l: log(l, 8, 5., .24, 3), 2); put('stump', lambda l: stump(l, 2), 2); put('roots', roots, 2)
    print(rep); export('env_trees.glb')


def build_plants():
    wipe(); rep = {}
    def obj(nm, g): g.object(nm); rep[nm] = g.tris
    for l in (0, 1): obj(f'fern_{l}', fern(l)); obj(f'bush_{l}', bush(l))
    obj('tuft_0', tuft(1)); obj('tuft_1', tuft(2, 8, .5)); obj('grass_c', cross((400, 624, 400, 400), .75, .5, 2, .06)); obj('tall_c', cross((400, 224, 400, 400), 1.0, .85, 3, .10))
    for n, cell, w, h in (('lupine', (800, 224, 224, 400), .42, .75), ('paint', (0, 624, 200, 400), .27, .55), ('arnica', (200, 624, 200, 400), .3, .6)): obj(n, cross(cell, w, h, 2, .04))
    for n, f in ROCKS.items(): obj(n + '_0', f(3)); obj(n + '_1', f(2)); obj(n + '_s', f(1))
    print(rep); export('env_plants.glb')


if __name__ == '__main__':
    what = sys.argv[1:] or ['trees', 'plants', 'structures']
    if 'trees' in what: build_trees()
    if 'plants' in what: build_plants()
    if 'structures' in what:
        from build_env_structures import build_structures
        build_structures()
