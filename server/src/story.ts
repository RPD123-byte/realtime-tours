import type { StoryPart } from "../../shared/types";
import type { Enriched } from "./enrich";
import type { OsmPlace } from "./osm";
import { tileBounds } from "../../shared/geo";
import { heightOf } from "./guide";
import { runClaude, streamClaude } from "./claude";
import { partStream, STORY_SPEC } from "./storyspec";
import { type Nearby, parseHandoff } from "./nearby";
import type { Handoff } from "../../shared/types";
import { tileCenter } from "../../shared/geo";

// One spoken narrative per block, made ahead of time (the phone asks for the blocks around it), in two calls:
//  1. research: the block's top 70 places go to Claude with web search; it returns findings as JSON. Never streamed.
//  2. writing: the narrative, written from those findings with no tools. A tool-free call is a single message, so all it
//     can produce is the narrative; each part streams to any phone already on the block and the whole is stored.
export const NARRATIVE_MODEL = process.env.NARRATIVE_MODEL || "sonnet";
export const NARRATIVE_PLACES = 70;
// A block is plain when nothing on it is notable (no place scores this much, roughly: nothing with real Wikipedia
// coverage). The model can't judge this itself: research always finds something, and it writes up everything it finds.
export const RICH_SCORE = 30;
export const isPlain = (places: OsmPlace[]) => !places.some((p) => p.score >= RICH_SCORE);

type Streamer = typeof streamClaude;
type Searcher = typeof runClaude;

const FACT_TAGS = /^(apple_category|cuisine|start_date|architect|heritage|denomination|artist_name|building|shop|amenity|tourism|historic|description|operator|brand|addr:street)$/;
const factTags = (tags: Record<string, string>) => Object.fromEntries(Object.entries(tags).filter(([k]) => FACT_TAGS.test(k)));
const stamp = () => new Date().toISOString().slice(11, 23);

/** The block and its places, most notable first (the first 20 are the notable ones), as both calls see them. */
function blockContext(tileId: string, places: OsmPlace[], enr: Map<string, Enriched>, withWebsites = false) {
  const b = tileBounds(tileId);
  const facts = places.map((p, i) => {
    const e = enr.get(p.id);
    // the research call also gets each place's own website: the best starting point for menus and history
    const website = withWebsites ? p.tags.website || p.tags["contact:website"] : undefined;
    return { id: p.id, name: p.name, kind: p.kind, notable: i < 20 || undefined, tags: factTags(p.tags), website,
      wikidata_description: e?.description, height_m: heightOf(p.tags, e), wikipedia_extract: e?.extract?.slice(0, i < 20 ? 900 : 400) };
  });
  return `This is a spoken walking tour of one 200 m × 200 m city block.
Tile bounds: ${b.south.toFixed(6)},${b.west.toFixed(6)} (SW) to ${b.north.toFixed(6)},${b.east.toFixed(6)} (NE).
The block's ${facts.length} most notable places, most notable first, with map facts and Wikipedia extracts (JSON):
${JSON.stringify(facts)}`;
}

export type Finding = { place_id: string | null; finding: string; source?: string };
export const FINDINGS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["findings"],
  properties: { findings: { type: "array", items: { type: "object", additionalProperties: false, required: ["place_id", "finding"],
    properties: { place_id: { type: ["string", "null"] }, finding: { type: "string" }, source: { type: "string" } } } } },
};

/** Call 1: web research for the block's narrative. Returns findings, never narrative text. */
export function researchPrompt(tileId: string, places: OsmPlace[], enr: Map<string, Enriched>, plain = isPlain(places)) {
  return `${blockContext(tileId, places, enr, true)}

Find the material for this block's narrative: up to ${plain ? "4 findings (it's a plain block with a short narrative)" : "12 findings"}. Look across
every place above, notable or not: the block's history and how it ties into its neighbourhood and city, hidden gems
(what exactly to order or buy, and why), details to look for and where on the building, warnings. Nothing boring
(addresses, heights, opening hours, generic cuisine or style). Use web search; prefer official sites, Wikipedia, local
history and food sources. Prefer findings that connect to each other (the same event, family, trade or era), since the
narrative is told in threads. Each finding: the place id (or null for the block as a whole), the specific facts, and the
source URL.`;
}

