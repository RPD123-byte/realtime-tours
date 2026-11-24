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
