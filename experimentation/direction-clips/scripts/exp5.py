import json, numpy as np, soundfile as sf, os
import sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from klib import *
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"audio5"); os.makedirs(OUT,exist_ok=True)
SENTS=["Look for the Clock Tower before the harbour opens up.","Merchants set their watches by the Clock Tower every single morning before trading began.","The ferry used to leave from the old pier until the new terminal opened in 1998."]
NEXT="Its bell was cast in Rotterdam."
CUES=["That's ahead of you.","That's ahead, to your right.","That's to your right.","That's behind you, to the right.","That's behind you.","That's behind you, to the left.","That's to your left.","That's ahead, to your left.","That's about 60 metres behind you."]
def edges(a, thr=-50):
    v=voiced(a,thr); i=np.where(v)[0]; return i[0]*240, (i[-1]+1)*240
def tighten(a, lead_ms=30, tail_ms=None):
    s,e=edges(a); a=a[max(0,s-int(lead_ms/1000*SR)):]
    return a
def join(parts, pause_s):
    out=[]
    for k,p in enumerate(parts):
        s,e=edges(p); seg=p[max(0,s-int(0.03*SR)):min(len(p),e+int(0.03*SR))]
        n=int(0.006*SR); seg=seg.copy(); seg[:n]*=np.linspace(0,1,n); seg[-n:]*=np.linspace(1,0,n)
        out.append(seg)
        if k<len(parts)-1: out.append(np.zeros(int(max(0,pause_s-0.06)*SR)))
    return np.concatenate(out)
rows=[]
for speed in [1.0,1.25,1.5]:
  bank={c:synth(c,speed)[0] for c in CUES}; nxt=synth(NEXT,speed)[0]
  for si,s in enumerate(SENTS):
    body=synth(s,speed)[0]
    for c in CUES:
      ref,_=synth(f"{s} {c} {NEXT}",speed)
      rp=[p[1] for p in pauses(ref,thr_db=-50,min_ms=150)]
      target=(np.median(rp)/1000) if rp else 0.45
      app=join([body,bank[c],nxt], target)   # in the app the target pause comes from a per-speed table, below
      tag=f"s{si+1}-{c.split(' ',1)[1].strip('.').replace(' ','_').replace(',','')}-x{speed}"
      sf.write(f"{OUT}/{tag}-onecall.wav",ref,SR); sf.write(f"{OUT}/{tag}-clip.wav",app,SR)
      ap=[p[1] for p in pauses(app,thr_db=-50,min_ms=150)]
      rows.append(dict(tag=tag,speed=speed,ref=rp,clip=ap))
json.dump(rows,open(f"{OUT}/report.json","w"),indent=0,default=float)
import statistics as St
for sp in [1.0,1.25,1.5]:
  r=[x for x in rows if x['speed']==sp]; refp=[p for x in r for p in x['ref']]; d=[abs(a-b) for x in r for a,b in zip(x['ref'],x['clip'])]
  print(sp,'kokoro one-call sentence pause ms median',St.median(refp),'range',min(refp),max(refp),'| |clip-ref| median',St.median(d),'max',max(d))
