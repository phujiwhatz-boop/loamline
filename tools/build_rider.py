"""Builds assets/rider.glb: a 1.80 m downhill racer, modelled *in* the attack position on the bike (the mean
riding pose), so cloth folds and skin weights are right where the game spends its time.

Pipeline: anatomical SDF body -> offset garment shells -> cloth relaxation against the body -> decimate -> UV ->
bake normal/albedo/ORM by evaluating the design in 3D per texel -> skin weights from limb fields -> GLB.
Run: python tools/build_rider.py [--fast]        (heavy intermediate fields are cached in /tmp/rc)
Coordinates below: game space, bike-local metres, Y up, Z forward, X = rider's left."""
import sys, os, pickle, hashlib, inspect, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rider_lib import *
import rider_lib as rl
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); CACHE = '/tmp/rc'; os.makedirs(CACHE, exist_ok=True)
LIBH = open(rl.__file__).read()
def cached(name, fn, *src):
    h = hashlib.md5((LIBH + repr((J, HEM, COL, WAIST)) + ''.join([inspect.getsource(s) if callable(s) else repr(s) for s in (fn,) + src])).encode()).hexdigest()[:10]
    p = f'{CACHE}/{name}_{h}.pkl'
    if os.path.exists(p): return pickle.load(open(p, 'rb'))
    r = fn(); pickle.dump(r, open(p, 'wb')); print('built', name, flush=True); return r

# ================================================================ rest skeleton
def ik(a, c, l1, l2, pole):
    d = c - a; D = np.linalg.norm(d); n = d / D; x = (l1 * l1 - l2 * l2 + D * D) / (2 * D); h = np.sqrt(max(l1 * l1 - x * x, 0))
    p = pole - n * (pole @ n); return a + n * x + nrm(p) * h
def rotx(a): c, s = np.cos(a), np.sin(a); return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
def roty(a): c, s = np.cos(a), np.sin(a); return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
UARM, FARM, THIGH, SHIN = .30, .265, .44, .43
GRIP = V(.335, 1.045, .236); gx = nrm(V(np.cos(.14), .08, -np.sin(.14))); gz = nrm(V(0, 0, 1) - gx * gx[2]); gy = np.cross(gz, gx)
GRIPM = np.stack([gx, gy, gz], 1) @ rotx(np.radians(22))         # hand rolled 22 deg over the bar: wrists stay near straight
WRIST_L = V(0, .040, -.075); PEDAL = V(.142, .356, -.185); FOOTM = roty(np.radians(7)); ANKLE_L = V(0, .108, -.112)
J = dict(hips=V(0, 1.10, -.505), spine1=V(0, 1.175, -.445), spine2=V(0, 1.255, -.35), chest=V(0, 1.325, -.245), neck=V(0, 1.425, -.075), head=V(0, 1.515, .01), head_end=V(0, 1.70, .03),
    clavicle=V(.03, 1.395, -.055), upper_arm=V(.185, 1.36, -.06), hand=GRIP + GRIPM @ WRIST_L, thigh=V(.092, 1.09, -.50), foot=PEDAL + FOOTM @ ANKLE_L)
J['forearm'] = ik(J['upper_arm'], J['hand'], UARM, FARM, V(1, .25, -.35)); J['shin'] = ik(J['thigh'], J['foot'], THIGH, SHIN, V(.42, .1, 1))
J['knuckle'] = GRIP + GRIPM @ V(.010, .034, .010); J['index_k'] = GRIP + GRIPM @ V(-.036, .034, .012); J['hand_end'] = J['knuckle']
J['toes'] = PEDAL + FOOTM @ V(0, .02, .045); J['toe_end'] = PEDAL + FOOTM @ V(0, .02, .12)
def perp(a, b, p): t = nrm(b - a); return nrm(p - t * (p @ t))
KN = nrm(J['shin'] - (J['thigh'] + J['foot']) / 2); EB = -nrm(J['forearm'] - (J['upper_arm'] + J['hand']) / 2)
mirror = lambda P: np.stack([np.abs(P[:, 0]), P[:, 1], P[:, 2]], 1)
lerp = lambda a, b, ts: np.stack([a + (b - a) * t for t in np.atleast_1d(ts)])

# ================================================================ body (under the clothes)
def torso(P):
    C = [(0, 1.02, -.56), (0, 1.09, -.505), (0, 1.16, -.43), (0, 1.225, -.34), (0, 1.29, -.24), (0, 1.345, -.15), (0, 1.392, -.08), (0, 1.428, -.03)]
    return loft(P, C, [.100, .140, .134, .132, .150, .164, .150, .082], [.06, .088, .088, .088, .100, .104, .080, .052], [.06, .080, .080, .082, .094, .098, .078, .052], V(0, -.8, .6), 2.35, 24)
def glute(P): return ellipsoid(P, (.066, 1.082, -.512), (.068, .070, .056))
def shoulder(P):
    d = loft(P, [(.05, 1.385, -.075), (.12, 1.385, -.07), J['upper_arm'] + V(.006, .004, 0)], [.05, .062, .062], [.05, .060, .060], [.05, .066, .064], V(0, -.4, 1))[0]
    lat = capsule(P, V(.095, 1.22, -.28), V(.150, 1.335, -.11), .044, .050); delt = ellipsoid(P, J['upper_arm'] + V(.012, .006, 0), (.060, .060, .064)); return smin(smin(d, lat, .04), delt, .03)
def arm(P, pad=0.):
    S, E, W = J['upper_arm'], J['forearm'], J['hand']; f1, f2 = perp(S, E, -EB), perp(E, W, -EB)
    u, tu = loft(P, lerp(S, E, [0, .25, .5, .75, 1]), np.array([.054, .052, .049, .044, .041]) + pad, np.array([.05, .044, .046, .041, .038]) + pad, np.array([.055, .055, .050, .042, .040]) + pad, f1)
    l, tl = loft(P, lerp(E, W, [0, .22, .45, .75, 1]), np.array([.041, .046, .043, .032, .028]) + pad, np.array([.038, .042, .038, .027, .021]) + pad, np.array([.040, .045, .040, .028, .021]) + pad, f2)
    return u, tu, l, tl
def leg(P, kneepad=True):
    H, K, A = J['thigh'], J['shin'], J['foot']; f1, f2 = perp(H, K, KN), perp(K, A, KN)
    t, tt = loft(P, lerp(H, K, [0, .25, .5, .8, 1]), [.082, .087, .081, .064, .057], [.076, .088, .085, .066, .054], [.075, .083, .078, .062, .053], f1)
    s, ts = loft(P, lerp(K, A, [0, .12, .33, .7, 1]), [.055, .055, .060, .043, .036], [.052, .050, .046, .040, .038], [.050, .058, .072, .045, .037], f2)
    if kneepad:   # moulded pad worn under the pants: a cup over the patella and a tongue down the shin
        c = K + nrm(f1 + f2) * .030; cup = ellipsoid(P, c, (.056, .062, .050)); tongue = capsule(P, K + f2 * .032 + nrm(A - K) * .03, K + f2 * .030 + nrm(A - K) * .15, .038, .030)
        up = capsule(P, K + f1 * .030 - nrm(K - H) * .02, K + f1 * .030 - nrm(K - H) * .075, .040, .036); pad = smin(smin(cup, tongue, .02), up, .02)
        return smin(t, pad, .012), tt, smin(s, pad, .012), ts
    return t, tt, s, ts
def neck(P): return loft(P, [(0, 1.405, -.065), (0, 1.46, -.035), (0, 1.52, .01), (0, 1.57, .03)], [.075, .060, .060, .062], [.06, .056, .058, .06], [.07, .060, .060, .06], V(0, -.6, .8))[0]
def upper(P): p = mirror(P); u, _, l, _ = arm(p); return smin(smin(torso(p)[0], shoulder(p), .04), smin(u, l, .02), .018)
def lower(P): p = mirror(P); t, _, s, _ = leg(p); return smin(smin(torso(p)[0], glute(p), .04), smin(t, s, .018), .035)
def body(P): return smin(smin(upper(P), lower(P), .012), neck(P), .02)

