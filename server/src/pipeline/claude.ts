import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { claudeControls } from "./claude-controls";

const DEFAULT_MODEL = process.env.CLAUDE_MODEL || "sonnet";
const WORKDIR = resolve(new URL("../../data/claude-cwd", import.meta.url).pathname);
let workdirReady = false;

function ensureWorkdir() {
  if (workdirReady) return;
  mkdirSync(WORKDIR, { recursive: true });
  workdirReady = true;
}

export type ClaudeResult = {
  output: unknown;
  ms: number;
  costUsd?: number;
  turns?: number;
  webSearches?: number;
  models?: string[];
  thinkingTokens?: number;
};

type ModelUsageEntry = { webSearchRequests?: number; thinkingTokens?: number };

/** One fresh headless Claude Code session per call, using the local subscription login. */
export async function runClaude(
  prompt: string,
  timeoutMs: number,
  schema: object,
  tools = "WebSearch,WebFetch",
  model = DEFAULT_MODEL,
): Promise<ClaudeResult> {
  ensureWorkdir();
  const t0 = Date.now();
  const controls = claudeControls();
  const proc = Bun.spawn(
    [
      "claude",
      "-p",
      prompt,
      "--model",
      model,
      ...controls.args,
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(schema),
      "--tools",
      tools,
      ...(tools ? ["--allowedTools", tools] : []),
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disable-slash-commands",
    ],
    { cwd: WORKDIR, stdout: "pipe", stderr: "pipe", env: controls.env },
  );
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  if (code !== 0) {
    let why = (stderr || stdout).slice(0, 800);
    try {
      const j = JSON.parse(stdout) as { subtype?: string; api_error_status?: string; result?: string };
      why = [j.subtype, j.api_error_status, j.result].filter(Boolean).join(" · ").slice(0, 400) || why;
    } catch {
      /* not JSON */
    }
    throw new Error(`claude exited ${code}: ${why}`);
  }
  let json: {
    is_error?: boolean;
    result?: string;
    subtype?: string;
    structured_output?: unknown;
    total_cost_usd?: number;
    num_turns?: number;
    modelUsage?: Record<string, ModelUsageEntry>;
  };
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new Error(`claude returned non-JSON: ${stdout.slice(0, 400)}`);
  }
  if (json.is_error) throw new Error(`claude error: ${json.result ?? json.subtype}`);
  const output = json.structured_output ?? (typeof json.result === "string" ? JSON.parse(json.result) : null);
  if (!output) throw new Error("claude returned no structured output");
  const usage = Object.values(json.modelUsage ?? {});
  return {
    output,
    ms: Date.now() - t0,
    costUsd: json.total_cost_usd,
    turns: json.num_turns,
    webSearches: usage.reduce((n, m) => n + (m.webSearchRequests ?? 0), 0),
    models: Object.keys(json.modelUsage ?? {}),
    thinkingTokens: usage.reduce((n, m) => n + (m.thinkingTokens ?? 0), 0),
  };
}

export type StreamResult = {
  text: string;
  ms: number;
  firstTextMs?: number;
  requestMs?: number;
  thoughtMs?: number;
  costUsd?: number;
  webSearches?: number;
  model?: string;
  thinkingTokens?: number;
};

/** Same headless session, streamed: onText receives words as they are written. */
export async function streamClaude(
  prompt: string,
  opts: { model?: string; tools?: string; timeoutMs?: number; onText: (t: string) => void },
): Promise<StreamResult> {
  ensureWorkdir();
  const t0 = Date.now();
  const tools = opts.tools ?? "WebSearch,WebFetch";
  const controls = claudeControls({ ...process.env, MAX_THINKING_TOKENS: "0" });
  const proc = Bun.spawn(
    [
      "claude",
      "-p",
      prompt,
      "--model",
      opts.model || DEFAULT_MODEL,
      ...controls.args,
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--tools",
      tools,
      ...(tools ? ["--allowedTools", tools] : []),
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disable-slash-commands",
    ],
    { cwd: WORKDIR, stdout: "pipe", stderr: "pipe", env: controls.env },
  );
  const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 240_000);
  let text = "";
  let firstTextMs: number | undefined;
  let requestMs: number | undefined;
  let thoughtMs = 0;
  let thinkStart = 0;
  let result: {
    is_error?: boolean;
    subtype?: string;
    api_error_status?: string;
    result?: string;
    total_cost_usd?: number;
    modelUsage?: Record<string, ModelUsageEntry>;
  } | undefined;
  let model: string | undefined;
  let pending = "";
  const decoder = new TextDecoder();

  const handle = (line: string) => {
    if (!line.trim()) return;
    let e: {
      type?: string;
      model?: string;
      event?: {
        type?: string;
        content_block?: { type?: string };
        delta?: { type?: string; text?: string };
      };
      is_error?: boolean;
      subtype?: string;
      api_error_status?: string;
      result?: string;
      total_cost_usd?: number;
      modelUsage?: Record<string, ModelUsageEntry>;
    };
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.type === "system" && e.model) model = e.model;
    if (e.type === "stream_event" && e.event?.type === "message_start" && requestMs == null) requestMs = Date.now() - t0;
    if (e.type === "stream_event" && e.event?.type === "content_block_start" && e.event.content_block?.type === "thinking") {
      thinkStart = Date.now();
    }
    if (e.type === "stream_event" && e.event?.type === "content_block_stop" && thinkStart) {
      thoughtMs += Date.now() - thinkStart;
      thinkStart = 0;
    }
    if (e.type === "stream_event" && e.event?.type === "content_block_delta" && e.event.delta?.type === "text_delta" && e.event.delta.text) {
      const t = e.event.delta.text;
      if (firstTextMs == null) firstTextMs = Date.now() - t0;
      text += t;
      opts.onText(t);
    }
    if (e.type === "result") result = e;
  };

  for await (const chunk of proc.stdout) {
    pending += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = pending.indexOf("\n")) >= 0) {
      handle(pending.slice(0, nl));
      pending = pending.slice(nl + 1);
    }
  }
  handle(pending);
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0 || !result || result.is_error) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(
      `claude stream failed (${code}): ${[result?.subtype, result?.api_error_status, result?.result].filter(Boolean).join(" · ").slice(0, 300) || stderr.slice(0, 300)}`,
    );
  }
  const usage = Object.values(result.modelUsage ?? {});
  return {
    text,
    ms: Date.now() - t0,
    firstTextMs,
    requestMs,
    thoughtMs,
    costUsd: result.total_cost_usd,
    webSearches: usage.reduce((n, m) => n + (m.webSearchRequests ?? 0), 0),
    model,
    thinkingTokens: usage.reduce((n, m) => n + (m.thinkingTokens ?? 0), 0),
  };
}
