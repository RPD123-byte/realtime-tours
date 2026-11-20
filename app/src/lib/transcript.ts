export type Run = { t: string; spoken: boolean; name: boolean };

/**
 * The transcript under the sun: from the start of the sentence being spoken to the end of the piece, split into runs.
 * Words already spoken are `spoken`; place names (longest first, whole words) are `name` so they get the highlight.
 * `whole`: start from the beginning of the text instead of the sentence being spoken.
 */
export function transcriptRuns(text: string, at: number, names: string[], whole = false): Run[] {
  const clean = text.replace(/\s+/g, " ");
  const pos = Math.max(0, Math.min(at, clean.length));
  let start = 0;
  if (!whole) for (const m of clean.slice(0, pos).matchAll(/[.!?]["”’)]?\s+/g)) start = (m.index ?? 0) + m[0].length;
  const shown = clean.slice(start).trim();
  const lead = clean.slice(start).length - clean.slice(start).trimStart().length;
  const said = pos - start - lead; // characters of `shown` already spoken

  const marks: { from: number; to: number }[] = [];
  for (const n of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");
    for (const m of shown.matchAll(re)) {
      const from = m.index ?? 0, to = from + m[0].length;
      if (!marks.some((x) => from < x.to && to > x.from)) marks.push({ from, to });
    }
  }
  const cuts = new Set([0, shown.length, Math.max(0, Math.min(said, shown.length))]);
  for (const m of marks) { cuts.add(m.from); cuts.add(m.to); }
  const sorted = [...cuts].sort((a, b) => a - b);
  const runs: Run[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i], to = sorted[i + 1];
    if (from === to) continue;
    const run = { t: shown.slice(from, to), spoken: from < said, name: marks.some((m) => from >= m.from && to <= m.to) };
    const prev = runs[runs.length - 1];
    if (prev && prev.spoken === run.spoken && prev.name === run.name) prev.t += run.t;
    else runs.push(run);
  }
  return runs;
}