# ================================================================ garments
wj = nrm(J['hand'] - J['forearm']); aj = nrm(J['foot'] - J['shin']); SP = nrm(V(0, .64, .76)); ND = nrm(V(0, .80, .60))
HEM, COL = V(0, 1.078, -.528), V(0, 1.452, -.02); WAIST = HEM + SP * .09; WR, AN = J['hand'] - wj * .012, J['foot'] - aj * .030
def jersey_sdf(P):
    p = mirror(P); u, _, l, tl = arm(p); T = torso(p)[0]
    tor = smin(smin(T, shoulder(p), .035), glute(p) + .008, .03) - (.010 + .006 * sstep(1.32, 1.12, P[:, 1]))
    tor = np.maximum(np.maximum(smin(tor, neck(p) - .010, .03), -(P - HEM) @ SP), (P - COL) @ ND)
    return smin(tor, smin(u - .011, np.maximum(l - .009 + .003 * sstep(.7, 1, tl), (p - WR) @ wj), .025), .018)
def pants_sdf(P):
    p = mirror(P); t, _, s, ts = leg(p); tor = np.maximum(smin(torso(p)[0], glute(p), .045) - .006, (P - WAIST) @ SP)
    return smin(tor, smin(t - .013, np.maximum(s - .016 + .008 * sstep(.75, 1, ts), (p - AN) @ aj), .03), .04)
def hand_pts():
    f = lambda x, r, *yz: (r, [V(x, *q) for q in yz])
    return dict(index=f(-.0350, .0118, (.035, .008), (.028, .050), (.010, .070), (-.007, .074)), middle=f(-.0115, .0122, (.037, .012), (.006, .044), (-.024, .029), (-.029, .005)),
        ring=f(.0120, .0118, (.036, .010), (.006, .042), (-.024, .027), (-.028, .004)), pinky=f(.0340, .0106, (.032, .006), (.006, .036), (-.021, .024), (-.026, .004)),
        thumb=(.0125, [V(-.030, .024, -.040), V(-.047, .004, -.026), V(-.047, -.022, -.004), V(-.030, -.029, .016)]))
def glove_local(q):
    """Left glove in the hand frame: grip axis = X, bar through the origin."""
    d = loft(q, [(.002, .044, -.082), (.001, .041, -.055), (0, .039, -.025), (-.002, .034, .010)], [.031, .037, .043, .0425], [.022, .017, .0155, .014], [.022, .019, .0165, .0135], V(0, 1, .2), 2.6)[0]
    d = smin(d, ellipsoid(q, (-.026, .028, -.040), (.020, .017, .030)), .012)      # thenar
    for k, (r, p) in hand_pts().items():
        f = np.min([capsule(q, p[i], p[i + 1], r * (1 - .05 * i), r * (.95 - .05 * i)) for i in range(3)], 0)
        f = np.minimum(f, np.min([np.linalg.norm(q - p[i], axis=1) - r * 1.02 for i in (1, 2)], 0))   # joints
        d = smin(d, f, .004 if k != 'thumb' else .009)
        if k != 'thumb': d = smin(d, ellipsoid(q, p[0] + V(0, .004, .002), (.010, .009, .012)), .004)   # TPR knuckle
    d = np.maximum(d, .0168 - np.hypot(q[:, 1], q[:, 2]))                              # flesh squashed flat on the grip
    d += .0016 * np.exp(-((q[:, 2] + .030) / .0022) ** 2) * (q[:, 1] > .04)               # panel seam across the back
    cuff = loft(q, [(.002, .043, -.078), (.003, .049, -.112), (.004, .056, -.132)], [.035, .036, .038], [.026, .027, .029], [.026, .027, .029], V(0, 1, .2), 2.2, cap=.12)[0]
    return smin(d, cuff + .0015 * np.exp(-((q[:, 2] + .092) / .003) ** 2), .008)
def shoe_local(q):
    """Left flat-pedal shoe, frame origin on the pedal contact. Inner side is -X."""
    z = q[:, 2]; w = np.interp(z, [-.16, -.12, -.09, -.03, .03, .066, .1], [.0345, .0355, .0350, .0375, .0470, .0500, .0500]); cx = np.interp(z, [-.16, -.07, -.01, .05, .12], [0, .001, .004, .000, -.010])
    end = np.where(z > .062, (z - .062) / .062, np.where(z < -.128, (-.128 - z) / .036, 0)); hw = w * np.sqrt(np.clip(1 - end ** 2.2, 0, 1)); side = np.where(end < 1, (np.abs(q[:, 0] - cx) - hw) * np.where(end > .6, .55, .95), np.hypot(np.abs(q[:, 0] - cx) * .8, (end - 1) * .04))
    toe = .010 * sstep(.05, .13, q[:, 2]); y = q[:, 1] - toe
    sole = smax(side - .0015, np.abs(y - .013) - .013, .005); sole += .0014 * np.exp(-((y - .021) / .0016) ** 2)
    tr = np.maximum(np.abs((q[:, 0] * 90) % 1 - .5), np.abs((q[:, 2] * 90) % 1 - .5)); sole += .0008 * (tr > .36) * (y < .004)
    up = loft(q, [(0, .058, -.150), (.001, .066, -.115), (.003, .062, -.060), (.002, .050, .005), (-.003, .038, .062), (-.007, .034, .100)], [.032, .036, .038, .044, .048, .043], [.040, .045, .041, .033, .029, .022], [.045, .055, .050, .038, .028, .022], V(0, 1, .12), 2.5)[0]
    col = loft(q, [(0, .06, -.118), (0, .100, -.118), (0, .128, -.112)], [.036, .040, .043], [.045, .049, .047], [.048, .046, .047], V(0, .1, 1), 2.2, cap=.1)[0]; d = smin(up, col, .03)
    d = np.maximum(d, .016 - q[:, 1]); d = smax(d, side - .001, .008)
    tong = box(q, (.001, .098, -.020), (.022, .006, .055), .006, rotx(.42)); d = smin(d, tong, .010)
    for zc, yc in ((-.036, .098), (-.012, .088), (.012, .077), (.034, .066)): d = smin(d, capsule(q, V(-.024, yc - .008, zc + .004), V(.026, yc - .008, zc), .0045), .004)   # laces
    d -= .0015 * sstep(.045, .053, q[:, 2]) ; d = np.minimum(d, 1)
    return smin(d, sole, .0025)

# ================================================================ helmet, goggles (head frame = atlas joint, looking +Z)
HEADM = rotx(np.radians(2)); LID = .925
def shell_base(q, o=0.):
    top = ellipsoid(q, (0, .082, -.008), (.126 + o, .138 + o, .150 + o)); side = ellipsoid(q, (0, .012, -.030), (.117 + o, .105 + o, .122 + o)); return smin(top, side, .05)
def chinbar(q, o=0.):
    """Swept bar: jaw hinge -> chin, pinched and pushed forward like a real DCP-style race lid."""
    p = mirror(q); return loft(p, [(.112, -.012, -.02), (.112, -.030, .055), (.088, -.045, .125), (.045, -.050, .172), (0, -.050, .186), (-.045, -.050, .172)], np.array([.060, .048, .040, .037, .037, .037]) + o, np.array([.016, .017, .019, .021, .022, .021]) + o, np.array([.016, .016, .017, .018, .018, .018]) + o, np.array([(1, 0, 0), (1, 0, .15), (.75, 0, .7), (.35, 0, .95), (0, 0, 1), (-.35, 0, .95)]), 3.0, 30)[0]
def eyeport(q):
    """Volume removed for the face opening."""
    x, y, z = np.abs(q[:, 0]), q[:, 1], q[:, 2]; yc = .054 - .10 * np.maximum(x - .05, 0); h = .054 - .20 * np.maximum(x - .075, 0)
    d = np.maximum(np.abs(y - yc) - h, x - .122); return smax(d, .036 - z + .05 * (y - .05), .02)
