"""Measures how much of each render is not background, so a blank contact sheet fails.

  blender --background --python tests/3d/coverage.py -- a.png b.png ...

Prints one line: COVERAGE {"a.png": 0.183, ...}. Coverage is the share of pixels whose
colour differs from the corner (background) colour by more than 6% on any channel, or
that are opaque where the corner is transparent.
"""

import json
import sys

import bpy

paths = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
out = {}
for path in paths:
    try:
        image = bpy.data.images.load(path, check_existing=False)
    except Exception as error:  # unreadable or missing file
        out[path] = {"error": str(error)}
        continue
    width, height = image.size
    channels = image.channels
    pixels = list(image.pixels[:]) if width and height else []
    bpy.data.images.remove(image)
    if not pixels:
        out[path] = {"error": "empty image"}
        continue
    bg = pixels[0:channels]
    step = max(1, (width * height) // 60000)  # sample about 60k pixels
    hit = total = 0
    for index in range(0, width * height, step):
        px = pixels[index * channels:(index + 1) * channels]
        total += 1
        if any(abs(px[c] - bg[c]) > 0.06 for c in range(min(3, channels))):
            hit += 1
        elif channels == 4 and bg[3] < 0.1 and px[3] > 0.5:
            hit += 1
    out[path] = {"coverage": round(hit / total, 4), "width": width, "height": height}
print("COVERAGE " + json.dumps(out))
