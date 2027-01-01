#!/usr/bin/env python3
"""Renders test/audio.html offline, checks for NaN and clipping, writes shots/audio_spec.png and /tmp/loamline.wav"""
import subprocess, sys, base64, re, numpy as np, os, wave
from scipy.signal import spectrogram
from PIL import Image
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
o = subprocess.run([sys.executable, root + '/tools/shot.py', 'test/audio.html' + (sys.argv[1] if len(sys.argv) > 1 else ''), '/tmp/a.png', '--size', '500x500', '--timeout', '400', '--eval', '[JSON.stringify(result), pcm]'], capture_output=True, text=True).stdout
m = re.search(r"eval: \['(.*?)', '(.*?)'\]", o, re.S)
if not m: print(o[:3000]); sys.exit(1)
print(m[1]); x = np.frombuffer(base64.b64decode(m[2]), np.int16) / 32768
w = wave.open('/tmp/loamline.wav', 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(32000); w.writeframes((x * 32767).astype(np.int16).tobytes())
f, t, s = spectrogram(x, 32000, nperseg=1024, noverlap=512); d = 10 * np.log10(s + 1e-12); fi = np.geomspace(35, 15500, 420); g = np.array([d[np.searchsorted(f, q).clip(0, len(f) - 1)] for q in fi])[::-1]
g = np.clip((g + 105) / 70, 0, 1); im = Image.fromarray((np.stack([g ** 0.8, g ** 1.6, 0.25 * (1 - g) * g * 4], -1) * 255).astype(np.uint8)).resize((1300, 420)); im.save(root + '/shots/audio_spec.png')