def visor(q):
    """One solid peak, gently domed, with a raised centre rib. Thick enough to survive decimation (the old slotted one fell to two rods)."""
    x, y, z = np.abs(q[:, 0]), q[:, 1], q[:, 2]; s = z - .060; top = .172 - .10 * s - .9 * s * s - 2.2 * x * x + .007 * np.exp(-(x / .020) ** 2)
    w = .100 - .16 * np.maximum(s, 0) - .6 * np.maximum(s - .09, 0); d = np.abs(y - top) - .0058; d = smax(d, x - w, .010); d = smax(d, s - .128 + 2.2 * x * x, .010); return smax(d, -s - .030, .006)
def helmet_local(q):
    p = mirror(q); x, y, z = p.T; o = shell_base(q); s = o.copy()
    s -= .006 * np.exp(-(x / .034) ** 4) * sstep(.10, .17, y)                                                        # centre spine
    s -= .007 * np.exp(-((y - .105 - .25 * (z + .02)) / .018) ** 4) * sstep(.08, .10, x)                            # side ridge
    s += .0022 * np.exp(-((y - .030 + .35 * (z + .05)) / .0022) ** 2) * (z < .05)                                       # shut line
    bar = chinbar(q); d = smin(s, bar, .016)
    d = smax(d, -eyeport(q), .008); d = smax(d, -(shell_base(q, -.024)), .004)                                     # hollow inside
    d = smax(d, -(y + .068 - .10 * (z < -.02) * np.maximum(-z - .02, 0)), .008)                                        # neck opening
    def vent(c, h, R=np.eye(3), r=.006): return box(p, c, h, r, R)
    v = np.minimum.reduce([vent((.040, .188, .085), (.012, .05, .026), rotx(-.5)), vent((.074, .152, .070), (.011, .05, .024), rotx(-.4) @ np.eye(3)),     # brow intakes (under visor)
        vent((.045, .205, -.035), (.009, .04, .034)), vent((.040, .13, -.145), (.013, .013, .05), rotx(.3)), vent((.082, .085, -.12), (.014, .010, .05), roty(.6)),    # crown and rear exhausts
        vent((.106, -.046, .060), (.04, .0085, .024), roty(-.15)), vent((.066, -.045, .150), (.020, .012, .03), roty(.75)), vent((.0, -.052, .19), (.026, .0125, .05))])  # cheek + chin ports
    d = smax(d, -np.maximum(v, -(o + .020)), .0035)
    grille = np.minimum(np.abs((x * 95) % 1 - .5), np.abs((y * 95) % 1 - .5)) / 95 - .0012; ch = np.maximum(np.abs(z - .184 + 2.6 * x * x) - .002, np.maximum(x - .030, np.abs(y + .052) - .016)); d = np.minimum(d, np.maximum(ch, grille))
    d = np.minimum(d, visor(q)); scr = np.linalg.norm(p - V(.123, .128, .035), axis=1) - .011; return smin(d, scr, .003)
def goggle_frame(q, o=0.):
    """Curved goggle body filling the eyeport; also defines the lens sheet via `o`."""
    x, y, z = np.abs(q[:, 0]), q[:, 1], q[:, 2]; R = np.hypot(q[:, 0] / 1.0, z + .010); nose = .026 * np.exp(-(x / .020) ** 2) * (y < .05)
    out = np.maximum(np.abs(y - .054) - .046 + np.where(y < .054, nose, 0) + .16 * np.maximum(x - .06, 0), x - .098); return R, out
def frame_sdf(q):
    R, out = goggle_frame(q); d = smax(np.abs(R - .130) - .020, out, .007); lens = np.maximum(-(R - .139), out + .0075); d = smax(d, -lens, .002)
    st = np.maximum(np.abs(shell_base(q, .0015)) - .0022, np.abs(q[:, 1] - .056 + .02 * q[:, 2]) - .0195); st = np.maximum(st, q[:, 2] - .062); return np.minimum(d, st)     # strap runs outside the shell
def lens_sdf(q): R, out = goggle_frame(q); return smax(np.abs(R - .1405 - .0) - .0022, out + .0065, .003)
def face_sdf(q):
    d = smin(ellipsoid(q, (0, .07, .0), (.076, .105, .096)), ellipsoid(q, (0, -.005, .045), (.052, .055, .062)), .03); d = smin(d, capsule(q, V(0, .055, .100), V(0, .022, .122), .009, .013), .014)
    d = smin(d, ellipsoid(q, (0, -.012, .098), (.024, .013, .014)), .010); return d

# ================================================================ cloth pass
def limb_axis(P):
    """Direction of the nearest limb, for anisotropic cloth growth."""
    p = mirror(P); u, _, l, _ = arm(p); th, _, s, _ = leg(p); d = np.stack([torso(p)[0] - .02, u, l, th, s], 1); w = np.exp(-(d - d.min(1, keepdims=True)) / .02); w /= w.sum(1, keepdims=True)
    return nrm(w @ np.stack([SP, nrm(J['forearm'] - J['upper_arm']), wj, nrm(J['shin'] - J['thigh']), aj]))
def loops(F):
    """Boundary edges as next/prev maps: list of ordered vertex loops."""
    he = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]); S = set(map(tuple, he.tolist())); nx = {b: a for a, b in S if (b, a) not in S}; out = []
    while nx:
        a = next(iter(nx)); L = [a]; b = nx.pop(a)
        while b != a and b in nx: L.append(b); b = nx.pop(b)
        if len(L) > 8: out.append(np.array(L))
    return out
MX = np.array([-1., 1, 1]); both = lambda O, n: [(O, n), (O * MX, n * MX)]
def smooth_loops(X, F, it, planes=()):
    """Fairs garment openings; with planes given, snaps each opening onto its nearest cutting plane first."""
    X = X.copy()
    for L in loops(F):
        for _ in range(it): X[L] = X[L] * .5 + .25 * (X[np.roll(L, 1)] + X[np.roll(L, -1)])
        if planes: c = X[L].mean(0); O, n = min(planes, key=lambda q: np.linalg.norm(c - q[0])); X[L] -= ((X[L] - O) @ n)[:, None] * n
    return X
def shell_mesh(sdf, h):
    f = Field(sdf, (-.66, .42, -.80), (.66, 1.52, .34), h); X, F = f.mesh(); return relax(X, F, f, it=12), F
def grow_noise(X, seed): return np.clip(1 + .9 * vnoise(X, 6, seed) + .25 * vnoise(X, 15, seed + 1), 0, 2.2)     # uneven slack: folds gather, not washboard
def sim_pants(h=.0085):
    X, F = shell_mesh(pants_sdf, h); lo = ((X - WAIST) @ SP > -.004) & (X[:, 2] < -.25) & (X[:, 1] > 1.1); an = ((mirror(X) - AN) @ aj > -.004) & (X[:, 1] < .7)
    X, F, lo, an = compact(X, F[~(lo | an)[F].all(1)], lo, an); X = smooth_loops(X, F, 6, [(WAIST, SP)] + both(AN, aj)); A = limb_axis(X); p = mirror(X); s = (p - J['shin']) @ aj; back = ((p - J['shin']) @ KN) < .02
    al = (.035 + .10 * np.exp(-(s / .08) ** 2) * back + .07 * sstep(.27, .38, s)) * grow_noise(X, 5); ar = .035 + .03 * sstep(.05, -.1, s)
    al = np.where(((p - J['shin']) @ KN > .015) & (np.abs(s) < .13), .02, al)                        # stretched tight over the pad
    P = cloth(X, F, bodyF, np.stack([al, ar], 1), A, np.where(lo, 1., 0) + np.where(an, .9, 0), V(0, -3, -1.), steps=110, iters=14, bend=.35, gap=.004, maxout=.045); return smooth_loops(P, F, 5), F, X
