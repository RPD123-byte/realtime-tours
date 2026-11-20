# Cold Paris walk: Haiku with reasoning disabled

Same 641.7 m route, 1.4 m/s wall-clock walking speed, current plus two upcoming uncached blocks, two base workers plus the reserved current-block slot, and 120-second research budget. Actual app store/request logic and actual provider/model calls. No new validation or model retries were added.

The Haiku run used a separate SQLite snapshot with all tile drafts/stories removed. Existing discovered-place/enrichment and street-geometry source caches were retained. The live database and live model configuration were not changed.

A temporary loopback adapter explicitly sent `thinking.type=disabled` for pinned `claude-haiku-5-5`, removing the CLI context edit incompatible with disabled thinking. Only model/mode/status and thinking-block counts were recorded from API traffic; credentials were forwarded only to Anthropic and not read or saved.

| Measure | Earlier replaceable-plan Sonnet walk | Haiku thinking off |
|---|---:|---:|
| Cold blocks entered | 8 | 8 |
| Full story ready on entry | 3/8 | 5/8 |
| Opening ready on entry | 5/8 | 6/8 |
| Distinct blocks requested | 20 | 25 |
| Maximum phone plan | 3 | 3 |
| Peak waiting jobs | 2 | 2 |
| Peak admitted work including discovery | 5 | 5 |

| Block | Time on block | Opening relative to entry | Researched continuation relative to entry | Full story relative to entry |
|---|---:|---:|---:|---:|
| Rue Greneta · Boulevard de Sébastopol · Rue Réaumur | 30.0 s | 9.3 s | not delivered | not delivered |
| Rue Papin · Boulevard de Sébastopol · Rue Réaumur | 69.1 s | 5.8 s | 38.9 s | 46.0 s |
| Rue Vaucanson · Rue du Vertbois · Rue Saint-Martin | 106.1 s | -27.7 s | 2.8 s | 11.0 s |
| Rue Vaucanson · Rue Réaumur · Rue de Turbigo | 30.0 s | -122.2 s | -98.9 s | -91.9 s |
| Rue Réaumur · Rue Volta · Rue de Turbigo | 51.0 s | -119.3 s | -79.9 s | -73.7 s |
| Rue Réaumur · Rue Volta | 61.1 s | -120.0 s | -84.4 s | -79.6 s |
| Rue du Temple · Rue des Fontaines du Temple · Rue de Turbigo | 66.1 s | -69.5 s | -43.4 s | -39.6 s |
| Rue des Vertus · Rue des Gravilliers · Rue du Temple | 45.1 s | -185.7 s | -105.6 s | -105.6 s |

Negative means ready before entry. Researched continuation uses the first delivered segment with index greater than zero; it conservatively excludes the initial hook. If a hook fails, this measures the second researched segment. For complete cached guides received without segment replay, full delivery is a conservative upper bound on continuation delivery. Missing delivery after a plan changes does not mean the server never completed and cached the old block.

API audit: 287 completed requests; 0 unexpected model/mode requests; 0 thinking blocks observed; 0 HTTP errors.

These are single runs at different times; real web-search paths and provider latency vary. Readiness measures text delivery, not audible playback, Kokoro synthesis or hardware GPS. This does not verify that a 600–900 word story fits into every short block.
