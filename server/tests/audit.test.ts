import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { audit } from "../src/audit";

test("archive appends exact text and full UTC timestamps without overwriting history", () => {
  const id = crypto.randomUUID();
  const text = "A narrative.\nAnother sentence — near the tower.";
  audit("test.history", { id, revision: 1, text });
  audit("test.history", { id, revision: 2, text: "Replacement" });
  const path = new URL(`../data/logs/${new Date().toISOString().slice(0, 10)}.jsonl`, import.meta.url);
  const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(row => row.data?.id === id);
  expect(rows).toHaveLength(2);
  expect(rows[0].data.text).toBe(text);
  expect(rows[1].data.revision).toBe(2);
  expect(rows[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
});