def sim_jersey(h=.0085):
    X, F = shell_mesh(jersey_sdf, h); hem = ((X - HEM) @ SP < .004) & (np.abs(X[:, 0]) < .26) & (X[:, 2] < -.3); col = ((X - COL) @ ND > -.004) & (np.abs(X[:, 0]) < .12); wr = ((mirror(X) - WR) @ wj > -.004) & (np.abs(X[:, 0]) > .3)
    X, F, hem, col, wr = compact(X, F[~(hem | col | wr)[F].all(1)], hem, col, wr); X = smooth_loops(X, F, 6, [(HEM, SP), (COL, ND)] + both(WR, wj))
    A = limb_axis(X); p = mirror(X); u, tu, l, tl = arm(p); ia = sstep(.01, -.02, np.minimum(u, l) - torso(p)[0]); s = (p - J['forearm']) @ wj
    al = (.045 * (1 - ia) + ia * (.05 + .09 * np.exp(-(s / .07) ** 2) + .06 * sstep(.16, .24, s))) * grow_noise(X, 11); ar = .045 * (1 - ia) + ia * .035 * sstep(.22, .05, s)      # slack round the body, hardly any along it: drape, not ribs
    gap = .005 + .013 * sstep(.17, .09, (X - HEM) @ SP) * (1 - ia)
    P = cloth(X, F, bodyF, np.stack([al, ar], 1), A, np.where(col, 1., 0) + np.where(wr, .9, 0), V(0, -3.5, -2.5), steps=130, iters=14, bend=.55, gap=gap, maxout=.045 - .020 * ia); return smooth_loops(P, F, 5), F, X
def build_body(): return Field(body, (-.66, .34, -.78), (.66, 1.64, .34), .005)
bodyF = None

# ================================================================ low poly, UVs, weights
import bpy, bmesh
def b_mesh(X, F, name='m'):
    m = bpy.data.meshes.new(name); m.from_pydata(np.stack([X[:, 0], -X[:, 2], X[:, 1]], 1).tolist(), [], F.tolist()); m.polygons.foreach_set('use_smooth', np.ones(len(F), bool)); m.update(); return m
def from_b(co): return np.stack([co[:, 0], co[:, 2], -co[:, 1]], 1)
def b_read(m):
    X = np.zeros(len(m.vertices) * 3); m.vertices.foreach_get('co', X); F = np.zeros(len(m.polygons) * 3, int); m.polygons.foreach_get('vertices', F); return from_b(X.reshape(-1, 3)), F.reshape(-1, 3)
def active(m):
    o = bpy.data.objects.new(m.name, m); bpy.context.scene.collection.objects.link(o)
    for q in bpy.context.selected_objects: q.select_set(False)
    o.select_set(True); bpy.context.view_layer.objects.active = o; return o
def decimate(X, F, tris):
    o = active(b_mesh(X, F)); d = o.modifiers.new('d', 'DECIMATE'); d.ratio = tris / len(F); d.use_collapse_triangulate = True; bpy.ops.object.modifier_apply(modifier='d')
    r = b_read(o.data); bpy.data.objects.remove(o); return r
def hem_folds(X, F, depth=.016, th=.0028):
    """Turns raw cloth edges into a rolled hem with visible thickness."""
    N = vnormals(X, F); A = adj(F, len(X)); X = [X]; FF = [F]; n = len(X[0])
    for L in loops(F):
        v = X[0][L]; t = nrm(np.roll(v, -1, 0) - np.roll(v, 1, 0)); inn = nrm(np.cross(N[L], t)); inn *= np.sign(((A[L] @ X[0] - v) * inn).sum(1).mean())
        r1 = v - N[L] * th - inn * .0005; r2 = v - N[L] * th * 1.6 + inn * depth; k = len(L); a = L; b = n + np.arange(k); c = b + k; n += 2 * k; X += [r1, r2]
        for p, q in ((a, b), (b, c)): p2, q2 = np.roll(p, -1), np.roll(q, -1); FF += [np.stack([p, p2, q], 1), np.stack([p2, q2, q], 1)]
        f = FF[-4][0]; Y = np.concatenate(X); 
        if np.cross(Y[f[1]] - Y[f[0]], Y[f[2]] - Y[f[0]]) @ (inn[0]) > 0: FF[-4:] = [g[:, ::-1] for g in FF[-4:]]    # rim must face out of the opening
    return np.concatenate(X), np.concatenate(FF)
def unwrap(X, F, margin=.004, angle=62):
    o = active(b_mesh(X, F)); bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=np.radians(angle), island_margin=margin, area_weight=.3, correct_aspect=False, scale_to_bounds=False)
    bpy.ops.uv.select_all(action='SELECT'); bpy.ops.uv.average_islands_scale(); bpy.ops.uv.pack_islands(margin=margin, rotate=True); bpy.ops.object.mode_set(mode='OBJECT')
    m = o.data; uv = np.zeros(len(m.loops) * 2); m.uv_layers.active.data.foreach_get('uv', uv); n = np.zeros(len(m.vertices) * 3); m.vertices.foreach_get('normal', n); X, F = b_read(m); bpy.data.objects.remove(o)
    return dict(X=X, F=F, uv=uv.reshape(-1, 3, 2), N=from_b(n.reshape(-1, 3)))

BONES = [('hips', None, 'hips', 'spine1'), ('spine1', 'hips', 'spine1', 'spine2'), ('spine2', 'spine1', 'spine2', 'chest'), ('chest', 'spine2', 'chest', 'neck'), ('neck', 'chest', 'neck', 'head'), ('head', 'neck', 'head', 'head_end')]
for sd in 'lr':
    BONES += [(f'{n}_{sd}', p if p in ('hips', 'chest') else f'{p}_{sd}', h, t) for n, p, h, t in [('clavicle', 'chest', 'clavicle', 'upper_arm'), ('upper_arm', 'clavicle', 'upper_arm', 'forearm'), ('forearm', 'upper_arm', 'forearm', 'hand'), ('hand', 'forearm', 'hand', 'hand_end'),
        ('fingers', 'hand', 'knuckle', 'finger_end'), ('index', 'hand', 'index_k', 'index_end'), ('thigh', 'hips', 'thigh', 'shin'), ('shin', 'thigh', 'shin', 'foot'), ('foot', 'shin', 'foot', 'toes'), ('toes', 'foot', 'toes', 'toe_end')]]
