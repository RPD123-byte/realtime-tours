import json, numpy as np, soundfile as sf, os, sys
sys.argv=[""]; exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"exp.py")).read().split("OUT=")[0])
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"audio2"); os.makedirs(OUT,exist_ok=True)
def contour(a, ms=30):
    n=int(ms/1000*SR); return [f0(a[i:i+n]) for i in range(0,len(a)-n,n)]
def stats(c):
    v=[x for x in c if x]; return (round(float(np.median(v)),0), round(float(np.percentile(v,90)-np.percentile(v,10)),0)) if v else (None,None)
def span(toks, words_from, words_to):
    s=[t for t in toks if t[0].strip(",.").lower()==words_from][0][1]; e=[t for t in toks if t[0].strip(",.").lower()==words_to][-1][2]; return s,e
def gain_to(a, ref_db):
    return a*10**((ref_db-rms_db(a))/20)
CASES=[("Look for the Clock Tower","before the harbour opens up."),("Merchants set their watches by the Clock Tower","every single morning before trading began."),("The ferry used to leave from the old pier","until the new terminal opened in 1998.")]
CUES=["ahead of you","ahead to your right","to your right","behind you to the right","behind you","behind you to the left","to your left","ahead to your left","about 60 metres behind you"]
rows=[]
for speed in [1.0,1.25,1.5]:
  bank={}
  for cue in CUES:
    a,t=synth(f"It stands, {cue}, as you can see.",speed)
    c=[x for x in t if x[0]==","]
    first=[x for x in t if x[1]>=c[0][2]-1e-3 and x[0]!=","][0]; last=[x for x in t if x[2]<=c[1][1]+1e-3][-1]
    pre=first[1]-c[0][0+1] if False else first[1]-[x for x in t if x[2]<=c[0][1]+1e-3][-1][2]
    post=[x for x in t if x[1]>=c[1][2]-1e-3 and x[0]!=","][0][1]-last[2]
    seg=a[int((first[1]-0.02)*SR):int((last[2]+0.03)*SR)]
    bank[cue]=dict(audio=seg, pre=pre, post=post, ms=round(len(seg)/SR*1000))
  for ci,(lead,cont) in enumerate(CASES):
    plain,pt=synth(f"{lead}, {cont}",speed)
    comma=[x for x in pt if x[0]==","][0]
    lead_end=[x for x in pt if x[2]<=comma[1]+1e-3][-1][2]; nxt=[x for x in pt if x[1]>comma[2]-1e-3 and x[0]!=","][0][1]
    L=plain[:int((lead_end+0.03)*SR)]; C=plain[int((nxt-0.02)*SR):]
    body_db=rms_db(np.concatenate([L,C]))
    for cue in CUES:
      full,ft=synth(f"{lead}, {cue}, {cont}",speed)
      w=cue.replace("about 60 metres","about 60 metres").split()
      cw=[x for x in ft if x[0].strip(",.").lower()==w[0].lower()]
      cstart=[x for x in ft if x[0].strip(",.").lower()==w[0].lower() and x[1]>lead_end*0.5][0]
      cend=[x for x in ft if x[0].strip(",.").lower()==w[-1].lower() and x[1]>=cstart[1]][0]
      fpre=cstart[1]-[x for x in ft if x[2]<=cstart[1]+1e-3 and x[0]!=","][-2 if False else -1][2] if False else None
      before=[x for x in ft if x[2]<=cstart[1]-1e-3 and x[0] not in (",",)][-1][2]; after=[x for x in ft if x[1]>=cend[2]+1e-3 and x[0] not in (",",)][0][1]
      ref_cue=full[int(cstart[1]*SR):int(cend[2]*SR)]
      b=bank[cue]; clip=gain_to(b["audio"], body_db)
      sil=lambda s: np.zeros(int(max(0,s)*SR))
      ins=np.concatenate([L, sil(b["pre"]), clip, sil(b["post"]), C])
      tag=f"s{ci+1}-{cue.replace(' ','_')}-x{speed}"
      sf.write(f"{OUT}/{tag}-full.wav",full,SR); sf.write(f"{OUT}/{tag}-insert.wav",ins,SR)
      rows.append(dict(tag=tag, ref_pause_ms=[round((cstart[1]-before)*1000),round((after-cend[2])*1000)], ins_pause_ms=[round(b["pre"]*1000+20),round(b["post"]*1000+50)],
        ref_cue_f0=stats(contour(ref_cue)), clip_f0=stats(contour(b["audio"])), ref_cue_ms=round(len(ref_cue)/SR*1000), clip_ms=b["ms"],
        dB=dict(body=round(body_db,1), clip_raw=round(rms_db(b["audio"]),1), ref_cue=round(rms_db(ref_cue),1)), len_s=[round(len(full)/SR,2),round(len(ins)/SR,2)]))
json.dump(rows,open(f"{OUT}/report.json","w"),indent=0,default=float)
print("done",len(rows))
