import {
  offsetToLineCol,
  useAgentChatStore,
  type TabState,
} from "@/stores/agent-chat-store";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { agentRuntimeProject } from "./agent-runtime-project";
import {
  captureProposedDraft,
  isSameSelectionContext,
  isSelectionRangeContextLabel,
  type ChatContextBadge,
} from "./chat-context";
import { isExtensionChatContext } from "./extensions/chat-context-providers";
import {
  getPanelWindowSession,
  openChatPanelSnapshot,
} from "./panel-window-runtime";
import { SELECTION_OWNER_EVENT } from "./workspace-events";

export function selectionChatTargets(
  tabs: TabState[],
  activeTabId: string,
  openPanels: string,
) {
  const open = new Set(openPanels.split("\n"));
  return tabs
    .filter(
      (tab) => !tab.archived && (tab.id === activeTabId || open.has(tab.id)),
    )
    .map((tab) => ({
      tab,
      location:
        tab.id === activeTabId
          ? open.has(tab.id)
            ? "Main & Pop-out"
            : "Main"
          : "Pop-out",
    }))
    .sort(
      (a, b) =>
        Number(b.tab.id === activeTabId) - Number(a.tab.id === activeTabId),
    );
}

/** Attach to an explicit chat without changing the active tab or submitting a prompt. */
export function pinSelectionToChat(
  tabId: string,
  context: ChatContextBadge,
  projectRoot: string,
): boolean {
  return (
    Boolean(context.selectedText) &&
    pinContextToChat(tabId, context, projectRoot)
  );
}

/** Whole-file references also support PDFs, binary files, and empty documents. */
export function pinFileToChat(
  tabId: string,
  filePath: string,
  content: string,
  projectRoot: string,
): boolean {
  return pinContextToChat(
    tabId,
    {
      label: `@${filePath}`,
      filePath,
      selectedText: content,
      selectionKey: `file:${filePath}`,
    },
    projectRoot,
  );
}

export function editorSelectionContext(
  files: readonly ProjectFile[],
  activeFileId: string | null,
  selectionRange: { start: number; end: number } | null,
  draftSessionId: string | null,
): ChatContextBadge | null {
  if (!selectionRange) return null;
  const file = files.find((f) => f.id === activeFileId);
  if (!file?.content) return null;
  const start = offsetToLineCol(file.content, selectionRange.start);
  const end = offsetToLineCol(file.content, selectionRange.end);
  return {
    proposedDraft: captureProposedDraft(draftSessionId, file.content),
    label: `@${file.relativePath}:${start.line}:${start.col}-${end.line}:${end.col}`,
    filePath: file.relativePath,
    selectedText: file.content.slice(selectionRange.start, selectionRange.end),
  };
}

/**
 * Clear live Author workspace selections and focused comments matching the
 * provided chat contexts, leaving open comment cards visible as unselected.
 */
export function clearAuthorLiveWorkspaceContexts(
  contexts: readonly ChatContextBadge[],
) {
  const doc = useDocumentStore.getState();
  doc.setSelectionPreviewRange(null);
  const currentComment = doc.commentSelectionContext;
  if (
    currentComment &&
    contexts.some(
      (context) =>
        context.comment && context.selectionKey === currentComment.selectionKey,
    )
  ) {
    doc.setCommentSelectionContext(null);
  }
  const documentEditor = agentRuntimeProject(doc).documentEditor;
  const currentEditorSelection = documentEditor
    ? editorSelectionContext(
        doc.files,
        doc.activeFileId,
        doc.selectionRange,
        doc.agentWorkspaceSessionId,
      )
    : null;
  const currentLiveText = documentEditor
    ? (doc.markdownSelectionContext ??
      doc.pdfSelectionContext ??
      currentEditorSelection)
    : null;
  const clearsTextSelection = Boolean(
    currentLiveText &&
      contexts.some(
        (context) =>
          !isExtensionChatContext(context) &&
          isSelectionRangeContextLabel(context.label) &&
          (context.label === currentEditorSelection?.label ||
            isSameSelectionContext(context, currentLiveText)),
      ),
  );
  if (clearsTextSelection) {
    doc.setSelectionRange(null);
    const ownerWindow =
      getPanelWindowSession() && window.opener && !window.opener.closed
        ? window.opener
        : window;
    ownerWindow.dispatchEvent(
      new ownerWindow.CustomEvent(SELECTION_OWNER_EVENT, {
        detail: "none",
      }),
    );
  }
}

function pinContextToChat(
  tabId: string,
  context: ChatContextBadge,
  projectRoot: string,
): boolean {
  const state = useAgentChatStore.getState();
  if (
    useDocumentStore.getState().projectRoot !== projectRoot ||
    state.chatProjectRoot !== projectRoot
  )
    return false;
  const target = selectionChatTargets(
    state.tabs,
    state.activeTabId,
    openChatPanelSnapshot(),
  ).find(({ tab }) => tab.id === tabId)?.tab;
  if (!target) return false;
  state.saveDraft(tabId, {
    ...target.draft,
    pinnedContexts: [
      ...target.draft.pinnedContexts.filter(
        (item) => !isSameSelectionContext(item, context),
      ),
      { ...context, selectionPinned: true },
    ],
  });
  return true;
}
