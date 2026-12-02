# Reader: artifact → app map

The Reader artifact (`reader.html`, published v12; its working files are in the local, untracked `experimentation/`) is in the app as the
expanded player. When a story starts the reader opens over the guide. Back tucks it into the bar, and tapping the bar
opens it again. Everything in the reader comes from the narrator. The reader keeps no clock or demo data of its own.

| Artifact feature | App implementation | Backed by |
|---|---|---|
| Story text: Libre Caslon 25/52, 24 pt sides, paragraphs = parts | `src/reader/Reader.tsx` `Paragraph` | `readerStory()` in `narrator.ts`: the block story's parts as spoken (markers removed, handoff phrase as said) |
| Sentence highlight `#FFF3C4`; earlier paragraphs greyed `#9C978E` | `Paragraph` (`cur`, `read`) | `NState.pos`: the narrator maps each word report from the voice to a written sentence, leaving out cue sentences and the opening line |
| The page follows the voice; scrolling stops it for 3.5 s | `Reader` `follow()` (34 % from the top), `userScrolled` | `pos` changes |
| Inline street view after a place's first mention, with its distance | `Thumb`, `inlinePlaces()` in `nearby.ts` | `findMentions` on the block's real places; Look Around snapshot rendered by the Mac (`lookAroundUrl`); distance from the live fix |
| Ground line, fill, inset 38 pt each side | `src/reader/GroundLine.tsx` | `timeline.ts`: `progressOf(pos)` over real sentence durations (Mac audio), estimated at 165 wpm until they arrive |
| "N min left" | `GroundLine` meta | `remainingS(tl, pos, rate)`: the sentences still to be said, at the current speed |
| Speed label with a walk or bike icon | `GroundLine` meta | `useMovement()` in `movement.ts`: the pace tracker (walk/bike) and the fix's speed |
| Lantern, the guide on the line (explorer by day, robe and lantern by night) | `src/lantern/Lantern.tsx`: the SVG rig in a transparent web view | `app/lantern/lantern.js`, written into `lanternSource.ts` by `scripts/lantern-source.ts`. The old Sprinter rig was retired to `experimentation/old-app/sprinter` |
| Poses: walk+play → sprint, walk+paused → stand, bike+play → bike, bike+paused → bikeStill, held → held, dragged back → back | `GroundLine` `mode` | narrator `playing` / `paused` / `scrubbing`, real pace |
| Lift on press, drop with a squash, ground shadow | `GroundLine` `up()` / `land()` | — |
| Tap toggles playback; tap when finished replays | `GroundLine` touch up → `togglePause()` / `replayStory()` | narrator |
| Hold lifts her without toggling, and the audio waits | hold > 450 ms → `scrubBegin()`; release → `scrubCancel()` | narrator `wantHeld()` / `audioFollow()` |
| Drag seeks forwards or backwards across parts | drag → `locate()` preview; release → `scrubCommit()` → `seekTo()` | narrator plays the part from that sentence, with the later parts queued after it |
| A cancelled gesture restores everything | `onTouchesCancel` / `onFinalize(canceled)` → `scrubCancel()`, preview cleared | — |
| Swipe right for the previous story, left to come forward; each starts from its start | `Reader` manual pan (10 pt, `|dx| > 1.3·|dy|`), ghost preview, commit past a third or on a fling | `history` / `histAt` / `goHistory()` / `historyStory()`: stories that actually played, newest last; pinned, so walking away doesn't stop them |
| Vertical scrolling never scrubs or swipes | the pan fails once vertical movement wins; the ScrollView is disabled only while a swipe is active | — |
| Pin with a count, a column of all nearby places, nearest first | `PlacesColumn` in `Places.tsx`, `nearbyPlaces()` | every place in the current block's guide (the story names only some of them), plus places from other loaded guides within 250 m, with live distances |
| Text shifts over for the column (19/40), column swipes away | `togglePlaces()` (LayoutAnimation), column pan | — |
| Street view card: look around, close, opens from what was tapped | `LookAroundCard`, `modules/look-around` (Swift `MKLookAroundViewController`) | Apple Look Around by the place's Apple Maps id (iOS 18+), or at its coordinate; states: loading, ready, unavailable, error with retry. Embedded, Apple shows a still preview at any size (tried 300 and 640 pt); a tap or its Look Around badge opens Apple's full-screen view, which pans and moves. The hint says "Tap to look around". "Open in Apple Maps" opens the place's own card in Maps (by its Apple Maps id), or a pin at its coordinate |
| Back | `Reader` back button → bar | — |
| Reduced motion | `useReducedMotion()`: the rig is posed still, no glides or smooth scrolling | — |
| Hidden or background: nothing runs | the reader unmounts when closed; the rig's frame callback runs only while it's visible and the app is active | — |
| Demo speed switch | Dev sheet → Pace: From GPS / Walking / Cycling (testing only) | `setPaceOverride()` |

## Tests

- `tests/reader-timeline.test.js`: durations, progress, time left, drag targets, nearby places, inline placement.
- `tests/reader-playback.test.js`: replay at the end; seeking while paused, then playing on; seeking into a later
  part; a hold never toggling; the history swipe back and forward, including after walking away.

Run each test file on its own (`bun test tests/<file>`). The files mock modules globally, so running them all in one
process makes them collide.

## Validation (build 27, 29 Nov 2026)

Checks: `tsc` clean, ESLint 0 errors (1 old warning in `narrator.ts`), all 21 test files pass, each run on its own.

In the iOS Simulator (iPhone 17 Pro, iOS 26), with real touch input, real guides from the server, and simulated GPS in
Copenhagen. Audio was silent: in the simulator the narrator runs on its own clock, logged to Metro.

- Reading view: text, sentence highlight and follow-scroll, inline street views with live distances.
- Lantern: a tap pauses and plays, and replays a finished story. A hold lifts her without toggling: the audio waits,
  then carries on. Dragging her while paused leaves her standing on that sentence, and play goes on from it.
- History swipe: back (Løvstræde → Amagertorv) and forward (→ Løvstræde) both start from part 1.
- Places column: unmentioned places are listed nearest first.
- Look Around: real imagery loads, and the full-screen view pans.
- Background: a replay started before going to the home screen played all 12 parts, and the reader showed "Finished"
  on return.
- Reduce Motion: the rig holds a still pose while playing.
- Speed label: "Standing" when still.

Not verified in the app:
- Look Around unavailable and error states. They are wired, but there was no place without coverage to test.
- Offline recovery and audio interruptions such as a phone call: the simulator can't produce them on their own.
- Speed change against "min left": covered by `reader-timeline.test.js` only.
- Small phones: no small simulator was run.
- A real device.

## Fixed in build 28

- Street views landed on the words before them, and some text stayed in the system face. The app drew before Libre
  Caslon had loaded, and iOS kept the text layout it had made with the system face. Nothing is drawn now until the
  fonts are in. To reproduce, load the fonts 40 s late in the simulator.
- The count on the places button was cut off at the bottom. It was a bordered Text whose line was taller than its
  inside; it is now a view with the digits centred.
- The street view card now links to Apple Maps.

## Limitations

- Look Around pans only in Apple's full-screen view, not inside the card (see above).
- The inline street views are still snapshots, rendered by the Mac. Each one stands 7 pt above and below its line,
  because React Native lines can't grow around inline views.
- The column also lists places within 250 m from other loaded guides, not only the current block.
- Back tucks the reader into the bar; it doesn't close the story.
- History lives in memory: it starts empty after the app is relaunched.
