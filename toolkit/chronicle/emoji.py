#!/usr/bin/env python3
"""Render one emoji (Noto Color Emoji, waved flags) to a transparent PNG: emoji.py <emoji> <out.png>"""
import sys, os
from PIL import Image, ImageDraw, ImageFont
ch, out = sys.argv[1], sys.argv[2]
FONTS = ['/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf', '/usr/share/fonts/noto/NotoColorEmoji.ttf']
f = ImageFont.truetype(next(p for p in FONTS if os.path.exists(p)), 109)
im = Image.new('RGBA', (400, 200), (0, 0, 0, 0))
ImageDraw.Draw(im).text((10, 10), ch, font=f, embedded_color=True)
im = im.crop(im.getbbox())
# upscale 2x with LANCZOS: the font's bitmaps are 136 px, the reference shows flags ~170-200 px wide
im = im.resize((im.width * 2, im.height * 2), Image.LANCZOS)
os.makedirs(os.path.dirname(out), exist_ok=True)
im.save(out)
