"""Give the near shorts leg its own piece, so it lifts with his thigh.
torso.png -> torsoD.png: the drawing, with the near shorts leg below the pocket shaded darker. That darker
             cloth only shows when the near shorts leg swings away, and reads as the back of the shorts.
          -> shortsN.png: the near shorts leg. It is drawn in front of the torso and fades out at the top,
             so at rest the pieces stack back into exactly the drawing. Run after cut2.py."""
import json, numpy as np, cv2
from PIL import Image
P = json.load(open('parts/parts.json')); t = P['parts']['torso']
for k in ('torsoU', 'shortsF'): P['parts'].pop(k, None)
T = np.array(Image.open('parts/torso.png')).astype(np.float32)
h, w = T.shape[:2]; X0, Y0 = t['x'], t['y']
def poly(pts):
    m = np.zeros((h, w), np.uint8); cv2.fillPoly(m, [np.array([[x - X0, y - Y0] for x, y in pts], np.int32)], 1); return m.astype(np.float32)
RIGHT = [(812, 1150), (806, 1250), (797, 1330), (793, 1460)]
near = cv2.GaussianBlur(poly([(430, 1150)] + RIGHT + [(430, 1460)]), (0, 0), 0.8)
yy = np.arange(h)[:, None] + Y0
top = np.clip((yy - 1178) / 60, 0, 1) * np.ones((1, w))          # shorts leg fades in from 1178 to 1238
dark = np.clip((yy - 1290) / 30, 0, 1) * np.ones((1, w)) * near  # the cloth it uncovers is shaded
def save(name, rgba):
    ys, xs = np.where(rgba[..., 3] > 3); x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    Image.fromarray(rgba[y0:y1, x0:x1].clip(0, 255).astype(np.uint8)).save(f'parts/{name}.png')
    P['parts'][name] = {'x': int(X0 + x0), 'y': int(Y0 + y0), 'w': int(x1 - x0), 'h': int(y1 - y0)}
D = T.copy(); D[..., :3] *= (1 - 0.24 * dark)[..., None] * np.array([1.0, 0.97, 0.93]) ** dark[..., None]
save('torsoD', D)
N = T.copy(); N[..., 3] *= near * top
save('shortsN', N)
json.dump(P, open('parts/parts.json', 'w'), indent=1)
print({k: P['parts'][k] for k in ('torsoD', 'shortsN')})
