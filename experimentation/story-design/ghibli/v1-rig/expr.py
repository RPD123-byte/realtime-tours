"""Expression heads: the aligned edits (al-*.png, in the head-calm crop frame at rp1 offset 290,40)
are blended onto the calm head only over the face, so the hair never pops when he changes face.
Blink takes just the eye. Output parts/head-<name>.png, same box as parts/head.png."""
import json, numpy as np, cv2
from PIL import Image
P = json.load(open('parts/parts.json')); hb = P['parts']['head']
base = np.array(Image.open('parts/head.png').convert('RGBA')).astype(np.float32)
calm = np.array(Image.open('head-calm.png').convert('RGB')).astype(np.float32)
OX, OY = 290, 40
def region(kind):
    m = np.zeros((680, 680), np.float32)
    if kind == 'eye': cv2.ellipse(m, (528, 330), (62, 78), 0, 0, 360, 1, -1); f = 9
    else:
        cv2.rectangle(m, (450, 170), (680, 548), 1, -1); cv2.ellipse(m, (450, 400), (70, 220), 0, 0, 360, 1, -1); m[548:] = 0; f = 12
    return cv2.GaussianBlur(m, (0, 0), f)
for n, kind in [('pin', 'face'), ('yell', 'face'), ('blink', 'eye'), ('happy', 'face'), ('sulk', 'face')]:
    ex = np.array(Image.open(f'al-{n}.png').convert('RGB')).astype(np.float32)
    w = region(kind)[..., None]
    # face colour of the edit nudged to the calm head's (small global tint drift)
    out = base.copy()
    x0, y0 = OX - hb['x'], OY - hb['y']
    ys, xs = slice(max(y0, 0), min(y0 + 680, hb['h'])), slice(max(x0, 0), min(x0 + 680, hb['w']))
    cy, cx = slice(ys.start - y0, ys.stop - y0), slice(xs.start - x0, xs.stop - x0)
    ww = w[cy, cx]
    out[ys, xs, :3] = ex[cy, cx] * ww + out[ys, xs, :3] * (1 - ww)
    # silhouette: where the edit has figure and the base had none (e.g. the grin jaw), add alpha
    bgc = (ex.min(axis=2) > 232).astype(np.uint8); mk = np.zeros((682, 682), np.uint8)
    for p in [(0, 0), (679, 0), (679, 300), (679, 679), (0, 679)]:
        if bgc[p[1], p[0]] == 1: cv2.floodFill(bgc, mk, p, 2)
    exfig = (bgc != 2).astype(np.float32)[cy, cx]
    out[ys, xs, 3] = np.maximum(out[ys, xs, 3], 255 * exfig * ww[..., 0] * (ww[..., 0] > 0.5))
    # and where the edit is background inside the face region, drop alpha
    out[ys, xs, 3] = np.where((ww[..., 0] > 0.5) & (exfig == 0), 0, out[ys, xs, 3])
    Image.fromarray(out.clip(0, 255).astype(np.uint8), 'RGBA').save(f'parts/head-{n}.png')
print('ok')
