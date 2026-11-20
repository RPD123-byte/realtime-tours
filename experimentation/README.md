# Street areas and narration, 18 November 2026

Earlier narration experiments are preserved in `../model-comparison.md` and the runner is
`../server/src/compare-models.ts`. Sonnet remains the default: the earlier tool-free experiment
measured 3.1 s to its first part versus Haiku's 42.1 s.

## Baseline from recorded walks

Across 28 generations in `server/data/logs/2026-11-{16,18}.jsonl`:

| Stage | Median | Range |
|---|---:|---:|
| Discovery + enrichment + discovery queue | 7.2 s | 3.3–71.7 s |
| Web research | 44.7 s | 22.5–61.5 s |
| Narrative start after research begins | 49.0 s | 25.4–66.0 s |

The Apple helper serializes MapKit discovery and retries throttled requests in 8-second increments.
On 18 November all nine completed Paris guides were classified plain, with 67–175 words each.
No real phone playback telemetry had uploaded to these archives (the only client batch was a smoke test),
so these are server delivery timings, not measured audible onset. The phone's 25-second fallback
also explains a deliberate wait when the researched story is late.

## Same-area narration experiment

`bun server/src/compare-models.ts apple/862:27199 sonnet > experimentation/narration-paris.md`

| | Earlier logged generation | New experiment |
|---|---:|---:|
| First part, from narrative start | 50.2 s | 3.9 s |
| Full narrative, from narrative start | 52.3 s | 86.4 s |
| Words | 149 | 708 |
| Parts | 2 | 12 |

The opening uses supplied map/Wikipedia facts without waiting for research. Research and the opening
run concurrently; the continuation receives the spoken hook to avoid restarting it. More research
and a deeper narrative take longer overall. On a completely cold block there can still be a pause
between hook and continuation. Prefetch now looks 400 m ahead to prepare that continuation while walking.
This is one live experiment, not a repeated latency benchmark. Generated text is retained for review;
it is model output, not a separately fact-checked research report.

## Street geometry experiment

MapKit local search exposes places rather than street-block polygons. Overpass mirrors returned
406/502/504 or timed out during this run. A small bbox download from the official OSM map JSON API
worked: 64 street-bounded faces around Arts et Métiers in 1.6 s; cached requests reuse saved geometry.
A separate captured Paris bbox produced 71 faces from 278 street ways. Geometry is cached in
`server/data/areas/` and carried with guides for offline use. Faces follow street centre lines;
12 m of crossing hysteresis avoids GPS-driven toggles, and place discovery includes a 10 m frontage margin.
The existing grid remains a fallback outside available street geometry.

Regression checks cover adjacent faces, stable IDs, cul-de-sacs, bridges, GPS crossing hysteresis,
catalog-to-client selection, offline geometry, opening-before-research, and continuation order.

## End-to-end street-area check

`bun experimentation/verify-area.ts` against the updated server on port 8788:

- Catalog: 9 ms (64 cached real street blocks).
- Apple Maps draft: 4.1 s (133 places within the polygon and frontage margin).
- First narrative part: 8.7 s, including discovery.
- A second phone arriving mid-generation received the already-streamed opening in 2 ms.
- Full researched story: 75.5 s, 12 parts, 785 words.

Exact event timings and guide are in `area-integration.json`. The long street title was checked
in the iPhone 17 simulator using the real SunPlayer; `long-title.png` records the result.
The temporary visual fixture was removed after the screenshot.

The updated live server was restarted and its cached version-9 area was verified both locally
(5 ms delivery) and through the existing phone tunnel (346 ms). The phone UI changes still require
a new app build; this task did not publish a TestFlight build.

## Live route pacing test

`bun experimentation/pace-sim.ts --mps 1.4 --name walk` runs the actual app's store/request logic
against the live server using real wall-clock time and a 642 m Paris walking route returned by Apple Maps.
The follow-up `--mps 7 --name bike` replays the same path with the cache warmed by the first pass.
Native config, React and persistent phone storage are stubbed; area selection, priorities, prefetch,
message handling, provider discovery and generation are real. There is no phone audio in this runner.

`pace-route.json` preserves the route; `pace-*.events.jsonl` preserve request/entry/delivery timestamps;
`pace-*.queue.jsonl` record queue contention without other devices' locations; `pace-*.json` retain
per-block readiness. Run `bun experimentation/pace-report.ts` to rebuild `pace-results.md`.
Read the results before treating the configured 120-second research time as a proven preparation budget.


## Replaceable-queue rerun, 20 November 2026

Implemented option 1: current block plus two upcoming uncached blocks, replacing the waiting plan
as movement changes. The scheduler now gates discovery as well as research; running jobs finish,
shared queued work survives another phone's turn, and disconnects remove unused queued jobs.

Reran the same 642 m Paris route at 1.4 m/s using a dedicated server and SQLite snapshot with all
generated guides cleared. All eight entered blocks were cold. Full stories ready on entry: **3/8**;
openings ready on entry: **5/8**. The prior cold walk was 0/8 for both. Waiting jobs peaked at **2**
instead of 14; the phone plan never exceeded three blocks. Distinct requested blocks fell from 34
to 20. Remaining misses mean full cold readiness is still incomplete.

The earlier run used the shared live server; this rerun isolated the server queue and cache. These
single runs are useful evidence but not a repeated controlled benchmark. Audio was not tested.
Details: [pace-plan-results.md](pace-plan-results.md), `pace-walk-plan.json`, its event/queue archives,
and the post-disconnect queue snapshot. `TOURS_DB_PATH` and runner `--db` select the isolated cache;
the live database was not cleared.

## Haiku no-reasoning walk, 20 November 2026

Reran the same route with pinned Haiku 5.5 and explicit API thinking disabled through an isolated
loopback adapter. Full researched stories ready on entry improved from **3/8 to 5/8** cold blocks;
openings improved from **5/8 to 6/8**. The last five blocks all had full stories ready on entry.
The third block received its researched continuation 2.8 seconds after entry. The initial block
and early turn still missed. The plan stayed capped at three and waiting jobs peaked at two,
although the faster completions/refills resulted in 25 distinct requests versus 20 previously.
No added validation retries or live model/config changes. All audited requests had thinking
disabled, with zero observed thinking blocks and zero HTTP errors.
Details: [pace-haiku-results.md](pace-haiku-results.md), `pace-walk-haiku.json`, event/queue/API
archives and the post-disconnect idle queue snapshot. Run `bun experimentation/pace-haiku-report.ts`
to regenerate the comparison. Text delivery only; phone audio/Kokoro synthesis were not measured.
