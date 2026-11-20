// Isolated model experiment: forwards CLI-authenticated requests only to Anthropic.
// Never reads or saves credentials. The live app's model/config/cache are not changed.
import {appendFileSync,writeFileSync} from 'node:fs';
const file=new URL('./pace-walk-haiku.api.jsonl',import.meta.url);writeFileSync(file,'');
const proxy=Bun.serve({hostname:'127.0.0.1',port:8793,idleTimeout:255,async fetch(req){
 const url=new URL(req.url);let body=req.method==='POST'?await req.text():undefined;
 let capture:any;
 if(body&&url.pathname==='/v1/messages'){
  const j=JSON.parse(body);
  if(j.model!=='claude-haiku-5-5')return new Response('unexpected model in isolated Haiku experiment',{status:400});
  j.thinking={type:'disabled'};
  if(j.context_management?.edits)j.context_management.edits=j.context_management.edits.filter((e:any)=>!e.type?.startsWith('clear_thinking'));
  if(j.context_management?.edits?.length===0)delete j.context_management;
  body=JSON.stringify(j);capture={ts:new Date().toISOString(),model:j.model,thinking:j.thinking,effort:j.output_config?.effort,thinkingBlocks:0};
 }
 const headers=new Headers(req.headers);headers.delete('host');headers.delete('content-length');
 const response=await fetch(`https://api.anthropic.com${url.pathname}${url.search}`,{method:req.method,headers,body,signal:req.signal,redirect:'manual'});
 const output=new Headers(response.headers);output.delete('content-encoding');output.delete('content-length');
 let responseBody=response.body;
 if(capture){capture.status=response.status;
  if(responseBody){let buffer='';const decoder=new TextDecoder();responseBody=responseBody.pipeThrough(new TransformStream({transform(chunk,controller){
   controller.enqueue(chunk);buffer+=decoder.decode(chunk,{stream:true});let nl;
   while((nl=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,nl);buffer=buffer.slice(nl+1);if(line.startsWith('data: ')){try{const e=JSON.parse(line.slice(6));if(e.type==='content_block_start'&&['thinking','redacted_thinking'].includes(e.content_block?.type))capture.thinkingBlocks++;}catch{}}}
  },flush(){appendFileSync(file,JSON.stringify(capture)+'\n');}}));}
  else appendFileSync(file,JSON.stringify(capture)+'\n');
 }
 return new Response(responseBody,{status:response.status,headers:output});
}});
const child=Bun.spawn(['bun','--env-file=server/.env','server/src/server.ts'],{stdout:'inherit',stderr:'inherit',env:{...process.env,PORT:'8790',TOURS_DB_PATH:'/tmp/tours-haiku-walk.sqlite',NARRATIVE_MODEL:'claude-haiku-5-5',CLAUDE_MODEL:'claude-haiku-5-5',NARRATIVE_THINKING:'off',NARRATIVE_EFFORT:'low',ANTHROPIC_BASE_URL:'http://127.0.0.1:8793',CLAUDE_CONCURRENCY:'2',RESEARCH_TIME_S:'120'}});
process.on('SIGTERM',()=>{child.kill();proxy.stop(true);process.exit(0);});
await child.exited;proxy.stop(true);
