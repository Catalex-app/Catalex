import { BookOpenIcon, PaperclipIcon, type LucideIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { BuiltinExtensionId } from "../../../builtin-extensions";
import type { ChatContextBadge } from "../chat-context";
import { open as openExternal } from "../desktop/shell";

export interface ChatContextProvider {
  id: string;
  extensionId: BuiltinExtensionId | "unknown";
  matches(context: Partial<ChatContextBadge>): boolean;
  isAvailable(): boolean;
  icon: LucideIcon;
  dataAttribute: `data-${string}`;
  ariaLabel(context: ChatContextBadge): string;
  tooltip(context: ChatContextBadge): string;
  isSameContext(a: ChatContextBadge, b: ChatContextBadge): boolean;
  formatPrompt(context: ChatContextBadge): string;
  activate(context: ChatContextBadge): void;
}

// Readers are static. Only a running integration supplies live availability.
interface Availability {
  get(): boolean;
  subscribe(listener: () => void): () => void;
}
const availability = new Map<BuiltinExtensionId, Availability>();
export function bindChatContextAvailability(
  id: BuiltinExtensionId,
  source: Availability,
) {
  availability.set(id, source);
}

const noopSubscribe = () => () => {};
const available = () => true;
export function useChatContextAvailable(provider?: ChatContextProvider) {
  const source =
    provider && provider.extensionId !== "unknown"
      ? availability.get(provider.extensionId)
      : undefined;
  return useSyncExternalStore(
    source?.subscribe ?? noopSubscribe,
    provider?.isAvailable ?? available,
  );
}

export function zoteroItemSelectUrl(
  libraryId: string,
  itemKey: string,
): string | null {
  if (typeof itemKey !== "string" || typeof libraryId !== "string") return null;
  const key = itemKey.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return null;
  const lib = libraryId.trim() || "user";
  if (lib === "user") return `zotero://select/library/items/${key}`;
  const group = lib.match(/^group:(\d+)$/);
  if (group) return `zotero://select/groups/${group[1]}/items/${key}`;
  return null;
}

const ZOTERO_ABSTRACT_MAX_CHARS = 2_000;

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  const characters = Array.from(trimmed);
  if (characters.length <= maxChars) return trimmed;
  return `${characters.slice(0, maxChars).join("").trimEnd()}…`;
}

function formatZoteroPrompt(context: ChatContextBadge) {
  const zotero = context.zotero;
  if (zotero) {
    const authors = zotero.authors
      ?.map((author) => author.trim())
      .filter(Boolean);
    const year = zotero.year?.trim();
    const venue = zotero.venue?.trim();
    const abstractText = zotero.abstractText?.trim();
    const bibtex = zotero.bibtex?.trim();
    return [
      "[Attached Zotero reference]",
      `Citekey: ${zotero.citekey}`,
      `Title: ${zotero.title}`,
      ...(authors?.length ? [`Authors: ${authors.join(", ")}`] : []),
      ...(year ? [`Year: ${year}`] : []),
      ...(venue ? [`Venue: ${venue}`] : []),
      ...(abstractText
        ? [
            `Abstract:\n${truncateText(abstractText, ZOTERO_ABSTRACT_MAX_CHARS)}`,
          ]
        : []),
      ...(bibtex ? [`BibTeX:\n${bibtex}`] : []),
    ].join("\n");
  }
  return context.selectedText;
}

export const CHAT_CONTEXT_PROVIDERS: readonly ChatContextProvider[] = [
  {
    id: "zotero",
    extensionId: "zotero",
    matches: (ctx) => Boolean(ctx.zotero),
    isAvailable: () => availability.get("zotero")?.get() ?? false,
    icon: BookOpenIcon,
    dataAttribute: "data-zotero-chip",
    ariaLabel: (ctx) =>
      `Open Zotero reference ${ctx.zotero?.title || ctx.zotero?.citekey || ctx.label}`,
    tooltip: (ctx) =>
      `${ctx.zotero?.title || ctx.zotero?.citekey || ctx.label}${ctx.zotero?.year ? ` (${ctx.zotero.year})` : ""}`,
    isSameContext: (a, b) =>
      Boolean(
        a.zotero &&
          b.zotero &&
          a.zotero.libraryId === b.zotero.libraryId &&
          a.zotero.itemKey === b.zotero.itemKey,
      ),
    formatPrompt: formatZoteroPrompt,
    activate({ zotero }) {
      if (!zotero) return;
      const url = zoteroItemSelectUrl(zotero.libraryId, zotero.itemKey);
      if (url) void openExternal(url);
    },
  },
];

// Retain opaque extension URI snapshots without opening arbitrary schemes.
const unknownProvider: ChatContextProvider = {
  id: "unknown",
  extensionId: "unknown",
  matches: (ctx) =>
    Boolean(
      ctx.attachment &&
        !ctx.imageDataUrl &&
        /^(?!file:|https?:)[a-z][a-z0-9+.-]*:\/\//i.test(ctx.filePath ?? ""),
    ),
  isAvailable: () => false,
  icon: PaperclipIcon,
  dataAttribute: "data-extension-chip",
  ariaLabel: (ctx) => ctx.label,
  tooltip: (ctx) => ctx.label,
  isSameContext: (a, b) =>
    a.filePath === b.filePath && a.selectionKey === b.selectionKey,
  formatPrompt: (ctx) =>
    `[Attached extension snapshot]\n${ctx.label}\n${ctx.selectedText}`,
  activate() {},
};

export function resolveChatContextProvider(context: Partial<ChatContextBadge>) {
  return (
    CHAT_CONTEXT_PROVIDERS.find((provider) => provider.matches(context)) ??
    (unknownProvider.matches(context) ? unknownProvider : undefined)
  );
}
export function isExtensionChatContext(context: Partial<ChatContextBadge>) {
  return Boolean(resolveChatContextProvider(context));
}

export function getExtensionSnapshotMeta(message: string) {
  if (!message.startsWith("[zotero]")) return;
  return {
    label: message.includes("Before") ? "Before Zotero" : "Zotero",
    badgeColor: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  };
}
