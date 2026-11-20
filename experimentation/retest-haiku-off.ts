// Real model calls, unchanged tour prompts. Sequential trials, with request settings audited locally.
import {Database} from 'bun:sqlite';
import {mkdirSync} from 'node:fs';
import {registerAreas} from '../app/shared/areas';
import {writeNarrative} from '../server/src/story';
import {runClaude,streamClaude} from '../server/src/claude';
import type {OsmPlace} from '../server/src/osm';
import type {Enriched} from '../server/src/enrich';

const dir=new URL('./model-retest-off/',import.meta.url);mkdirSync(dir,{recursive:true});
const database=new Database('/tmp/tours-plan-cold.sqlite',{readonly:true});
const ids=['block-0db0bb321271f112','block-86d50590b9f6bfc6'];
const fixtures=ids.map(id=>{
 const row=database.query('SELECT guide_json FROM tiles WHERE tile_id=?').get(`apple/${id}`) as any;
 const guide=JSON.parse(row.guide_json);registerAreas([guide.area]);
 const ranked=[...guide.places].sort((a,b)=>(b.notability??0)-(a.notability??0));
 const src=new Map(ranked.map(p=>{const r=database.query('SELECT osm_json,enriched_json FROM places WHERE id=?').get(p.id) as any;return [p.id,{tags:JSON.parse(r.osm_json),e:r.enriched_json?JSON.parse(r.enriched_json):{}}];}));
 const places:OsmPlace[]=ranked.map(p=>({id:p.id,name:p.name,lat:p.lat,lng:p.lng,tags:src.get(p.id)!.tags,kind:`place=${p.category}`,icon:p.icon,score:p.notability??0}));
 const enrichment=new Map<string,Enriched>(ranked.map(p=>[p.id,src.get(p.id)!.e]));
 return {id,area:guide.area,places,enrichment};
});database.close();
await Bun.write(new URL('fixtures.json',dir),JSON.stringify(fixtures.map(f=>({...f,enrichment:[...f.enrichment]})),null,2));
const configs=[{name:'haiku55-off',model:'claude-haiku-5-5',label:'Haiku 5.5 — API thinking disabled'}];
let current:any=null;const rows:any[]=[];const api:any[]=[];
const proxy=Bun.serve({hostname:'127.0.0.1',port:8792,idleTimeout:255,async fetch(req){
 const url=new URL(req.url);let body=req.method==='POST'?await req.text():undefined;
 let capture:any;
 if(body&&url.pathname==='/v1/messages'){
  const j=JSON.parse(body);
  j.thinking={type:'disabled'};
  if(j.context_management?.edits)j.context_management.edits=j.context_management.edits.filter((e:any)=>!e.type?.startsWith('clear_thinking'));
  if(j.context_management?.edits?.length===0)delete j.context_management;
  body=JSON.stringify(j);const messages=JSON.stringify(j.messages);
  const phase=messages.includes('Write ONLY one opening hook')?'opening':messages.includes('What web research found for this block')?'writing':'research';
  capture={trial:current?.name,block:current?.block,phase,model:j.model,thinking:j.thinking??null,effort:j.output_config?.effort??null,thinkingBlocks:0,at:new Date().toISOString()};api.push(capture);
 }
 const headers=new Headers(req.headers);headers.delete('host');headers.delete('content-length');
 const response=await fetch(`https://api.anthropic.com${url.pathname}${url.search}`,{method:req.method,headers,body,signal:req.signal,redirect:'manual'});
 if(capture)capture.status=response.status;
 const output=new Headers(response.headers);output.delete('content-encoding');output.delete('content-length');
 let responseBody=response.body;
 if(capture&&responseBody){
  let buffer='';const decoder=new TextDecoder();
  responseBody=responseBody.pipeThrough(new TransformStream({transform(chunk,controller){
   controller.enqueue(chunk);buffer+=decoder.decode(chunk,{stream:true});
   let nl;while((nl=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,nl);buffer=buffer.slice(nl+1);
    if(line.startsWith('data: ')){try{const event=JSON.parse(line.slice(6));if(event.type==='content_block_start'&&['thinking','redacted_thinking'].includes(event.content_block?.type))capture.thinkingBlocks++;}catch{}}
   }
  }}));
 }
 return new Response(responseBody,{status:response.status,headers:output});
}});
process.env.ANTHROPIC_BASE_URL='http://127.0.0.1:8792';
process.env.NARRATIVE_THINKING='off';process.env.NARRATIVE_EFFORT='low';
function save(){return Promise.all([
 Bun.write(new URL('results.json',dir),JSON.stringify(rows,null,2)),
 Bun.write(new URL('api-settings.json',dir),JSON.stringify(api,null,2)),
]);}
try{
 for(let f=0;f<fixtures.length;f++){
  // Reverse order on the second block to reduce systematic warm-up/order bias.
  const order=f===0?configs:[...configs].reverse();
  for(const c of order){
   const fixture=fixtures[f];current={name:c.name,block:fixture.id};
   const start=Date.now();let firstPartMs:number|undefined,firstResearchedPartMs:number|undefined,firstOpeningText='';
   const phases:any={};let streamIndex=0;let findings:any[]=[];
   console.log(JSON.stringify({event:'trial-start',...current,model:c.model}));
   try{
    const res=await writeNarrative(fixture.id,fixture.places,fixture.enrichment,(part,i)=>{
     if(firstPartMs==null){firstPartMs=Date.now()-start;firstOpeningText=part.text;}
     if(i>0&&firstResearchedPartMs==null)firstResearchedPartMs=Date.now()-start;
    },{
     model:c.model,
     search:(async(...args:Parameters<typeof runClaude>)=>{const r=await runClaude(...args);phases.research={ms:r.ms,models:r.models,searches:r.webSearches,turns:r.turns};findings=r.output?.findings??[];return r;}) as typeof runClaude,
     stream:(async(prompt:string,opts:Parameters<typeof streamClaude>[1])=>{const phase=streamIndex++===0?'opening':'writing';const r=await streamClaude(prompt,opts);phases[phase]={ms:r.ms,firstTextMs:r.firstTextMs,thoughtMs:r.thoughtMs,model:r.model};return r;}) as typeof streamClaude,
    });
    const text=res.parts.map(p=>p.text).join(' '), words=text.split(/\s+/).length;
    const trial={...current,model:c.model,label:c.label,phases,firstPartMs,firstResearchedPartMs,totalMs:Date.now()-start,words,parts:res.parts.length,taggedParts:res.parts.filter(p=>p.place_id).length,searches:res.webSearches,costUsd:res.costUsd,findings:findings.length,sourcedFindings:findings.filter(x=>/^https?:\/\//.test(x.source??'')).length,
     spokenUrls:/https?:\/\//i.test(text),metaNarration:/\b(my research|sources:|according to my search|I couldn't verify)\b/i.test(text),firstOpeningText,story:res.parts,research:findings};
    rows.push(trial);console.log(JSON.stringify({event:'trial-done',...current,firstPartMs,firstResearchedPartMs,totalMs:trial.totalMs,words,findings:findings.length,searches:res.webSearches}));
   }catch(error){rows.push({...current,model:c.model,error:String(error),totalMs:Date.now()-start,phases});console.log(JSON.stringify({event:'trial-error',...current,error:String(error)}));}
   await save();
  }
 }
}finally{await save();proxy.stop(true);}
