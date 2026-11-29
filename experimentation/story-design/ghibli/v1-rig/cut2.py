"""Cut rp1.png (the V1 boy in a neutral side pose) into puppet pieces.
Limbs are traced along the drawn outline: flood fill from seeds inside each part,
with the dark ink lines as walls and a box as the outer bound. Coordinates are rp1 pixels."""
import json, os, numpy as np, cv2
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

im = np.array(Image.open('rp1.png').convert('RGB')); H, W, _ = im.shape
g = im.min(axis=2); lum = im.mean(axis=2)

# figure alpha from the white background
bgc = (g > 232).astype(np.uint8); ff = bgc.copy(); mk = np.zeros((H + 2, W + 2), np.uint8)
for x in range(0, W, 16):
    for y in (0, H - 1):
        if ff[y, x] == 1: cv2.floodFill(ff, mk, (x, y), 2)
for y in range(0, H, 16):
    for x in (0, W - 1):
        if ff[y, x] == 1: cv2.floodFill(ff, mk, (x, y), 2)
fig = ff != 2
alpha = fig.astype(np.float32)
edge = (cv2.dilate(fig.astype(np.uint8), np.ones((3, 3))) > 0) & ~fig
alpha[edge] = np.clip((255 - g[edge].astype(np.float32)) / 45.0, 0, 1)

def poly(pts):
    m = Image.new('L', (W, H), 0); ImageDraw.Draw(m).polygon([tuple(p) for p in pts], fill=255); return np.array(m) > 0
def box(x0, y0, x1, y1): return poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])

ink = lum < 88
def traced(bound, seeds, grow=3, thr=88):
    free = (~(lum < thr) & bound & fig).astype(np.uint8)
    lab, _ = ndi.label(free)
    keep = np.zeros_like(free, bool)
    for sx, sy in seeds:
        l = lab[sy, sx]
        if l == 0: print('seed on ink', sx, sy); continue
        keep |= lab == l
    keep = ndi.binary_fill_holes(keep)
    keep = cv2.dilate(keep.astype(np.uint8), np.ones((2 * grow + 1, 2 * grow + 1), np.uint8)) > 0
    return keep & bound & (alpha > 0.02)

C = json.load(open('cuts2.json'))
M = {}
for k, s in C['traced'].items():
    b = box(*s['box']) if 'box' in s else poly(s['poly'])
    M[k] = traced(b, s['seeds'], s.get('grow', 3), s.get('thr', 88))
