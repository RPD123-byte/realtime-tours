import { mkdirSync } from "node:fs";
import { CLAUDE_SCHEMA } from "./guide";

const MODEL = process.env.CLAUDE_MODEL || "sonnet";
const WORKDIR = new URL("../data/claude-cwd", import.meta.url).pathname;
mkdirSync(WORKDIR, { recursive: true });

export type ClaudeResult = { output: any; ms: number; costUsd?: number; turns?: number; webSearches?: number };

/** One fresh headless Claude Code session per call, using the local subscription login. */
export async function runClaude(prompt: string, timeoutMs = 240_000, schema: object = CLAUDE_SCHEMA): Promise<ClaudeResult> {
  const t0 = Date.now();
  const proc = Bun.spawn(
    [
      "claude", "-p", prompt,
      "--model", MODEL,
      "--output-format", "json",
      "--json-schema", JSON.stringify(schema),
      "--tools", "WebSearch,WebFetch",
      "--allowedTools", "WebSearch,WebFetch",
      "--setting-sources", "project", // skip the user's global hooks/settings
      "--strict-mcp-config", // no MCP servers
      "--no-session-persistence",
      "--disable-slash-commands",
    ],
    { cwd: WORKDIR, stdout: "pipe", stderr: "pipe", env: { ...process.env } },
  );
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  if (code !== 0) throw new Error(`claude exited ${code}: ${(stderr || stdout).slice(0, 800)}`);
  let json: any;
  try { json = JSON.parse(stdout); } catch { throw new Error(`claude returned non-JSON: ${stdout.slice(0, 400)}`); }
  if (json.is_error) throw new Error(`claude error: ${json.result ?? json.subtype}`);
  const output = json.structured_output ?? (typeof json.result === "string" ? JSON.parse(json.result) : null);
  if (!output) throw new Error("claude returned no structured output");
  const searches = Object.values(json.modelUsage ?? {}).reduce((n: number, m: any) => n + (m.webSearchRequests ?? 0), 0);
  return { output, ms: Date.now() - t0, costUsd: json.total_cost_usd, turns: json.num_turns, webSearches: searches as number };
}
