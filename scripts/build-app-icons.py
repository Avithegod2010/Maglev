#!/usr/bin/env python3
"""Alternate launcher icons (Settings > Appearance > App icon): one geometry, many colourways.

Run from anywhere:  python3 scripts/build-app-icons.py
Reads the train geometry from scripts/build-logo.py (only the part above its file writes is executed),
draws the pixel M from the cell grids below, and writes text only into assets/app-icons/:

  drawable/ic_launcher_alt_<rid>_fg.xml     VectorDrawable 108dp, the artwork, transparent
  drawable/ic_launcher_alt_<rid>_bg.xml     VectorDrawable 108dp, the tile (only for a tile that is not one colour: CRT)
  drawable/ic_launcher_alt_mono_<shape>.xml VectorDrawable 108dp, white, for Android 13 themed icons
  values/ic_launcher_alt_colors.xml             one <color> per distinct solid tile (@color/ic_launcher_alt_bg_<HEX>)
  mipmap-anydpi-v26/ic_launcher_alt_<rid>.xml   <adaptive-icon> (bg + fg + monochrome), API 26+
  mipmap-anydpi/ic_launcher_alt_<rid>.xml       API 24-25 fallback: ONE vector (tile + artwork), 48dp,
                                                cropped to the middle 72 of 108 so it fills the icon
  previews.ts                                   the same artwork for react-native-svg: shared shapes + a table

Size work: pixel staircases are traced into outlines and written in the shortest M/H/V form (relative or
absolute per command). Files with identical content are written once: every train colourway shares one
mono drawable, every keycap shares another, and fg drawables that match (teal/all-dark)
are one file. A solid tile is a colour resource, not a vector. previews.ts keeps each shape once.

<rid> is the icon id with "-" turned into "_" (Android resource names cannot contain "-").
plugins/withAppIcons.js copies drawable/ and the two mipmap folders into android/app/src/main/res at prebuild.
Output is deterministic: running it twice changes nothing.

Why a single vector for API 24-25: those versions cannot read <adaptive-icon>. A launcher icon there is
any drawable, and a vector is a few KB with no density buckets (no PNGs in the repo). minSdk is 24, where
VectorDrawable and android:fillType (evenOdd) both exist.
"""
import json, math, os, re, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
OUT = os.path.join(ROOT, "assets", "app-icons")

# ---- train geometry, straight from the repo script -------------------------------------------
src = open(os.path.join(ROOT, "scripts/build-logo.py")).read()
src = src[: src.index("LIME, CYAN, VOID =")]
g = {"__name__": "logo_geom"}
_argv = sys.argv
sys.argv = ["build-logo.py", "/nonexistent"]
exec(compile(src, "build-logo.py(geometry)", "exec"), g)
sys.argv = _argv
BODY, LINES_D, RAILS, GHOST, FXC = g["body"], g["lines"], g["rails"], g["ghost"], g["FX_COMPACT"]

# ---- colour helpers --------------------------------------------------------------------------
def _rgb(h):
    h = h.lstrip("#"); return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
def blend(fg, bg, o):
    f, b = _rgb(fg), _rgb(bg)
    return "#" + "".join(f"{round(255 * (o * x + (1 - o) * y)):02X}" for x, y in zip(f, b))

# ---- path helpers ----------------------------------------------------------------------------
def verts(d):
    """Vertices of an absolute M/H/V/Z path."""
    pts, x, y = [], 0.0, 0.0
    for cmd, nums in re.findall(r"([MHVLZ])([^MHVLZ]*)", d):
        n = [float(v) for v in nums.replace(",", " ").split()]
        if cmd in "ML": x, y = n[0], n[1]
        elif cmd == "H": x = n[-1]
        elif cmd == "V": y = n[-1]
        if cmd != "Z": pts.append((x, y))
    return pts
def rect(x, y, w, h):
    return f"M{x:g} {y:g} H{x + w:g} V{y + h:g} H{x:g} Z"
def fit(ds, radius, centre=(54, 54)):
    """Scale + translate so every vertex lies within `radius` of the centre (108 box)."""
    p = [v for d in ds for v in verts(d)]
    xs, ys = [a for a, _ in p], [b for _, b in p]
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    r = max(math.hypot(a - cx, b - cy) for a, b in p)
    s = radius / r
    return s, centre[0] - cx * s, centre[1] - cy * s

