# Genuine no-reasoning Haiku trial

See [the combined report](../model-retest/README.md#haiku-55-with-genuine-api-thinking-disabled). Reproduce with `bun experimentation/retest-haiku-off.ts` after preparing the saved SQLite fixture used by the baseline harness. This script uses real web research and an ephemeral loopback request adapter, not the app's live server. `api-settings.json` records the exact thinking modes and observed thinking blocks; `results.json` retains findings, stories and phase timings.
