#!/usr/bin/env python3
"""Noto emoji as crisp vector art for «Чёрная хроника».

  emoji.py <emoji> <out.svg|out.png> [--width 1024]      -> prints the path it wrote

Flags are Noto's waved flags (googlefonts/noto-emoji third_party/region-flags/waved-svg, public domain) with
the colour font's soft light-to-shade gradient added; other emoji are Noto's 2D SVGs (Apache 2.0). Both are
cached in toolkit/library/emoji/ (commit new ones: the next video works offline). An SVG stays sharp at any
size in the render, unlike the font's 136 px bitmaps. PNG output (for make_map.py) is drawn by Chromium
(svg2png.mjs). With no network and nothing cached it falls back to the system Noto Color Emoji font bitmap
and writes a .png next to the requested path (the printed path says which).
"""
import os, re, subprocess, sys, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "..", "library", "emoji")
RAW = "https://raw.githubusercontent.com/googlefonts/noto-emoji/main/"
a = sys.argv[1:]
ch, out = a[0], a[1]
WIDTH = int(a[a.index("--width") + 1]) if "--width" in a else 1024
cps = [f"{ord(c):x}" for c in ch if ord(c) != 0xFE0F]
name = "emoji_u" + "_".join(cps)
is_flag = len(cps) >= 2 and (all(0x1F1E6 <= int(c, 16) <= 0x1F1FF for c in cps) or cps[0] == "1f3f4")

# the colour font's flags carry a soft diagonal light->shade over the wave; the SVGs are flat
SHADE = ('<defs><linearGradient id="shade" x1="0" y1="0" x2="1" y2="1">'
         '<stop offset="0" stop-color="#fff" stop-opacity="0.16"/><stop offset="0.45" stop-color="#fff" stop-opacity="0"/>'
         '<stop offset="0.6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.22"/>'
         '</linearGradient><clipPath id="cloth"><path d="{d}"/></clipPath></defs>')


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "ArmatChronicleToolkit/1.1 (video editing helper) python-urllib"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8")


def svg_text():
    cached = os.path.join(LIB, name + ".svg")
    if os.path.exists(cached):
        return open(cached, encoding="utf-8").read()
    urls = ([RAW + f"third_party/region-flags/waved-svg/{name}.svg"] if is_flag else []) + [RAW + f"2D/svg/{name}.svg"]
    for u in urls:
        try:
            s = fetch(u)
        except Exception:
            continue
        if "waved-svg" in u:  # shade the cloth like the font does: the first path is the whole cloth outline
            m = re.search(r'<path[^>]*\sd="([^"]+)"', s)
            if m:
                s = s.replace("<defs/>", SHADE.format(d=m.group(1)), 1)
                s = s.replace("</svg>", '<rect x="0" y="0" width="1000" height="1000" fill="url(#shade)" clip-path="url(#cloth)"/></svg>', 1)
        os.makedirs(LIB, exist_ok=True)
        open(cached, "w", encoding="utf-8").write(s)
        return s
    return None


def font_png(path):
    from PIL import Image, ImageDraw, ImageFont
    fonts = ["/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf", "/usr/share/fonts/noto/NotoColorEmoji.ttf"]
    f = ImageFont.truetype(next(p for p in fonts if os.path.exists(p)), 109)
    im = Image.new("RGBA", (400, 200), (0, 0, 0, 0))
    ImageDraw.Draw(im).text((10, 10), ch, font=f, embedded_color=True)
    im.crop(im.getbbox()).save(path)
    return path


os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
svg = svg_text()
base = os.path.splitext(out)[0]
if svg is None:
    print(font_png(base + ".png"))
elif out.lower().endswith(".svg"):
    open(out, "w", encoding="utf-8").write(svg)
    print(out)
else:
    tmp = base + ".tmp.svg"
    open(tmp, "w", encoding="utf-8").write(svg)
    try:
        subprocess.run(["node", os.path.join(HERE, "svg2png.mjs"), tmp, out, str(WIDTH)], check=True, capture_output=True)
        # the SVG canvas is square (1000x1000): trim the transparent margin like the font render
        from PIL import Image
        im = Image.open(out)
        im.crop(im.getbbox()).save(out)
        print(out)
    except Exception:
        print(font_png(out))
    finally:
        os.remove(tmp)
