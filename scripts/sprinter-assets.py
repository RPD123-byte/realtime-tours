"""Bakes the Sprinter's cut-out pieces for the app (app/assets/sprinter/).

The source is the rig made from his own drawing: experimentation/story-design/ghibli/v1-rig/parts/*.png, the full-size
cuts (rp1 pixels) that boy.js shows. Nothing is redrawn. Native image views can't run the SVG filters boy.js uses, so
what those filters do is baked here instead:
  - the far limbs and far crank/pedal get boy.js's feColorMatrix (the "-far" copies),
  - the eye glow (radial gradient) and the light streaks (gradient + Gaussian blur) become small images.
Each piece is resized to about 0.16 px per rig unit as it's drawn (rig units: rp1 pixels; he stands 1780 units tall), so a
60 pt figure on a 3x screen is drawn slightly larger than its pixels: crisp, no minification shimmer.

Run from the repo root:  python3 scripts/sprinter-assets.py
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SRC = 'experimentation/story-design/ghibli/v1-rig/parts'
OUT = 'app/assets/sprinter'
D = 0.16  # px per rig unit

# piece -> (box w, box h) in its own sheet units (boy.js B), and the scale its group draws it at
BOX = {
    'torsoD': (438, 822, 1), 'shortsN': (320, 256, 1), 'head': (606, 634, 1), 'scarf': (183, 245, 1),
    'upperArm': (241, 393, 1), 'foreArm': (134, 333, 1), 'thigh': (179, 300, 1), 'shin': (185, 271, 1), 'boot': (342, 258, 1),
    'helmet': (920, 520, 0.72), 'helmetStrap': (270, 470, 0.72),
    'canteen': (350, 565, 0.5), 'binoculars': (525, 510, 0.42), 'compass': (340, 490, 0.27),
    'dust1': (405, 435, 1.3), 'dust2': (235, 215, 1.3), 'dust3': (120, 100, 1.3),
    'bikeFrame': (1680, 1140, 0.8), 'crank': (150, 190, 0.8), 'pedal': (177, 82, 0.8), 'wheel': (740, 740, 0.8),
}
HEADS = ['head-pin', 'head-yell', 'head-blink', 'head-happy', 'head-sulk']
FAR = ['upperArm', 'foreArm', 'thigh', 'shin', 'boot', 'crank', 'pedal']


def far(im: Image.Image) -> Image.Image:
    """boy.js's far-side filter: feColorMatrix 0.72/0.68/0.70 with a small lift, alpha untouched."""
    a = np.asarray(im.convert('RGBA')).astype(np.float32)
    a[..., 0] = a[..., 0] * 0.72 + 0.02 * 255
    a[..., 1] = a[..., 1] * 0.68 + 0.01 * 255
    a[..., 2] = a[..., 2] * 0.70 + 0.02 * 255
    return Image.fromarray(a.clip(0, 255).astype(np.uint8), 'RGBA')


def save(name: str, src: str, w: float, h: float, s: float, fx=None):
    im = Image.open(f'{SRC}/{src}.png').convert('RGBA')
    if fx: im = fx(im)
    size = (max(2, round(w * s * D)), max(2, round(h * s * D)))
    im.resize(size, Image.LANCZOS).save(f'{OUT}/{name}.png', optimize=True)


def glow():
    """The radial gradient behind a manic eye: clear to r .38, orange at .55 (55%), gone at the rim."""
    n = 96; y, x = np.mgrid[0:n, 0:n]; r = np.hypot(x - (n - 1) / 2, y - (n - 1) / 2) / (n / 2)
    stops = [(0.38, (255, 138, 74, 0)), (0.55, (255, 122, 58, 0.55)), (1.0, (255, 74, 32, 0))]
    out = np.zeros((n, n, 4), np.float32)
    for (r0, c0), (r1, c1) in zip(stops, stops[1:]):
        m = (r >= r0) & (r <= r1); t = ((r - r0) / (r1 - r0))[m]
        for k in range(4): out[..., k][m] = c0[k] + (c1[k] - c0[k]) * t
    out[..., 3] *= 255
    Image.fromarray(out.clip(0, 255).astype(np.uint8), 'RGBA').save(f'{OUT}/eyeGlow.png', optimize=True)


def streak(name: str, blur: float):
    """A light streak: a long taper, bright at the eye (right) fading out to the left, with boy.js's gradient.
    Drawn 640 units long by 64 high (the taper fills the middle 34); `blur` in rig units (stdDeviation 10)."""
    W, H, S = 640, 64, 2  # S: px per unit while drawing
    grad = [(0, (255, 226, 176, 1)), (0.12, (255, 122, 58, 0.95)), (0.65, (255, 83, 38, 0.55)), (1, (255, 74, 32, 0))]
    im = Image.new('RGBA', (W * S, H * S), (0, 0, 0, 0))
    col = np.zeros((W * S, 4), np.float32)
    u = 1 - np.arange(W * S) / (W * S - 1)  # 0 at the right (eye), 1 at the left tip
    for (a, ca), (b, cb) in zip(grad, grad[1:]):
        m = (u >= a) & (u <= b); t = (u[m] - a) / (b - a)
        for k in range(4): col[m, k] = ca[k] + (cb[k] - ca[k]) * t
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).polygon([(W * S, (H / 2 - 17) * S), (0, (H / 2 - 2) * S), (0, (H / 2 + 2) * S), (W * S, (H / 2 + 17) * S)], fill=255)
    fill = np.zeros((H * S, W * S, 4), np.float32); fill[:] = col[None, :, :]
    fill[..., 3] = fill[..., 3] * 255 * (np.asarray(mask, np.float32) / 255)
    im = Image.fromarray(fill.clip(0, 255).astype(np.uint8), 'RGBA')
    if blur: im = im.filter(ImageFilter.GaussianBlur(blur * S))
    im.resize((160, 16), Image.LANCZOS).save(f'{OUT}/{name}.png', optimize=True)


os.makedirs(OUT, exist_ok=True)
for n, (w, h, s) in BOX.items(): save(n, n, w, h, s)
for n in HEADS: save(n, n, *BOX['head'])
for n in FAR: save(n + '-far', n, *BOX[n], fx=far)
glow(); streak('streakGlow', 10); streak('streakCore', 0)
total = sum(os.path.getsize(f'{OUT}/{f}') for f in os.listdir(OUT))
print(len(os.listdir(OUT)), 'files,', total // 1024, 'KB')
