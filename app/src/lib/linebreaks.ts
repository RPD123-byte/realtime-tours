/**
 * A highlighted name that wraps leaves a space at the end of the line, and iOS paints that space's background out to the
 * edge of the text box. These helpers find those spaces from the laid-out lines so they can be rendered unhighlighted.
 */

/** Offsets (into `full`) of the spaces each wrapped line ends on. `lines` is the text of each laid-out line. */
export function lineEndSpaces(full: string, lines: string[]): number[] {
  const out: number[] = [];
  let pos = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    pos += lines[i].length;
    if (/\s/.test(full[pos - 1] ?? "")) out.push(pos - 1); // the line kept its trailing space
    else if (/\s/.test(full[pos] ?? "")) { out.push(pos); pos += 1; } // the engine dropped it from the line text
  }
  return out;
}

/** Split a highlighted run starting at `offset` so the spaces in `breaks` aren't highlighted. */
export function unmarkBreaks(t: string, offset: number, breaks: number[]): { t: string; hl: boolean }[] {
  const cuts = breaks.filter((b) => b >= offset && b < offset + t.length && /\s/.test(t[b - offset])).map((b) => b - offset);
  if (!cuts.length) return [{ t, hl: true }];
  const out: { t: string; hl: boolean }[] = [];
  let from = 0;
  for (const c of cuts) {
    if (c > from) out.push({ t: t.slice(from, c), hl: true });
    out.push({ t: t[c], hl: false });
    from = c + 1;
  }
  if (from < t.length) out.push({ t: t.slice(from), hl: true });
  return out;
}

export const sameBreaks = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