def parse_tf(tf):
    """'translate(a b) scale(k) translate(c d)' -> (s, tx, ty) so that x' = s*x + tx, y' = s*y + ty."""
    s, tx, ty = 1.0, 0.0, 0.0
    for name, args in re.findall(r"(translate|scale)\(([^)]*)\)", tf or ""):
        v = [float(a) for a in args.replace(",", " ").split()]
        if name == "translate":
            tx += s * v[0]; ty += s * (v[1] if len(v) > 1 else 0.0)
        else:
            s *= v[0]
    return s, tx, ty

def num(v, places):
    t = f"{v:.{places}f}".rstrip("0").rstrip(".")
    return "0" if t in ("", "-0") else t

def fnum(v):
    """Shortest number text, 4 places, no leading zero (".75", "-.5"). Valid in Android PathParser and SVG."""
    t = num(v, 4)
    if t.startswith("0."): t = t[1:]
    elif t.startswith("-0."): t = "-" + t[2:]
    return t

def polygons(d):
    """Absolute M/H/V/L/Z path -> list of vertex lists (one per subpath)."""
    polys, cur, x, y = [], None, 0.0, 0.0
    for cmd, nums in re.findall(r"([MHVLZ])([^MHVLZ]*)", d):
        n = [float(v) for v in nums.replace(",", " ").split()]
        if cmd == "M":
            cur = []; polys.append(cur); x, y = n[0], n[1]; cur.append((x, y))
        elif cmd == "L": x, y = n[0], n[1]; cur.append((x, y))
        elif cmd == "H": x = n[-1]; cur.append((x, y))
        elif cmd == "V": y = n[-1]; cur.append((x, y))
    return polys

def simplify(poly):
    """Drop repeated and collinear vertices (axis-aligned runs merge into one step)."""
    p = [(round(a, 4), round(b, 4)) for a, b in poly]
    out = [v for i, v in enumerate(p) if v != p[i - 1]]
    changed = True
    while changed and len(out) > 2:
        changed = False
        for i in range(len(out)):
            a, b, c = out[i - 1], out[i], out[(i + 1) % len(out)]
            if (a[0] == b[0] == c[0]) or (a[1] == b[1] == c[1]):
                out.pop(i); changed = True; break
    return out

def emit(polys):
    """Vertex lists -> the shortest path string. Each command is relative or absolute, whichever is shorter."""
    out, cx, cy = [], 0.0, 0.0
    def pick(rel, ab): return rel if len(rel) <= len(ab) else ab
    for poly in polys:
        poly = simplify(poly)
        if len(poly) < 3: continue
        x0, y0 = poly[0]
        out.append(pick(f"m{fnum(x0 - cx)} {fnum(y0 - cy)}", f"M{fnum(x0)} {fnum(y0)}") if out else f"M{fnum(x0)} {fnum(y0)}")
        cx, cy = x0, y0
        for x, y in poly[1:]:
            if x == cx and y == cy: continue
            if y == cy: out.append(pick(f"h{fnum(x - cx)}", f"H{fnum(x)}"))
            elif x == cx: out.append(pick(f"v{fnum(y - cy)}", f"V{fnum(y)}"))
            else: out.append(pick(f"l{fnum(x - cx)} {fnum(y - cy)}", f"L{fnum(x)} {fnum(y)}"))
            cx, cy = x, y
        out.append("z"); cx, cy = x0, y0
    return "".join(out)

def compact(d):
    """Shrink an absolute M/H/V/Z path without changing the shape."""
    return emit(polygons(d))

def trace(cells):
    """Union of unit grid cells {(col,row)} -> vertex lists of its outline (shared edges cancel)."""
    edges = {}
    def add(a, b):
        if (b, a) in edges: del edges[(b, a)]
        else: edges[(a, b)] = True
    for c, r in sorted(cells):
        add((c, r), (c + 1, r)); add((c + 1, r), (c + 1, r + 1)); add((c + 1, r + 1), (c, r + 1)); add((c, r + 1), (c, r))
    nxt = {}
    for a, b in edges: nxt.setdefault(a, []).append(b)
    polys = []
    for start in sorted(nxt):
        if not nxt.get(start): continue
        poly, cur = [start], start
        while True:
            n = nxt[cur].pop(0)
            if n == start: break
            poly.append(n); cur = n
        polys.append(poly)
    return polys

