#!/usr/bin/env python3
"""Builds assets/bike_<id>.glb (Blender 5.x as a python module).  usage: python3 tools/build_bikes.py [torrent kestrel rook wren] [--fast]
Numbers come from src/bike/specs.js; the node hierarchy is documented in docs/CONTRACT.md. Geometry kit: tools/bike_geom.py.
Side-view 2D points are written (z, y). Steering-assembly points are written in the steer frame (x, s = up the axis, f = ahead of it)."""
import json, math, os, re, struct, subprocess, sys, time
import numpy as np
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bike_geom import *

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPECS = json.loads(subprocess.check_output(['node', '-e', "import('%s/src/bike/specs.js').then(m=>console.log(JSON.stringify(m.BIKES)))" % ROOT]))
FAST = '--fast' in sys.argv
rng = np.random.default_rng(7)
HT = ('rook', 'wren')                                    # hardtails: one cog, no linkage
X, Y, Z = v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)
S = lambda z, y, x=0.0: v3(x, y, z)                      # side-view point
side = lambda pts, x=0.0: np.array([[x, p[1], p[0]] for p in pts], float)
def srgb(h): c = np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)]) / 255; return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)

# ---------------------------------------------------------------- tints (linear) and swatches (roughness, metalness)
BLK, GRY, DGR, SIL = (.012, .012, .013), (.10, .102, .105), (.035, .036, .038), (.72, .73, .74)
KASH, RUB, TAN = (.56, .30, .085), (.013, .0125, .012), (.30, .17, .075)
SW = dict(alu=(.34, 1), ano=(.36, .85), brush=(.24, 1), gloss=(.16, 0), satin=(.40, 0), plastic=(.58, 0), rubber=(.86, 0), steel=(.30, 1), kash=(.13, 1), decal=(.42, 0), print=(.8, 0), pad=(.7, .3))
FONT = '/usr/share/fonts/truetype/google-fonts/ofl/'
BRAND = dict(
    torrent=dict(font=FONT + 'anton/Anton-Regular.ttf', shear=.22, track=6, model='200', sub='DH RACE', fork='HALYARD 40', tyre='MAULER', tsize='29 x 2.5  DH CASING', rim='SPLITROCK DH', shock='HALYARD CX'),
    kestrel=dict(font=FONT + 'montserrat/Montserrat[wght].ttf', var='Black', shear=0, track=26, model='160', sub='ENDURO', fork='HALYARD 38', tyre='GROUSE', tsize='29 x 2.4  TRAIL+', rim='SPLITROCK E30', shock='HALYARD AIR'),
    rook=dict(font=FONT + 'archivoblack/ArchivoBlack-Regular.ttf', shear=0, track=-2, model='DJ', sub='CHROMOLY', fork='HALYARD J', tyre='PENNY', tsize='26 x 2.3  DIRT', rim='SPLITROCK J', shock=''),
    wren=dict(font=FONT + 'archivoblack/ArchivoBlack-Regular.ttf', shear=.18, track=2, model='20', sub='DIRT', fork='WREN', tyre='CRUMB', tsize='20 x 2.2  DIRT', rim='SPLITROCK 20', shock=''))


