import sys, json, subprocess, numpy as np, soundfile as sf
sys.path.insert(0, sys.argv[1]); from klib import synth, f0, voiced, SR
S = sys.argv[1]; out = S + "/speed"
text = ("Behind the Hotel Schweizerhof sits the Matthäuskirche, the first Protestant church in Central Switzerland. "
        "Richard Wagner married Cosima here in August 1870, and their son was baptised in the same building a few weeks later.")
def median_f0(a, win=0.04):
    n = int(win * SR); vals = [f0(a[i:i+n]) for i in range(0, len(a) - n, n)]
    vals = [v for v in vals if v]; return float(np.median(vals)) if vals else None
def speech_s(a): return float(np.sum(voiced(a)) * 0.01)  # seconds above -40 dB in 10 ms frames
base, _ = synth(text, 1.0); base = base.astype(np.float32)
base.tofile(out + "/x1.raw"); sf.write(out + "/kokoro-x1.wav", base, SR)
rows = {"1.0 (Kokoro)": base}
for r in (1.25, 1.5):
    k, _ = synth(text, r); rows[f"{r} Kokoro speed"] = k.astype(np.float32); sf.write(out + f"/kokoro-native-x{r}.wav", k, SR)
    res = subprocess.run([out + "/../wsola/stretch", out + "/x1.raw", out + f"/w{r}.raw", str(r)], capture_output=True, text=True)
    w = np.fromfile(out + f"/w{r}.raw", dtype=np.float32); rows[f"{r} WSOLA (audio-api)"] = w; sf.write(out + f"/wsola-x{r}.wav", w, SR)
    print("stretcher:", r, res.stdout.strip())
b_len, b_sp, b_f0 = len(base) / SR, speech_s(base), median_f0(base)
report = {}
for name, a in rows.items():
    L, sp, p = len(a) / SR, speech_s(a), median_f0(a)
    report[name] = dict(seconds=round(L, 2), speed_vs_1x=round(b_len / L, 3), voiced_speed_vs_1x=round(b_sp / sp, 3),
                        median_f0_hz=round(p, 1) if p else None, pitch_shift_semitones=round(12 * np.log2(p / b_f0), 2) if p else None)
print(json.dumps(report, indent=1)); json.dump(report, open(out + "/report.json", "w"), indent=1)
