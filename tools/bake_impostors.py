#!/usr/bin/env python3
"""Tree LOD0 -> impostor atlas (assets/env_tex/imp_c.webp, imp_n.webp, imp.json). Rendering happens in test/env_bake.html through tools/shot.py."""
import subprocess, json, base64, io, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); FW, FH, W, H, SS = 128, 256, 2048, 2560, 3
o = subprocess.run([sys.executable, f'{R}/tools/shot.py', 'test/env_bake.html', '/tmp/bake.png', '--size', '640x360', '--timeout', '170', '--eval', 'window.bakeAll()'], capture_output=True, text=True).stdout
line = [l for l in o.splitlines() if l.startswith('eval: ')]
if not line: sys.exit(o[:3000])
d = json.loads(line[0][6:]); C = np.zeros((H, W, 4)); N = np.zeros((H, W, 4)); N[..., :3] = (.5, 1, .5)
lin = lambda s: np.where(s <= .04045, s / 12.92, ((s + .055) / 1.055) ** 2.4); srgb = lambda l: np.where(l <= .0031308, l * 12.92, 1.055 * np.maximum(l, 0) ** (1 / 2.4) - .055)
for t, maps in enumerate(d['o']):
    c, n, a = (np.asarray(Image.open(io.BytesIO(base64.b64decode(m.split(',')[1]))).convert('RGB'), float) / 255 for m in maps); cov = a[..., :1] * 1.
    box = lambda x: x.reshape(FH * 2, SS, FW * 8, SS, -1).mean((1, 3))
    A = box(cov); q = np.maximum(A, 1e-4); c = box(lin(c) * cov) / q; n = box((n * 2 - 1) * cov) / q; ao = box(a[..., 1:2] * cov) / q; n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
    y, x = (t // 2) * 512, (t % 2) * 1024
    for e in range(2):                                                    # bleed colour outward per frame so mips never pick up background
        for k in range(8):
            s = (slice(e * FH, e * FH + FH), slice(k * FW, k * FW + FW)); m = A[s][..., 0] > .12; i = ndi.distance_transform_edt(~m, return_distances=False, return_indices=True); D = (slice(y + s[0].start, y + s[0].stop), slice(x + s[1].start, x + s[1].stop))
            C[D] = np.dstack([srgb(c[s][i[0], i[1]]), A[s]]); N[D] = np.dstack([n[s][i[0], i[1]] * .5 + .5, ao[s][i[0], i[1]]])
u8 = lambda x: (np.clip(x, 0, 1) * 255 + .5).astype(np.uint8); T = f'{R}/assets/env_tex/'
Image.fromarray(u8(C), 'RGBA').save(T + 'imp_c.webp', quality=86, alpha_quality=90, method=6, exact=True); Image.fromarray(u8(N), 'RGBA').save(T + 'imp_n.webp', quality=80, alpha_quality=80, method=6, exact=True)
json.dump(d['meta'], open(T + 'imp.json', 'w')); print(d['meta'], os.path.getsize(T + 'imp_c.webp') // 1024, os.path.getsize(T + 'imp_n.webp') // 1024)
b = Image.new('RGBA', (W, H), (150, 170, 190, 255)); b.alpha_composite(Image.fromarray(u8(C), 'RGBA')); b.convert('RGB').crop((0, 0, 2048, 1280)).save(f'{R}/shots/env_imp.png')