J['finger_end'] = GRIP + GRIPM @ V(.010, -.02, .04); J['index_end'] = GRIP + GRIPM @ V(-.036, .01, .07); BI = {b[0]: i for i, b in enumerate(BONES)}
def weights(X, F, kind):
    """Analytic weights from limb coordinates (planes through joints), diffused over the mesh; max 4 influences."""
    n = len(X); W = np.zeros((n, len(BONES))); p = mirror(X); L = X[:, 0] >= 0
    def put(name, w): W[L, BI[name + '_l']] += w[L]; W[~L, BI[name + '_r']] += w[~L]
    sp = [J[k] for k in ('hips', 'spine1', 'spine2', 'chest', 'neck', 'head')]; rest = np.ones(n); at = lambda O, d, a, b: sstep(a, b, (p - O) @ d)
    def spine(w):
        for k in range(5, 0, -1):
            d = nrm(sp[k] - sp[k - 1]) if k == 5 else nrm(sp[k + 1 if k < 5 else k] - sp[k - 1]); m = sstep(-.055, .055, (X - sp[k]) @ d) if k < 5 else sstep(-.02, .05, (X - sp[k]) @ d)
            W[:, BI[('hips', 'spine1', 'spine2', 'chest', 'neck', 'head')[k]]] += w * m; w = w * (1 - m)
        W[:, BI['hips']] += w
    S, E, H_, K, A = J['upper_arm'], J['forearm'], J['hand'], J['shin'], J['foot']; ua, fa = nrm(E - S), nrm(H_ - E); td, sh = nrm(K - J['thigh']), nrm(A - K)
    if kind in ('jersey', 'pants', 'skin'):
        d_t = np.minimum(torso(p)[0], glute(p)); u, _, l, _ = arm(p); th, _, s, _ = leg(p, False)
        if kind == 'jersey':
            wa = at(S, ua, -.055, .055) * sstep(.05, -.02, np.minimum(u, l) - d_t); wf = at(E, nrm(ua + fa), -.045, .045); put('forearm', wa * wf); put('upper_arm', wa * (1 - wf)); rest = rest - wa
            wc = sstep(.05, .15, p[:, 0]) * sstep(.16, .06, np.linalg.norm(p - S, axis=1)) * .75; put('clavicle', rest * wc); rest = rest * (1 - wc)
        wl = at(J['thigh'], td, -.06, .11) * sstep(.05, -.03, np.minimum(th, s) - d_t) * sstep(.0, .04, p[:, 0]) * (1 if kind == 'pants' else .55 * (1 - sstep(.05, .10, d_t)) * np.clip(rest, 0, 1))   # sleeves hang near the knees: keep them off the legs
        ws = at(K, nrm(td + sh), -.045, .045); put('shin', wl * ws * (kind == 'pants')); put('thigh', wl * (1 - ws)); rest = rest - wl * (1 if kind == 'pants' else (1 - ws)); spine(np.clip(rest, 0, 1))
    elif kind == 'glove':
        q = (p - GRIP) @ GRIPM; c = sstep(-.088, -.126, q[:, 2]); t = np.linalg.norm(q - V(-.040, -.01, -.01), axis=1) < .034
        thumb = (np.min([capsule(q, a, b, .0125) for a, b in zip(hand_pts()['thumb'][1][:-1], hand_pts()['thumb'][1][1:])], 0) < .002) & (q[:, 1] < .022)
        fg = sstep(.006, .026, q[:, 2] - .35 * np.minimum(q[:, 1] - .03, 0)) * ~thumb; ix = fg * sstep(-.0225, -.0245, q[:, 0]); put('forearm', c); put('index', ix * (1 - c)); put('fingers', (fg - ix) * (1 - c)); put('hand', (1 - fg) * (1 - c))
    elif kind == 'shoe':
        q = (p - PEDAL) @ FOOTM; c = sstep(.088, .135, q[:, 1]) * .55; t = sstep(.025, .065, q[:, 2]); put('shin', c); put('toes', t * (1 - c)); put('foot', (1 - c) * (1 - t))
    else: W[:, BI['head']] = 1
    if kind in ('jersey', 'pants'):
        A_ = adj(F, n)
        for _ in range(5): W = .5 * W + .5 * (A_ @ W)
    o = np.argsort(-W, 1)[:, 4:]; np.put_along_axis(W, o, 0, 1); return W / W.sum(1, keepdims=True)

# ================================================================ texture painting (evaluated per texel in 3D)
from PIL import Image, ImageDraw, ImageFont
hexc = lambda h: np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])
OUTFITS = [dict(light='#974726', dark='#25322d', acc='#d6c49c', ink='#161a19', pant='#2b2e2d', knee='#3a3f3c', shell='#c4bdac'),
           dict(light='#5d7486', dark='#1f2529', acc='#c9a24d', ink='#14171a', pant='#4a4a44', knee='#33342f', shell='#30383e'),
           dict(light='#6e2a26', dark='#1c1a1b', acc='#cfc3aa', ink='#131112', pant='#1d1e20', knee='#2b2c2e', shell='#b9b3a5')]
def text_mask(txt, tw, spacing=.04):
    f = ImageFont.truetype('/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf', 200); w = sum(f.getlength(c) * (1 + spacing) for c in txt); im = Image.new('L', (int(w) + 20, 230)); d = ImageDraw.Draw(im); x = 10
    for c in txt: d.text((x, 0), c, 255, f); x += f.getlength(c) * (1 + spacing)
    bb = im.getbbox(); im = im.crop((0, bb[1], im.width, bb[3])); a = np.asarray(im, float) / 255; h = tw * a.shape[0] / a.shape[1]
    def f_(u, v): return ndimage.map_coordinates(a, [(.5 - v / h) * a.shape[0], (u / tw + .5) * a.shape[1]], order=1, mode='constant')     # u right, v up, metres
    return f_
class Paint:
    def __init__(s, n, rgb, rough): s.c = np.tile(hexc(rgb), (n, 1)); s.r = np.full(n, rough); s.m = np.zeros(n); s.h = np.zeros(n)
    def mix(s, w, rgb=None, rough=None, metal=None):
        w = np.clip(w, 0, 1)
        if rgb is not None: s.c += (hexc(rgb) - s.c) * w[:, None]
        if rough is not None: s.r += (rough - s.r) * w
        if metal is not None: s.m += (metal - s.m) * w
line = lambda d, w, a=.0008: sstep(w + a, w - a, np.abs(d))
def edge(d, a=.0007): return sstep(-a, a, d)
def weave(P, p): k = 2 * np.pi / p; return np.sin(P[:, 0] * k) * np.sin(P[:, 1] * k) + np.sin(P[:, 1] * k + 1) * np.sin(P[:, 2] * k) + np.sin(P[:, 2] * k + 2) * np.sin(P[:, 0] * k + 1)
def topo(P): f = vnoise(P, 7.5, 21) + .4 * vnoise(P, 17, 22); g = f * 5; return np.abs(g - np.round(g))
def stitch(P, d, off): return line(d - off, .0006) * (np.sin((P @ V(1, 1.3, .8)) * 1500) > -.2)
def paint_jersey(P, N, o):
    p = mirror(P); t = Paint(len(P), o['dark'], .86); s = (P - HEM) @ SP; u, tu, l, tl = arm(p); ia = np.minimum(u, l) < torso(p)[0] - .004; low = u > l; xa = np.where(low, 1 + tl, tu); dark = sstep(.02, .0, 0 * s)
    b = np.where(ia, 1.52 - xa, 1.) * .3       # signed metres to the yoke boundary
    b = np.where((s > .12) & (p[:, 0] > .10) & ~ia, np.maximum(b, .05), b)
    tl_ = topo(P); t.mix(line(tl_, .035, .02) * .55, '#3f5047' if o['dark'] == '#25322d' else o['pant']); t.mix(edge(b), o['light']); t.mix(edge(b + .021) * (1 - edge(b + .007)), o['acc'])
    back = (N @ V(0, .8, -.6) > .1) & ~ia; front = (N @ V(0, -.8, .6) > .1) & ~ia
    T = text_mask('LOAMLINE', .235); t.mix(T(-P[:, 0], s - .385) * back, o['ink']); T2 = text_mask('07', .10, .02); t.mix(T2(-P[:, 0], s - .262) * back, o['ink']); T3 = text_mask('LOAMLINE', .17); t.mix(T3(P[:, 0], s - .372) * front, o['ink'])
    rag = (p[:, 0] - .150 - .10 * (.40 - s)); seam = np.where(~low | ~ia, rag, 9); cuff = (tl > .885) & low; hem = s - .018; col = (P - COL) @ ND
    t.mix(edge(col + .018, .001) * (neck(p) < .024), o['dark']); t.mix(cuff * 1., o['dark'])
    t.h -= .0007 * np.exp(-(seam / .0016) ** 2) + .0006 * np.exp(-(hem / .0014) ** 2) * ~ia + .0006 * np.exp(-((col + .018) / .0014) ** 2) * (neck(p) < .024)
    t.mix(stitch(P, seam, .004) * .5 + stitch(P, seam, -.004) * .5 + stitch(P, hem, -.004) * ~ia * .6, o['acc'], .7)
    t.h += np.where(cuff, .0005 * np.sin((p @ np.cross(wj, V(0, 1, 0))) * 1800), 0) + .00007 * weave(P, .0036); t.c *= (1 + .025 * weave(P, .0036))[:, None]; t.c *= (1 + .05 * vnoise(P, 30, 3))[:, None]; return t
