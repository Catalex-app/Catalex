import { isExtensionChatContext } from "./extensions/chat-context-providers";
import {
  captureProposedDraft,
  isEarlierDraftContext,
  isSelectionRangeContextLabel,
  type ChatContextBadge,
} from "./chat-context";

/** One visibility rule for Mini, Half, and Full, including rejected sends. */
export function areLibraryPromptsExpanded(
  hasConversation: boolean,
  pinned: boolean,
  manualOverride?: boolean,
  autoExpand = true,
): boolean {
  return pinned || (manualOverride ?? (autoExpand && !hasConversation));
}

export {
  PROMPT_ICON_NAMES,
  type PromptIconName,
  type LibraryPrompt,
  PROMPT_AVAILABILITY_OPTIONS,
  DEFAULT_PROMPT_LIBRARY,
  PROMPT_CUSTOMIZATION_ENABLED,
  visiblePromptLibrary,
  migrateStockPromptIcons,
  normalizePromptLibrary,
  defaultPromptIconName,
  resolvePromptIcon,
} from "../../prompt-library";
import type { LibraryPrompt } from "../../prompt-library";

export interface PromptDiagnostic {
  from: number | null;
  to: number | null;
  line: number | null;
  endLine: number | null;
  severity: string;
  message: string;
}

/** Transient diagnostics from the same editor snapshot shown in Problems. */
export interface PromptDiagnosticSnapshot {
  projectRoot: string | null;
  draftSessionId: string | null;
  filePath: string;
  content: string;
  issues: PromptDiagnostic[];
}

export function isPromptSelection(context: ChatContextBadge) {
  return (
    !context.comment &&
    !context.imageDataUrl &&
    !isExtensionChatContext(context) &&
    Boolean(context.selectedText.trim()) &&
    (context.selectionPinned || isSelectionRangeContextLabel(context.label)) &&
    !context.selectionKey?.startsWith("file:")
  );
}

export function selectionPlaceholder(
  contexts: ChatContextBadge[],
  fallback: string,
) {
  return contexts.some(isPromptSelection)
    ? "Ask about this selection…"
    : fallback;
}

/** Resolve a captured selection against this exact text; stale snapshots never
 * borrow diagnostics from another file, draft, or edited selection. */
function selectionLines(selection: ChatContextBadge, content: string) {
  const match = selection.label.match(
    /:(\d+):(\d+)-(\d+):(\d+)(?: · PDF p\.\d+)?$/,
  );
  if (!match) return null;
  const [startLine, startColumn, endLine, endColumn] = match
    .slice(1)
    .map(Number);
  const lines = content.split("\n");
  const offset = (line: number, column: number) => {
    if (
      line < 1 ||
      line > lines.length ||
      column < 1 ||
      column > lines[line - 1].length + 1
    )
      return null;
    return (
      lines
        .slice(0, line - 1)
        .reduce((length, text) => length + text.length + 1, 0) +
      column -
      1
    );
  };
  const from = offset(startLine, startColumn),
    to = offset(endLine, endColumn);
  if (
    from === null ||
    to === null ||
    from >= to ||
    content.slice(from, to) !== selection.selectedText
  )
    return null;
  return { first: startLine, last: endColumn === 1 ? endLine - 1 : endLine };
}

export function resolveLibraryPromptContext(
  prompt: LibraryPrompt,
  contexts: ChatContextBadge[],
  file:
    | {
        relativePath: string;
        content?: string;
        type: string;
        isBinary?: boolean;
      }
    | undefined,
  draftSessionId: string | null,
  snapshot: PromptDiagnosticSnapshot | null = null,
  projectRoot: string | null = null,
): {
  context?: ChatContextBadge;
  contexts?: ChatContextBadge[];
  unavailable?: string;
} {
  const liveSelectionIndex = contexts.findIndex(
    (context) => isPromptSelection(context) && !context.selectionPinned,
  );
  const selectionIndex =
    liveSelectionIndex >= 0
      ? liveSelectionIndex
      : contexts.findIndex(isPromptSelection);
  const selection = selectionIndex >= 0 ? contexts[selectionIndex] : undefined;
  const textFile =
    file &&
    !file.isBinary &&
    typeof file.content === "string" &&
    !["pdf", "image"].includes(file.type)
      ? file
      : undefined;
  const fallbackFileContext = (): ChatContextBadge | undefined =>
    textFile
      ? {
          label: `@${textFile.relativePath}`,
          filePath: textFile.relativePath,
          selectedText: textFile.content!,
          selectionKey: `file:${textFile.relativePath}`,
          proposedDraft: captureProposedDraft(draftSessionId, textFile.content),
        }
      : undefined;
  if (prompt.availability === "selection" && !selection)
    return { unavailable: "Select text first" };
  if (prompt.availability !== "issues") {
    if (contexts.length > 0) {
      const resolvedContexts = contexts.map((item, index) =>
        index === selectionIndex ? { ...item, selectionPinned: true } : item,
      );
      return {
        context:
          selectionIndex >= 0
            ? resolvedContexts[selectionIndex]
            : resolvedContexts[0],
        contexts: resolvedContexts,
      };
    }
    const fileContext = fallbackFileContext();
    return fileContext ? { context: fileContext, contexts: [fileContext] } : {};
  }
  const unavailable = selection
    ? "No issues in this selection"
    : "No issues in this file";
  const diagnosticTarget = selection
    ? { ...selection, selectionPinned: true }
    : fallbackFileContext();
  if (
    !diagnosticTarget ||
    !textFile ||
    !snapshot ||
    snapshot.projectRoot !== projectRoot ||
    snapshot.draftSessionId !== draftSessionId ||
    snapshot.filePath !== diagnosticTarget.filePath ||
    snapshot.filePath !== textFile.relativePath ||
    snapshot.content !== textFile.content ||
    (selection &&
      isEarlierDraftContext(selection, draftSessionId, textFile.content))
  )
    return { unavailable };
  const range = selection ? selectionLines(selection, snapshot.content) : null;
  if (selection && !range) return { unavailable };
  const issues = snapshot.issues.filter(
    (issue) =>
      !range ||
      (issue.line !== null &&
        issue.line <= range.last &&
        (issue.endLine ?? issue.line) >= range.first),
  );
  if (!issues.length) return { unavailable };
  const diagnostics = issues.map(({ line, severity, message }) => ({
    line,
    severity,
    message,
  }));
  if (selection) {
    const context = { ...diagnosticTarget, diagnostics };
    const resolvedContexts = contexts.map((item, index) =>
      index === selectionIndex ? context : item,
    );
    return { context, contexts: resolvedContexts };
  }
  const activeFileIndex = contexts.findIndex(
    (item) => item.selectionKey === `file:${textFile.relativePath}`,
  );
  if (activeFileIndex >= 0) {
    const existing = contexts[activeFileIndex];
    const context = {
      ...diagnosticTarget,
      ...(existing.selectionPinned ? { selectionPinned: true } : {}),
      diagnostics,
    };
    const resolvedContexts = contexts.map((item, index) =>
      index === activeFileIndex ? context : item,
    );
    return { context, contexts: resolvedContexts };
  }
  const context = { ...diagnosticTarget, diagnostics };
  return { context, contexts: [...contexts, context] };
}
