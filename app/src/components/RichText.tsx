import { useState } from "react";
import { Image, Text, type StyleProp, type TextStyle } from "react-native";
import { lineEndSpaces, sameBreaks, unmarkBreaks } from "../lib/linebreaks";
import { ICON_FILES } from "../../assets/icons";
import { ICONS, ICON_IDS, isIconId, MARKER, stripMarkers, type IconId } from "../../shared/icons";
import type { Icon } from "../../shared/types";

// A place's map icon → its reading icon, so every named place in the text gets one even when Claude left out the marker.
const PLACE_ICON: Partial<Record<Icon, IconId>> = {
  castle: "castle", tower: "tower", anchor: "boat", museum: "frame", church: "church", park: "park", food: "food",
  coffee: "coffee", bar: "beer", art: "art", shop: "shopping", monument: "star", statue: "statue", square: "fountain",
  library: "books", theatre: "theatre",
};
export type NamedPlace = { name: string; icon: Icon };

// Reading text with small 3D icons right after key words: "built as a church ⛪ for students 📚 of the university".
// Claude wraps the words with [[id:words]] (works in any language); the icon is drawn after them. Older guides put [[id]]
// in front of the word.
// Text without markers gets icons from English trigger words.
export const stripIcons = stripMarkers;

// An icon always travels with the word or name it illustrates: { phrase: "Round Tower", icon: "tower" }.
type Seg = { text: string } | { icon: IconId; phrase: string };

const TRIGGERS: { re: RegExp; id: IconId }[] = ICON_IDS.flatMap((id) =>
  ICONS[id].words.map((w) => ({ id, w })))
  .sort((a, b) => b.w.length - a.w.length) // "ice cream" before "cream", "opening hours" before "hours"
  .map(({ id, w }) => ({ id, re: new RegExp(`(^|[^\\p{L}\\p{N}-])(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=[^\\p{L}\\p{N}-]|$)`, "iu") }));

/** Icons from the [[id]] markers, or (no markers) the first trigger word of each sentence, each icon once. */
export function segment(text: string, maxIcons = 4, places: NamedPlace[] = []): Seg[] {
  if (/\[\[[a-z]+(:[^\]]+)?\]\]/.test(text)) return withPlaceNames(markerSegments(text), places, maxIcons);
  // no markers: whole place names first ("Trinity Church ⛪", not "Trinity Church ⛪" split at the word), then trigger words
  const named = withPlaceNames([{ text }], places, maxIcons);
  const used = new Set(named.flatMap((s) => ("icon" in s ? [s.icon] : [])));
  return named.flatMap((s) => ("text" in s ? keywordSegments(s.text, maxIcons, used) : [s]));
}

function markerSegments(text: string): Seg[] {
  {
    const out: Seg[] = [];
    let last = 0;
    for (const m of text.matchAll(MARKER)) {
      if (m.index! > last) out.push({ text: text.slice(last, m.index) });
      if (m[2] != null) out.push(isIconId(m[1]) ? { icon: m[1], phrase: m[2] } : { text: m[2] }); // wrapped words
      else if (isIconId(m[3])) out.push({ icon: m[3], phrase: "" }); // older: icon goes after the next word
      last = m.index! + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last) });
    return iconsAfterWords(out);
  }
}

/** The first trigger word of each sentence gets its icon, each icon once (shared with the place names). */
function keywordSegments(text: string, maxIcons: number, used: Set<IconId>): Seg[] {
  const out: Seg[] = [];
  for (const sentence of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) {
    let hit: { i: number; end: number; id: IconId } | null = null;
    if (used.size < maxIcons) for (const t of TRIGGERS) {
      if (used.has(t.id)) continue;
      const m = t.re.exec(sentence);
      if (m && (!hit || m.index + m[1].length < hit.i)) hit = { i: m.index + m[1].length, end: m.index + m[1].length + m[2].length, id: t.id };
    }
    if (!hit) { out.push({ text: sentence }); continue; }
    used.add(hit.id);
    if (hit.i) out.push({ text: sentence.slice(0, hit.i) });
    out.push({ phrase: sentence.slice(hit.i, hit.end), icon: hit.id });
    if (hit.end < sentence.length) out.push({ text: sentence.slice(hit.end) });
  }
  return out;
}