M['head'] = poly(C['head'])
M['torso'] = poly(C['torso'])
red = ((im[..., 0].astype(int) - im[..., 1].astype(int)) > 60) & (im[..., 0] > 110)
M['scarf'] = poly(C['scarf']) & (cv2.dilate(red.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & fig
# the scarf piece's ink: grab the outline that borders the red
cream = (im.min(axis=2) > 140) & ~red
M['scarf'] = cv2.dilate(M['scarf'].astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & poly(C['scarf']) & (alpha > 0.02) & (red | (lum < 120))

def med(x0, y0, x1, y1): return np.median(im[y0:y1, x0:x1].reshape(-1, 3), axis=0).astype(np.uint8)

out = {}; os.makedirs('parts', exist_ok=True)
def save(name, rgb, a, pivot):
    ys, xs = np.where(a > 0.02); x0, x1, y0, y1 = xs.min() - 2, xs.max() + 3, ys.min() - 2, ys.max() + 3
    rgba = np.dstack([rgb, (np.clip(a, 0, 1) * 255).astype(np.uint8)])[y0:y1, x0:x1]
    Image.fromarray(rgba, 'RGBA').save(f'parts/{name}.png')
    out[name] = {'x': int(x0), 'y': int(y0), 'w': int(x1 - x0), 'h': int(y1 - y0), 'pivot': pivot}

def stretch(rgb, a, m, frm, to, x0, x1):
    rr, ra = rgb[frm, x0:x1].copy(), (a * m)[frm, x0:x1].copy()
    for y in range(to, frm): rgb[y, x0:x1] = rr; a[y, x0:x1] = ra; m[y, x0:x1] = ra > 0.02
pv = C['pivots']

# --- torso: the arm comes off. What was under it comes from tf1.png, an edit of the same
# drawing with the arm removed, warped back onto rp1 (SIFT affine) and blended in only
# around where the arm was, so the rest of the torso stays the original pixels.
arm = M['upperArm'] | M['foreArm']
tf = np.array(Image.open('tf1.png').convert('RGB')); TM = np.load('tf1-M.npy')
tfw = cv2.warpAffine(tf, TM, (W, H), flags=cv2.INTER_CUBIC, borderValue=(255, 255, 255))
tg = tfw.min(axis=2); tff = (tg > 232).astype(np.uint8); mk2 = np.zeros((H + 2, W + 2), np.uint8)
for x in range(0, W, 16):
    for y in (0, H - 1):
        if tff[y, x] == 1: cv2.floodFill(tff, mk2, (x, y), 2)
for y in range(0, H, 16):
    for x in (0, W - 1):
        if tff[y, x] == 1: cv2.floodFill(tff, mk2, (x, y), 2)
tfig = tff != 2
talpha = tfig.astype(np.float32)
tedge = (cv2.dilate(tfig.astype(np.uint8), np.ones((3, 3))) > 0) & ~tfig
talpha[tedge] = np.clip((255 - tg[tedge].astype(np.float32)) / 45.0, 0, 1)
T = M['torso']
hole = cv2.dilate(arm.astype(np.uint8), np.ones((51, 51), np.uint8)).astype(np.float32)
w = cv2.GaussianBlur(hole, (0, 0), 9) * hole            # 1 deep inside, fades to 0 at the edge
w = np.maximum(w, arm.astype(np.float32))[..., None]
rgb = (tfw * w + im * (1 - w)).astype(np.uint8)
a = talpha * w[..., 0] + alpha * (1 - w[..., 0])
save('torso', rgb, a * T, pv['torso'])

# --- head with a hidden neck stub (it sits under the torso)
rgb = im.copy(); a = alpha * M['head']; m = M['head'].copy()
yy = np.arange(H)[:, None] * np.ones((1, W), int)
hair = (im[..., 0].astype(int) - im[..., 2].astype(int) > 40) & (im.max(axis=2) < 200)
skin = (np.abs(im.astype(int) - np.array(C['colors']['skin'])).sum(axis=2) < 70)
low = (yy > 600)
a[low & ~(hair | skin) & ~poly(C['neckStub'])] = 0
xx = np.arange(W)[None, :] * np.ones((H, 1), int)
a[(yy > 612) & (xx < 652) & ~poly(C['neckStub'])] = 0
st = poly(C['neckStub']); rgb[st] = C['colors']['skin']; a[st] = 1.0
save('head', rgb, a, pv['head'])

save('scarf', im.copy(), alpha * M['scarf'], pv['scarf'])

for k, s in C['traced'].items():
    rgb = im.copy(); m = M[k].copy(); a = alpha.copy()
    if 'stretch' in s:
        f = s['stretch']; stretch(rgb, a, m, f['from'], f['to'], f['x0'], f['x1'])
    save(k, rgb, a * m, pv[k])

json.dump({'canvas': [W, H], 'parts': out}, open('parts/parts.json', 'w'), indent=1)
print({k: (v['w'], v['h']) for k, v in out.items()})

# rounded knee end on the thigh, so the cut never shows when the knee bends
t = out['thigh']; th = np.array(Image.open('parts/thigh.png')).astype(np.float32)
hh, ww = th.shape[:2]; yy2, xx2 = np.mgrid[0:hh, 0:ww]
kx, ky = pv['shin'][0] - t['x'], pv['shin'][1] - t['y']
cap = cv2.GaussianBlur(((yy2 <= ky) | (np.hypot(xx2 - kx, yy2 - ky) <= 78)).astype(np.float32), (0, 0), 1.2)
th[..., 3] *= cap
Image.fromarray(th.clip(0, 255).astype(np.uint8)).save('parts/thigh.png')
