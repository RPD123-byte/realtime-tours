import type { StoryPart } from "../../shared/types";

// What a block's narrative is for, and how it must sound.
export const STORY_SPEC = `WHAT IT IS. One narrative for this block, told the way a gifted local would walk a friend through it: a story with
a shape, not a list of facts and not a tour of places one by one.

STRUCTURE.
- Open with a hook: the most arresting thing about this block, in two or three sentences, so the walker wants the rest.
- Then tell it in one to three threads (a plain block needs only one), each a logical block: an era, an event and what it led to, a
  person, the trade the street lived on, what people come here to eat now. Tell each thread in order, cause before
  effect, so each part leads into the next. Group places by the thread they belong to, not one place per part.
- Weave the interesting material into the threads where it belongs: the detail to look for comes when the story reaches
  that building, the place to eat comes when a thread brings you to it, a warning comes where it matters.
- Move from one thread to the next through a real link (the same fire, the same family, the same street, a date).
- End on something concrete the walker can see or do right now, not a summary.
What belongs in it:
- History specific to this block: what happened here, who lived, worked, fought or died here, scandals, disasters,
  turning points, and how it ties into the bigger story of the surrounding neighbourhood and city.
- Things to look for that widen the experience: a carving, an inscription, a mark on a wall, a detail most people walk
  past, and where on the building to find it ("above the main door", "at the corner of the building").
- Hidden gems and honest recommendations: the food, drink, shop or object worth seeking out here, especially what most
  visitors miss. Name the specific thing to order or buy when you know it.
- Warnings: what to skip, what's a tourist trap, what's not allowed and what happens if you do it.
- The best odd details and fun facts.
Leave out anything boring: addresses, where on the block something sits, heights and altitudes, opening hours, that a
place "is listed" or "exists", generic descriptions of a cuisine or an architectural style, and filler about atmosphere.
Leave out places with nothing worth saying. Only state facts you can support; leave out the rest. Never talk about your
research or what you couldn't confirm. A legend can be told as a legend ("the story goes…").

HOW IT SOUNDS. It is spoken by a phone's text-to-speech voice to someone walking. Talk like a sharp local friend:
specific names, dates and numbers, short sentences, plain words. No lists, URLs, parentheses, headings or icon markers.
Never "next up", "our next stop" or "moving on".
Avoid these AI tells completely:
- contrast frames: "it's not X, it's Y", "not just X but Y", "more than just", "less X than Y"
- lists of three for rhythm ("history, culture and charm")
- ending a part on a moral or summary: "a reminder that…", "proof that…", "and that's the magic of…", "So even…",
  "which says a lot about…"
- puffery: rich history, steeped in history, vibrant, bustling, iconic, nestled, tapestry, testament to, hidden gem,
  must-see, boasts, stands as, serves as, in the heart of, timeless, charming, picturesque, breathtaking, unique
- openers and fillers: delve, dive into, let's, imagine, picture this, fun fact, it's worth noting, interestingly,
  notably, here's the thing, little did they know, of course, truly, indeed
- rhetorical questions, "whether you're X or Y", em dashes, exclamation marks.

WHERE THINGS ARE. While the narrative plays, the app adds where a place is right after its name ("at Torvehallerne,
to your right,"), worked out live from where the walker stands. So never say left, right, ahead, behind, around the
corner, a compass point or a distance yourself, and always write a place's name exactly as it is written in the lists
above, so the app can find it.

FORMAT. Plain text, not JSON. The parts are played in the order you write them. Start every part with a header line
on its own:
@@ <id>     for a part about one place, using its exact id from the lists above
@@ block    for a part about the block as a whole, or a thread that isn't about one place
then the part's text on the following lines. Nothing before the first header.`;

/**
 * Splits streamed "@@ id" text into parts. A part is complete when the next header arrives (or the stream ends),
 * so each one can be sent to the phone and spoken while the rest is still being written.
 */
export function partStream(ids: Set<string>, onPart: (part: StoryPart, index: number) => void) {
  let buf = "";
  let current: { id: string; text: string } | null = null;
  const parts: StoryPart[] = [];
  const finish = () => {
    const text = current?.text.replace(/\s+/g, " ").trim();
    if (current && text) {
      const part: StoryPart = current.id !== "block" && ids.has(current.id) ? { place_id: current.id, text } : { text };
      parts.push(part);
      onPart(part, parts.length - 1);
    }
    current = null;
  };
  const line = (l: string) => {
    const h = /^\s*@@\s*(\S+)\s*$/.exec(l);
    if (h) { finish(); current = { id: h[1], text: "" }; }
    else if (current) current.text += l + "\n";
  };
  return {
    push(text: string) {
      buf += text;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) { line(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    },
    end(): StoryPart[] { if (buf) line(buf); buf = ""; finish(); return parts; },
  };
}
