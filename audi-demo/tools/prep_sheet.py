import sys, json, numpy as np
from PIL import Image, ImageDraw, ImageFilter
from collections import deque
src, out = sys.argv[1], sys.argv[2]
FULL = np.asarray(Image.open(src).convert('RGB')).astype(np.float32)
CARS = {
  # name: crop box, approx wheels (rear, front), approx r, ground-cut offset below wheel centre
  'etron': dict(box=(60, 55, 720, 312), wheels=[(211, 247), (597, 247)], r=55, cut=20),
  'q3':    dict(box=(780, 55, 1475, 312), wheels=[(917, 250), (1333, 250)], r=55, cut=20),
  'rs4':   dict(box=(50, 395, 750, 645), wheels=[(210, 580), (614, 580)], r=54, cut=18),
  's4':    dict(box=(770, 395, 1475, 645), wheels=[(922, 580), (1330, 580)], r=54, cut=18),
  'a3':    dict(box=(425, 705, 1100, 958), wheels=[(553, 897), (958, 897)], r=50, cut=12,
               glass=[(478,800),(482,782),(520,752),(600,739),(720,737),(790,746),(830,770),(852,796)],
               lights=[(1028,828),(1076,834),(1074,848),(1032,845)]),
}
L_full = FULL @ np.array([0.299, 0.587, 0.114])
def refine(cx, cy, r0):
    best = None
    ang = np.radians(np.arange(15, 166, 5))  # lower arc (y down)
    for r in range(r0 - 5, r0 + 6):
        for dy in range(-6, 7):
            for dx in range(-6, 7):
                x, y = cx + dx, cy + dy
                def ring(rr):
                    xs = np.clip((x + rr*np.cos(ang)).astype(int), 0, FULL.shape[1]-1)
                    ys = np.clip((y + rr*np.sin(ang)).astype(int), 0, FULL.shape[0]-1)
                    return L_full[ys, xs].mean()
                # left/right symmetry of side arcs too
                sc = ring(r + 4) - ring(r - 4)
                if best is None or sc > best[0]: best = (sc, x, y, r)
    return best[1:]
meta = {}
for name, c in CARS.items():
    x0, y0, x1, y1 = c['box']
    im = FULL[y0:y1, x0:x1]; H, W, _ = im.shape
    wheels = [refine(cx, cy, c['r']) for cx, cy in c['wheels']]
    R = int(round(np.mean([w[2] for w in wheels]))) - 4
    wl = [(wx - x0, wy - y0 - 2) for wx, wy, _ in wheels]
    mn = im.min(2)
    bg = np.zeros((H, W), bool); cand = mn >= 251
    q = deque([(y, x) for x in range(W) for y in (0, H-1)] + [(y, x) for y in range(H) for x in (0, W-1)])
    while q:
        y, x = q.popleft()
        if 0 <= y < H and 0 <= x < W and not bg[y, x] and cand[y, x]:
            bg[y, x] = True; q.extend(((y+1,x),(y-1,x),(y,x+1),(y,x-1)))
    yy, xx = np.mgrid[0:H, 0:W]
    inwheel = np.zeros((H, W), bool)
    for cx, cy in wl: inwheel |= (xx-cx)**2 + (yy-cy)**2 <= (R+2)**2
    cut = int(np.mean([w[1] for w in wl])) + c['cut']
    bg |= (yy > cut) & ~inwheel
    U = 2
    def sstep(e0, e1, x): t = np.clip((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t)
    fg = Image.fromarray(((~bg) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.MinFilter(7)).resize((W*U, H*U), Image.BILINEAR)
    fgb = np.asarray(fg.filter(ImageFilter.GaussianBlur(1.6 * U))) / 255.0
    alpha = sstep(0.50, 0.70, fgb)                     # smooth contour, eats the 1px white fringe
    ink = sstep(0.04, 0.22, np.asarray(Image.fromarray((alpha * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2.6 * U))) / 255.0)
    def save(rgb, tag):
        up = np.asarray(Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).resize((W*U, H*U), Image.LANCZOS)).astype(np.float32)
        a = alpha[..., None]; ka = ink[..., None]
        out_a = a + ka * (1 - a)
        out_rgb = (up * a + 20 * ka * (1 - a)) / np.maximum(out_a, 1e-6)
        Image.fromarray(np.dstack([np.clip(out_rgb, 0, 255), out_a[..., 0] * 255]).astype(np.uint8), 'RGBA').save(f'{out}/{name}-{tag}.png')
    save(im, 'body')
    if 'glass' in c:
        mx = im.max(2); sat = (mx - mn) / np.maximum(mx, 1); L = im @ np.array([0.299, 0.587, 0.114])
        def poly(pts):
            m = Image.new('L', (W, H), 0); ImageDraw.Draw(m).polygon([(px-x0, py-y0) for px, py in pts], fill=255); return np.asarray(m) > 0
        paint = (sat < 0.14) & (L > 45) & ~(poly(c['glass']) & ((L < 175) | (sat > 0.06))) & ~poly(c['lights']) & ~inwheel & ~bg
        k = (np.asarray(Image.fromarray((paint*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0))) / 255.0)[..., None]
        t = (L / 255.0)[..., None]
        for tag, hexc, gain in (('silver', '#b9bec5', 1.0), ('yellow', '#e8c31a', 1.05), ('green', '#6ccc35', 1.05)):
            col = np.array([int(hexc[i:i+2], 16) for i in (1, 3, 5)], np.float32)
            # white car: shading lives in the darker tones; remap so 0.95 -> body colour, highlights stay bright
            base = col * np.clip((t / 0.93) * gain, 0, 1.1)
            hi = np.clip((t - 0.985) / 0.015, 0, 1) * 0.3
            save(im * (1 - k) + (base * (1 - hi) + 255 * hi) * k, tag)
    D = 2*R + 2
    for i, (cx, cy) in enumerate(wl):
        crop = Image.fromarray(im[cy-R-1:cy+R+1, cx-R-1:cx+R+1].astype(np.uint8)).resize((D*U, D*U), Image.LANCZOS)
        SS = 4; m = Image.new('L', (D*U*SS, D*U*SS), 0); ImageDraw.Draw(m).ellipse((SS*U, SS*U, (D-1)*U*SS, (D-1)*U*SS), fill=255)
        m = m.resize((D*U, D*U), Image.LANCZOS)
        w = crop.convert('RGBA'); w.putalpha(m)
        tag = ('rear', 'front')[i]; w.save(f'{out}/{name}-wheel-{tag}.png')
        a = np.asarray(w).astype(np.float32); rgb = a[..., :3]
        bb = np.clip((rgb.min(2) - 90) / 80, 0, 1)[..., None]; rgb = rgb * (1 - bb) + rgb * 0.30 * bb
        Image.fromarray(np.dstack([rgb, a[..., 3]]).astype(np.uint8), 'RGBA').save(f'{out}/{name}-wheel-{tag}-dark.png')
    meta[name] = dict(size=[W*U, H*U], wheels=[[int(x*U), int(y*U)] for x, y in wl], d=D*U)
    print(name, meta[name])
json.dump(meta, open(f'{out}/cars.json', 'w'), indent=1)