# ================================================================= atlas
def make_atlas(bid):
    """1024 atlas: swatch strip + white decal masks (tinted per vertex or by the recolourable `decal` material)."""
    B = BRAND[bid]; N = 1024; base = Image.new('L', (N, N), 0); orm = np.zeros((N, N, 3), np.uint8); orm[..., 0] = 255; orm[..., 1] = 110
    A = {}; d = ImageDraw.Draw(base)
    for i, (k, (r, m)) in enumerate(SW.items()):
        x = i * 64; d.rectangle([x, 0, x + 63, 63], fill=255); orm[0:64, x:x + 64] = (255, int(r * 255), int(m * 255)); A['sw_' + k] = ((x + 32) / N, 1 - 32 / N)
    def text(t, w, h, font=None, var=None, shear=0., track=0, outline=0, fill=.80):
        f = ImageFont.truetype(font or FONT + 'montserrat/Montserrat[wght].ttf', 300)
        if (font is None) or 'wght' in font: f.set_variation_by_name(var or 'Bold')
        x = 40; im = Image.new('L', (6000, 520), 0); q = ImageDraw.Draw(im)
        for ch in t: q.text((x, 60), ch, 255, font=f, stroke_width=0); x += q.textlength(ch, font=f) + track * 3
        if shear: im = im.transform(im.size, Image.AFFINE, (1, shear, -shear * 260 + 0, 0, 1, 0), Image.BICUBIC)
        im = im.crop(im.getbbox()); out = Image.new('L', (w, h), 0); im = im.resize((w - 8, int(h * fill)), Image.LANCZOS); out.paste(im, (4, (h - im.size[1]) // 2)); return out, im.size[0] / im.size[1]
    cur = [0, 70, 0]
    def put(name, im):
        w, h = im.size
        if cur[0] + w > N: cur[0] = 0; cur[1] += cur[2] + 6; cur[2] = 0
        base.paste(im, (cur[0], cur[1])); A[name] = (cur[0] / N, 1 - (cur[1] + h) / N, (cur[0] + w) / N, 1 - cur[1] / N); orm[cur[1]:cur[1] + h, cur[0]:cur[0] + w] = (255, 105, 0); cur[0] += w + 8; cur[2] = max(cur[2], h)
        assert cur[1] + h < N, name
    name = bid if bid in HT else bid.upper()
    put('brand', text(name, 1016, 190, B['font'], B.get('var'), B['shear'], B['track'], fill=.94)[0])
    put('tyre', text(B['tyre'], 560, 84, FONT + 'archivoblack/ArchivoBlack-Regular.ttf', track=14)[0]); put('model', text(B['model'], 220, 120, B['font'], B.get('var'), B['shear'], 4)[0])
    put('sub', text(B['sub'], 220, 40, None, 'Bold', 0, 22)[0])
    put('fork', text(B['fork'], 660, 80, FONT + 'archivoblack/ArchivoBlack-Regular.ttf', shear=.18, track=10)[0]); put('rim', text(B['rim'], 340, 40, None, 'Black', 0, 16)[0])
    put('tsize', text(B['tsize'], 430, 34, None, 'SemiBold', 0, 8)[0]); put('shock', text(B['shock'] or 'HALYARD', 260, 48, None, 'Black', .15, 6)[0]); put('bar', text('LOAMLINE', 260, 50, None, 'Black', 0, 24)[0])
    # head badge: ring + ridge-line mark
    b = Image.new('L', (128, 128), 0); q = ImageDraw.Draw(b); q.ellipse([4, 4, 124, 124], outline=255, width=8); q.polygon([(22, 88), (50, 40), (64, 62), (78, 34), (106, 88)], fill=255); q.polygon([(44, 88), (56, 68), (70, 80), (82, 62), (92, 88)], fill=0); put('badge', b)
    # spec sticker with micro text, and speed bars
    w = Image.new('L', (200, 120), 0); q = ImageDraw.Draw(w); q.rounded_rectangle([2, 2, 197, 117], 10, outline=255, width=4); f = ImageFont.truetype(FONT + 'montserrat/Montserrat[wght].ttf', 15)
    for i, t in enumerate(['INSPECT BEFORE RIDING', 'MAX ROTOR 220  MIN 180', 'TORQUE 12 Nm / 106 in.lb', 'S/N LL-%04d' % (hash_id(bid))]): q.text((14, 16 + i * 24), t, 255, font=f)
    put('spec', w); s = Image.new('L', (260, 120), 0); q = ImageDraw.Draw(s)
    for i in range(4): x = 10 + i * 58; q.polygon([(x + 38, 4), (x + 38 + 34 - i * 7, 4), (x + 34 - i * 7, 116), (x, 116)], fill=255)
    put('bars', s)
    rgba = np.full((N, N, 4), 255, np.uint8); rgba[..., 3] = np.asarray(base); os.makedirs('/tmp/biketex', exist_ok=True)
    fb, fo = f'/tmp/biketex/{bid}_atlas.png', f'/tmp/biketex/{bid}_orm.png'; Image.fromarray(rgba).save(fb, optimize=True); Image.fromarray(orm).save(fo, optimize=True); return A, fb, fo
def hash_id(b): return sum(ord(c) * 37 ** i for i, c in enumerate(b)) % 9973


# ================================================================= bike container
class Bike:
    def __init__(s, bid):
        s.id = bid; s.c = SPECS[bid]; c = s.c; s.nodes = {}; s.extras = {'id': bid, 'hoses': []}
        s.ax_f = v3(0, c['rF'], c['wheelbase'] / 2); s.ax_r = v3(0, c['rR'], -c['wheelbase'] / 2); s.bb = v3(*c['bb'])
        h = c['headAngle']; s.up = v3(0, math.sin(h), -math.cos(h)); s.fw = v3(0, math.cos(h), math.sin(h)); s.foot = s.ax_f - s.fw * c['forkOffset']
        s.H = lambda st, f=0., x=0.: s.foot + s.up * st + s.fw * f + X * x
        s.steerR = np.column_stack([X, s.up, s.fw])
        s.node('bike', None); s.node('frame', 'bike'); s.node('steer', 'bike', s.foot, s.steerR); s.node('bars', 'steer'); s.node('fork_upper', 'steer'); s.node('fork_lower', 'steer')
        s.node('wheel_f', 'fork_lower', (0, 0, c['forkOffset'])); s.node('crank', 'bike', s.bb); s.node('chain', 'bike')
    def node(s, n, parent, t=(0, 0, 0), R=None):
        """t, R are relative to the parent, except that direct children of `bike` read naturally as bike space."""
        M = np.eye(4); M[:3, 3] = t; M[:3, :3] = np.eye(3) if R is None else R; s.nodes[n] = dict(parent=parent, M=M, parts=[]); return s.nodes[n]
    def world(s, n):
        M = np.eye(4)
        while n: M = s.nodes[n]['M'] @ M; n = s.nodes[n]['parent']
        return M
    def add(s, n, *parts):
        for p in parts:
            if isinstance(p, (list, tuple)): s.add(n, *p)
            elif p is not None: s.nodes[n]['parts'].append(p)
    def addw(s, n, *parts):
        """Add parts authored in bike space to a node with its own frame."""
        Mi = np.linalg.inv(s.world(n))
        for p in parts:
            if isinstance(p, (list, tuple)): s.addw(n, *p)
            elif p is not None: s.nodes[n]['parts'].append(p.xf(Mi[:3, :3], Mi[:3, 3]))


# ================================================================= shared components
def ray_decal(target, O, Dv, key, A, nu=40, nv=6, off=.00055, mat='decal', col=(1, 1, 1)):
    """Shrink-wrapped decal: O(u,v) ray origins (u reading direction, v up), Dv ray direction. Cells that miss the surface are dropped."""
    V = np.vstack([p.V for p in target]); o = np.cumsum([0] + [len(p.V) for p in target[:-1]]); F = np.vstack([p.F + k for p, k in zip(target, o)])
    bvh = BVHTree.FromPolygons(V.tolist(), F.tolist()); P, N, ok, T = [], [], [], []; u0, v0, u1, v1 = A[key]; Dv = unit(Dv)
    for i in range(nu):
        for j in range(nv):
            u, v = i / (nu - 1), j / (nv - 1); q = O(u, v); h = bvh.ray_cast(Vector(q), Vector(Dv), .3); ok.append(h[0] is not None)
            n = np.array(h[1]) if ok[-1] else -Dv; n = n if n @ Dv < 0 else -n; P.append(np.array(h[0]) + n * off if ok[-1] else q); N.append(n); T.append((u0 + u * (u1 - u0), v0 + v * (v1 - v0)))
    N = np.array(N).reshape(nu, nv, 3)
    for _ in range(3): Np = np.pad(N, ((1, 1), (1, 1), (0, 0)), 'edge'); N = N + .5 * (Np[2:, 1:-1] + Np[:-2, 1:-1] + Np[1:-1, 2:] + Np[1:-1, :-2]); N /= np.linalg.norm(N, axis=2)[..., None]
    N = N.reshape(-1, 3); F = []
    for i in range(nu - 1):
        for j in range(nv - 1):
            a = i * nv + j; q = (a, a + nv, a + nv + 1, a + 1)
            if all(ok[k] for k in q): F += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
    if not F: return None
    F = np.array(F); return Part(np.array(P), F, N[F], 'decal', col, mat, np.array(T)[F], dirt=0)


def side_decals(target, path, h, key, A, **k):
    """The same decal on both flanks, following a side-view polyline [(z,y)..] ordered front to back; reads left-to-right on both sides."""
    P = catmull(np.array(path, float), 40); out = []
    for sg in (1, -1):
        Q = P if sg > 0 else P[::-1]
        def O(u, v):
            i = u * (len(Q) - 1); a = min(int(i), len(Q) - 2); c = Q[a] + (Q[a + 1] - Q[a]) * (i - a); t = unit(Q[a + 1] - Q[a])
            up = np.array([t[1], -t[0]]) if sg > 0 else np.array([-t[1], t[0]]); c = c + up * (v - .5) * h; return v3(sg * .15, c[1], c[0])
        out.append(ray_decal(target, O, v3(-sg, 0, 0), key, A, **k))
    return [p for p in out if p]


def tyre(R, w, pitches, style, A, flip=False):
    """Casing + real tread blocks. Profile measured from the bead seat rb."""
    out = []; hk = .0046 if style != 'dirt' else .0030; rb = R - (.0605 if R > .34 else .0555); H = R - hk - rb; k = H / .0560; W = w / .032
    half = [(.0150, .001), (.0192, .007), (.0262, .018), (.0298, .030), (.0290, .0405), (.0232, .0485), (.0130, .0542), (0, .0560)]
    prof = [(-x * W, rb + y * k) for x, y in half] + [(x * W, rb + y * k) for x, y in half[-2::-1]]; C = catmull(np.array(prof), 17)
    casing = lathe([(r, x) for x, r in C], (0, 0, 0), X, 64, 80, sw='rubber', col=RUB); casing.dirt = 'casing'; out.append(casing)
    fine = catmull(np.array(prof), 400); arc = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(fine, axis=0), axis=1))]); arc -= arc[-1] / 2; V, Q = [], []
    def knob(th, a, L, wd, h, skew=0., ramp=.25, tw=.82):
        """One block: th angle, a arc offset from the crown (signed), L along rolling, wd across, h height, ramped leading edge."""
        i = np.searchsorted(arc, a); i = min(max(i, 1), 398); x, r = fine[i]; t = unit(fine[i + 1] - fine[i - 1]); n = np.array([-t[1], t[0]]); n = n if n[1] > 0 or abs(x) > .02 else -n
        if n @ np.array([x, r - (rb + H * .55)]) < 0: n = -n
        b = len(V); er = v3(0, math.cos(th), -math.sin(th)); et = v3(0, -math.sin(th), -math.cos(th)); P0 = X * x + er * r; nn = X * n[0] + er * n[1]; bb_ = X * t[0] + er * t[1]
        for (u, v, z) in [(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0), (-1 + ramp, -tw, 1), (tw + .1, -tw, 1), (tw + .1, tw, 1), (-1 + ramp, tw, 1)]:
            V.append(P0 + et * (u * L / 2 + v * skew * wd) + bb_ * v * wd / 2 + nn * (h if z else -.0012))
        flipw = np.cross(et, bb_) @ nn < 0
        for q in [(4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]: q = [b + j for j in q]; Q.append(q[::-1] if flipw else q)
    dt = 2 * math.pi / pitches; m = W
    for i in range(pitches):
        t = i * dt + (0 if not flip else dt * .3)
        for s_ in (-1, 1):
            if style == 'dh':      # tall square centre pairs, alternating narrow / wide, siped shoulders
                knob(t, s_ * .0058 * m, .0135, .0088 * m, hk, .10 * s_); knob(t + dt * .5, s_ * .0118 * m, .0060, .0115 * m, hk, -.12 * s_, .3); knob(t + dt * .5 + .0215 / R * .42, s_ * .0118 * m, .0058, .0115 * m, hk, -.12 * s_, .3)
                if (i + (s_ > 0)) % 2: knob(t + dt * .25, s_ * .0215 * m, .0110, .0080 * m, hk, 0)
                knob(t + dt * .02, s_ * .0305 * m, .0165, .0100 * m, .0054, 0, .12, .8); knob(t + dt * .5, s_ * .0300 * m, .0115, .0085 * m, .0050, 0, .12, .8)
            elif style == 'enduro': # chevrons rolling centre, L-shaped shoulders
                knob(t, s_ * .0050 * m, .0150, .0074 * m, hk * .9, .28 * s_, .45); knob(t + dt * .5, s_ * .0100 * m, .0095, .0090 * m, hk * .95, .20 * s_, .35)
                knob(t + dt * .25, s_ * .0195 * m, .0090, .0070 * m, hk, .15 * s_); knob(t, s_ * .0300 * m, .0170, .0085 * m, .0052, 0, .12, .8); knob(t + dt * .5, s_ * .0280 * m, .0100, .0060 * m, .0050, 0, .12, .8); knob(t + dt * .5, s_ * .0325 * m, .0125, .0040 * m, .0046, 0, .12, .8)
            else:                   # tight low dirt-jump diamonds
                for a, o in ((.0036, 0), (.0110, .5), (.0185, 0), (.0260, .5)): knob(t + dt * o, s_ * a * m, .0092, .0060 * m, hk, .25 * s_, .3, .75)
    kn = hard(V, Q, 20, sw='rubber', col=tuple(c * 1.5 for c in RUB)); kn.dirt = 'knob'; out.append(kn)
    # sidewall lettering: thin arcs hugging the casing
    def arc_dec(key, th0, span, y0, y1, col):
        for sg in (1, -1):
            def f(u, v, sg=sg):
                r = rb + (y0 + (y1 - y0) * v) * k; i = np.argmin(np.abs(fine[200:, 1] - r)) + 200; j = min(i + 1, 399); x0_, x1_ = fine[i], fine[j]; tt = (r - x0_[1]) / (x1_[1] - x0_[1] + 1e-12); x = x0_[0] + (x1_[0] - x0_[0]) * np.clip(tt, -1, 1) + .0005
                th = th0 + (u - .5) * span; return v3(sg * x, r * math.cos(th), -sg * r * math.sin(th))
            p = surf(f, max(int(span * 16), 6), 4, A[key], sw='print', col=col, mat='parts'); p.dirt = .15; out.append(p)
    for q in range(2): arc_dec('tyre', q * math.pi, .62, .0165, .0325, (.62, .58, .48) if style != 'dirt' else (.75, .75, .72)); arc_dec('tsize', q * math.pi + math.pi / 2, .42, .0195, .0275, (.42, .40, .34))
    return out, rb


def wheel(R, w, tstyle, pitches, A, rear, C):
    """Wheel about its axle at the origin (x = lateral). Returns (parts, spoke parts)."""
    out, rb = tyre(R, w, pitches, tstyle, A, rear); d = C['rimdepth']
    p = [(rb + .0050, -.0180), (rb + .0052, -.0160), (rb - .0010, -.0150), (rb - .0010, .0150), (rb + .0052, .0160), (rb + .0050, .0180), (rb - .003, .0184), (rb - d * .55, .0150), (rb - d * .93, .0075), (rb - d, .0040), (rb - d, -.0040), (rb - d * .93, -.0075), (rb - d * .55, -.0150), (rb - .003, -.0184)]
    out.append(lathe(p, (0, 0, 0), X, 60, 32, closed=True, sw=C['rimsw'], col=C['rimcol'])); ri = rb - d
    for q in range(4):
        for sg in (1, -1):
            f = lambda u, v, sg=sg, q=q: (lambda r, th: v3(sg * (.0186 - .0036 * ((rb - r) / (d * .55)) + .0003), r * math.cos(th), -sg * r * math.sin(th)))(rb - d * .50 + (d * .44) * v, q * math.pi / 2 + .5 + (u - .5) * .36)
            out.append(surf(f, 8, 2, A['rim'], sw='decal', col=C['rimdec'], mat='parts', dirt=.1))
    th = .9; e = v3(0, math.cos(th), math.sin(th)); out.append(lathe([(.004, 0), (.004, .004), (.0028, .005), (.0028, .034), (.0018, .036), (.0018, .042), (0, .042)], e * (ri + .001), -e, 7, sw='ano', col=C['acc']))
    # hub: spool shell with flanges, rotor boss, end caps
    fl, fr = (.0300, -.0300) if not rear else (.0300, -.0200); ow = C['old_r'] / 2 if rear else C['old_f'] / 2; hc = C['hub']
    out.append(lathe([(.010, fr - .006), (.0245, fr - .006), (.0265, fr - .004), (.029, fr - .0016), (.029, fr + .0016), (.022, fr + .0045), (.0168, fr + .013), (.0152, 0), (.0168, fl - .013), (.022, fl - .0045), (.029, fl - .0016), (.029, fl + .0016), (.0255, fl + .004), (.0220, fl + .0055), (.0220, C['rot_r' if rear else 'rot_f'] - .001), (.010, C['rot_r' if rear else 'rot_f'] - .001)], (0, 0, 0), X, 22, 30, sw='ano', col=hc))
    out.append(cyl((-ow + .001, 0, 0), (ow - .001, 0, 0), .0098, 14, sw='alu', col=DGR)); out.append(cyl((ow - .009, 0, 0), (ow - .001, 0, 0), .0125, 16, sw='ano', col=C['acc'])); 
    if not rear: out.append(cyl((-ow + .001, 0, 0), (-ow + .012, 0, 0), .0125, 16, sw='ano', col=C['acc']))
    # spokes, 32 three-cross; thin 4-sided with an elbow at the flange and a nipple at the rim
    sp = []
    for i in range(32):
        a = i * 2 * math.pi / 32 + .05; left = i % 2 == 0; x = fl if left else fr; lead = (i // 2) % 2 == 0; ha = a + (1.12 if lead else -1.12); xo = x + (.0022 if lead else -.0022)
        q = lambda ang, r, xx: v3(xx, r * math.cos(ang), r * math.sin(ang)); p0 = q(ha, .0262, xo); p1 = q(a, ri + .001, .0025 if left else -.0025); u = unit(p1 - p0)
        sp.append(sweep([p0, p0 + u * .02, p1 - u * .012], [.00125, .00105, .00105], 3, False, 130, sw=C['spsw'], col=C['spcol'])); sp.append(sweep([p1 - u * .015, p1 - u * .013, p1], [.0016, .0021, .0021], 3, False, 130, sw='ano', col=C['nip']))
        out.append(lathe([(.0022, 0), (.0022, .0007), (0, .001)], v3(x + (.0016 if lead else -.0016), *q(ha, .0262, 0)[1:]), X if lead else -X, 4, 80, sw='steel', col=SIL))
    if C['rotor' + ('_r' if rear else '_f')]: out += rotor(C['rot_r' if rear else 'rot_f'], C['rotor' + ('_r' if rear else '_f')], C)
    return out, sp


def rotor(x, r, C):
    """Two-piece brake disc: vented steel track, swept alloy carrier, six bolts."""
    n = 80; tw = lambda q: -(q - .02) * 9.0
    track = polar_plate([r - .0165, r - .0115, r - .0055, r], n, lambda b, i: not (b == 1 and i % 4 in (0, 1)) and not (b == 0 and i % 8 in (2,)), x - .0009, x + .0009, twist=lambda q: -(q - r) * 7, sw='steel', col=(.62, .62, .63))
    arms = polar_plate([.0165, .0235, .030, .042, .054, .066, r - .0150], 60, lambda b, i: b < 2 or i % 10 in ((0, 1, 2) if b < 4 else (0, 1)), x - .0008, x + .0014, twist=tw, sw='ano', col=C['carrier'])
    return [track, arms] + [bolt((x + .001, .0200 * math.cos(a), .0200 * math.sin(a)), X, .0036, .0022, 8, col=(.25, .3, .4)) for a in np.arange(6) * math.pi / 3] + [cyl((x + .0011, (r - .0145) * math.cos(a), (r - .0145) * math.sin(a)), (x + .0021, (r - .0145) * math.cos(a), (r - .0145) * math.sin(a)), .0036, 8, 0, sw='steel', col=SIL) for a in np.arange(6) * math.pi / 3 + tw(r - .0145) + .1]


def caliper(c, radial, C, name):
    """Four-pot caliper straddling a rotor whose plane is x = c.x. radial = unit vector away from the axle (y,z plane)."""
    r = unit(radial); t = np.cross(X, r); R = np.column_stack([X, r, t]); c = np.asarray(c, float); P = lambda x, a, b: c + R @ v3(x, a, b)
    body = Union(.005, Box(P(0, .004, 0), (.0205, .0125, .0270), R, .005), Cyl(P(-.0225, 0, .0125), P(.0235, 0, .0125), .0112, rnd=.003), Cyl(P(-.0225, 0, -.0125), P(.0235, 0, -.0125), .0102, rnd=.003), Tube([P(.012, .010, -.030), P(.014, .012, .034)], .0062, .0062, 2.4, rnd=True))
    body = Sub(body, Box(P(0, -.010, 0), (.0042, .0190, .0400), R, .001), Box(P(0, .018, 0), (.0065, .0100, .0120), R, .002))
    o = [sdf_part(body, .0011, 850, 'gloss', C['cal'], name='caliper')]
    o += [cyl(P(.0232, 0, z), P(.0250, 0, z), .0082, 14, .0006, sw='ano', col=C['acc']) for z in (.0125, -.0125)] + [bolt(P(.0205, .0125, z), r, .0040, .004, 10) for z in (-.026, .030)]
    o += [part_box(P(sx * .0030, .0145, 0), (.0008, .0095, .0095), R, sw='alu', col=SIL) for sx in (-1, 1)] + [cyl(P(.012, .012, .036), P(.012, .013, .046), .0042, 8, sw='ano', col=BLK)]
    return o, P(.012, .013, .046), R @ v3(0, .1, 1)


def part_box(c, h, R=None, **k):
    R = np.eye(3) if R is None else R; V = [np.asarray(c) + R @ (np.array([a, b, d]) * h) for a in (-1, 1) for b in (-1, 1) for d in (-1, 1)]
    return hard(V, [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)], 20, **k)


def pivot_cap(p, sgn, r, C, h=.004):
    """Bearing cap + collet bolt, facing sgn*x."""
    return [lathe([(r, 0), (r, h * .6), (r * .88, h), (r * .60, h), (r * .56, h * .55), (0, h * .55)], p, X * sgn, 16, 30, sw='ano', col=C['acc']), bolt(np.asarray(p, float) + X * sgn * h * .5, X * sgn, r * .50, h * .75, 7, col=SIL)]


def crankset(B, C, A):
    """Arms, spindle, chainring; crank=0 has the left pedal forward."""
    L = B.c['crank']; q0, q1 = C['armx']; o = []; T = C['ring']; pr = .0127 / (2 * math.sin(math.pi / T))
    arm = Sub(Union(.010, Tube([(q0, 0, -.004), (q0 + .002, 0, L * .25), (q1 - .002, 0, L * .7), (q1, 0, L + .001)], [.0085, .0080, .0070, .0072], [.0205, .0165, .0135, .0140], [2.6, 3.4, 3.4, 2.4], rnd=True, n=20), Cyl((q0 - .0065, 0, 0), (q0 + .0070, 0, 0), .0205, rnd=.003)),
              Tube([(q0 + .0105, 0, L * .20), (q1 + .0065, 0, L * .80)], [.0032, .0032], [.0065, .0045], 2.5, rnd=True), Cyl((q1 + .004, 0, L), (q1 + .02, 0, L), .0065), k=.002)
    a = sdf_part(arm, .0014, 900, C['armsw'], C['armcol'], name='crank'); dec = ray_decal([a], lambda u, v: v3(q1 + .1, (v - .5) * .011, L * (.86 - u * .55)), -X, 'fork', A, 12, 3, mat='parts', col=C['armdec'])
    rot = np.diag([1., -1., -1.])
    for p in (a, dec): m = p.mirror(); o += [p, m.xf(rot)]                      # right arm is mirrored, then swung 180 deg
    o += [cyl((-q0 - .008, 0, 0), (q0 + .008, 0, 0), .0140, 16, sw='steel', col=GRY)]
    for sg in (1, -1): o.append(lathe([(.0125, 0), (.0125, .002), (.0105, .0034), (.0072, .0034), (.0068, .0012), (0, .0012)], v3(sg * (q0 + .0068), 0, 0), X * sg, 16, 25, sw='ano', col=C['acc'])); o.append(cyl((sg * .0375, 0, 0), (sg * .0600, 0, 0), .0215, 20, .001, sw='ano', col=BLK))
    # chainring: 4 grid cells per tooth
    n = T * 4; tip = np.array([pr - .0030, pr + .0030, pr + .0034, pr - .0028] * T); x = C['chainline']; win = n // 4
    o.append(polar_plate([.0205, .0290, pr - .0165, pr - .0060, tip], n if T < 40 else n, lambda b, i: b in (0, 2, 3) or (i % win) < win * .30, x - .0011, x + .0011, sw='ano', col=C['ringcol'], twist=lambda q: (q - .02) * -6))
    o.append(lathe([(.0150, 0), (.0290, 0), (.0290, .0022), (.0215, .0100), (.0150, .0100)], v3(x - .002, 0, 0), -X, 20, 30, sw='ano', col=C['ringcol']))
    return o, pr


def pedal(A, C):
    """Flat pedal around its spindle (origin = thread face, +x outboard)."""
    w, l, t = .050, .0515, .0068; cx = .068
    out = Union(.004, Box((cx, 0, l - .0045), (w, t, .0050), rnd=.0030), Box((cx, 0, -l + .0045), (w, t, .0050), rnd=.0030), Box((cx + w - .005, 0, 0), (.0050, t, l - .004), rnd=.003), Box((cx - w + .005, 0, 0), (.0050, t, l - .004), rnd=.003),
                Tube([(cx - w - .006, 0, 0), (cx - w * .3, 0, 0), (cx + w - .004, 0, 0)], .0105, [.0105, .0090, .0078], 2), Box((cx + .004, 0, 0), (.0042, t * .86, l - .004), rnd=.002), Box((cx, 0, l * .50), (w - .004, t * .8, .0030), rnd=.002), Box((cx, 0, -l * .50), (w - .004, t * .8, .0030), rnd=.002))
    o = [sdf_part(out, .0014, 1050, 'ano', C['pedcol'], name='pedal'), cyl((-.008, 0, 0), (cx - w, 0, 0), .0058, 8, sw='steel', col=SIL), cyl((.0, 0, 0), (.0045, 0, 0), .0085, 6, 0, sw='steel', col=SIL)]
    pins = [(cx + a, b) for a in (-.043, -.022, 0, .022, .043) for b in (l - .0045, -l + .0045)] + [(cx + w - .005, .022), (cx + w - .005, -.022), (cx + .004, .0375), (cx + .004, -.0375)]
    for (x, z) in pins:
        for s_ in (1, -1): o.append(lathe([(.0019, 0), (.0017, .0042), (0, .0042)], v3(x, s_ * (t - .0006), z), Y * s_, 5, 40, sw='steel', col=GRY))
    return o


def cassette(cogs, x0, dx, C):
    """Sprocket stack; cogs small to large, x0 = small-cog plane (outboard), growing inboard."""
    o = []
    for i, T in enumerate(cogs):
        pr = .0127 / (2 * math.sin(math.pi / T)); x = x0 + dx * i; n = T * 2; tip = np.array([pr - .0030, pr + .0030] * T); big = pr > .042; m = max(n // 7, 3)
        full = big and i >= len(cogs) - 2; rad = [.0165, .0215, pr - .0095, tip] if full else [pr - .0100, tip] if big else [.0165, tip]
        o.append(polar_plate(rad, n, (lambda b, i, m=m: b != 1 or i % m < m * .34) if full else (lambda b, i: True), x - .0008, x + .0008, sw='steel', col=C['cogcol'] if i < len(cogs) - 2 else C['bigcog'], twist=(lambda q: q * 9) if full else None))
    o.append(cyl((x0 - .004, 0, 0), (x0 + dx * len(cogs), 0, 0), .0168, 18, sw='ano', col=DGR)); o.append(lathe([(.0165, 0), (.0165, .002), (.0140, .0035), (.0095, .0035), (.0095, 0)], v3(x0 - .003, 0, 0), -X, 18, 25, sw='ano', col=C['acc'])); return o


def belt(circles):
    """Closed chain line round signed circles [(z, y, R, x, w)], R>0 counter-clockwise in the (z,y) plane. -> dense [(z,y,x,w)]."""
    n = len(circles); T = []; pts = []
    for i in range(n):
        a, b = circles[i], circles[(i + 1) % n]; d = np.array(b[:2]) - a[:2]; L = np.linalg.norm(d); d /= L; c = (a[2] - b[2]) / L; nn = d * c + np.array([d[1], -d[0]]) * math.sqrt(1 - c * c); T.append(nn)
    for i in range(n):
        c = circles[i]; n0, n1 = T[i - 1], T[i]; a0, a1 = math.atan2(n0[1], n0[0]), math.atan2(n1[1], n1[0]); sg = np.sign(c[2]); da = (a1 - a0) % (2 * math.pi) if sg > 0 else -((a0 - a1) % (2 * math.pi)); R = c[2]
        k = max(int(abs(da * R) / .004), 1)
        for j in range(k + 1): t = a0 + da * j / k; pts.append((c[0] + R * math.cos(t), c[1] + R * math.sin(t), c[3], c[4]))
        e = circles[(i + 1) % n]; p0 = np.array(pts[-1]); q = np.array([e[0] + e[2] * n1[0], e[1] + e[2] * n1[1], e[3], e[4]]); m = max(int(np.linalg.norm(q[:2] - p0[:2]) / .008), 1)
        for j in range(1, m): pts.append(tuple(p0 + (q - p0) * j / m))
    P = np.array(pts); P = np.vstack([P, P[:1]]); s_ = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P[:, :2], axis=0), axis=1))]); return P, s_


