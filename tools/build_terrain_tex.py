"""Tileable PBR ground textures -> assets/tex/<name>_c.webp (albedo rgb + roughness in alpha), <name>_n.webp (normal xy + height).
Everything is built as a height field first (stones, clods, needles and litter are stamped with wrap-around), then colour follows the
height and the identity of whatever was stamped, so albedo, normal and roughness always agree."""
import numpy as np
from PIL import Image, ImageDraw
from numpy.fft import fft2, ifft2, fftfreq
N = 1024; OUT = 'assets/tex/'
fy, fx = np.meshgrid(fftfreq(N) * N, fftfreq(N) * N, indexing='ij'); FR = np.hypot(fx, fy); FR[0, 0] = 1
def norm(a): a = a - a.min(); return a / a.max()
def noise(rng, lo, hi, beta=1.0):                       # band-limited fractal noise, periodic by construction
    s = fft2(rng.standard_normal((N, N))) * FR ** -beta * np.exp(-(FR / hi) ** 4) * (1 - np.exp(-(FR / lo) ** 4)); a = np.real(ifft2(s)); return a / a.std()
def blur(a, r): return np.real(ifft2(fft2(a) * np.exp(-2 * (np.pi * FR * r / N) ** 2)))
def mix(a, b, t): t = np.clip(t, 0, 1)[..., None]; return a * (1 - t) + np.asarray(b) * t
def ss(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
def stones(rng, H, n, r0, r1, lift, flat=.55, angular=.25):
    """Stamps rounded, slightly faceted stones; returns (mask, id-random) layers and raises H."""
    M = np.zeros((N, N)); ID = np.zeros((N, N)); rs = r0 * (r1 / r0) ** (rng.random(n) ** 2.6)
    for r in np.sort(rs):
        cx, cy = rng.random(2) * N; R = int(r * 1.5) + 2; g = np.arange(-R, R + 1); X, Y = np.meshgrid(g, g); a = rng.random() * 6.283; ca, sa = np.cos(a), np.sin(a); el = rng.uniform(.62, 1)
        x = (X * ca + Y * sa) / r; y = (-X * sa + Y * ca) / (r * el); t = np.arctan2(y, x); d = np.hypot(x, y) * (1 + .09 * np.sin(2 * t + rng.random() * 6) + .07 * np.sin(3 * t + rng.random() * 6) + .04 * np.sin(5 * t + rng.random() * 6))
        h = np.sqrt(np.clip(1 - d * d, 0, 1)); pl = np.full_like(h, 9.)
        for _ in range(5): b = rng.random() * 6.283; pl = np.minimum(pl, .95 - angular * 1.6 * (x * np.cos(b) + y * np.sin(b)))
        h = np.minimum(h, pl); h = np.minimum(h, .75 + .25 * h); m = ss(1.0, .9, d); iy = (int(cy) + g) % N; ix = (int(cx) + g) % N; I = np.ix_(iy, ix); top = H[I] * .35 + H[int(cy), int(cx)] * .65 + (h - .45) * r * flat * lift; w = (top > H[I]) & (m > 0)
        H[I] = np.where(w, H[I] + (top - H[I]) * m, H[I]); M[I] = np.where(w, np.maximum(m, 0), M[I]); ID[I] = np.where(w, rng.random(), ID[I])
    return M, ID
def sticks(rng, n, L, W, curve=.25):
    """Needles / twigs / blades drawn with PIL on a wrapped canvas. Returns layers (mask, id)."""
    S = 2; im = Image.new('F', (N * S, N * S), 0); idm = Image.new('F', (N * S, N * S), 0); d = ImageDraw.Draw(im); e = ImageDraw.Draw(idm)
    for k in range(n):
        x, y = rng.random(2) * N; a = rng.random() * 6.283; l = rng.uniform(*L); w = rng.uniform(*W); c = rng.normal() * curve; i = rng.uniform(.05, 1); z = .4 + .6 * k / n
        p = [(x + np.cos(a + c * t) * l * t, y + np.sin(a + c * t) * l * t) for t in np.linspace(0, 1, 5)]
        for ox in (-N, 0, N):
            for oy in (-N, 0, N):
                q = [((u + ox) * S, (v + oy) * S) for u, v in p]
                if max(u for u, v in q) < 0 or min(u for u, v in q) > N * S or max(v for u, v in q) < 0 or min(v for u, v in q) > N * S: continue
                d.line(q, fill=z, width=max(1, int(w * S))); e.line(q, fill=i, width=max(1, int(w * S)))
    f = lambda m: np.asarray(m.resize((N, N), Image.BOX)); return f(im), np.asarray(idm.resize((N, N), Image.NEAREST))
def leaves(rng, n, r0, r1):
    M = np.zeros((N, N)); ID = np.zeros((N, N)); HH = np.zeros((N, N)); V = np.zeros((N, N))
    for k in range(n):
        cx, cy = rng.random(2) * N; r = rng.uniform(r0, r1); R = int(r * 1.1) + 2; g = np.arange(-R, R + 1); X, Y = np.meshgrid(g, g); a = rng.random() * 6.283; x = (X * np.cos(a) + Y * np.sin(a)) / r; y = (-X * np.sin(a) + Y * np.cos(a)) / r
        half = .46 * np.sqrt(np.clip(1 - x * x, 0, 1)) * (1 - .25 * x) * (1 + .09 * np.abs(np.sin(x * 15))); m = ss(half, half - .06, np.abs(y)) * (np.abs(x) < 1); iy = (int(cy) + g) % N; ix = (int(cx) + g) % N; I = np.ix_(iy, ix); w = m > .4
        ve = np.exp(-(y / .03) ** 2) + .6 * np.exp(-(((np.abs(y) * 1.1 - x * .9) * 7 % 1 - .5) / .13) ** 2); M[I] = np.where(w, m, M[I]); ID[I] = np.where(w, rng.random(), ID[I]); HH[I] = np.where(w, k / n + .5 * np.abs(y) + .25 * x * x * np.sign(rng.random() - .5), HH[I]); V[I] = np.where(w, ve, V[I])
    return M, ID, HH, V
def save(name, H, C, rough, tile_m, relief_m):
    """relief_m: real height span, so normals come out at true steepness."""
    h = H * 1.0; px = tile_m / N; gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * relief_m / (2 * px); gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * relief_m / (2 * px); gx, gy = [np.clip(g, -2.2, 2.2) for g in (gx, gy)]; l = np.sqrt(gx ** 2 + gy ** 2 + 1)
    cav = np.clip(1 + (h - blur(h, 9)) / max(1e-6, (h - blur(h, 9)).std()) * .10, .62, 1.18); C = np.clip(C * cav[..., None], 0, 1)
    rgba = np.dstack([C, np.clip(rough, .05, 1)]); Image.fromarray((rgba * 255 + .5).astype(np.uint8), 'RGBA').save(OUT + name + '_c.webp', quality=88, method=5, exact=True)
    Image.fromarray((np.dstack([-gx / l * .5 + .5, gy / l * .5 + .5, norm(h)]) * 255 + .5).astype(np.uint8), 'RGB').save(OUT + name + '_n.webp', quality=90, method=5); print(name, 'mean albedo', C.reshape(-1, 3).mean(0).round(3), 'slope', np.hypot(gx, gy).mean().round(2))
def rgb(*h): return np.array([[int(x[i:i + 2], 16) / 255 for i in (1, 3, 5)] for x in h])

def loam():                                             # packed, tacky, dark: smooth pan broken by crumbs, pebbles and a few needles
    r = np.random.default_rng(1); pan = norm(noise(r, 2, 40, 1.5)); H = pan * 9 + noise(r, 30, 400, .9) * .55; crumb = np.clip(noise(r, 40, 130, .2), 0, 3) * (.3 + ss(.35, .75, norm(noise(r, 3, 12, 1)))); H += crumb * 1.15
    M, I = stones(r, H, 2600, 1.6, 7, 1.0, .9); M2, I2 = stones(r, H, 55, 6, 19, .7, .42); n, ni = sticks(r, 170, (16, 42), (1, 1.6)); H += (n > 0) * 1.1
    C = mix(np.ones((N, N, 3)) * rgb('#4a3424'), rgb('#6a4d36')[0], ss(.35, .8, pan) * .8); C = mix(C, rgb('#33231a')[0], ss(.3, 1.6, crumb) * .55); C *= (1 + noise(r, 60, 500, .3) * .05)[..., None]
    C = mix(C, rgb('#5d432f')[0] * 1.02, M * .7); C = mix(C, 1, M * 0); C *= (1 + (I - .5) * .45 * M)[..., None]; st = rgb('#65584a', '#73685b', '#554a3f')[(I2 * 2.99).astype(int)]; C = C * (1 - M2[..., None] * .8) + st * M2[..., None] * .8; C = mix(C, rgb('#8d6238')[0], (n > 0) * np.clip(n * 1.3, 0, 1) * (.5 + ni * .5)); save('loam', H / 14, C, .93 - ss(.5, .9, pan) * .10 - M2 * .12, 2.2, .030)
def duff():                                             # forest floor: needles on needles, cones, dead leaves, moss creeping in
    r = np.random.default_rng(2); base = norm(noise(r, 2, 30, 1.4)); H = base * 11 + noise(r, 30, 300, .8) * .8; n1, i1 = sticks(r, 9000, (14, 38), (1, 1.7)); n2, i2 = sticks(r, 5200, (14, 36), (1, 1.8)); H += n1 * 1.6 + (n2 > 0) * (1.2 + n2 * 1.5); tw, ti = sticks(r, 70, (50, 190), (3, 7), .35); H = np.where(tw > .1, H + 4.5 * tw, H)
    L, li, lh, lv = leaves(r, 75, 18, 40); H = np.where(L > .4, H + 2.2 + lh * 1.6, H); moss = ss(.58, .8, norm(noise(r, 2, 9, 1.2)) + .12 * noise(r, 20, 90, .5)) * (L < .4) * (tw < .1); H += moss * (2.5 + np.clip(noise(r, 90, 400, .1), -1, 2) * 1.1)
    C = np.ones((N, N, 3)) * rgb('#2c2018'); pal = rgb('#7a5230', '#8f6538', '#5b3d26', '#a47a48', '#493120'); C = mix(C, 0, n1 * 0); C = np.where((n1 > .05)[..., None], pal[(i1 * 4.99).astype(int)] * (.45 + .45 * n1[..., None]), C); C = np.where((n2 > .05)[..., None], pal[(i2 * 4.99).astype(int)] * (.5 + .5 * n2[..., None]), C); C = np.where((tw > .1)[..., None], rgb('#57483a')[0] * (.75 + .4 * ti[..., None]), C)
    lp = rgb('#8a5a2a', '#a06f2c', '#6e4526', '#94602f', '#7b6a34'); C = np.where((L > .4)[..., None], lp[(li * 4.99).astype(int)] * (.82 - .22 * lv[..., None]), C); mc = mix(np.ones((N, N, 3)) * rgb('#3c4a1e'), rgb('#6b7a2f')[0], ss(-1, 2, noise(r, 80, 400, .1))); C = C * (1 - moss[..., None] * .9) + mc * moss[..., None] * .9; save('duff', H / 24, C, .95 - .12 * (L > .4) - .04 * (n2 > 0), 3.0, .055)
def grass():
    r = np.random.default_rng(3); H = norm(noise(r, 2, 20, 1.2)) * 8; C = np.ones((N, N, 3)) * rgb('#2b2617'); pal = rgb('#58642a', '#6d7434', '#7f7b3e', '#4a5a25', '#96894e', '#5d6c2d')
    for k, c in ((7000, .55), (7000, .75), (6500, 1.)): n, i = sticks(r, k, (22, 64), (1.4, 2.8), .5); H = np.where(n > .05, H + 1 + n * 3, H); C = np.where((n > .05)[..., None], pal[(i * 5.99).astype(int)] * (.5 + .5 * n[..., None]) * c, C)
    dry = ss(.5, .85, norm(noise(r, 2, 7, 1.2))); C = C * (1 - .28 * dry[..., None]) + C[..., :1] * rgb('#f0d890')[0] * 1.15 * .28 * dry[..., None]; save('grass', H / 24, C, np.full((N, N), .92), 3.0, .07)
def facets(r, n, steep, warp):                          # upper envelope of wrapped tilted planes: continuous broken faces with sharp arrises
    g = np.arange(N); X, Y = np.meshgrid(g, g); X = X + noise(r, 2, 40, 1.4) * warp; Y = Y + noise(r, 2, 40, 1.4) * warp; H = np.full((N, N), -1e9); w = N / np.sqrt(n)
    for _ in range(n):
        px, py = r.random(2) * N; a = r.random() * 6.283; t = steep * r.uniform(.3, 1); dx = (X - px + N / 2) % N - N / 2; dy = (Y - py + N / 2) % N - N / 2; H = np.maximum(H, r.normal() * w * .22 + (dx * np.cos(a) + dy * np.sin(a) * 1.3) * t - np.hypot(dx, dy * 1.3) * 1.15 * steep)
    return H
def rock():                                             # granite: broken faces at three sizes, grain, lichen, seep stains; no outlines
    r = np.random.default_rng(4); H = facets(r, 26, .42, 20) + facets(r, 170, .36, 9) * .55 + facets(r, 1300, .3, 4) * .35; H = blur(H, 1.3) + noise(r, 4, 200, 1.2) * 1.5 + noise(r, 90, 500, .5) * .35; lo = norm(blur(H, 3) - blur(H, 26)); cr = ss(.36, .16, lo)
    C = mix(np.ones((N, N, 3)) * rgb('#6f6b64'), rgb('#8c867b')[0], ss(-1.2, 1.5, noise(r, 2, 30, 1.1))); C *= (1 + noise(r, 150, 500, .1) * .085)[..., None]; C = mix(C, rgb('#57503f')[0], ss(.3, 1.8, noise(r, 3, 30, 1)) * .5); li = ss(1.05, 1.4, noise(r, 9, 120, .8)) * ss(.35, .6, lo); C = mix(C, rgb('#9da287')[0], li * .6); C = mix(C, rgb('#837440')[0], ss(1.6, 1.9, noise(r, 12, 140, .8)) * .45); C = mix(C, rgb('#37332a')[0], cr * .6); save('rock', H / 110, C, .86 + li * .08 - ss(0, 2, noise(r, 3, 20, 1)) * .1, 6.0, .62)
def gravel():
    r = np.random.default_rng(5); H = norm(noise(r, 2, 20, 1.3)) * 5 + noise(r, 60, 400, .6) * .5; M, I = stones(r, H, 7000, 3, 19, .9, .62, .4); C = np.ones((N, N, 3)) * rgb('#4f4336'); pal = rgb('#857d70', '#6e665b', '#9a9182', '#5d574e', '#7c6a55'); C = C * (1 - M[..., None]) + pal[(I * 4.99).astype(int)] * (.85 + .3 * ((I * 37) % 1))[..., None] * M[..., None]; C *= (1 + noise(r, 100, 500, .2) * .06)[..., None]; save('gravel', H / 24, C, .92 - .08 * M, 2.5, .05)
if __name__ == '__main__':
    import sys
    for f in (loam, duff, grass, rock, gravel):
        if len(sys.argv) < 2 or f.__name__ in sys.argv[1:]: f()