/** Call 2: the narrative itself, written from the findings with no tools. */
export function narrativePrompt(tileId: string, places: OsmPlace[], enr: Map<string, Enriched>, findings: Finding[] = [], nearby: Nearby[] = [], plain = isPlain(places)) {
  const near = nearby.map((n) => ({ name: n.name, about: n.about || undefined, blocks_away: n.blocks_away }));
  return `${blockContext(tileId, places, enr)}
What web research found for this block, most interesting first (JSON):
${JSON.stringify(findings)}

${plain ? `THIS IS A PLAIN BLOCK: nothing on it has much of a story. Write one or two short parts, under 150 words in all, about
what is actually here. Don't pad it with history from outside the block (the city, the harbour, the century).` : `This block has real stories. Write four or five parts, never more.`} Every part is two to four sentences, never more
than 80 words: someone walking crosses a block in about two and a half minutes. The first part is the hook, two or three
sentences, so the walker hears something within seconds. Draw on any place above, notable or not, where it fits a
thread. Use each place's name exactly as it is written in the facts. Work from the findings, the facts above and
well-established knowledge you are certain of; you have no tools.

NEARBY. The most notable places in the blocks around this one, up to three blocks away (JSON):
${JSON.stringify(near)}
Don't tell their stories here; they get their own narratives when the walker reaches them. Never send the walker
anywhere in your own words ("walk to…", "head over to…").${plain ? ` If one of them is clearly worth the walk, end the
last part with exactly this sentence, using its name exactly as written: "There will be more action at <name>." Never
say which way it is or how far; the app adds directions.` : ""}

${STORY_SPEC}

This is read aloud to someone already walking, so start writing at once. Do not think it over first.`;
}

/** Research the block, then stream its narrative; onPart fires for each finished part. */
export async function writeNarrative(tileId: string, places: OsmPlace[], enr: Map<string, Enriched>,
  onPart: (part: StoryPart, index: number) => void = () => {},
  { search = runClaude as Searcher, stream = streamClaude as Streamer, model = NARRATIVE_MODEL, nearby = [] as Nearby[] } = {}) {
  const top = places.slice(0, NARRATIVE_PLACES);
  const plain = isPlain(places);
  if (!top.length) return { parts: [] as StoryPart[], costUsd: 0, webSearches: 0, ms: 0, handoff: undefined as Handoff | undefined };
  const t0 = Date.now();
  let findings: Finding[] = [];
  let researchCost = 0, webSearches = 0;
  try {
    const res = await search(researchPrompt(tileId, top, enr, plain), 360_000, FINDINGS_SCHEMA, "WebSearch,WebFetch", model);
    findings = res.output?.findings ?? [];
    researchCost = res.costUsd ?? 0;
    webSearches = res.webSearches ?? 0;
    console.log(`${stamp()} story  ${tileId} research: ${findings.length} findings, ${webSearches} searches in ${res.ms} ms, $${researchCost.toFixed(3)}`);
  } catch (err) {
    // research failed: still write from the facts already on hand rather than leave the block silent
    console.log(`${stamp()} story  ${tileId} research failed, writing without it: ${String(err).slice(0, 160)}`);
  }
  const t1 = Date.now();
  // The last part is only complete when the stream ends: that's where a handoff sentence is checked against the
  // nearby list before the part goes out (an unknown name loses the sentence).
  let ending = false, handoff: Handoff | undefined;
  const parser = partStream(new Set(top.map((p) => p.id)), (part, i) => {
    if (i === 0) console.log(`${stamp()} story  ${tileId} part 1 after ${Date.now() - t0} ms (writing ${Date.now() - t1} ms)`);
    if (ending) {
      const h = parseHandoff(part.text, plain ? nearby : [], tileCenter(tileId)); // a rich block never hands off
      if (h.text !== part.text || h.handoff) console.log(`${stamp()} story  ${tileId} handoff: ${h.handoff ? h.handoff.name : "dropped (not a nearby place)"}`);
      part.text = h.text;
      handoff = h.handoff;
      if (!part.text) return;
    }
    onPart(part, i);
  });
  const res = await stream(narrativePrompt(tileId, top, enr, findings, nearby, plain), { model, tools: "", timeoutMs: 180_000, onText: (t) => parser.push(t) });
  ending = true;
  const parts = parser.end().filter((p) => p.text);
  const costUsd = researchCost + (res.costUsd ?? 0);
  const words = parts.reduce((n, p) => n + p.text.split(/\s+/).length, 0);
  console.log(`${stamp()} story  ${tileId} ${plain ? "plain" : "rich"}, ${parts.length} parts, ${words} words in ${Date.now() - t0} ms (writing: first words ${res.firstTextMs} ms, thought ${res.thoughtMs} ms), ${res.model}, $${costUsd.toFixed(3)}`);
  return { parts, costUsd, webSearches, ms: Date.now() - t0, handoff };
}
