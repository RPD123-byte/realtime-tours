import {existsSync,readFileSync,writeFileSync} from 'node:fs';
const lines=['# Paris route pacing test','',
'Real wall-clock runs over a 642 m Apple Maps walking route: Réaumur–Sébastopol → Arts et Métiers → Rue Beaubourg.',
'The runner uses the actual app store and live WebSocket/server. Native React/config/storage boundaries are stubbed, with an empty phone cache.',
'No future route information is given to the prefetch logic; it sees only the current GPS fix, speed and course.',
'These measure text readiness, not audible onset or Kokoro synthesis. The server is shared with connected phones.',''];
for(const name of ['walk','bike']){
 const path=new URL(`./pace-${name}.json`,import.meta.url);if(!existsSync(path))continue;
 const p=JSON.parse(readFileSync(path,'utf8'));const cold=p.blocks.filter((b:any)=>!b.cachedAtStart);
 const eligible=cold.filter((b:any)=>b.requestedLeadS>=p.researchTimeS+30);
 lines.push(`## ${name}: ${p.mps} m/s`,'',
 `Duration: ${p.elapsedS.toFixed(1)} s including the 10-second observation tail. Full stories ready on entry: ${p.fullReadyOnEntry}/${p.blocksEntered}. Openings ready on entry: ${p.openingReadyOnEntry}/${p.blocksEntered}.`,
 `Cold blocks: ${cold.length}; cold full-ready-on-entry: ${cold.filter((b:any)=>b.fullAtEntry).length}. Cold blocks requested at least ${p.researchTimeS+30} s ahead: ${eligible.length}; ready on entry: ${eligible.filter((b:any)=>b.fullAtEntry).length}.`,
 `Total distinct areas requested: ${p.requested}. Research-time setting: ${p.researchTimeS} s. Server at start: ${p.serverAtStart.queue.running} running, ${p.serverAtStart.queue.queued.length} queued.`,
 '', '| Block | Warm at start | Time on block | Request lead | Full ready relative to entry | Opening relative to entry |',
 '|---|---|---:|---:|---:|---:|');
 const s=(x:number|null)=>x==null?'not received':`${x.toFixed(1)} s`;
 for(const b of p.blocks)lines.push(`| ${b.name??b.id} | ${b.cachedAtStart?'yes':'no'} | ${s(b.dwellS)} | ${s(b.requestedLeadS)} | ${s(b.fullLateS)} | ${s(b.openingLateS)} |`);
 lines.push('','Negative arrival times mean ready before entry. Missing arrivals are bounded by when observation stopped, not proof they never complete.','');
 const qfile=new URL(`./pace-${name}.queue.jsonl`,import.meta.url);
 if(existsSync(qfile)){
  const q=readFileSync(qfile,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
  lines.push(`Observed queue peak: ${Math.max(...q.map(r=>r.queued.length))} waiting for narrative workers; ${Math.max(...q.map(r=>r.inflight.length))} total blocks in progress across discovery/research.`, '');
 }
}
writeFileSync(new URL('./pace-results.md',import.meta.url),lines.join('\n')+'\n');
