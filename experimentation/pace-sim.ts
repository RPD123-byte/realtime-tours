// Actual app store + real server. Only the native config/cache/React boundaries are replaced for Bun.
// bun experimentation/pace-sim.ts --mps 1.4 --name walk
import { mock } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { pointAlong, routeLength, type Route } from "../app/shared/geo";
import { GUIDE_VERSION, type ServerMsg } from "../app/shared/types";

const args=Object.fromEntries(process.argv.slice(2).reduce<string[][]>((out,arg,i,all)=>arg.startsWith('--')?[...out,[arg.slice(2),all[i+1]]]:out,[]));
const mps=Number(args.mps??1.4), name=args.name??'walk';
if(!Number.isFinite(mps)||mps<=0)throw new Error('positive --mps required');
const url=args.url??'ws://localhost:8787/ws';
const route=JSON.parse(readFileSync(new URL('./pace-route.json',import.meta.url),'utf8')) as Route;
const length=routeLength(route), started=Date.now();
const eventsFile=new URL(`./pace-${name}.events.jsonl`,import.meta.url);
const reportFile=new URL(`./pace-${name}.json`,import.meta.url);
writeFileSync(eventsFile,'');
const db=new Database(args.db ?? new URL('../server/data/tours.sqlite',import.meta.url).pathname,{readonly:true});
const cached=new Set((db.query("SELECT tile_id FROM tiles WHERE status='ready' AND json_extract(guide_json,'$.content_version')=?").all(GUIDE_VERSION) as {tile_id:string}[]).map(r=>r.tile_id.replace(/^apple\//,'')));
db.close();
const serverBase=url.replace(/^ws/,'http').replace(/\/ws$/,'');
const serverAtStart=await (await fetch(`${serverBase}/api/status`)).json();
const timings=new Map<string,{requested?:number;draft?:number;opening?:number;researched?:number;full?:number;words?:number;parts?:number;name?:string;failures:string[]}>();
const visits:{id:string;entered:number;left?:number;meters:number;cachedAtStart:boolean;fullAtEntry:boolean;openingAtEntry:boolean}[]=[];
const now=()=>Date.now()-started;
let planIds = new Set<string>();
let maxPlanSize = 0;
let planReplacements = 0;
let current='',meters=0,researchTimeS:number|undefined,ready=false,finished=false;
function log(event:string,data:object={}){const row={event,ms:now(),...data};appendFileSync(eventsFile,JSON.stringify(row)+'\n');console.log(JSON.stringify(row));}
function info(id:string){if(!timings.has(id))timings.set(id,{failures:[]});return timings.get(id)!;}
function incoming(m:ServerMsg){
 if(m.t==='welcome'){ready=true;researchTimeS=m.research_time_s;log('welcome',{researchTimeS});}
 if(m.t==='story_part'){const t=info(m.tile_id);if(m.index>0&&t.researched==null){t.researched=now();log('researched',{id:m.tile_id});}if(t.opening==null){t.opening=now();log('opening',{id:m.tile_id});}}
 if(m.t==='tile_ready'){
  const t=info(m.tile_id);t.name=m.guide.area?.name;
  if(m.guide.draft){if(t.draft==null){t.draft=now();log('draft',{id:m.tile_id});}}
  else if(t.full==null){t.full=now();t.opening??=t.full;t.words=(m.guide.story??[]).reduce((n,p)=>n+p.text.split(/\s+/).length,0);t.parts=m.guide.story?.length??0;log('full',{id:m.tile_id,words:t.words});}
 }
 if(m.t==='tile_status'&&m.state==='failed'){info(m.tile_id).failures.push(m.detail??'failed');log('failed',{id:m.tile_id,detail:m.detail});}
}
const NativeSocket=globalThis.WebSocket;
class ObservedSocket extends NativeSocket {
 constructor(target:string){super(target);this.addEventListener('message',event=>{incoming(JSON.parse(String(event.data)));queueMicrotask(checkEntry);});}
 send(payload:string){
  const m=JSON.parse(payload);
  if(m.t==='tile_plan'){
    maxPlanSize=Math.max(maxPlanSize,m.tile_ids.length);planReplacements++;
    log('plan',{ids:m.tile_ids});
    for(const id of m.tile_ids)if(!planIds.has(id)){const t=info(id);if(t.requested==null){t.requested=now();log('request',{id,priority:id===m.tile_ids[0]?'high':'normal'});}}
    planIds=new Set(m.tile_ids);
  }
  if(m.t==='tile_request'){const t=info(m.tile_id);if(t.requested==null){t.requested=now();log('request',{id:m.tile_id,priority:m.priority});}}
  super.send(payload);
 }
}
globalThis.WebSocket=ObservedSocket as typeof WebSocket;
mock.module('expo-constants',()=>({default:{expoConfig:{extra:{serverUrl:url,placeProvider:'apple'}}}}));
mock.module('react',()=>({useSyncExternalStore:(_subscribe:unknown,get:()=>unknown)=>get()}));
mock.module('../app/src/lib/cache',()=>({cacheGuide(){},cachedGuides:()=>[],deviceId:()=>`pace-${name}-${started}`}));
mock.module('../app/src/lib/diagnostics',()=>({startDiagnostics(){},recordDiagnostic(){}}));
const store=await import('../app/src/lib/store');
function checkEntry(){
 const state=store.getState(),id=state.tileId;
 if(!id||id===current||finished)return;
 const time=state.enteredAt!=null?state.enteredAt-started:now();
 if(visits.length)visits.at(-1)!.left=time;
 const t=info(id);current=id;
 const visit={id,entered:time,meters:Math.round(meters),cachedAtStart:cached.has(id),fullAtEntry:t.full!=null&&t.full<=time,openingAtEntry:t.opening!=null&&t.opening<=time};
 visits.push(visit);log('enter',visit);
}
function summary(){
 const rows=visits.map(v=>{const t=info(v.id);const researched=t.researched??((t.parts??0)>1?t.full:undefined);return {...v,...t,researched,dwellS:v.left==null?null:(v.left-v.entered)/1000,
  requestedLeadS:t.requested==null?null:(v.entered-t.requested)/1000,
  openingLateS:t.opening==null?null:(t.opening-v.entered)/1000,
  fullLateS:t.full==null?null:(t.full-v.entered)/1000,
  researchedLateS:researched==null?null:(researched-v.entered)/1000,
  readyBeforeLeaving:t.full!=null&&v.left!=null&&t.full<=v.left};});
 const blocks=rows.filter(r=>r.id.startsWith('block-'));
 const result={name,mps,route:route.name,routeMeters:length,elapsedS:now()/1000,researchTimeS,serverAtStart,
  blocksEntered:blocks.length,fullReadyOnEntry:blocks.filter(r=>r.fullAtEntry).length,
  openingReadyOnEntry:blocks.filter(r=>r.openingAtEntry).length,
  researchedReadyOnEntry:blocks.filter(r=>r.researched!=null&&r.researched<=r.entered).length,
  coldBlocks:blocks.filter(r=>!r.cachedAtStart).length,
  coldFullReadyOnEntry:blocks.filter(r=>!r.cachedAtStart&&r.fullAtEntry).length,
  blocks,allVisits:rows,requested:timings.size,maxPlanSize,planReplacements,
  limitation:'Real-time text delivery using actual app store. No phone audio, GPS hardware, or Kokoro synthesis.'};
 writeFileSync(reportFile,JSON.stringify(result,null,2));return result;
}
log('start',{name,mps,route:route.name,meters:Math.round(length),cachedGuides:cached.size});
store.connect();
const connectedAt=Date.now();while(!ready){if(Date.now()-connectedAt>10000)throw new Error('server welcome timeout');await Bun.sleep(50);}
const walkStarted=Date.now();
function tick(){meters=Math.min(length,(Date.now()-walkStarted)/1000*mps);const {pos,heading}=pointAlong(route,meters);store.handleFix({...pos,heading,speed:mps,acc:5,ts:Date.now()});checkEntry();}
tick();
const tickTimer=setInterval(tick,1000);
const checkpoint=setInterval(()=>{summary();log('checkpoint',{meters:Math.round(meters),blocks:visits.filter(v=>v.id.startsWith('block-')).length,requested:timings.size});},30000);
while(meters<length)await Bun.sleep(1000);
clearInterval(tickTimer);tick();finished=true;if(visits.length)visits.at(-1)!.left=now();
log('route-finished',{meters:Math.round(meters)});
// Observe arrivals shortly after the route, while recording entry readiness from the original timestamps.
await Bun.sleep(10000);clearInterval(checkpoint);store.disconnect();const result=summary();
console.log(JSON.stringify({event:'summary',blocksEntered:result.blocksEntered,fullReadyOnEntry:result.fullReadyOnEntry,openingReadyOnEntry:result.openingReadyOnEntry,coldBlocks:result.coldBlocks,coldFullReadyOnEntry:result.coldFullReadyOnEntry,report:reportFile.pathname}));
