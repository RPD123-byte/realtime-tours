import json, numpy as np, soundfile as sf, os
from mlx_audio.tts.utils import load_model
from mlx_audio.tts.models.kokoro import KokoroPipeline
SR=24000
m=load_model("mlx-community/Kokoro-82M-bf16")
pipe=KokoroPipeline(lang_code="a", model=m, repo_id="mlx-community/Kokoro-82M-bf16")
def synth(text, speed=1.0):
    audio=[]; toks=[]; off=0.0
    for r in pipe(text, voice="af_heart", speed=speed):
        a=np.array(r.audio).reshape(-1); audio.append(a)
        for t in (r.tokens or []):
            if t.start_ts is not None: toks.append((t.text, off+t.start_ts, off+t.end_ts))
        off+=len(a)/SR
    return np.concatenate(audio), toks
def rms_db(a): a=a[np.abs(a)>1e-4]; return 20*np.log10(np.sqrt(np.mean(a**2))+1e-9) if len(a) else -99
def voiced(a, thr_db=-40, win=240):
    e=np.array([np.sqrt(np.mean(a[i:i+win]**2)) for i in range(0,len(a)-win,win)]); return 20*np.log10(e+1e-9)>thr_db
def trim(a, thr_db=-45, pad=0.0):
    v=voiced(a,thr_db); idx=np.where(v)[0]
    if not len(idx): return a
    s=max(0,idx[0]*240-int(pad*SR)); e=min(len(a),(idx[-1]+1)*240+int(pad*SR)); return a[s:e]
def pauses(a, thr_db=-40, min_ms=60):
    v=voiced(a,thr_db); out=[]; i=0
    while i<len(v):
        if not v[i]:
            j=i
            while j<len(v) and not v[j]: j+=1
            if i>0 and j<len(v) and (j-i)*10>=min_ms: out.append(((i)*0.01,(j-i)*10))
            i=j
        else: i+=1
    return out
def f0(a):
    a=a-np.mean(a)
    if np.sqrt(np.mean(a**2))<1e-3: return None
    c=np.correlate(a,a,'full')[len(a)-1:]; lo,hi=SR//400,SR//80
    k=lo+np.argmax(c[lo:hi]); return SR/k if c[k]>0.3*c[0] else None
def edge_f0(a, side, ms=120):
    v=voiced(a); idx=np.where(v)[0]
    if not len(idx): return None
    if side=="end": e=(idx[-1]+1)*240; seg=a[max(0,e-int(ms/1000*SR)):e]
    else: s=idx[0]*240; seg=a[s:s+int(ms/1000*SR)]
    return f0(seg)
def fade(a, ms=8):
    n=int(ms/1000*SR); a=a.copy(); r=np.linspace(0,1,n); a[:n]*=r; a[-n:]*=r[::-1]; return a
def cut_at_pause_after(audio, toks, word, which=0):
    # the comma pause after `word`: cut in the middle of the silence that follows it
    hits=[t for t in toks if t[0].strip(",.").lower()==word.lower()]
    end=hits[which][2]; nxt=[t for t in toks if t[1]>=end-1e-3 and t[0] not in (",",)]
    start_next=nxt[0][1] if nxt else end
    return end, start_next
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"audio")
CASES=[("Look for the Clock Tower","before the harbour opens up."),
       ("Merchants set their watches by the Clock Tower","every single morning before trading began.")]
CUES=["ahead of you","behind you to the left","about 60 metres ahead to your right"]
report=[]
for speed in [1.0,1.25,1.5]:
  # clip bank: each cue cut out of a neutral carrier, between its comma pauses
  bank={}
  for cue in CUES:
    a,t=synth(f"It stands, {cue}, as you can see.",speed)
    # tokens: It stands , cue... , as ...
    commas=[x for x in t if x[0]==","]
    s=commas[0][2]; e=commas[1][1]
    # find the voiced region between the two commas
    seg=a[int(s*SR):int(e*SR)]
    bank[cue]=fade(trim(seg,-45))
  for ci,(lead,cont) in enumerate(CASES):
    plain,pt=synth(f"{lead}, {cont}",speed)
    comma=[x for x in pt if x[0]==","][0]
    lead_end=[x for x in pt if x[2]<=comma[1]+1e-3][-1][2]
    nxt=[x for x in pt if x[1]>comma[2]-1e-3 and x[0]!=","][0][1]
    gap=(nxt-lead_end)
    L=trim(plain[:int((lead_end+gap/2)*SR)],-45); C=trim(plain[int((lead_end+gap/2)*SR):],-45)
    for cue in CUES:
      full,ft=synth(f"{lead}, {cue}, {cont}",speed)
      fp=pauses(full); ref_gaps=[p[1] for p in fp]
      # pause either side of the cue in the reference: use the plain sentence's comma pause as the join pause
      pz=np.zeros(int(gap/2*SR)) if gap>0 else np.zeros(int(0.12*SR))
      z=np.zeros(int(max(gap,0.1)*SR*0.5))
      spliced=np.concatenate([fade(L),np.zeros(int(max(gap,0.12)*SR)),bank[cue],np.zeros(int(max(gap,0.12)*SR)),fade(C)])
      sent,_=synth(f"It's {cue}." if not cue.startswith("about") else f"It's {cue}.",speed)
      sep=np.concatenate([plain, trim(sent,-45,0.0)])
      tag=f"s{ci+1}-{cue.replace(' ','_')}-x{speed}"
      sf.write(f"{OUT}/{tag}-full.wav",full,SR); sf.write(f"{OUT}/{tag}-insert.wav",spliced,SR); sf.write(f"{OUT}/{tag}-sentence.wav",sep,SR)
      report.append(dict(tag=tag, full_s=round(len(full)/SR,2), insert_s=round(len(spliced)/SR,2),
        ref_pauses_ms=[p[1] for p in pauses(full)], insert_pauses_ms=[p[1] for p in pauses(spliced)], plain_comma_gap_ms=round(gap*1000),
        loud_db=dict(lead=round(rms_db(L),1),cue=round(rms_db(bank[cue]),1),cont=round(rms_db(C),1),full=round(rms_db(full),1)),
        f0=dict(lead_end=edge_f0(L,"end"),cue_start=edge_f0(bank[cue],"start"),cue_end=edge_f0(bank[cue],"end"),cont_start=edge_f0(C,"start")),
        f0_ref=dict(note="reference sentence, same words", start=edge_f0(full,"start"))))
json.dump(report,open(f"{OUT}/report.json","w"),indent=1,default=lambda x: round(float(x),1) if x is not None else None)
print("done",len(report))
