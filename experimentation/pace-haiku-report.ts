import {readFileSync,writeFileSync} from 'node:fs';
const read=(name:string)=>JSON.parse(readFileSync(new URL(`./pace-${name}.json`,import.meta.url),'utf8'));
const before=read('walk-plan'),after=read('walk-haiku');
const rows=(name:string,suffix:string)=>readFileSync(new URL(`./pace-${name}.${suffix}.jsonl`,import.meta.url),'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
const queue=rows('walk-haiku','queue'),api=rows('walk-haiku','api');
const peak=(key:string)=>Math.max(...queue.map(r=>Array.isArray(r[key])?r[key].length:r[key]));
const s=(n:number|null)=>n==null?'not delivered':`${n.toFixed(1)} s`;
const lines=['# Cold Paris walk: Haiku with reasoning disabled','',
'Same 641.7 m route, 1.4 m/s wall-clock walking speed, current plus two upcoming uncached blocks, two base workers plus the reserved current-block slot, and 120-second research budget. Actual app store/request logic and actual provider/model calls. No new validation or model retries were added.',
'', 'The Haiku run used a separate SQLite snapshot with all tile drafts/stories removed. Existing discovered-place/enrichment and street-geometry source caches were retained. The live database and live model configuration were not changed.',
'', 'A temporary loopback adapter explicitly sent `thinking.type=disabled` for pinned `claude-haiku-5-5`, removing the CLI context edit incompatible with disabled thinking. Only model/mode/status and thinking-block counts were recorded from API traffic; credentials were forwarded only to Anthropic and not read or saved.',
'', '| Measure | Earlier replaceable-plan Sonnet walk | Haiku thinking off |','|---|---:|---:|',
`| Cold blocks entered | ${before.coldBlocks} | ${after.coldBlocks} |`,
`| Full story ready on entry | ${before.fullReadyOnEntry}/${before.blocksEntered} | ${after.fullReadyOnEntry}/${after.blocksEntered} |`,
`| Opening ready on entry | ${before.openingReadyOnEntry}/${before.blocksEntered} | ${after.openingReadyOnEntry}/${after.blocksEntered} |`,
`| Distinct blocks requested | ${before.requested} | ${after.requested} |`,
`| Maximum phone plan | ${before.maxPlanSize} | ${after.maxPlanSize} |`,
`| Peak waiting jobs | 2 | ${peak('queued')} |`,
`| Peak admitted work including discovery | 5 | ${peak('inflight')} |`,
'', '| Block | Time on block | Opening relative to entry | Researched continuation relative to entry | Full story relative to entry |',
'|---|---:|---:|---:|---:|'];
for(const b of after.blocks)lines.push(`| ${b.name??b.id} | ${s(b.dwellS)} | ${s(b.openingLateS)} | ${s(b.researchedLateS)} | ${s(b.fullLateS)} |`);
lines.push('', 'Negative means ready before entry. Researched continuation uses the first delivered segment with index greater than zero; it conservatively excludes the initial hook. If a hook fails, this measures the second researched segment. For complete cached guides received without segment replay, full delivery is a conservative upper bound on continuation delivery. Missing delivery after a plan changes does not mean the server never completed and cached the old block.',
'', `API audit: ${api.length} completed requests; ${api.filter(r=>r.model!=='claude-haiku-5-5'||r.thinking?.type!=='disabled').length} unexpected model/mode requests; ${api.reduce((n,r)=>n+r.thinkingBlocks,0)} thinking blocks observed; ${api.filter(r=>r.status>=400).length} HTTP errors.`,
'', 'These are single runs at different times; real web-search paths and provider latency vary. Readiness measures text delivery, not audible playback, Kokoro synthesis or hardware GPS. This does not verify that a 600–900 word story fits into every short block.');
writeFileSync(new URL('./pace-haiku-results.md',import.meta.url),lines.join('\n')+'\n');
