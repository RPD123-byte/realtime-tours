import json, numpy as np, soundfile as sf, os, time
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"exp3.py")).read().split("OUT=os.path.join")[0])
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"audio4"); os.makedirs(OUT,exist_ok=True)
SENTS=["Look for the Clock Tower before the harbour opens up.","Merchants set their watches by the Clock Tower every single morning before trading began.","The ferry used to leave from the old pier until the new terminal opened in 1998."]
NEXT="Its bell was cast in Rotterdam."
CUES=["That's ahead of you.","That's ahead, to your right.","That's to your right.","That's behind you, to the right.","That's behind you.","That's behind you, to the left.","That's to your left.","That's ahead, to your left.","That's about 60 metres behind you."]
def tail_sil(a): v=voiced(a); i=np.where(v)[0]; return (len(v)-1-i[-1])*10 if len(i) else 0
def head_sil(a): v=voiced(a); i=np.where(v)[0]; return i[0]*10 if len(i) else 0
rows=[]; bank_cost=[]
for speed in [1.0,1.25,1.5]:
  t0=time.time(); bank={c:synth(c,speed)[0] for c in CUES}; bank_cost.append((speed, round(time.time()-t0,2), round(sum(len(b) for b in bank.values())/SR,2)))
  nxt=synth(NEXT,speed)[0]
  for si,s in enumerate(SENTS):
    body=synth(s,speed)[0]
    for c in CUES:
      ref,_=synth(f"{s} {c} {NEXT}",speed)           # one call: Kokoro's own sentence joins
      app=np.concatenate([body,bank[c],nxt])            # what the app does: separate sentences back to back
      tag=f"s{si+1}-{c.split(' ',1)[1].strip('.').replace(' ','_').replace(',','')}-x{speed}"
      sf.write(f"{OUT}/{tag}-onecall.wav",ref,SR); sf.write(f"{OUT}/{tag}-clip.wav",app,SR)
      rp=pauses(ref,min_ms=150); ap=pauses(app,min_ms=150)
      rows.append(dict(tag=tag, ref_pauses=[p[1] for p in rp], clip_pauses=[p[1] for p in ap], join_gaps=[tail_sil(body)+head_sil(bank[c]), tail_sil(bank[c])+head_sil(nxt)],
        dB=[round(rms_db(body),1),round(rms_db(bank[c]),1),round(rms_db(nxt),1)], len=[round(len(ref)/SR,2),round(len(app)/SR,2)]))
json.dump(dict(rows=rows,bank_cost=bank_cost),open(f"{OUT}/report.json","w"),indent=0,default=float); print("done", bank_cost)
