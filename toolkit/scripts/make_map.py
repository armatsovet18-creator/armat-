#!/usr/bin/env python3
"""Globe map for «Чёрная хроника» (the reference's Google-Earth globe with countries filled by flags).

  make_map.py <out.png> --center LON,LAT [--zoom 1.0] [--fill A3=flag:🇬🇧[@0.85]] [--fill A3=#ff0000[@0.6]]
              [--outline A3[,A3]] [--size 2096x1180] [--json out.json]

  --center   where the globe faces (lon,lat), e.g. 66,34 for Afghanistan
  --zoom     1.0 = whole globe fits the window height; 2.5 = a region fills it
  --fill     a country (ISO A3, e.g. AFG, GBR, RUS, USA, SUN for the USSR = RUS+ex-Soviet states) filled
             with a flag (emoji, waved, stretched over the country like the reference) or a colour; @opacity
  --outline  countries to draw with a bright border (the subject of the video)
  --point    NAME=LON,LAT: also report where a city/place lands (for a 📍 or a label)
Writes the PNG (2x the 1048x590 window by default) and a JSON with the screen position of every visible
country label point as fractions of the image (for edit.json overlays: label "Афганистан", ⚔️ emoji…).

Base: toolkit/library/geo/earth.jpg (equirectangular satellite texture) if present, else a painted
satellite-like palette (deserts/forests/ice by latitude). Borders: Natural Earth 1:50m (public domain).
"""
import tempfile, json, math, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
GEO = os.path.join(HERE, "..", "library", "geo")
SOVIET = ["RUS", "UKR", "BLR", "KAZ", "UZB", "TKM", "KGZ", "TJK", "AZE", "ARM", "GEO", "MDA", "LTU", "LVA", "EST"]

a = sys.argv[1:]
out = a[0]
opt = lambda k, d=None: a[a.index(k) + 1] if k in a else d
lon0, lat0 = map(float, opt("--center", "60,35").split(","))
zoom = float(opt("--zoom", "1.0"))
W, H = map(int, opt("--size", "2096x1180").split("x"))
fills = [a[i + 1] for i, x in enumerate(a) if x == "--fill"]
outl = set(sum([a[i + 1].split(",") for i, x in enumerate(a) if x == "--outline"], []))

feats = json.load(open(os.path.join(GEO, "countries.geojson")))["features"]
idx = {f["properties"]["a3"]: k + 1 for k, f in enumerate(feats)}

# ---------------------------------------------------------------- equirectangular rasters: country id + base colour
EW, EH = 4096, 2048
ids = Image.new("I", (EW, EH), 0); d = ImageDraw.Draw(ids)
def rings(geom):
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    for p in polys:
        yield p[0], p[1:]
for k, f in enumerate(feats):
    for outer, holes in rings(f["geometry"]):
        d.polygon([((x + 180) / 360 * EW, (90 - y) / 180 * EH) for x, y in outer], fill=k + 1)
        for h in holes:
            d.polygon([((x + 180) / 360 * EW, (90 - y) / 180 * EH) for x, y in h], fill=0)
ID = np.asarray(ids, dtype=np.int32)

tex_p = os.path.join(GEO, "earth.jpg")
if os.path.exists(tex_p):
    TEX = np.asarray(Image.open(tex_p).convert("RGB").resize((EW, EH)), dtype=np.float32)
else:
    lat = np.linspace(90, -90, EH)[:, None] * np.ones((1, EW))
    lonv = np.linspace(-180, 180, EW)[None, :] * np.ones((EH, 1))
    rng = np.random.default_rng(3)
    noise = np.asarray(Image.fromarray((rng.random((256, 512)) * 255).astype(np.uint8)).resize((EW, EH), Image.BICUBIC).filter(ImageFilter.GaussianBlur(6)), np.float32) / 255
    arid = np.exp(-((np.abs(lat) - 25) / 11) ** 2) * (1 - 0.6 * np.exp(-((lonv - 100) / 25) ** 2))  # desert belts, wetter SE Asia
    green = np.array([62, 92, 48]); sand = np.array([196, 170, 122]); taiga = np.array([52, 72, 50]); ice = np.array([236, 240, 245])
    t = np.clip(arid + (noise - 0.5) * 0.5, 0, 1)[..., None]
    land = green * (1 - t) + sand * t
    land = np.where((np.abs(lat) > 50)[..., None], taiga * 0.7 + land * 0.3, land)
    land = np.where((np.abs(lat) > 66)[..., None], ice, land)
    land *= (0.85 + 0.3 * noise[..., None])
    ocean = np.array([16, 44, 92]) * (0.9 + 0.2 * noise[..., None])
    TEX = np.where((ID > 0)[..., None], land, ocean).astype(np.float32)

