// Capture queue contention during a pace run without collecting other devices' locations.
import {appendFileSync,existsSync,readFileSync} from 'node:fs';
const name=process.argv[2]??'walk';
const url=process.argv[3]??'http://localhost:8787';
const file=new URL(`./pace-${name}.queue.jsonl`,import.meta.url);
for(;;){
 const response=await fetch(`${url}/api/status`,{signal:AbortSignal.timeout(5000)});
 const {queue}=await response.json();
 appendFileSync(file,JSON.stringify({ts:new Date().toISOString(),...queue})+'\n');
 const events=new URL(`./pace-${name}.events.jsonl`,import.meta.url);
 if(existsSync(events)&&readFileSync(events,'utf8').includes('"event":"route-finished"'))break;
 await Bun.sleep(20000);
}
