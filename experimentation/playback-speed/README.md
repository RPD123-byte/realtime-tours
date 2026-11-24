# Playback speed: Kokoro's speed input vs the audio API's time stretch

Same text, Kokoro `af_heart` (MLX Kokoro-82M on a Mac; the phone runs the ExecuTorch build of the same model).
`wsola-*` files are made by react-native-audio-api's own `WsolaTimeStretcher` (the code behind `pitchCorrection`),
compiled from `node_modules` and driven the way `AudioBufferBaseSourceNode` drives it (`scripts/harness.cpp`).

| Version | Actual speed | Pitch shift |
|---|---|---|
| Kokoro speed 1.25 | 1.17× | +0.28 semitones |
| Kokoro speed 1.5 | 1.60× | +0.43 |
| WSOLA 1.25 | 1.247× | 0.00 |
| WSOLA 1.5 | 1.496× | +0.14 |

Kokoro's speed input isn't linear (1.25 barely changes the pace), and changing it means synthesizing again. The app
now synthesizes at 1× and plays at the chosen rate with `pitchCorrection: true`. Listen to `kokoro-native-x1.25.wav`
next to `wsola-x1.25.wav` for quality; WSOLA can sound slightly smeared on some vowels.

Rebuild: `scripts/measure.py <scratch dir>` (needs the MLX Kokoro venv) after compiling `harness.cpp` with Xcode's clang.