# ---------------------------------------------------------------- orthographic projection, inverse per pixel
R = H * 0.47 * zoom
cx, cy = W / 2, H / 2 + (0 if zoom <= 1.05 else 0)
ys, xs = np.mgrid[0:H, 0:W].astype(np.float64)
X, Y = (xs - cx) / R, (cy - ys) / R
rho = np.sqrt(X ** 2 + Y ** 2)
on = rho < 1
c = np.arcsin(np.clip(rho, 0, 1))
p0, l0 = math.radians(lat0), math.radians(lon0)
with np.errstate(invalid="ignore", divide="ignore"):
    LAT = np.arcsin(np.cos(c) * math.sin(p0) + np.where(rho > 0, Y * np.sin(c) * math.cos(p0) / rho, 0))
    LON = l0 + np.arctan2(X * np.sin(c), rho * np.cos(c) * math.cos(p0) - Y * np.sin(c) * math.sin(p0))
LONd = (np.degrees(LON) + 540) % 360 - 180; LATd = np.degrees(LAT)

# zoomed in: re-rasterise borders and texture for the visible box only, at the screen's own detail, so
# country edges stay smooth and the satellite image is interpolated, not blocky (the whole-world rasters
# are ~11 px per degree; zoom 7 shows ~68 px per degree)
lo0, la1, rpd = -180.0, 90.0, EW / 360
LONv, LATv = LONd[on], LATd[on]
if zoom > 1.5 and LONv.size and LONv.max() - LONv.min() < 300 and LATv.max() < 89 and LATv.min() > -89:
    b0, b1 = LONv.min() - 1, LONv.max() + 1
    la0, la1 = max(-90.0, LATv.min() - 1), min(90.0, LATv.max() + 1)
    lo0 = b0
    rpd = min(R * math.pi / 180 * 1.25, 6000 / max(b1 - b0, la1 - la0))
    RW, RH = int((b1 - b0) * rpd) + 2, int((la1 - la0) * rpd) + 2
    ids = Image.new("I", (RW, RH), 0); d = ImageDraw.Draw(ids)
    tf = lambda ring: [((x - b0) * rpd, (la1 - y) * rpd) for x, y in ring]
    for k, f in enumerate(feats):
        for outer, holes in rings(f["geometry"]):
            xs_ = [x for x, _ in outer]; ys_ = [y for _, y in outer]
            if max(xs_) < b0 or min(xs_) > b1 or max(ys_) < la0 or min(ys_) > la1:
                continue
            d.polygon(tf(outer), fill=k + 1)
            for h in holes:
                d.polygon(tf(h), fill=0)
    ID = np.asarray(ids, dtype=np.int32)
    box = ((b0 + 180) / 360 * EW, (90 - la1) / 180 * EH, (b1 + 180) / 360 * EW, (90 - la0) / 180 * EH)
    TEX = np.asarray(Image.fromarray(np.clip(TEX, 0, 255).astype(np.uint8)).resize((RW, RH), Image.BICUBIC, box=box), np.float32)
fx = (LONd - lo0) * rpd; fy = (la1 - LATd) * rpd
RH_, RW_ = ID.shape
ex = np.clip(fx.astype(int), 0, RW_ - 1); ey = np.clip(fy.astype(int), 0, RH_ - 1)
cid = ID[ey, ex]
# bilinear texture lookup
x0_ = np.clip(np.floor(fx).astype(int), 0, RW_ - 2); y0_ = np.clip(np.floor(fy).astype(int), 0, RH_ - 2)
ax = np.clip(fx - x0_, 0, 1)[..., None]; ay = np.clip(fy - y0_, 0, 1)[..., None]
img = (TEX[y0_, x0_] * (1 - ax) + TEX[y0_, x0_ + 1] * ax) * (1 - ay) + (TEX[y0_ + 1, x0_] * (1 - ax) + TEX[y0_ + 1, x0_ + 1] * ax) * ay

def fwd(lon, lat):  # lon/lat -> screen px (or None on the far side)
    lam, ph = math.radians(lon) - l0, math.radians(lat)
    cosc = math.sin(p0) * math.sin(ph) + math.cos(p0) * math.cos(ph) * math.cos(lam)
    if cosc < 0: return None
    return (cx + R * math.cos(ph) * math.sin(lam), cy - R * (math.cos(p0) * math.sin(ph) - math.sin(p0) * math.cos(ph) * math.cos(lam)))

