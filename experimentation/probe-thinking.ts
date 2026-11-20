// Inspect only model/thinking/effort fields on our own CLI requests. Credentials are forwarded only to Anthropic and never logged.
import {mkdirSync} from 'node:fs';
mkdirSync(new URL('./model-retest/',import.meta.url),{recursive:true});
let label=''; const requests: object[]=[];
const proxy=Bun.serve({hostname:'127.0.0.1',port:8791,async fetch(req){
 const url=new URL(req.url);const body=req.method==='POST'?await req.text():undefined;
 if(body&&url.pathname==='/v1/messages'){
  const j=JSON.parse(body);const row={label,model:j.model,thinking:j.thinking??null,effort:j.output_config?.effort??null,stream:j.stream};
  requests.push(row);console.log(JSON.stringify(row));
 }
 const headers=new Headers(req.headers);headers.delete('host');headers.delete('content-length');
 const response=await fetch(`https://api.anthropic.com${url.pathname}${url.search}`,{method:req.method,headers,body,signal:req.signal,redirect:'manual'});
 const output=new Headers(response.headers);output.delete('content-encoding');output.delete('content-length');
 return new Response(response.body,{status:response.status,headers:output});
}});
try{
 for(const model of ['claude-haiku-4-5','haiku','sonnet']){
  label=model;
  const env={...process.env,ANTHROPIC_BASE_URL:'http://127.0.0.1:8791',MAX_THINKING_TOKENS:'0',CLAUDE_CODE_EFFORT_LEVEL:'low'};
  delete env.CLAUDE_CODE_DISABLE_THINKING;
  const start=Date.now();
  const p=Bun.spawn(['claude','-p','Reply with the single word ready.','--model',model,'--effort','low','--settings','{"alwaysThinkingEnabled":false}','--output-format','stream-json','--include-partial-messages','--verbose','--tools','','--setting-sources','project','--strict-mcp-config','--no-session-persistence','--disable-slash-commands'],{cwd:new URL('../server/data/claude-cwd/',import.meta.url).pathname,env,stdout:'pipe',stderr:'pipe'});
  const timer=setTimeout(()=>p.kill(),90_000);
  const [stdout,stderr,code]=await Promise.all([new Response(p.stdout).text(),new Response(p.stderr).text(),p.exited]);clearTimeout(timer);

  const rows=stdout.split('\n').filter(Boolean).flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}});
  const result=rows.find(r=>r.type==='result');
  console.log(JSON.stringify({probe:model,ms:Date.now()-start,code,models:Object.keys(result?.modelUsage??{}),thinkingBlocks:rows.filter(r=>r.type==='stream_event'&&r.event?.type==='content_block_start'&&r.event.content_block?.type==='thinking').length,error:code?(stderr||result?.result||'').slice(0,300):undefined}));
 }
}finally{await Bun.write(new URL('./model-retest/request-settings.json',import.meta.url),JSON.stringify(requests,null,2));proxy.stop(true);}
