import { claudeControls } from "./claude-controls";
import { mkdirSync } from "node:fs";

const MODEL = process.env.CLAUDE_MODEL || "sonnet";
const WORKDIR = new URL("../data/claude-cwd", import.meta.url).pathname;
mkdirSync(WORKDIR, { recursive: true });

export type ClaudeResult = { output: any; ms: number; costUsd?: number; turns?: number; webSearches?: number; models?: string[]; thinkingTokens?: number };

/** One fresh headless Claude Code session per call, using the local subscription login. */
export async function runClaude(prompt: string, timeoutMs: number, schema: object, tools = "WebSearch,WebFetch", model = MODEL): Promise<ClaudeResult> {
  const t0 = Date.now();
  const controls = claudeControls();
  const proc = Bun.spawn(
    [
      "claude", "-p", prompt,
      "--model", model,
      ...controls.args,
      "--output-format", "json",
      "--json-schema", JSON.stringify(schema),
      "--tools", tools, // "" = no tools: answer from the prompt alone (fast)
      ...(tools ? ["--allowedTools", tools] : []),
      "--setting-sources", "project", // skip the user's global hooks/settings
      "--strict-mcp-config", // no MCP servers
      "--no-session-persistence",
      "--disable-slash-commands",
    ],
    { cwd: WORKDIR, stdout: "pipe", stderr: "pipe", env: controls.env },
  );
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  if (code !== 0) {
    // keep the reason (rate limit, auth, …) rather than the start of a long JSON blob
    let why = (stderr || stdout).slice(0, 800);
    try { const j = JSON.parse(stdout); why = [j.subtype, j.api_error_status, j.result].filter(Boolean).join(" · ").slice(0, 400) || why; } catch { /* not JSON */ }
    throw new Error(`claude exited ${code}: ${why}`);
  }
  let json: any;
  try { json = JSON.parse(stdout); } catch { throw new Error(`claude returned non-JSON: ${stdout.slice(0, 400)}`); }
  if (json.is_error) throw new Error(`claude error: ${json.result ?? json.subtype}`);
  const output = json.structured_output ?? (typeof json.result === "string" ? JSON.parse(json.result) : null);
  if (!output) throw new Error("claude returned no structured output");
  const searches = Object.values(json.modelUsage ?? {}).reduce((n: number, m: any) => n + (m.webSearchRequests ?? 0), 0);
  return { output, ms: Date.now() - t0, costUsd: json.total_cost_usd, turns: json.num_turns, webSearches: searches as number, models: Object.keys(json.modelUsage ?? {}), thinkingTokens: Object.values(json.modelUsage ?? {}).reduce((n: number, m: any) => n + (m.thinkingTokens ?? 0), 0) as number };
}

export type StreamResult = { text: string; ms: number; firstTextMs?: number; requestMs?: number; thoughtMs?: number; costUsd?: number; webSearches?: number; model?: string; thinkingTokens?: number };

/**
 * Same headless session, but streamed: onText gets the model's words as they are written, so callers can act on
 * the first sentences while the rest is still coming. Plain-text output (no schema).
 */
export async function streamClaude(prompt: string, opts: { model?: string; tools?: string; timeoutMs?: number; onText: (t: string) => void }): Promise<StreamResult> {
  const t0 = Date.now();
  const tools = opts.tools ?? "WebSearch,WebFetch";
  const controls = claudeControls({ ...process.env, MAX_THINKING_TOKENS: "0" });
  const proc = Bun.spawn(
    [
      "claude", "-p", prompt,
      "--model", opts.model || MODEL,
      ...controls.args,
      "--output-format", "stream-json", "--include-partial-messages", "--verbose",
      "--tools", tools,
      ...(tools ? ["--allowedTools", tools] : []),
      "--setting-sources", "project",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disable-slash-commands",
    ],
    // Request thinking off where the CLI supports it; newer adaptive-only CLI models can ignore this.
    { cwd: WORKDIR, stdout: "pipe", stderr: "pipe", env: controls.env },
  );
  const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 240_000);
  let text = "", firstTextMs: number | undefined, requestMs: number | undefined, thoughtMs = 0, thinkStart = 0, result: any, model: string | undefined, pending = "";
  const decoder = new TextDecoder();
  const handle = (line: string) => {
    if (!line.trim()) return;
    let e: any;
    try { e = JSON.parse(line); } catch { return; }
    if (e.type === "system" && e.model) model = e.model;
    // where the wait goes: CLI start-up until the API answers (requestMs), then any thinking before the words
    if (e.type === "stream_event" && e.event?.type === "message_start" && requestMs == null) requestMs = Date.now() - t0;
    if (e.type === "stream_event" && e.event?.type === "content_block_start" && e.event.content_block?.type === "thinking") thinkStart = Date.now();
    if (e.type === "stream_event" && e.event?.type === "content_block_stop" && thinkStart) { thoughtMs += Date.now() - thinkStart; thinkStart = 0; }
    if (e.type === "stream_event" && e.event?.type === "content_block_delta" && e.event.delta?.type === "text_delta") {
      const t: string = e.event.delta.text;
      if (firstTextMs == null) firstTextMs = Date.now() - t0;
      text += t;
      opts.onText(t);
    }
    if (e.type === "result") result = e;
  };
  for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = pending.indexOf("\n")) >= 0) { handle(pending.slice(0, nl)); pending = pending.slice(nl + 1); }
  }
  handle(pending);
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0 || !result || result.is_error) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`claude stream failed (${code}): ${[result?.subtype, result?.api_error_status, result?.result].filter(Boolean).join(" · ").slice(0, 300) || stderr.slice(0, 300)}`);
  }
  const searches = Object.values(result.modelUsage ?? {}).reduce((n: number, m: any) => n + (m.webSearchRequests ?? 0), 0);
  return { text, ms: Date.now() - t0, firstTextMs, requestMs, thoughtMs, costUsd: result.total_cost_usd, webSearches: searches as number, model, thinkingTokens: Object.values(result.modelUsage ?? {}).reduce((n: number, m: any) => n + (m.thinkingTokens ?? 0), 0) as number };
}
