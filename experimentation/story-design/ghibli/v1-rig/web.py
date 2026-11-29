"""Half-size webp copies of every piece for the page, plus rig.json with all boxes in source units."""
import json, os
from PIL import Image
os.makedirs('web', exist_ok=True)
P = json.load(open('parts/parts.json'))['parts']; Q = json.load(open('parts/props.json'))
names = list(P) + ['head-pin', 'head-yell', 'head-blink', 'head-happy', 'head-sulk'] + [k for k in Q if not k.startswith('_')]
for n in names:
    im = Image.open(f'parts/{n}.png'); w, h = im.size
    im.resize((max(1, w // 2), max(1, h // 2)), Image.LANCZOS).save(f'web/{n}.webp', quality=90, method=6)
json.dump({'body': P, 'props': Q}, open('web/rig.json', 'w'))
print(sum(os.path.getsize('web/' + f) for f in os.listdir('web')) // 1024, 'KB')
