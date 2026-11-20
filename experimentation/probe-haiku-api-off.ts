// Check the API-supported disabled mode separately from the CLI's model capability rules.
import {streamClaude} from '../server/src/claude';
import {narrativePrompt} from '../server/src/story';
import {partStream} from '../server/src/storyspec';
import {registerAreas} from '../app/shared/areas';
const dir=new URL('./model-retest/',import.meta.url);
const fixture=(await Bun.file(new URL('fixtures.json',dir)).json())[0];registerAreas([fixture.area]);
const full=await Bun.file(new URL('results.json',dir)).json();
const findings=full.find((r:any)=>r.name==='sonnet55-low'&&r.block===fixture.id).research;
let request:any;
const proxy=Bun.serve({hostname:'127.0.0.1',port:8793,idleTimeout:255,async fetch(req){
 const url=new URL(req.url);let body=req.method==='POST'?await req.text():undefined;
 if(body&&url.pathname==='/v1/messages'){
  const j=JSON.parse(body);
  j.thinking={type:'disabled'};
  if(j.context_management?.edits) j.context_management.edits=j.context_management.edits.filter((e:any)=>!e.type?.startsWith('clear_thinking'));
  if(j.context_management?.edits?.length===0) delete j.context_management;
  body=JSON.stringify(j);request={model:j.model,thinking:j.thinking,effort:j.output_config?.effort??null};
  console.log(JSON.stringify(request));
 }
 const headers=new Headers(req.headers);headers.delete('host');headers.delete('content-length');
 const res=await fetch(`https://api.anthropic.com${url.pathname}${url.search}`,{method:req.method,headers,body,signal:req.signal,redirect:'manual'});
 if(request)request.status=res.status;
 const output=new Headers(res.headers);output.delete('content-encoding');output.delete('content-length');
 return new Response(res.body,{status:res.status,headers:output});
}});
process.env.ANTHROPIC_BASE_URL='http://127.0.0.1:8793';process.env.NARRATIVE_THINKING='off';process.env.NARRATIVE_EFFORT='low';
try{
 const start=Date.now();let firstPartMs:number|undefined;
 const parser=partStream(new Set<string>(fixture.places.map((p:any)=>p.id)),()=>{firstPartMs??=Date.now()-start;});
 const res=await streamClaude(narrativePrompt(fixture.id,fixture.places.slice(0,70),new Map(fixture.enrichment),findings,[],false),{model:'claude-haiku-5-5',tools:'',timeoutMs:60000,onText:t=>parser.push(t)});
 const parts=parser.end();
 const result={request,firstPartMs,totalMs:res.ms,firstTextMs:res.firstTextMs,thoughtMs:res.thoughtMs,thinkingTokens:res.thinkingTokens,model:res.model,words:parts.map(p=>p.text).join(' ').split(/\s+/).length,parts};
 console.log(JSON.stringify({...result,parts:parts.length}));
 await Bun.write(new URL('haiku55-api-disabled.json',dir),JSON.stringify(result,null,2));
}catch(error){console.log(JSON.stringify({request,error:String(error)}));await Bun.write(new URL('haiku55-api-disabled.json',dir),JSON.stringify({request,error:String(error)},null,2));}
finally{proxy.stop(true);}