def abs_path(polys):
    """Vertex lists -> absolute M/H/V/Z text (the form the builders and fit() work with)."""
    out = []
    for poly in polys:
        poly = simplify(poly)
        out.append(f"M{num(poly[0][0], 4)} {num(poly[0][1], 4)}")
        for (px, py), (x, y) in zip(poly, poly[1:]):
            out.append(f"H{num(x, 4)}" if y == py else f"V{num(y, 4)}")
        out.append("Z")
    return " ".join(out)

# ---- cell grids (pixel M, keycap) ------------------------------------------------------------
def cells_path(rows, u, ox=0.0, oy=0.0, ch="X"):
    """Union of grid cells as one outline path, scaled by u and moved by (ox, oy)."""
    cells = {(c, r) for r, row in enumerate(rows) for c, v in enumerate(row) if v == ch}
    polys = [[(round(ox + c * u, 4), round(oy + r * u, 4)) for c, r in poly] for poly in trace(cells)]
    return abs_path(polys)
def inset_rows(width, insets, ch="X"):
    return ["." * i + ch * (width - 2 * i) + "." * i for i in insets]

M_ROWS = ["XX....XX",
          "XXX..XXX",
          "XXXXXXXX",
          "XX.XX.XX",
          "XX....XX",
          "XX....XX",
          "XX....XX"]

# ---- icon builders: each returns (layers, mono) ----------------------------------------------
# layers: list of (fill, d, evenodd, transform) in 108 coords. mono: list of (d, evenodd, transform).
# The third value names the mono geometry: icons that share it share one mono drawable.
def train(tile, body, lines, rails=None, radius=32.0):
    rails = rails or lines
    s, tx, ty = fit([BODY, LINES_D, RAILS], radius)
    tf = f"translate({tx:.3f} {ty:.3f}) scale({s:.4f})"
    layers = [(body, BODY, True, tf), (lines, LINES_D, False, tf), (rails, RAILS, False, tf)]
    return layers, [(BODY, True, tf), (RAILS, False, tf)], "train"

def train_nose(tile, body, lines):
    # The front of the train, big, running in from the left edge. Nose tip inside the safe circle.
    s = 1.25
    tx, ty = 86 - 115 * s, 54 - 64.1 * s
    tf = f"translate({tx:.3f} {ty:.3f}) scale({s:.4f})"
    layers = [(body, BODY, True, tf), (lines, RAILS, False, tf), (lines, LINES_D, False, tf)]
    return layers, [(BODY, True, tf), (RAILS, False, tf)], "nose"

def train_dash(tile, body, lines):
    # Peak frame of the compact dash loop: long trails and two stepped afterimages, flattened to solids.
    s, tx, ty = fit([BODY, RAILS], 31.0)
    tf = f"translate({tx:.3f} {ty:.3f}) scale({s:.4f})"
    layers = []
    after = FXC["after"]
    for j in reversed(range(len(after))):
        dx, o = after[j][0]
        if o > 0:
            layers.append((blend(body, tile, o), GHOST, False, f"{tf} translate({dx:g} 0)"))
    core = []
    for sp in FXC["sprites"]:
        x, w, o = sp["frames"][0]
        if o <= 0 or w <= 0: continue
        d = rect(x, sp["y"], w, sp["h"])
        layers.append((lines if o >= 1 else blend(lines, tile, o), d, False, tf))
        if o >= 1: core.append(d)
    layers += [(body, BODY, True, tf), (lines, RAILS, False, tf)]
    return layers, [(BODY, True, tf), (RAILS, False, tf), (" ".join(core), False, tf)], "dash"

