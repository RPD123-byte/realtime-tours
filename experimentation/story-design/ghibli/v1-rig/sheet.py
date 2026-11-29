import json
from PIL import Image
P=json.load(open('parts/parts.json'))['parts']
names=list(P); W=sum(P[n]['w'] for n in names)+20*len(names); H=max(P[n]['h'] for n in names)+20
bg=Image.new('RGB',(W,H),(120,170,120)); x=10
for n in names:
    im=Image.open(f'parts/{n}.png'); bg.paste(im,(x,10),im); x+=P[n]['w']+20
bg.thumbnail((2400,1000)); bg.save('parts-sheet.png'); print(bg.size)
