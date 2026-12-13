"""Share of visible pixels in each contact sheet, for the fit-check test set.

  blender --background --python render_coverage.py -- a.png b.png ...

Prints one line: COVERAGE {"a.png": 0.183, ...}. A sheet near 0 means the
character did not render (for example a material with alpha 0), so a human
reviewing it sees an empty frame.
"""

import json
import sys

import bpy

paths = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
result = {}
for path in paths:
    image = bpy.data.images.load(path)
    pixels = image.pixels[:]
    alphas = pixels[3::4]
    result[path] = round(sum(1 for a in alphas if a > 0.05) / max(len(alphas), 1), 4)
    bpy.data.images.remove(image)
print("COVERAGE " + json.dumps(result))