const bare = (n: string) => n.replace(/^the\s+/i, "").trim();
const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Give each named place in plain text its icon (first mention only), up to maxIcons in all. */
function withPlaceNames(segs: Seg[], places: NamedPlace[], maxIcons: number): Seg[] {
  let count = segs.filter((s) => "icon" in s).length;
  const plain = segs.map((s) => ("text" in s ? s.text : s.phrase)).join("").toLowerCase();
  const done = new Set(segs.flatMap((s) => ("icon" in s ? [bare(s.phrase).toLowerCase()] : [])));
  const names = [...new Map(places.filter((p) => PLACE_ICON[p.icon] && bare(p.name).length > 2)
    .map((p) => [bare(p.name).toLowerCase(), { name: bare(p.name), id: PLACE_ICON[p.icon]! }])).values()]
    .map((n) => ({ ...n, at: plain.indexOf(n.name.toLowerCase()) })).filter((n) => n.at >= 0)
    .sort((a, b) => a.at - b.at || b.name.length - a.name.length); // first mentioned first, when maxIcons cuts the list
  let out = segs;
  for (const n of names) {
    if (count >= maxIcons) break;
    if (done.has(n.name.toLowerCase()) || [...done].some((d) => d.includes(n.name.toLowerCase()))) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escape(n.name)})(?=[^\\p{L}\\p{N}]|$)`, "iu");
    const i = out.findIndex((s) => "text" in s && re.test(s.text));
    if (i < 0) continue;
    const t = (out[i] as { text: string }).text, m = re.exec(t)!;
    const at = m.index + m[1].length, end = at + m[2].length;
    const parts: Seg[] = [];
    if (at) parts.push({ text: t.slice(0, at) });
    parts.push({ phrase: t.slice(at, end), icon: n.id });
    if (end < t.length) parts.push({ text: t.slice(end) });
    out = [...out.slice(0, i), ...parts, ...out.slice(i + 1)];
    done.add(n.name.toLowerCase());
    count++;
  }
  return out;
}

/** A marker sits in front of its word; move each icon to just after that word. */
function iconsAfterWords(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], next = segs[i + 1];
    if ("icon" in s && next && "text" in next) {
      // a capitalised name stays whole ("Round Tower 🗼", not "Round 🗼 Tower"); otherwise just the next word
      const word = /^\p{Lu}[\p{L}\p{N}'’-]*(?:\s+\p{Lu}[\p{L}\p{N}'’-]*)+/u.exec(next.text)?.[0]
        ?? /^[\p{L}\p{N}'’-]+/u.exec(next.text)?.[0] ?? "";
      if (word) { out.push({ ...s, phrase: word }); segs[i + 1] = { text: next.text.slice(word.length) }; continue; }
    }
    out.push(s);
  }
  // merge neighbouring text runs (keeps highlighted names whole)
  return out.reduce<Seg[]>((acc, s) => {
    const prev = acc[acc.length - 1];
    if (prev && "text" in prev && "text" in s) prev.text += s.text; else if (!("text" in s) || s.text) acc.push({ ...s });
    return acc;
  }, []);
}

type Props = {
  text: string;
  style: StyleProp<TextStyle>;
  size: number; // font size, to scale the icons
  accent?: string; // the block's theme colour; icon phrases are set in a deeper shade of it
  highlight?: string[]; // names to mark (the lede)
  highlightStyle?: StyleProp<TextStyle>;
  maxIcons?: number;
  numberOfLines?: number;
  places?: NamedPlace[]; // the block's places: their names get their icon too
};

const NBSP = "\u00A0";

/** Mix two #RRGGBB colours: t = share of a. */
function mix(a: string, b: string, t: number) {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  if (!/^#[0-9a-f]{6}$/i.test(a)) a = "#F08A24";
  const [x, y] = [p(a), p(b)];
  return "#" + x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, "0")).join("");
}

export function RichText({ text, style, size, accent = "#F08A24", highlight = [], highlightStyle, maxIcons, numberOfLines, places }: Props) {
  const names = highlight.filter(Boolean).sort((a, b) => b.length - a.length);
  const icon = Math.round(size * 1.12);
  // the icon phrase: its own rounded face and a deep shade of the block's colour, phrase + icon never split across lines
  const phraseStyle: TextStyle = { fontFamily: "Newsreader_600SemiBold" /* F.semibold; theme.ts pulls in react-native Platform, which the tests can't load */, color: mix(accent, "#2A1F14", 0.62), fontSize: size * 1.04, letterSpacing: 0 };
  // where lines wrap inside a highlighted name, that space is left unhighlighted (see linebreaks.ts)
  const [breaks, setBreaks] = useState<number[]>([]);
  const segs = segment(text, maxIcons, places);
  const full = segs.map((s) => ("icon" in s ? s.phrase.replace(/ /g, NBSP) + (s.phrase ? NBSP : "") + "\uFFFC" : s.text)).join("");
  // each text run with its offset into the laid-out string (an inline image counts as one character)
  const runs: ({ icon: true; seg: Extract<Seg, { icon: IconId }> } | { icon: false; t: string; hl: boolean; from: number })[] = [];
  let at = 0;
  for (const seg of segs) {
    if ("icon" in seg) { runs.push({ icon: true, seg }); at += seg.phrase.length + (seg.phrase ? 1 : 0) + 1; continue; }
    for (const r of highlightRuns(seg.text, names)) { runs.push({ icon: false, ...r, from: at }); at += r.t.length; }
  }
  return (
    <Text style={style} numberOfLines={numberOfLines}
      onTextLayout={(e) => { const b = lineEndSpaces(full, e.nativeEvent.lines.map((l) => l.text)); if (!sameBreaks(b, breaks)) setBreaks(b); }}>
      {runs.map((r, i) => {
        if (r.icon) return (
          <Text key={i} style={phraseStyle}>
            {r.seg.phrase.replace(/ /g, NBSP)}{r.seg.phrase ? NBSP : ""}
            <Image source={ICON_FILES[r.seg.icon]} style={{ width: icon, height: icon }} accessibilityIgnoresInvertColors />
          </Text>
        );
        if (!r.hl) return r.t;
        return unmarkBreaks(r.t, r.from, breaks).map((p, k) =>
          p.hl ? <Text key={`${i}.${k}`} style={highlightStyle}>{p.t}</Text> : p.t);
      })}
    </Text>
  );
}
function highlightRuns(text: string, names: string[]) {
  const parts: { t: string; hl: boolean }[] = [];
  let rest = text;
  while (rest.length) {
    let hit: { i: number; n: string } | null = null;
    const lower = rest.toLowerCase();
    for (const n of names) {
      const i = lower.indexOf(n.toLowerCase());
      if (i >= 0 && (!hit || i < hit.i)) hit = { i, n };
    }
    if (!hit) { parts.push({ t: rest, hl: false }); break; }
    if (hit.i) parts.push({ t: rest.slice(0, hit.i), hl: false });
    parts.push({ t: rest.slice(hit.i, hit.i + hit.n.length), hl: true });
    rest = rest.slice(hit.i + hit.n.length);
  }
  return parts;
}
