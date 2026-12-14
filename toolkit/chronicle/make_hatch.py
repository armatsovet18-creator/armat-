#!/usr/bin/env python3
"""Title fill texture for «Чёрная хроника» (measured on the reference, zoomed 3x):
bundles of thin parallel dark-green strokes at ~45° ("/"), 1 px wide at 1080p, 6-24 px long, ~3 px apart,
covering roughly a third of the letter, over #AFFB02. Seamless tile, drawn at 4x and downsampled.
usage: make_hatch.py <out.png> [tile_px=256] [seed=7] [density=1.0]
Tuned so the rendered letter interior matches the reference: mean luma ~185 (plain #AFFB02 = 201), ~16 % dark pixels.
"""
import math, random, sys
from PIL import Image, ImageDraw

out = sys.argv[1]
T = int(sys.argv[2]) if len(sys.argv) > 2 else 256
random.seed(int(sys.argv[3]) if len(sys.argv) > 3 else 7)
DENS = float(sys.argv[4]) if len(sys.argv) > 4 else 0.34
K = 4  # supersampling
im = Image.new("RGBA", (T * K, T * K), (175, 251, 2, 255))
d = ImageDraw.Draw(im)
INKS = [(38, 72, 0), (52, 92, 0), (70, 118, 0), (95, 150, 0)]
for _ in range(int(T * T / 230 * DENS)):                      # bundle count scales with the tile area
    cx, cy = random.uniform(0, T), random.uniform(0, T)
    ang = math.radians(random.uniform(-52, -38))       # "/" on screen (y grows downwards)
    ux, uy = math.cos(ang), math.sin(ang)              # along the stroke
    px, py = -uy, ux                                   # across the bundle
    n = random.randint(3, 6)
    ink = random.choice(INKS)
    gap = random.uniform(2.4, 3.6)
    for k in range(n):
        L = random.uniform(6, 24)
        off = (k - n / 2) * gap
        sx = cx + px * off + random.uniform(-2, 2)
        sy = cy + py * off + random.uniform(-2, 2)
        a = random.randint(190, 250)
        w = random.choice([1, 1, 1.3])
        for ox in (-T, 0, T):                          # wrap around: seamless tile
            for oy in (-T, 0, T):
                x0, y0 = (sx + ox) * K, (sy + oy) * K
                d.line([(x0, y0), (x0 + ux * L * K, y0 + uy * L * K)], fill=ink + (a,), width=max(1, round(w * K)))
im = im.resize((T, T), Image.LANCZOS)
im.save(out)
print(out)
