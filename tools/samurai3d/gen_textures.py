"""Generate source pattern textures (system Python 3 + Pillow + numpy).

python tools/samurai3d/gen_textures.py OUT_DIR

floral_tile.png  2048^2 seamless (0.40 m of fabric): R = embroidery coverage,
                 G = motif cluster id (for density masking), B = shade (dark centre/branch -> light petal)
hair_strands.png 2048^2 RGBA, 4 columns of strand cards (root at top)
"""
import math
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)


def floral(size=2048, ss=2, seed=7):
    S = size * ss
    cov = Image.new('L', (S, S), 0)
    cid = Image.new('L', (S, S), 0)
    shd = Image.new('L', (S, S), 0)
    dc, di, ds = ImageDraw.Draw(cov), ImageDraw.Draw(cid), ImageDraw.Draw(shd)
    rnd = random.Random(seed)
    px_per_m = S / 0.50

    def wrap_draw(fn):
        for ox in (-S, 0, S):
            for oy in (-S, 0, S):
                fn(ox, oy)

    def petal_poly(cx, cy, ang, length, width, n=10):
        pts = []
        for k in range(n + 1):
            t = k / n
            # teardrop: narrow at base, round tip with a small notch (sakura)
            r = length * t
            w = width * math.sin(math.pi * t) ** 0.8 * (1 - 0.15 * (t > 0.9))
            pts.append((r, w))
        pts += [(length * (1 - k / n), -width * math.sin(math.pi * (1 - k / n)) ** 0.8) for k in range(1, n)]
        ca, sa = math.cos(ang), math.sin(ang)
        return [(cx + x * ca - y * sa, cy + x * sa + y * ca) for x, y in pts]

    def flower(cx, cy, R, ident, rot):
        def f(ox, oy):
            x, y = cx + ox, cy + oy
            for k in range(5):
                ang = rot + 2 * math.pi * k / 5
                poly = petal_poly(x, y, ang, R, R * 0.42)
                dc.polygon(poly, fill=255)
                di.polygon(poly, fill=ident)
                ds.polygon(poly, fill=235)
                inner = petal_poly(x, y, ang, R * 0.55, R * 0.22)
                ds.polygon(inner, fill=150)
            rc = R * 0.22
            dc.ellipse((x - rc, y - rc, x + rc, y + rc), fill=255)
            ds.ellipse((x - rc, y - rc, x + rc, y + rc), fill=60)
            for k in range(9):
                a = rot + 2 * math.pi * k / 9 + 0.2
                sx, sy = x + math.cos(a) * R * 0.38, y + math.sin(a) * R * 0.38
                ds.ellipse((sx - R * 0.05, sy - R * 0.05, sx + R * 0.05, sy + R * 0.05), fill=40)
                ds.line((x, y, sx, sy), fill=70, width=max(1, int(R * 0.03)))
        wrap_draw(f)

    def bud(cx, cy, R, ident):
        def f(ox, oy):
            x, y = cx + ox, cy + oy
            dc.ellipse((x - R, y - R * 1.2, x + R, y + R * 1.2), fill=255)
            di.ellipse((x - R, y - R * 1.2, x + R, y + R * 1.2), fill=ident)
            ds.ellipse((x - R, y - R * 1.2, x + R, y + R * 1.2), fill=170)
        wrap_draw(f)

    def branch(x, y, ang, length, thick, ident, depth=0):
        segs = rnd.randint(5, 9)
        seg_len = length / segs
        pts = [(x, y)]
        for s in range(segs):
            ang += rnd.uniform(-0.55, 0.55)
            x += math.cos(ang) * seg_len
            y += math.sin(ang) * seg_len
            pts.append((x, y))
        for s in range(segs):
            t0 = thick * (1 - 0.75 * s / segs)
            (x0, y0), (x1, y1) = pts[s], pts[s + 1]

            def f(ox, oy, x0=x0, y0=y0, x1=x1, y1=y1, t0=t0):
                dc.line((x0 + ox, y0 + oy, x1 + ox, y1 + oy), fill=255, width=int(t0))
                di.line((x0 + ox, y0 + oy, x1 + ox, y1 + oy), fill=ident, width=int(t0))
                ds.line((x0 + ox, y0 + oy, x1 + ox, y1 + oy), fill=55, width=int(t0))
            wrap_draw(f)
            # blossoms along the branch
            if rnd.random() < 0.50:
                k = rnd.uniform(0.2, 1.0)
                bx, by = x0 + (x1 - x0) * k, y0 + (y1 - y0) * k
                off = rnd.uniform(0.2, 1.0) * thick * 1.5
                na = ang + math.pi / 2 * rnd.choice((-1, 1))
                R = px_per_m * rnd.uniform(0.0060, 0.0095)
                if rnd.random() < 0.25:
                    bud(bx + math.cos(na) * off, by + math.sin(na) * off, R * 0.38, ident)
                else:
                    flower(bx + math.cos(na) * (off + R * 0.6), by + math.sin(na) * (off + R * 0.6), R, ident,
                           rnd.uniform(0, 6.28))
            if depth < 2 and rnd.random() < 0.45:
                branch(x1, y1, ang + rnd.choice((-1, 1)) * rnd.uniform(0.5, 1.0), length * 0.45, thick * 0.6,
                       ident, depth + 1)
        fx, fy = pts[-1]
        flower(fx, fy, px_per_m * 0.0085, ident, rnd.uniform(0, 6.28))

    for b in range(17):
        ident = rnd.randint(8, 250)
        x, y = rnd.uniform(0, S), rnd.uniform(0, S)
        ang = -math.pi / 2 + rnd.uniform(-1.0, 1.0)
        branch(x, y, ang, px_per_m * rnd.uniform(0.10, 0.20), px_per_m * rnd.uniform(0.0020, 0.0032), ident)
    # scattered single petals (falling blossoms)
    for k in range(70):
        ident = rnd.randint(8, 250)
        x, y = rnd.uniform(0, S), rnd.uniform(0, S)
        R = px_per_m * rnd.uniform(0.003, 0.005)
        def f(ox, oy, x=x, y=y, R=R, a=rnd.uniform(0, 6.28)):
            poly = petal_poly(x + ox, y + oy, a, R, R * 0.5)
            dc.polygon(poly, fill=255)
            di.polygon(poly, fill=ident)
            ds.polygon(poly, fill=210)
        wrap_draw(f)
    cov = cov.resize((size, size), Image.LANCZOS)
    cid = cid.resize((size, size), Image.NEAREST)
    shd = shd.filter(ImageFilter.GaussianBlur(ss * 0.8)).resize((size, size), Image.LANCZOS)
    # dilate id so antialiased edges keep their id
    cid = cid.filter(ImageFilter.MaxFilter(5))
    img = Image.merge('RGB', (cov, cid, shd))
    img.save(OUT / 'floral_tile.png')


