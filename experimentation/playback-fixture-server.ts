// Replay an already-generated Haiku guide to the real app, without model/provider requests.
// Wait until the opening has completed, then stream the researched continuation.
import {appendFileSync,writeFileSync} from 'node:fs';
const guide=await Bun.file('/tmp/tours-playback-guide.json').json();
const file=new URL('./playback-simulator.events.jsonl',import.meta.url);writeFileSync(file,'');
const sessions=new Set<any>();let started=false,continued=false;
function log(event:string,data:any){appendFileSync(file,JSON.stringify({ts:new Date().toISOString(),event,...data})+'\n');console.log(event,JSON.stringify(data));}
function send(ws:any,msg:any){if(ws.readyState===1){ws.send(JSON.stringify(msg));log('sent',{type:msg.t,index:msg.index});}}
function continuation(){if(continued)return;continued=true;
 guide.story.slice(1).forEach((part:any,i:number)=>setTimeout(()=>{for(const ws of sessions)send(ws,{t:'story_part',tile_id:guide.tile_id,index:i+1,part});},2000+i*400));
 setTimeout(()=>{for(const ws of sessions){send(ws,{t:'tile_ready',tile_id:guide.tile_id,guide});send(ws,{t:'tile_ready',tile_id:guide.tile_id,guide});}},2000+guide.story.length*400);
}
const server=Bun.serve({hostname:'127.0.0.1',port:8791,async fetch(req,srv){
 const path=new URL(req.url).pathname;
 if(path==='/ws'){srv.upgrade(req);return;}
 if(path==='/health')return Response.json({ok:true,started,continued,parts:guide.story.length});
 if(path==='/api/telemetry'&&req.method==='POST'){
  const body=await req.json();for(const e of body.events??[]){log('client',{device:body.device,...e});
   if(e.event==='playback.complete'&&e.data?.key===`story:${guide.tile_id}:0`)continuation();
  }return Response.json({ok:true});
 }
 return new Response('fixture',{status:404});
},websocket:{open(ws){sessions.add(ws);log('connected',{});},close(ws){sessions.delete(ws);},message(ws,raw){
 const m=JSON.parse(String(raw));log('received',{type:m.t,lat:m.lat,lng:m.lng,tile_ids:m.tile_ids});
 if(m.t==='hello'){send(ws,{t:'welcome',device_id:m.device_id,server_time:Date.now(),tile_plan:true,research_time_s:120});send(ws,{t:'areas',areas:[guide.area]});}
 if((m.t==='tile_request'&&m.tile_id===guide.tile_id)||(m.t==='tile_plan'&&m.tile_ids.includes(guide.tile_id))){
  if(!started){started=true;send(ws,{t:'tile_ready',tile_id:guide.tile_id,guide:{...guide,story:[],draft:true}});setTimeout(()=>send(ws,{t:'story_part',tile_id:guide.tile_id,index:0,part:guide.story[0]}),300);}
 }
}}});
log('fixture',{port:server.port,tileId:guide.tile_id,parts:guide.story.length});
