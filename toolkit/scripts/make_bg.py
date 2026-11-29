#!/usr/bin/env python3
"""Generate the 'grey studio clouds' background (1080x1920) used by the style.
Light grey centre, darker soft cloudy blotches toward the edges (measured from refs:
centre ~#e8e8e8, corners ~#a8a8a8-#b8b8b8). Deterministic (seeded).
usage: make_bg.py out.png [seed] [tint_hex]"""
import sys, subprocess, numpy as np
out = sys.argv[1]; seed = int(sys.argv[2]) if len(sys.argv) > 2 else 7
tint = sys.argv[3] if len(sys.argv) > 3 else None
W, H = 1080, 1920
rng = np.random.default_rng(seed)
y, x = np.mgrid[0:H, 0:W].astype(np.float32)
nx, ny = (x - W / 2) / (W / 2), (y - H / 2) / (H / 2)
# base vignette: bright centre band, darker edges and top/bottom
r = np.sqrt((nx * 1.0) ** 2 + (ny * 0.85) ** 2)
img = 236 - 52 * np.clip(r - 0.25, 0, None) ** 1.4
# soft cloudy blotches, stronger near the edges
for _ in range(46):
    cx, cy = rng.uniform(-1.1, 1.1), rng.uniform(-1.1, 1.1)
    sx, sy = rng.uniform(0.10, 0.35), rng.uniform(0.06, 0.22)
    a = rng.uniform(0, np.pi)
    dx, dy = nx - cx, ny - cy
    u = dx * np.cos(a) + dy * np.sin(a); v = -dx * np.sin(a) + dy * np.cos(a)
    edge = min(1.0, 0.35 + np.hypot(cx, cy))
    img -= rng.uniform(8, 26) * edge * np.exp(-(u / sx) ** 2 - (v / sy) ** 2)
img = np.clip(img, 150, 240)
rgb = np.stack([img] * 3, -1)
if tint:
    t = np.array([int(tint[i:i + 2], 16) for i in (1, 3, 5)], np.float32)
    rgb = rgb * 0.88 + t * 0.12 * (rgb / 240)
noise = rng.normal(0, 1.2, (H, W, 1))
rgb = np.clip(rgb + noise, 0, 255).astype(np.uint8)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-i', '-',
                '-vf', 'gblur=sigma=6', '-frames:v', '1', out], input=rgb.tobytes(), check=True)
print(out)
