"""Kokoro on the Mac: renders narration sentences for the phones.

Runs as one long-lived process beside the Bun server (server/src/speech.ts starts it). Reads one JSON request per
line on stdin, {"id": 1, "text": "..."}, and writes one JSON line per request on stdout:
{"id": 1, "duration": s, "skip": samples, "words": [{"offset": chars, "start": s}], "mp3": base64} or {"id", "error"}.

The audio is made to join like the phone's own Kokoro (react-native-executorch): each chunk is trimmed to its speech
with 50 ms kept at both edges, then gets the pause its last punctuation calls for. MP3 at 40 kbit/s is about 5 KB per
second of speech. The phone's decoder (miniaudio) keeps the encoder's lead-in, 1681 samples for LAME at 24 kHz
(measured: its 1105-sample delay plus the 576-sample info frame), so it's sent as `skip`.
"""
import base64, json, os, shutil, subprocess, sys, warnings

warnings.filterwarnings("ignore")
import numpy as np, torch  # noqa: E402
from kokoro import KModel, KPipeline  # noqa: E402

SR = 24_000
MARGIN = SR * 50 // 1000
SKIP = 1681
PAUSE_MS = {".": 375, "?": 500, "!": 250, ";": 400, "…": 600, ",": 130, ":": 250, "-": 200, "—": 250}
REPO = "hexgrad/Kokoro-82M"
VOICE = "af_heart"
# launchd starts the server with a bare PATH: Homebrew's ffmpeg is looked for where it lives
FFMPEG = shutil.which("ffmpeg") or next(p for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg") if os.path.exists(p))

device = "mps" if torch.backends.mps.is_available() else "cpu"
model = KModel(repo_id=REPO).to(device).eval()
pipe = KPipeline(lang_code="a", repo_id=REPO, model=model)


def bounds(a: np.ndarray, threshold=0.005):
    loud = np.flatnonzero(np.abs(a) > threshold)
    return (int(loud[0]), int(loud[-1])) if len(loud) else None


def word_start(text: str, at: int) -> int:
    while at > 0 and not text[at - 1].isspace():
        at -= 1
    return at


def render(text: str):
    audio, words, seen = [], [], set()
    t, cursor = 0.0, 0
    for r in pipe(text, voice=VOICE):
        a = r.audio.numpy() if hasattr(r.audio, "numpy") else np.asarray(r.audio)
        b = bounds(a)
        if b is None:
            continue
        s, e = max(0, b[0] - MARGIN), min(len(a), b[1] + MARGIN + 1)
        for tk in r.tokens or []:
            if tk.start_ts is None or not tk.text.strip():
                continue
            at = text.find(tk.text, cursor, cursor + len(tk.text) + 40)
            if at < 0:
                continue
            cursor = at + len(tk.text)
            w = word_start(text, at)
            if w in seen:
                continue
            seen.add(w)
            words.append({"offset": w, "start": round(max(0.0, t + tk.start_ts - s / SR), 3)})
        pause = PAUSE_MS.get((r.graphemes or "").rstrip()[-1:], 0) * SR // 1000
        chunk = np.concatenate([a[s:e], np.zeros(pause, dtype=a.dtype)])
        audio.append(chunk)
        t += len(chunk) / SR
    if not audio:
        raise ValueError("no speech")
    pcm = (np.clip(np.concatenate(audio), -1, 1) * 32767).astype("<i2").tobytes()
    mp3 = subprocess.run(
        [FFMPEG, "-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "pipe:0",
         "-c:a", "libmp3lame", "-b:a", "40k", "-f", "mp3", "pipe:1"],
        input=pcm, capture_output=True, check=True).stdout
    return {"duration": round(len(pcm) / 2 / SR, 4), "skip": SKIP, "words": words, "mp3": base64.b64encode(mp3).decode()}


print(json.dumps({"ready": True, "device": device}), flush=True)
for line in sys.stdin:
    try:
        req = json.loads(line)
    except ValueError:
        continue
    try:
        out = {"id": req["id"], **render(req["text"])}
    except Exception as e:  # one bad sentence must not stop the worker
        out = {"id": req.get("id"), "error": str(e)[:300]}
    print(json.dumps(out), flush=True)
