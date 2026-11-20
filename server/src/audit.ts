import { appendFileSync, mkdirSync } from "node:fs";
import { format } from "node:util";

const directory = new URL("../data/logs/", import.meta.url);
mkdirSync(directory, { recursive: true });
/** Append-only UTC daily archives; never subject to guide cache expiry. */
export function audit(event: string, data: unknown) {
  const ts = new Date().toISOString();
  appendFileSync(new URL(`${ts.slice(0, 10)}.jsonl`, directory), JSON.stringify({ ts, event, data }) + "\n", { mode: 0o600 });
}
export function captureConsole() {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      try { audit(`console.${level}`, { message: format(...args) }); }
      catch (error) { original("LOG ARCHIVE WRITE FAILED", error); }
      original(...args);
    };
  }
}
