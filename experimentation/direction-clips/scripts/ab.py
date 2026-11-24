import numpy as np, soundfile as sf, os, sys
OUT=sys.argv[1]; SR=24000; gap=np.zeros(int(1.2*SR))
cases=[("s2-behind_you_to_the_left-x1.0","audio3","full","insert","mid-sentence"),("s3-behind_you-x1.0","audio3","full","insert","mid-sentence"),
       ("s2-behind_you_to_the_left-x1.0","audio5","onecall","clip","own-sentence"),("s1-to_your_right-x1.5","audio5","onecall","clip","own-sentence"),("s3-about_60_metres_behind_you-x1.25","audio5","onecall","clip","own-sentence")]
for tag,d,a,b,kind in cases:
    x,_=sf.read(f"{d}/{tag}-{a}.wav"); y,_=sf.read(f"{d}/{tag}-{b}.wav")
    sf.write(f"{OUT}/{kind}--{tag}--A-whole-synthesis--B-inserted-clip.wav", np.concatenate([x,gap,y]).astype(np.float32), SR, subtype="PCM_16")
print("ok")