def erode(d, r):
    """Shrink an axis-aligned even-odd path by r on every side (the points whose r-square fits inside).

    Works on a compressed grid: the shape is constant between its own x and y values, and the shrunk
    shape's edges can only sit at those values plus or minus r. A prefix sum over the original grid
    answers "is this whole square inside" for each cell. Returns an absolute M/H/V/Z path ("" if nothing is left)."""
    import bisect
    polys = polygons(d)
    edges = [(a, b) for p in polys for a, b in zip(p, p[1:] + p[:1])]
    vert = [(a[0], min(a[1], b[1]), max(a[1], b[1])) for a, b in edges if a[0] == b[0] and a[1] != b[1]]
    X0 = sorted({v[0] for p in polys for v in p}); Y0 = sorted({v[1] for p in polys for v in p})
    W, H = len(X0) - 1, len(Y0) - 1
    pre = [[0] * (W + 1) for _ in range(H + 1)]
    for j in range(H):
        cy = (Y0[j] + Y0[j + 1]) / 2
        xs = sorted(vx for vx, y0, y1 in vert if y0 < cy < y1)
        runs = list(zip(xs[0::2], xs[1::2]))
        for i in range(W):
            cx = (X0[i] + X0[i + 1]) / 2
            v = 1 if any(a < cx < b for a, b in runs) else 0
            pre[j + 1][i + 1] = v + pre[j][i + 1] + pre[j + 1][i] - pre[j][i]
    def full(x0, x1, y0, y1):
        if x0 < X0[0] or x1 > X0[-1] or y0 < Y0[0] or y1 > Y0[-1]: return False
        i0, i1 = bisect.bisect_right(X0, x0) - 1, bisect.bisect_left(X0, x1)
        j0, j1 = bisect.bisect_right(Y0, y0) - 1, bisect.bisect_left(Y0, y1)
        return pre[j1][i1] - pre[j0][i1] - pre[j1][i0] + pre[j0][i0] == (i1 - i0) * (j1 - j0)
    e = 1e-6
    X = sorted({round(v + k, 6) for v in X0 for k in (-r, 0, r)})
    Y = sorted({round(v + k, 6) for v in Y0 for k in (-r, 0, r)})
    cells = set()
    for j in range(len(Y) - 1):
        cy = (Y[j] + Y[j + 1]) / 2
        for i in range(len(X) - 1):
            cx = (X[i] + X[i + 1]) / 2
            if full(cx - r + e, cx + r - e, cy - r + e, cy + r - e): cells.add((i, j))
    return abs_path([[(X[c], Y[k]) for c, k in poly] for poly in trace(cells)]) if cells else ""

def train_outline(tile, outline, lines, width, radius=32.0):
    # The train as a drawing: a frame `width` train units thick, filled with the tile colour.
    # The window gets the same frame. Parts thinner than two frames stay solid.
    s, tx, ty = fit([BODY, LINES_D, RAILS], radius)
    tf = f"translate({tx:.3f} {ty:.3f}) scale({s:.4f})"
    inner = erode(BODY, width)
    # The inside is painted with the tile so the backdrop (Blueprint's grid) does not run through the train.
    layers = [(tile, inner, False, tf), (outline, BODY + " " + inner, True, tf),
              (lines, LINES_D, False, tf), (lines, RAILS, False, tf)]
    return layers, [(BODY, True, tf), (RAILS, False, tf)], "train"

def train_plus(extra, body, lines):
    """train() with more foreground pieces drawn on top: extra -> layers in 108 coords."""
    def build(tile):
        layers, mono, key = train(tile, body, lines)
        return layers + extra, mono, key
    return build

# Night Train's pixel crescent, opening to the right, above the train and inside the safe circle.
MOON_ROWS = ["..XXX.",
             ".XXX..",
             "XXX...",
             "XXX...",
             "XXX...",
             ".XXX..",
             "..XXX."]

def m_bare(tile, m, radius=29.0):
    d = cells_path(M_ROWS, 1)
    s, tx, ty = fit([d], radius)
    tf = f"translate({tx:.3f} {ty:.3f}) scale({s:.4f})"
    return [(m, d, False, tf)], [(d, False, tf)], "m"

