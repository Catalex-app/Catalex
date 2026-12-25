import type { Text } from "@codemirror/state";
import type { ChatProvider } from "../../chat-provider";
import { PROVIDER_SHORT_LABELS } from "../../chat-provider";
import {
  type ChatContextBadge,
  resolveSelectionContextTargetInFiles,
} from "./chat-context";

/** Transient per-range anchor captured when an agent turn starts on a text file. */
export interface AgentWorkRange {
  id: string;
  filePath: string;
  start: number;
  end: number;
}

export interface AgentWorkTabInfo {
  tabId: string;
  tabTitle: string;
  provider: ChatProvider;
}

export interface AgentWorkTabRange extends AgentWorkRange, AgentWorkTabInfo {}

export interface MergedAgentWorkBlock {
  startLine: number;
  endLine: number;
  from: number;
  to: number;
  tabs: AgentWorkTabInfo[];
}

let nextWorkRangeId = 1;

function lineOffsetBounds(
  content: string,
  lineNumber: number,
): { start: number; end: number } | null {
  if (lineNumber < 1) return null;
  const lines = content.split("\n");
  if (lineNumber > lines.length) return null;
  let start = 0;
  for (let i = 0; i < lineNumber - 1; i += 1) {
    start += lines[i].length + 1;
  }
  const lineLength = lines[lineNumber - 1].length;
  return {
    start,
    end: Math.min(content.length, start + Math.max(1, lineLength)),
  };
}

/**
 * Extract concrete text-file ranges targeted by a prompt so the editor gutter
 * and minimap can indicate where the agent is working. Whole-file mentions,
 * images, Zotero items, and unanchored PDF quotes intentionally return none.
 */
export function extractAgentWorkRanges(
  contexts: readonly ChatContextBadge[],
  files: ReadonlyArray<{
    id: string;
    relativePath: string;
    content?: string;
    type?: string;
    isBinary?: boolean;
  }>,
  draftSessionId: string | null = null,
): AgentWorkRange[] {
  const ranges: AgentWorkRange[] = [];
  for (const context of contexts) {
    if (context.selectionKey?.startsWith("file:")) continue;
    if (context.imageDataUrl || context.zotero) continue;

    if (context.comment) {
      const file = files.find(
        (candidate) =>
          !candidate.isBinary &&
          typeof candidate.content === "string" &&
          !["pdf", "image"].includes(candidate.type ?? "") &&
          (candidate.relativePath === context.filePath ||
            candidate.id === context.filePath),
      );
      if (!file?.content) continue;
      const { from, to, line } = context.comment;
      if (
        typeof from === "number" &&
        typeof to === "number" &&
        from >= 0 &&
        to > from &&
        from < file.content.length
      ) {
        ranges.push({
          id: `work-${nextWorkRangeId++}`,
          filePath: file.relativePath,
          start: from,
          end: Math.min(to, file.content.length),
        });
      } else if (typeof line === "number") {
        const bounds = lineOffsetBounds(file.content, line);
        if (bounds && bounds.end > bounds.start) {
          ranges.push({
            id: `work-${nextWorkRangeId++}`,
            filePath: file.relativePath,
            start: bounds.start,
            end: bounds.end,
          });
        }
      }
      continue;
    }

    const target = resolveSelectionContextTargetInFiles(
      context,
      files,
      draftSessionId,
    );
    if (!target) continue;
    ranges.push({
      id: `work-${nextWorkRangeId++}`,
      filePath: target.filePath,
      start: target.start,
      end: target.end,
    });
  }
  return ranges;
}

/**
 * Convert active ranges to sorted, disjoint line blocks. Truly overlapping
 * intervals merge into one clean beam without double-stacking opacity, while
 * directly adjacent non-overlapping blocks stay distinct.
 */
export function mergeAgentWorkBlocks(
  doc: Pick<Text, "length" | "lineAt">,
  ranges: readonly AgentWorkTabRange[],
): MergedAgentWorkBlock[] {
  if (!ranges.length || doc.length === 0) return [];
  const normalized: Array<{
    startLine: number;
    endLine: number;
    from: number;
    to: number;
    tab: AgentWorkTabInfo;
  }> = [];

  for (const range of ranges) {
    const from = Math.max(0, Math.min(range.start, doc.length));
    const to = Math.max(from, Math.min(range.end, doc.length));
    if (from >= to) continue;
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(Math.max(from, to - 1)).number;
    normalized.push({
      startLine,
      endLine,
      from,
      to,
      tab: {
        tabId: range.tabId,
        tabTitle: range.tabTitle,
        provider: range.provider,
      },
    });
  }

  if (!normalized.length) return [];
  normalized.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  const merged: MergedAgentWorkBlock[] = [];
  for (const item of normalized) {
    const previous = merged[merged.length - 1];
    if (previous && item.startLine <= previous.endLine) {
      previous.endLine = Math.max(previous.endLine, item.endLine);
      previous.from = Math.min(previous.from, item.from);
      previous.to = Math.max(previous.to, item.to);
      if (!previous.tabs.some((tab) => tab.tabId === item.tab.tabId)) {
        previous.tabs.push(item.tab);
      }
    } else {
      merged.push({
        startLine: item.startLine,
        endLine: item.endLine,
        from: item.from,
        to: item.to,
        tabs: [item.tab],
      });
    }
  }
  return merged;
}

export function formatAgentWorkTooltip(
  tabs: readonly AgentWorkTabInfo[],
): string {
  if (!tabs.length) return "Agent working";
  const first = tabs[0];
  const providerLabel = PROVIDER_SHORT_LABELS[first.provider];
  const title = first.tabTitle.trim();
  const base =
    title && title !== "New Chat"
      ? `${providerLabel} · ${title}`
      : `${providerLabel} · Working`;
  if (tabs.length === 1) return base;
  const extra = tabs.length - 1;
  return `${base} + ${extra} other ${extra === 1 ? "chat" : "chats"}`;
}
