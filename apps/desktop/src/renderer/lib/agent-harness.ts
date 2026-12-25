import {
  isChatProvider,
  PROVIDER_SHORT_LABELS,
  type ChatProvider,
} from "../../chat-provider";
import { invoke } from "./desktop/core";

/** App-facing lifecycle names; each backend owns its native protocol. */
export const HARNESSES = {
  codex: {
    label: PROVIDER_SHORT_LABELS.codex,
    shortLabel: PROVIDER_SHORT_LABELS.codex,
    compact: true,
    usage: true,
    accentTextClass: "text-blue-500",
    badgeTextClass: "text-blue-700 dark:text-blue-300",
    badgeClass:
      "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-300",
  },
  claude: {
    label: "Claude Code",
    shortLabel: PROVIDER_SHORT_LABELS.claude,
    compact: true,
    usage: true,
    accentTextClass: "text-amber-500",
    badgeTextClass: "text-amber-700 dark:text-amber-300",
    badgeClass:
      "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300",
  },
  pi: {
    label: PROVIDER_SHORT_LABELS.pi,
    shortLabel: PROVIDER_SHORT_LABELS.pi,
    compact: true,
    usage: false,
    accentTextClass: "text-emerald-500",
    badgeTextClass: "text-emerald-700 dark:text-emerald-300",
    badgeClass:
      "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300",
  },
  antigravity: {
    label: PROVIDER_SHORT_LABELS.antigravity,
    shortLabel: PROVIDER_SHORT_LABELS.antigravity,
    compact: true,
    usage: true,
    accentTextClass: "text-violet-500",
    badgeTextClass: "text-violet-700 dark:text-violet-300",
    badgeClass:
      "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/60 dark:bg-violet-950/40 dark:text-violet-300",
  },
} as const satisfies Record<
  ChatProvider,
  {
    label: string;
    shortLabel: string;
    compact: boolean;
    // The provider reports subscription limits and the backend holds its reader.
    usage: boolean;
    accentTextClass: string;
    badgeTextClass: string;
    badgeClass: string;
  }
>;

// Keep Pi last in the UI without changing the existing fallback priority.
export const PROVIDER_ORDER = [
  ...(Object.keys(HARNESSES) as ChatProvider[]).filter(
    (provider) => provider !== "pi",
  ),
  "pi",
] as const;

export function normalizeProvider(value: unknown): ChatProvider {
  return isChatProvider(value) ? value : "claude";
}

export function harnessCommand(
  provider: ChatProvider,
  action: "execute" | "resume" | "cancel" | "dispose",
) {
  return action === "cancel"
    ? `cancel_${provider}_execution`
    : action === "dispose"
      ? `dispose_${provider}_session`
      : `${action}_${provider}_code`;
}

export async function disposeHarnesses(tabId: string) {
  await Promise.all(
    PROVIDER_ORDER.map(async (provider) => {
      try {
        await invoke(harnessCommand(provider, "dispose"), {
          tabId,
        });
      } catch {
        /* Continue disposing the remaining runtimes. */
      }
    }),
  );
}

export function restoreProviderState(
  ids: Record<string, string> | undefined,
  cursors: Record<string, number> | null | undefined,
  provider: ChatProvider,
  messageCount: number,
) {
  const providerSessionIds: Partial<Record<ChatProvider, string>> = {};
  const providerSyncCursors: Partial<Record<ChatProvider, number>> = {};
  for (const key of PROVIDER_ORDER) {
    if (typeof ids?.[key] === "string") providerSessionIds[key] = ids[key];
    // Older sessions have no Antigravity cursor. Keep their saved shape.
    if (cursors != null && (key !== "antigravity" || key in cursors)) {
      const cursor = cursors[key];
      providerSyncCursors[key] = Number.isFinite(cursor)
        ? Math.max(0, Math.min(cursor, messageCount))
        : 0;
    }
  }
  if (cursors == null) providerSyncCursors[provider] = messageCount;
  return { providerSessionIds, providerSyncCursors };
}
