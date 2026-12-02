import { getArea } from "@shared/areas";
import { tileBounds, tileCenter } from "@shared/geo";
import type { Handoff, StoryPart } from "@shared/types";
import { parseHandoff, type Nearby } from "../geo/nearby";
import type { OsmPlace } from "../geo/osm";
import { runClaude, streamClaude } from "./claude";
import type { Enriched } from "./enrich";
import { heightOf } from "./guide";
import { partStream, STORY_SPEC } from "./storyspec";

export const NARRATIVE_MODEL = process.env.NARRATIVE_MODEL || "sonnet";
export const NARRATIVE_PLACES = 70;
export const RICH_SCORE = 30;
export const isPlain = (places: OsmPlace[]) => !places.some((p) => p.score >= RICH_SCORE);

const FACT_TAGS =
  /^(apple_category|cuisine|start_date|architect|heritage|denomination|artist_name|building|shop|amenity|tourism|historic|description|operator|brand|addr:street)$/;
const factTags = (tags: Record<string, string>) => Object.fromEntries(Object.entries(tags).filter(([k]) => FACT_TAGS.test(k)));
const stamp = () => new Date().toISOString().slice(11, 23);

function blockContext(tileId: string, places: OsmPlace[], enr: Map<string, Enriched>, withWebsites = false) {
  const b = tileBounds(tileId);
  const facts = places.map((p, i) => {
    const e = enr.get(p.id);
    const website = withWebsites ? p.tags.website || p.tags["contact:website"] : undefined;
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      notable: i < 20 || undefined,
      tags: factTags(p.tags),
      website,
      wikidata_description: e?.description,
      height_m: heightOf(p.tags, e),
      wikipedia_extract: e?.extract?.slice(0, i < 20 ? 900 : 400),
    };
  });
  return `This is a spoken walking tour of ${getArea(tileId) ? `the street-bounded area ${getArea(tileId)!.name}` : "the local area (grid fallback; real street boundaries unavailable)"}.
Tile bounds: ${b.south.toFixed(6)},${b.west.toFixed(6)} (SW) to ${b.north.toFixed(6)},${b.east.toFixed(6)} (NE).
The block's ${facts.length} most notable places, most notable first, with map facts and Wikipedia extracts (JSON):
${JSON.stringify(facts)}`;
}

export type Finding = { place_id: string | null; finding: string; source?: string };
export const FINDINGS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["place_id", "finding"],
        properties: { place_id: { type: ["string", "null"] }, finding: { type: "string" }, source: { type: "string" } },
      },
    },
  },
};

export function researchPrompt(tileId: string, places: OsmPlace[], enr: Map<string, Enriched>, _plain = isPlain(places)) {
  return `${blockContext(tileId, places, enr, true)}

Do not infer that a block is uninteresting from missing Wikipedia links or a low map score. Research its streets and local history too.
Find the material for this block's narrative: up to 20 substantial findings. Look across
every place above, notable or not: the block's history and how it ties into its neighbourhood and city, hidden gems
(what exactly to order or buy, and why), details to look for and where on the building, warnings. Nothing boring
(addresses, heights, opening hours, generic cuisine or style). Use web search; prefer official sites, Wikipedia, local
history and food sources. Prefer findings that connect to each other (the same event, family, trade or era), since the
narrative is told in threads. Each finding: the place id (or null for the block as a whole), the specific facts, and the
source URL.`;
}

export function narrativePrompt(
  tileId: string,
  places: OsmPlace[],
  enr: Map<string, Enriched>,
  findings: Finding[] = [],
  nearby: Nearby[] = [],
  plain = isPlain(places),
) {
  const near = nearby.map((n) => ({ name: n.name, about: n.about || undefined, blocks_away: n.blocks_away }));
  return `${blockContext(tileId, places, enr)}
What web research found for this block, most interesting first (JSON):
${JSON.stringify(findings)}

${plain ? `This block has fewer mapped landmarks. Aim for 250–450 words if supported by the evidence; a low map score
is not evidence of a boring street. Explore its local history and worthwhile independent places.` : `This block has real stories. Aim for 600–900 words, in eight to twelve parts, when the evidence supports it.`}
Each part is 40–90 words and develops an idea with concrete details and cause and effect. The opening hook is only
35–55 words so playback starts quickly. Include more of the places when they add a worthwhile story, useful detail,
or specific recommendation. Do not stop after mentioning the top landmarks. Give context for why things happened
and what the walker can still see. Never pad, invent details or force a word count when the facts are thin.
Use each place's name exactly as written. Work from the findings and supplied map/Wikipedia facts; you have no tools.

NEARBY. The most notable places in the blocks around this one, up to three blocks away (JSON):
${JSON.stringify(near)}
Don't tell their stories here; they get their own narratives when the walker reaches them. Never send the walker
anywhere in your own words ("walk to…", "head over to…").${plain ? ` If one of them is clearly worth the walk, end the
last part with exactly this sentence, using its name exactly as written: "There will be more action at <name>." Never
say which way it is or how far; the app adds directions.` : ""}

${STORY_SPEC}

This is read aloud to someone already walking, so start writing at once. Do not think it over first.`;
}

