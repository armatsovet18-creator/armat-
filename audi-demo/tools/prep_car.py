import sys, numpy as np
from PIL import Image, ImageDraw, ImageFilter
from collections import deque
src, out = sys.argv[1], sys.argv[2]
im = np.asarray(Image.open(src).convert('RGB')).astype(np.float32)
H, W, _ = im.shape
WHEELS = {'rear': (367, 470), 'front': (1071, 470)}; R = 79
mn = im.min(2)
# 1) flood-fill background (near-white, connected to border)
bg = np.zeros((H, W), bool); cand = mn > 238
q = deque([(y, x) for x in range(W) for y in (0, H-1)] + [(y, x) for y in range(H) for x in (0, W-1)])
while q:
    y, x = q.popleft()
    if 0 <= y < H and 0 <= x < W and not bg[y, x] and cand[y, x]:
        bg[y, x] = True; q.extend(((y+1,x),(y-1,x),(y,x+1),(y,x-1)))
yy, xx = np.mgrid[0:H, 0:W]
inwheel = np.zeros((H, W), bool)
for cx, cy in WHEELS.values(): inwheel |= (xx-cx)**2 + (yy-cy)**2 <= (R+2)**2
bg |= (yy > 503) & ~inwheel          # ground shadow
alpha = (~bg).astype(np.uint8) * 255
a_img = Image.fromarray(alpha).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.7))
# 2) recolour masks
mx = im.max(2); sat = (mx - mn) / np.maximum(mx, 1); L = im @ np.array([0.299, 0.587, 0.114])
glass = Image.new('L', (W, H), 0)
ImageDraw.Draw(glass).polygon([(345,298),(400,262),(450,232),(520,218),(620,214),(700,217),(760,224),(800,240),(840,262),(830,282),(830,300)], fill=255)
glass = np.asarray(glass) > 0
lm = Image.new('L', (W, H), 0); ImageDraw.Draw(lm).polygon([(1172,369),(1244,379),(1242,398),(1188,392)], fill=255)
lights = np.asarray(lm) > 0
paint = (sat < 0.14) & (L > 55) & ~glass & ~lights & ~inwheel & ~bg
paint_soft = np.asarray(Image.fromarray((paint*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))) / 255.0
def tint(hexc):
    c = np.array([int(hexc[i:i+2], 16) for i in (1, 3, 5)], np.float32)
    t = (L / 255.0)[..., None]
    base = c * np.clip(t * 1.35, 0, 1.15)
    hi = np.clip((t - 0.82) / 0.18, 0, 1)
    col = base * (1 - hi) + 255 * hi
    k = paint_soft[..., None]
    return np.clip(im * (1 - k) + col * k, 0, 255)
# 3) compose with ink outline
x0, y0, x1, y1 = 120, 185, 1285, 568
ink = a_img.filter(ImageFilter.MaxFilter(7))
def save(rgb, name):
    car = Image.fromarray(rgb.astype(np.uint8)).convert('RGBA'); car.putalpha(a_img)
    canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    canvas.paste(Image.new('RGBA', (W, H), (20, 20, 20, 255)), (0, 0), ink)
    canvas = Image.alpha_composite(canvas, car)
    canvas.crop((x0, y0, x1, y1)).save(f'{out}/body-{name}.png')
save(im, 'silver'); save(tint('#e8c31a'), 'yellow'); save(tint('#6ccc35'), 'green')
# 4) wheels: supersampled circular cut, ink rim
for n, (cx, cy) in WHEELS.items():
    S = 4; D = 2*R+2
    m = Image.new('L', (D*S, D*S), 0); ImageDraw.Draw(m).ellipse((S, S, (D-1)*S, (D-1)*S), fill=255)
    m = m.resize((D, D), Image.LANCZOS)
    w = Image.fromarray(im[cy-R-1:cy+R+1, cx-R-1:cx+R+1].astype(np.uint8)).convert('RGBA'); w.putalpha(m)
    w.save(f'{out}/wheel-{n}.png')
    a = np.asarray(w).astype(np.float32); rgb = a[..., :3]
    mxw, mnw = rgb.max(2), rgb.min(2); bright = np.clip((mnw - 90) / 80, 0, 1)[..., None]
    rgb = rgb * (1 - bright) + rgb * 0.30 * bright
    Image.fromarray(np.dstack([rgb, a[..., 3]]).astype(np.uint8), 'RGBA').save(f'{out}/wheel-{n}-dark.png')
print('crop origin', x0, y0, 'size', x1-x0, y1-y0, 'wheels', {k: (v[0]-x0, v[1]-y0) for k, v in WHEELS.items()}, 'D', 2*R+2)
