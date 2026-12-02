import { expect, test } from "bun:test";
import { isNew, noteHeld, type Held } from "../src/ws/dedupe";
import { guideHash } from "../../shared/guideHash";

const guide = (draft: number) => ({ draft, content_version: 1, places: [{ id: "a", name: "A" }], story: [] }) as any;
const ready = (tile_id: string, g: any) => ({ t: "tile_ready", tile_id, guide: g }) as any;

test("a guide already sent on this connection is not sent again; a changed one is", () => {
  const held: Held = {};
  expect(isNew(held, ready("1:1", guide(1)))).toBe(true);
  expect(isNew(held, ready("1:1", guide(1)))).toBe(false);
  expect(isNew(held, ready("1:1", JSON.parse(JSON.stringify(guide(1)))))).toBe(false); // same bytes, new object
  expect(isNew(held, ready("1:2", guide(1)))).toBe(true); // other block
  expect(isNew(held, ready("1:1", guide(2)))).toBe(true); // rewritten
  expect(held.skipped?.n).toBe(2);
  expect(held.skipped!.bytes).toBeGreaterThan(0);
});

test("a repeated story part is skipped; other messages always go", () => {
  const held: Held = {};
  const part = { t: "story_part", tile_id: "1:1", index: 0, part: { text: "x" } } as any;
  expect(isNew(held, part)).toBe(true);
  expect(isNew(held, { ...part })).toBe(false);
  expect(isNew(held, { ...part, index: 1 })).toBe(true);
  expect(isNew(held, { t: "route", id: 1, steps: null } as any)).toBe(true);
  expect(isNew(held, { t: "route", id: 1, steps: null } as any)).toBe(true);
});

test("after a reconnect, the guides the phone says it holds are not resent; only for blocks it asked for", () => {
  const held: Held = {};
  const phoneCopy = JSON.parse(JSON.stringify(guide(1))); // what the phone parsed from the earlier connection
  noteHeld(held, ["1:1"], { "1:1": guideHash(phoneCopy), "9:9": guideHash(phoneCopy) });
  expect(isNew(held, ready("1:1", guide(1)))).toBe(false);
  expect(isNew(held, ready("9:9", guide(1)))).toBe(true); // not in the plan: ignored
  expect(isNew(held, ready("1:1", guide(2)))).toBe(true);  // the server's is newer
  noteHeld(held, ["1:1"], "junk"); noteHeld(held, ["1:1"], { "1:1": 5 }); // bad input is ignored
});