KEY_U = 3.25
KEY_OUTER = inset_rows(16, [2, 1] + [0] * 12 + [1, 2])
KEY_SIDE = ["." + r + "." for r in inset_rows(14, [2, 1] + [0] * 10 + [1, 2])]
KEY_FACE = [".." + r + ".." for r in inset_rows(12, [1] + [0] * 9 + [1])]   # rows 2..12
def m_keycap(tile, outline, side, face, m):
    u, o = KEY_U, 54 - 8 * KEY_U
    outer = cells_path(KEY_OUTER, u, o, o)
    sidep = cells_path(KEY_SIDE, u, o, o + u)
    facep = cells_path(KEY_FACE, u, o, o + 2 * u)
    mp = cells_path(M_ROWS, u, o + 4 * u, o + 4 * u)        # M centred on the face (cols 4..11, rows 4..10)
    layers = []
    if outline: layers.append((outline, outer, False, ""))
    layers += [(side, outer if not outline else sidep, False, ""), (face, facep, False, ""), (m, mp, False, "")]
    # Themed icon: the cap as a frame with the M inside.
    ring = outer + " " + cells_path(KEY_SIDE, u, o, o + u)
    return layers, [(ring, True, ""), (mp, False, "")], "keycap"

# ---- the catalogue: the 20 icons offered, in picker order -----------------------------
TEAL, VOID, CARD, BORDER, MUTED = "#0B2A30", "#05070A", "#0D1117", "#1F2937", "#8B949E"
LIME, CYAN = "#A5FB48", "#01E5EF"
NIGHT, AMBER = "#140C33", "#FFB020"
ICONS = [
    # id, tile, builder
    ("teal", TEAL, lambda t: train(t, LIME, CYAN)),
    ("all-dark", VOID, lambda t: train(t, LIME, CYAN)),
    ("lime", LIME, lambda t: train(t, TEAL, "#00626B")),
    ("cyan", CYAN, lambda t: train(t, TEAL, "#05070A")),
    ("m-keycap-teal", TEAL, lambda t: m_keycap(t, None, "#5E9A1F", LIME, TEAL)),
    ("m-keycap-lime", LIME, lambda t: m_keycap(t, VOID, "#123B42", TEAL, LIME)),
    ("m-keycap-light", "#E7ECE3", lambda t: m_keycap(t, TEAL, "#B9C6B6", "#FFFFFF", TEAL)),
    ("m-keycap-mono", BORDER, lambda t: m_keycap(t, None, "#9AA3AD", "#E6EAEE", VOID)),
    ("m-keycap-cyan", VOID, lambda t: m_keycap(t, None, "#008C94", CYAN, VOID)),
    ("m-bare-lime", LIME, lambda t: m_bare(t, VOID)),
    ("m-bare-teal", TEAL, lambda t: m_bare(t, LIME)),
    ("m-bare-mono", VOID, lambda t: m_bare(t, "#E9EEF2")),
    ("nose", TEAL, lambda t: train_nose(t, LIME, CYAN)),
    ("dash", VOID, lambda t: train_dash(t, LIME, CYAN)),
    ("crt", "#06140B", lambda t: train(t, "#4DFF7C", "#22B455")),
    ("amber", "#1A1206", lambda t: train(t, "#FFB000", "#FF7A1A")),
    # The ids below are older ("mono", ...): a user who picked one keeps its launcher alias, so they
    # stay; only the artwork changed.
    ("mono", NIGHT, train_plus([(AMBER, cells_path(MOON_ROWS, 1.75, 61, 25), False, "")], AMBER, "#B79CFF")),
    ("mono-black", "#16161A", lambda t: train(t, AMBER, "#F2F2F2")),
    ("mono-white", "#0F3F8C", lambda t: train_outline(t, "#FFFFFF", "#9EC5FF", 4.0)),
    ("mono-gray", AMBER, lambda t: train(t, "#1A1205", "#7A3E00")),
]
IDS = [i[0] for i in ICONS]
def scanlines(tile):
    return [("#0B2214", " ".join(rect(0, y, 108, 1.5) for y in range(0, 108, 4)))]

STARS = [(26, 33, 2), (35, 24.5, 1.5), (44, 34, 1.5), (50, 23, 2), (58, 30.5, 1.5), (78, 24, 2), (82, 36, 1.5), (22, 42, 1.5)]
def night_sky(tile):
    # Square pixel stars, two strengths. Background only, so a mask may clip the outer ones.
    bright = [rect(x, y, w, w) for x, y, w in STARS if w >= 2]
    dim = [rect(x, y, w, w) for x, y, w in STARS if w < 2]
    return [(blend("#FFE3A3", tile, 0.9), " ".join(bright)), (blend("#FFE3A3", tile, 0.65), " ".join(dim))]

