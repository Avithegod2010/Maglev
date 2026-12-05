#!/usr/bin/env python3
"""Encodes the bare screens from render.mjs for the website: site/assets/screens/<id>-{540,1080}.{webp,avif}.

    python3 -I store/render/encode-site.py

Needs Pillow 11.2 or newer (AVIF support built in). sharp is not in the app's node_modules, so this
step is Python, the same way the site's earlier screens were made.
"""
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'out', 'screens')
DST = os.path.join(HERE, '..', '..', 'site', 'assets', 'screens')
W, H = 1080, 2400   # the size the site's <img> tags declare

for name in sorted(os.listdir(SRC)):
    if not name.endswith('.png'):
        continue
    sid = name[:-4]
    im = Image.open(os.path.join(SRC, name)).convert('RGB')
    if im.size != (W, H):
        # Chrome rounds the last device pixel row; repeat it rather than stretch the screen
        full = Image.new('RGB', (W, H), im.getpixel((W // 2, im.height - 1)))
        full.paste(im.crop((0, 0, W, min(H, im.height))), (0, 0))
        im = full
    for w in (540, 1080):
        out = im if w == W else im.resize((w, round(H * w / W)), Image.LANCZOS)
        out.save(os.path.join(DST, f'{sid}-{w}.webp'), 'WEBP', quality=82, method=6)
        out.save(os.path.join(DST, f'{sid}-{w}.avif'), 'AVIF', quality=62, speed=4)
    print(sid)
