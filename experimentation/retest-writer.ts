// Isolate generation speed: every model receives the same facts and the same saved research.
import {registerAreas} from '../app/shared/areas';
import {writeNarrative} from '../server/src/story';
const dir=new URL('./model-retest/',import.meta.url);
const full=await Bun.file(new URL('results.json',dir)).json();
const fixture=(await Bun.file(new URL('fixtures.json',dir)).json())[0];registerAreas([fixture.area]);
const source=full.find((r:any)=>r.block===fixture.id&&r.name==='sonnet55-low'&&r.research?.length>=6);
if(!source)throw new Error('complete the full comparison first');
process.env.NARRATIVE_THINKING='off';process.env.NARRATIVE_EFFORT='low';
const configs=[['haiku45-off','claude-haiku-4-5'],['sonnet5-off','claude-sonnet-5'],['haiku55-low','haiku'],['sonnet55-low','sonnet']];
const rows=[];
for(let round=0;round<2;round++)for(const [name,model]of(round===0?configs:[...configs].reverse())){
 const start=Date.now();let firstPartMs:number|undefined;
 console.log(JSON.stringify({event:'writer-start',round,name,model}));
 try{
  const result=await writeNarrative(fixture.id,fixture.places,new Map(fixture.enrichment),()=>{firstPartMs??=Date.now()-start;},{model,opening:false,
   search:(async()=>({output:{findings:source.research},ms:0,webSearches:0,costUsd:0})) as any});
  const text=result.parts.map(p=>p.text).join(' ');
  const row={round,name,model,firstPartMs,totalMs:Date.now()-start,words:text.split(/\s+/).length,parts:result.parts.length,
   taggedParts:result.parts.filter(p=>p.place_id).length,spokenUrls:/https?:\/\//.test(text),metaNarration:/\b(my research|sources:|according to my search|I couldn't verify)\b/i.test(text),story:result.parts};
  rows.push(row);console.log(JSON.stringify({event:'writer-done',round,name,firstPartMs,totalMs:row.totalMs,words:row.words}));
 }catch(error){rows.push({round,name,model,error:String(error),ms:Date.now()-start});console.log(JSON.stringify({event:'writer-error',name,error:String(error)}));}
 await Bun.write(new URL('writer-results.json',dir),JSON.stringify({researchSource:{block:fixture.id,model:source.model,findings:source.research.length},rows},null,2));
}
