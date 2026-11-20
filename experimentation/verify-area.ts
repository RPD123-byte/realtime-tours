// Run against a development server: bun experimentation/verify-area.ts [ws://localhost:8788/ws]
import { areaIdAt, registerAreas } from "../app/shared/areas";
const url = process.argv[2] ?? "ws://localhost:8788/ws";
const point = {lat:48.865,lng:2.357,acc:5,speed:0,ts:Date.now()};
const start = Date.now();
const timeline: object[] = [];
let id = "", opening = false, replayed = false;
let late: WebSocket | undefined;
const socket = new WebSocket(url);
const timer = setTimeout(()=>{console.error("area integration timed out",timeline);socket.close();late?.close();process.exit(1);},180_000);
function log(event: string, data: object = {}) { const row={event,ms:Date.now()-start,...data}; timeline.push(row); console.log(JSON.stringify(row)); }
socket.onopen = ()=> {
  socket.send(JSON.stringify({t:"hello",device_id:"area-integration",map_source:"apple"}));
  socket.send(JSON.stringify({t:"fix",...point}));
};
socket.onmessage = async event => {
  const msg=JSON.parse(String(event.data));
  if(msg.t==='areas' && !id) {
    registerAreas(msg.areas);id=areaIdAt(point);
    if(!id.startsWith('block-')) throw new Error('No street area at test point');
    log('catalog',{areas:msg.areas.length,id});
    socket.send(JSON.stringify({t:'tile_request',tile_id:id,priority:'high'}));
  }
  if(msg.t==='story_part' && msg.index===0 && !opening) {
    opening=true;log('first-part',{text:msg.part.text});
    late=new WebSocket(url);
    late.onopen=()=>late!.send(JSON.stringify({t:'hello',device_id:'area-integration-late',map_source:'apple',tile_id:id}));
    late.onmessage=event=> {
      const message=JSON.parse(String(event.data));
      if(message.t==='story_part' && message.index===0) {replayed=true;log('opening-replayed');late!.close();}
    };
  }
  if(msg.t==='tile_ready') {
    if(msg.guide.tile_id!==id || msg.guide.area?.id!==id) throw new Error('Area identity lost');
    log(msg.guide.draft?'draft':'complete',{places:msg.guide.places.length,parts:msg.guide.story?.length??0});
    if(!msg.guide.draft) {
      if(!opening || !replayed) throw new Error('Missing opening or late-subscriber replay');
      await Bun.write(new URL('./area-integration.json',import.meta.url),JSON.stringify({timeline,guide:msg.guide},null,2));
      clearTimeout(timer);socket.close();late?.close();
    }
  }
  if(msg.t==='tile_status' && msg.state==='failed') throw new Error(msg.detail);
};
