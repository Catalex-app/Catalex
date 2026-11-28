// Only application-level connection/model preferences cross review partitions.
// Project layouts, chats, prompts and execution permissions remain separate.
export interface AgentPreferences {
  enabledProviders: {
    claude: boolean;
    codex: boolean;
    pi: boolean;
    antigravity?: boolean;
  };
  defaultAgent: "claude" | "codex" | "pi" | "antigravity";
  customModels: {
    provider: "claude" | "codex";
    id: string;
    effort: string;
    displayName?: string;
  }[];
  defaultClaudeModel: string;
  defaultClaudeEffortLevel: "low" | "medium" | "high" | "xhigh" | "max";
  defaultCodexModel: string;
  defaultCodexReasoningEffort: string;
  piBinaryPaths: string[] | null;
  piConfigDirectories: string[] | null;
  piBinaryPath: string;
  piConfigDirectory: string;
  defaultPiModel: string;
  defaultPiReasoningEffort: string;
}

export const AGENT_PREFERENCE_KEYS = [
  "enabledProviders",
  "defaultAgent",
  "customModels",
  "defaultClaudeModel",
  "defaultClaudeEffortLevel",
  "defaultCodexModel",
  "defaultCodexReasoningEffort",
  "piBinaryPaths",
  "piConfigDirectories",
  "piBinaryPath",
  "piConfigDirectory",
  "defaultPiModel",
  "defaultPiReasoningEffort",
] as const satisfies readonly (keyof AgentPreferences)[];

export interface AgentPreferencesSnapshot {
  revision: number;
  preferences: Partial<AgentPreferences>;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 16_384 && !value.includes("\0");

/** Project fields and unknown data are never returned across the IPC boundary. */
export function selectAgentPreferences(
  value: unknown,
): Partial<AgentPreferences> {
  if (!record(value)) return {};
  const result: Partial<AgentPreferences> = {};
  for (const key of AGENT_PREFERENCE_KEYS) {
    const item = value[key];
    switch (key) {
      case "enabledProviders":
        if (record(item))
          result.enabledProviders = {
            claude: typeof item.claude === "boolean" ? item.claude : true,
            codex: typeof item.codex === "boolean" ? item.codex : true,
            pi: typeof item.pi === "boolean" ? item.pi : false,
            ...(typeof item.antigravity === "boolean"
              ? { antigravity: item.antigravity }
              : {}),
          };
        break;
      case "defaultAgent":
        if (
          item === "claude" ||
          item === "codex" ||
          item === "pi" ||
          item === "antigravity"
        )
          result.defaultAgent = item;
        break;
      case "defaultClaudeEffortLevel":
        if (
          item === "low" ||
          item === "medium" ||
          item === "high" ||
          item === "xhigh" ||
          item === "max"
        )
          result.defaultClaudeEffortLevel = item;
        break;
      case "piBinaryPaths":
      case "piConfigDirectories":
        if (item === null) result[key] = null;
        else if (Array.isArray(item) && item.length <= 100 && item.every(text))
          result[key] = [...new Set(item)];
        break;
      case "customModels":
        if (Array.isArray(item))
          result.customModels = item.slice(0, 1000).flatMap((model) =>
            record(model) &&
            (model.provider === "claude" || model.provider === "codex") &&
            text(model.id) &&
            text(model.effort)
              ? [
                  {
                    provider: model.provider,
                    id: model.id,
                    effort: model.effort,
                    ...(text(model.displayName)
                      ? { displayName: model.displayName }
                      : {}),
                  },
                ]
              : [],
          );
        break;
      default:
        if (text(item)) result[key] = item;
    }
  }
  return result;
}
