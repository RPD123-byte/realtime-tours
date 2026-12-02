/** Per-process overrides; never changes the user's global Claude settings. */
export function claudeControls(env: Record<string, string | undefined> = process.env) {
  const args: string[] = [];
  const thinkingOff = env.NARRATIVE_THINKING === "off";
  if (thinkingOff) args.push("--settings", JSON.stringify({ alwaysThinkingEnabled: false }));
  const effort = env.NARRATIVE_EFFORT;
  if (effort && ["low", "medium", "high"].includes(effort)) args.push("--effort", effort);
  const childEnv = { ...env };
  if (effort && ["low", "medium", "high"].includes(effort)) childEnv.CLAUDE_CODE_EFFORT_LEVEL = effort;
  if (thinkingOff) {
    childEnv.MAX_THINKING_TOKENS = "0";
    // This flag omits the API parameter and can enable a model's default thinking instead of disabling it.
    delete childEnv.CLAUDE_CODE_DISABLE_THINKING;
  }
  return { args, env: childEnv };
}
