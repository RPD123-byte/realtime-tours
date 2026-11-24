# Prerecorded direction clips: prototype results (24 Nov 2026)

Rendered on the Mac with Kokoro-82M v1.0 (MLX bf16, cached locally), voice `af_heart`, 24 kHz — the phone uses the
same weights and voice through ExecuTorch fp32, so prosody should be close but not bit-identical. Nothing here has been
listened to by a person yet. Listen to the `*--A-whole-synthesis--B-inserted-clip.wav` files: A is Kokoro saying it in one go,
B is the clip approach, 1.2 s apart.

| Approach | What was measured | Result |
|---|---|---|
| Mid-sentence, one generic clip per direction ("It stands, X, as you can see.") | cue pitch vs the same words in the real sentence | 10–50 Hz lower and flatter; fails |
| Mid-sentence, clip recorded with the place's surrounding words | pitch / duration / pauses vs whole-sentence synthesis | median 1.3 semitones off (max 4.9), median 18% faster (up to 43%), pauses shorter; fails |
| Own sentence after the mention ("That's behind you, to the left.") | loudness, pause at joins | loudness within 0.7 dB median (max 1.6); joins need edge-silence trimming: untrimmed 560–920 ms vs Kokoro's 420–540 ms; trimmed to a per-speed pause (470/410/320 ms at 1×/1.25×/1.5×) median within 30 ms at 1.25×/1.5×, 140 ms at 1× |

Bank cost on the Mac: all 9 cue sentences in 0.8 s (about 18 s of audio) per speed. Phone cost not measured.
Spectrograms: joins padded with digital silence are visibly "dead" next to Kokoro's own pauses (which keep a noise floor),
so an implementation should trim to the clip's own trailing room tone rather than pad with zeros.