def paint_pants(P, N, o):
    p = mirror(P); t = Paint(len(P), o['pant'], .8); th, tt, s, ts = leg(p, False); low = s < th; K = J['shin']; f = nrm(perp(J['thigh'], K, KN) + perp(K, J['foot'], KN)); x = np.where(low, 1 + ts, tt); fr = (p - np.where(low[:, None], K + np.outer(ts, J['foot'] - K), J['thigh'] + np.outer(tt, K - J['thigh']))) @ f; out = N * np.where(P[:, :1] < 0, MX, 1.) @ nrm(V(1, .15, -.25))
    kn = np.minimum(np.minimum((x - .70) * .44, (1.36 - x) * .43), fr - .012); t.mix(edge(kn), o['knee'], .72); t.h += .0011 * edge(kn, .002); rib = (x > .70) & (x < .86) & (kn > .004); t.h += rib * .0011 * np.abs(np.sin(x * .44 * np.pi / .0085))
    t.mix(line(kn + .004, .0022), o['acc'], .6); bk = (kn < -.012) & (x > .84) & (x < 1.14); t.h += bk * .0009 * np.abs(np.sin(x * .44 * np.pi / .010)); t.mix(bk * .5, o['ink'])
    axis = nrm(K - J['thigh']); al = (p - J['thigh']) @ axis; ac = (p - J['thigh']) @ nrm(np.cross(axis, V(1, 0, 0))); T = text_mask('LOAMLINE', .19); sgn = np.where(P[:, 0] > 0, 1, -1)
    side = (out > .2) & (x < .75) & (x > .1); t.mix(T((al - .205) * -sgn, ac) * side, o['light'])
    vz = np.where(x < 1, 9, p[:, 0] - K[0] - .038 + .10 * (x - 1)); sm = np.where(x < 1, (N @ V(1, 0, 0)) * 0 + np.abs(ac + .045), 9); t.h -= .0007 * np.exp(-((sm - .0) / .0016) ** 2); t.mix(line(sm - .004, .0007) * .35, o['light'])
    mud = np.clip(sstep(.95, .45, P[:, 1]) * (.45 + vnoise(P, 30, 8) * .5 + .4 * vnoise(P, 90, 9)), 0, 1) * .5 + (vnoise(P, 160, 10) > 1.12 + .9 * sstep(.5, 1., P[:, 1]) - .3) * .55 * sstep(1.05, .7, P[:, 1]); t.mix(mud, '#5a4632', .95)
    t.h += .00006 * weave(P, .0032); t.c *= (1 + .03 * weave(P, .0032))[:, None]; return t
def paint_glove(q, N, o):
    t = Paint(len(q), o['ink'], .75); t.c = t.c * 1.0 + .02; back = edge(q[:, 1] - .041, .002) * (q[:, 2] < .012); t.mix(back, o['dark'], .7); d = (q[:, 2] + .045 + .9 * (q[:, 0] - .004)); t.mix(back * edge(d) * edge(.016 - d), o['light']); t.mix(back * edge(d - .019) * edge(.024 - d), o['acc'])
    cuff = q[:, 2] < -.092; t.mix(cuff * 1., o['ink'], .6); t.mix(cuff * (np.abs(q[:, 0] - .004) < .017) * (q[:, 1] > .06), o['acc'], .5)
    kn = np.min([np.linalg.norm((q - v[1][0] - V(0, .006, .002)) / V(1, 1, 1.25), axis=1) for k, v in hand_pts().items() if k != 'thumb'], 0); t.mix(edge(.0085 - kn), o['knee'], .45); t.h += .0009 * edge(.0085 - kn, .0015)
    palm = (q[:, 1] < .02) & (np.hypot(q[:, 1], q[:, 2]) < .024); t.mix(palm * 1., '#4b433a', .9); t.h += .00005 * weave(q, .0026); t.c *= (1 + .04 * weave(q, .0026))[:, None]; return t
def paint_shoe(q, N, o):
    t = Paint(len(q), '#23282a', .72); toe = .010 * sstep(.05, .13, q[:, 2]); y = q[:, 1] - toe; t.mix(edge(.0262 - y), '#6f583e', .8); t.mix(line(y - .0205, .0012), '#5a452f')
    cap = edge(q[:, 2] - .066) * (y > .029); t.mix(cap, '#15181a', .55); st = np.maximum(np.abs(q[:, 2] + .085 - .5 * (q[:, 1] - .05)) - .011, .034 - q[:, 1]); t.mix(edge(-st) * (np.abs(q[:, 0]) > .02), o['light'], .6); t.h += .0008 * edge(-st, .0015)
    lace = (np.abs(q[:, 0] - .001) < .026) & (q[:, 2] > -.045) & (q[:, 2] < .040) & (y > .055); zz = np.min([np.abs(q[:, 2] - z) for z in (-.034, -.010, .012, .034)], 0); t.mix(lace * edge(.0052 - zz), o['light'], .85); t.mix((y > .118) * 1., o['ink'], .9)
    t.h -= .0008 * np.exp(-((q[:, 2] - .066) / .0014) ** 2) * (y > .029); mud = np.clip(sstep(.085, .01, q[:, 1]) * (.55 + .6 * vnoise(q, 60, 4) + .3 * vnoise(q, 170, 5)), 0, 1) * .75; t.mix(mud, '#4d3a28', .95); return t
def paint_helmet(q, N, o):
    p = mirror(q); x, y, z = p.T; sb = shell_base(q); t = Paint(len(q), o['shell'], .34); vis = np.abs(visor(q)) < .004; bar = chinbar(q) < .003
    sw = y - .075 - .32 * (z + .02) + .16 * np.maximum(-z, 0); a = edge(-sw) * ~vis; t.mix(a, o['dark'], .42); t.mix(line(sw + .008, .0032) * ~vis, o['acc']); sw2 = .018 - np.abs(x) ; t.mix(edge(sw2) * edge(y - .15, .002) * ~vis, o['dark']); t.mix(line(sw2 + .004, .0016) * (y > .15) * ~vis, o['acc'])
    t.mix((bar & (y < -.012)) * 1., o['dark']); T = text_mask('LOAM', .075); t.mix(T(-(q[:, 2] + .045) * np.sign(q[:, 0]), y - .008) * (np.abs(N[:, 0]) > .55) * (sb > -.012), o['light'])
    t.mix(vis * 1., o['dark'], .45); t.mix(vis * line(x - .083, .0035) * (N[:, 1] > .3), o['acc'])
    ins = (sb < -.0045) & ~bar & ~vis; t.mix(ins * 1., '#0d0e0f', .95); ib = bar & (chinbar(q) < -.004); t.mix(ib * 1., '#0d0e0f', .95); t.mix((N @ V(0, -1, 0) > .5) * (y < -.05) * ~bar, '#111314', .9)
    scr = np.linalg.norm(p - V(.123, .128, .035), axis=1) < .0125; t.mix(scr * 1., '#1a1c1d', .4); t.h += .00002 * vnoise(q, 1500, 2) ; return t
def paint_frame(q, N, o):
    t = Paint(len(q), '#121415', .55); st = np.hypot(q[:, 0], q[:, 2]) > 0; b = (np.abs(shell_base(q, .0015)) < .006) & (q[:, 2] < .062); yy = q[:, 1] - .056 + .02 * q[:, 2]; t.mix(b * 1., o['acc'], .85); t.mix(b * edge(np.abs(yy) - .0125), o['ink']); T = text_mask('LOAMLINE', .10)
    ang = np.arctan2(q[:, 0], -q[:, 2]) * .125; t.mix(b * T(-ang, yy) * (q[:, 2] < 0), o['light']); t.h += b * .00012 * np.sin(yy * 2 * np.pi / .0022); return t
