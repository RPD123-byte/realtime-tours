import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildDraft } from "../src/pipeline/guide";
import { AuditLogger } from "../src/storage/audit";
import { TourStore } from "../src/storage/db";

const dir = mkdtempSync(`${tmpdir()}/db-test-`);
const memory = new Database(":memory:");
const audit = new AuditLogger(`${dir}/logs`);
const store = new TourStore({ database: memory, speechDir: `${dir}/speech`, audit });
const draft = (id: string) => buildDraft(id, [], new Map());

afterAll(() => {
  store.close();
  memory.close();
  audit.close();
});

test("old capped server guides cannot prevent exhaustive regeneration", () => {
  const id = "1:1";
  const old = { ...draft(id), content_version: 1 };
  store.saveDraft(id, old, "old");
  store.saveGuide(id, { ...old, draft: false }, "test", {});
  expect(store.getTile(id)).toBeNull();
  store.saveDraft(id, draft(id), "new");
  expect(store.getTile(id)?.status).toBe("draft");
  expect(memory.query("SELECT status FROM tiles WHERE tile_id=?").get(id)).toEqual({ status: "draft" });
});

test("a current full server guide is preserved when a draft is refreshed", () => {
  const id = "2:2";
  store.saveDraft(id, draft(id), "new");
  store.saveGuide(id, { ...draft(id), draft: false, discovery_complete: true }, "test", {});
  store.saveDraft(id, draft(id), "newer");
  expect(store.getTile(id)?.status).toBe("ready");
  expect(store.getTile(id)?.guide?.draft).toBe(false);
});

test("partial discovery is retryable even after all known records have been narrated", () => {
  const id = "3:3";
  store.saveDraft(id, draft(id), "partial");
  store.saveGuide(id, { ...draft(id), draft: false, discovery_complete: false }, "test", {});
  expect(store.getTile(id)?.status).toBe("draft");
  store.saveDraft(id, draft(id), "retry");
  expect(memory.query("SELECT status FROM tiles WHERE tile_id=?").get(id)).toEqual({ status: "draft" });
});