def emoji_png(ch):  # waved Noto flag drawn from its SVG at 1600 px (crisp even over a big country)
    tmp = os.path.join(tempfile.mkdtemp(), "emoji_" + "_".join(f"{ord(x):x}" for x in ch) + ".png")
    tmp = subprocess.run([sys.executable, os.path.join(HERE, "..", "chronicle", "emoji.py"), ch, tmp, "--width", "1600"],
                         check=True, capture_output=True, text=True).stdout.strip().splitlines()[-1]
    im = Image.open(tmp).convert("RGBA"); bb = im.getchannel("A").point(lambda v: 255 if v > 200 else 0).getbbox()
    im = im.crop(bb); w, h = im.size
    return im.crop((int(w * .07), int(h * .12), int(w * .93), int(h * .86)))  # the cloth only, no waved edge/shadow

def ussr_flag():
    from PIL import ImageFont
    im = Image.new("RGB", (600, 300), (204, 0, 0)); dr = ImageDraw.Draw(im)
    f = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 150)
    dr.text((60, 50), "☭", font=f, fill=(255, 215, 0))
    return im

for spec in fills:
    who, what = spec.split("=", 1)
    op = 0.85
    if "@" in what: what, o = what.rsplit("@", 1); op = float(o)
    codes = SOVIET if who == "SUN" else who.split("+")
    mask = np.isin(cid, [idx[c] for c in codes if c in idx]) & on
    if not mask.any(): continue
    if what.startswith("flag:"):
        yy, xx = np.where(mask); x0, x1, y0, y1 = xx.min(), xx.max(), yy.min(), yy.max()
        fl = np.asarray((ussr_flag() if what[5:].lower() == "ussr" else emoji_png(what[5:])).convert("RGB").resize((x1 - x0 + 1, y1 - y0 + 1), Image.LANCZOS), np.float32)
        layer = np.zeros_like(img); layer[y0:y1 + 1, x0:x1 + 1] = fl
    else:
        h = what.lstrip("#"); layer = np.zeros_like(img) + np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32)
    soft = np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8)), np.float32)[..., None] / 255 * op
    img = img * (1 - soft) + layer * soft

# shading: limb darkening + a soft highlight top-left, like a lit sphere
with np.errstate(invalid="ignore"):
    mu = np.sqrt(np.clip(1 - rho ** 2, 0, 1))
light = 0.55 + 0.45 * mu + 0.12 * np.clip(-X * 0.5 + Y * 0.5, -1, 1) * mu
img = img * np.where(on, light, 0)[..., None]
canvas = np.zeros((H, W, 3), np.float32)
# atmosphere ring
glow = np.clip(1 - np.abs(rho - 1) / 0.035, 0, 1) * (rho > 0.97)
canvas += glow[..., None] * np.array([90, 150, 255]) * 0.9
canvas = np.where(on[..., None], img, canvas)
# stars-free dark space with a faint vignette (the reference's globe sits on black)
im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))

# borders: drawn at 2x and downsampled (anti-aliased); the subject's outline thick and yellow
SS = 2
bl = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0)); dr = ImageDraw.Draw(bl)
for strong_pass in (False, True):
    for f in feats:
        a3 = f["properties"]["a3"]; strong = a3 in outl
        if strong != strong_pass: continue
        for outer, _ in rings(f["geometry"]):
            pts = [fwd(x, y) for x, y in outer]
            seg = []
            for p in pts + [None]:
                if p: seg.append((p[0] * SS, p[1] * SS))
                elif len(seg) > 1:
                    dr.line(seg, fill=(255, 235, 60, 255) if strong else (240, 240, 230, 200), width=(5 if strong else 1) * SS, joint="curve"); seg = []
                else: seg = []
im = Image.alpha_composite(im.convert("RGBA"), bl.resize((W, H), Image.LANCZOS)).convert("RGB")
im.save(out)

labels = {}
for f in feats:
    pr = f["properties"]
    if pr.get("lon") is None: continue
    p = fwd(pr["lon"], pr["lat"])
    if p and 0 <= p[0] < W and 0 <= p[1] < H:
        labels[pr["a3"]] = {"x": round(p[0] / W, 3), "y": round(p[1] / H, 3), "name": pr["name"], "ru": pr.get("ru")}
for i, x in enumerate(a):  # --point Venice=12.33,45.44 -> its position too (cities, battles, bases)
    if x == "--point":
        nm, ll = a[i + 1].split("="); lo, la = map(float, ll.split(",")); p = fwd(lo, la)
        if p: labels[nm] = {"x": round(p[0] / W, 3), "y": round(p[1] / H, 3), "name": nm}
if opt("--json"):
    json.dump(labels, open(opt("--json"), "w"), ensure_ascii=False, indent=0)
print(out)