def paint_skin(q, N, o): t = Paint(len(q), '#a4735a', .55); t.c *= (1 + .06 * vnoise(q, 60, 1) + .04 * vnoise(q, 200, 2))[:, None]; t.mix(np.exp(-(np.linalg.norm(q - V(0, .02, .125), axis=1) / .02) ** 2) * .35, '#b0604c'); return t

# ================================================================ baking
def subdivide(X, F, *att):
    e = np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), 1); u, i = np.unique(e, axis=0, return_inverse=True); i = i.reshape(-1) + len(X); m = len(F); a, b, c = i[:m], i[m:2 * m], i[2 * m:]
    F2 = np.concatenate([np.stack([F[:, 0], a, c], 1), np.stack([a, F[:, 1], b], 1), np.stack([c, b, F[:, 2]], 1), np.stack([a, b, c], 1)]); return (np.concatenate([X, X[u].mean(1)]), F2) + tuple(np.concatenate([q, q[u].mean(1)]) for q in att)
class ClothSource:
    """Hi-res cloth: gives normal, material-space position (pre-drape, so prints follow the folds) and fold cavity."""
    def __init__(s, X, F, X0):
        N = vnormals(X, F); A = adj(F, len(X)); D = A @ X - X; cav = (D * N).sum(1); [cav := .5 * cav + .5 * (A @ cav) for _ in range(2)]; cav = cav / .0010
        for _ in range(2): X, F, N, X0, cav = subdivide(X, F, N, X0, cav[:, None] if cav.ndim == 1 else cav)
        s.N, s.X0, s.cav, s.t = N, X0, cav[:, 0], cKDTree(X)
    def __call__(s, P, Nl):
        d, i = s.t.query(P, 6, workers=2); w = 1 / (d + 6e-4) ** 2; w /= w.sum(1, keepdims=True); f = lambda a: (a[i] * w[..., None]).sum(1); n = nrm(f(s.N)); bad = (n * Nl).sum(1) < .15; n[bad] = Nl[bad]; return n, f(s.X0), np.where(bad, .4, (s.cav[i] * w).sum(1))
class FieldSource:
    """Rigid parts: exact SDF gradient. Several fields may share one atlas; nearest surface wins."""
    def __init__(s, fields, O, M): s.f, s.O, s.M = fields, O, M
    def __call__(s, P, Nl):
        q = (P - s.O) @ s.M; k = np.argmin([np.abs(f(q)) for f in s.f], 0); n = np.zeros_like(q); s.kind = k
        for j, f in enumerate(s.f):
            m = k == j; r = q[m]
            for _ in range(2): r = r - f.grad(r) * np.clip(f(r), -.003, .003)[:, None]
            q[m] = r; n[m] = f.grad(r, f.h * .8)
        n = n @ s.M.T; bad = (n * Nl).sum(1) < .1; n[bad] = Nl[bad]; c = sum(np.clip(e - np.min([f(q + (n @ s.M) * e) for f in s.f], 0), 0, e) / e for e in (.004, .009, .018)) / 3; return n, q, c * 1.6
