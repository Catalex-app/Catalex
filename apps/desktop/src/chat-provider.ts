/** Shared by the renderer and the main process when exporting handoffs. */
export const PROVIDER_SHORT_LABELS = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
  pi: "Pi",
} as const;

export type ChatProvider = keyof typeof PROVIDER_SHORT_LABELS;

export function isChatProvider(value: unknown): value is ChatProvider {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(PROVIDER_SHORT_LABELS, value)
  );
}
