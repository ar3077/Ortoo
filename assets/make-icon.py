"""Generates Ortoo's app icon: assets/icon.png (512x512) and assets/icon.ico.

Design: an antenna mast radiating signal arcs, on a dark rounded tile.
Each ICO size is drawn on its own (with a simplified design at 16-32 px)
rather than shrunk from the big image, so small sizes stay crisp.

Run:  python assets/make-icon.py
"""
import math
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SS = 8  # supersampling factor for anti-aliasing

BG_TOP = (18, 36, 58)
BG_BOTTOM = (6, 12, 22)
BORDER = (52, 92, 130)
MAST = (214, 232, 248)
DOT = (61, 245, 196)
ARCS = [(61, 245, 196), (47, 196, 255), (64, 132, 255)]  # inner -> outer


def lerp(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def overlay(img, paint):
    """Draws with paint(draw) on a transparent layer and blends it onto img
    (ImageDraw alone replaces pixels, so translucent fills wouldn't blend)."""
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    paint(ImageDraw.Draw(layer))
    img.alpha_composite(layer)


def draw_icon(size):
    small = size <= 32
    n = size * SS
    img = Image.new('RGBA', (n, n), (0, 0, 0, 0))

    # Background tile with a vertical gradient, clipped to a rounded square.
    grad = Image.new('RGBA', (n, n))
    gd = ImageDraw.Draw(grad)
    for y in range(n):
        gd.line([(0, y), (n, y)], fill=lerp(BG_TOP, BG_BOTTOM, y / n) + (255,))
    mask = Image.new('L', (n, n), 0)
    inset = 0 if small else round(n * 0.03)
    radius = round(n * (0.18 if small else 0.2))
    ImageDraw.Draw(mask).rounded_rectangle([inset, inset, n - 1 - inset, n - 1 - inset], radius, fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    if not small:
        d.rounded_rectangle([inset, inset, n - 1 - inset, n - 1 - inset], radius,
                            outline=BORDER + (255,), width=max(SS, round(n * 0.008)))

    cx = n * 0.5
    cy = n * (0.40 if small else 0.40)

    # Signal arcs on both sides of the emitter.
    if small:
        radii, widths = [0.22, 0.38], [0.09, 0.09]
        span = 50
    else:
        radii, widths = [0.17, 0.265, 0.36], [0.042, 0.038, 0.034]
        span = 46
    for i, (r, w) in enumerate(zip(radii, widths)):
        color = ARCS[min(i * (2 if small else 1), len(ARCS) - 1)]
        alpha = 255 if small else round(255 * (1 - i * 0.16))
        rr = r * n
        box = [cx - rr, cy - rr, cx + rr, cy + rr]
        width = max(SS, round(w * n))
        def paint(dd, box=box, rr=rr, width=width, color=color):
            for start in (-span, 180 - span):
                dd.arc(box, start, start + 2 * span, fill=color + (255,), width=width)
            for ang in (-span, span, 180 - span, 180 + span):  # round the arc ends
                a = math.radians(ang)
                ex, ey = cx + (rr - width / 2) * math.cos(a), cy + (rr - width / 2) * math.sin(a)
                dd.ellipse([ex - width / 2, ey - width / 2, ex + width / 2, ey + width / 2], fill=color + (255,))
        layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
        paint(ImageDraw.Draw(layer))
        if alpha < 255:
            layer.putalpha(layer.getchannel('A').point(lambda v: v * alpha // 255))
        img.alpha_composite(layer)
    d = ImageDraw.Draw(img)

    # Antenna mast: a tapered tower from the emitter down to a base.
    base_y = n * (0.86 if small else 0.84)
    half = n * (0.15 if small else 0.13)
    lw = max(SS, round(n * (0.085 if small else 0.036)))
    top = (cx, cy)
    left, right = (cx - half, base_y), (cx + half, base_y)
    d.line([top, left], fill=MAST + (255,), width=lw, joint='curve')
    d.line([top, right], fill=MAST + (255,), width=lw, joint='curve')
    for p in (left, right):
        d.ellipse([p[0] - lw / 2, p[1] - lw / 2, p[0] + lw / 2, p[1] + lw / 2], fill=MAST + (255,))
    if not small:
        # lattice cross-bracing
        def at(t):  # points on the two legs at fraction t from the top
            return (cx - half * t, cy + (base_y - cy) * t), (cx + half * t, cy + (base_y - cy) * t)
        bw = max(SS, round(n * 0.02))
        for t in (0.42, 0.72):
            l, r = at(t)
            d.line([l, r], fill=MAST + (255,), width=bw)
        l1, r1 = at(0.42)
        l2, r2 = at(0.72)
        l3, r3 = at(1.0)
        d.line([l1, r2], fill=lerp(MAST, BG_BOTTOM, 0.3) + (255,), width=bw)
        d.line([r1, l2], fill=lerp(MAST, BG_BOTTOM, 0.3) + (255,), width=bw)
        d.line([l2, r3], fill=lerp(MAST, BG_BOTTOM, 0.3) + (255,), width=bw)
        d.line([r2, l3], fill=lerp(MAST, BG_BOTTOM, 0.3) + (255,), width=bw)

    # Emitter dot with a soft glow.
    dr = n * (0.085 if small else 0.06)
    if not small:
        for k in range(8, 0, -1):
            g = dr * (1 + k * 0.1)
            overlay(img, lambda dd, g=g: dd.ellipse([cx - g, cy - g, cx + g, cy + g], fill=DOT + (14,)))
        d = ImageDraw.Draw(img)
    d.ellipse([cx - dr, cy - dr, cx + dr, cy + dr], fill=DOT + (255,))
    if not small:
        hr = dr * 0.45
        overlay(img, lambda dd: dd.ellipse([cx - hr - dr * 0.2, cy - hr - dr * 0.2, cx + hr - dr * 0.2, cy + hr - dr * 0.2],
                                           fill=(230, 255, 248, 170)))

    return img.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    draw_icon(512).save(os.path.join(HERE, 'icon.png'))
    sizes = [256, 128, 64, 48, 40, 32, 24, 20, 16]
    images = [draw_icon(s) for s in sizes]
    images[0].save(os.path.join(HERE, 'icon.ico'), format='ICO',
                   sizes=[(s, s) for s in sizes], append_images=images[1:])
    # preview sheet for checking small sizes
    sheet = Image.new('RGBA', (sum(sizes) + 10 * len(sizes) + 532, 532), (40, 40, 40, 255))
    x = 10
    for im in [draw_icon(512)] + images:
        sheet.paste(im, (x, 10), im)
        x += im.width + 10
    sheet.save(os.path.join(os.environ.get('ICON_PREVIEW_DIR', HERE), 'icon-preview.png'))
    print('wrote icon.png and icon.ico')
