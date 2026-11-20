import {existsSync,readFileSync,writeFileSync} from 'node:fs';
const dir=new URL('./model-retest/',import.meta.url);
const full=JSON.parse(readFileSync(new URL('results.json',dir),'utf8'));
const api=JSON.parse(readFileSync(new URL('api-settings.json',dir),'utf8'));
const s=(x:number|undefined)=>x==null?'—':`${(x/1000).toFixed(1)} s`;
const lines=['# Model retest: thinking controls and tour latency','',
'Same two saved Paris block inputs; same production tour prompts; fresh CLI sessions; full trials run sequentially. Model order was reversed on the second block.',
'Inputs already contain discovered places and enrichment, so these timings exclude place discovery and the research queue. Each full run includes the parallel opening, fresh web research, and researched continuation.',
'Credentials passed through an ephemeral loopback observer only to api.anthropic.com. Only model/thinking/effort/status metadata were saved from API requests. The observer adds the same local hop to every full trial.',
'An initial trial was discarded after a 10-second observer timeout; all reported trials used a 255-second idle timeout.','',
'| Configuration | Block | Opening | Research | Writer | Researched first part | Full result | Words | Searches |',
'|---|---|---:|---:|---:|---:|---:|---:|---:|'];
for(const r of full)lines.push(`| ${r.name} | ${r.block.slice(6,12)} | ${s(r.firstPartMs)} | ${s(r.phases?.research?.ms)} | ${s(r.phases?.writing?.ms)} | ${s(r.firstResearchedPartMs)} | ${s(r.totalMs)} | ${r.words??'error'} | ${r.searches??'—'} |`);
lines.push('','## Verified request settings','',
'| Configuration | Actual models | Thinking modes sent | Thinking blocks observed | HTTP errors |','|---|---|---|---:|---:|');
for(const name of [...new Set(full.map((r:any)=>r.name))]){
 const requests=api.filter((r:any)=>r.trial===name);
 lines.push(`| ${name} | ${[...new Set(requests.map((r:any)=>r.model))].join(', ')} | ${[...new Set(requests.map((r:any)=>r.thinking?.type??'omitted'))].join(', ')} | ${requests.reduce((n:number,r:any)=>n+r.thinkingBlocks,0)} | ${requests.filter((r:any)=>r.status>=400).length} |`);
}
lines.push('','A disabled request is different from adaptive thinking that happened to emit no thinking blocks. Current CLI model aliases resolved to 5.5 and sent adaptive thinking despite the off setting; pinned Haiku 4.5 and Sonnet 5 sent disabled.','',
'## Output checks','',
'| Configuration | Block | Opening words (target 35–55) | Tagged parts | Sourced findings | Spoken URLs | Research meta in speech |','|---|---|---:|---:|---:|---|---|');
for(const r of full)if(!r.error)lines.push(`| ${r.name} | ${r.block.slice(6,12)} | ${r.firstOpeningText?.split(/\s+/).length??0} | ${r.taggedParts} | ${r.sourcedFindings}/${r.findings} | ${r.spokenUrls} | ${r.metaNarration} |`);
const writerPath=new URL('writer-results.json',dir);
if(existsSync(writerPath)){
 const writer=JSON.parse(readFileSync(writerPath,'utf8'));
 lines.push('','## Fixed-research writing comparison','',
 `All writers receive the identical ${writer.researchSource.findings} findings from ${writer.researchSource.model}, with no opening call or web tools. Two rounds, reversed model order in round two.`,
 '', '| Configuration | Round | First part | Complete | Words | Tagged parts |','|---|---:|---:|---:|---:|---:|');
 for(const r of writer.rows)lines.push(`| ${r.name} | ${r.round+1} | ${s(r.firstPartMs)} | ${s(r.totalMs??r.ms)} | ${r.words??'error'} | ${r.taggedParts??'—'} |`);
}
lines.push('','These are small live samples, not a statistical benchmark. Search paths vary across models. Counts and formatting checks do not establish factual accuracy; generated text and findings are retained for review. Latest-model low-effort runs are explicitly not labelled thinking-disabled.');
const offPath=new URL('../model-retest-off/results.json',dir);
if(existsSync(offPath)){
 const off=JSON.parse(readFileSync(offPath,'utf8'));
 const requests=JSON.parse(readFileSync(new URL('../model-retest-off/api-settings.json',dir),'utf8'));
 lines.push('','## Haiku 5.5 with genuine API thinking disabled','',
 'The CLI forces adaptive mode for this model. An isolated loopback adapter set `thinking.type=disabled` and removed the incompatible `clear_thinking` context edit. No credentials were read or saved; requests went only to the Anthropic API. This adapter is an experiment, not part of the running app.',
 '', '| Block | Research | Writer | First researched part | Full result | Words | Sourced findings | Place-linked parts | Opening words |',
 '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
 for(const r of off)lines.push(`| ${r.block.slice(6,12)} | ${s(r.phases.research.ms)} | ${s(r.phases.writing.ms)} | ${s(r.firstResearchedPartMs)} | ${s(r.totalMs)} | ${r.words} | ${r.sourcedFindings}/${r.findings} | ${r.taggedParts} | ${r.firstOpeningText.split(/\s+/).length} |`);
 lines.push('',`${requests.length} audited requests: all disabled, ${requests.reduce((n:number,r:any)=>n+r.thinkingBlocks,0)} thinking blocks, ${requests.filter((r:any)=>r.status>=400).length} HTTP errors.`,
 '', 'A separate identical-research writer probe returned 687 words in 8.1 s, first part 2.4 s, zero thinking tokens. It overlapped a native Haiku adaptive writer run; neither is a strict isolated timing comparison. Full API-disabled trials above ran after the fixed-research series completed.',
 '', 'Interpretation: the previous “no change” conclusion was too strong. Genuine disabled Haiku 5.5 removed tens of seconds of writer thinking. Full-run means: Haiku disabled 46.0 s, Sonnet low 52.3 s, Haiku adaptive 77.5 s, Haiku 4.5 disabled 87.6 s. These are two samples per configuration, with variable web searches and sequential test batches; they do not prove a stable percentage gain or ready-on-entry performance.',
 '', 'The second disabled Haiku narration omitted every place_id (also seen with adaptive Haiku); this breaks place attachment and needs a quality gate before a live switch. The live model was not changed.');
}
writeFileSync(new URL('README.md',dir),lines.join('\n')+'\n');