def hazard_band(tile):
    # Amber stripes leaning right along the bottom, under the rails, running out to the bleed edge.
    top, pitch, w, lean = 77.0, 8.4, 4.2, 0.28
    h = 108 - top
    parts = []
    for k in range(-2, 15):
        x = k * pitch
        parts.append(f"M{x + lean * h:g} {top:g} L{x + lean * h + w:g} {top:g} L{x + w:g} 108 L{x:g} 108 Z")
    return [("#FFB020", " ".join(parts))]

def drafting_grid(tile):
    # A coarse grid (half the density of a real drafting sheet) with lines thick enough to survive 48dp.
    line = blend("#3E7BD6", tile, 0.45)
    ks = [54 + 9 * k for k in range(-6, 7) if 0 <= 54 + 9 * k <= 108]
    d = " ".join([rect(k - 0.4, 0, 0.8, 108) for k in ks] + [rect(0, k - 0.4, 108, 0.8) for k in ks])
    return [(line, d)]

BACKDROPS = {"crt": scanlines, "mono": night_sky, "mono-black": hazard_band, "mono-white": drafting_grid}

def rid(icon_id):
    return icon_id.replace("-", "_")
def name(icon_id):
    return f"ic_launcher_alt_{rid(icon_id)}"

def tile_layers(icon_id, tile):
    """Background layers: the 108 tile plus any backdrop (scanlines, stars, ...) as (fill, d, evenodd, transform)."""
    out = [(tile, "M0 0H108V108H0Z", False, "")]
    if icon_id in BACKDROPS:
        out += [(fill, d, False, "") for fill, d in BACKDROPS[icon_id](tile)]
    return out

# ---- VectorDrawable writers ------------------------------------------------------------------
NS = 'xmlns:android="http://schemas.android.com/apk/res/android"'
HEAD = '<?xml version="1.0" encoding="utf-8"?>\n<!-- Generated by scripts/build-app-icons.py. Do not edit. -->\n'
def n3(v):
    return num(v, 3)

def vd_path(fill, d, eo, indent):
    ft = ' android:fillType="evenOdd"' if eo else ""
    return f'{indent}<path android:fillColor="{fill}"{ft} android:pathData="{compact(d)}"/>\n'

def group_attrs(tf):
    s, tx, ty = parse_tf(tf)
    return (f'android:translateX="{n3(tx)}" android:translateY="{n3(ty)}" '
            f'android:scaleX="{num(s, 5)}" android:scaleY="{num(s, 5)}"')

def vd_layers(layers, indent="    "):
    """Layers as <path> (no transform) or <group> + <path> (translate + uniform scale)."""
    out = ""
    for fill, d, eo, tf in layers:
        if not tf:
            out += vd_path(fill, d, eo, indent)
            continue
        out += f'{indent}<group {group_attrs(tf)}>\n{vd_path(fill, d, eo, indent + "    ")}{indent}</group>\n'
    return out

def vd(layers, size_dp=108, viewport=108, inner_translate=0):
    head = (f'{HEAD}<vector {NS}\n    android:width="{size_dp}dp"\n    android:height="{size_dp}dp"\n'
            f'    android:viewportWidth="{viewport}"\n    android:viewportHeight="{viewport}">\n')
    if inner_translate:
        body = (f'    <group android:translateX="{inner_translate}" android:translateY="{inner_translate}">\n'
                f'{vd_layers(layers, "        ")}    </group>\n')
    else:
        body = vd_layers(layers)
    return head + body + "</vector>\n"

def color_name(hexv):
    return f"ic_launcher_alt_bg_{hexv.lstrip('#').upper()}"

def adaptive(bg_ref, fg, mono):
    return (f'{HEAD}<adaptive-icon {NS}>\n'
            f'    <background android:drawable="{bg_ref}" />\n'
            f'    <foreground android:drawable="@drawable/{fg}" />\n'
            f'    <monochrome android:drawable="@drawable/{mono}" />\n'
            f'</adaptive-icon>\n')

# ---- previews.ts -----------------------------------------------------------------------------
def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)

