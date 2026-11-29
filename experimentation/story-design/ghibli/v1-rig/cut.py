"""Cut the rig pose (rp1.png) into puppet pieces with alpha.
Coordinates are rp1 pixels. Each piece keeps its position on the full canvas,
then gets cropped; the crop offset + pivot go to parts.json for the rig."""
import json, numpy as np, cv2
from PIL import Image, ImageDraw

SRC = 'rp1.png'
im = np.array(Image.open(SRC).convert('RGB'))
H, W, _ = im.shape

# ---- figure alpha: flood the near-white background from the border ----
g = im.min(axis=2)
bgcand = (g > 232).astype(np.uint8)
ff = bgcand.copy(); mask = np.zeros((H + 2, W + 2), np.uint8)
for x in range(0, W, 20):
    for y in (0, H - 1):
        if ff[y, x]: cv2.floodFill(ff, mask, (x, y), 2)
for y in range(0, H, 20):
    for x in (0, W - 1):
        if ff[y, x]: cv2.floodFill(ff, mask, (x, y), 2)
bg = ff == 2
fig = ~bg
# soft edge: pixels on the boundary get alpha from darkness
edge = cv2.dilate(fig.astype(np.uint8), np.ones((3, 3))) & bg.astype(np.uint8)
alpha = fig.astype(np.float32)
soft = np.clip((255 - g.astype(np.float32)) / 40.0, 0, 1)
alpha = np.where(edge > 0, soft, alpha)
alpha = cv2.GaussianBlur(alpha, (3, 3), 0) * (cv2.dilate(fig.astype(np.uint8), np.ones((3, 3))) > 0)

def poly(pts):
    m = Image.new('L', (W, H), 0); ImageDraw.Draw(m).polygon([tuple(p) for p in pts], fill=255)
    return np.array(m) > 0
def disc(c, r):
    m = Image.new('L', (W, H), 0); ImageDraw.Draw(m).ellipse([c[0] - r, c[1] - r, c[0] + r, c[1] + r], fill=255)
    return np.array(m) > 0

P = json.load(open('cuts.json'))  # polygons + pivots, edited by hand

def piece_mask(spec):
    m = np.zeros((H, W), bool)
    for p in spec.get('add', []): m |= poly(p)
    for d in spec.get('discs', []): m |= disc(d[0], d[1])
    for p in spec.get('sub', []): m &= ~poly(p)
    return m

masks = {k: piece_mask(v) for k, v in P['pieces'].items()}

out = {}
rgb = im.copy()

# torso: remove the arm and inpaint what was under it
arm_area = masks['upperArm'] | masks['foreArm']
torso_rgb = rgb.copy()
hole = (arm_area & masks['torso']).astype(np.uint8) * 255
hole = cv2.dilate(hole, np.ones((5, 5), np.uint8))
torso_rgb = cv2.inpaint(torso_rgb, hole, 9, cv2.INPAINT_TELEA)
# the arm also covered part of the figure outline: re-add torso alpha under the arm
torso_alpha = alpha.copy()

def stretch_up(arr_rgb, arr_a, m, top_y, to_y, x0, x1):
    """Extend a limb above its cut by repeating its top row (keeps the side outlines)."""
    row_rgb = arr_rgb[top_y, x0:x1].copy(); row_a = arr_a[top_y, x0:x1].copy()
    for y in range(to_y, top_y):
        arr_rgb[y, x0:x1] = row_rgb; arr_a[y, x0:x1] = np.maximum(arr_a[y, x0:x1], row_a)
        m[y, x0:x1] |= row_a > 0.5
    return arr_rgb, arr_a, m

def save(name, rgbarr, a, m, pivot):
    a2 = (a * m).clip(0, 1)
    ys, xs = np.where(a2 > 0.02)
    if len(xs) == 0: print('empty', name); return
    x0, x1, y0, y1 = xs.min() - 2, xs.max() + 3, ys.min() - 2, ys.max() + 3
    x0, y0 = max(x0, 0), max(y0, 0)
    rgba = np.dstack([rgbarr, (a2 * 255).astype(np.uint8)])[y0:y1, x0:x1]
    Image.fromarray(rgba, 'RGBA').save(f'parts/{name}.png')
    out[name] = {'x': int(x0), 'y': int(y0), 'w': int(x1 - x0), 'h': int(y1 - y0), 'pivot': pivot}

import os; os.makedirs('parts', exist_ok=True)
pv = P['pivots']
for name, spec in P['pieces'].items():
    m = masks[name].copy(); r = rgb.copy(); a = alpha.copy()
    if name == 'torso':
        r = torso_rgb
        a = np.where(masks['torso'] & arm_area, 1.0, a)   # solid shirt where the arm was
    if name == 'scarf':
        red = (im[..., 0].astype(int) - im[..., 2].astype(int) > 60) & (im[..., 0] > 120)
        red = cv2.dilate(red.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
        m &= red
    st = spec.get('stretch')
    if st:
        r, a, m = stretch_up(r, a, m, st['from'], st['to'], st['x0'], st['x1'])
    fill = spec.get('fillSkin')
    if fill:  # paint a hidden stub (neck under the neckerchief)
        fm = poly(fill['poly']); r[fm] = fill['rgb']; a = np.where(fm, 1.0, a); m |= fm
    save(name, r, a, m, pv.get(name))

json.dump({'canvas': [W, H], 'parts': out, 'pivots': pv}, open('parts/parts.json', 'w'), indent=1)

# preview: colour each piece
prev = (im * 0.35 + 255 * 0.65).astype(np.uint8)
cols = [(230, 60, 60), (60, 160, 230), (60, 190, 90), (230, 160, 40), (170, 80, 220), (40, 200, 200), (240, 90, 170), (120, 120, 120), (200, 200, 40)]
for i, (k, m) in enumerate(masks.items()):
    if k == 'torso_keep': continue
    c = np.array(cols[i % len(cols)]); sel = m & fig
    prev[sel] = (prev[sel] * 0.45 + c * 0.55).astype(np.uint8)
pim = Image.fromarray(prev); d = ImageDraw.Draw(pim)
for k, p in pv.items(): d.ellipse([p[0] - 7, p[1] - 7, p[0] + 7, p[1] + 7], outline=(0, 0, 0), width=3)
pim.save('cut-preview.png')
print(json.dumps({k: (v['w'], v['h']) for k, v in out.items()}))
