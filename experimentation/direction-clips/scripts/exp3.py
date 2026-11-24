import json, numpy as np, soundfile as sf, os, sys, time
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"exp.py")).read().split("OUT=")[0])
def contour(a, ms=30):
    n=int(ms/1000*SR); return [f0(a[i:i+n]) for i in range(0,len(a)-n,n)]
def stats(c):
    v=[x for x in c if x]; return (round(float(np.median(v)),0), round(float(np.percentile(v,90)-np.percentile(v,10)),0)) if v else (None,None)
def gain_to(a, ref_db): return a*10**((ref_db-rms_db(a))/20)
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"audio3"); os.makedirs(OUT,exist_ok=True)
CASES=[("Look for the Clock Tower","before the harbour opens up."),("Merchants set their watches by the Clock Tower","every single morning before trading began."),("The ferry used to leave from the old pier","until the new terminal opened in 1998.")]
CUES=["ahead of you","to your right","behind you","behind you to the left","about 60 metres behind you"]
def words(toks): return [t for t in toks if t[0] not in (",",".")]
def cue_region(toks, cue, after_t=0.0):
    w=cue.split(); ws=words(toks)
    for i in range(len(ws)-len(w)+1):
        if ws[i][1]>=after_t and [x[0].lower() for x in ws[i:i+len(w)]]==[x.lower() for x in w]:
            prev=ws[i-1][2] if i else 0; nxt=ws[i+len(w)][1] if i+len(w)<len(ws) else None
            return ws[i][1], ws[i+len(w)-1][2], prev, nxt
rows=[]; timing=[]
for speed in [1.0,1.25,1.5]:
  for ci,(lead,cont) in enumerate(CASES):
    t0=time.time(); plain,pt=synth(f"{lead}, {cont}",speed); t_plain=time.time()-t0
    ws=words(pt); nl=len(lead.split())
    lead_end=ws[nl-1][2]; cont_start=ws[nl][1]
    L=plain[:int((lead_end+0.03)*SR)]; C=plain[int((cont_start-0.02)*SR):]
    body_db=rms_db(np.concatenate([L,C]))
    ctx_l=" ".join(lead.split()[-3:]); ctx_r=" ".join(cont.split()[:3])
    for cue in CUES:
      full,ft=synth(f"{lead}, {cue}, {cont}",speed)
      fs,fe,fp,fn=cue_region(ft,cue)
      t0=time.time(); ca,ct=synth(f"{ctx_l}, {cue}, {ctx_r}",speed); t_ctx=time.time()-t0
      s,e,p,n=cue_region(ct,cue)
      clip=gain_to(ca[int((s-0.02)*SR):int((e+0.03)*SR)], body_db)
      pre=s-p; post=n-e   # the pauses Kokoro itself left around the cue in context
      sil=lambda x: np.zeros(int(max(0,x)*SR))
      ins=np.concatenate([L, sil(pre-0.05), clip, sil(post-0.05), C])
      tag=f"s{ci+1}-{cue.replace(' ','_')}-x{speed}"
      sf.write(f"{OUT}/{tag}-full.wav",full,SR); sf.write(f"{OUT}/{tag}-insert.wav",ins,SR)
      ref=full[int(fs*SR):int(fe*SR)]
      rows.append(dict(tag=tag, pause_ref=[round((fs-fp)*1000),round((fn-fe)*1000)], pause_ins=[round(pre*1000),round(post*1000)],
        f0_ref=stats(contour(ref)), f0_clip=stats(contour(ca[int(s*SR):int(e*SR)])), ms=[round((fe-fs)*1000),round((e-s)*1000)],
        db=[round(rms_db(ref),1),round(rms_db(clip),1),round(body_db,1)], audio_s=round(len(ca)/SR,2), synth_s=round(t_ctx,2)))
json.dump(rows,open(f"{OUT}/report.json","w"),indent=0,default=float); print("done")
