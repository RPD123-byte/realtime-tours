import { Database } from "bun:sqlite";
import { tileIdAt } from "../app/shared/geo";
import { strict as assert } from "node:assert";
const token = process.env.TOURS_TOKEN;
if (!token) throw new Error("Run with --env-file=server/.env");
const db = new Database(new URL("../server/data/tours.sqlite", import.meta.url).pathname, { readonly: true });
const positions = db.query("SELECT lat, lng FROM osm_raw WHERE lat BETWEEN 55.675 AND 55.69 AND lng BETWEEN 12.57 AND 12.59 LIMIT 3000").all() as {lat:number;lng:number}[];
const ids = [...new Set(positions.map(p => tileIdAt(p.lat,p.lng)))];
const id = ids.find(id => !db.query("SELECT 1 FROM tiles WHERE tile_id=? AND status='ready'").get(id));
assert(id, "No uncached tile in the test area");
const start = Date.now();
function phone(device: string) {
  return new Promise<{quick:number;full:number;generated:number}>((resolve,reject) => {
    const ws = new WebSocket("ws://127.0.0.1:8787/ws");
    let quick = 0;
    const timeout = setTimeout(() => { ws.close(); reject(new Error('Full guide timed out')); }, 300_000);
    ws.onopen=()=>ws.send(JSON.stringify({t:'hello',device_id:device,token,tile_id:id}));
    ws.onmessage=event=>{
      const m=JSON.parse(String(event.data));
      if(m.t==='tile_ready') {
        if(m.guide.draft) { quick ||= Date.now()-start; console.log(device,'quick guide:',quick,'ms'); }
        else { clearTimeout(timeout); ws.close(); assert(m.guide.places.length); resolve({quick,full:Date.now()-start,generated:m.guide.generated_ms}); }
      }
      if(m.t==='tile_status' && m.state==='failed') { clearTimeout(timeout);ws.close();reject(new Error(m.detail)); }
    };
    ws.onerror=()=>{ clearTimeout(timeout);ws.close();reject(new Error('WebSocket failed')); };
  });
}
console.log('Testing one uncached tile with two concurrent phones:',id);
const [a,b]=await Promise.all([phone('live-smoke-a'),phone('live-smoke-b')]);
assert.equal(a.generated,b.generated);
assert(a.quick && b.quick);
console.log('Both phones received the shared full guide:',JSON.stringify({a,b}));
