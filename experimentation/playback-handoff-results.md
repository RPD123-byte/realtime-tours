# Opening-to-researched-story playback check

The pace walks measured delivery to the app store, not narrator/audio completion. They did not establish that every delivered word was played.

Added `app/tests/story-playback.test.js`. The tests exercise the real store message handler, narrator queue, and voice.ts Kokoro scheduler. Native model synthesis is replaced by deterministic short audio chunks; storage, transport and platform modules are stubbed. App's guide-change effect is invoked explicitly after each committed message, so these tests do not exercise React rendering itself.

Verified:

- After the opening completes and playback becomes idle, later researched segments resume automatically and finish in order.
- A complete guide arriving during the streamed opening appends the continuation. Repeated final guide messages do not repeat the opening or any segment.
- Crossing into another block discards the old block's queued remainder. The currently playing segment can finish, followed by the new block's story. Thus full delivery does not imply the entire story is narrated during a walk.

All three tests passed. Typecheck passed; lint has the existing narrator require warning.

Attempted the current app in the booted iPhone 17 simulator through Expo Go. Startup encountered `Tried to register two views with the same name RNMapsGooglePolygon` before the replay fixture connected. The replay was not completed in the native app. No physical phone was available; the paired iPad was unavailable. No claim is made about real Kokoro synthesis, audible playback or React/native integration from these tests.

`playback-fixture-server.ts` preserves the attempted replay harness. It requires `/tmp/tours-playback-guide.json` containing a guide with a unique area/tile id, and serves locally on 8791. It waits for the opening's `playback.complete` telemetry, then sends the continuation and duplicate final guides. It makes no provider/model calls. The temporary server and Metro process were stopped after the attempt. Playback behavior was not changed.
