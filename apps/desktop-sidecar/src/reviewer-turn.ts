import type { EffortLevel, Options } from "@anthropic-ai/claude-agent-sdk";

export interface ReviewerTurn {
  claudeCliPath: string;
  cwd: string;
  model?: string | null;
  systemPrompt: string;
  effort?: EffortLevel | null;
}

/** Capability policy applied by the shared Claude start_turn bridge.
 * Keep user connection/model settings, without execution tools, hooks or MCP.
 * Conversation history is supplied from the review's durable deliberation log.
 * Never resume an author/provider session or load a project's instructions.
 */
export function reviewerOptions(turn: ReviewerTurn): Options {
  return {
    pathToClaudeCodeExecutable: turn.claudeCliPath,
    cwd: turn.cwd,
    model:
      !turn.model?.trim() || turn.model.trim() === "default"
        ? undefined
        : turn.model.trim(),
    effort: turn.effort ?? undefined,
    thinking: { type: "adaptive" },
    systemPrompt: turn.systemPrompt,
    persistSession: false,
    settingSources: ["user"],
    settings: { disableAllHooks: true },
    plugins: [],
    skills: [],
    tools: [],
    allowedTools: [],
    mcpServers: {},
    strictMcpConfig: true,
    permissionMode: "dontAsk",
    canUseTool: async () => ({
      behavior: "deny",
      message: "Review assistance cannot execute tools.",
    }),
    includePartialMessages: true,
    maxTurns: 1,
  };
}
