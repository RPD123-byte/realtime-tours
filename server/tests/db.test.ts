import { expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
const memory = new Database(":memory:");
mock.module("bun:sqlite", () => ({ Database: class { constructor() { return memory; } } }));
const { getTile, saveDraft, saveGuide } = await import("../src/db");
const { buildDraft } = await import("../src/guide");
const draft = (id: string) => buildDraft(id, [], new Map());

test("old capped server guides cannot prevent exhaustive regeneration", () => {
  const id = "1:1";
  const old = { ...draft(id), content_version: 1 };
  saveDraft(id, old, "old");
  saveGuide(id, { ...old, draft: false }, "test", {});
  expect(getTile(id)).toBeNull();
  saveDraft(id, draft(id), "new");
  expect(getTile(id)?.status).toBe("draft");
  expect(memory.query("SELECT status FROM tiles WHERE tile_id=?").get(id)).toEqual({ status: "draft" });
});

test("a current full server guide is preserved when a draft is refreshed", () => {
  const id = "2:2";
  saveDraft(id, draft(id), "new");
  saveGuide(id, { ...draft(id), draft: false, discovery_complete: true }, "test", {});
  saveDraft(id, draft(id), "newer");
  expect(getTile(id)?.status).toBe("ready");
  expect(getTile(id)?.guide?.draft).toBe(false);
});

test("partial discovery is retryable even after all known records have been narrated", () => {
  const id = "3:3";
  saveDraft(id, draft(id), "partial");
  saveGuide(id, { ...draft(id), draft: false, discovery_complete: false }, "test", {});
  expect(getTile(id)?.status).toBe("draft");
  saveDraft(id, draft(id), "retry");
  expect(memory.query("SELECT status FROM tiles WHERE tile_id=?").get(id)).toEqual({ status: "draft" });
});