def hair(size=2048, seed=3):
    rnd = random.Random(seed)
    S = size
    col_w = S // 4
    rgba = np.zeros((S, S, 4), np.float32)
    yy = np.arange(S, dtype=np.float32)
    for c in range(4):
        n_strands = [260, 200, 320, 160][c]
        acc_a = np.zeros((S, col_w), np.float32)
        acc_c = np.zeros((S, col_w), np.float32)
        for k in range(n_strands):
            x0 = rnd.gauss(col_w / 2, col_w * 0.2)
            x0 = min(col_w - 6, max(6, x0))
            amp = rnd.uniform(1, 9)
            fr = rnd.uniform(1.5, 4.5) * 2 * math.pi / S
            ph = rnd.uniform(0, 6.28)
            drift = rnd.uniform(-0.03, 0.03)
            # most strands converge towards the tip
            end = rnd.uniform(0.70, 1.0) * S
            width = rnd.uniform(0.6, 1.6)
            bright = rnd.uniform(0.55, 1.0)
            alpha = rnd.uniform(0.55, 1.0)
            xs = x0 + amp * np.sin(fr * yy + ph) + drift * yy
            xs = xs + (col_w / 2 - xs) * (yy / S) ** 2 * 0.55
            for y in range(0, int(end), 1):
                t = y / end
                w = width * (1 - 0.6 * t)
                a = alpha * (1 - max(0, (t - 0.85) / 0.15))
                x = xs[y]
                lo, hi = int(x - w - 1), int(x + w + 2)
                for xi in range(max(0, lo), min(col_w, hi)):
                    d = abs(xi - x)
                    cvg = max(0.0, min(1.0, w + 0.5 - d)) * a
                    if cvg > acc_a[y, xi]:
                        acc_a[y, xi] = cvg
                        acc_c[y, xi] = bright
        rgba[:, c * col_w:(c + 1) * col_w, 3] = acc_a
        rgba[:, c * col_w:(c + 1) * col_w, 0] = acc_c
    base = np.array([0.80, 0.80, 0.83], np.float32)
    root_dark = 0.80 + 0.20 * np.clip(yy / (S * 0.25), 0, 1)
    light = rgba[:, :, 0] * root_dark[:, None]
    out = np.zeros((S, S, 4), np.uint8)
    for i in range(3):
        out[:, :, i] = np.clip(light * base[i] * 255, 0, 255)
    # fill colour under transparent pixels to avoid dark fringes when mip-mapped
    mask = rgba[:, :, 3] < 0.02
    for i in range(3):
        ch = out[:, :, i]
        ch[mask] = int(base[i] * 0.85 * 255)
    out[:, :, 3] = np.clip(rgba[:, :, 3] * 255, 0, 255)
    Image.fromarray(out, 'RGBA').save(OUT / 'hair_strands.png')


floral()
hair()
print('textures ->', OUT)