export async function writeNarrative(
  tileId: string,
  places: OsmPlace[],
  enr: Map<string, Enriched>,
  onPart: (part: StoryPart, index: number) => void = () => {},
  { search = runClaude, stream = streamClaude, model = NARRATIVE_MODEL, nearby = [] as Nearby[], opening = true } = {},
) {
  const top = places.slice(0, NARRATIVE_PLACES);
  let plain = isPlain(places);
  if (!top.length) return { parts: [] as StoryPart[], costUsd: 0, webSearches: 0, ms: 0, handoff: undefined as Handoff | undefined };
  const t0 = Date.now();
  let findings: Finding[] = [];
  let researchCost = 0;
  let webSearches = 0;
  const intro: StoryPart[] = [];
  let openingCost = 0;

  const openingTask = opening
    ? (async () => {
        const parser = partStream(new Set(top.map((p) => p.id)), (part) => {
          part.text = parseHandoff(part.text, [], tileCenter(tileId)).text;
          if (!part.text || intro.length) return;
          intro.push(part);
          onPart(part, 0);
          console.log(`${stamp()} story  ${tileId} opening after ${Date.now() - t0} ms`);
        });
        try {
          const res = await stream(
            `${blockContext(tileId, top, enr)}
Write ONLY one opening hook, 35–55 words, grounded strictly in the supplied facts. Name an actual place and give the
walker something specific to notice. No invented history, unsupported recommendation, or "nothing to see" claim.
Do not describe the research. ${STORY_SPEC}
Only one @@ header and one part. Start writing at once. Do not think it over first.`,
            { model, tools: "", timeoutMs: 25_000, onText: (t) => parser.push(t) },
          );
          parser.end();
          openingCost = res.costUsd ?? 0;
        } catch (error) {
          console.warn(`${stamp()} story ${tileId} opening unavailable: ${String(error).slice(0, 100)}`);
        }
      })()
    : Promise.resolve();

  try {
    const res = await search(researchPrompt(tileId, top, enr, plain), 360_000, FINDINGS_SCHEMA, "WebSearch,WebFetch", model);
    findings = ((res.output as { findings?: Finding[] } | null)?.findings) ?? [];
    researchCost = res.costUsd ?? 0;
    webSearches = res.webSearches ?? 0;
    console.log(`${stamp()} story  ${tileId} research: ${findings.length} findings, ${webSearches} searches in ${res.ms} ms, $${researchCost.toFixed(3)}`);
  } catch (err) {
    console.log(`${stamp()} story  ${tileId} research failed, writing without it: ${String(err).slice(0, 160)}`);
  }

  await openingTask;
  plain = plain && findings.length < 6;
  const t1 = Date.now();
  let ending = false;
  let handoff: Handoff | undefined;
  const parser = partStream(new Set(top.map((p) => p.id)), (part, i) => {
    if (i === 0) console.log(`${stamp()} story  ${tileId} part 1 after ${Date.now() - t0} ms (writing ${Date.now() - t1} ms)`);
    if (ending) {
      const h = parseHandoff(part.text, plain ? nearby : [], tileCenter(tileId));
      if (h.text !== part.text || h.handoff) console.log(`${stamp()} story  ${tileId} handoff: ${h.handoff ? h.handoff.name : "dropped (not a nearby place)"}`);
      part.text = h.text;
      handoff = h.handoff;
      if (!part.text) return;
    }
    onPart(part, i + intro.length);
  });

  const res = await stream(
    narrativePrompt(tileId, top, enr, findings, nearby, plain) +
      (intro.length
        ? `
ALREADY SPOKEN OPENING (do not repeat or restart): ${intro[0].text}
Continue its threads with the researched depth now. The opening is already part 1; write the remaining parts.`
        : ""),
    { model, tools: "", timeoutMs: 180_000, onText: (t) => parser.push(t) },
  );
  ending = true;
  const parts = [...intro, ...parser.end().filter((p) => p.text)];
  const costUsd = openingCost + researchCost + (res.costUsd ?? 0);
  const words = parts.reduce((n, p) => n + p.text.split(/\s+/).length, 0);
  console.log(
    `${stamp()} story  ${tileId} ${plain ? "plain" : "rich"}, ${parts.length} parts, ${words} words in ${Date.now() - t0} ms (writing: first words ${res.firstTextMs} ms, thought ${res.thoughtMs} ms), ${res.model}, $${costUsd.toFixed(3)}`,
  );
  return { parts, costUsd, webSearches, ms: Date.now() - t0, handoff };
}