def bake(low, src, paint, size, name, outfits=(0,), q=86):
    X, F, uv, N = low['X'], low['F'], low['uv'], low['N']; ID, BC = raster(uv, uv, size); m = ID >= 0; i, b = ID[m], BC[m]; T = X[F[i]]; P = (T * b[..., None]).sum(1); Nl = nrm((N[F[i]] * b[..., None]).sum(1))
    d1, d2 = X[F[:, 1]] - X[F[:, 0]], X[F[:, 2]] - X[F[:, 0]]; a1, a2 = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]; det = a1[:, 0] * a2[:, 1] - a1[:, 1] * a2[:, 0]; det = np.where(np.abs(det) < 1e-12, 1e-12, det)[:, None]
    Pu, Pv = (d1 * a2[:, 1:] - d2 * a1[:, 1:]) / det, (d2 * a1[:, :1] - d1 * a2[:, :1]) / det; ar = np.linalg.norm(np.cross(d1, d2), axis=1) / 2; print(f'{name}: {len(F)} tris, {np.sqrt(ar.sum() / m.sum()) * 1000:.2f} mm/texel, fill {m.mean():.2f}', flush=True)
    n, P0, cav = src(P, Nl); Nr = n @ getattr(src, 'M', np.eye(3)); Pu, Pv = Pu[i], Pv[i]; proj = lambda t: nrm(t - Nl * (t * Nl).sum(1)[:, None]); Tn, Bn = proj(Pu), proj(Pv)
    k = getattr(src, 'kind', None); files = {}
    for o in outfits:
        ps = paint if isinstance(paint, tuple) else (paint,); t = ps[0](P0, Nr, OUTFITS[o])
        if len(ps) > 1:
            t2 = ps[1](P0, Nr, OUTFITS[o])
            for a in 'crmh': getattr(t, a)[k == 1] = getattr(t2, a)[k == 1]
        ao = np.clip(1 - .75 * np.clip(cav, 0, 1.2), .15, 1); rgb = t.c * (1 - .28 * (1 - ao))[:, None] * (1 + .06 * np.clip(-cav, 0, 1))[:, None]
        if o == outfits[0]:
            H = np.zeros((size, size)); H[m] = t.h; H = dilate(H, m); gy, gx = np.gradient(H); hu, hv = gx[m] * size / np.maximum(np.linalg.norm(Pu, axis=1), 1e-6), gy[m] * size / np.maximum(np.linalg.norm(Pv, axis=1), 1e-6)
            n = nrm(n - Tn * np.clip(hu, -1.2, 1.2)[:, None] - Bn * np.clip(hv, -1.2, 1.2)[:, None]); c = np.cross(Tn, Bn); D = (c * Nl).sum(1); D = np.where(np.abs(D) < .1, .1, D); nx, ny, nz = (np.cross(Bn, Nl) * n).sum(1) / D, (np.cross(Nl, Tn) * n).sum(1) / D, (c * n).sum(1) / D
            tn = nrm(np.stack([nx, ny, np.maximum(nz, .05)], 1)); I = np.zeros((size, size, 3)); I[m] = tn * .5 + .5; files['normal'] = dilate(I, m); I = np.zeros((size, size, 3)); I[m] = np.stack([ao, np.clip(t.r + .06 * vnoise(P0, 45, 6), .05, 1), t.m], 1); files['orm'] = dilate(I, m)
        I = np.zeros((size, size, 3)); I[m] = rgb; files[f'color{o}'] = dilate(I, m)
    out = {}
    for f, I in files.items():
        out[f] = f'{CACHE}/rider_{name}_{f}.jpg'; im = Image.fromarray((np.clip(I[::-1], 0, 1) * 255 + .5).astype(np.uint8))
        if f == 'orm': im = im.resize((size // 2, size // 2), Image.BOX)
        im.save(out[f], quality=q if f != 'normal' else 90, subsampling=0 if f == 'normal' else 2)
    return out

# ================================================================ assemble
def rigid(fn, lo, hi, h, O, M, tris, name, paint, size, angle=62, outfits=(0,)):
    fns = fn if isinstance(fn, tuple) else (fn,); fs = [Field(f, lo, hi, h) for f in fns]; Xs, Fs, n = [], [], 0
    for f, k in zip(fs, tris):
        X, F = f.mesh(); A = adj(F, len(X)); X = X + .3 * (A @ X - X); c = components(F, len(X)); big = np.bincount(c) > 150; X, F = compact(X, F[big[c[F[:, 0]]]]); X, F = decimate(X, F, k); Xs.append(X); Fs.append(F + n); n += len(X)
    low = unwrap(np.concatenate(Xs) @ M.T + O, np.concatenate(Fs), angle=angle); return low, bake(low, FieldSource(fs, O, M), paint, size, name, outfits)
def garment(sim, tris, name, paint, size):
    P, F, X0 = sim; X, Fl = decimate(P, F, tris); X, Fl = hem_folds(smooth_loops(X, Fl, 3), Fl); low = unwrap(X, Fl, angle=70); return low, bake(low, ClothSource(P, F, X0), paint, size, name, (0, 1, 2))
def skin_sdf(P): return smin(neck(P), face_sdf((P - J['head']) @ HEADM), .02)
def material(name, tex, rough=.6, metal=0., color=None, spec=.5):
    m = bpy.data.materials.new(name); m.use_nodes = True; m.use_backface_culling = name not in ('jersey', 'pants'); nt = m.node_tree; b = nt.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if color is not None: b.inputs['Base Color'].default_value = (*color, 1)
    def img(p, cs):
        n = nt.nodes.new('ShaderNodeTexImage'); n.image = bpy.data.images.load(p); n.image.colorspace_settings.name = cs; n.image.name = os.path.basename(p)[:-4]; return n
    if tex:
        nt.links.new(img(tex['color0'], 'sRGB').outputs[0], b.inputs['Base Color']); s = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(img(tex['orm'], 'Non-Color').outputs[0], s.inputs[0]); nt.links.new(s.outputs[1], b.inputs['Roughness']); nt.links.new(s.outputs[2], b.inputs['Metallic'])
        n = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(img(tex['normal'], 'Non-Color').outputs[0], n.inputs['Color']); nt.links.new(n.outputs[0], b.inputs['Normal'])
    return m
def build_parts():
    global bodyF; bodyF = cached('body', build_body, body, upper, lower, torso, leg, arm, neck, glute, shoulder, loft); src = (body, upper, lower, torso, leg, arm, neck, loft, cloth, limb_axis, grow_noise, smooth_loops, shell_mesh)
    P = {}; cl = (bake, decimate, unwrap, ClothSource, hem_folds, OUTFITS, text_mask); rg = (rigid, bake, decimate, unwrap, FieldSource, OUTFITS); hd = (J['head'], HEADM)
    jer = cached('sim_jersey', sim_jersey, jersey_sdf, *src); pan = cached('sim_pants', sim_pants, pants_sdf, *src)
    P['jersey'] = cached('jersey', lambda: garment(jer, 11500, 'jersey', paint_jersey, 1024), paint_jersey, sim_jersey, jersey_sdf, topo, *cl, *src); P['pants'] = cached('pants', lambda: garment(pan, 9500, 'pants', paint_pants, 1024), paint_pants, sim_pants, pants_sdf, *cl, *src)
    P['gloves'] = cached('gloves', lambda: rigid(glove_local, (-.07, -.05, -.15), (.07, .09, .1), .0014, GRIP, GRIPM, [3300], 'gloves', paint_glove, 512), glove_local, hand_pts, paint_glove, *rg)
    P['shoes'] = cached('shoes', lambda: rigid(shoe_local, (-.07, -.01, -.2), (.07, .16, .15), .002, PEDAL, FOOTM, [2500], 'shoes', paint_shoe, 512), shoe_local, paint_shoe, *rg)
    P['helmet'] = cached('helmet', lambda: rigid((helmet_local, frame_sdf), (-.15, -.1, -.18), (.15, .24, .26), .0018, *hd, [7900, 1700], 'helmet', (paint_helmet, paint_frame), 1024, 55, (0, 1, 2)), helmet_local, frame_sdf, goggle_frame, visor, chinbar, eyeport, shell_base, paint_helmet, paint_frame, *rg)
    P['lens'] = cached('lens', lambda: rigid(lens_sdf, (-.12, -.02, -.02), (.12, .13, .17), .002, *hd, [500], 'lens', paint_skin, 64), lens_sdf, goggle_frame, *rg)
    f = lambda q: skin_sdf(q @ HEADM.T + J['head']); f.h = 1; P['skin'] = cached('skin', lambda: rigid(f, (-.11, -.15, -.13), (.11, .17, .15), .003, *hd, [1300], 'skin', paint_skin, 256), skin_sdf, face_sdf, paint_skin, *rg); return P
def smooth_normals(m, low, f, O, M):
    q = (low['X'] - O) @ M; n = f.grad(q, .004) @ M.T; m.normals_split_custom_set_from_vertices(np.stack([n[:, 0], -n[:, 2], n[:, 1]], 1).tolist())     # mirror-like lens needs exact normals
KIND = dict(jersey='jersey', pants='pants', gloves='glove', shoes='shoe', helmet='head', lens='head', skin='skinhead')
def export(P, out):
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; g = lambda v: (v[0], -v[2], v[1])
    arm_ = bpy.data.armatures.new('rig'); ao = active_arm(arm_); bpy.ops.object.mode_set(mode='EDIT')
    for n, p, h, t in BONES:
        b = arm_.edit_bones.new(n); s = MX if n.endswith('_r') else 1.; b.head, b.tail = g(J[h] * s), g(J[t] * s); b.use_deform = True
        if p: b.parent = arm_.edit_bones[p]
    bpy.ops.object.mode_set(mode='OBJECT'); tot = 0
    ao['rest'] = json.dumps(dict(J={k: [round(float(q), 5) for q in v] for k, v in J.items()}, grip=[*GRIP.tolist(), *GRIPM.T.ravel().tolist()], pedal=[*PEDAL.tolist(), *FOOTM.T.ravel().tolist()], KN=KN.tolist(), EB=EB.tolist()))   # rest frames for rider.js
    for name, (low, tex) in P.items():
        X, F, uv = low['X'], low['F'], low['uv']
        if name in ('helmet', 'lens', 'skin'): X = J['head'] + (X - J['head']) * LID + V(0, -.012, -.004)      # a race lid is big, but not that big
        if name in ('gloves', 'shoes'): n = len(X); X = np.concatenate([X, X * MX]); F = np.concatenate([F, F[:, ::-1] + n]); uv = np.concatenate([uv, uv[:, ::-1]])
        m = b_mesh(X, F, 'rider_' + name); l = m.uv_layers.new(name='UVMap'); l.data.foreach_set('uv', uv.reshape(-1)); o = bpy.data.objects.new('rider_' + name, m); sc.collection.objects.link(o)
        mn = {'lens': 'goggle_lens'}.get(name, name); m.materials.append(material(mn, None if name == 'lens' else tex, .07, .85, (.33, .15, .05)) if name == 'lens' else material(mn, tex))
        if name == 'lens': smooth_normals(m, low, Field(lens_sdf, (-.12, -.02, -.02), (.12, .13, .17), .002), J['head'], HEADM)
        if name == 'skin': W = np.zeros((len(X), len(BONES))); w = sstep(.035, -.03, (X - J['head']) @ nrm(V(0, .8, .6)) + .02); W[:, BI['neck']] = w; W[:, BI['head']] = 1 - w
        else: W = weights(X, F, KIND[name])
        for i, b in enumerate(BONES):
            vg = o.vertex_groups.new(name=b[0]); k = np.nonzero(W[:, i] > .004)[0]
            for v in k: vg.add([int(v)], float(W[v, i]), 'REPLACE')
        o.parent = ao; md = o.modifiers.new('arm', 'ARMATURE'); md.object = ao; tot += len(F); print(name, len(F))
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_skins=True, export_animations=False, export_image_format='AUTO', export_apply=False, export_extras=True, export_all_influences=False, export_texcoords=True, export_normals=True)
    print('tris', tot, 'bytes', os.path.getsize(out))
def active_arm(a): o = bpy.data.objects.new('rider_rig', a); bpy.context.scene.collection.objects.link(o); bpy.context.view_layer.objects.active = o; o.select_set(True); return o
if __name__ == '__main__':
    bpy.ops.wm.read_factory_settings(use_empty=True); P = build_parts(); export(P, f'{ROOT}/assets/rider.glb')
    import shutil
    for k in (1, 2):
        for n in ('jersey', 'pants', 'helmet'): shutil.copy(P[n][1][f'color{k}'], f'{ROOT}/assets/rider_{n}_{k}.jpg')
