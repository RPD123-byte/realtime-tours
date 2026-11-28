import time, sys, torch
from kokoro import KPipeline, KModel
text = ("The Round Tower was built in the 1630s by Christian the Fourth as an observatory for the university. "
        "Instead of stairs, a spiral ramp winds seven and a half turns to the top, wide enough that Peter the Great "
        "is said to have ridden up it on horseback while the Empress followed in a carriage. "
        "Halfway up, the old library hall now holds exhibitions and concerts.")
for dev in sys.argv[1:]:
    t=time.time(); model = KModel(repo_id="hexgrad/Kokoro-82M").to(dev).eval()
    p = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", model=model); print(dev, "load", round(time.time()-t,2))
    for run in range(3):
        t=time.time(); audio=0; words=0
        for r in p(text, voice="af_heart"):
            audio += len(r.audio)/24000; words += sum(1 for tk in r.tokens if tk.start_ts is not None)
        el=time.time()-t; print(dev, f"run{run} {el:.2f}s for {audio:.1f}s audio ({audio/el:.0f}x realtime), timed words {words}")
