# Paris route pacing test

Real wall-clock runs over a 642 m Apple Maps walking route: Réaumur–Sébastopol → Arts et Métiers → Rue Beaubourg.
The runner uses the actual app store and live WebSocket/server. Native React/config/storage boundaries are stubbed, with an empty phone cache.
No future route information is given to the prefetch logic; it sees only the current GPS fix, speed and course.
These measure text readiness, not audible onset or Kokoro synthesis. The server is shared with connected phones.

## walk: 1.4 m/s

Duration: 469.1 s including the 10-second observation tail. Full stories ready on entry: 0/8. Openings ready on entry: 0/8.
Cold blocks: 8; cold full-ready-on-entry: 0. Cold blocks requested at least 150 s ahead: 4; ready on entry: 0.
Total distinct areas requested: 34. Research-time setting: 120 s. Server at start: 0 running, 0 queued.

| Block | Warm at start | Time on block | Request lead | Full ready relative to entry | Opening relative to entry |
|---|---|---:|---:|---:|---:|
| Rue Greneta · Boulevard de Sébastopol · Rue Réaumur | no | 30.0 s | 0.0 s | 103.8 s | 94.0 s |
| Rue Papin · Boulevard de Sébastopol · Rue Réaumur | no | 69.1 s | 30.0 s | 144.3 s | 43.6 s |
| Rue Vaucanson · Rue du Vertbois · Rue Saint-Martin | no | 106.2 s | 66.1 s | 133.1 s | 43.2 s |
| Rue Vaucanson · Rue Réaumur · Rue de Turbigo | no | 29.0 s | 159.3 s | 121.5 s | 64.2 s |
| Rue Réaumur · Rue Volta · Rue de Turbigo | no | 51.1 s | 163.3 s | 130.3 s | 47.8 s |
| Rue Réaumur · Rue Volta | no | 62.1 s | 158.3 s | 113.4 s | 44.9 s |
| Rue du Temple · Rue des Fontaines du Temple · Rue de Turbigo | no | 65.1 s | 114.2 s | not received | 45.3 s |
| Rue des Vertus · Rue des Gravilliers · Rue du Temple | no | 46.1 s | 223.4 s | not received | 45.7 s |

Negative arrival times mean ready before entry. Missing arrivals are bounded by when observation stopped, not proof they never complete.

Observed queue peak: 14 waiting for narrative workers; 24 total blocks in progress across discovery/research.

## bike: 7 m/s

Duration: 102.6 s including the 10-second observation tail. Full stories ready on entry: 7/8. Openings ready on entry: 7/8.
Cold blocks: 1; cold full-ready-on-entry: 1. Cold blocks requested at least 150 s ahead: 0; ready on entry: 0.
Total distinct areas requested: 90. Research-time setting: 120 s. Server at start: 2 running, 13 queued.

| Block | Warm at start | Time on block | Request lead | Full ready relative to entry | Opening relative to entry |
|---|---|---:|---:|---:|---:|
| Rue Greneta · Boulevard de Sébastopol · Rue Réaumur | yes | 6.0 s | 0.0 s | 0.0 s | 0.0 s |
| Rue Papin · Boulevard de Sébastopol · Rue Réaumur | yes | 14.0 s | 6.0 s | -6.0 s | -6.0 s |
| Rue Vaucanson · Rue du Vertbois · Rue Saint-Martin | yes | 21.0 s | 13.0 s | -13.0 s | -13.0 s |
| Rue Vaucanson · Rue Réaumur · Rue de Turbigo | yes | 6.0 s | 34.1 s | -34.0 s | -34.0 s |
| Rue Réaumur · Rue Volta · Rue de Turbigo | yes | 10.0 s | 40.1 s | -40.1 s | -40.1 s |
| Rue Réaumur · Rue Volta | yes | 13.0 s | 45.1 s | -45.1 s | -45.1 s |
| Rue du Temple · Rue des Fontaines du Temple · Rue de Turbigo | yes | 13.0 s | 23.0 s | -23.0 s | -23.0 s |
| Rue des Vertus · Rue des Gravilliers · Rue du Temple | no | 9.0 s | 83.1 s | -66.4 s | -83.1 s |

Negative arrival times mean ready before entry. Missing arrivals are bounded by when observation stopped, not proof they never complete.

Observed queue peak: 16 waiting for narrative workers; 68 total blocks in progress across discovery/research.


## Findings

The cold walking run did not meet the on-entry readiness target: 0/8 full stories and 0/8 openings.
All four cold blocks requested at least 150 seconds before entry also missed the target. This is not
explained by the initial cold start alone. The runner requested 34 distinct areas while visiting eight;
the live narrative queue reached 14 waiting jobs. Discovery also backed up: one visited block's draft
arrived about 214 seconds after its request, before its research could start.

The cycling replay reached 7/8 full stories ready on entry. Seven visited blocks already had full
server guides at the start; the eighth finished during the replay from work begun during the walk.
The initial warm block was delivered 5 ms after entry, so the strict on-entry counter records that one
as late. These warm results cannot establish cold cycling readiness. The expanded cycling horizon
requested 90 distinct areas over the 642 m route and encountered the existing new-block rate limit.

The readiness problem remains unresolved. Larger lookahead must be paired with arrival-based queue
priority, less speculative side-street work, and pruning obsolete requests. Merely raising the time
constant increases queued work without establishing adequate throughput. No production algorithm was
changed during these baseline measurements. Audio playback and physical GPS remain outside this run.

Cycling server failures observed: 9 (9 reported as busy).
