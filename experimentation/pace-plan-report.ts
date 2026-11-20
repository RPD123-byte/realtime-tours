import {readFileSync,writeFileSync} from 'node:fs';
const read=(name:string)=>JSON.parse(readFileSync(new URL(`./pace-${name}.json`,import.meta.url),'utf8'));
const before=read('walk'),after=read('walk-plan');
const queue=(name:string)=>readFileSync(new URL(`./pace-${name}.queue.jsonl`,import.meta.url),'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
const peak=(name:string,field:string)=>Math.max(...queue(name).map(r=>Array.isArray(r[field])?r[field].length:r[field]));
const s=(x:number|null)=>x==null?'not received':`${x.toFixed(1)} s`;
const lines=['# Replaceable queue: cold Paris walk rerun','',
'Both runs used the same 642 m route at 1.4 m/s with an empty phone cache and eight cold street blocks.',
'The rerun used a separate SQLite snapshot with generated drafts/stories cleared and existing map/source caches retained. The live cache was not deleted.',
'The earlier baseline ran on the shared live server; the rerun used an isolated server with the same two-worker setting. These are single runs on different days, not a controlled repeated benchmark.','',
'| Measure | Earlier walk | Replaceable plan |','|---|---:|---:|',
`| Full story ready on entry | ${before.fullReadyOnEntry}/${before.blocksEntered} | ${after.fullReadyOnEntry}/${after.blocksEntered} |`,
`| Opening ready on entry | ${before.openingReadyOnEntry}/${before.blocksEntered} | ${after.openingReadyOnEntry}/${after.blocksEntered} |`,
`| Distinct block requests | ${before.requested} | ${after.requested} |`,
`| Peak waiting jobs | ${peak('walk','queued')} | ${peak('walk-plan','queued')} |`,
`| Peak admitted work, including discovery | ${peak('walk','inflight')} | ${peak('walk-plan','inflight')} |`,
`| Maximum phone plan size | unlimited | ${after.maxPlanSize} |`,'',
'Queue semantics changed: the new scheduler bounds discovery and writing together; the earlier waiting queue counted narrative jobs while discovery could accumulate separately.',
'Running stale work is allowed to finish, so the three-block current plan can coexist with earlier running jobs.','',
'| Block | Time on block | Full story relative to entry | Opening relative to entry |','|---|---:|---:|---:|'];
for(const b of after.blocks)lines.push(`| ${b.name??b.id} | ${s(b.dwellS)} | ${s(b.fullLateS)} | ${s(b.openingLateS)} |`);
lines.push('','Negative times mean ready before entry. After a plan removes an old block, the phone unsubscribes from it, so a missing full delivery does not mean the server never finished and cached that story.','',
'The queue no longer accumulates previous predictions. Full-story readiness remains incomplete on cold starts and some later blocks. The run measures actual app request/store logic and real providers/model generation, but not phone audio, Kokoro synthesis or physical GPS.');
writeFileSync(new URL('./pace-plan-results.md',import.meta.url),lines.join('\n')+'\n');
