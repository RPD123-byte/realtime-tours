"""Cut the props: helmet + strap (bk1), canteen, binoculars, compass, dust puffs (pr1),
bike frame, wheel, crank arm and pedal (bp1). Output parts/<name>.png and parts/props.json
(each piece: its box in its source sheet, pivot in the same sheet coords)."""
import numpy as np, cv2, json
from PIL import Image

def load(path):
    im = np.array(Image.open(path).convert('RGB')); H, W, _ = im.shape; g = im.min(axis=2)
    ff = (g > 232).astype(np.uint8); mk = np.zeros((H + 2, W + 2), np.uint8)
    for x in range(0, W, 16):
        for y in (0, H - 1):
            if ff[y, x] == 1: cv2.floodFill(ff, mk, (x, y), 2)
    for y in range(0, H, 16):
        for x in (0, W - 1):
            if ff[y, x] == 1: cv2.floodFill(ff, mk, (x, y), 2)
    fig = ff != 2
    a = fig.astype(np.float32)
    e = (cv2.dilate(fig.astype(np.uint8), np.ones((3, 3))) > 0) & ~fig
    a[e] = np.clip((255 - g[e].astype(np.float32)) / 45.0, 0, 1)
    # white "sticker halo" and enclosed white (between spokes): transparent
    a[(g > 236)] = 0
    return im, a

out = {}
def save(name, src, im, a, x0, y0, x1, y1, pivot, mask=None):
    aa = a if mask is None else a * mask
    rgba = np.dstack([im, (np.clip(aa, 0, 1) * 255).astype(np.uint8)])[y0:y1, x0:x1]
    Image.fromarray(rgba, 'RGBA').save(f'parts/{name}.png')
    out[name] = {'src': src, 'x': x0, 'y': y0, 'w': x1 - x0, 'h': y1 - y0, 'pivot': pivot}

def polym(shape, pts):
    m = np.zeros(shape, np.uint8); cv2.fillPoly(m, [np.array(pts, np.int32)], 1); return m.astype(np.float32)

# helmet
im, a = load('bk1.png'); H, W = a.shape
strap = polym((H, W), [[2185, 615], [2275, 615], [2275, 880], [2235, 1000], [2190, 1240], [2030, 1240], [2040, 1150], [2150, 980], [2185, 880]])
strap[:786] = 0
save('helmet', 'bk1', im, a, 1700, 280, 2620, 800, [2160, 700], 1 - strap)
save('helmetStrap', 'bk1', im, a, 2020, 770, 2290, 1240, [2225, 786], strap)

# small props + dust
im, a = load('pr1.png')
save('canteen', 'pr1', im, a, 150, 310, 500, 875, [330, 345])
save('binoculars', 'pr1', im, a, 640, 365, 1165, 875, [900, 420])
save('compass', 'pr1', im, a, 1300, 355, 1640, 845, [1470, 380])
save('dust1', 'pr1', im, a, 1740, 400, 2145, 835, [1940, 620])
save('dust2', 'pr1', im, a, 2180, 560, 2415, 775, [2300, 670])
save('dust3', 'pr1', im, a, 2455, 645, 2575, 745, [2515, 695])

# bike: the kid's bike from the model sheet (kb1.png)
im, a = load('kb1.png'); H, W = a.shape
C = (924, 1058)
arm = polym((H, W), [[893, 1080], [950, 1060], [1036, 1184], [1036, 1197], [972, 1197]])
pedal = polym((H, W), [[962, 1186], [1136, 1186], [1136, 1266], [962, 1266]])
yy, xx = np.mgrid[0:H, 0:W]; r = np.hypot(xx - C[0], yy - C[1])
hole = cv2.dilate(((arm > 0) | (pedal > 0)).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
M = cv2.getRotationMatrix2D(C, -60, 1.0)
rot = cv2.warpAffine(im, M, (W, H), flags=cv2.INTER_CUBIC)
rota = cv2.warpAffine(a, M, (W, H))
fill = hole & (r < 150)
fim = im.copy(); fa = a.copy()
fim[fill] = rot[fill]; fa[fill] = rota[fill]
fa[hole & (r >= 150)] = 0
M2 = cv2.getRotationMatrix2D(C, 180, 1.0)
rot2 = cv2.warpAffine(im, M2, (W, H), flags=cv2.INTER_CUBIC)
inner = hole & (r < 76)
fim[inner] = rot2[inner]
frame_mask = np.ones((H, W), np.float32); frame_mask[:, 1800:] = 0
save('bikeFrame', 'kb1', fim, fa, 60, 160, 1700, 1290, list(C), frame_mask)
save('crank', 'kb1', im, a, 880, 1030, 1045, 1205, list(C), arm)
save('pedal', 'kb1', im, a, 960, 1184, 1140, 1270, [1050, 1226], pedal)
wm = (np.hypot(xx - 2240, yy - 910) < 362).astype(np.float32)
save('wheel', 'kb1', im, a, 1870, 540, 2610, 1280, [2240, 910], wm)
out['_bike'] = {'rearHub': [380, 1068], 'frontHub': [1488, 1068], 'crank': list(C), 'axle': [1000, 1192], 'seat': [700, 540], 'gripN': [1180, 360], 'gripF': [1110, 250], 'wheelR': 352}
json.dump(out, open('parts/props.json', 'w'), indent=1)
print({k: (v['w'], v['h']) for k, v in out.items() if 'w' in v})
