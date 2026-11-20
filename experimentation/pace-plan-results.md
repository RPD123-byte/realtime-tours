# Replaceable queue: cold Paris walk rerun

Both runs used the same 642 m route at 1.4 m/s with an empty phone cache and eight cold street blocks.
The rerun used a separate SQLite snapshot with generated drafts/stories cleared and existing map/source caches retained. The live cache was not deleted.
The earlier baseline ran on the shared live server; the rerun used an isolated server with the same two-worker setting. These are single runs on different days, not a controlled repeated benchmark.

| Measure | Earlier walk | Replaceable plan |
|---|---:|---:|
| Full story ready on entry | 0/8 | 3/8 |
| Opening ready on entry | 0/8 | 5/8 |
| Distinct block requests | 34 | 20 |
| Peak waiting jobs | 14 | 2 |
| Peak admitted work, including discovery | 24 | 5 |
| Maximum phone plan size | unlimited | 3 |

Queue semantics changed: the new scheduler bounds discovery and writing together; the earlier waiting queue counted narrative jobs while discovery could accumulate separately.
Running stale work is allowed to finish, so the three-block current plan can coexist with earlier running jobs.

| Block | Time on block | Full story relative to entry | Opening relative to entry |
|---|---:|---:|---:|
| Rue Greneta · Boulevard de Sébastopol · Rue Réaumur | 30.0 s | not received | 10.9 s |
| Rue Papin · Boulevard de Sébastopol · Rue Réaumur | 69.1 s | not received | 6.4 s |
| Rue Vaucanson · Rue du Vertbois · Rue Saint-Martin | 106.1 s | 72.1 s | 8.8 s |
| Rue Vaucanson · Rue Réaumur · Rue de Turbigo | 30.0 s | -44.3 s | -91.7 s |
| Rue Réaumur · Rue Volta · Rue de Turbigo | 51.0 s | 32.4 s | -67.5 s |
| Rue Réaumur · Rue Volta | 61.1 s | -30.2 s | -102.1 s |
| Rue du Temple · Rue des Fontaines du Temple · Rue de Turbigo | 66.1 s | -15.4 s | -82.6 s |
| Rue des Vertus · Rue des Gravilliers · Rue du Temple | 45.1 s | 41.8 s | -41.0 s |

Negative times mean ready before entry. After a plan removes an old block, the phone unsubscribes from it, so a missing full delivery does not mean the server never finished and cached that story.

The queue no longer accumulates previous predictions. Full-story readiness remains incomplete on cold starts and some later blocks. The run measures actual app request/store logic and real providers/model generation, but not phone audio, Kokoro synthesis or physical GPS.