def main():
    for sub in ("drawable", "mipmap-anydpi", "mipmap-anydpi-v26", "values"):
        d = os.path.join(OUT, sub)
        if os.path.isdir(d):
            for fn in os.listdir(d):
                if fn.startswith("ic_launcher_alt_"):
                    os.remove(os.path.join(d, fn))
    files, colors, preview_rows = {}, {}, {}
    owner = {}                       # drawable text -> the resource name it was first written under
    def share(text, wanted):
        """Write a drawable once; later icons with the same content reuse the first name."""
        if text not in owner:
            owner[text] = wanted
            files[f"drawable/{wanted}.xml"] = text
        return owner[text]
    for icon_id, tile, build in ICONS:
        layers, mono, mkey = build(tile)
        r, base = rid(icon_id), name(icon_id)
        bg = tile_layers(icon_id, tile)
        fg = share(vd(layers), f"{base}_fg")
        mn = share(vd([("#FFFFFF", d, eo, tf) for d, eo, tf in mono]), f"ic_launcher_alt_mono_{mkey}")
        if len(bg) == 1:             # one solid colour: a <color> resource, not a vector
            colors[color_name(tile)] = tile.upper()
            bg_ref = f"@color/{color_name(tile)}"
        else:
            bg_ref = f"@drawable/{share(vd(bg), f'{base}_bg')}"
        files[f"mipmap-anydpi-v26/{base}.xml"] = adaptive(bg_ref, fg, mn)
        # API 24-25: tile + artwork in one 48dp vector whose viewport is the middle 72 of 108.
        files[f"mipmap-anydpi/{base}.xml"] = vd(bg + layers, size_dp=48, viewport=72, inner_translate=-18)
        preview_rows[icon_id] = bg + layers
    files["values/ic_launcher_alt_colors.xml"] = (
        f'{HEAD}<resources>\n' + "".join(f'    <color name="{k}">{colors[k]}</color>\n' for k in sorted(colors)) + "</resources>\n")
    total = 0
    for rel, text in files.items():
        write(os.path.join(OUT, rel), text)
        total += len(text.encode())

    # previews.ts: each distinct shape and transform once, then one row of [fill, shape, evenodd, transform?] per icon.
    shapes, tfs = {}, {}
    def sref(table, key, prefix):
        if key not in table: table[key] = f"{prefix}{len(table)}"
        return table[key]
    rows = []
    for icon_id, layers in preview_rows.items():
        parts = []
        for fill, d, eo, tf in layers:
            row = f"['{fill}', {sref(shapes, compact(d), 'd')}, {'true' if eo else 'false'}"
            if tf:
                s_, tx_, ty_ = parse_tf(tf)
                row += f", {sref(tfs, tf, 't')}"
            parts.append(row + "]")
        rows.append(f"  '{icon_id}': [\n" + "".join(f"    {p},\n" for p in parts) + "  ],\n")
    ts = ["// Generated by scripts/build-app-icons.py. Do not edit.\n",
          "// Preview artwork for Settings > Appearance > App icon, in the same 108 x 108 space as the launcher\n",
          "// icons. Each shape is written once and shared by every icon that uses it. A layer is\n",
          "// [fill, shape, evenodd, transform?]; draw it as a <Path transform={transform}>. These colours belong to\n",
          "// the icons themselves, not to the app theme.\n\n"]
    ts += [f"const {n} = '{k}';\n" for k, n in shapes.items()]
    ts.append("\n")
    ts += [f"const {n} = '{k}';\n" for k, n in tfs.items()]
    ts += ["\n/** One filled path: [fill, path data, evenodd, optional SVG transform]. */\n",
           "export type PreviewLayer = readonly [fill: string, d: string, evenOdd: boolean, transform?: string];\n\n",
           "/** The part of the 108 square a launcher shows (the middle 72). Draw each preview with this viewBox. */\n",
           "export const APP_ICON_PREVIEW_VIEWBOX = '18 18 72 72';\n\n",
           "export const APP_ICON_PREVIEWS: Readonly<Record<string, readonly PreviewLayer[]>> = {\n"]
    ts += rows
    ts.append("};\n")
    text = "".join(ts)
    write(os.path.join(OUT, "previews.ts"), text)
    print(f"{len(ICONS)} icons, {len(files)} files, {total} bytes of XML, previews.ts {len(text.encode())} bytes")

if __name__ == "__main__":
    main()