def chain_link(C):
    """Two pitches (inner + outer link) centred on the origin, running along +z; instanced by bikeRig."""
    o = []; p = .0127
    def plate(z0, x, h, t):
        r = .0042; a_ = p / 2; pr = np.array([(-a_ - r, 0), (-a_, -h), (0, -h * .70), (a_, -h), (a_ + r, 0), (a_, h), (0, h * .70), (-a_, h)]) + (z0, 0)
        s_ = np.sign(x); V = [v3(x, a[1], a[0]) for a in pr] + [v3(x + s_ * t, a[1] * .9, a[0]) for a in pr]; n = 8; Q = [[n + i for i in q] for q in ((0, 1, 7), (1, 2, 6, 7), (2, 3, 5, 6), (3, 4, 5))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        P_ = hard(V, Q, 40, sw='steel', col=C['chaincol']); fn = np.cross(P_.V[P_.F[0, 1]] - P_.V[P_.F[0, 0]], P_.V[P_.F[0, 2]] - P_.V[P_.F[0, 0]])
        if fn[0] * s_ < 0: P_.F = P_.F[:, ::-1]; P_.N = -P_.N[:, ::-1]
        return P_
    for sg in (1, -1): o += [plate(-p / 2, sg * .0016, .0040, .0009), plate(p / 2, sg * .0025, .0041, .0009)]
    for z in (-p, 0): o.append(lathe([(.0036, -.0016), (.0036, .0016)], (0, 0, z), X, 5, 80, sw='steel', col=GRY))
    return o


# ================================================================= per-bike configuration
CFG = dict(
    torrent=dict(
        old_f=.110, old_r=.148, rimdepth=.024, rimsw='satin', rimcol=(.02, .02, .021), rimdec=(.55, .54, .52), acc=(.62, .10, .03), hub=(.020, .020, .022), spsw='steel', spcol=(.10, .10, .11), nip=(.62, .10, .03),
        rotor_f=.100, rotor_r=.100, rot_f=.0420, rot_r=.0585, carrier=BLK, cal=(.022, .022, .024), tread='dh', pitches=58,
        XL=.0730, rs=.0200, rl=.0262, fl=.046, lowtop=.366, crowns=((.5875, .0125), (.7125, .0110)), lowsw='gloss', lowcol=(.013, .013, .015), stan='kash', stancol=KASH, crowncol=(.022, .022, .024), forkdec=(.80, .78, .72),
        ht=(.604, .700), stem=(.7455, .048), rise=.033, barsw='satin', barcol=(.018, .018, .02), bardec=(.6, .6, .58), leverrot=50, grip=(.014, .0135, .013), collar=(.62, .10, .03),
        armx=(.0735, .0815), armsw='satin', armcol=(.018, .018, .019), armdec=(.5, .5, .5), ring=34, chainline=-.052, ringcol=(.02, .02, .022), pedcol=(.60, .095, .03), chaincol=(.42, .42, .43),
        cogs=[10, 12, 14, 16, 18, 21, 24], dx=.0043, cog=3, cogcol=(.50, .50, .51), bigcog=(.05, .05, .055), cage=.058, G=(.010, -.080),
        S=(-.611, .406), T=(-.373, .616), Rk=(-.213, .551), Fk=(-.226, .660), M=(.023, .700), body='frame', shock='coil', spring=(.78, .77, .74), rocker=(.60, .60, .61), rockersw='alu', decal=['#f2ece0', '#e9dcc0', '#1c1d1f']),
    kestrel=dict(
        old_f=.110, old_r=.148, rimdepth=.022, rimsw='satin', rimcol=(.018, .018, .019), rimdec=(.30, .30, .31), acc=(.50, .27, .07), hub=(.018, .018, .020), spsw='steel', spcol=(.12, .12, .13), nip=(.02, .02, .02),
        rotor_f=.100, rotor_r=.100, rot_f=.0420, rot_r=.0585, carrier=(.55, .55, .56), cal=(.05, .05, .053), tread='enduro', pitches=60,
        XL=.0715, rs=.0190, rl=.0250, fl=.037, lowtop=.366, crowns=((.569, .0140),), lowsw='gloss', lowcol=(.012, .013, .015), stan='kash', stancol=KASH, crowncol=(.016, .016, .018), forkdec=(.62, .62, .62),
        ht=(.586, .690), stem=(.7225, .042), rise=.034, barsw='satin', barcol=(.015, .015, .017), bardec=(.45, .45, .45), leverrot=48, grip=(.015, .0145, .014), collar=(.03, .03, .032),
        armx=(.0715, .0805), armsw='satin', armcol=(.014, .014, .016), armdec=(.35, .35, .35), ring=32, chainline=-.052, ringcol=(.018, .018, .02), pedcol=(.022, .022, .025), chaincol=(.50, .50, .52),
        cogs=[10, 12, 14, 16, 18, 21, 24, 28, 32, 37, 42, 48], dx=.0037, cog=5, cogcol=(.46, .46, .47), bigcog=(.40, .40, .42), cage=.086, G=(.020, -.128),
        S=(-.604, .395), T=(-.371, .628), Rk=(-.215, .573), Fk=(-.146, .628), M=(-.076, .409), body='rocker', shock='air', rocker=(.022, .022, .024), rockersw='ano', decal=['#eae6da', '#20262b', '#c9a45a']),
    rook=dict(
        old_f=.100, old_r=.135, rimdepth=.020, rimsw='ano', rimcol=(.022, .022, .024), rimdec=(.5, .5, .5), acc=(.70, .70, .71), hub=(.70, .70, .71), spsw='steel', spcol=(.62, .62, .63), nip=(.70, .70, .70),
        rotor_f=None, rotor_r=.080, rot_f=.0300, rot_r=.0500, carrier=(.62, .62, .63), cal=(.022, .022, .024), tread='dirt', pitches=64,
        XL=.0640, rs=.0160, rl=.0212, fl=.034, lowtop=.340, crowns=((.4625, .0130),), lowsw='gloss', lowcol=(.013, .013, .014), stan='steel', stancol=(.60, .60, .61), crowncol=(.018, .018, .02), forkdec=(.75, .74, .70),
        ht=(.479, .592), stem=(.6275, .046), rise=.082, barsw='alu', barcol=(.68, .69, .70), bardec=(.02, .02, .02), leverrot=40, grip=(.20, .105, .05), collar=None,
        armx=(.0690, .0770), armsw='gloss', armcol=(.012, .012, .013), armdec=(.6, .6, .6), ring=28, chainline=-.0490, ringcol=(.70, .70, .71), pedcol=(.022, .022, .024), chaincol=(.55, .55, .56),
        cogs=[13], dx=0, cog=0, cogcol=(.5, .5, .5), bigcog=(.5, .5, .5), saddle=[0, .690, -.285], decal=['#1b1c1e', '#e8dfc8', '#e6dcc2']),
    wren=dict(   # 20-inch dirt BMX: cromo frame, rigid fork, two-piece bar with a crossbar, 25:9, one U-brake
        old_f=.100, old_r=.110, rimdepth=.019, rimsw='ano', rimcol=(.60, .60, .61), rimdec=(.06, .06, .06), acc=(.60, .30, .06), hub=(.60, .30, .06), spsw='steel', spcol=(.05, .05, .055), nip=(.60, .30, .06),
        rotor_f=None, rotor_r=None, rot_f=.0300, rot_r=.0340, carrier=BLK, cal=(.022, .022, .024), tread='dirt', pitches=50,
        fl=.006, crowns=((.300, .012),), lowsw='gloss', lowcol=(.013, .013, .014),
        ht=(.318, .436), stem=(.474, .050), rise=.215, barsw='alu', barcol=(.62, .62, .63), bardec=(.02, .02, .02), leverrot=38, grip=(.30, .15, .045), collar=None,
        armx=(.0640, .0720), armsw='gloss', armcol=(.012, .012, .013), armdec=(.6, .6, .6), ring=25, chainline=-.0420, ringcol=(.60, .30, .06), pedcol=(.022, .022, .024), chaincol=(.62, .62, .63),
        cogs=[9], dx=0, cog=0, cogcol=(.5, .5, .5), bigcog=(.5, .5, .5), decal=['#f3efe4', '#1b1c1e', '#f0c24a']))


def frame_parts(B, C, A):
    H = B.H; bid = B.id; h0, h1 = C['ht']; bb = B.bb; o = []; sd = side
    if bid not in HT:
        k_ = bid == 'kestrel'; P = v3(*B.c['pivot']); hs = lambda st: (lambda q: (q[2], q[1]))(H(st))
        ht = Tube([H(h0), H(h0 + .02), H((h0 + h1) / 2), H(h1 - .018), H(h1)], [.0305, .0290, .0262, .0262, .0280], None, 2.2)
        if k_:
            dt = Tube(sd([hs(.632), (.225, .812), (.115, .668), (.018, .540), (-.060, .428), (-.150, .356)]), [.0225, .0265, .0290, .0305, .0345, .0350], [.0330, .0310, .0285, .0285, .0290, .0230], [2.4, 3.2, 4.2, 4.2, 4, 3], n=40)
            tt = Tube(sd([hs(.668), (.170, .884), (.010, .806), (-.150, .736), (-.290, .694)]), [.0225, .0235, .0225, .0190, .0165], [.0215, .0165, .0135, .0130, .0150], [2.4, 3.2, 3.6, 3.2, 2.4], n=36)
            st = Tube(sd([(-.148, .396), (-.222, .558), (-.300, .730)]), [.0215, .0185, .0180], [.0200, .0180, .0180], 2.1)
            blk = Poly([(-.215, .334), (-.178, .322), (-.110, .358), (-.060, .420), (-.095, .455), (-.140, .470), (-.180, .425), (-.205, .372)], 0, .0275, .008, .006)
        else:
            dt = Tube(sd([hs(.648), (.236, .846), (.134, .712), (.030, .574), (-.075, .440), (-.160, .362)]), [.0240, .0275, .0300, .0310, .0340, .0350], [.0340, .0330, .0305, .0290, .0290, .0230], [2.4, 3, 4.2, 4.6, 4.2, 3], n=40)
            tt = Tube(sd([hs(.676), (.175, .892), (.030, .808), (-.135, .748), (-.288, .714)]), [.0250, .0250, .0230, .0195, .0170], [.0250, .0185, .0145, .0135, .0160], [2.4, 3.4, 4, 3.4, 2.4], n=36)
            st = Tube(sd([(-.140, .405), (-.214, .556), (-.294, .732)]), [.0215, .0185, .0180], [.0200, .0180, .0180], 2.1)
            blk = Poly([(-.222, .340), (-.185, .326), (-.115, .352), (-.055, .418), (-.085, .452), (-.135, .480), (-.182, .435), (-.210, .378)], 0, .0275, .008, .006)
        M = S(*C['M']); F0 = S(*C['Fk']); R_ = S(*C['Rk'])
        solid = [ht, dt, tt, st, blk, Cyl(bb - X * .0365, bb + X * .0365, .0245, rnd=.002), Cyl(P - X * .0275, P + X * .0275, .0195, rnd=.002), Cyl(R_ - X * .0235, R_ + X * .0235, .0185, rnd=.002)]
        # gusset webs: head tube throat and seat-tube / top-tube corner
        hz = lambda s_, f: (lambda q: (q[2], q[1]))(H(s_, f)); 
        solid.append(Poly([hz(h0 + .015, -.02), hz(h1 - .02, -.02), hz(h1 - .04, -.085), hz(h0 + .045, -.085)], 0, .0125, .004, .004))
        solid.append(Poly([(-.215, .720), (-.285, .700), (-.262, .640), (-.245, .655)], 0, .0085, .003, .003))
        cuts = []
        if k_:
            # shock tunnel through the root of the down tube, open to the front triangle; ears carry the lower eye
            d = unit(F0 - M); R2 = np.column_stack([X, d, np.cross(X, d)]); cuts = [Box(M + d * .055, (.0170, .0820, .0275), R2, .010)]
            solid.append(Cyl(M - X * .029, M + X * .029, .0165, rnd=.003))
        else:
            solid.append(Poly([(.092, .826), (-.022, .786), (.000, .706), (.014, .690), (.034, .690), (.050, .712)], 0, .0235, .006, .003)); d = unit(F0 - M); R2 = np.column_stack([X, d, np.cross(X, d)])
            cuts = [Box(M + d * .012, (.0135, .055, .0270), R2, .006)]
        cuts += [Cyl(bb - X * .05, bb + X * .05, .0190)]
        fr = Sub(Union(.017, *solid), *cuts, k=.003)
        body = sdf_part(fr, .0021, 5200 if FAST else 9000, 'alu', mat='paint', name='frame'); o.append(body)
        # hardware
        o += [cyl(R_ - X * .0290, R_ + X * .0290, .0125, 16, sw='ano', col=BLK), cyl(M - X * (.030 if k_ else .0255), M + X * (.030 if k_ else .0255), .0060, 10, sw='steel', col=SIL)]
        for sg in (1, -1): o += pivot_cap(M + X * sg * (.0290 if k_ else .0235), sg, .0088, C, .003)
        # down-tube armour, ISCG + upper guide
        under = Tube(sd([(.030, .552) if not k_ else (.020, .520), (-.050, .440) if not k_ else (-.040, .424), (-.135, .352) if not k_ else (-.128, .352)]) + v3(0, -.0060, .0060), [.0270, .0310, .0300], [.0265, .0265, .0235], [4, 4, 3]); arm_ = Sub(under, Sub(under, Box((0, .40, -.02), (.05, .3, .3)), k=0) if False else dt, k=.0005)
        # keep only the belly half of the armour shell
        t_ = unit(v3(0, .62, .78)); belly = Box(v3(0, .446, -.050) + np.cross(t_, X) * -.024 * (-1 if np.cross(t_, X)[1] > 0 else 1), (.0215, .0185, .130), np.column_stack([X, np.cross(t_, X), t_]), .004)
        o.append(sdf_part(Sub(Union(0, _Inter(under, belly)), k=.001), .0018, 900, 'rubber', (.02, .02, .021), name='armour'))
        x = C['chainline']; rr = .0127 * C['ring'] / 2 / math.pi; a = math.radians(108); cz, cy = bb[2] + (rr + .010) * math.cos(a), bb[1] + (rr + .010) * math.sin(a)
        guide = Sub(Union(.004, Box((x, cy, cz), (.0095, .0105, .0190), rot_x(-math.radians(18)), .003), Tube([(x + .009, cy - .006, cz + .004), (-.036, bb[1] + .045, bb[2] + .030), (-.034, bb[1] + .024, bb[2] + .020)], .0030, .0085, 3)), Box((x, cy - .009, cz), (.0048, .0140, .04), rot_x(-math.radians(18)), .001))
        o.append(sdf_part(guide, .0012, 700, 'plastic', (.02, .02, .021), name='guide'))
        if not k_:   # DH bash slider
            pts = [(bb[2] + (rr + q) * math.cos(t), bb[1] + (rr + q) * math.sin(t)) for q, ts in ((-.016, np.linspace(-2.2, -.45, 9)), (.0065, np.linspace(-.45, -2.2, 9))) for t in ts]
            o.append(sdf_part(Union(.004, Poly(pts, x + .0090, .0032, .002, .001), Cyl((x + .0062, bb[1] - .045, bb[2] + .035), (-.034, bb[1] - .010, bb[2] + .010), .006)), .0014, 600, 'plastic', (.02, .02, .022), name='bash'))
        B.extras['dtport'] = None
        dl = [(.222, .828), (.134, .712), (.030, .574), (-.018, .512)] if not k_ else [(.205, .787), (.115, .668), (.018, .540), (-.030, .474)]
        o += side_decals([body], dl, .0400 if not k_ else .0330, 'brand', A, nu=44, nv=6)
        o += side_decals([body], [(.150, .877), (.085, .840)] if not k_ else [(.150, .874), (.085, .842)], .0165 if k_ else .0190, 'model', A, nu=12, nv=4)
        o += side_decals([body], [(.055, .822), (-.020, .787)] if not k_ else [(.055, .828), (-.020, .793)], .0085, 'sub', A, nu=14, nv=3)
        o += side_decals([body], [(-.252, .640), (-.276, .692)] if k_ else [(-.252, .642), (-.276, .694)], .015, 'bars', A, nu=10, nv=4)
        stt, std = (S(-.300, .730) if k_ else S(-.294, .732)), unit(S(-.300, .730) - S(-.222, .558))
    elif bid == 'wren':
        hs = lambda st: (lambda q: (q[2], q[1]))(H(st)); hz = lambda s_, f: (lambda q: (q[2], q[1]))(H(s_, f)); ax = B.ax_r; bz, by = bb[2], bb[1]; dx_ = .0560
        ht = Tube([H(h0), H(h0 + .014), H((h0 + h1) / 2), H(h1 - .012), H(h1)], [.0262, .0236, .0224, .0224, .0242], None, 2)
        dt = Tube(sd([hs(h0 + .030), ((hs(h0)[0] + bz) / 2, (hs(h0)[1] + by) / 2 + .012), (bz + .010, by + .010)]), [.0185, .0195, .0200], None, 2, n=24); tt = Tube(sd([hs(h1 - .022), (.060, .560), (bz - .052, by + .175)]), [.0160, .0160, .0148], None, 2, n=24)
        st = Tube(sd([(bz, by), (bz - .036, by + .105), (bz - .070, by + .205)]), [.0165, .0160, .0164], None, 2); shell = Cyl(bb - X * .0340, bb + X * .0340, .0245, rnd=.0015)
        ss = Tube([(.0125, by + .168, bz - .054), (.0330, by + .150, bz - .086), (.0400, by + .118, bz - .140), (.0470, by + .046, bz - .245), (.0545, ax[1] + .020, ax[2] + .026)], [.0082, .0078, .0074, .0070, .0068], None, 2, n=36)
        cs = Tube([(.0240, by, bz - .010), (.0390, by - .002, bz - .058), (.0420, by - .008, bz - .115), (.0480, by - .022, bz - .235), (.0545, ax[1] + .003, ax[2] + .034)], [.0092, .0070, .0072, .0074, .0070], [.0100, .0105, .0102, .0090, .0085], 2.2, n=36)
        dr = Sub(Poly([(ax[2] + .050, ax[1] - .009), (ax[2] + .048, ax[1] + .013), (ax[2] + .030, ax[1] + .032), (ax[2] + .012, ax[1] + .028), (ax[2] - .016, ax[1] + .013), (ax[2] - .022, ax[1] - .012), (ax[2] + .010, ax[1] - .015)], dx_ - .0005, .0036, .004, .001))
        g = Poly([hz(h0 + .012, -.018), hz(h0 + .032, -.075), hz(h0 + .020, -.088), hz(h0 + .002, -.020)], 0, .0025, .002, .001); br = Cyl((-.036, by + .128, bz - .122), (.036, by + .128, bz - .122), .0060)
        main = Union(.0045, ht, dt, tt, st, shell, g); weld = [Weld(ht, dt, .0032), Weld(ht, tt, .0030), Weld(st, tt, .0028), Weld(shell, dt, .0030), Weld(shell, st, .0028)]
        fr = Sub(Union(.0035, main, Union(.005, SymX(Union(.006, ss, cs, dr))), br, *weld), Cyl(bb - X * .05, bb + X * .05, .0190), k=.002)
        body = sdf_part(fr, .0017, 5200 if FAST else 9500, 'alu', mat='paint', name='frame'); o.append(body); p0, p2 = hs(h0 + .030), (bz + .010, by + .010); pm = ((hs(h0)[0] + bz) / 2, (hs(h0)[1] + by) / 2 + .012); mid = lambda t: tuple(p0[i] + (p2[i] - p0[i]) * t + (pm[i] - (p0[i] + p2[i]) / 2) * 4 * t * (1 - t) for i in (0, 1))
        o += side_decals([body], [mid(.16), mid(.5), mid(.86)], .0270, 'brand', A, nu=40, nv=6) + side_decals([body], [(.045, .5535), (-.030, .521)], .0115, 'sub', A, nu=10, nv=3)
        for sg in (1, -1): o += [cyl((sg * (dx_ + .003), ax[1], ax[2]), (sg * (dx_ + .0115), ax[1], ax[2]), .0095, 6, .0008, sw='steel', col=SIL), cyl((sg * (dx_ + .003), ax[1], ax[2]), (sg * (dx_ + .0045), ax[1], ax[2]), .0125, 16, 0, sw='steel', col=GRY)]
        # U-brake behind the seat stays: two arms on bosses, pads on the rim, straddle wire up to one housing
        d = unit(v3(0, by + .118, bz - .140) - ax); rm = ax + d * (.255 - .0555 - .006); t_ = np.cross(X, d); up = d
        for sg in (1, -1):
            piv = rm - d * .034 + X * sg * .0430 + t_ * .010; padp = rm + X * sg * .0215; tipp = rm + d * .070 + X * sg * .0190 + t_ * .012
            o += [cyl(piv - t_ * .012, piv + t_ * .020, .0085, 14, sw='ano', col=C['acc']), sweep(catmull([piv + t_ * .014, piv + d * .040 + X * sg * .004 + t_ * .016, tipp], 14), .0052, 8, sw='gloss', col=C['cal']), part_box(padp + X * sg * .0045, (.0048, .0052, .0230), np.column_stack([X, d, t_]), sw='rubber', col=(.45, .05, .03)), cyl(padp + X * sg * .008, padp + X * sg * .024 + t_ * .012, .0035, 8, sw='steel', col=SIL), sweep([tipp, rm + d * .098 + t_ * .012], .0009, 5, sw='steel', col=SIL)]
        B.ubrake = rm + d * .098 + t_ * .012
        stt, std = S(bz - .070, by + .205), unit(S(bz - .070, by + .205) - S(bz - .036, by + .105))
    else:
        hs = lambda st: (lambda q: (q[2], q[1]))(H(st)); hz = lambda s_, f: (lambda q: (q[2], q[1]))(H(s_, f))
        ht = Tube([H(h0), H(h0 + .014), H((h0 + h1) / 2), H(h1 - .012), H(h1)], [.0265, .0238, .0225, .0225, .0245], None, 2)
        dt = Tube(sd([hs(.512), (.060, .550), (-.140, .325)]), [.0190, .0200, .0215], [.0225, .0195, .0190], [2, 2.2, 2.4], n=24); tt = Tube(sd([hs(.570), (.040, .698), (-.222, .512)]), [.0165, .0165, .0150], [.0190, .0165, .0140], [2, 2.2, 2.2], n=24)
        st = Tube(sd([(-.140, .315), (-.186, .425), (-.236, .545)]), [.0170, .0165, .0168], None, 2); shell = Cyl(bb - X * .0365, bb + X * .0365, .0235, rnd=.0015); dx_ = .0665
        ss = Tube([(.0125, .505, -.222), (.034, .490, -.250), (.0425, .462, -.300), (.052, .412, -.412), (.0655, .362, -.512)], [.0085, .0080, .0076, .0074, .0070], [.0085, .0085, .0085, .0080, .0075], 2, n=36); cs = Tube([(.0235, .315, -.158), (.0385, .3175, -.205), (.0430, .3210, -.262), (.0530, .3290, -.400), (.0655, .3350, -.505)], [.0095, .0062, .0070, .0078, .0070], [.0105, .0115, .0110, .0095, .0085], 2.2, n=36)
        ax = B.ax_r; dr = Sub(Poly([(ax[2] + .042, ax[1] - .010), (ax[2] + .040, ax[1] + .014), (ax[2] + .022, ax[1] + .034), (ax[2] + .006, ax[1] + .030), (ax[2] - .020, ax[1] + .013), (ax[2] - .024, ax[1] - .013), (ax[2] + .010, ax[1] - .016)], dx_ - .0005, .0040, .004, .001))
        g = Poly([hz(h0 + .012, -.018), hz(.512, -.085), hz(.500, -.100), hz(h0 + .002, -.020)], 0, .0025, .002, .001)
        br = Cyl((-.040, .3195, -.198), (.040, .3195, -.198), .0065)
        main = Union(.0045, ht, dt, tt, st, shell, g); weld = [Weld(ht, dt, .0032), Weld(ht, tt, .0030), Weld(st, tt, .0028), Weld(shell, dt, .0030), Weld(shell, st, .0028)]
        rear = Union(.005, SymX(Union(.007, ss, cs, dr)))
        fr = Sub(Union(.0035, main, rear, *weld), Cyl(bb - X * .05, bb + X * .05, .0190), k=.002)
        body = sdf_part(fr, .0018, 5200 if FAST else 9500, 'alu', mat='paint', name='frame'); o.append(body)
        o += side_decals([body], [(.215, .724), (.085, .578), (-.050, .426)], .0300, 'brand', A, nu=40, nv=6) + side_decals([body], [(.02, .684), (-.055, .631)], .0120, 'sub', A, nu=10, nv=3)
        for sg in (1, -1):   # axle nuts + chain tensioners
            o += [cyl((sg * (dx_ + .003), ax[1], ax[2]), (sg * (dx_ + .0105), ax[1], ax[2]), .0095, 6, .0008, sw='steel', col=SIL), cyl((sg * (dx_ + .003), ax[1], ax[2]), (sg * (dx_ + .0045), ax[1], ax[2]), .0125, 16, 0, sw='steel', col=GRY), sweep([(sg * (dx_ + .001), ax[1], ax[2] - .012), (sg * (dx_ + .001), ax[1], ax[2] - .034)], .0025, 6, sw='steel', col=SIL)]
        stt, std = S(-.236, .545), unit(S(-.236, .545) - S(-.186, .425))
    # headset cups, BB cups, seat collar
    o += [lathe([(.0170, -.0005), (.0300 if bid not in HT else .0262, -.0005), (.0312 if bid not in HT else .0272, .003), (.0305 if bid not in HT else .0265, .0085), (.02, .0085)], H(h0 - .0030), B.up, 24, 30, sw='ano', col=BLK), lathe([(.02, -.006), (.0285 if bid not in HT else .0250, -.006), (.0285 if bid not in HT else .0250, .001), (.0200, .0070), (.015, .0070)], H(h1), B.up, 24, 30, sw='ano', col=C['acc'])]
    for sg in (1, -1): o.append(lathe([(.0150, 0), (.0225, 0), (.0225, .0045), (.0200, .0065), (.0150, .0065)], bb + X * sg * .036, X * sg, 20, 25, sw='ano', col=C['acc']))
    o.append(lathe([(.0170, -.011), (.0218, -.011), (.0224, -.010), (.0224, .001), (.0215, .002), (.0165, .002)], stt, std, 20, 30, sw='ano', col=BLK)); o.append(bolt(stt + std * -.0045 + v3(.012, 0, -.0215), X, .0030, .004, 8)); o.append(cyl(stt + std * -.0045 + v3(-.012, 0, -.0215), stt + std * -.0045 + v3(.012, 0, -.0215), .0042, 8, sw='ano', col=BLK))
    # seatpost + saddle
    sad = v3(*C.get('saddle', B.c['saddle'])); clampY = sad[1] - .046; ln = (clampY - stt[1]) / std[1]; top = stt + std * ln
    if bid in HT: o.append(cyl(stt, top, .0136, 16, sw='ano', col=BLK))
    else: o += [lathe([(.0170, 0), (.0198, .0005), (.0198, .010), (.0180, .0125), (.0150, .0125)], stt + std * .001, std, 20, 30, sw='satin', col=BLK), cyl(stt, top, .0152, 18, sw='satin' if bid == 'torrent' else 'kash', col=BLK if bid == 'torrent' else (.025, .025, .027))]
    head = Union(.006, Tube([top - std * .020, top + std * .002], .0165, None, 2, rnd=True), Box(top + v3(0, .0005, 0), (.0290, .0065, .0165), rnd=.004), Cyl(top + v3(0, -.004, .019), top + v3(0, .009, .019), .0045), Cyl(top + v3(0, -.004, -.019), top + v3(0, .009, -.019), .0045))
    o.append(sdf_part(head, .0013, 600, 'ano', BLK, name='clamp')); o += saddle(sad, top, C, bid, A)
    B.extras['saddle'] = sad.tolist(); return o, body


class _Inter(Sdf):
    def __init__(s, a, b): s.a, s.b = a, b
    def bb(s): (a0, a1), (b0, b1) = s.a.bb(), s.b.bb(); return np.maximum(a0, b0), np.minimum(a1, b1)
    def ev(s, P): return np.maximum(s.a(P), s.b(P))


def rot_x(a): c, s_ = math.cos(a), math.sin(a); return np.array([[1, 0, 0], [0, c, -s_], [0, s_, c]])
def rot_axis(d, a): d = unit(d); K = np.array([[0, -d[2], d[1]], [d[2], 0, -d[0]], [-d[1], d[0], 0]]); return np.eye(3) + math.sin(a) * K + (1 - math.cos(a)) * K @ K


def saddle(c, clamp, C, bid, A):
    """Short, flat, kick-tailed gravity saddle; c is the seating point."""
    q = lambda z, y, x=0.: c + v3(x, y, z)
    pts = [q(.150, -.016), q(.128, -.0135), q(.070, -.0150), (q(.010, -.0165)), q(-.040, -.0185), q(-.078, -.0140), q(-.104, -.0050)]
    top = Tube(pts, [.0150, .0185, .0220, .0340, .0570, .0660, .0430], [.0120, .0140, .0165, .0190, .0205, .0165, .0100], [2.2, 2.3, 2.4, 2.4, 2.4, 2.3, 2.1], rnd=True, n=40)
    shell = Sub(top, Tube([q(.105, .0035), q(.03, .0030), q(-.06, .0035), q(-.125, .014)], [.0035, .0070, .0075, .0040], [.0055, .0065, .0065, .0050], 2, rnd=True), Box(q(0, -.060), (.2, .0330, .2), rnd=.001), k=.006)
    o = [sdf_part(shell, .0018, 1400, 'satin', (.020, .020, .021), name='saddle')]
    cz = clamp[2] - c[2]
    for sg in (1, -1): o.append(sweep(catmull([q(.098, -.026, sg * .006), q(.080, -.032, sg * .015), q(cz + .032, -.0460, sg * .0215), q(cz - .038, -.0460, sg * .0215), q(-.082, -.034, sg * .0255), q(-.094, -.022, sg * .027)], 18), .0035, 7, sw='steel', col=GRY if bid not in HT else SIL))
    o.append(surf(lambda u, v: q(-.092 - .016 * (1 - (2 * u - 1) ** 2) - .0145 - .003 * v, -.0165 + .012 * v, (u - .5) * -.052 * -1), 8, 2, A['bar'], sw='decal', col=(.5, .5, .5), mat='parts')) if False else None
    return [p for p in o if p]


def fork_parts(B, C, A):
    if B.id == 'wren': return bmx_fork(B, C, A)
    up_, lo = [], []; XL, rs, rl, fl, off = C['XL'], C['rs'], C['rl'], C['fl'], B.c['forkOffset']; q = lambda x, s_, f: v3(x, s_, f); h0, h1 = C['ht']; dual = len(C['crowns']) == 2
    cb = C['crowns'][0][0] - C['crowns'][0][1]
    for i, (s0, hh) in enumerate(C['crowns']):
        a0, a1 = s0 - hh, s0 + hh; steer_ = Cyl(q(0, a0 + .001, 0), q(0, a1 + (.0035 if not i else 0), 0), .0265 if B.id not in HT else .0235, rnd=.003)
        legs = Cyl(q(XL, a0 - (.004 if not dual else .002), fl), q(XL, a1 + (.006 if not dual else .002), fl), rs + .0065, rnd=.003)
        arm = Tube([q(0, s0, .004), q(XL * .45, s0 - (.002 if not dual else 0), fl * .55 + .006), q(XL, s0, fl)], [.0210, .0175, .0200], [hh * .95] * 3, 4, lat=(-fl, 0, XL)); web = Box(q(0, s0, fl * .45), (.030, hh * .80, .018), rnd=.004)
        sl = Box(q(XL + rs + .006, s0, fl - .002), (.008, .03, .0010), rnd=.0002)
        cr = Sub(Union(.009, steer_, SymX(Union(.007, legs, arm)), web), *([SymX(sl)] if dual else [Tube([q(-.045, a0 - .004, fl * .5), q(0, a0 - .002, fl * .42), q(.045, a0 - .004, fl * .5)], .010, .008, 2.5)]), *([Cyl(q(0, s0 - .02, fl * .62 + .004), q(0, s0 + .02, fl * .62 + .004), .0085)] if dual else []), k=.002)
        up_.append(sdf_part(cr, .0015, 1300, 'satin', C['crowncol'], name='crown'))
        if dual: up_ += [bolt(q(sg * (XL + rs - .001), s0 + e * hh * .45, fl + .0075 + .009), -Z * 0 + v3(sg * .2, 0, 1), .0034, .004, 8) for sg in (1, -1) for e in (-1, 1)]
    top = (C['crowns'][-1][0] + C['crowns'][-1][1]) + (.004 if dual else .006)
    for sg in (1, -1):
        up_.append(lathe([(rs - .003, -.0), (rs, .002), (rs, top - .150), (0, top - .150)], q(sg * XL, .150, fl), Y, 22, 40, sw=C['stan'], col=C['stancol'])); kn = C['acc'] if sg < 0 else BLK
        up_.append(lathe([(rs + .001, 0), (rs + .001, .003), (rs - .003, .0045), (rs * .62, .0045), (rs * .60, .0115), (rs * .50, .0130), (0, .0130)], q(sg * XL, top, fl), Y, 18, 28, sw='ano', col=kn))
    up_.append(cyl(q(0, C['crowns'][0][0], 0), q(0, C['stem'][0] - .015, 0), .0143, 14, sw='alu', col=DGR))
    if dual: # rubber bumpers that meet the frame at full lock
        for sg in (1, -1): up_.append(lathe([(rs, 0), (rs + .0045, .002), (rs + .0045, .020), (rs, .022)], q(sg * XL, h0 + .025, fl), Y, 16, 40, sw='rubber', col=RUB))
    # ---- lowers
    lt = C['lowtop']; legpts = [q(XL, lt, fl), q(XL, lt - .02, fl), q(XL, .075, fl), q(XL, .012, off * .6 + fl * .4), q(XL - .001, -.022, off)]
    leg = Tube(legpts, [rl + .0012, rl, rl * .96, rl * .82, .0135], [rl + .0012, rl, rl * .97, rl * .88, .0165], [2, 2, 2, 2.3, 2.4], n=30); R = B.c['rF']; ar = R + .020
    inner = C['old_f'] / 2 - .0005; boss = Cyl(q(inner, 0, off), q(XL + .008, 0, off), .0165, rnd=.002)
    arch = Tube([q(XL - .004, lt - .040, fl + rl * .62), q(XL - .010, lt - .004, fl + rl + .010), q(XL * .62, ar + .004, fl + rl + .018), q(0, ar + .011, fl + rl + .020), q(-XL * .62, ar + .004, fl + rl + .018), q(-XL + .010, lt - .004, fl + rl + .010), q(-XL + .004, lt - .040, fl + rl * .62)], [.0190, .0165, .0135, .0130, .0135, .0165, .0190], [.0075, .0062, .0058, .0062, .0058, .0062, .0075], 3.2, lat=(0, 1, .25), n=44)
    pk = SymX(Tube([q(XL * .88, lt - .018, fl + rl + .006), q(XL * .30, ar + .004, fl + rl + .024)], [.0050, .0030], [.0040, .0030], 2.4, rnd=True))
    parts = [SymX(Union(.010, leg, boss)), arch]
    tz = C['rotor_f']
    if tz: ang = math.radians(141); cdir = v3(0, math.sin(ang), math.cos(ang)); cc = q(C['rot_f'], 0, off) + cdir * (tz - .009); tdir = np.cross(X, cdir); parts += [Tube([q(XL - .004, .050 + e, fl - .012), cc + cdir * .010 + tdir * t + X * .0215], .0072, .0075, 3, rnd=True) for e, t in ((-.022, .0300), (.040, -.0270))]
    lower = Sub(Union(.009, *parts), pk, Cyl(q(-.1, 0, off), q(.1, 0, off), .0075), k=.003)
    lw = sdf_part(lower, .0019, 2600 if FAST else 4200, C['lowsw'], C['lowcol'], name='lowers'); lo.append(lw)
    for sg in (1, -1):
        lo.append(lathe([(rs + .0005, .0075), (rs + .0040, .0075), (rl - .0005, .0030), (rl + .0016, .0010), (rl + .0016, -.004)][::-1], q(sg * XL, lt + .001, fl), Y, 24, 35, sw='rubber', col=(.018, .018, .018)))
        lo.append(lathe([(.0085, 0), (.0085, .003), (.0050, .003), (.0045, .001), (0, .001)], q(sg * (XL - .001), -.034, off - .001), -Y, 12, 30, sw='ano', col=C['acc'])) 
        O = (lambda u, v: q(.16, .110 + u * .185, fl + (v - .5) * .0245)) if sg > 0 else (lambda u, v: q(-.16, .110 + u * .185, fl - (v - .5) * .0245))
        lo.append(ray_decal([lw], O, v3(-sg, 0, 0), 'fork', A, 26, 7, mat='parts', col=C['forkdec']))
        O2 = (lambda u, v: q(.16, .312 + u * .022, fl + (v - .5) * .020)) if sg > 0 else (lambda u, v: q(-.16, .312 + u * .022, fl - (v - .5) * .020)); lo.append(ray_decal([lw], O2, v3(-sg, 0, 0), 'badge', A, 5, 5, mat='parts', col=C['forkdec']))
    lo += [cyl(q(-XL - .0095, 0, off), q(XL + .0090, 0, off), .0072, 14, sw='ano', col=BLK), lathe([(.0110, 0), (.0110, .003), (.0095, .0045), (.0050, .0045), (.0046, .001), (0, .001)], q(XL + .008, 0, off), X, 16, 25, sw='ano', col=C['acc']), lathe([(.0110, 0), (.0110, .003), (.0095, .0045), (.0050, .0045), (.0046, .001), (0, .001)], q(-XL - .008, 0, off), -X, 16, 25, sw='ano', col=C['acc'])]
    if tz:
        cal, hp, hd = caliper(cc, cdir, C, 'front'); lo += cal
        g = q(XL + .003, lt - .050, fl - rl - .0028); pth = [hp, hp + unit(hd) * .018, q(XL - .006, .130, fl - rl - .006), q(XL + .002, .22, fl - rl - .0035), g]; lo.append(sweep(catmull(pth, 18), .0025, 6, sw='plastic', col=BLK)); lo += [part_box(q(XL + .001, z, fl - rl - .002), (.0055, .0045, .0050), sw='plastic', col=(.02, .02, .02)) for z in (lt - .055, .19)]
        B.hoseF = (g, Y)
    return up_, lo


def bmx_fork(B, C, A):
    """Two tapered legs, a crown and a steerer, all one piece: nothing slides."""
    q = lambda x, s_, f: v3(x, s_, f); off = B.c['forkOffset']; s0, hh = C['crowns'][0]; leg = Tube([q(.0330, s0 + .004, .004), q(.0480, s0 - .016, .005), q(.0535, s0 - .060, .007), q(.0560, .120, off * .55), q(.0560, .020, off * .98)], [.0150, .0158, .0152, .0125, .0095], None, 2, n=36)
    drop = Poly([(off - .013, -.014), (off + .011, -.014), (off + .015, .004), (off + .009, .034), (off - .009, .036), (off - .015, .006)], .0560, .0038, .005, .001)
    fk = Sub(Union(.006, SymX(Union(.005, leg, drop)), Cyl(q(0, s0 - hh, 0), q(0, s0 + hh, 0), .0215, rnd=.003), Tube([q(-.034, s0, .003), q(0, s0 + .001, .002), q(.034, s0, .003)], .0135, None, 2)), Cyl(q(-.1, 0, off), q(.1, 0, off), .0072), k=.002)
    lw = sdf_part(fk, .0016, 2600 if FAST else 4200, C['lowsw'], C['lowcol'], name='fork'); lo = [lw]
    for sg in (1, -1):
        lo += [cyl(q(sg * .0590, 0, off), q(sg * .0680, 0, off), .0095, 6, .0008, sw='steel', col=SIL), cyl(q(sg * .0590, 0, off), q(sg * .0605, 0, off), .0125, 16, 0, sw='steel', col=GRY)]
        O = (lambda u, v: q(.16, .135 + u * .075, .0145 + (v - .5) * .0150)) if sg > 0 else (lambda u, v: q(-.16, .135 + u * .075, .0145 - (v - .5) * .0150)); lo.append(ray_decal([lw], O, v3(-sg, 0, 0), 'fork', A, 16, 6, mat='parts', col=(.75, .74, .70)))
    return [cyl(q(0, s0, 0), q(0, C['stem'][0] - .015, 0), .0143, 14, sw='alu', col=DGR)], lo


def cockpit(B, C, A):
    """Bar, stem, grips, levers, shifter - steer-frame coordinates. Also returns the grip frames and hose exits."""
    o = []; sc, fs = C['stem']; rise = C['rise']; gx = .335 if B.id not in HT else .315 if B.id == 'rook' else .298; end = B.c['grips']['x']; ub, bk = math.tan(math.radians(5 if B.id not in HT else 3)), math.tan(math.radians(8 if B.id not in HT else 9)); x0 = .125
    q = lambda x, s_, f: v3(x, s_, f); tip = lambda x: q(x, sc + rise + (x - x0) * ub, fs - (x - x0) * bk); half = [q(.042, sc, fs), q(.060, sc + rise * .12, fs), q(.105, sc + rise * .88, fs - .001), tip(.135), tip(.20), tip(end - .002)]
    if B.id == 'wren': x0 = .172; half = [q(.040, sc, fs), q(.058, sc + .010, fs), q(.082, sc + rise * .26, fs - .001), q(.139, sc + rise * .86, fs - .002), q(.156, sc + rise * .965, fs - .001), tip(.182), tip(.23), tip(end - .002)]
    pts = [p * v3(-1, 1, 1) for p in half[::-1]] + half; P = catmull(pts, 44 if B.id != 'wren' else 72); r = np.interp(np.abs(P[:, 0]), [0, .034, .13, .20, 1], [.0175, .0175, .0130, .0111, .0111]) if B.id not in HT else np.full(len(P), .0112)
    if B.id in HT: r = np.interp(np.abs(P[:, 0]), [0, .030, .055, 1], [.0159, .0159, .0111, .0111])
    bar = sweep(P, r, 12, True, 60, sw=C['barsw'], col=C['barcol']); o.append(bar)
    if B.id == 'wren': cy = sc + rise * .66; cxx = .1195; o.append(cyl(q(-cxx, cy, fs - .0016), q(cxx, cy, fs - .0016), .0086, 14, sw=C['barsw'], col=C['barcol'])); o.append(cyl(q(-.062, cy, fs - .0016), q(.062, cy, fs - .0016), .0165, 18, .003, sw='pad', col=(.03, .03, .032)))      # crossbar, and a pad on it
    o.append(ray_decal([bar], lambda u, v: q(-.120 + u * .072 if False else (.118 if B.id != 'wren' else .180) + u * .062, sc + rise + .004 + (v - .5) * .0125 + (u * .062) * ub, .2), -Z, 'bar', A, 10, 3, mat='parts', col=C['bardec']))
    # stem
    rc = r[len(r) // 2] + .0062; h1 = C['ht'][1]; s0 = h1 + (.0075 if B.id not in HT else .0135)
    clampc = Cyl(q(-.0260, sc, fs), q(.0260, sc, fs), rc, rnd=.003)
    if B.id == 'torrent':
        t0 = C['crowns'][1][0] + C['crowns'][1][1]; st = Union(.008, clampc, SymX(Box(q(.0185, (t0 + sc) / 2 - .002, fs * .52), (.0085, (sc - t0) / 2 + .004, fs * .50), rnd=.004)), Box(q(0, t0 + .0050, fs * .45), (.026, .0048, .026), rnd=.003))
        o += [bolt(q(sg * .0190, sc + .0080, z), Y, .0045, .004, 12) for sg in (1, -1) for z in (fs * .18,)]
        o.append(lathe([(.0155, 0), (.0155, .003), (.0130, .0045), (.0045, .0045), (.0040, .002), (0, .002)], q(0, t0 + .001, 0), Y, 18, 28, sw='ano', col=C['acc']))
    else:
        s1 = 2 * sc - s0; st = Union(.008, clampc, Cyl(q(0, s0, 0), q(0, s1, 0), .0195, rnd=.0025), Box(q(0, sc, fs * .5), (.0165, .0135, fs * .45), rnd=.005), Cyl(q(-.013, sc + .010, -.0205), q(.013, sc + .010, -.0205), .0050), Cyl(q(-.013, sc - .010, -.0205), q(.013, sc - .010, -.0205), .0050))
        o += [bolt(q(.012, sc + e * .010, -.0205), X, .0030, .003, 8) for e in (1, -1)]; o.append(lathe([(.0150, 0), (.0165, .001), (.0160, .003), (.0050, .0045), (.0045, .002), (0, .002)], q(0, s1, 0), Y, 18, 28, sw='ano', col=C['acc']))
        if B.id in HT: o.append(cyl(q(0, h1 + .0065, 0), q(0, s0 + .001, 0), .0178, 18, sw='ano', col=C['acc']))
    st = Sub(st, Box(q(0, sc, fs + .0015), (.03, .05, .0008), rnd=.0002), *([Box(q(0, sc, fs), (.0105, .05, .045), rnd=.002)] if B.id not in HT else []), k=.001)
    o.append(sdf_part(st, .0012, 1300, 'ano', BLK if B.id not in HT else (.70, .70, .71), name='stem')); o += [bolt(q(sx * .0185, sc + e * (rc - .0035), fs + rc * .55), Z, .0032, .0045, 10) for sx in (1, -1) for e in (1, -1)]
    # grips and controls
    e1 = unit(tip(.4) - tip(.3)); G = tip(gx); e2 = unit(Y - e1 * (e1 @ Y)); e3 = np.cross(e1, e2); RG = np.column_stack([e1, e2, e3]); L = end - gx; W = lambda x, y, z: G + RG @ v3(x, y, z); rb = np.eye(3) if False else rot_axis(e1, math.radians(C['leverrot'])); WL = lambda x, y, z: G + rb @ (RG @ v3(x, y, z)); RL = rb @ RG
    ribs = []; x = -.055
    while x < L - .014: ribs += [(.0146, x), (.0161, x + .0006), (.0161, x + .0046), (.0146, x + .0054)]; x += .0074
    g0 = -.066
    if C['collar'] is not None:
        gp = [(.0112, g0 + .008), (.0168, g0 + .008), (.0168, g0 + .010)] + ribs + [(.0165, L - .010), (.0165, L - .001), (.0150, L + .001), (0, L + .001)]
        left = [lathe(gp, G, e1, 14, 28, sw='rubber', col=C['grip']), lathe([(.0112, g0 - .001), (.0164, g0 - .001), (.0172, g0), (.0172, g0 + .0075), (.0164, g0 + .0085), (.0112, g0 + .0085)], G, e1, 20, 28, sw='ano', col=C['collar']), bolt(W(g0 + .004, -.0165, .003), -e2, .0024, .002, 8)]
    else:
        gp = [(.0112, g0), (.0200, g0), (.0230, g0 + .001), (.0230, g0 + .003), (.0160, g0 + .005)] + ribs + [(.0160, L - .008), (.0180, L - .004), (.0180, L + .001), (0, L + .003)]; left = [lathe(gp, G, e1, 14, 28, sw='rubber', col=C['grip'])]
    def lever():
        body = Union(.006, Tube([WL(-.162, -.003, .024), WL(-.120, -.004, .027), WL(-.080, -.006, .032)], [.0085, .0105, .0098], None, 2.3, rnd=True, lat=tuple(rb @ e2)), Cyl(WL(-.106, 0, 0), WL(-.092, 0, 0), .0168, rnd=.002), Box(WL(-.099, -.002, .017), (.0068, .0075, .012), RL, .002), Box(WL(-.128, .006, .027), (.0235, .0045, .0092), RL, .003), Tube([WL(-.088, -.006, .034), WL(-.086, -.012, .044)], [.0085, .0065], None, 2, rnd=True))
        blade = Union(.003, Tube([WL(-.112, -.0125, .043), WL(-.086, -.013, .046), WL(-.060, -.014, .058), WL(-.030, -.015, .062), WL(-.006, -.015, .0585), WL(.006, -.015, .0640)], [.0060, .0065, .0062, .0066, .0070, .0055], [.0045, .0052, .0036, .0034, .0032, .0036], 2.8, lat=tuple(rb @ e2), rnd=True, n=30))
        blade = Sub(blade, *[Cyl(WL(-.044 + i * .010, -.030, .0605), WL(-.044 + i * .010, .004, .0605), .0022) for i in range(0)], k=.001) if False else blade
        return [sdf_part(body, .0012, 900, 'gloss', C['cal'], name='master'), sdf_part(blade, .0009, 460, 'ano', C.get('blade', (.020, .020, .022)), name='blade'), lathe([(.0055, 0), (.0055, .0015), (.0030, .0015), (.0028, 0), (0, 0)], WL(-.086, -.0205, .045), -(rb @ e2), 10, 25, sw='ano', col=C['acc']), cyl(WL(-.172, -.003, .0235), WL(-.158, -.003, .024), .0042, 8, sw='ano', col=BLK), bolt(WL(-.099, -.0140, .010), -(rb @ e2), .0030, .003, 8)]
    mir = lambda ps: [p.mirror() for p in ps]; hx = (WL(-.172, -.003, .0235), -e1); m3 = v3(-1, 1, 1); ex = {'brakeL': hx, 'brakeR': (hx[0] * m3, hx[1] * m3)}; o += left + mir(left); lv = lever()
    if B.id not in HT:
        o += lv + mir(lv)
        rs_ = rot_axis(e1, math.radians(20)); WS = lambda x, y, z: G + rs_ @ (RG @ v3(x, y, z)); RS = rs_ @ RG
        pod = Union(.004, Box(WS(-.128, -.0240, .006), (.0210, .0085, .0165), RS, .005), Cyl(WS(-.122, -.036, .006), WS(-.122, -.012, .006), .0145, rnd=.004), Cyl(WS(-.122, 0, 0), WS(-.112, 0, 0), .0160, rnd=.002), Tube([WS(-.110, -.0330, -.002), WS(-.088, -.0345, -.014), WS(-.070, -.0300, -.019)], [.0030, .0035, .0050], [.0060, .0060, .0075], 3, lat=tuple(rs_ @ e2), rnd=True), Tube([WS(-.112, -.0400, .016), WS(-.092, -.0400, .024), WS(-.078, -.0360, .026)], [.0025, .0030, .0040], [.0050, .0050, .0060], 3, lat=tuple(rs_ @ e2), rnd=True))
        sh = [sdf_part(pod, .0013, 800, 'plastic', (.022, .022, .024), name='shifter')]; o += mir(sh); ex['shift'] = (WS(-.149, -.024, .006) * m3, -e1 * m3)
        if B.id == 'kestrel': 
            dl = Union(.004, Cyl(WS(-.120, 0, 0), WS(-.110, 0, 0), .0160, rnd=.002), Box(WS(-.115, -.0200, .003), (.0080, .0090, .0110), RS, .003), Tube([WS(-.112, -.0290, .002), WS(-.092, -.0300, -.012), WS(-.066, -.0270, -.018)], [.0032, .0038, .0052], [.0070, .0070, .0090], 3, lat=tuple(rs_ @ e2), rnd=True)); o.append(sdf_part(dl, .0013, 550, 'ano', BLK, name='dropper')); ex['drop'] = (WS(-.125, -.022, .006), -e1)
    else: o += mir(lv); ex.pop('brakeL')
    return o, G, RG, ex


def rear_end(B, C, A):
    """Swingarm, seatstay, rocker, shock, derailleur, rear caliper: bike-space parts per node."""
    P = v3(*B.c['pivot']); ax = B.ax_r; k_ = B.id == 'kestrel'; Sp, T, R_, F0, M = [S(*C[k]) for k in ('S', 'T', 'Rk', 'Fk', 'M')]; xd = .0745; dzx = ax[2]
    out = {n: [] for n in ('swingarm', 'seatstay', 'rocker', 'shock_body', 'shock_shaft', 'spring', 'cassette')}
    B.node('swingarm', 'bike', P); B.node('wheel_r', 'swingarm', ax - P); B.node('cassette', 'swingarm', ax - P); B.node('seatstay', 'swingarm', Sp - P); B.node('rocker', 'bike', R_)
    # --- chainstay assembly
    cs = Tube([(.0375, P[1], P[2]), (.0395, P[1] - .004, P[2] - .066), (.0452, P[1] - .017, P[2] - .165), (.0600, ax[1] + .014, dzx + .175), (.0735, ax[1] + .005, dzx + .088), (xd, ax[1], dzx + .012)], [.0072, .0064, .0066, .0075, .0070, .0066], [.0185, .0175, .0165, .0150, .0135, .0140], [3, 3.4, 3.6, 3.4, 3, 2.6], n=44)
    boss = Cyl((.0300, P[1], P[2]), (.0455, P[1], P[2]), .0205, rnd=.002); dz, dy = Sp[2] - dzx, Sp[1] - ax[1]
    dr = Poly([(dzx - .020, ax[1] - .010), (dzx + .004, ax[1] - .018), (dzx + .050, ax[1] - .006), (dzx + .046, ax[1] + .014), (Sp[2] + .010, Sp[1] + .002), (Sp[2] - .004, Sp[1] + .008), (dzx - .012, ax[1] + .022)], xd - .001, .0045, .006, .0015)
    bridge = Box((0, P[1] - .004, P[2] - .076), (.040, .0125, .0100), rot_x(.05), .005)
    arm = Union(.010, SymX(Union(.009, cs, boss, dr, Cyl((.0680, ax[1], dzx), (.0815, ax[1], dzx), .0165, rnd=.002), Cyl((.0690, Sp[1], Sp[2]), (.0790, Sp[1], Sp[2]), .0125, rnd=.0015))), bridge)
    hang = Poly([(dzx - .012, ax[1] - .008), (dzx + .010, ax[1] - .010), (dzx + .000, ax[1] - .036), (dzx - .016, ax[1] - .034)], -.0700, .0035, .004, .001); a_ = math.radians(38); cdir = v3(0, math.sin(a_), math.cos(a_)); cc = v3(C['rot_r'], ax[1], dzx) + cdir * (C['rotor_r'] - .009); tdir = np.cross(X, cdir)
    mount = [Tube([v3(xd - .002, ax[1] + .012, dzx + .086), cc + tdir * .0300 + cdir * .010 + X * .013], .0065, .0075, 3, rnd=True), Tube([v3(xd - .002, ax[1] + .030, dzx + .010), cc - tdir * .0265 + cdir * .010 + X * .013], .0060, .0070, 3, rnd=True)]
    sw = sdf_part(Sub(Union(.007, arm, hang, *mount), Cyl((-.1, ax[1], dzx), (.1, ax[1], dzx), .0070), k=.002), .0019, 3000 if FAST else 4600, 'alu', mat='paint', name='swingarm'); out['swingarm'].append(sw)
    out['swingarm'] += [cyl((-.0800, ax[1], dzx), (.0800, ax[1], dzx), .0065, 12, sw='ano', col=BLK)]
    for sg in (1, -1): out['swingarm'] += pivot_cap(v3(sg * .0450, P[1], P[2]), sg, .0165, C, .0045) + pivot_cap(v3(sg * .0810, ax[1], dzx), sg, .0110, C, .0035)
    cal, hp, hd = caliper(cc, cdir, C, 'rear'); 
    entry = v3(.0455, P[1] + .0060, P[2] - .150); out['swingarm'] += cal + [sweep(catmull([hp, hp + unit(v3(.1, .3, .6)) * .02, v3(.069, ax[1] + .045, dzx + .160), v3(.0535, P[1] + .010, P[2] - .215), entry], 20), .0025, 6, sw='plastic', col=BLK)] + [part_box((.0560, P[1] - .002, P[2] - .220), (.0045, .0100, .0035), sw='plastic', col=(.02, .02, .02))]
    out['swingarm'] += side_decals([sw], [(P[2] - .115, P[1] - .010), (P[2] - .275, ax[1] + .018)] , .0125, 'fork' if False else 'sub', A, nu=20, nv=4)
    # chainslap guard on the drive-side stay: ribbed rubber saddle
    for i in range(7): z = P[2] - .105 - i * .019; t = i / 6; out['swingarm'].append(part_box((-(.0420 + .0115 * t * t + .0015 * t), P[1] + .0065 - .026 * t, z), (.0088, .0032, .0076), rot_x(.13), sw='rubber', col=(.02, .02, .02)))
    # --- seatstay
    ssx = [xd + .0005, .0700, .0555, .0480]; L_ = lambda t, e=0.: Sp + (T - Sp) * t + np.cross(X, unit(T - Sp)) * e
    pts = [L_(0), L_(.10), L_(.40, .010), L_(.72, .010), L_(1)]; xs = [.0850, .0800, .0600, .0500, .0475]
    ss = Tube([p * v3(0, 1, 1) + X * x for p, x in zip(pts, xs)], [.0050, .0056, .0060, .0062, .0066], [.0110, .0095, .0090, .0098, .0120], [2.6, 3, 3.4, 3.4, 2.6], n=36); seat = SymX(Union(.008, ss, Cyl((.0798, Sp[1], Sp[2]), (.0885, Sp[1], Sp[2]), .0140, rnd=.002), Cyl((.0400, T[1], T[2]), (.0545, T[1], T[2]), .0150, rnd=.002)))
    ssp = sdf_part(seat, .0016, 1600 if FAST else 2200, 'alu', mat='paint', name='seatstay'); out['seatstay'].append(ssp)
    for sg in (1, -1): out['seatstay'] += pivot_cap(v3(sg * .0882, Sp[1], Sp[2]), sg, .0098, C, .003) + pivot_cap(v3(sg * .0542, T[1], T[2]), sg, .0110, C, .0035)
    out['seatstay'] += side_decals([ssp], [L_(.80, .010)[[2, 1]], L_(.45, .010)[[2, 1]]], .0105, 'model' if False else 'bars', A, nu=12, nv=4)
    # --- rocker: machined, pocketed plates
    z2 = lambda p: (p[2], p[1]); cen = (T + R_ + F0) / 3; tri = [T, R_, F0]; shrink = [cen + (p - cen) * .50 for p in tri]
    plate = Union(.006, Poly([z2(p) for p in tri], .0345, .0036, .0095, .001), *[Cyl((.0305 if n else .0305, p[1], p[2]), (.0398 if n else .0392, p[1], p[2]), r_, rnd=.0015) for n, (p, r_) in enumerate(((T, .0145), (R_, .0195), (F0, .0140)))])
    w1 = [z2(R_ + (T - R_) * .30 + v3(0, .010, 0)), z2(R_ + (T - R_) * .78 + v3(0, .003, 0)), z2(cen + (F0 - cen) * .35 + (T - cen) * .15), z2(cen + (R_ - cen) * .2 + (F0 - cen) * .30)]
    link = Sub(SymX(plate), SymX(Poly(w1, .0345, .010, .002, .001)), k=.0015); out['rocker'].append(sdf_part(link, .0011, 3200, C['rockersw'], C['rocker'], name='rocker'))
    for sg in (1, -1): out['rocker'] += pivot_cap(v3(sg * .0395, R_[1], R_[2]), sg, .0165, C, .0045) + pivot_cap(v3(sg * .0392, F0[1], F0[2]), sg, .0095, C, .003)
    out['rocker'] += [cyl(T - X * .042, T + X * .042, .0070, 12, sw='ano', col=BLK) if False else None, cyl(F0 - X * .0385, F0 + X * .0385, .0055, 10, sw='steel', col=SIL)] + [cyl(F0 + X * sg * .0125, F0 + X * sg * .0310, .0090, 14, sw='ano', col=C['acc']) for sg in (1, -1)]
    # --- shock: authored along local +Y from each mount toward the other
    e = np.linalg.norm(F0 - M); b0, s0_ = (M, F0) if C['body'] == 'frame' else (F0, M); fr = lambda a, b: (lambda y: np.column_stack([X, y, np.cross(X, y)]))(unit(b - a))
    B.node('shock_body', 'bike', b0, fr(b0, s0_)); B.node('shock_shaft', 'bike', s0_, fr(s0_, b0)); eye = lambda: Cyl((-.0110, 0, 0), (.0110, 0, 0), .0125, rnd=.001)
    if C['shock'] == 'coil':
        body = Union(.006, eye(), Box((0, .024, -.004), (.0120, .0160, .0150), rnd=.004), Tube([(0, .022, 0), (0, .060, 0)], .0190, None, 2), Tube([(0, .010, -.018), (0, .018, -.043)], [.0110, .0140], [.0120, .0120], 3, rnd=True))
        o = [sdf_part(body, .0013, 1300, 'gloss', C['cal'], name='shock body'), lathe([(.0178, .055), (.0178, .150), (.0150, .153), (.008, .153)], (0, 0, 0), Y, 20, 30, sw='gloss', col=(.02, .02, .022)), lathe([(.018, .0600), (.0290, .0600), (.0305, .0610), (.0305, .0665), (.0290, .0675), (.018, .0675)], (0, 0, 0), Y, 18, 25, sw='ano', col=C['acc'])]
        o += [lathe([(.0130, -.026), (.0165, -.024), (.0172, -.018), (.0172, .070), (.0165, .076), (.0090, .078), (.0085, .0805), (0, .0805)], (0, .018, -.0480), Y, 20, 30, sw='gloss', col=(.02, .02, .022)), lathe([(.0174, 0), (.0174, .010)], (0, .070, -.0480), Y, 20, 30, sw='ano', col=C['acc'])]
        o.append(lathe([(.0070, 0), (.0070, .004), (.0050, .005), (0, .005)], (.0120, .030, -.030), X, 10, 25, sw='ano', col=(.05, .12, .5))); out['shock_body'] += o; q0, q1 = .0680, e - .0335; B.extras['spring'] = [q0, q1 - q0]; tn = 6.6; n = int(tn * 15)
        B.node('spring', 'shock_body', (0, q0, 0)); th = np.linspace(0, tn * 2 * math.pi, n); yy = np.interp(np.linspace(0, 1, n), [0, .09, .91, 1], [.0035, .0085, q1 - q0 - .0085, q1 - q0 - .0035]); out['spring'].append(sweep(np.column_stack([.0262 * np.cos(th), yy, .0262 * np.sin(th)]), .0048, 6, True, 70, sw='gloss', col=C['spring']))
        sh = Union(.005, eye(), Tube([(0, .006, 0), (0, .026, 0)], [.0110, .0125], None, 2.4)); out['shock_shaft'] += [sdf_part(sh, .0013, 700, 'gloss', C['cal'], name='shaft eye'), lathe([(.0125, .022), (.0285, .0240), (.0310, .0255), (.0310, .0305), (.0265, .0330), (.010, .0330)], (0, 0, 0), Y, 22, 25, sw='ano', col=BLK), cyl((0, .030, 0), (0, e - .100, 0), .0062, 12, sw='steel', col=(.7, .7, .72)), lathe([(.0115, .033), (.0125, .040), (.0105, .046), (.0115, .052), (.0085, .060), (.0062, .061)], (0, 0, 0), Y, 14, 40, sw='rubber', col=(.45, .05, .02))]
    else:
        body = Union(.006, eye(), Box((0, .021, .004), (.0125, .0140, .0160), rnd=.004), Tube([(0, .018, 0), (0, .034, 0)], [.0190, .0235], None, 2), Tube([(0, .012, .018), (0, .020, .041)], [.0110, .0130], [.0110, .0110], 3, rnd=True))
        o = [sdf_part(body, .0013, 1300, 'gloss', C['cal'], name='shock body'), lathe([(.020, .030), (.0262, .032), (.0270, .035), (.0270, .118), (.0262, .121), (.0235, .1225), (.0235, .1300), (.0215, .1330), (.0140, .1330)], (0, 0, 0), Y, 24, 28, sw='gloss', col=(.014, .014, .016)), lathe([(.0238, .1235), (.0238, .1290)], (0, 0, 0), Y, 24, 30, sw='ano', col=C['acc'])]
        o += [lathe([(.0120, -.014), (.0160, -.012), (.0166, -.007), (.0166, .062), (.0160, .068), (.0090, .070), (.0085, .0725), (0, .0725)], (0, .024, .0435), Y, 18, 30, sw='gloss', col=(.014, .014, .016)), lathe([(.0070, 0), (.0070, .004), (.0050, .005), (0, .005)], (.0120, .026, .026), X, 10, 25, sw='ano', col=(.05, .12, .5)), cyl((.0, .060, .058), (.0, .060, .0655), .0036, 8, sw='ano', col=BLK)]
        can = o[1]
        for sg in (1, -1): d_ = ray_decal([can], (lambda u, v, sg=sg: v3(sg * .06, .108 - u * .060 if sg > 0 else .048 + u * .060, (v - .5) * .017 * (-1 if False else 1))) if True else None, v3(-sg, 0, 0), 'shock', A, 10, 5, mat='parts', col=(.7, .7, .7)); o.append(d_)
        out['shock_body'] += o; sh = Union(.004, eye(), Tube([(0, .006, 0), (0, .022, 0)], [.0120, .0150], None, 2.4)); out['shock_shaft'] += [sdf_part(sh, .0013, 700, 'gloss', C['cal'], name='shaft eye'), lathe([(.0110, .018), (.0160, .019), (.0160, .024), (.0142, .026), (.0142, e - .075), (0, e - .075)], (0, 0, 0), Y, 20, 30, sw='kash', col=KASH)] + [lathe([(.0145, 0), (.0158, .0008), (.0158, .0028), (.0145, .0036)], (0, e - .150, 0), Y, 18, 40, sw='rubber', col=(.45, .05, .02))]
    out['cassette'] += cassette(C['cogs'], -.0655, C['dx'], C)
    out['swingarm'] += derailleur(B, C, A); return out, entry


def derailleur(B, C, A):
    ax = B.ax_r; xc = -.0655 + C['dx'] * C['cog']; G = v3(xc, ax[1] + C['G'][1], ax[2] + C['G'][0]); T = G + v3(0, -C['cage'] * .955, C['cage'] * .30); hp = v3(-.0735, ax[1] - .035, ax[2] - .008); o = []; B.pulleys = (G, T)
    Pk = G + v3(-.026, .006, -.010); xo = v3(-.0145, 0, 0)
    body = Union(.006, Cyl(hp + X * .002, hp - X * .018, .0125, rnd=.003), Tube([hp - X * .012, (hp + Pk) / 2 + v3(-.010, 0, -.014), Pk + X * .002], [.0085, .0105, .0090], [.0125, .0145, .0130], 3.2, rnd=True), Cyl(Pk + X * .016, Pk - X * .010, .0170, rnd=.004), Tube([Pk + v3(-.004, .004, .010), Pk + v3(-.002, .012, .024)], .0050, None, 2, rnd=True))
    o.append(sdf_part(body, .0014, 950, 'satin', (.020, .020, .022), name='derailleur')); o += [bolt(hp - X * .018, -X, .0050, .003, 10), lathe([(.0105, 0), (.0105, .002), (.0090, .003), (.0045, .003), (0, .002)], Pk - X * .010, -X, 16, 25, sw='ano', col=C['acc'])]
    d = T - G; z2 = lambda p: (p[2], p[1]); n = v3(0, d[2], -d[1]) / np.linalg.norm(d)
    for s_, col in ((-1, (.020, .020, .022)), (1, (.30, .30, .31))):
        pts = [z2(G + n * .010 * s2 - unit(d) * .007 * 1) for s2 in (1, -1)] + [z2(G + d * .5 - n * .0055), z2(T - n * .009 + unit(d) * .006), z2(T + n * .009 + unit(d) * .006), z2(G + d * .5 + n * .0055)]
        o.append(sdf_part(Sub(Poly(pts, xc + s_ * .0062, .0011, .003, .0006), Poly([z2(G + d * .34 + n * .0018), z2(G + d * .34 - n * .0018), z2(G + d * .68 - n * .0018), z2(G + d * .68 + n * .0018)], xc + s_ * .0062, .004, .002)), .0010, 260, 'ano', col, name='cage'))
    N = 11; pr = .0127 / (2 * math.sin(math.pi / N))
    for c in (G, T): o += [polar_plate([.0040, .0090, pr - .0055, np.array([pr - .003, pr + .0025, pr + .0025, pr - .003] * N)], N * 4, lambda b, i: b != 1 or i % 11 < 6, -.0011, .0011, c, sw='plastic', col=(.03, .03, .032)), cyl(c - X * .0085, c + X * .0085, .0042, 10, sw='ano', col=C['acc'])]
    # housing loop from the stay to the clutch body
    a = v3(-.0800, ax[1] + .012, ax[2] + .060); o.append(sweep(catmull([a + v3(.004, .002, .10), a, v3(-.0880, ax[1] + .010, ax[2] - .035), v3(-.0900, ax[1] - .045, ax[2] - .072), Pk + v3(-.004, .040, -.040), Pk + v3(-.004, .010, -.014)], 26), .0024, 6, sw='plastic', col=BLK)); B.shiftIn = a + v3(.004, .002, .10); return o


def hose(B, a, pa, da, b, pb, db, r=.0025, ha=.12, hb=.12, col=0):
    """Dynamic hose: endpoints in the local space of two nodes, simulated as a Hermite arc by bikeRig."""
    l = lambda n, p, w: (np.linalg.inv(B.world(n)) @ np.append(p, w))[:3].round(5).tolist(); B.extras['hoses'].append(dict(a=a, pa=l(a, pa, 1), da=l(a, unit(da) * ha, 0), b=b, pb=l(b, pb, 1), db=l(b, unit(db) * hb, 0), r=r, col=col))


# ================================================================= assembly
def build(bid):
    t0 = time.time(); print('==', bid, flush=True); B = Bike(bid); C = CFG[bid]; A, fb, fo = make_atlas(bid); c = B.c; rook = bid in HT
    fp, body = frame_parts(B, C, A); B.add('frame', *fp)
    up_, lo = fork_parts(B, C, A); B.add('fork_upper', *up_); B.add('fork_lower', *lo)
    ck, G, RG, ex = cockpit(B, C, A); B.add('bars', *ck)
    if rook: B.node('wheel_r', 'frame', B.ax_r); B.node('cassette', 'frame', B.ax_r); B.add('cassette', *cassette(C['cogs'], C['chainline'], 0, C))
    else:
        re_, entry = rear_end(B, C, A)
        for n, ps in re_.items():
            if n in ('shock_body', 'shock_shaft', 'spring', 'cassette'): 
                if ps: B.add(n, *ps)
            else: B.addw(n, *ps)
    for n, R, rear in (('wheel_f', c['rF'], False), ('wheel_r', c['rR'], True)):
        p, sp = wheel(R, c['tireR' if rear else 'tireF'], C['tread'], C['pitches'] - (3 if rear and not rook else 0), A, rear, C); B.add(n, *p)
        for q in sp: q.mat = 'spokes'
        B.add(n, *sp)
    cr, pr = crankset(B, C, A); B.add('crank', *cr); Lc = c['crank']; pd = pedal(A, C); px = C['armx'][1] + .0085
    B.node('pedal_l', 'crank', (px, 0, Lc)); B.node('pedal_r', 'crank', (-px, 0, -Lc)); B.add('pedal_l', *pd); B.add('pedal_r', *[p.mirror() for p in pd])
    B.add('chain', *chain_link(C))
    # chain path (bike space, rest pose; w = share of swingarm rotation)
    pit = lambda T: .0127 / (2 * math.sin(math.pi / T)); cl = C['chainline']; xc = cl if rook else -.0655 + C['dx'] * C['cog']; circ = [(B.bb[2], B.bb[1], pit(C['ring']), cl, 0), (B.ax_r[2], B.ax_r[1], pit(C['cogs'][C['cog']]), xc, 1)]
    if not rook: Gp, Tp = B.pulleys; circ += [(Gp[2], Gp[1], -pit(11), xc, 1), (Tp[2], Tp[1], pit(11), xc, 1)]
    Pp, ss_ = belt(circ); n = int(round(ss_[-1] / .0254)); u = np.linspace(0, ss_[-1], n * 4 + 1)[:-1]; B.extras['chain'] = dict(links=n, pts=np.column_stack([np.interp(u, ss_, Pp[:, i]) for i in (2, 1, 0, 3)]).round(5).ravel().tolist()); B.extras['ringR'], B.extras['cogR'] = pit(C['ring']), pit(C['cogs'][C['cog']])
    # attachment empties
    m3 = v3(-1, 1, 1); Rr = np.column_stack([RG[:, 0] * v3(1, -1, -1), RG[:, 1] * m3, RG[:, 2] * m3]); B.node('grip_l', 'steer', G, RG); B.node('grip_r', 'steer', G * m3, Rr); B.node('saddle', 'frame', B.extras['saddle']); B.node('bb', 'frame', B.bb)
    # hoses
    W = B.world('steer'); w = lambda p, d: ((W @ np.append(p, 1))[:3], W[:3, :3] @ d); H = B.H; h0 = C['ht'][0]
    port = lambda sg, k_: (H(h0 + .030 + k_ * .012, -.052 - k_ * .008, sg * (.0225 if not rook else .017)), v3(-sg * .45, -.55, -.75))
    if not rook:
        g, gd = B.hoseF; hose(B, 'steer', *w(*ex['brakeL']), 'fork_lower', *w(g, -gd), ha=.42, hb=.34)
        p, d = port(1, 0); hose(B, 'steer', *w(*ex['brakeR']), 'frame', p, d, ha=.46, hb=.20); B.add('frame', grommet(p, d)); p, d = port(-1, 0); hose(B, 'steer', *w(*ex['shift']), 'frame', p, d, r=.0023, ha=.36, hb=.26); B.add('frame', grommet(p, d))
        if 'drop' in ex: p, d = port(-1, 1); hose(B, 'steer', *w(*ex['drop']), 'frame', p, d, r=.0022, ha=.34, hb=.20); B.add('frame', grommet(p, d))
        P = v3(*c['pivot']); q = v3(.0275, P[1] + .052, P[2] + .036); hose(B, 'frame', q, v3(.7, -.1, -.7), 'swingarm', entry, v3(.12, -.25, -.95), ha=.10, hb=.10); B.add('frame', grommet(q, v3(-.8, .1, .6)))
        q = v3(-.0275, P[1] + .056, P[2] + .030); e = v3(-.0530, P[1] - .010, P[2] - .235); hose(B, 'frame', q, v3(-.35, .35, -.7), 'swingarm', e, v3(-.10, -.20, -.95), r=.0023, ha=.14, hb=.12); B.add('frame', grommet(q, v3(.8, .1, .6))); B.addw('swingarm', sweep(catmull([e, e + (B.shiftIn - e) * .5 + v3(-.003, -.003, 0), B.shiftIn], 10), .0024, 6, sw='plastic', col=BLK))
    elif bid == 'wren':
        p = H(h0 + .088, -.040, .0195); hose(B, 'steer', *w(*ex['brakeR']), 'frame', p, v3(-.05, -.25, -.95), ha=.40, hb=.16); e = B.ubrake; bz, by = B.bb[2], B.bb[1]
        B.add('frame', sweep(catmull([p, v3(.0185, .588, .150), v3(.0180, .552, .060), v3(.0178, by + .196, bz - .020), v3(.0235, by + .205, bz - .075), v3(.010, e[1] + .050, e[2] + .012), e + v3(0, .004, 0)], 40), .0024, 6, sw='plastic', col=BLK), cyl(e - v3(.012, .002, 0), e + v3(.012, -.002, 0), .0032, 8, sw='steel', col=SIL))
    else:
        p, d = port(1, 0); d = v3(-.05, -.6, -.7); p = H(h0 + .010, -.062, .0205); hose(B, 'steer', *w(*ex['brakeR']), 'frame', p, d, ha=.42, hb=.24)
        ax = B.ax_r; a_ = math.radians(62); cd = v3(0, math.sin(a_), math.cos(a_)); cc = v3(C['rot_r'], ax[1], ax[2]) + cd * (C['rotor_r'] - .009); cal, hp, hd = caliper(cc, cd, C, 'rear'); tt_ = np.cross(X, cd); B.add('frame', *cal, sdf_part(Union(.004, Poly([(ax[2] + .015, ax[1] + .020), (ax[2] + .055, ax[1] + .012), (cc + tt_ * .032 + cd * .014)[[2, 1]], (cc - tt_ * .030 + cd * .014)[[2, 1]]], .0655, .0032, .004, .001)), .0014, 400, 'alu', mat='paint', name='mount'))
        pth = [p, p + v3(.001, -.03, -.03), v3(.0235, .550, .060), v3(.0250, .390, -.082), v3(.0300, .3420, -.150), v3(.0480, .3330, -.250), v3(.0620, .3480, -.400), v3(.0700, .385, -.470), hp + v3(0, .012, .022), hp]; B.add('frame', sweep(catmull(pth, 48), .0025, 6, sw='plastic', col=BLK)); B.add('frame', *[part_box(q, (.0030, .0045, .0045), rot_x(-.8), sw='plastic', col=(.02, .02, .02)) for q in (v3(.0225, .640, .142), v3(.0235, .500, .015))])
    if not rook:
        P = v3(*c['pivot']); z = lambda k: list(C[k]); B.extras['link'] = dict(O=[P[2], P[1]], ax=[B.ax_r[2], B.ax_r[1]], S=z('S'), T=z('T'), R=z('Rk'), F=z('Fk'), M=z('M'), body=C['body'])
    B.extras['decal'] = C['decal']; B.extras['forkOffset'] = c['forkOffset']
    export(B, fb, fo, A, C); print('   built %.0fs' % (time.time() - t0), flush=True)


def grommet(p, d): return lathe([(.0065, -.006), (.0062, .0015), (.0042, .0030), (.0022, .0030)], p, -unit(d), 10, 50, sw='rubber', col=(.018, .018, .018))


# ================================================================= bake + export
def fib(n):
    i = np.arange(n) + .5; r = np.sqrt(i / n); t = i * 2.399963; return np.column_stack([r * np.cos(t), r * np.sin(t), np.sqrt(1 - i / n)])
RAYS = fib(16 if FAST else 36)


def ao(bvh, V, N, dist=.16):
    """Cosine-weighted, distance-attenuated ray occlusion."""
    out = np.empty(len(V))
    for i, (p, n) in enumerate(zip(V, N)):
        B = basis(n); o = Vector(p + n * .0012); s_ = 0
        for d in RAYS @ B.T:
            h = bvh.ray_cast(o, Vector(d), dist)
            if h[0] is not None: s_ += (1 - h[3] / dist) ** .6
        out[i] = 1 - s_ / len(RAYS)
    return out


def export(B, fb, fo, A, C):
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene
    imgs = [bpy.data.images.load(f) for f in (fb, fo)]; imgs[1].colorspace_settings.name = 'Non-Color'; mats = {}
    def mat(n, col, rough, metal, coat=0, tex=False):
        m = bpy.data.materials.new(n); m.use_nodes = True; nt = m.node_tree; b = nt.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (*col, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
        if coat: b.inputs['Coat Weight'].default_value = coat; b.inputs['Coat Roughness'].default_value = .06
        if tex:
            t = nt.nodes.new('ShaderNodeTexImage'); t.image = imgs[0]; nt.links.new(t.outputs['Color'], b.inputs['Base Color']); nt.links.new(t.outputs['Alpha'], b.inputs['Alpha'])
            if tex == 2: o = nt.nodes.new('ShaderNodeTexImage'); o.image = imgs[1]; s_ = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(o.outputs['Color'], s_.inputs[0]); nt.links.new(s_.outputs['Green'], b.inputs['Roughness']); nt.links.new(s_.outputs['Blue'], b.inputs['Metallic'])
        mats[n] = m
    mat('paint', srgb(B.c['colors'][0]), .38, .22, 1); mat('parts', (1, 1, 1), 1, 1, 0, 2); mat('decal', srgb(C['decal'][0]), .38, 0, 0, 1); mat('spokes', (1, 1, 1), 1, 1, 0, 2)
    soup = {}
    for n, nd in B.nodes.items():
        W = B.world(n); V, F, o = [], [], 0
        for p in nd['parts']:
            if p.mat == 'decal' or p.uv is not None: continue
            V.append(p.V @ W[:3, :3].T + W[:3, 3]); F.append(p.F + o); o += len(p.V)
        if V: soup[n] = (np.vstack(V), np.vstack(F))
    if 'chain' in soup: del soup['chain']
    def bvh_of(ns): V = np.vstack([soup[n][0] for n in ns]); o = np.cumsum([0] + [len(soup[n][0]) for n in ns]); return BVHTree.FromPolygons(V.tolist(), np.vstack([soup[n][1] + k for n, k in zip(ns, o)]).tolist())
    whl = [n for n in soup if n.startswith('wheel')]; spin = {n: bvh_of([n]) for n in soup if n.startswith(('wheel', 'pedal', 'cassette'))}; stat = bvh_of([n for n in soup if not n.startswith('pedal')])
    tot = 0; stats = {}; objs = {}; C1 = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0.]])     # game (x,y,z) -> blender (x,-z,y)
    sw_rng = np.random.default_rng(3)
    for n, nd in B.nodes.items():
        me = None
        if nd['parts']:
            W = B.world(n); order = ['paint', 'parts', 'decal', 'spokes']; ps = sorted(nd['parts'], key=lambda p: order.index(p.mat)); used = [m for m in order if any(p.mat == m for p in ps)]; Vv, Ff, Nn, Uu, Cc, Mm, o = [], [], [], [], [], [], 0
            for p in ps:
                Vv.append(p.V); Ff.append(p.F + o); Nn.append(p.N); o += len(p.V); m = len(p.F); Mm.append(np.full(m, used.index(p.mat))); Uu.append(p.uv if p.uv is not None else np.broadcast_to(np.array(A['sw_' + p.sw]), (m, 3, 2)))
                # vertex colour: tint * AO in rgb, cleanliness in alpha (1 = clean, 0 = caked)
                key = np.round(np.column_stack([p.V[p.F].reshape(-1, 3), p.N.reshape(-1, 3)]), 5); uq, ix, inv = np.unique(key, axis=0, return_index=True, return_inverse=True); inv = inv.ravel(); lp, ln = uq[:, :3], uq[:, 3:]; wp = lp @ W[:3, :3].T + W[:3, 3]; wn = ln @ W[:3, :3].T
                wn /= np.linalg.norm(wn, axis=1)[:, None] + 1e-9
                if n == 'chain': a = np.ones(len(uq))
                elif p.dirt == 'knob': r_ = np.hypot(lp[:, 1], lp[:, 2]); a = np.clip(.55 + (r_ - r_.max() + .012) / .012 * .45, .35, 1)
                elif p.uv is not None and isinstance(p.dirt, float): a = np.full(len(uq), .95)
                else: a = ao(spin.get(n, stat), wp, wn); a = (.42 + .58 * a) if p.mat == 'paint' else .25 + .75 * a
                low = np.clip((.62 - wp[:, 1]) / .45, 0, 1); under = np.clip(-wn[:, 1] * .6 + .45, 0, 1); d_ = low * (.25 + .75 * under) * .85 + (1 - a) * .25 * low
                if n in whl: d_ = np.full(len(uq), .22)
                if n in ('bars', 'steer', 'fork_upper'): d_ *= .3
                if n.startswith(('crank', 'pedal', 'cassette')): d_ = np.full(len(uq), .28)
                if p.dirt == 'casing': d_ = np.clip((np.hypot(lp[:, 1], lp[:, 2]) - np.hypot(lp[:, 1], lp[:, 2]).max() + .034) / .03, .12, .95)
                elif p.dirt == 'knob': d_ = .75 - .35 * (a - .35) / .65
                elif isinstance(p.dirt, (int, float)): d_ = np.full(len(uq), float(p.dirt)) if p.dirt else d_ * .5
                tint = np.ones(3) if p.mat in ('paint', 'decal') else np.array(p.col); jit = 1.0
                Cc.append(np.column_stack([np.outer(a * jit, tint), 1 - np.clip(d_, 0, 1)])[inv].reshape(m, 3, 4))
            V, F, N, U, Co, Mi = map(np.concatenate, (Vv, Ff, Nn, Uu, Cc, Mm)); tot += len(F); stats[n] = len(F)
            me = bpy.data.meshes.new(n); me.vertices.add(len(V)); me.vertices.foreach_set('co', (V @ C1.T).astype(F32).ravel()); me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.ravel().astype(np.int32)); me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(len(F), dtype=np.int32) * 3); me.polygons.foreach_set('material_index', Mi.astype(np.int32)); me.update(calc_edges=True)
            uv = me.uv_layers.new(name='UVMap'); uv.data.foreach_set('uv', U.astype(F32).ravel()); ca = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER'); ca.data.foreach_set('color', Co.astype(F32).ravel()); me.color_attributes.active_color = ca
            me.polygons.foreach_set('use_smooth', np.ones(len(F), bool)); me.normals_split_custom_set((N @ C1.T).reshape(-1, 3).tolist())
            for m in used: me.materials.append(mats[m])
        ob = bpy.data.objects.new(n, me); sc.collection.objects.link(ob); objs[n] = ob
        if nd['parent']: ob.parent = objs[nd['parent']]
        M4 = np.eye(4); M4[:3, :3] = C1; Mb = M4 @ nd['M'] @ M4.T; ob.matrix_local = Matrix(Mb.tolist())
    objs['bike']['rig'] = json.dumps(B.extras); path = f'{ROOT}/assets/bike_{B.id}.glb'; bpy.context.view_layer.update()
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_extras=True, export_normals=True, export_tangents=False, export_vertex_color='ACTIVE', export_all_vertex_colors=False, export_animations=False, export_image_format='AUTO', export_apply=False)
    patch_glb(path, B); print('   tris', tot, 'size %.2f MB' % (os.path.getsize(path) / 1e6), {k: v for k, v in stats.items()}, flush=True)


