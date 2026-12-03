import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { AuditLogger } from "../src/storage/audit";

test("server logging is disabled by default and opt-in via ENABLE_LOGGING", async () => {
  expect(loadConfig({}).loggingEnabled).toBe(false);
  expect(loadConfig({ ENABLE_LOGGING: "1" }).loggingEnabled).toBe(true);
  const dir = join(mkdtempSync(`${tmpdir()}/audit-off-`), "logs");
  const logger = new AuditLogger(dir, 10, false);
  logger.log("test.disabled", { secret: "not written" });
  await logger.flush();
  logger.close();
  expect(existsSync(dir)).toBe(false);
});

test("archive appends exact text and full UTC timestamps without overwriting history", async () => {
  const dir = mkdtempSync(`${tmpdir()}/audit-`);
  const logger = new AuditLogger(dir, 10);
  const id = crypto.randomUUID();
  const text = "A narrative.\nAnother sentence — near the tower.";
  logger.log("test.history", { id, revision: 1, text });
  logger.log("test.history", { id, revision: 2, text: "Replacement" });
  await logger.flush();
  const path = join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
  const rows = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((row) => row.data?.id === id);
  expect(rows).toHaveLength(2);
  expect(rows[0].data.text).toBe(text);
  expect(rows[1].data.revision).toBe(2);
  expect(rows[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  logger.close();
});
