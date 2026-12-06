# Draws the Mill app icon: a see-through cube in isometric view, white lines on a black tile.
# Usage: python3 electron/icon-src/make_icon.py && node electron/icon-src/render.mjs
import math, os
C = 512
s = 290
k = s * math.cos(math.radians(30))
CY = 512 + s / 2 - s / 2  # the cube's center sits at the center of the tile

def iso(x, y, z):
    """Unit-cube coordinates to the screen: x runs right and down, y left and down, z up."""
    return (C + (x - y) * k, CY + (x + y - 1) * s / 2 - (z - 0.5) * s)

def line(a, b, w, op):
    (x1, y1), (x2, y2) = iso(*a), iso(*b)
    return '<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="#ffffff" stroke-width="%g" stroke-linecap="round" opacity="%g"/>' % (x1, y1, x2, y2, w, op)

g = ""
# The three edges that meet at the far bottom corner are seen through the cube: thinner and dimmer.
for a, b in [((0, 0, 0), (1, 0, 0)), ((0, 0, 0), (0, 1, 0)), ((0, 0, 0), (0, 0, 1))]:
    g += line(a, b, 12, 0.42)
# The nine near edges.
near = [((0, 0, 1), (1, 0, 1)), ((0, 0, 1), (0, 1, 1)), ((1, 0, 1), (1, 1, 1)), ((0, 1, 1), (1, 1, 1)),
        ((1, 0, 1), (1, 0, 0)), ((0, 1, 1), (0, 1, 0)), ((1, 1, 1), (1, 1, 0)),
        ((1, 0, 0), (1, 1, 0)), ((0, 1, 0), (1, 1, 0))]
for a, b in near:
    g += line(a, b, 22, 1.0)

svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect x="92" y="92" width="840" height="840" rx="190" fill="#0b0b0c"/>%s<rect x="93.500" y="93.500" width="837" height="837" rx="188.500" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="3"/></svg>' % g
open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "icon.svg"), "w").write(svg)