def patch_glb(path, B):
    """Post-process: alpha-test the atlas materials and quantise vertex streams (KHR_mesh_quantization, natively read by three)."""
    b = open(path, 'rb').read(); jl = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + jl]); bn = b[20 + jl + 8:]
    for m in j['materials']:
        if m['name'] != 'paint': m['alphaMode'] = 'MASK'; m['alphaCutoff'] = .45
        m['doubleSided'] = False
    CT = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}; NC = dict(SCALAR=1, VEC2=2, VEC3=3, VEC4=4)
    views, blob, acc = [], bytearray(), []
    def put(raw, **k): blob.extend(b'\0' * (-len(blob) % 4)); views.append(dict(buffer=0, byteOffset=len(blob), byteLength=len(raw), **k)); blob.extend(raw); return len(views) - 1
    def get(i): a = j['accessors'][i]; v = j['bufferViews'][a['bufferView']]; n = NC[a['type']]; return np.frombuffer(bn, CT[a['componentType']], a['count'] * n, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, n)
    def emit(D, typ, tgt, **k): v = put(D.tobytes(), target=tgt, **({'byteStride': k.pop('stride')} if 'stride' in k else {})); acc.append(dict(bufferView=v, componentType={'i2': 5122, 'u2': 5123, 'u4': 5125, 'f4': 5126}[D.dtype.str[1:]], count=len(D), type=typ, **k)); return len(acc) - 1
    # Blender's normal encoding adds noise that splits every corner: weld corners of one primitive that agree within ~0.7 degree and
    # average their normals. Every primitive gets its own accessors, because the exporter shares identical ones between meshes
    # (both wheels' spokes use one index buffer) while the welded order differs.
    for me in j['meshes']:
        for p in me['primitives']:
            at = p['attributes']; P, Nr, T = (get(at[k]).astype(float) for k in ('POSITION', 'NORMAL', 'TEXCOORD_0')); Co = get(at['COLOR_0']); Co = np.round(np.clip(Co, 0, 1) * 65535).astype('<u2') if Co.dtype == np.float32 else Co
            _, g = np.unique(np.column_stack([np.round(P * 2e5), np.round(T * 2e4), np.round(Co / 600.)]).astype(np.int64), axis=0, return_inverse=True); g = g.ravel(); o = np.argsort(g, kind='stable'); lab = np.empty(len(P), int); rep = []; gs = -1; cur = []
            for v in o:
                if g[v] != gs: gs = g[v]; cur = []
                for q in cur:
                    if Nr[rep[q][0]] @ Nr[v] > .99993: rep[q].append(v); lab[v] = q; break
                else: cur.append(len(rep)); lab[v] = len(rep); rep.append([v])
            ix = [q[0] for q in rep]; N2 = np.array([Nr[q].mean(0) for q in rep]); N2 /= np.linalg.norm(N2, axis=1)[:, None]; I = lab[get(p['indices'])[:, 0]]; P2 = P[ix].astype('<f4')
            p['attributes'] = dict(POSITION=emit(P2, 'VEC3', 34962, min=P2.min(0).tolist(), max=P2.max(0).tolist()), NORMAL=emit(np.column_stack([np.round(N2 * 32767), np.zeros(len(N2))]).astype('<i2'), 'VEC3', 34962, normalized=True, stride=8),
                TEXCOORD_0=emit(np.round(np.clip(T[ix], 0, 1) * 65535).astype('<u2'), 'VEC2', 34962, normalized=True), COLOR_0=emit(Co[ix], 'VEC4', 34962, normalized=True)); p['indices'] = emit(I.astype('<u4' if len(ix) > 65535 else '<u2'), 'SCALAR', 34963)
    j['accessors'] = acc
    for im in j['images']: v = j['bufferViews'][im['bufferView']]; im['bufferView'] = put(bn[v['byteOffset']:v['byteOffset'] + v['byteLength']])
    blob.extend(b'\0' * (-len(blob) % 4)); j['bufferViews'] = views; j['buffers'] = [dict(byteLength=len(blob))]
    for k in ('extensionsUsed', 'extensionsRequired'): j[k] = sorted(set(j.get(k, []) + ['KHR_mesh_quantization']))
    s = json.dumps(j, separators=(',', ':')).encode(); s += b' ' * (-len(s) % 4); open(path, 'wb').write(b'glTF' + struct.pack('<III', 2, 28 + len(s) + len(blob), len(s)) + b'JSON' + s + struct.pack('<I', len(blob)) + b'BIN\0' + bytes(blob))
    print('   nodes', len(j['nodes']), 'mats', [m['name'] for m in j['materials']], 'prims', sum(len(m['primitives']) for m in j['meshes']), 'verts', sum(j['accessors'][p['attributes']['POSITION']]['count'] for m in j['meshes'] for p in m['primitives']))


if __name__ == '__main__':
    ids = [a for a in sys.argv[1:] if a in SPECS] or list(SPECS)
    for b in ids: build(b)
