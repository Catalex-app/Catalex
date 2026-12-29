import { useSidebarMotion } from "../sidebar-motion";
import type { ScrollSyncChannel, ScrollSyncTarget } from "@/lib/scroll-sync";
import {
  editorInset,
  observeDrawer,
  isViewportCorrection,
} from "./editor-viewport";
import { formatMarkdownInline, formatMarkdownBlock } from "./markdown-editor";
import { useAppAction, useAppActions } from "@/hooks/use-app-actions";
import { saveFile } from "@/lib/save-file";
import { useActionTarget } from "@/hooks/use-action-target";
import { FilePanelHeader, formatSize } from "./file-panel-header";
import { MAX_TEXT_FILE_BYTES } from "@/lib/project-files";
import {
  builtinEditorExtensions,
  editorReviewMode,
} from "@/lib/extensions/editor-extensions";
import {
  normalizeDocumentText,
  normalizeReviewText,
  proposalMergeText,
  encodeDocumentText,
} from "@/lib/document-text";
import {
  createThreeWayMergeExtension,
  chooseThreeWayVersion,
  getThreeWayRegions,
  getThreeWaySelections,
  isThreeWayDeletion,
  type ThreeWayRegion,
} from "./three-way-merge-extension";
import type { AgentMergeSegment } from "@/lib/agent-workspace";
import { compileWorkspace } from "@/lib/workspace-compile";
import {
  COMMENT_PATHS_CHANGED_EVENT,
  remapCommentPath,
  type CommentPathChange,
} from "./comment-paths";
import { COMMENTS_RESTORED_EVENT } from "./inline-comment-storage";
import { toast } from "sonner";
import {
  computeGitLineChanges,
  type GitLineChange,
  type GitLineChangeKind,
} from "./git-line-changes";
import { EditorMinimap, editorMinimapUpdateListener } from "./editor-minimap";
import {
  AgentWorkGutterOverlay,
  agentWorkOwnsLine,
  agentWorkRangesField,
  agentWorkUpdateListener,
  collectMappedAgentWorkRanges,
  setAgentWorkRangesEffect,
} from "./agent-work-gutter";
import type { AgentWorkTabRange } from "@/lib/agent-work-focus";
import { EditorPanelContent, EditorTextHost } from "./editor-panel-content";
import type { MarkdownView } from "./markdown-view-switch";
import { MarkdownPreview } from "../preview/markdown-preview";
import {
  cancelReviewViewport,
  captureReviewViewport,
  mapReviewViewport,
  restoreReviewViewport,
  type ReviewViewport,
} from "./review-viewport";
import {
  countMarkdownCharacters,
  countMarkdownWords,
  useDocumentStatistics,
} from "./use-document-statistics";
import {
  breakCommentTypingGroup,
  clearCommentDraftHistory,
  type CommentHistoryScope,
} from "./comment-draft-history";
import { getActiveComment, setActiveComment } from "./active-comment";
import { attachCommentToChat } from "@/lib/comment-chat-context";
import { selectionReplaced } from "@/lib/chat-context";
import {
  createEditorSelectionSnapshot,
  editorSelectionContext,
} from "@/lib/selection-chat";
import {
  getPanelWindowSession,
  isReferencePanelWindow,
} from "@/lib/panel-window-runtime";
import {
  commentChangeTransaction,
  commentHistoryEffect,
  canApplyCommentHistory,
  commentHistory,
  recordCommentChange,
} from "./comment-history";
import {
  WorkspacePanel,
  type WorkspacePanelExpansion,
} from "../workspace-panel";
import { SELECTION_OWNER_EVENT } from "@/lib/workspace-events";
import { PDF_COMMENT_NAVIGATE_EVENT } from "@/lib/workspace-events";
import {
  cancelNavigationScroll,
  isNavigationScrolling,
} from "@/lib/navigation-scroll";
import { scrollToEditorPosition } from "./editor-navigation";
import {
  scrollAxis,
  captureEditorScroll,
  editorViewportCenter,
  restoreEditorPosition,
  type EditorScrollPosition,
} from "../reading-position";
import {
  diagnosticChatMode,
  type DiagnosticChatIssue,
} from "./diagnostic-chat";
import { diagnosticGutter } from "./diagnostic-gutter";
import { diagnosticTooltipPosition } from "./diagnostic-tooltip-position";
import { ProblemsMotion } from "./problems-motion";
import {
  CommentsPanel,
  CommentsSummaryButton,
  type CommentFilter,
} from "./comments-panel";
import { useFileCompileDiagnostics } from "@/hooks/use-file-compile-diagnostics";
import type { PromptDiagnostic } from "@/lib/prompt-library";
import { FilePreview } from "./file-preview";
import { useFileDecisionShortcut } from "./agent-file-review";
import {
  type ConflictFile,
  type ConflictOverview,
  advanceAfterGitConflictResolution,
  isTextEditorConflict,
} from "@/lib/git-conflicts";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useMemo,
  useLayoutEffect,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@/lib/desktop/core";
import {
  Compartment,
  EditorState,
  EditorSelection,
  Prec,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  BlockType,
  EditorView,
  GutterMarker,
  ViewPlugin,
  type ViewUpdate,
  gutter,
  keymap,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentMore,
  indentLess,
  insertNewline,
  toggleComment,
  undo,
  redo,
} from "@codemirror/commands";
import { useTheme } from "next-themes";
import {
  type SearchQuery,
  getSearchQuery,
  setSearchQuery as setSearchQueryEffect,
} from "@codemirror/search";
import {
  getChunks,
  getOriginalDoc,
  originalDocChangeEffect,
} from "@codemirror/merge";
import { latexLinter } from "codemirror-lang-latex";
import { forEachDiagnostic, type Diagnostic } from "@codemirror/lint";
import {
  getEditorFileChange,
  useDocumentStore,
  type ProjectFile,
} from "@/stores/document-store";
import {
  useProposedChangesStore,
  settleFileReview,
  type ProposedChange,
} from "@/stores/proposed-changes-store";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import { useHistoryStore, type FileDiff } from "@/stores/history-store";
import { type CompileDiagnostic } from "@/lib/latex-compiler";
import { useSettingsStore } from "@/stores/settings-store";
import { settleExternalFile } from "@/lib/external-file-changes";
import {
  ExternalFileReviewBar,
  externalReviewEdited,
} from "./external-file-review";
import { EditorToolbar } from "./editor-toolbar";
import {
  MarkdownEditorHeader,
  type MarkdownBlockFormat,
  type MarkdownInlineFormat,
} from "./markdown-editor-header";
import {
  LatexEditorHeader,
  type LatexBlockFormat,
  type LatexInlineFormat,
} from "./latex-editor-header";
import {
  CommentSelectionToolbar,
  SelectionToolbar,
  type ToolbarAction,
} from "./selection-toolbar";
import { CitationPopup, type CitationControls } from "./citation-popup";
import { storedCommentColor, type CommentColor } from "@/lib/comment-colors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  MessageSquareTextIcon,
  RotateCcwIcon,
  TagIcon,
  CopyIcon,
  XIcon,
} from "lucide-react";
import { ProposedChangesPanel } from "@/components/agent-chat/proposed-changes-panel";
import { GitConflictPanel } from "./git-conflict-panel";
import { ImagePreview } from "./image-preview";
import { EditorSearchBar, useEditorSearchBarMotion } from "./search-panel";
import {
  buildSearchQuery,
  countSearchMatches,
  createSelectionCaseAwareHighlights,
  DEFAULT_SEARCH_STATE,
  editorFindSignature,
  editorSearchActions,
  editorSearchExtensions,
  editorSearchShortcut,
  EMPTY_SEARCH_QUERY,
  focusEditorSearchInput,
  getCurrentMatchIndex,
  getNextMatch,
  getPreviousMatch,
  getSearchHistoryStep,
  normalizeSearchSeed,
  pushHistoryEntry,
  replaceAllEditorSearchMatches,
  replaceEditorSearchMatch,
  searchSelectionField,
  SEARCH_SELECTION_SEED_WINDOW_MS,
  selectClosestEditorSearchMatch,
  selectSearchMatch,
  type EditorSearchState,
  type HistoryDirection,
  type HistoryField,
  type SearchRange,
} from "./editor-search";
import {
  ProblemsPanel,
  ProblemsSummaryButton,
  type DiagnosticItem,
} from "./problems-panel";
import {
  type CompilerMarkerSnapshot,
  restoreCompilerMarkers,
  compileDiagnosticExtension,
  compileDiagnosticField,
  locateCompileDiagnostics,
  replaceCompileDiagnostics,
} from "./compile-diagnostics";
import { documentLinter } from "./document-linter";
import {
  PdfPreview,
  type PdfLayoutTarget,
  type ReviewerPdfControls,
} from "@/components/workspace/preview/pdf-preview";
import type { PdfReadingAnchorControl } from "@/components/workspace/preview/pdf-reading-anchor";
import { openPdfSource, type PdfSource } from "@/lib/mupdf/pdf-source";
import { createLogger } from "@/lib/debug/logger";
import { isMarkdownFile } from "@/lib/markdown";
import { markdownFileDrop } from "./markdown-file-drop";
import { markdownMathPreview } from "./markdown-math-preview";
import { isIncludedLatexFile } from "@/lib/latex-project";
import {
  createEditorColorSchemeExtensions,
  createEditorFontSizeTheme,
  createEditorLanguageExtension,
  createSelectionChipPreviewHighlight,
  editorLineExtensions,
  editorTextSurfaceExtensions,
  editorDiffExtensions,
  type EditorResolvedTheme,
} from "./editor-appearance";
import { MERGE_PREVIEW_REFRESH_EVENT } from "@/lib/workspace-events";
import { diskRefresh } from "./document-changes";
import {
  captureEditorHistory,
  createDocumentChangeSet,
  createReviewedEditState,
  retainEditorHistory,
  reviewDecisionHistory,
  type EditorHistorySnapshot,
} from "./editor-history";
import {
  createInlineCommentExtension,
  readCommentDocument,
  updateInlineCommentsEffect,
  isInlineCommentRangeAllowed,
  commentsAfterEditorUpdate,
  normalizeInlineCommentRange,
  beginCommentEdit,
  isCommentHighlight,
  isNewCommentDraft,
  saveCommentText,
  type InlineEditorComment,
  type InlineCommentActions,
} from "./inline-comments";
import {
  applyCommentPatch,
  type InlineCommentsByFile,
} from "./inline-comment-storage";
import { useProjectComments } from "./use-project-comments";
import {
  createProposalControls,
  createReviewMergeView,
  focusReviewChunk,
  getReviewChunkInfo,
  getReviewRanges,
} from "./proposal-review";

const log = createLogger("merge-view");
const GIT_STATS_REFRESH_EVENT = "catalex:git-stats-refresh";

function storeRefresh(
  files: ProjectFile[],
  id: string,
  before: string,
  after: string,
) {
  const exact = getEditorFileChange(files, id, before);
  return {
    changes: exact ?? createDocumentChangeSet(before, after),
    annotations: [
      Transaction.addToHistory.of(false),
      diskRefresh.of(exact ? "exact" : "inferred"),
    ],
  };
}
const gitConflictMergeClass = EditorView.editorAttributes.of({
  class: "cm-gitConflictMerge",
});

interface GitHeadFileContent {
  repo_found: boolean;
  head_content: string | null;
  ignored: boolean;
  unavailable?: boolean;
}

interface GitConflictFileContent {
  conflicted: boolean;
  version?: string | null;
  conflict_contents?: AgentMergeSegment[];
  ancestor_content?: string | null;
  current_content: string | null;
  incoming_content: string | null;
}

interface GitCommandResult {
  success: boolean;
  message: string;
}

interface EditorMergeChange extends ProposedChange {
  conflictVersion?: string;
  ancestorContent?: string | null;
  source: "proposal" | "git-conflict" | "external";
}

interface GitConflictResolutionAction {
  change: EditorMergeChange;
  beforeState: EditorState;
  historySnapshot: EditorHistorySnapshot;
  resultingContent: string;
  finalizedContent?: string;
}

function renderGitConflictControl(
  type: "reject" | "accept",
  action: (event: MouseEvent) => void,
) {
  const button = document.createElement("button");
  button.type = "button";
  button.name = type;
  button.textContent = type === "accept" ? "Use Incoming" : "Keep Current";
  button.setAttribute(
    "aria-label",
    type === "accept"
      ? "Use incoming for this conflict"
      : "Keep current for this conflict",
  );
  button.onmousedown = action;
  return button;
}

const gitGutterMarkerClasses: Record<GitLineChangeKind, string> = {
  add: "cm-gitLineAdd",
  delete: "cm-gitLineDelete",
  modify: "cm-gitLineModify",
};

class GitLineChangeMarker extends GutterMarker {
  elementClass: string;

  constructor(readonly kind: GitLineChangeKind) {
    super();
    this.elementClass = gitGutterMarkerClasses[kind];
  }
}

const gitLineChangeMarkers = {
  add: new GitLineChangeMarker("add"),
  delete: new GitLineChangeMarker("delete"),
  modify: new GitLineChangeMarker("modify"),
};

export function createGitLineChangeGutter(changes: GitLineChange[]) {
  const changeMap = new Map<number, GitLineChangeKind>();
  for (const change of changes) {
    changeMap.set(change.line, change.kind);
  }

  return gutter({
    class: "cm-gitChangeGutter",
    lineMarkerChange: (update) =>
      getChunks(update.startState)?.chunks !==
        getChunks(update.state)?.chunks ||
      update.startState.field(agentWorkRangesField, false) !==
        update.state.field(agentWorkRangesField, false),
    lineMarker(view, line) {
      if (changeMap.size === 0) return null;
      const lineNo = view.state.doc.lineAt(line.from).number;
      const kind = changeMap.get(lineNo);
      if (!kind) return null;
      // Pending review changes and active agent work own this visual lane.
      const review = getChunks(view.state);
      if (
        review?.chunks.some(
          (chunk) => line.from >= chunk.fromB && line.from < chunk.toB,
        )
      )
        return null;
      if (agentWorkOwnsLine(view.state, lineNo)) return null;
      return gitLineChangeMarkers[kind];
    },
    initialSpacer() {
      return gitLineChangeMarkers.modify;
    },
  });
}

function isInScrollbarGutter(event: MouseEvent, view: EditorView): boolean {
  const scroll = view.scrollDOM;
  const rect = scroll.getBoundingClientRect();
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  ) {
    return false;
  }

  const gutterWidth = 24;
  const hasVertical = scroll.scrollHeight > scroll.clientHeight + 1;
  const hasHorizontal = scroll.scrollWidth > scroll.clientWidth + 1;
  const inVertical = hasVertical && event.clientX >= rect.right - gutterWidth;
  const inHorizontal =
    hasHorizontal && event.clientY >= rect.bottom - gutterWidth;
  return inVertical || inHorizontal;
}

function destroyInternalMouseSelection(view: EditorView): void {
  const inputState = (
    view as EditorView & {
      inputState?: {
        mouseSelection?: { destroy?: () => void } | null;
        draggedContent?: unknown;
      };
    }
  ).inputState;
  const mouseSelection = inputState?.mouseSelection;
  if (mouseSelection?.destroy) {
    mouseSelection.destroy();
  }
  if (inputState) {
    inputState.mouseSelection = null;
    inputState.draggedContent = null;
  }
}

function createSelectionReactivationGuard(): Extension {
  return ViewPlugin.fromClass(
    class {
      private onMouseDown = (event: MouseEvent) => {
        const target = event.target;
        if (
          this.view.hasFocus ||
          this.view.state.field(searchSelectionField) ||
          !this.view.state.selection.ranges.some((range) => !range.empty) ||
          event.button !== 0 ||
          event.shiftKey ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          !(target instanceof Element) ||
          target.closest(
            '.cm-inlineCommentCard, button, input, textarea, select, a, [contenteditable="false"]',
          ) ||
          isInScrollbarGutter(event, this.view)
        ) {
          return;
        }

        // Consume the return click before CodeMirror starts a new selection.
        event.preventDefault();
        event.stopPropagation();
        this.view.focus();
      };

      constructor(readonly view: EditorView) {
        view.scrollDOM.addEventListener("mousedown", this.onMouseDown, true);
      }

      destroy() {
        this.view.scrollDOM.removeEventListener(
          "mousedown",
          this.onMouseDown,
          true,
        );
      }
    },
  );
}

function createScrollbarSelectionGuard(): Extension {
  return ViewPlugin.fromClass(
    class {
      private pointerDownInScrollbar = false;
      private sawPointerMove = false;

      private clearPointerState = () => {
        this.pointerDownInScrollbar = false;
        this.sawPointerMove = false;
      };

      private onMouseDown = (event: MouseEvent) => {
        if (
          event.button !== 0 ||
          event.shiftKey ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey
        ) {
          this.clearPointerState();
          return;
        }
        this.pointerDownInScrollbar = isInScrollbarGutter(event, this.view);
        this.sawPointerMove = false;
      };

      private onMouseMove = (event: MouseEvent) => {
        if (!this.pointerDownInScrollbar || (event.buttons & 1) === 0) return;
        this.sawPointerMove = true;
      };

      private onScroll = () => {
        if (!this.pointerDownInScrollbar || this.sawPointerMove) return;
        destroyInternalMouseSelection(this.view);
        this.view.dom.ownerDocument.defaultView
          ?.getSelection()
          ?.removeAllRanges();
      };

      constructor(readonly view: EditorView) {
        view.scrollDOM.addEventListener("mousedown", this.onMouseDown, true);
        view.scrollDOM.addEventListener("scroll", this.onScroll, true);
        view.scrollDOM.ownerDocument.addEventListener(
          "mousemove",
          this.onMouseMove,
          true,
        );
        view.scrollDOM.ownerDocument.addEventListener(
          "mouseup",
          this.clearPointerState,
          true,
        );
      }

      destroy() {
        this.view.scrollDOM.removeEventListener(
          "mousedown",
          this.onMouseDown,
          true,
        );
        this.view.scrollDOM.removeEventListener("scroll", this.onScroll, true);
        this.view.scrollDOM.ownerDocument.removeEventListener(
          "mousemove",
          this.onMouseMove,
          true,
        );
        this.view.scrollDOM.ownerDocument.removeEventListener(
          "mouseup",
          this.clearPointerState,
          true,
        );
      }
    },
  );
}

function getActiveFileContent(): string {
  const state = useDocumentStore.getState();
  const activeFile = state.files.find((f) => f.id === state.activeFileId);
  return activeFile?.content ?? "";
}

interface CachedEditorState extends EditorScrollPosition {
  document?: string;
  history?: Extension;
  review?: {
    change: EditorMergeChange;
    original: string;
    baseline: EditorHistorySnapshot;
    needsCenter: boolean;
    editedDraft: boolean;
    threeWayRegions?: readonly ThreeWayRegion[];
    threeWaySelections?: Readonly<
      Record<number, "ancestor" | "current" | "agent">
    >;
  };
  compilerDiagnostics?: CompilerMarkerSnapshot;
  cursor: number;
  reviewViewport?: ReviewViewport;
}

/** Session-only editor state, isolated by project, draft workspace, and file. */
const editorStateCache = new Map<string, CachedEditorState>();
let editorProjectEpoch = 0;

window.addEventListener(COMMENT_PATHS_CHANGED_EVENT, (event) => {
  const { projectRoot, changes } = (
    event as CustomEvent<{ projectRoot: string; changes: CommentPathChange[] }>
  ).detail;
  for (const [key, cached] of [...editorStateCache]) {
    const [root, workspace, file] = JSON.parse(key) as [
      string,
      string | null,
      string,
    ];
    if (root !== projectRoot || workspace) continue;
    const target = remapCommentPath(file, changes);
    if (target !== file) {
      editorStateCache.delete(key);
      editorStateCache.set(JSON.stringify([root, workspace, target]), cached);
    }
  }
});

function captureEditorState(view: EditorView): CachedEditorState {
  return {
    cursor: view.state.selection.main.head,
    ...captureEditorScroll(view),
  };
}

function restoreEditorScroll(
  view: EditorView,
  cached: EditorScrollPosition & { reviewViewport?: ReviewViewport },
): void {
  if (cached.reviewViewport) {
    restoreReviewViewport(view, cached.reviewViewport);
    return;
  }
  // Anchor restoration to the top visible line to avoid drift across remount/layout timing.
  const anchorPos = Math.min(cached.topLineFrom, view.state.doc.length);
  const block = view.lineBlockAt(anchorPos);
  const target = Math.max(0, block.top + cached.topLineOffset);
  view.scrollDOM.scrollTop = Number.isFinite(target)
    ? target
    : cached.scrollTop;
}

export function clearEditorStateCache(options?: {
  endProjectSession?: boolean;
}): void {
  // A closing view can unmount after the same project has reopened. Rewind
  // clears history within the existing session and keeps that view writable.
  if (options?.endProjectSession) editorProjectEpoch += 1;
  editorStateCache.clear();
  clearCommentDraftHistory();
}

function clearPromptDiagnostics() {
  if (useDocumentStore.getState().promptDiagnostics !== null)
    useDocumentStore.setState({ promptDiagnostics: null });
}

function editorScrollAxis(view: EditorView) {
  const scroll = view.scrollDOM;
  return scrollAxis(
    scroll,
    scroll.getBoundingClientRect().top +
      scroll.clientHeight / 2 -
      view.documentTop -
      scroll.scrollTop,
    view.lineBlockAt(view.state.doc.length).bottom,
  );
}

function liveEditorScrollTop(
  view: EditorView,
  position: number,
  fraction: number,
) {
  const clamped = Math.max(0, Math.min(position, view.state.doc.length));
  // Include CodeMirror's scroll-past-end space.
  if (clamped === view.state.doc.length && fraction === 1)
    return view.scrollDOM.scrollHeight;
  // Follow wrapped text, excluding block widgets for deleted lines and comments.
  const line = view.lineBlockAt(clamped);
  const block = Array.isArray(line.type)
    ? (line.type.find(
        (part) =>
          part.type === BlockType.Text &&
          part.from <= clamped &&
          part.to >= clamped,
      ) ?? line)
    : line;
  return editorScrollAxis(view).top(block.top + block.height * fraction);
}

interface LatexEditorProps {
  drawerRef?: React.RefObject<HTMLElement | null>;
  markdownView?: MarkdownView | null;
  searchAvailable?: boolean;
  layoutAnimating?: boolean;
  layoutTarget?: PdfLayoutTarget;
  pdfAnchorRef?: React.RefObject<PdfReadingAnchorControl | null>;
  expansion?: WorkspacePanelExpansion;
  fileConflict?: ConflictFile | null;
  currentConflictContent?: ReactNode;
  agentFileReviewContent?: ReactNode;
  reviewer?: ReviewerPdfControls & {
    textDecisionShortcut?: (target: EventTarget | null) => boolean;
  };
  useGlobalToolbar?: boolean;
  globalToolbarTarget?: HTMLElement | null;
  reviewToolbarTarget?: HTMLElement | null;
  assistantMode?: "duet" | "artisan";
  chatLayout?: "drawer" | "workspace";
  selectionAiEnabled?: boolean;
  suppressToolbar?: boolean;
  debugInlineCommentsByFile?: InlineCommentsByFile;
  scrollSyncEnabled?: boolean;
  scrollSyncPaused?: boolean;
  outlineTrackingEnabled?: boolean;
  scrollSyncTarget?: ScrollSyncChannel | null;
  onScrollPositionChange?: (
    position: number,
    sourceCoordinate?: number,
  ) => void;
  onLocateInPreview?: () => void;
}

function sendDiagnosticToChat(view: EditorView, issues: DiagnosticChatIssue[]) {
  if (isReferencePanelWindow()) return;
  const state = useDocumentStore.getState();
  const file = state.files.find((file) => file.id === state.activeFileId);
  const fileName = file?.relativePath ?? "main.tex";
  if (issues.length === 1) {
    const { diagnostic, from } = issues[0];
    const line = view.state.doc.lineAt(from).number;
    const context = `[Problem in ${fileName}:${line}]\n[Problem: ${diagnostic.message}]`;
    useAgentChatStore.getState().sendPrompt(`${context}\n\nFix this problem.`);
    return;
  }
  const problems = issues
    .map(
      ({ diagnostic, from }) =>
        `- ${fileName}:${view.state.doc.lineAt(from).number} — ${diagnostic.message}`,
    )
    .join("\n");
  useAgentChatStore
    .getState()
    .sendPrompt(
      `[Problems in ${fileName}]\n${problems}\n\nFix these problems.`,
    );
}

function editorSelectionToolbarAnchor(
  view: EditorView,
  start: number,
  end: number,
) {
  const viewport = view.scrollDOM.getBoundingClientRect();
  const top = Math.max(0, viewport.top);
  const bottom = Math.min(window.innerHeight, viewport.bottom);
  if (bottom <= top) return null;
  const length = view.state.doc.length;
  const from = Math.max(0, Math.min(start, end, length));
  const last = Math.max(from, Math.min(length, Math.max(start, end)) - 1);
  // CodeMirror may virtualize one of the endpoints.
  const selectionTop =
    view.coordsAtPos(from)?.top ??
    view.documentTop + view.lineBlockAt(from).top;
  const selectionBottom =
    view.coordsAtPos(last)?.bottom ??
    view.documentTop + view.lineBlockAt(last).bottom;
  if (selectionBottom <= top || selectionTop >= bottom) return null;
  return {
    top: selectionTop,
    left: view.contentDOM.getBoundingClientRect().left - 42 - 2,
    bounds: {
      top: top + 8,
      bottom: bottom - 8,
      left: 8,
      right: window.innerWidth - 8,
    },
  };
}

export function LatexEditor({
  drawerRef,
  markdownView,
  searchAvailable = true,
  layoutAnimating = false,
  layoutTarget,
  pdfAnchorRef,
  expansion,
  fileConflict = null,
  currentConflictContent,
  agentFileReviewContent,
  reviewer,
  useGlobalToolbar = false,
  globalToolbarTarget = null,
  reviewToolbarTarget = null,
  assistantMode = "duet",
  chatLayout = "drawer",
  selectionAiEnabled: requestedSelectionAiEnabled = assistantMode === "duet",
  suppressToolbar = false,
  debugInlineCommentsByFile,
  scrollSyncEnabled = false,
  scrollSyncPaused: syncPaused = false,
  outlineTrackingEnabled: trackOutline = true,
  scrollSyncTarget = null,
  onScrollPositionChange,
  onLocateInPreview,
}: LatexEditorProps = {}) {
  const sidebarMoving = useSidebarMotion();
  const scrollSyncPaused = syncPaused || sidebarMoving;
  const outlineTrackingEnabled = trackOutline && !sidebarMoving;
  const selectionAiEnabled =
    requestedSelectionAiEnabled && !isReferencePanelWindow();
  const renderReviewToolbar = (bar: ReactNode) =>
    reviewToolbarTarget ? createPortal(bar, reviewToolbarTarget) : bar;
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const citationControls = useRef<CitationControls | null>(null);
  const [editorMountNonce, setEditorMountNonce] = useState(0);
  const [editorReadyRevision, setEditorReadyRevision] = useState(0);
  useLayoutEffect(() => {
    const view = viewRef.current;
    const drawer = drawerRef?.current?.querySelector<HTMLElement>(
      "[data-chat-drawer-panel]",
    );
    if (view && drawer) return observeDrawer(view, drawer);
  }, [drawerRef, editorReadyRevision]);
  const [isTextEditorEditable, setIsTextEditorEditable] = useState(false);
  const repairQueuedRef = useRef(false);
  const outlineTrackingEnabledRef = useRef(outlineTrackingEnabled);
  outlineTrackingEnabledRef.current = outlineTrackingEnabled;
  const scrollSyncEnabledRef = useRef(scrollSyncEnabled);
  const onScrollPositionChangeRef = useRef(onScrollPositionChange);
  const onLocateInPreviewRef = useRef(onLocateInPreview);
  const scrollSyncFrameRef = useRef<number | null>(null);
  const followingPdfRef = useRef<ScrollSyncTarget | null>(null);
  const ignoreScrollSyncUntilRef = useRef(0);
  const lastScrollSyncPositionRef = useRef<number | null>(null);

  scrollSyncEnabledRef.current = scrollSyncEnabled && !scrollSyncPaused;
  onScrollPositionChangeRef.current = onScrollPositionChange;
  onLocateInPreviewRef.current = onLocateInPreview;

  const navigateSearchMatch = useCallback(
    (view: EditorView, match: { from: number; to: number }) => {
      if (scrollSyncEnabledRef.current) {
        // Re-selecting a match may not emit a new scroll event.
        ignoreScrollSyncUntilRef.current = performance.now() + 250;
        lastScrollSyncPositionRef.current = match.from;
        onScrollPositionChangeRef.current?.(match.from);
      }
      selectSearchMatch(view, match, editorInset(view));
    },
    [],
  );

  const files = useDocumentStore((s) => s.files);
  const activeFileId = useDocumentStore((s) => s.activeFileId);
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const agentWorkspaceRoot = useDocumentStore((s) => s.agentWorkspaceRoot);
  const reviewerSource = useDocumentStore((s) => s.projectRole === "reviewer");
  const commentScope = reviewerSource
    ? (reviewer?.commentScope ?? null)
    : projectRoot;
  const promptDraftSessionId = useDocumentStore(
    (s) => s.agentWorkspaceSessionId,
  );
  // These annotations belong to the source, not a potentially different draft.
  const commentProjectRoot = agentWorkspaceRoot ? null : commentScope;
  const isReviewApplying = useProposedChangesStore(
    (s) => !!s.workspaceReview?.isApplying,
  );
  const isEditorReadOnly = useDocumentStore(
    (s) =>
      s.isApplyingAgentDraft ||
      s.isAgentWorkspaceReadOnly ||
      s.isGitOperationRunning,
  );
  const setContent = useDocumentStore((s) => s.setContent);
  const setCursorPosition = useDocumentStore((s) => s.setCursorPosition);
  const setSelectionRange = useDocumentStore((s) => s.setSelectionRange);
  const selectionPreviewRange = useDocumentStore(
    (s) => s.selectionPreviewRange,
  );
  const jumpToPosition = useDocumentStore((s) => s.jumpToPosition);
  const jumpToPositionHighlight = useDocumentStore(
    (s) => s.jumpToPositionHighlight,
  );
  const jumpToSelectionRange = useDocumentStore((s) => s.jumpToSelectionRange);
  const clearJumpRequest = useDocumentStore((s) => s.clearJumpRequest);

  const activeFile = files.find((f) => f.id === activeFileId);
  const showSidecarUi =
    assistantMode === "duet" &&
    chatLayout === "drawer" &&
    !isReferencePanelWindow();
  const selectedCommentIdsJson = useAgentChatStore((state) =>
    JSON.stringify(
      state.tabs
        .find((tab) => tab.id === state.activeTabId)
        ?.draft.pinnedContexts.filter(
          (context) =>
            context.comment && context.filePath === activeFile?.relativePath,
        )
        .map((context) => context.comment!.id) ?? [],
    ),
  );
  const selectedCommentIds = useMemo<string[]>(
    () => JSON.parse(selectedCommentIdsJson),
    [selectedCommentIdsJson],
  );
  const activeFileWorkRangesJson = useAgentChatStore((state) => {
    const filePath = activeFile?.relativePath;
    if (!filePath) return "[]";
    const entries: AgentWorkTabRange[] = [];
    for (const tab of state.tabs) {
      if (!tab.isStreaming || tab.pauseState || !tab.activeWorkRanges?.length)
        continue;
      for (const range of tab.activeWorkRanges) {
        if (range.filePath !== filePath) continue;
        entries.push({
          ...range,
          tabId: tab.id,
          tabTitle: tab.title,
          provider: tab.provider,
        });
      }
    }
    return JSON.stringify(entries);
  });
  const activeFileWorkRanges = useMemo<AgentWorkTabRange[]>(
    () => JSON.parse(activeFileWorkRangesJson),
    [activeFileWorkRangesJson],
  );
  const requestDrawerCollapse = useAgentChatStore(
    (s) => s.requestDrawerCollapse,
  );
  const isTextFile =
    !activeFile?.isBinary &&
    (activeFile?.type === "tex" ||
      activeFile?.type === "csv" ||
      activeFile?.type === "bib" ||
      activeFile?.type === "style" ||
      activeFile?.type === "other");
  const isMarkdownDocument = isTextFile && isMarkdownFile(activeFile);
  const isLatexDocument = isTextFile && activeFile?.type === "tex";
  const activeFileContent = activeFile?.content;
  const isLargeFileNotLoaded =
    isTextFile && activeFileContent === undefined && !!activeFile;
  const loadFileContent = useDocumentStore((s) => s.loadFileContent);

  // History review state
  const reviewingSnapshot = useHistoryStore((s) => s.reviewingSnapshot);
  const historyDiffResult = useHistoryStore((s) => s.diffResult);

  const [imageScale, setImageScale] = useState(1.0);
  const [gitHeadRefreshNonce, setGitHeadRefreshNonce] = useState(0);
  const [editorSelectedText, setEditorSelectedText] = useState("");

  // Reset scale when switching files
  useEffect(() => {
    setImageScale(1.0);
    setEditorSelectedText("");
    setSelectionRangeForSearch(null);
    setSearchScopeRange(null);
    setSearchState((prev) =>
      prev.findInSelection ? { ...prev, findInSelection: false } : prev,
    );
  }, [activeFileId]);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchPanelRef = useRef<HTMLDivElement>(null);
  const [searchState, setSearchState] = useState(DEFAULT_SEARCH_STATE);
  const searchStateByFile = useRef(new Map<string, EditorSearchState>());
  const searchFile = useRef(activeFileId);
  const [selectionRangeForSearch, setSelectionRangeForSearch] =
    useState<SearchRange | null>(null);
  const [searchScopeRange, setSearchScopeRange] = useState<SearchRange | null>(
    null,
  );
  const [findHistory, setFindHistory] = useState<string[]>([]);
  const [replaceHistory, setReplaceHistory] = useState<string[]>([]);
  const [findHistoryIndex, setFindHistoryIndex] = useState(-1);
  const [replaceHistoryIndex, setReplaceHistoryIndex] = useState(-1);
  const findHistoryDraftRef = useRef("");
  const replaceHistoryDraftRef = useRef("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatch, setCurrentMatch] = useState(0);
  const [mergeChunkInfo, setMergeChunkInfo] = useState({
    total: 0,
    current: 0,
  });
  const panelsProjectKey = JSON.stringify(projectRoot);
  const problemsPanelPreference = useSettingsStore(
    (s) => s.editorProblemsPanelOpenByProject[panelsProjectKey],
  );
  const setEditorInfoBar = useSettingsStore((s) => s.setEditorInfoBar);
  const displayComments = useSettingsStore((s) => s.displayComments);
  const commentsPanelOpen = useSettingsStore(
    (s) =>
      s.displayComments &&
      (s.editorCommentsPanelOpenByProject[panelsProjectKey] ?? false),
  );
  const commentFilter = useSettingsStore(
    (s) => s.editorCommentFilterByProject[panelsProjectKey] ?? "all",
  );
  const saveCommentFilter = useSettingsStore((s) => s.setEditorCommentFilter);
  const setCommentFilter = (filter: CommentFilter) =>
    saveCommentFilter(panelsProjectKey, filter);
  const [commentNavigationSelection, setCommentNavigationSelection] = useState<{
    fileId: string;
    id: string;
  }>();
  const [minimapProblemSelection, setMinimapProblemSelection] = useState<{
    fileId: string;
    diagnostics: DiagnosticItem[];
  }>();
  const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>([]);
  const [gitHeadContent, setGitHeadContent] = useState<
    string | null | undefined
  >(undefined);
  const [activeGitConflict, setActiveGitConflict] =
    useState<EditorMergeChange | null>(null);
  const [activeGitDeletionConflict, setActiveGitDeletionConflict] =
    useState<ConflictFile | null>(null);
  const activeGitFileConflict =
    fileConflict?.document_path === activeFile?.relativePath
      ? fileConflict
      : null;
  const reviewerWholeFileConflict = reviewerSource && !!activeGitFileConflict;
  const separateConflictPanels = activeGitFileConflict?.ancestor != null;
  // Proposed changes for active file
  const proposedChanges = useProposedChangesStore((s) => s.changes);
  const workspaceSettlementError = useProposedChangesStore(
    (s) => s.workspaceReview?.settlementError ?? null,
  );
  const activeFileChange = useMemo(() => {
    if (!activeFile) return null;
    return (
      proposedChanges.find(
        (c) =>
          c.filePath === activeFile.relativePath &&
          (!c.workspaceSessionId ||
            c.workspaceSessionId ===
              useDocumentStore.getState().agentWorkspaceSessionId),
      ) ?? null
    );
  }, [proposedChanges, activeFile]);

  const isReviewDisplay = Boolean(
    activeFileChange ||
      activeGitFileConflict ||
      (activeGitConflict &&
        activeGitConflict.filePath === activeFile?.relativePath) ||
      (activeGitDeletionConflict &&
        activeGitDeletionConflict.document_path === activeFile?.relativePath),
  );
  const suppressSyntaxDiagnostics = isReviewDisplay || reviewerSource;
  const availableMarkdownView =
    isMarkdownDocument &&
    !reviewingSnapshot &&
    !isReviewDisplay &&
    !isLargeFileNotLoaded
      ? (markdownView ?? undefined)
      : undefined;
  const showMarkdownPreview = !!availableMarkdownView?.preview;
  const compileDiagnostics = useFileCompileDiagnostics(activeFileId);
  const [unlocatedCompileDiagnostics, setUnlocatedCompileDiagnostics] =
    useState<CompileDiagnostic[]>([]);
  const problemDiagnostics = useMemo<DiagnosticItem[]>(
    () => [
      ...(suppressSyntaxDiagnostics ? [] : diagnostics),
      ...(suppressSyntaxDiagnostics ? [] : unlocatedCompileDiagnostics).map(
        (diagnostic) => ({
          ...diagnostic,
          from: null,
          to: null,
          line: null,
          source: "compile" as const,
        }),
      ),
    ],
    [diagnostics, unlocatedCompileDiagnostics, suppressSyntaxDiagnostics],
  );
  const suppressSyntaxDiagnosticsRef = useRef(suppressSyntaxDiagnostics);
  const hasProblemErrors = problemDiagnostics.some(
    (diagnostic) => diagnostic.severity === "error",
  );
  const problemsPanelOpen =
    !reviewerSource &&
    !commentsPanelOpen &&
    (problemsPanelPreference ?? hasProblemErrors);

  suppressSyntaxDiagnosticsRef.current = suppressSyntaxDiagnostics;
  const lintCompartmentRef = useRef(new Compartment());
  const diagnosticChatCompartmentRef = useRef(new Compartment());
  const lintExtensionsRef = useRef<Extension>([]);
  const [gitConflictError, setGitConflictError] = useState<string | null>(null);
  const [isResolvingGitConflict, setIsResolvingGitConflict] = useState(false);
  const [
    inlineCommentsByFile,
    setInlineCommentsByFile,
    replayComment,
    inlineCommentsLoaded,
    canReplayComment,
  ] = useProjectComments(commentScope, (patch) => {
    if (reviewerSource && (patch.before?.pdf || patch.after?.pdf)) return;
    const view = viewRef.current;
    if (
      view &&
      !agentWorkspaceRoot &&
      !isMergeActiveRef.current &&
      activeFile?.relativePath === patch.filePath
    ) {
      recordCommentChange(view, patch);
      return;
    }
    // Comments belong to the source even while a draft or another file is open.
    const documents = useDocumentStore.getState();
    const sourceFile = (
      documents.sourceViewSnapshot?.files ?? documents.files
    ).find((file) => file.relativePath === patch.filePath);
    if (
      !sourceFile ||
      (sourceFile.content == null && sourceFile.type !== "pdf")
    )
      return;
    const key = JSON.stringify([projectRoot, null, sourceFile.id]);
    const cached = editorStateCache.get(key);
    const pending =
      pendingChangeRef.current?.filePath === patch.filePath
        ? pendingHistoryRef.current
        : null;
    const baseline = pending ?? cached?.review?.baseline;
    const document = baseline?.document ?? sourceFile.content ?? "";
    const retained =
      baseline?.retained ??
      (cached?.document === document ? cached.history : undefined);
    const state = EditorState.create({
      doc: document,
      extensions: [retained ?? history(), commentHistory(() => {})],
    });
    const next = commentChangeTransaction(state, patch).state;
    if (baseline) {
      const comments = applyCommentPatch(
        { [patch.filePath]: baseline.comments ?? [] },
        patch,
      )[patch.filePath];
      Object.assign(baseline, captureEditorHistory(next, document, comments));
    } else {
      editorStateCache.set(key, {
        cursor: 0,
        scrollTop: 0,
        topLineFrom: 0,
        topLineOffset: 0,
        ...cached,
        document,
        history: retainEditorHistory(next),
      });
    }
  });
  const replayCommentRef = useRef(replayComment);
  replayCommentRef.current = replayComment;
  const canReplayCommentRef = useRef(canReplayComment);
  canReplayCommentRef.current = canReplayComment;
  const [selectionCoords, setSelectionCoords] = useState<{
    top: number;
    left: number;
  } | null>(null);
  // When the selection toolbar is visible, prevent CM selection changes from clearing it.
  // Only explicit dismiss/send/action should clear the toolbar.
  const toolbarStickyRef = useRef(false);
  const parentRef = useRef<HTMLDivElement>(null);

  const { resolvedTheme } = useTheme();
  const editorColorScheme = useSettingsStore((s) => s.editorColorScheme);
  const editorFontSize = useSettingsStore((s) => s.editorFontSize);
  const showEditorMinimap = useSettingsStore((s) => s.showEditorMinimap);
  const effectiveEditorTheme: EditorResolvedTheme =
    resolvedTheme === "dark" ? "dark" : "light";

  const compileRef = useRef<() => void>(() => {});
  const isSearchOpenRef = useRef(false);
  const themeCompartmentRef = useRef(new Compartment());
  const fontSizeCompartmentRef = useRef(new Compartment());
  const historyCompartmentRef = useRef(new Compartment());
  useEffect(() => {
    const restored = (event: Event) => {
      if (
        (event as CustomEvent<{ projectRoot: string }>).detail.projectRoot !==
        projectRoot
      )
        return;
      clearEditorStateCache();
      const view = viewRef.current;
      if (view) {
        view.dispatch({
          effects: historyCompartmentRef.current.reconfigure([]),
        });
        view.dispatch({
          effects: historyCompartmentRef.current.reconfigure(history()),
        });
        gitConflictResolutionUndoStackRef.current = [];
      }
    };
    window.addEventListener(COMMENTS_RESTORED_EVENT, restored);
    return () => window.removeEventListener(COMMENTS_RESTORED_EVENT, restored);
  }, [projectRoot]);

  const readOnlyCompartmentRef = useRef(new Compartment());
  const mergeCompartmentRef = useRef(new Compartment());
  const gitGutterCompartmentRef = useRef(new Compartment());
  const inlineCommentsCompartmentRef = useRef(new Compartment());
  const commentSelectionRef = useRef<{
    commentId: string;
    view: EditorView;
    selection: EditorSelection;
  } | null>(null);
  const selectionHighlightsCompartmentRef = useRef(new Compartment());
  const selectionChipPreviewCompartmentRef = useRef(new Compartment());
  const isMergeActiveRef = useRef(false);
  const pendingChangeRef = useRef<EditorMergeChange | null>(null);
  const editedDraftRef = useRef(false);
  const pendingHistoryRef = useRef<EditorHistorySnapshot | null>(null);
  const reviewViewportRef = useRef<ReviewViewport | null>(null);
  const editorCacheKey = JSON.stringify([
    projectRoot,
    agentWorkspaceRoot,
    activeFileId,
  ]);
  const isConflictResolutionPendingRef = useRef(false);
  const failedGitConflictResolutionRef = useRef<EditorMergeChange | null>(null);
  const gitConflictResolutionUndoStackRef = useRef<
    GitConflictResolutionAction[]
  >([]);
  const resolveGitConflictRef = useRef<
    (
      view: EditorView,
      change: EditorMergeChange,
      historySnapshot: EditorHistorySnapshot,
      finalContent: string,
    ) => void
  >(() => {});
  const undoLastGitConflictResolutionRef = useRef<
    (view: EditorView) => boolean
  >(() => false);
  const mergeAutoCenterTokenRef = useRef(0);
  const proposalNeedsCenterRef = useRef(false);
  const handleKeepAllRef = useRef<() => void>(() => {});
  const handleUndoAllRef = useRef<() => void>(() => {});
  const diagnosticsRef = useRef<DiagnosticItem[]>([]);
  const searchStateRef = useRef(searchState);
  const lastNonEmptySelectionTextRef = useRef("");
  const lastNonEmptySelectionAtRef = useRef(0);
  const activeFileRelativePathRef = useRef<string | null>(null);

  activeFileRelativePathRef.current = activeFile?.relativePath ?? null;

  const clearSelectionUiState = useCallback(() => {
    toolbarStickyRef.current = false;
    setSelectionCoords(null);
    useDocumentStore.getState().syncSelectionRange(null);
    setSelectionRangeForSearch(null);
    setSearchScopeRange(null);
    setSearchState((prev) =>
      prev.findInSelection ? { ...prev, findInSelection: false } : prev,
    );
  }, []);

  useEffect(() => {
    isSearchOpenRef.current = isSearchOpen;
  }, [isSearchOpen]);

  const activeFileDocumentComments = useMemo(() => {
    if (!activeFile) return [];
    if (agentWorkspaceRoot && !debugInlineCommentsByFile) return [];
    const commentsByFile = debugInlineCommentsByFile ?? inlineCommentsByFile;
    return commentsByFile[activeFile.relativePath] ?? [];
  }, [
    activeFile?.relativePath,
    debugInlineCommentsByFile,
    inlineCommentsByFile,
    agentWorkspaceRoot,
  ]);
  const allActiveFileInlineComments = useMemo(
    () =>
      displayComments
        ? activeFileDocumentComments.filter((c) => !c.resolved)
        : [],
    [activeFileDocumentComments, displayComments],
  );

  useEffect(() => {
    if (searchFile.current === activeFileId) return;
    if (searchFile.current) {
      searchStateByFile.current.set(searchFile.current, {
        ...searchStateRef.current,
        findInSelection: false,
      });
    }
    searchFile.current = activeFileId;
    setIsSearchOpen(false);
    setSearchState(
      (activeFileId && searchStateByFile.current.get(activeFileId)) ||
        DEFAULT_SEARCH_STATE,
    );
  }, [activeFileId]);

  useEffect(() => {
    searchStateRef.current = searchState;
  }, [searchState]);

  const findQuery = useMemo(
    () => buildSearchQuery(searchState, searchScopeRange),
    [searchState, searchScopeRange],
  );
  const searchQueryObject =
    isSearchOpen && searchState.scope !== "comments"
      ? findQuery
      : EMPTY_SEARCH_QUERY;

  const pushFindHistory = useCallback((value: string) => {
    setFindHistory((prev) => pushHistoryEntry(prev, value));
  }, []);

  const pushReplaceHistory = useCallback((value: string) => {
    setReplaceHistory((prev) => pushHistoryEntry(prev, value));
  }, []);

  const updateSearchMetrics = useCallback(
    (view: EditorView | null, query: SearchQuery = searchQueryObject) => {
      if (!view || !query.search || !query.valid) {
        setMatchCount(0);
        setCurrentMatch(0);
        return;
      }
      const totalMatches = countSearchMatches(view.state, query);
      setMatchCount(totalMatches);
      if (totalMatches === 0) {
        setCurrentMatch(0);
        return;
      }
      const selected = view.state.selection.main;
      const index = getCurrentMatchIndex(view.state, query, {
        from: selected.from,
        to: selected.to,
      });
      setCurrentMatch(index > 0 ? index : 1);
    },
    [searchQueryObject],
  );

  const searchAvailableRef = useRef(searchAvailable);
  useLayoutEffect(() => {
    searchAvailableRef.current = searchAvailable;
  }, [searchAvailable]);
  const focusSearchInput = useCallback(() => {
    focusEditorSearchInput(searchPanelRef.current);
  }, []);
  const openSearch = useCallback(
    (showReplace = false, seedFindText?: string) => {
      if (!searchAvailableRef.current) return;
      if (isSearchOpenRef.current) {
        if (showReplace) {
          setSearchState((previous) => ({ ...previous, showReplace: true }));
        }
        focusSearchInput();
        return;
      }
      const view = viewRef.current;
      const liveSelectionText =
        view && !view.state.selection.main.empty
          ? view.state.sliceDoc(
              view.state.selection.main.from,
              view.state.selection.main.to,
            )
          : "";
      const domSelectionText =
        view?.dom.ownerDocument.defaultView?.getSelection?.()?.toString() ?? "";
      const recentSelectionText =
        Date.now() - lastNonEmptySelectionAtRef.current <=
        SEARCH_SELECTION_SEED_WINDOW_MS
          ? lastNonEmptySelectionTextRef.current
          : "";
      const selectedText = normalizeSearchSeed(
        seedFindText ||
          liveSelectionText ||
          domSelectionText ||
          recentSelectionText,
      );
      if (showSidecarUi) {
        requestDrawerCollapse();
      }
      setEditorInfoBar(panelsProjectKey, null);
      setIsSearchOpen(true);
      setSearchState((prev) => {
        return {
          ...prev,
          showReplace: showReplace || prev.showReplace,
          findText: prev.findText || selectedText,
        };
      });
      if (selectedText) {
        setFindHistoryIndex(-1);
        findHistoryDraftRef.current = "";
      }
    },
    [
      focusSearchInput,
      panelsProjectKey,
      requestDrawerCollapse,
      setEditorInfoBar,
      showSidecarUi,
    ],
  );

  const closeSearch = useCallback(() => {
    pushFindHistory(searchStateRef.current.findText);
    pushReplaceHistory(searchStateRef.current.replaceText);
    setIsSearchOpen(false);
    setSearchScopeRange(null);
    setSearchState((prev) => ({
      ...prev,
      findInSelection: false,
    }));
    setFindHistoryIndex(-1);
    setReplaceHistoryIndex(-1);
    findHistoryDraftRef.current = "";
    replaceHistoryDraftRef.current = "";
    setMatchCount(0);
    setCurrentMatch(0);
    viewRef.current?.focus();
  }, [pushFindHistory, pushReplaceHistory]);

  useEffect(() => {
    if (
      isSearchOpen &&
      (!searchAvailable || commentsPanelOpen || problemsPanelOpen)
    ) {
      setIsSearchOpen(false);
      setSearchScopeRange(null);
      setSearchState((previous) => ({ ...previous, findInSelection: false }));
    }
  }, [isSearchOpen, searchAvailable, commentsPanelOpen, problemsPanelOpen]);

  const navigateHistory = useCallback(
    (field: HistoryField, direction: HistoryDirection) => {
      const find = field === "find";
      const draft = find ? findHistoryDraftRef : replaceHistoryDraftRef;
      const step = getSearchHistoryStep(
        find ? findHistory : replaceHistory,
        find ? findHistoryIndex : replaceHistoryIndex,
        draft.current,
        find ? searchState.findText : searchState.replaceText,
        direction,
      );
      if (!step) return;
      draft.current = step.draft;
      if (find) {
        setFindHistoryIndex(step.index);
        setSearchState((prev) => ({ ...prev, findText: step.value }));
      } else {
        setReplaceHistoryIndex(step.index);
        setSearchState((prev) => ({ ...prev, replaceText: step.value }));
      }
    },
    [
      findHistory,
      replaceHistory,
      findHistoryIndex,
      replaceHistoryIndex,
      searchState.findText,
      searchState.replaceText,
    ],
  );

  const activeMergeChange = useMemo<EditorMergeChange | null>(() => {
    const prepare = (raw: EditorMergeChange): EditorMergeChange => {
      const change = normalizeReviewText(raw);
      return change.conflictContents && !change.resolvedConflict
        ? {
            ...change,
            newContent: proposalMergeText(change.conflictContents),
          }
        : change;
    };
    if (activeGitConflict) return prepare(activeGitConflict);
    if (
      !activeFileChange &&
      activeFile?.externalChange &&
      activeFile.externalChange.disk !== null
    ) {
      return {
        id: activeFile.externalChange.id,
        filePath: activeFile.relativePath,
        absolutePath: activeFile.absolutePath,
        oldContent: activeFile.content ?? "",
        newContent: normalizeDocumentText(
          activeFile.externalChange.reviewContent ??
            activeFile.externalChange.disk,
        ),
        toolName: "External change",
        timestamp: 0,
        source: "external",
      };
    }
    if (!activeFileChange) return null;
    return prepare({ ...activeFileChange, source: "proposal" });
  }, [activeFileChange, activeGitConflict, activeFile]);

  const settleExternal = async (content: string | null) => {
    if (!activeFile?.externalChange) return;
    await settleExternalFile(
      () =>
        useDocumentStore
          .getState()
          .resolveExternalFile(
            activeFile.id,
            activeFile.externalChange!.id,
            content,
          ),
      setGitConflictError,
      setIsResolvingGitConflict,
    );
  };

  resolveGitConflictRef.current = (
    view,
    change,
    historySnapshot,
    finalContent,
  ) => {
    if (
      change.source !== "git-conflict" ||
      isConflictResolutionPendingRef.current ||
      !projectRoot
    ) {
      return;
    }

    isConflictResolutionPendingRef.current = true;
    failedGitConflictResolutionRef.current = null;
    setIsResolvingGitConflict(true);
    setGitConflictError(null);
    const navigation = useDocumentStore.getState();
    const diskText = encodeDocumentText(
      finalContent,
      useDocumentStore
        .getState()
        .files.find((file) => file.relativePath === change.filePath)
        ?.diskContent ?? "",
    );
    const resolve = change.conflictVersion
      ? invoke<GitCommandResult>("git_panel_resolve_conflict", {
          projectRoot,
          filePath: change.filePath,
          expectedVersion: change.conflictVersion,
          content: diskText,
        })
      : (async () => {
          useDocumentStore
            .getState()
            .updateFileContent(change.filePath, finalContent);
          await useDocumentStore.getState().saveFile(change.filePath);
          return invoke<GitCommandResult>("git_panel_resolve_conflict", {
            projectRoot,
            filePath: change.filePath,
          });
        })();
    void resolve
      .then(async (result) => {
        if (!result.success) throw new Error(result.message);
        if (change.conflictVersion) {
          useDocumentStore.setState((state) =>
            state.projectRoot === projectRoot && !state.agentWorkspaceRoot
              ? {
                  files: state.files.map((file) =>
                    file.relativePath === change.filePath
                      ? {
                          ...file,
                          content: finalContent,
                          diskContent: diskText,
                          isDirty: false,
                        }
                      : file,
                  ),
                }
              : {},
          );
        }

        const actionStack = gitConflictResolutionUndoStackRef.current;
        const lastAction = actionStack[actionStack.length - 1];
        if (
          lastAction?.change.id === change.id &&
          lastAction.resultingContent === finalContent
        ) {
          lastAction.finalizedContent = finalContent;
        }

        if (
          viewRef.current === view &&
          pendingChangeRef.current?.id === change.id
        ) {
          clearSelectionUiState();
          setMergeChunkInfo({ total: 0, current: 0 });
          view.dispatch({
            effects: mergeCompartmentRef.current.reconfigure([]),
          });
          isMergeActiveRef.current = false;
          view.dispatch({
            effects: historyCompartmentRef.current.reconfigure(
              reviewedHistory(view, historySnapshot, finalContent),
            ),
          });
          pendingChangeRef.current = null;
          pendingHistoryRef.current = null;
          view.focus();
        }

        setActiveGitConflict((current) =>
          current?.filePath === change.filePath ? null : current,
        );
        window.dispatchEvent(new CustomEvent(GIT_STATS_REFRESH_EVENT));
        await advanceAfterGitConflictResolution(navigation, change.filePath);
      })
      .catch((error) => {
        failedGitConflictResolutionRef.current = change;
        setGitConflictError(
          error instanceof Error ? error.message : String(error),
        );
        if (
          viewRef.current === view &&
          activeFileRelativePathRef.current === change.filePath
        )
          view.focus();
      })
      .finally(() => {
        isConflictResolutionPendingRef.current = false;
        setIsResolvingGitConflict(false);
      });
  };

  undoLastGitConflictResolutionRef.current = (view) => {
    if (isMergeActiveRef.current && pendingChangeRef.current?.conflictContents)
      return false;
    const actions = gitConflictResolutionUndoStackRef.current;
    const action = actions[actions.length - 1];
    if (
      !action ||
      activeFileRelativePathRef.current !== action.change.filePath
    ) {
      return false;
    }

    if (isConflictResolutionPendingRef.current) return true;

    const expectedContent = isMergeActiveRef.current
      ? action.resultingContent
      : action.finalizedContent;
    if (
      expectedContent === undefined ||
      view.state.doc.toString() !== expectedContent
    ) {
      return false;
    }

    const restoreAction = () => {
      actions.pop();
      pendingChangeRef.current = action.change;
      pendingHistoryRef.current = action.historySnapshot;
      isMergeActiveRef.current = true;
      view.setState(action.beforeState);
      const chunks = getReviewRanges(view.state);
      setMergeChunkInfo({
        total: chunks.length,
        current: chunks.length > 0 ? 1 : 0,
      });
      if (action.change.conflictVersion) {
        useDocumentStore.setState((state) => ({
          files: state.files.map((file) =>
            file.relativePath === action.change.filePath
              ? { ...file, content: view.state.doc.toString(), isDirty: false }
              : file,
          ),
        }));
      } else {
        useDocumentStore
          .getState()
          .updateFileContent(action.change.filePath, view.state.doc.toString());
      }
      window.dispatchEvent(new CustomEvent(MERGE_PREVIEW_REFRESH_EVENT));
      view.focus();
    };

    if (isMergeActiveRef.current) {
      restoreAction();
      return true;
    }

    if (!projectRoot) return false;

    isConflictResolutionPendingRef.current = true;
    setIsResolvingGitConflict(true);
    setGitConflictError(null);

    void invoke<GitCommandResult>("git_panel_reopen_conflict", {
      projectRoot,
      filePath: action.change.filePath,
    })
      .then((result) => {
        if (!result.success) throw new Error(result.message);
        return invoke<GitConflictFileContent>("git_conflict_file_content", {
          projectRoot,
          filePath: action.change.filePath,
        });
      })
      .then((conflict) => {
        if (
          !conflict.conflicted ||
          conflict.current_content === null ||
          conflict.incoming_content === null
        ) {
          throw new Error("Git did not restore the previous conflict state");
        }

        if (activeFileRelativePathRef.current === action.change.filePath) {
          restoreAction();
          setActiveGitConflict({
            ...action.change,
            ancestorContent: conflict.ancestor_content,
            conflictVersion: conflict.version ?? undefined,
            oldContent: conflict.current_content,
            newContent: action.change.resolvedConflict
              ? action.change.newContent
              : conflict.incoming_content,
            timestamp: Date.now(),
          });
        }
        window.dispatchEvent(new CustomEvent(GIT_STATS_REFRESH_EVENT));
      })
      .catch((error) => {
        gitConflictResolutionUndoStackRef.current = [];
        log.error("failed to undo the last Git conflict action", {
          error: String(error),
        });
        if (viewRef.current === view) undo(view);
      })
      .finally(() => {
        isConflictResolutionPendingRef.current = false;
        setIsResolvingGitConflict(false);
        if (viewRef.current === view) view.focus();
      });

    return true;
  };

  const resolveGitDeletionConflict = async (
    choice: "ancestor" | "current" | "incoming",
  ) => {
    const conflict = activeGitDeletionConflict;
    if (!conflict || !projectRoot || isConflictResolutionPendingRef.current)
      return;
    const navigation = useDocumentStore.getState();
    isConflictResolutionPendingRef.current = true;
    setIsResolvingGitConflict(true);
    setGitConflictError(null);
    try {
      await useDocumentStore.getState().runGitOperation(
        projectRoot,
        {
          saveFiles: [],
          discardFiles: conflict.document_path ? [conflict.document_path] : [],
        },
        () =>
          invoke("git_panel_resolve_conflict_side", {
            projectRoot,
            filePath: conflict.path,
            choice,
            expectedVersion: conflict.version,
          }),
      );
      setActiveGitDeletionConflict(null);
      window.dispatchEvent(new CustomEvent(GIT_STATS_REFRESH_EVENT));
      await advanceAfterGitConflictResolution(navigation, conflict.path);
    } catch (error) {
      setGitConflictError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      isConflictResolutionPendingRef.current = false;
      setIsResolvingGitConflict(false);
    }
  };

  const retainSettledSourceHistory = (
    view: EditorView,
    change: EditorMergeChange,
  ) => {
    const anchor = reviewViewportRef.current;
    const viewport = anchor
      ? mapReviewViewport(anchor, view.state.doc.toString())
      : undefined;
    if (viewport) restoreReviewViewport(view, viewport);
    if (!change.workspaceSessionId) return;
    const sourceFile = useDocumentStore
      .getState()
      .sourceViewSnapshot?.files.find(
        (file) => file.relativePath === change.filePath,
      );
    if (!sourceFile) return;
    editorStateCache.set(JSON.stringify([projectRoot, null, sourceFile.id]), {
      ...captureEditorState(view),
      ...(viewport
        ? { reviewViewport: viewport, cursor: viewport.cursor }
        : {}),
      document: view.state.doc.toString(),
      history: retainEditorHistory(view.state),
    });
  };

  const renderProposalControl = createProposalControls(
    () => viewRef.current,
    () => useProposedChangesStore.getState().workspaceReview?.isApplying,
    (viewport) => {
      reviewViewportRef.current = viewport;
    },
  );

  const useGitStartingFile = () => {
    const view = viewRef.current;
    const change = pendingChangeRef.current;
    const historySnapshot = pendingHistoryRef.current;
    if (
      !view ||
      !change ||
      change.source !== "git-conflict" ||
      !historySnapshot ||
      change.ancestorContent == null ||
      isConflictResolutionPendingRef.current
    )
      return;
    const content = change.ancestorContent;
    gitConflictResolutionUndoStackRef.current.push({
      change,
      beforeState: view.state,
      historySnapshot,
      resultingContent: content,
    });
    view.dispatch({
      changes: createDocumentChangeSet(view.state.doc.toString(), content),
      annotations: Transaction.addToHistory.of(false),
    });
    window.dispatchEvent(new CustomEvent(MERGE_PREVIEW_REFRESH_EVENT));
    resolveGitConflictRef.current(view, change, historySnapshot, content);
  };

  const markThreeWayResolution = (
    view: EditorView,
    change: EditorMergeChange,
  ) => {
    if (!change.conflictContents || change.source !== "proposal") return;
    const deleteFile = isThreeWayDeletion(
      view.state,
      change.conflictContents,
      change.conflictMissingVersions,
    );
    useProposedChangesStore
      .getState()
      .resolveConflict(change.id, view.state.doc.toString(), deleteFile);
  };

  const useStartingRegions = () => {
    const view = viewRef.current;
    if (!view || !pendingChangeRef.current?.conflictContents) return;
    chooseThreeWayVersion(view, "ancestor");
    handleKeepAllRef.current();
  };

  // Install the same final anchor geometry used to construct native undo before
  // a save acknowledgement can arrive. Otherwise immediate undo can start with
  // source ranges still attached to the accepted replacement document.
  function reviewedHistory(
    view: EditorView,
    snapshot: EditorHistorySnapshot,
    finalDocument: string,
  ): Extension {
    const restored = createReviewedEditState(
      view.state,
      snapshot,
      finalDocument,
    );
    if (!agentWorkspaceRoot && activeFile) {
      const filePath = activeFile.relativePath;
      useDocumentStore
        .getState()
        .updateFileContent(activeFile.id, finalDocument);
      const mapped = new Map(
        (readCommentDocument(restored)?.comments ?? []).map((comment) => [
          comment.id,
          comment,
        ]),
      );
      setInlineCommentsByFile((current) => {
        const comments = (current[filePath] ?? []).map((comment) => {
          const anchor = mapped.get(comment.id);
          return anchor
            ? {
                ...comment,
                from: anchor.from,
                to: anchor.to,
                line: anchor.line,
                positionReset: anchor.positionReset,
                removedAnchor: anchor.removedAnchor,
              }
            : comment;
        });
        view.dispatch({
          effects: updateInlineCommentsEffect.of({ comments }),
          annotations: Transaction.addToHistory.of(false),
        });
        return { ...current, [filePath]: comments };
      });
    }
    return retainEditorHistory(restored);
  }

  // Keep all changes (⌘Y)
  handleKeepAllRef.current = () => {
    if (useProposedChangesStore.getState().workspaceReview?.isApplying) return;
    if (pendingChangeRef.current?.source === "external") {
      void settleExternal(pendingChangeRef.current.newContent);
      return;
    }
    if (activeGitDeletionConflict) {
      void resolveGitDeletionConflict("incoming");
      return;
    }
    const view = viewRef.current;
    const change = pendingChangeRef.current;
    const historySnapshot = pendingHistoryRef.current;
    if (!view || !change || !historySnapshot) return;
    if (change.conflictContents) {
      chooseThreeWayVersion(view, "agent");
      markThreeWayResolution(view, change);
    }
    if (change.source === "git-conflict") {
      const incomingResult =
        change.conflictContents || change.resolvedConflict
          ? view.state.doc.toString()
          : change.newContent;
      gitConflictResolutionUndoStackRef.current.push({
        change,
        beforeState: view.state,
        historySnapshot,
        resultingContent: incomingResult,
      });
      const currentContent = view.state.doc.toString();
      view.dispatch({
        changes: createDocumentChangeSet(currentContent, incomingResult),
        annotations: Transaction.addToHistory.of(false),
      });
      window.dispatchEvent(new CustomEvent(MERGE_PREVIEW_REFRESH_EVENT));
      resolveGitConflictRef.current(
        view,
        change,
        historySnapshot,
        incomingResult,
      );
      return;
    }
    // The displayed result includes manual edits and rejected hunks. Applying
    // the remaining proposal must preserve those explicit review decisions.
    const acceptedContent = view.state.doc.toString();
    reviewViewportRef.current = captureReviewViewport(view);
    clearSelectionUiState();
    setMergeChunkInfo({ total: 0, current: 0 });
    const currentContent = view.state.doc.toString();
    view.dispatch({
      changes: createDocumentChangeSet(currentContent, acceptedContent),
      selection: {
        anchor: mapReviewViewport(reviewViewportRef.current, acceptedContent)
          .cursor,
      },
      effects: mergeCompartmentRef.current.reconfigure([]),
      annotations: Transaction.addToHistory.of(false),
    });
    isMergeActiveRef.current = false;
    view.dispatch({
      effects: historyCompartmentRef.current.reconfigure(
        reviewedHistory(view, historySnapshot, acceptedContent),
      ),
    });
    retainSettledSourceHistory(view, change);
    useDocumentStore
      .getState()
      .updateFileContent(change.filePath, acceptedContent);
    void settleFileReview(change.id, true).catch((error) =>
      toast.error(`Could not accept changes: ${String(error)}`),
    );
    pendingChangeRef.current = null;
    pendingHistoryRef.current = null;
    view.focus();
  };

  // Undo all changes (⌘N)
  handleUndoAllRef.current = () => {
    if (useProposedChangesStore.getState().workspaceReview?.isApplying) return;
    if (pendingChangeRef.current?.source === "external") {
      void settleExternal(pendingChangeRef.current.oldContent);
      return;
    }
    if (activeGitDeletionConflict) {
      void resolveGitDeletionConflict("current");
      return;
    }
    const view = viewRef.current;
    const change = pendingChangeRef.current;
    const historySnapshot = pendingHistoryRef.current;
    if (!view || !change || !historySnapshot) return;
    if (change.conflictContents) {
      chooseThreeWayVersion(view, "current");
      handleKeepAllRef.current();
      return;
    }
    if (change.source === "git-conflict") {
      gitConflictResolutionUndoStackRef.current.push({
        change,
        beforeState: view.state,
        historySnapshot,
        resultingContent: change.oldContent,
      });
      const currentContent = view.state.doc.toString();
      view.dispatch({
        changes: createDocumentChangeSet(currentContent, change.oldContent),
        annotations: Transaction.addToHistory.of(false),
      });
      window.dispatchEvent(new CustomEvent(MERGE_PREVIEW_REFRESH_EVENT));
      resolveGitConflictRef.current(
        view,
        change,
        historySnapshot,
        change.oldContent,
      );
      return;
    }
    reviewViewportRef.current = captureReviewViewport(view);
    clearSelectionUiState();
    setMergeChunkInfo({ total: 0, current: 0 });
    const currentContent = view.state.doc.toString();
    view.dispatch({
      changes: createDocumentChangeSet(currentContent, change.oldContent),
      selection: {
        anchor: mapReviewViewport(reviewViewportRef.current, change.oldContent)
          .cursor,
      },
      effects: mergeCompartmentRef.current.reconfigure([]),
      annotations: Transaction.addToHistory.of(false),
    });
    isMergeActiveRef.current = false;
    view.dispatch({
      effects: historyCompartmentRef.current.reconfigure(
        reviewedHistory(view, historySnapshot, change.oldContent),
      ),
    });
    retainSettledSourceHistory(view, change);
    useDocumentStore
      .getState()
      .updateFileContent(change.filePath, change.oldContent);
    void settleFileReview(change.id, false).catch((error) =>
      toast.error(`Could not reject changes: ${String(error)}`),
    );
    pendingChangeRef.current = null;
    pendingHistoryRef.current = null;
    view.focus();
  };

  // Navigate to a specific chunk by index
  const goToChunk = (index: number) => {
    const view = viewRef.current;
    if (!view) return;
    const chunks = getReviewRanges(view.state);
    if (index < 0 || index >= chunks.length) return;
    if (pendingChangeRef.current?.source === "proposal") {
      proposalNeedsCenterRef.current = false;
      mergeAutoCenterTokenRef.current += 1;
    }
    focusReviewChunk(view, chunks[index]);
  };

  const centerFirstMergeChunkAfterLayout = useCallback(
    (view: EditorView, proposal = false) => {
      const token = ++mergeAutoCenterTokenRef.current;
      let attempts = 0;
      const maxAttempts = 10;

      const schedule = () => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(center);
        });
      };

      const center = () => {
        if (mergeAutoCenterTokenRef.current !== token) return;
        if (!isMergeActiveRef.current || viewRef.current !== view) return;
        const focused = view.dom.ownerDocument.activeElement;
        const keepInputFocus =
          focused instanceof Element &&
          !view.dom.contains(focused) &&
          !!focused.closest("input, textarea, [contenteditable='true']");
        if (keepInputFocus && !proposal) return;

        const firstChunk = getReviewRanges(view.state)[0];
        if (!firstChunk) {
          attempts += 1;
          if (attempts < maxAttempts) schedule();
          return;
        }

        if (proposal && proposalNeedsCenterRef.current) {
          proposalNeedsCenterRef.current = false;
          cancelReviewViewport(view);
        }
        const anchor = firstChunk.fromB;
        view.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, {
            y: "center",
          }),
        });
        if (!keepInputFocus) view.focus();

        attempts += 1;
        if (attempts < 2) schedule();
      };

      schedule();
    },
    [],
  );

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setSearchQueryEffect.of(searchQueryObject) });
  }, [searchQueryObject]);

  const previousFindSignatureRef = useRef<string>("");
  const findSignature = editorFindSignature(searchState, searchScopeRange);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!isSearchOpen) {
      previousFindSignatureRef.current = "";
      return;
    }
    if (searchState.findText && searchQueryObject.valid) {
      if (previousFindSignatureRef.current !== findSignature) {
        previousFindSignatureRef.current = findSignature;
        ignoreScrollSyncUntilRef.current = 0;
        selectClosestEditorSearchMatch(
          view,
          searchQueryObject,
          editorInset(view),
        );
      }
    } else {
      previousFindSignatureRef.current = "";
    }
    updateSearchMetrics(view, searchQueryObject);
  }, [
    findSignature,
    isSearchOpen,
    searchState.findText,
    searchQueryObject,
    updateSearchMetrics,
  ]);

  useEffect(() => {
    updateSearchMetrics(viewRef.current, searchQueryObject);
  }, [activeFileContent, searchQueryObject, updateSearchMetrics]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!searchAvailable) return;
      editorSearchShortcut(
        event,
        viewRef.current,
        isSearchOpenRef.current ? searchPanelRef.current : null,
        openSearch,
      );
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [openSearch, searchAvailable]);

  const handleFindNext = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    if (searchState.findText) {
      pushFindHistory(searchState.findText);
    }
    const nextMatch = getNextMatch(
      view.state,
      searchQueryObject,
      view.state.selection.main.to,
    );
    if (nextMatch) {
      navigateSearchMatch(view, nextMatch);
    }
    updateSearchMetrics(view, searchQueryObject);
  }, [
    navigateSearchMatch,
    pushFindHistory,
    searchState.findText,
    searchQueryObject,
    updateSearchMetrics,
  ]);

  const handleFindPrevious = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    if (searchState.findText) {
      pushFindHistory(searchState.findText);
    }
    const previousMatch = getPreviousMatch(
      view.state,
      searchQueryObject,
      view.state.selection.main.from,
    );
    if (previousMatch) {
      navigateSearchMatch(view, previousMatch);
    }
    updateSearchMetrics(view, searchQueryObject);
  }, [
    navigateSearchMatch,
    pushFindHistory,
    searchState.findText,
    searchQueryObject,
    updateSearchMetrics,
  ]);

  const handleReplaceNext = useCallback(() => {
    const view = viewRef.current;
    if (!view || !searchState.findText || !searchQueryObject.valid) return;
    pushFindHistory(searchState.findText);
    pushReplaceHistory(searchState.replaceText);

    replaceEditorSearchMatch(
      view,
      searchQueryObject,
      searchState,
      editorInset(view),
    );
    updateSearchMetrics(view, searchQueryObject);
    view.focus();
  }, [
    pushFindHistory,
    pushReplaceHistory,
    searchState,
    searchQueryObject,
    updateSearchMetrics,
  ]);

  const handleReplaceAll = useCallback(() => {
    const view = viewRef.current;
    if (!view || !searchState.findText || !searchQueryObject.valid) return;
    pushFindHistory(searchState.findText);
    pushReplaceHistory(searchState.replaceText);

    replaceAllEditorSearchMatches(view, searchQueryObject, searchState);
    updateSearchMetrics(view, searchQueryObject);
    view.focus();
  }, [
    pushFindHistory,
    pushReplaceHistory,
    searchState,
    searchQueryObject,
    updateSearchMetrics,
  ]);

  compileRef.current = () => compileWorkspace({ force: true, snapshot: true });

  useEffect(() => {
    if (!containerRef.current || !isTextFile || activeGitFileConflict) return;
    const mountProjectEpoch = editorProjectEpoch;
    const inCurrentProject = () =>
      editorProjectEpoch === mountProjectEpoch &&
      useDocumentStore.getState().projectRoot === projectRoot;
    const currentContent = getActiveFileContent();

    const updateEditorSelection = (update: ViewUpdate, fromDisk: boolean) => {
      const focused = update.view.hasFocus;
      if (
        !update.docChanged &&
        !update.selectionSet &&
        !(update.focusChanged && focused)
      )
        return;
      const store = useDocumentStore.getState();
      const filePath = activeFileRelativePathRef.current;
      if (!filePath || store.activeFileId !== activeFileId) return;
      const { from, to, head } = update.state.selection.main;
      const { doc } = update.state;
      const merge = isMergeActiveRef.current;
      const draft = pendingChangeRef.current;
      // Only the main proposal document can supply a review selection.
      if (
        merge &&
        (draft?.source !== "proposal" ||
          !draft.workspaceSessionId ||
          draft.workspaceSessionId !== store.agentWorkspaceSessionId)
      ) {
        setEditorSelectedText(update.state.sliceDoc(from, to));
        if (draft?.source !== "external") clearSelectionUiState();
        return;
      }
      const mapped = update.docChanged && !update.selectionSet;
      const restoredFromCollapsed =
        update.docChanged &&
        update.selectionSet &&
        update.startState.selection.main.empty;
      const passive =
        !focused || fromDisk || (update.docChanged && !restoredFromCollapsed);
      // Skip Cmd+A, but keep an existing span if surrounding text disappears.
      const range =
        from < to && (merge || mapped || from !== 0 || to !== doc.length)
          ? createEditorSelectionSnapshot(
              doc,
              activeFileId,
              filePath,
              from,
              to,
              store.agentWorkspaceSessionId,
            )
          : null;
      setCursorPosition(head);
      const text = range?.selectedText ?? doc.sliceString(from, to);
      setEditorSelectedText(text);
      if (!merge) {
        setSelectionRangeForSearch(from < to ? { from, to } : null);
        if (text) {
          lastNonEmptySelectionTextRef.current = text;
          lastNonEmptySelectionAtRef.current = Date.now();
        }
      }
      // Clicking a toolbar action may collapse an unfocused editor.
      if (!focused && !update.docChanged && !range && toolbarStickyRef.current)
        return;
      if (range && !passive) {
        window.dispatchEvent(
          new CustomEvent(SELECTION_OWNER_EVENT, { detail: "editor" }),
        );
        setSelectionRange(range);
      } else {
        store.syncSelectionRange(range);
      }
      if (merge || (passive && !toolbarStickyRef.current)) return;
      if (!range || update.state.field(searchSelectionField)) {
        toolbarStickyRef.current = false;
        setSelectionCoords(null);
        return;
      }
      toolbarStickyRef.current = true;
      const start = update.view.coordsAtPos(from);
      const end = update.view.coordsAtPos(to);
      if (start && end)
        setSelectionCoords({ top: end.bottom, left: start.left });
    };

    const updateListener = EditorView.updateListener.of((update) => {
      setIsTextEditorEditable(
        !update.state.readOnly && update.state.facet(EditorView.editable),
      );
      const savedSelection = commentSelectionRef.current;
      if (update.docChanged && savedSelection?.view === update.view) {
        savedSelection.selection = savedSelection.selection.map(update.changes);
      }
      if (update.selectionSet || update.docChanged) {
        citationControls.current?.update();
        followingPdfRef.current = null;
      }
      const fromDisk = update.transactions.some((transaction) =>
        transaction.annotation(diskRefresh),
      );
      updateEditorSelection(update, fromDisk);

      // A replayed target can be measured against the collapsed editor.
      // Recompute its pixel offset as CodeMirror replaces stale line heights.
      const target = followingPdfRef.current;
      if (update.heightChanged && target?.lineFraction !== undefined) {
        const fraction = target.lineFraction;
        update.view.requestMeasure({
          key: followingPdfRef,
          read: (view) =>
            followingPdfRef.current === target
              ? liveEditorScrollTop(view, target.position, fraction)
              : null,
          write: (top, view) => {
            if (top !== null && followingPdfRef.current === target)
              view.scrollDOM.scrollTop = top;
          },
        });
      }

      if (update.focusChanged) {
        const focused = update.view.hasFocus;
        // Preserve selected range for chat context when defocused, but hide toolbar.
        if (!focused && !toolbarStickyRef.current) {
          setSelectionCoords(null);
        }
      }

      if (isMergeActiveRef.current) {
        if (pendingChangeRef.current?.source === "external") {
          const change = pendingChangeRef.current;
          if (externalReviewEdited(update)) {
            const reviewContent = update.state.doc.toString();
            useDocumentStore.setState((state) => ({
              files: state.files.map((file) =>
                file.relativePath === change.filePath &&
                file.externalChange?.id === change.id
                  ? {
                      ...file,
                      externalChange: { ...file.externalChange, reviewContent },
                    }
                  : file,
              ),
            }));
          }
          return;
        }
        const pendingChange = pendingChangeRef.current;
        const pendingHistory = pendingHistoryRef.current;
        const resolvedOneGitConflict = update.transactions.some(
          (transaction) =>
            transaction.isUserEvent("accept") ||
            transaction.isUserEvent("revert"),
        );
        if (
          resolvedOneGitConflict &&
          pendingChange?.source === "git-conflict" &&
          pendingHistory
        ) {
          gitConflictResolutionUndoStackRef.current.push({
            change: pendingChange,
            beforeState: update.startState,
            historySnapshot: pendingHistory,
            resultingContent: update.state.doc.toString(),
          });
          window.dispatchEvent(new CustomEvent(MERGE_PREVIEW_REFRESH_EVENT));
        }
        const editsAgentDraft =
          pendingChange?.source === "proposal" &&
          !!pendingChange.workspaceSessionId &&
          useDocumentStore.getState().agentWorkspaceSessionId ===
            pendingChange.workspaceSessionId &&
          update.transactions.some(
            (transaction) =>
              transaction.annotation(Transaction.addToHistory) !== false &&
              !transaction.annotation(diskRefresh),
          );
        if (editsAgentDraft && pendingChange) {
          const proposals = useProposedChangesStore.getState();
          const current = proposals.changes.find(
            (change) => change.id === pendingChange.id,
          );
          if (resolvedOneGitConflict || current?.reviewedContent !== undefined)
            proposals.setReviewedContent(
              pendingChange.id,
              getOriginalDoc(update.state).toString(),
            );
        }
        if (
          update.docChanged &&
          pendingChange &&
          (pendingChange.source === "git-conflict" || editsAgentDraft)
        ) {
          // Checkpoint human edits in the isolated review buffer. The queue
          // persists them without accepting the draft or writing source files.
          if (
            pendingChange.source === "git-conflict" &&
            pendingChange.conflictVersion
          ) {
            useDocumentStore.setState((state) => ({
              files: state.files.map((file) =>
                file.relativePath === pendingChange.filePath
                  ? {
                      ...file,
                      content: update.state.doc.toString(),
                      isDirty: false,
                    }
                  : file,
              ),
            }));
          } else {
            editedDraftRef.current = true;
            const store = useDocumentStore.getState();
            const base = update.startState.doc.toString();
            const storeFile = store.files.find(
              (file) => file.id === pendingChange.filePath,
            );
            const matches = storeFile?.content === base;
            // A clean three-way buffer can still contain the raw agent draft;
            // once dirty, rebase concurrent edits from another view normally.
            const rawDraft = !storeFile?.isDirty && !matches;
            store.updateFileContent(
              pendingChange.filePath,
              update.state.doc.toString(),
              rawDraft ? undefined : base,
              matches ? update.changes : undefined,
            );
          }
        }
        const chunks = getChunks(update.state);
        if (chunks) {
          const info = getReviewChunkInfo(update.state);
          setMergeChunkInfo(info);

          // Auto-resolve when all chunks have been individually accepted/rejected
          // Note: acceptChunk doesn't change the main doc (only the original),
          // so we check total === 0 regardless of docChanged
          if (
            info.total === 0 &&
            getThreeWayRegions(update.state).length === 0 &&
            !fromDisk
          ) {
            const change = pendingChangeRef.current;
            if (change) {
              setTimeout(() => {
                const v = viewRef.current;
                if (!v || !isMergeActiveRef.current) return;
                // Guard: bail if already resolved by afterChunkAction or a new stacked edit arrived
                if (
                  pendingChangeRef.current !== change ||
                  getChunks(v.state)?.chunks.length ||
                  getThreeWayRegions(v.state).length
                )
                  return;
                const historySnapshot = pendingHistoryRef.current;
                if (!historySnapshot) return;
                const finalContent = v.state.doc.toString();
                if (change.source === "git-conflict") {
                  // A failed write requires an explicit retry, not another
                  // zero-chunk editor update (including focus changes).
                  if (failedGitConflictResolutionRef.current?.id === change.id)
                    return;
                  resolveGitConflictRef.current(
                    v,
                    change,
                    historySnapshot,
                    finalContent,
                  );
                  return;
                }
                markThreeWayResolution(v, change);
                clearSelectionUiState();
                setMergeChunkInfo({ total: 0, current: 0 });
                v.dispatch({
                  effects: mergeCompartmentRef.current.reconfigure([]),
                });
                isMergeActiveRef.current = false;
                v.dispatch({
                  effects: historyCompartmentRef.current.reconfigure(
                    reviewedHistory(v, historySnapshot, finalContent),
                  ),
                });
                retainSettledSourceHistory(v, change);
                useDocumentStore
                  .getState()
                  .updateFileContent(change.filePath, finalContent);
                void settleFileReview(
                  change.id,
                  finalContent !== change.oldContent ||
                    !!change.conflictContents,
                ).catch((error) =>
                  toast.error(`Could not finish review: ${String(error)}`),
                );
                pendingChangeRef.current = null;
                pendingHistoryRef.current = null;
                v.focus();
              }, 0);
            }
          }
        }
        return;
      }
      if (update.docChanged) {
        const nextContent = update.state.doc.toString();
        // Persist the text before optional comment bookkeeping. A broken
        // anchor must never prevent autosave or automatic compilation.
        if (!fromDisk)
          setContent(
            nextContent,
            update.startState.doc.toString(),
            update.changes,
          );
        const filePath = activeFileRelativePathRef.current;
        // Clean file refreshes have already reached disk. Let native recovery
        // decide continuity; persisting this display diff would race it and
        // treat an unknown replacement as an app-owned edit. Dirty store updates
        // (such as toolbar edits) still belong to the local document operation.
        const localEdit =
          !fromDisk ||
          useDocumentStore
            .getState()
            .files.some(
              (file) => file.relativePath === filePath && file.isDirty,
            );
        if (filePath && !agentWorkspaceRoot && localEdit) {
          try {
            setInlineCommentsByFile((current) => {
              const comments = current[filePath] ?? [];
              if (comments.length === 0) return current;

              const mappedComments = commentsAfterEditorUpdate(
                comments,
                update.changes,
                update.state,
                update.startState,
              );
              const changed = mappedComments.some((comment, index) => {
                const previous = comments[index];
                return (
                  comment.from !== previous.from ||
                  comment.to !== previous.to ||
                  comment.line !== previous.line ||
                  comment.positionReset !== previous.positionReset ||
                  comment.removedAnchor !== previous.removedAnchor
                );
              });
              if (!changed) return current;

              return {
                ...current,
                [filePath]: mappedComments,
              };
            });
          } catch (error) {
            log.error("Failed to update comment positions after editing", {
              filePath,
              error: String(error),
            });
            toast.error(
              "Your edit is preserved, but comment positions could not be updated.",
              {
                id: "editor-comment-position-error",
                action: {
                  label: "Show comments",
                  onClick: () => {
                    const state = useDocumentStore.getState();
                    if (
                      state.projectRoot !== projectRoot ||
                      state.agentWorkspaceRoot
                    )
                      return;
                    const file = state.files.find(
                      (item) => item.relativePath === filePath,
                    );
                    if (!file) return;
                    state.setActiveFile(file.id);
                    const settings = useSettingsStore.getState();
                    settings.setDisplayComments(true);
                    if (isSearchOpenRef.current) closeSearch();
                    settings.setEditorInfoBar(
                      JSON.stringify(projectRoot),
                      "comments",
                    );
                  },
                },
              },
            );
          }
        }
      }

      // Sync diagnostics for Problems panel
      const diags: DiagnosticItem[] = [];
      forEachDiagnostic(update.state, (d, from) => {
        diags.push({
          from,
          to: d.to,
          severity: d.severity,
          message: d.message,
          source: d.source === "compile" ? "compile" : undefined,
          line: update.state.doc.lineAt(from).number,
        });
      });
      if (
        diags.length !== diagnosticsRef.current.length ||
        diags.some(
          (d, i) =>
            d.from !== diagnosticsRef.current[i]?.from ||
            d.to !== diagnosticsRef.current[i]?.to ||
            d.line !== diagnosticsRef.current[i]?.line ||
            d.source !== diagnosticsRef.current[i]?.source ||
            d.severity !== diagnosticsRef.current[i]?.severity ||
            d.message !== diagnosticsRef.current[i]?.message,
        )
      ) {
        diagnosticsRef.current = diags;
        setDiagnostics(diags);
      }
    });

    // Wrap selected text with a LaTeX command, or insert empty command at cursor
    const wrapSelection = (view: EditorView, cmd: string): boolean => {
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      const wrapped = `\\${cmd}{${selected}}`;
      const cursorPos = selected
        ? from + wrapped.length
        : from + cmd.length + 2;
      view.dispatch({
        changes: { from, to, insert: wrapped },
        selection: { anchor: cursorPos },
      });
      return true;
    };

    const wrapMarkdownSelection = (
      view: EditorView,
      marker: "**" | "_",
    ): boolean => {
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      const wrapped = `${marker}${selected}${marker}`;
      const cursorPosition = selected
        ? from + wrapped.length
        : from + marker.length;
      view.dispatch({
        changes: { from, to, insert: wrapped },
        selection: { anchor: cursorPosition },
      });
      return true;
    };

    const compileKeymap = Prec.highest(
      keymap.of([
        {
          key: "Mod-z",
          run: (view) => undoLastGitConflictResolutionRef.current(view),
        },
        {
          key: "Mod-Enter",
          run: () => {
            if (reviewerSource || isMarkdownDocument) return false;
            compileRef.current();
            return true;
          },
        },
        {
          key: "Mod-s",
          run: () => {
            void saveFile();
            return true;
          },
        },
        {
          key: "Mod-f",
          run: (view) => {
            if (!searchAvailableRef.current) return false;
            const selection = view.state.selection.main;
            const selectedText = selection.empty
              ? ""
              : view.state.sliceDoc(selection.from, selection.to);
            openSearch(false, selectedText);
            return true;
          },
        },
        {
          key: "Mod-h",
          run: (view) => {
            if (!searchAvailableRef.current) return false;
            const selection = view.state.selection.main;
            const selectedText = selection.empty
              ? ""
              : view.state.sliceDoc(selection.from, selection.to);
            openSearch(true, selectedText);
            return true;
          },
        },
        {
          key: "Enter",
          run: (view) => {
            if (!isSearchOpenRef.current) return false;
            const query = getSearchQuery(view.state);
            if (searchStateRef.current.findText) {
              pushFindHistory(searchStateRef.current.findText);
            }
            const nextMatch = getNextMatch(
              view.state,
              query,
              view.state.selection.main.to,
            );
            if (nextMatch) {
              navigateSearchMatch(view, nextMatch);
            }
            updateSearchMetrics(view, query);
            return true;
          },
          shift: (view) => {
            if (!isSearchOpenRef.current) return false;
            const query = getSearchQuery(view.state);
            if (searchStateRef.current.findText) {
              pushFindHistory(searchStateRef.current.findText);
            }
            const previousMatch = getPreviousMatch(
              view.state,
              query,
              view.state.selection.main.from,
            );
            if (previousMatch) {
              navigateSearchMatch(view, previousMatch);
            }
            updateSearchMetrics(view, query);
            return true;
          },
        },
        {
          key: "Mod-y",
          run: () => {
            if (isMergeActiveRef.current) {
              handleKeepAllRef.current();
              return true;
            }
            return false;
          },
        },
        {
          key: "Mod-n",
          run: () => {
            if (isMergeActiveRef.current) {
              handleUndoAllRef.current();
              return true;
            }
            return false;
          },
        },
        {
          key: "Mod-b",
          run: (view) =>
            isMarkdownDocument
              ? wrapMarkdownSelection(view, "**")
              : !reviewerSource && wrapSelection(view, "textbf"),
        },
        {
          key: "Mod-i",
          run: (view) =>
            isMarkdownDocument
              ? wrapMarkdownSelection(view, "_")
              : !reviewerSource && wrapSelection(view, "textit"),
        },
        {
          key: "Mod-/",
          run: (view) =>
            (isMarkdownDocument || !reviewerSource) && toggleComment(view),
        },
      ]),
    );

    lintExtensionsRef.current =
      activeFile?.type === "tex"
        ? [
            documentLinter((view) => {
              const baseLinter = latexLinter();
              const documentState = useDocumentStore.getState();
              const ignoreMissingDocumentEnvironment = isIncludedLatexFile(
                documentState.activeFileId,
                documentState.files,
              );
              const diagnostics = baseLinter(view).filter(
                (diagnostic: Diagnostic) =>
                  !ignoreMissingDocumentEnvironment ||
                  !/^Missing document environment\b/i.test(diagnostic.message),
              );
              return diagnostics;
            }),
            compileDiagnosticExtension,
            diagnosticGutter,
          ]
        : [compileDiagnosticExtension, diagnosticGutter];

    const state = EditorState.create({
      doc: currentContent,
      extensions: [
        Prec.highest(
          keymap.of(
            [
              "ArrowDown",
              "ArrowUp",
              "Enter",
              "Tab",
              "Escape",
              "Ctrl-Space",
            ].map((key) => ({
              key,
              run: () => citationControls.current?.key(key) ?? false,
            })),
          ),
        ),
        compileKeymap,
        EditorView.scrollMargins.of((view) => ({ bottom: editorInset(view) })),
        isMarkdownDocument ? markdownFileDrop : [],
        editorLineExtensions,
        historyCompartmentRef.current.of(history()),
        commentHistory((patch) => replayCommentRef.current(patch)),
        readOnlyCompartmentRef.current.of([
          editorReviewMode.of(isReviewDisplay),
          EditorState.readOnly.of(isEditorReadOnly || isReviewApplying),
          EditorView.editable.of(!isEditorReadOnly),
        ]),
        keymap.of([
          { key: "Enter", run: insertNewline, shift: insertNewline },
          { key: "Tab", run: indentMore, shift: indentLess },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        isMarkdownDocument
          ? markdownMathPreview
          : createEditorLanguageExtension(activeFile?.relativePath ?? "", true),
        builtinEditorExtensions(activeFile?.relativePath ?? ""),
        lintCompartmentRef.current.of(
          suppressSyntaxDiagnosticsRef.current ? [] : lintExtensionsRef.current,
        ),
        diagnosticTooltipPosition,
        diagnosticChatCompartmentRef.current.of(
          diagnosticChatMode(showSidecarUi ? sendDiagnosticToChat : null),
        ),
        themeCompartmentRef.current.of(
          createEditorColorSchemeExtensions(
            editorColorScheme,
            effectiveEditorTheme,
          ),
        ),
        fontSizeCompartmentRef.current.of(
          createEditorFontSizeTheme(editorFontSize),
        ),
        editorSearchExtensions,
        selectionHighlightsCompartmentRef.current.of(
          createSelectionCaseAwareHighlights(isSearchOpen, isSearchOpen),
        ),
        selectionChipPreviewCompartmentRef.current.of([]),
        createSelectionReactivationGuard(),
        createScrollbarSelectionGuard(),
        mergeCompartmentRef.current.of([]),
        gitGutterCompartmentRef.current.of([]),
        agentWorkRangesField,
        agentWorkUpdateListener,
        inlineCommentsCompartmentRef.current.of(
          createInlineCommentExtension([]),
        ),
        // CodeMirror otherwise selects the replacement at identical boundaries
        // and republishes unrelated text the next time the editor gains focus.
        EditorState.transactionFilter.of((tr) => {
          const { from, to } = tr.startState.selection.main;
          if (
            !tr.docChanged ||
            tr.selection ||
            tr.startState.selection.ranges.length > 1 ||
            from === to ||
            !selectionReplaced(
              tr.changes,
              from,
              to,
              tr.annotation(diskRefresh) === "inferred",
            )
          )
            return tr;
          return [
            tr,
            {
              sequential: true,
              selection: { anchor: tr.newSelection.main.head },
            },
          ];
        }),
        updateListener,
        editorMinimapUpdateListener,
        editorTextSurfaceExtensions,
      ],
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
      dispatchTransactions: (transactions, editor) => {
        if (
          transactions.every((tr) =>
            canApplyCommentHistory(tr, () => canReplayCommentRef.current()),
          )
        )
          editor.update(transactions);
      },
    });
    viewRef.current = view;
    setIsTextEditorEditable(
      !view.state.readOnly && view.state.facet(EditorView.editable),
    );
    setEditorReadyRevision((revision) => revision + 1);
    // Initial review centering must yield to manual editor navigation.
    const stopMergeAutoCenter = (event: Event) => {
      if (
        event.type !== "pointerdown" &&
        pendingChangeRef.current?.source !== "proposal"
      )
        return;
      mergeAutoCenterTokenRef.current += 1;
      proposalNeedsCenterRef.current = false;
    };
    const reviewNavigationEvents = [
      "pointerdown",
      "wheel",
      "touchstart",
      "keydown",
    ];
    for (const event of reviewNavigationEvents) {
      view.dom.addEventListener(event, stopMergeAutoCenter, true);
    }

    let outlineScrollFrame: number | null = null;
    let outlineClickOwnsHighlight = false;
    let previousOutlineScrollTop = view.scrollDOM.scrollTop;
    const handleOutlineScroll = () => {
      if (outlineScrollFrame !== null) return;
      outlineScrollFrame = requestAnimationFrame(() => {
        outlineScrollFrame = null;
        if (!outlineTrackingEnabledRef.current) return;
        const { scrollTop, clientHeight } = view.scrollDOM;
        if (scrollTop === previousOutlineScrollTop) return;
        previousOutlineScrollTop = scrollTop;
        if (outlineClickOwnsHighlight) return;
        const store = useDocumentStore.getState();
        if (store.activeFileId !== activeFileId) return;
        const position =
          scrollTop <= 1
            ? 0
            : Math.min(
                view.state.doc.length,
                view.lineBlockAtHeight(scrollTop + clientHeight / 2).from,
              );
        if (store.outlineScrollPosition !== position) {
          useDocumentStore.setState({ outlineScrollPosition: position });
        }
      });
    };
    view.scrollDOM.addEventListener("scroll", handleOutlineScroll, {
      passive: true,
    });
    const handleOutlineClick = (event: MouseEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !target.closest(".cm-line") ||
        !view.hasFocus
      )
        return;
      if (target.closest("button, a, input, textarea, [role=button]")) return;
      if (outlineScrollFrame !== null) {
        cancelAnimationFrame(outlineScrollFrame);
        outlineScrollFrame = null;
      }
      previousOutlineScrollTop = view.scrollDOM.scrollTop;
      outlineClickOwnsHighlight = true;
      // A click on the existing caret need not create a selection transaction.
      // It still hands outline tracking back from the viewport to the clicked section.
      const store = useDocumentStore.getState();
      if (store.activeFileId === activeFileId)
        store.setCursorPosition(view.state.selection.main.head);
    };
    view.contentDOM.addEventListener("click", handleOutlineClick);
    const handleLocateDoubleClick = (event: MouseEvent) => {
      const locate = onLocateInPreviewRef.current;
      const target = event.target;
      if (
        !locate ||
        isMergeActiveRef.current ||
        view.state.selection.main.empty ||
        !(target instanceof Element) ||
        !target.closest(".cm-line") ||
        target.closest(
          '.cm-inlineCommentCard, button, a, input, textarea, [role="button"], [contenteditable="false"]',
        )
      )
        return;
      locate();
    };
    view.contentDOM.addEventListener("dblclick", handleLocateDoubleClick);
    const resumeOutlineScroll = () => {
      followingPdfRef.current = null;
      ignoreScrollSyncUntilRef.current = 0;
      outlineClickOwnsHighlight = false;
    };
    const handleOutlineWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0) resumeOutlineScroll();
    };
    const handleOutlineScrollbar = (event: PointerEvent) => {
      if (event.target === view.scrollDOM) resumeOutlineScroll();
    };
    view.scrollDOM.addEventListener("wheel", handleOutlineWheel, {
      passive: true,
    });
    view.scrollDOM.addEventListener("touchmove", resumeOutlineScroll, {
      passive: true,
    });
    view.scrollDOM.addEventListener("pointerdown", handleOutlineScrollbar);

    const handleScrollSync = () => {
      if (
        !scrollSyncEnabledRef.current ||
        followingPdfRef.current ||
        isViewportCorrection(view) ||
        isNavigationScrolling(view.scrollDOM) ||
        performance.now() < ignoreScrollSyncUntilRef.current ||
        scrollSyncFrameRef.current !== null
      ) {
        return;
      }
      scrollSyncFrameRef.current = requestAnimationFrame(() => {
        scrollSyncFrameRef.current = null;
        if (
          !scrollSyncEnabledRef.current ||
          followingPdfRef.current ||
          isViewportCorrection(view) ||
          isNavigationScrolling(view.scrollDOM) ||
          performance.now() < ignoreScrollSyncUntilRef.current
        ) {
          return;
        }
        const { scrollTop, scrollHeight, clientHeight } = view.scrollDOM;
        const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
        let position = 0;
        // A fractional coordinate marks a live LaTeX viewport. Find and
        // other explicit locations send a character position alone.
        let sourceCoordinate = isLatexDocument ? 1 : undefined;
        if (scrollTop > 1) {
          if (maxScrollTop - scrollTop <= 1) {
            position = view.state.doc.length;
            if (isLatexDocument) sourceCoordinate = view.state.doc.lines + 1;
          } else if (isLatexDocument) {
            const axis = editorScrollAxis(view);
            const y = axis.read(scrollTop);
            const block = view.elementAtHeight(y);
            const fraction =
              block.type === BlockType.Text && block.height > 0
                ? Math.max(0, Math.min(1, (y - block.top) / block.height))
                : 0;
            sourceCoordinate =
              view.state.doc.lineAt(block.from).number + fraction;
            // Native lookup and recompile still use the real viewport center.
            const center = scrollTop + axis.centerAtTop;
            position =
              center === y ? block.from : view.elementAtHeight(center).from;
          } else {
            let offset: number | null = null;
            try {
              offset = view.posAtCoords(
                {
                  x: view.contentDOM.getBoundingClientRect().left + 8,
                  y:
                    view.scrollDOM.getBoundingClientRect().top +
                    clientHeight / 2,
                },
                false,
              );
            } catch (error) {
              // A viewport change can leave CodeMirror's rendered line missing
              // during the coordinate lookup. The line map still has its location.
              if (!(error instanceof TypeError)) throw error;
            }
            position = Math.min(
              view.state.doc.length,
              offset ?? editorViewportCenter(view),
            );
          }
        }
        if (
          sourceCoordinate === undefined &&
          lastScrollSyncPositionRef.current === position
        )
          return;
        lastScrollSyncPositionRef.current = position;
        onScrollPositionChangeRef.current?.(position, sourceCoordinate);
      });
    };
    view.scrollDOM.addEventListener("scroll", handleScrollSync, {
      passive: true,
    });

    // Restore per-file cursor + viewport from cache
    const cached = editorStateCache.get(editorCacheKey);
    const panel = getPanelWindowSession();
    const initialScroll =
      panel?.fileId === activeFileId ? panel.initialScroll : undefined;
    if (initialScroll?.editor) {
      const position = initialScroll.editor;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (viewRef.current !== view) return;
          delete initialScroll.editor;
          restoreEditorPosition(view, position, true);
        });
      });
    }
    if (
      cached?.document === currentContent &&
      cached.history &&
      !cached.review
    ) {
      view.dispatch({
        effects: historyCompartmentRef.current.reconfigure(cached.history),
      });
    }
    if (
      cached?.compilerDiagnostics &&
      view.state.field(compileDiagnosticField, false)
    ) {
      view.dispatch({
        effects: replaceCompileDiagnostics.of(
          restoreCompilerMarkers(cached.compilerDiagnostics, view.state.doc),
        ),
      });
    }
    if (cached) {
      const pos = cached.reviewViewport
        ? mapReviewViewport(cached.reviewViewport, view.state.doc.toString())
            .cursor
        : Math.min(cached.cursor, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos, head: pos } });
      // Scroll restoration needs layout to settle; run twice to avoid remount drift.
      requestAnimationFrame(() => {
        if (viewRef.current !== view) return;
        if (cached.reviewViewport) {
          const anchor = cached.reviewViewport;
          restoreReviewViewport(view, anchor, () => {
            delete cached.reviewViewport;
          });
        } else {
          restoreEditorScroll(view, cached);
          requestAnimationFrame(() => {
            if (viewRef.current === view) restoreEditorScroll(view, cached);
          });
        }
      });
    }

    let retainedCacheKey = editorCacheKey;
    const moved = (event: Event) => {
      if (!inCurrentProject()) return;
      const { projectRoot: root, changes } = (
        event as CustomEvent<{
          projectRoot: string;
          changes: CommentPathChange[];
        }>
      ).detail;
      const [cacheRoot, workspace, file] = JSON.parse(retainedCacheKey) as [
        string,
        string | null,
        string,
      ];
      if (cacheRoot !== root || workspace) return;
      const target = remapCommentPath(file, changes);
      if (target === file) return;
      retainedCacheKey = JSON.stringify([cacheRoot, workspace, target]);
      editorStateCache.set(retainedCacheKey, {
        ...captureEditorState(view),
        document: view.state.doc.toString(),
        history: retainEditorHistory(view.state),
      });
    };
    window.addEventListener(COMMENT_PATHS_CHANGED_EVENT, moved);
    return () => {
      window.removeEventListener(COMMENT_PATHS_CHANGED_EVENT, moved);
      cancelNavigationScroll(view.scrollDOM);
      for (const event of reviewNavigationEvents) {
        view.dom.removeEventListener(event, stopMergeAutoCenter, true);
      }
      if (inCurrentProject()) {
        // Save per-file cursor + viewport before destroying.
        const markers = view.state.field(compileDiagnosticField, false);
        editorStateCache.set(retainedCacheKey, {
          ...captureEditorState(view),
          ...(cached?.reviewViewport
            ? {
                reviewViewport: cached.reviewViewport,
                cursor: cached.reviewViewport.cursor,
              }
            : {}),
          document: view.state.doc.toString(),
          history: retainEditorHistory(view.state),
          review:
            isMergeActiveRef.current &&
            pendingChangeRef.current?.source === "proposal" &&
            pendingHistoryRef.current
              ? {
                  change: pendingChangeRef.current,
                  original: getOriginalDoc(view.state).toString(),
                  baseline: pendingHistoryRef.current,
                  needsCenter: proposalNeedsCenterRef.current,
                  editedDraft: editedDraftRef.current,
                  threeWayRegions: getThreeWayRegions(view.state),
                  threeWaySelections: getThreeWaySelections(view.state),
                }
              : undefined,
          compilerDiagnostics: markers
            ? { doc: view.state.doc, markers }
            : undefined,
        });
      }
      view.scrollDOM.removeEventListener("scroll", handleOutlineScroll);
      view.contentDOM.removeEventListener("click", handleOutlineClick);
      view.contentDOM.removeEventListener("dblclick", handleLocateDoubleClick);
      view.scrollDOM.removeEventListener("wheel", handleOutlineWheel);
      view.scrollDOM.removeEventListener("touchmove", resumeOutlineScroll);
      view.scrollDOM.removeEventListener("pointerdown", handleOutlineScrollbar);
      if (outlineScrollFrame !== null) cancelAnimationFrame(outlineScrollFrame);
      view.scrollDOM.removeEventListener("scroll", handleScrollSync);
      if (scrollSyncFrameRef.current !== null) {
        cancelAnimationFrame(scrollSyncFrameRef.current);
        scrollSyncFrameRef.current = null;
      }
      cancelReviewViewport(view);
      view.destroy();
      if (viewRef.current === view) {
        viewRef.current = null;
        setIsTextEditorEditable(false);
        isMergeActiveRef.current = false;
        followingPdfRef.current = null;
        proposalNeedsCenterRef.current = false;
        pendingChangeRef.current = null;
        pendingHistoryRef.current = null;
      }
    };
  }, [
    activeFileId,
    editorCacheKey,
    projectRoot,
    isLatexDocument,
    isTextFile,
    reviewerSource,
    activeGitFileConflict,
    isLargeFileNotLoaded,
    setContent,
    setCursorPosition,
    setSelectionRange,
    clearSelectionUiState,
    editorMountNonce,
    navigateSearchMatch,
  ]);

  // Fast Refresh can replace the container node while preserving refs/state.
  // Re-attach the existing EditorView DOM so the editor does not appear blank.
  useLayoutEffect(() => {
    const view = viewRef.current;
    const container = containerRef.current;
    if (!view || !container) return;
    if (view.dom.parentElement !== container) {
      container.appendChild(view.dom);
      view.requestMeasure();
    }
  });

  // If HMR/Fast Refresh leaves the editor container without a mounted .cm-editor,
  // recover by either re-attaching the existing view DOM or forcing one re-mount.
  useLayoutEffect(() => {
    if (
      !isTextFile ||
      !activeFileId ||
      reviewingSnapshot ||
      !containerRef.current
    )
      return;
    const container = containerRef.current;
    if (container.querySelector(".cm-editor")) return;

    const view = viewRef.current;
    if (view) {
      container.appendChild(view.dom);
      view.requestMeasure();
      return;
    }

    if (!repairQueuedRef.current) {
      repairQueuedRef.current = true;
      queueMicrotask(() => {
        repairQueuedRef.current = false;
        setEditorMountNonce((n) => n + 1);
      });
    }
  }, [isTextFile, activeFileId, reviewingSnapshot]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: diagnosticChatCompartmentRef.current.reconfigure(
        diagnosticChatMode(showSidecarUi ? sendDiagnosticToChat : null),
      ),
    });
  }, [showSidecarUi, activeFileId, editorReadyRevision]);

  // Disable the lint extension during Git resolution, removing both the
  // Problems diagnostics and CodeMirror markers/tooltips. Re-enable it afterward
  // so the resolved content is checked again without remounting the editor.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: lintCompartmentRef.current.reconfigure(
        suppressSyntaxDiagnostics ? [] : lintExtensionsRef.current,
      ),
    });
    if (suppressSyntaxDiagnostics) {
      diagnosticsRef.current = [];
      setDiagnostics([]);
    }
  }, [suppressSyntaxDiagnostics, activeFileId, editorReadyRevision]);

  // Publish each compile result once. CodeMirror then maps its ranges through edits,
  // rather than repeatedly applying old compiler line numbers to a changed document.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || suppressSyntaxDiagnostics) return;
    const markers = view.state.field(compileDiagnosticField, false);
    if (!markers) return;
    if (
      markers.results.length === compileDiagnostics.length &&
      markers.results.every(
        (result, index) => result === compileDiagnostics[index],
      )
    ) {
      setUnlocatedCompileDiagnostics(markers.unlocated ?? []);
      return;
    }
    const { located, unlocated } = locateCompileDiagnostics(
      view.state.doc,
      activeFileId,
      compileDiagnostics,
    );
    setUnlocatedCompileDiagnostics(unlocated);
    view.dispatch({
      effects: replaceCompileDiagnostics.of({
        results: compileDiagnostics,
        diagnostics: located,
        unlocated,
      }),
    });
  }, [
    compileDiagnostics,
    activeFileId,
    editorReadyRevision,
    suppressSyntaxDiagnostics,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure([
        editorReviewMode.of(isReviewDisplay),
        EditorState.readOnly.of(
          isEditorReadOnly || isResolvingGitConflict || isReviewApplying,
        ),
        EditorView.editable.of(!isEditorReadOnly && !isResolvingGitConflict),
      ]),
    });
  }, [
    isEditorReadOnly,
    isResolvingGitConflict,
    isReviewApplying,
    isReviewDisplay,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(
        createEditorColorSchemeExtensions(
          editorColorScheme,
          effectiveEditorTheme,
        ),
      ),
    });
  }, [editorColorScheme, effectiveEditorTheme]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: fontSizeCompartmentRef.current.reconfigure(
        createEditorFontSizeTheme(editorFontSize),
      ),
    });
  }, [editorFontSize]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isTextFile || isMergeActiveRef.current || activeMergeChange)
      return;
    const content = activeFileContent ?? "";
    const currentContent = view.state.doc.toString();
    if (currentContent !== content) {
      view.dispatch(storeRefresh(files, activeFileId, currentContent, content));
      const cached = editorStateCache.get(editorCacheKey);
      if (cached?.reviewViewport) {
        const anchor = cached.reviewViewport;
        restoreReviewViewport(view, anchor, () => {
          delete cached.reviewViewport;
        });
      }
      if (cached?.document === content && cached.history && !cached.review) {
        view.dispatch({
          effects: historyCompartmentRef.current.reconfigure(cached.history),
        });
      }
    }
  }, [activeFileContent, activeMergeChange, isTextFile]);

  useEffect(
    () => () => {
      if (!isReferencePanelWindow()) clearPromptDiagnostics();
    },
    [],
  );

  // Share the same mapped diagnostics used by the selection actions. Read from
  // the mounted editor so a file switch cannot publish the previous file's list.
  useEffect(() => {
    if (isReferencePanelWindow()) return;
    const view = viewRef.current;
    if (!view || !isTextFile || !activeFile) {
      clearPromptDiagnostics();
      return;
    }
    const issues: PromptDiagnostic[] = [];
    if (!suppressSyntaxDiagnostics) {
      forEachDiagnostic(view.state, (diagnostic, from, to) => {
        issues.push({
          from,
          to,
          line: view.state.doc.lineAt(from).number,
          endLine: view.state.doc.lineAt(Math.max(from, to - 1)).number,
          severity: diagnostic.severity,
          message: diagnostic.message,
        });
      });
      for (const diagnostic of view.state.field(compileDiagnosticField, false)
        ?.unlocated ?? []) {
        issues.push({
          from: null,
          to: null,
          line: null,
          endLine: null,
          severity: diagnostic.severity,
          message: diagnostic.message,
        });
      }
    }
    if (issues.length === 0) {
      clearPromptDiagnostics();
      return;
    }
    useDocumentStore.setState({
      promptDiagnostics: {
        projectRoot,
        draftSessionId: promptDraftSessionId,
        filePath: activeFile.relativePath,
        content: view.state.doc.toString(),
        issues,
      },
    });
  }, [
    diagnostics,
    unlocatedCompileDiagnostics,
    activeFile,
    isTextFile,
    projectRoot,
    promptDraftSessionId,
    editorReadyRevision,
    suppressSyntaxDiagnostics,
  ]);

  // Watch for proposed changes or Git conflicts → update the merge view.
  useEffect(() => {
    const view = viewRef.current;
    log.debug("effect fired", {
      hasView: !!view,
      isTextFile,
      activeMergeChange: activeMergeChange
        ? { id: activeMergeChange.id, filePath: activeMergeChange.filePath }
        : null,
      isMergeActive: isMergeActiveRef.current,
      pendingId: pendingChangeRef.current?.id,
    });
    if (!view || !isTextFile) return;
    const savedEdits = activeMergeChange?.workspaceSessionId
      ? useAgentReviewQueueStore
          .getState()
          .entries.find(
            ({ session }) =>
              session.sessionId === activeMergeChange.workspaceSessionId,
          )?.editedContents
      : undefined;
    const hasSavedDraftEdit = Boolean(
      activeMergeChange &&
        savedEdits &&
        Object.prototype.hasOwnProperty.call(savedEdits, activeMergeChange.id),
    );

    if (activeMergeChange && !isMergeActiveRef.current) {
      // Activate merge view: load newContent + enable merge extension in ONE atomic dispatch
      log.debug(`ACTIVATING merge view for: ${activeMergeChange.filePath}`);
      const actionStack = gitConflictResolutionUndoStackRef.current;
      const previousConflictAction = actionStack[actionStack.length - 1];
      if (
        previousConflictAction &&
        (previousConflictAction.change.id !== activeMergeChange.id ||
          previousConflictAction.change.timestamp !==
            activeMergeChange.timestamp)
      ) {
        gitConflictResolutionUndoStackRef.current = [];
      }
      const cached = editorStateCache.get(editorCacheKey);
      const savedReview = cached?.review;
      const resumeReview =
        activeMergeChange.source === "proposal" &&
        savedReview &&
        savedReview.change.id === activeMergeChange.id &&
        savedReview.change.oldContent === activeMergeChange.oldContent &&
        savedReview.change.newContent === activeMergeChange.newContent;
      const sourceFile = activeMergeChange.workspaceSessionId
        ? useDocumentStore
            .getState()
            .sourceViewSnapshot?.files.find(
              (file) => file.relativePath === activeMergeChange.filePath,
            )
        : undefined;
      const sourceHistory = sourceFile
        ? editorStateCache.get(
            JSON.stringify([projectRoot, null, sourceFile.id]),
          )
        : undefined;
      const baselineState =
        sourceHistory?.document === activeMergeChange.oldContent &&
        sourceHistory.history &&
        !sourceHistory.review
          ? EditorState.create({
              doc: sourceHistory.document,
              extensions: sourceHistory.history,
            })
          : view.state;
      pendingHistoryRef.current = resumeReview
        ? savedReview.baseline
        : captureEditorHistory(
            baselineState,
            activeMergeChange.oldContent,
            (debugInlineCommentsByFile ?? inlineCommentsByFile)[
              activeMergeChange.filePath
            ] ?? [],
          );
      editedDraftRef.current =
        hasSavedDraftEdit || Boolean(resumeReview && savedReview.editedDraft);
      pendingChangeRef.current = activeMergeChange;
      reviewViewportRef.current = null;
      clearSelectionUiState();
      isMergeActiveRef.current = true;
      try {
        view.dispatch({
          changes: {
            from: 0,
            to: view.state.doc.length,
            insert: resumeReview
              ? cached.document!
              : activeMergeChange.newContent,
          },
          selection: {
            anchor: resumeReview
              ? Math.min(cached.cursor, cached.document!.length)
              : 0,
          },
          effects: [
            mergeCompartmentRef.current.reconfigure([
              editorDiffExtensions,
              createReviewMergeView(
                resumeReview
                  ? savedReview.original
                  : activeMergeChange.oldContent,
                activeMergeChange.source === "git-conflict"
                  ? renderGitConflictControl
                  : activeMergeChange.source === "proposal"
                    ? renderProposalControl
                    : true,
                activeMergeChange.source === "proposal",
              ),
              activeMergeChange.conflictContents &&
              !activeMergeChange.resolvedConflict
                ? createThreeWayMergeExtension({
                    segments: activeMergeChange.conflictContents,
                    original: activeMergeChange.oldContent,
                    proposed: activeMergeChange.newContent,
                    palette:
                      activeMergeChange.source === "git-conflict"
                        ? "git"
                        : "agent",
                    regions: resumeReview
                      ? savedReview.threeWayRegions
                      : undefined,
                    selections: resumeReview
                      ? savedReview.threeWaySelections
                      : undefined,
                  })
                : [],
              activeMergeChange.source === "git-conflict"
                ? gitConflictMergeClass
                : [],
              activeMergeChange.source === "proposal" ||
              activeMergeChange.conflictContents
                ? reviewDecisionHistory
                : [],
            ]),
            ...(activeMergeChange.source === "proposal"
              ? []
              : [gitGutterCompartmentRef.current.reconfigure([])]),
          ],
          annotations: Transaction.addToHistory.of(false),
        });
        if (activeMergeChange.source === "proposal") {
          view.dispatch({
            effects: historyCompartmentRef.current.reconfigure(
              resumeReview && cached.history
                ? cached.history
                : retainEditorHistory(
                    EditorState.create({ extensions: [history()] }),
                  ),
            ),
          });
        }
        log.debug("merge view activated successfully");
        if (activeMergeChange.source === "proposal") {
          proposalNeedsCenterRef.current =
            !resumeReview || savedReview.needsCenter;
        } else {
          centerFirstMergeChunkAfterLayout(view);
        }
      } catch (err) {
        log.error("failed to activate merge view", { error: String(err) });
        isMergeActiveRef.current = false;
        pendingChangeRef.current = null;
        pendingHistoryRef.current = null;
      }
    } else if (
      activeMergeChange &&
      isMergeActiveRef.current &&
      (pendingChangeRef.current?.id !== activeMergeChange.id ||
        (activeMergeChange.source === "proposal" &&
          activeMergeChange.workspaceSessionId &&
          (pendingChangeRef.current.newContent !==
            activeMergeChange.newContent ||
            pendingChangeRef.current.oldContent !==
              activeMergeChange.oldContent)))
    ) {
      // Recovery can refresh a proposal's captured edits without changing its ID.
      // Compare proposal snapshots, not the live document, so ordinary typing
      // does not reset the merge view or its selection.
      log.debug(
        `UPDATING merge view (stacked edit) for: ${activeMergeChange.filePath}`,
      );
      const previous = pendingChangeRef.current;
      const newProposal =
        activeMergeChange.source === "proposal" &&
        (previous?.id !== activeMergeChange.id ||
          previous.workspaceSessionId !==
            activeMergeChange.workspaceSessionId ||
          (previous.newContent !== activeMergeChange.newContent &&
            (!activeMergeChange.proposalRevision ||
              previous.proposalRevision !==
                activeMergeChange.proposalRevision)));
      editedDraftRef.current =
        hasSavedDraftEdit ||
        (previous?.id === activeMergeChange.id &&
          previous.workspaceSessionId ===
            activeMergeChange.workspaceSessionId &&
          editedDraftRef.current);
      pendingChangeRef.current = activeMergeChange;
      clearSelectionUiState();
      try {
        const scrollTop = view.scrollDOM.scrollTop;
        view.dispatch({
          changes: {
            from: 0,
            to: view.state.doc.length,
            insert: activeMergeChange.newContent,
          },
          selection: { anchor: 0 },
          effects: [
            mergeCompartmentRef.current.reconfigure([
              editorDiffExtensions,
              createReviewMergeView(
                activeMergeChange.oldContent,
                activeMergeChange.source === "git-conflict"
                  ? renderGitConflictControl
                  : activeMergeChange.source === "proposal"
                    ? renderProposalControl
                    : true,
                activeMergeChange.source === "proposal",
              ),
              activeMergeChange.conflictContents &&
              !activeMergeChange.resolvedConflict
                ? createThreeWayMergeExtension({
                    segments: activeMergeChange.conflictContents,
                    original: activeMergeChange.oldContent,
                    proposed: activeMergeChange.newContent,
                    palette:
                      activeMergeChange.source === "git-conflict"
                        ? "git"
                        : "agent",
                  })
                : [],
              activeMergeChange.source === "git-conflict"
                ? gitConflictMergeClass
                : [],
              activeMergeChange.source === "proposal" ||
              activeMergeChange.conflictContents
                ? reviewDecisionHistory
                : [],
            ]),
            ...(activeMergeChange.source === "proposal"
              ? []
              : [gitGutterCompartmentRef.current.reconfigure([])]),
          ],
          annotations: Transaction.addToHistory.of(false),
        });
        view.scrollDOM.scrollTop = scrollTop;
        if (activeMergeChange.source === "proposal") {
          view.dispatch({
            effects: historyCompartmentRef.current.reconfigure(
              retainEditorHistory(
                EditorState.create({ extensions: [history()] }),
              ),
            ),
          });
          if (newProposal) proposalNeedsCenterRef.current = true;
        }
        log.debug("merge view updated successfully (stacked edit)");
      } catch (err) {
        log.error("failed to update merge view", { error: String(err) });
      }
    } else if (!activeMergeChange && isMergeActiveRef.current) {
      // Deactivate merge view (externally resolved)
      log.debug("DEACTIVATING merge view");
      const historySnapshot = pendingHistoryRef.current;
      const finalContent =
        pendingChangeRef.current?.source === "external"
          ? (useDocumentStore
              .getState()
              .files.find((file) => file.id === activeFileId)?.content ??
            view.state.doc.toString())
          : view.state.doc.toString();
      clearSelectionUiState();
      view.dispatch({
        changes: createDocumentChangeSet(
          view.state.doc.toString(),
          finalContent,
        ),
        annotations: Transaction.addToHistory.of(false),
        effects: mergeCompartmentRef.current.reconfigure([]),
      });
      isMergeActiveRef.current = false;
      proposalNeedsCenterRef.current = false;
      if (historySnapshot) {
        view.dispatch({
          effects: historyCompartmentRef.current.reconfigure(
            reviewedHistory(view, historySnapshot, finalContent),
          ),
        });
      }
      pendingChangeRef.current = null;
      pendingHistoryRef.current = null;
    }
  }, [
    activeMergeChange,
    centerFirstMergeChunkAfterLayout,
    clearSelectionUiState,
    editorReadyRevision,
    isTextFile,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      !proposalNeedsCenterRef.current ||
      !searchAvailable ||
      layoutAnimating
    )
      return;
    centerFirstMergeChunkAfterLayout(view, true);
    return () => {
      mergeAutoCenterTokenRef.current += 1;
    };
  }, [
    activeMergeChange,
    centerFirstMergeChunkAfterLayout,
    editorReadyRevision,
    layoutAnimating,
    searchAvailable,
  ]);

  // A review can be visible in several windows. Mirror its live draft and
  // accepted baseline without recording a new edit or making another decision.
  useEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      !isMergeActiveRef.current ||
      activeMergeChange?.source !== "proposal" ||
      !activeMergeChange.workspaceSessionId ||
      activeMergeChange.workspaceSessionId !==
        useDocumentStore.getState().agentWorkspaceSessionId ||
      pendingChangeRef.current?.id !== activeMergeChange.id ||
      activeFileContent === undefined
    )
      return;
    const original = getOriginalDoc(view.state).toString();
    const baseline =
      activeMergeChange.reviewedContent ?? activeMergeChange.oldContent;
    const content = view.state.doc.toString();
    // Untouched draft buffers can hold the raw agent file, or the source-text
    // placeholder for a deletion. The merge view has its own proposed text
    // for both cases, including nonconflicting source edits in a three-way review.
    const buffer = normalizeDocumentText(activeFileContent);
    const rawDraft = activeFileChange?.newContent;
    const hasRawDraft =
      !editedDraftRef.current &&
      !activeFile?.isDirty &&
      ((activeMergeChange.conflictContents &&
        !activeMergeChange.resolvedConflict &&
        rawDraft !== undefined &&
        buffer === normalizeDocumentText(rawDraft)) ||
        (activeMergeChange.workspaceChangeKind === "deleted" &&
          buffer === normalizeDocumentText(activeMergeChange.oldContent)));
    const draftContent = hasRawDraft ? activeMergeChange.newContent : buffer;
    if (content === draftContent && original === baseline) return;
    view.dispatch({
      ...storeRefresh(files, activeFileId, content, draftContent),
      effects:
        original === baseline
          ? []
          : [
              originalDocChangeEffect(
                view.state,
                createDocumentChangeSet(original, baseline),
              ),
            ],
    });
  }, [
    activeFileContent,
    activeFile?.isDirty,
    activeFileChange?.newContent,
    activeMergeChange,
    editorReadyRevision,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || jumpToPosition === null) return;
    const position = Math.min(
      Math.max(0, jumpToPosition),
      view.state.doc.length,
    );
    if (pendingChangeRef.current?.source === "proposal") {
      proposalNeedsCenterRef.current = false;
      mergeAutoCenterTokenRef.current += 1;
    }
    if (scrollSyncEnabled) {
      lastScrollSyncPositionRef.current = position;
      ignoreScrollSyncUntilRef.current = performance.now() + 250;
    }
    view.dispatch({
      selection: { anchor: position },
    });
    scrollToEditorPosition(view, position, {
      highlight: jumpToPositionHighlight,
    });
    view.focus();
    clearJumpRequest();
  }, [
    jumpToPosition,
    jumpToPositionHighlight,
    clearJumpRequest,
    scrollSyncEnabled,
  ]);

  useEffect(() => {
    if (!outlineTrackingEnabled) return;
    const frame = requestAnimationFrame(() => {
      const view = viewRef.current;
      if (!view) return;
      const { scrollTop, clientHeight } = view.scrollDOM;
      useDocumentStore.setState({
        outlineScrollPosition:
          scrollTop <= 1
            ? 0
            : Math.min(
                view.state.doc.length,
                view.lineBlockAtHeight(scrollTop + clientHeight / 2).from,
              ),
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [outlineTrackingEnabled]);

  useLayoutEffect(
    () =>
      scrollSyncTarget?.subscribe((target) => {
        followingPdfRef.current = null;
        const view = viewRef.current;
        if (
          !view ||
          !scrollSyncEnabled ||
          scrollSyncPaused ||
          !target ||
          isNavigationScrolling(view.scrollDOM)
        )
          return;
        const position = Math.max(
          0,
          Math.min(target.position, view.state.doc.length),
        );
        lastScrollSyncPositionRef.current = position;
        ignoreScrollSyncUntilRef.current = performance.now() + 250;
        // Split replays both live and explicit targets. Rewrapping can outlast
        // the time guard, so keep the PDF in control until source input.
        followingPdfRef.current = isLatexDocument
          ? { position, lineFraction: target.lineFraction }
          : null;
        if (target.lineFraction === undefined) {
          view.dispatch({
            effects: EditorView.scrollIntoView(position, { y: "center" }),
          });
        } else {
          view.scrollDOM.scrollTop = liveEditorScrollTop(
            view,
            position,
            target.lineFraction,
          );
        }
      }),
    [isLatexDocument, scrollSyncEnabled, scrollSyncPaused, scrollSyncTarget],
  );

  useEffect(() => {
    const view = viewRef.current;
    if (!view || jumpToSelectionRange === null) return;
    const from = Math.max(
      0,
      Math.min(jumpToSelectionRange.start, view.state.doc.length),
    );
    const to = Math.max(
      from,
      Math.min(jumpToSelectionRange.end, view.state.doc.length),
    );
    if (from === to) {
      clearJumpRequest();
      return;
    }

    const center = Math.floor((from + to) / 2);
    view.dispatch({
      selection: { anchor: from, head: to },
      effects: EditorView.scrollIntoView(center, { y: "center" }),
    });
    view.focus();
    clearJumpRequest();
  }, [jumpToSelectionRange, clearJumpRequest]);

  // Selection toolbar: compute context label and container-relative position
  const selectionRange = useDocumentStore((s) => s.selectionRange);
  const selectionContext = useMemo(
    () =>
      editorSelectionContext(
        files,
        activeFileId,
        selectionRange,
        promptDraftSessionId,
      ),
    [files, activeFileId, selectionRange, promptDraftSessionId],
  );

  useEffect(() => {
    const clearForPdfSelection = (event: Event) => {
      const owner = (event as CustomEvent).detail;
      if (owner !== "pdf" && owner !== "markdown" && owner !== "none") return;
      const view = viewRef.current;
      if (!view || view.state.selection.main.empty) return;
      toolbarStickyRef.current = false;
      view.dispatch({ selection: { anchor: view.state.selection.main.head } });
      setSelectionCoords(null);
      useDocumentStore.getState().syncSelectionRange(null);
    };
    window.addEventListener(SELECTION_OWNER_EVENT, clearForPdfSelection);
    return () =>
      window.removeEventListener(SELECTION_OWNER_EVENT, clearForPdfSelection);
  }, []);

  const toolbarPosition = useMemo(() => {
    if (!selectionCoords || !parentRef.current) return null;
    const parentRect = parentRef.current.getBoundingClientRect();
    const relTop = selectionCoords.top - parentRect.top + 4; // 4px gap below selection
    const relLeft = Math.max(
      8,
      Math.min(
        selectionCoords.left - parentRect.left,
        parentRect.width - 272, // 264px toolbar + 8px margin
      ),
    );
    return { top: relTop, left: relLeft };
  }, [selectionCoords]);

  const getToolbarAnchor = useCallback(() => {
    const view = viewRef.current;
    if (!view || !selectionRange || selectionRange.start === selectionRange.end)
      return null;
    return editorSelectionToolbarAnchor(
      view,
      selectionRange.start,
      selectionRange.end,
    );
  }, [selectionRange]);

  useEffect(() => {
    if (
      !selectionRange ||
      (selectionRange.fileId && !toolbarStickyRef.current) ||
      selectionCoords ||
      !parentRef.current ||
      isMergeActiveRef.current
    )
      return;
    const view = viewRef.current;
    if (
      !view?.hasFocus ||
      view.state.field(searchSelectionField) ||
      selectionRange.start === selectionRange.end
    )
      return;
    const from = Math.max(
      0,
      Math.min(selectionRange.start, view.state.doc.length),
    );
    const to = Math.max(0, Math.min(selectionRange.end, view.state.doc.length));
    if (from === to) return;

    const selectionStart = Math.min(from, to);
    const selectionEnd = Math.max(from, to);
    const startCoords = view.coordsAtPos(selectionStart);
    const endCoords = view.coordsAtPos(selectionEnd);
    if (startCoords && endCoords) {
      setSelectionCoords({
        top: endCoords.bottom,
        left: Math.min(startCoords.left, endCoords.left),
      });
      return;
    }

    try {
      const startDom = view.domAtPos(selectionStart);
      const endDom = view.domAtPos(selectionEnd);
      const range = document.createRange();
      range.setStart(startDom.node, startDom.offset);
      range.setEnd(endDom.node, endDom.offset);
      const rect = range.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return;
      setSelectionCoords({
        top: rect.bottom,
        left: rect.left,
      });
    } catch {
      // Best-effort fallback for programmatic selections in test harnesses.
    }
  }, [selectionCoords, selectionRange]);

  const editorToolbarActions: ToolbarAction[] = useMemo(
    () =>
      [
        {
          id: "comment",
          isAI: false,
          label: "Comment",
          disabled: !inlineCommentsLoaded,
          icon: <MessageSquareTextIcon className="size-4" />,
        },
      ].filter(
        (action) =>
          action.id !== "comment" || (displayComments && !agentWorkspaceRoot),
      ),
    [agentWorkspaceRoot, displayComments, inlineCommentsLoaded],
  );

  const openCommentForSelection = useCallback(
    (highlightColor?: CommentColor) => {
      if (
        !inlineCommentsLoaded ||
        !useSettingsStore.getState().displayComments ||
        agentWorkspaceRoot ||
        isMergeActiveRef.current ||
        !activeFile?.content
      )
        return;
      const view = viewRef.current;
      const liveSelection = view?.state.selection.main;
      const selectionStart =
        liveSelection && !liveSelection.empty
          ? liveSelection.from
          : selectionRange?.start;
      const selectionEnd =
        liveSelection && !liveSelection.empty
          ? liveSelection.to
          : selectionRange?.end;
      if (selectionStart === undefined || selectionEnd === undefined) return;

      const doc = view?.state.doc.toString() ?? activeFile.content;
      if (
        !isInlineCommentRangeAllowed(doc.length, selectionStart, selectionEnd)
      )
        return;

      const range = normalizeInlineCommentRange(
        doc,
        selectionStart,
        selectionEnd,
      );
      if (!range) return;

      const filePath = activeFile.relativePath;
      const comment: InlineEditorComment = {
        id: crypto.randomUUID(),
        ...range,
        text: "",
        color: storedCommentColor(
          highlightColor ?? useSettingsStore.getState().lastCommentColor,
        ),
        createdAt: new Date().toISOString(),

        isEditing: highlightColor === undefined,
      };

      if (view) {
        if (comment.isEditing)
          commentSelectionRef.current = {
            commentId: comment.id,
            view,
            selection: view.state.selection.main.empty
              ? EditorSelection.single(selectionStart, selectionEnd)
              : view.state.selection,
          };
        view.dispatch({
          selection: { anchor: view.state.selection.main.head },
        });
      }
      setInlineCommentsByFile((current) => ({
        ...current,
        [filePath]: [
          ...(current[filePath] ?? []).filter(
            (existing) => !isNewCommentDraft(existing),
          ),
          comment,
        ],
      }));
      toolbarStickyRef.current = false;
      setSelectionCoords(null);
      setSelectionRange(null);
    },
    [
      activeFile,
      selectionRange,
      setSelectionRange,
      agentWorkspaceRoot,
      inlineCommentsLoaded,
    ],
  );

  useEffect(() => {
    const run = (filePath: string, forward: boolean) => {
      if (!projectRoot || agentWorkspaceRoot || isMergeActiveRef.current)
        return false;
      if (reviewerSource && /\.pdf$/i.test(filePath)) return false;
      breakCommentTypingGroup();
      const view = viewRef.current;
      if (view && activeFile?.relativePath === filePath) {
        if (!forward && undoLastGitConflictResolutionRef.current(view))
          return true;
        (forward ? redo : undo)(view);
        return true;
      }
      const source = useDocumentStore
        .getState()
        .files.find((file) => file.relativePath === filePath);
      if (!source || (source.content == null && source.type !== "pdf"))
        return false;
      const sourceContent = source.content ?? "";
      const key = JSON.stringify([projectRoot, null, source.id]);
      const cached = editorStateCache.get(key);
      if (
        !cached?.history ||
        cached.document !== sourceContent ||
        cached.review
      )
        return false;
      const state = EditorState.create({
        doc: sourceContent,
        extensions: [
          cached.history,
          commentHistory(() => {}),
          createInlineCommentExtension(
            (debugInlineCommentsByFile ?? inlineCommentsByFile)[filePath] ?? [],
            { hidden: true },
          ),
        ],
      });
      (forward ? redo : undo)({
        state,
        dispatch: (tr) => {
          if (!canApplyCommentHistory(tr, () => canReplayCommentRef.current()))
            return;
          editorStateCache.set(key, {
            ...cached,
            document: tr.state.doc.toString(),
            history: retainEditorHistory(tr.state),
          });
          if (tr.docChanged) {
            useDocumentStore
              .getState()
              .updateFileContent(filePath, tr.state.doc.toString());
            setInlineCommentsByFile((current) => {
              const comments = current[filePath] ?? [];
              if (!comments.length) return current;
              const mapped = commentsAfterEditorUpdate(
                comments,
                tr.changes,
                tr.state,
                tr.startState,
              );
              return mapped.every(
                (comment, index) => comment === comments[index],
              )
                ? current
                : { ...current, [filePath]: mapped };
            });
          }
          for (const effect of tr.effects)
            if (effect.is(commentHistoryEffect))
              replayCommentRef.current(effect.value);
        },
      });
      return true;
    };
    const keydown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey)
      )
        return;
      const key = event.key.toLowerCase();
      if (key !== "z" && !(key === "y" && event.ctrlKey && !event.metaKey))
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const scopeElement = target.closest<HTMLElement>(
        "[data-file-history-scope]",
      );
      let scope: CommentHistoryScope | undefined;
      if (scopeElement?.dataset.fileHistoryScope)
        scope = JSON.parse(scopeElement.dataset.fileHistoryScope);
      // Chat, search, dialogs, and unrelated editable inputs have their own history.
      if (
        !scope &&
        target.closest(
          'input, textarea, [contenteditable="true"], [role="dialog"]',
        ) &&
        !(
          target.closest(".cm-content") && viewRef.current?.dom.contains(target)
        )
      )
        return;
      if (scope && scope.root !== commentScope) return;
      const selectedId = getActiveComment();
      const selectedPath = Object.entries(inlineCommentsByFile).find(
        ([, comments]) => comments.some((c) => c.id === selectedId),
      )?.[0];
      const filePath =
        scope?.filePath ??
        (target.closest("[data-pdf-comment-surface]")
          ? selectedPath
          : undefined) ??
        activeFile?.relativePath;
      if (filePath && run(filePath, event.shiftKey || key === "y")) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const requested = (event: Event) => {
      const request = event as CustomEvent<
        CommentHistoryScope & { redo: boolean }
      >;
      if (
        request.detail.root === commentScope &&
        run(request.detail.filePath, request.detail.redo)
      )
        request.preventDefault();
    };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("catalex-file-undo", requested);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("catalex-file-undo", requested);
    };
  }, [
    projectRoot,
    commentScope,
    reviewerSource,
    agentWorkspaceRoot,
    activeFile?.relativePath,
    inlineCommentsByFile,
    debugInlineCommentsByFile,
    setInlineCommentsByFile,
  ]);

  useEffect(() => {
    const handleInsertEditorText = (event: Event) => {
      const detail = (
        event as CustomEvent<{ text: string; inserted?: boolean }>
      ).detail;
      if (!detail || typeof detail.text !== "string" || detail.inserted) return;
      const view = viewRef.current;
      if (
        !view ||
        !isTextFile ||
        !(isLatexDocument || isMarkdownDocument) ||
        isLargeFileNotLoaded ||
        isReviewDisplay ||
        reviewingSnapshot ||
        view.state.readOnly ||
        !view.state.facet(EditorView.editable)
      ) {
        return;
      }
      const { from, to } = view.state.selection.main;
      const nextCursor = from + detail.text.length;
      view.dispatch({
        changes: { from, to, insert: detail.text },
        selection: { anchor: nextCursor },
        scrollIntoView: true,
      });
      view.focus();
      detail.inserted = true;
    };
    window.addEventListener(
      "catalex-insert-editor-text",
      handleInsertEditorText,
    );
    return () => {
      window.removeEventListener(
        "catalex-insert-editor-text",
        handleInsertEditorText,
      );
    };
  }, [
    isTextFile,
    isLatexDocument,
    isMarkdownDocument,
    isLargeFileNotLoaded,
    isReviewDisplay,
    reviewingSnapshot,
  ]);

  const inlineCommentFilePath = activeFile?.relativePath;
  const [selectedAnnotation, setSelectedAnnotation] = useState<{
    id: string;
    fileId: typeof activeFileId;
  } | null>(null);
  const activeAnnotation =
    selectedAnnotation?.fileId === activeFileId
      ? activeFileDocumentComments.find(
          ({ id }) => id === selectedAnnotation?.id,
        )
      : undefined;
  const selectedAnnotationAnchor = useCallback(() => {
    const view = viewRef.current;
    return view && activeAnnotation
      ? editorSelectionToolbarAnchor(
          view,
          activeAnnotation.from,
          activeAnnotation.to,
        )
      : null;
  }, [activeAnnotation]);
  const dismissAnnotation = useCallback(
    (reason?: "outside" | "escape") => {
      if (reason === "escape" && getActiveComment() === selectedAnnotation?.id)
        setActiveComment(null);
      setSelectedAnnotation(null);
    },
    [selectedAnnotation?.id],
  );
  const selectAnnotation = useCallback(
    (id: string) => {
      const view = viewRef.current;
      const comment =
        view &&
        readCommentDocument(view.state)?.comments.find(
          (item) => item.id === id,
        );
      if (comment && !comment.isEditing && isCommentHighlight(comment))
        setActiveComment(id);
      setSelectedAnnotation({ id, fileId: activeFileId });
    },
    [activeFileId],
  );
  const recolorAnnotation = (id: string, color: CommentColor) => {
    if (!inlineCommentFilePath) return;
    setInlineCommentsByFile((current) => ({
      ...current,
      [inlineCommentFilePath]: (current[inlineCommentFilePath] ?? []).map(
        (comment) =>
          comment.id === id && !comment.origin
            ? { ...comment, color: storedCommentColor(color) }
            : comment,
      ),
    }));
  };
  const handleSaveInlineComment = useCallback(
    (commentId: string, text: string) => {
      if (!inlineCommentFilePath) return;
      if (commentSelectionRef.current?.commentId === commentId) {
        commentSelectionRef.current = null;
      }
      const filePath = inlineCommentFilePath;
      setInlineCommentsByFile((current) => ({
        ...current,
        [filePath]: (current[filePath] ?? []).map((comment) =>
          comment.id === commentId ? saveCommentText(comment, text) : comment,
        ),
      }));
    },
    [inlineCommentFilePath],
  );

  const handleResolveInlineComment = useCallback(
    (commentId: string) => {
      if (!inlineCommentFilePath) return;
      const filePath = inlineCommentFilePath;
      setInlineCommentsByFile((current) => ({
        ...current,
        [filePath]: (current[filePath] ?? []).map((comment) =>
          comment.id === commentId && !isCommentHighlight(comment)
            ? { ...comment, resolved: true }
            : comment,
        ),
      }));
    },
    [inlineCommentFilePath],
  );

  const handleEditInlineComment = useCallback(
    (commentId: string) => {
      if (!inlineCommentFilePath) return;
      const filePath = inlineCommentFilePath;
      setInlineCommentsByFile((current) => ({
        ...current,
        [filePath]: (current[filePath] ?? []).map((comment) =>
          comment.id === commentId ? beginCommentEdit(comment) : comment,
        ),
      }));
    },
    [inlineCommentFilePath],
  );

  const handleDeleteInlineComment = useCallback(
    (commentId: string) => {
      if (!inlineCommentFilePath) return;
      const filePath = inlineCommentFilePath;
      setInlineCommentsByFile((current) => ({
        ...current,
        [filePath]: (current[filePath] ?? []).filter(
          (comment) => comment.id !== commentId,
        ),
      }));
    },
    [inlineCommentFilePath],
  );

  const handleCancelInlineComment = useCallback(
    (commentId: string) => {
      const saved = commentSelectionRef.current;
      commentSelectionRef.current = null;
      handleDeleteInlineComment(commentId);
      if (saved?.commentId === commentId && saved.view === viewRef.current) {
        saved.view.dispatch({
          selection: saved.selection,
        });
        saved.view.focus();
      }
    },
    [handleDeleteInlineComment],
  );

  const handleToolbarDismiss = useCallback(
    (reason?: "outside" | "escape") => {
      toolbarStickyRef.current = false;
      setSelectionCoords(null);
      // Moving focus to chat hides the toolbar without discarding its context.
      // The editor selection listener handles an explicit collapsed selection.
      if (reason !== "outside") setSelectionRange(null);
    },
    [setSelectionRange],
  );

  const [pdfCommentRequest, setPdfCommentRequest] = useState<{
    filePath: string;
    commentId: string;
    searchSource?: HTMLElement;
  } | null>(null);
  useEffect(() => {
    const navigate = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          projectRoot: string;
          filePath: string;
          commentId: string;
          searchSource?: HTMLElement;
        }>
      ).detail;
      if (detail.projectRoot !== commentProjectRoot) return;
      if (
        detail.searchSource &&
        (!isSearchOpenRef.current ||
          !searchPanelRef.current?.contains(detail.searchSource))
      )
        return;
      const file = useDocumentStore
        .getState()
        .files.find((file) => file.relativePath === detail.filePath);
      if (!file) return;
      setPdfCommentRequest(detail);
      if (useDocumentStore.getState().activeFileId !== file.id)
        useDocumentStore.getState().setActiveFile(file.id);
    };
    window.addEventListener(PDF_COMMENT_NAVIGATE_EVENT, navigate);
    return () =>
      window.removeEventListener(PDF_COMMENT_NAVIGATE_EVENT, navigate);
  }, [commentProjectRoot]);

  useEffect(() => {
    if (
      !pdfCommentRequest ||
      activeFile?.relativePath !== pdfCommentRequest.filePath
    )
      return;
    const comment = (
      inlineCommentsByFile[pdfCommentRequest.filePath] ?? []
    ).find((item) => item.id === pdfCommentRequest.commentId);
    const view = viewRef.current;
    if (!view || !comment) return;
    if (!pdfCommentRequest.searchSource) {
      if (isSearchOpenRef.current) closeSearch();
      setEditorInfoBar(panelsProjectKey, "comments");
      saveCommentFilter(panelsProjectKey, comment.origin ? "agent" : "human");
    }
    const from = Math.max(0, Math.min(comment.from, view.state.doc.length));
    scrollToEditorPosition(view, from, { commentId: comment.id });
    setPdfCommentRequest(null);
    // Follow the card's measured geometry as the author filter mounts it.
  }, [
    pdfCommentRequest,
    activeFile?.relativePath,
    inlineCommentsByFile,
    editorReadyRevision,
    panelsProjectKey,
    closeSearch,
    setEditorInfoBar,
    saveCommentFilter,
  ]);

  // History review action handlers
  const handleHistoryRestore = useCallback(async () => {
    if (!reviewingSnapshot || !projectRoot) return;
    useHistoryStore.getState().stopReview();
    await useHistoryStore
      .getState()
      .restoreSnapshot(projectRoot, reviewingSnapshot.id);
  }, [reviewingSnapshot, projectRoot]);

  const [historyLabelDialogOpen, setHistoryLabelDialogOpen] = useState(false);
  const [historyLabelValue, setHistoryLabelValue] = useState("");

  const handleHistoryAddLabel = useCallback(async () => {
    const label = historyLabelValue.trim();
    if (!label || !reviewingSnapshot || !projectRoot) return;
    await useHistoryStore
      .getState()
      .addLabel(projectRoot, reviewingSnapshot.id, label);
    setHistoryLabelDialogOpen(false);
    setHistoryLabelValue("");
  }, [reviewingSnapshot, projectRoot, historyLabelValue]);

  const handleHistoryCopySha = useCallback(() => {
    if (!reviewingSnapshot) return;
    navigator.clipboard.writeText(reviewingSnapshot.id);
  }, [reviewingSnapshot]);

  const handleHistoryClose = useCallback(() => {
    useHistoryStore.getState().stopReview();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleGitStatsRefresh = () => {
      setGitHeadRefreshNonce((nonce) => nonce + 1);
    };
    window.addEventListener(GIT_STATS_REFRESH_EVENT, handleGitStatsRefresh);
    return () => {
      window.removeEventListener(
        GIT_STATS_REFRESH_EVENT,
        handleGitStatsRefresh,
      );
    };
  }, []);

  useEffect(() => {
    if (!projectRoot || activeFile?.content === undefined || !isTextFile) {
      setGitHeadContent(undefined);
      return;
    }

    // Clear previous file's git baseline immediately so stale gutter colors
    // do not remain visible while the next file baseline is loading.
    setGitHeadContent(undefined);

    let isCancelled = false;
    invoke<GitHeadFileContent>("git_head_file_content", {
      projectRoot,
      filePath: activeFile.relativePath,
    })
      .then((result) => {
        if (isCancelled) return;
        if (!result.repo_found || result.ignored || result.unavailable) {
          setGitHeadContent(undefined);
          return;
        }
        setGitHeadContent(result.head_content);
      })
      .catch(() => {
        if (!isCancelled) setGitHeadContent(undefined);
      });

    return () => {
      isCancelled = true;
    };
  }, [
    activeFile?.relativePath,
    activeFile?.content === undefined,
    gitHeadRefreshNonce,
    isTextFile,
    projectRoot,
  ]);

  useEffect(() => {
    setActiveGitDeletionConflict(null);
    if (!projectRoot || !activeFile) return;
    let cancelled = false;
    void invoke<ConflictOverview>("git_panel_conflicts", { projectRoot })
      .then((overview) => {
        if (cancelled) return;
        const conflict = overview.files.find(
          (entry) => entry.document_path === activeFile.relativePath,
        );
        if (
          conflict &&
          isTextEditorConflict(conflict) &&
          (!conflict.current || !conflict.incoming)
        )
          setActiveGitDeletionConflict(conflict);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectRoot, activeFile?.relativePath, gitHeadRefreshNonce]);

  useEffect(() => {
    if (
      reviewerWholeFileConflict ||
      !projectRoot ||
      !activeFile ||
      !isTextFile
    ) {
      setActiveGitConflict(null);
      setGitConflictError(null);
      return;
    }

    if (!isMergeActiveRef.current) setActiveGitConflict(null);
    setGitConflictError(null);
    let isCancelled = false;
    invoke<GitConflictFileContent>("git_conflict_file_content", {
      projectRoot,
      filePath: activeFile.relativePath,
    })
      .then((result) => {
        if (isCancelled) return;
        if (
          !result.conflicted ||
          result.current_content === null ||
          result.incoming_content === null
        ) {
          setActiveGitConflict(null);
          return;
        }
        setActiveGitConflict((previous) => {
          if (
            result.version &&
            previous?.conflictVersion === result.version &&
            previous.filePath === activeFile.relativePath &&
            previous.oldContent === result.current_content
          )
            return previous;
          return {
            id: `git-conflict:${activeFile.relativePath}`,
            filePath: activeFile.relativePath,
            absolutePath: activeFile.absolutePath,
            ancestorContent: result.ancestor_content,
            conflictVersion: result.version ?? undefined,
            conflictContents: result.conflict_contents?.some(
              (segment) => segment.kind === "conflict",
            )
              ? result.conflict_contents
              : undefined,
            oldContent: result.current_content!,
            newContent: result.incoming_content!,
            toolName: "Git merge",
            timestamp: Date.now(),
            source: "git-conflict",
          };
        });
      })
      .catch((error) => {
        if (!isCancelled) {
          setActiveGitConflict(null);
          log.error("failed to load Git conflict versions", {
            error: String(error),
          });
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [
    activeFile?.absolutePath,
    activeFile?.relativePath,
    gitHeadRefreshNonce,
    isTextFile,
    projectRoot,
    reviewerWholeFileConflict,
  ]);

  const gitLineChanges = useMemo(() => {
    if (
      !isTextFile ||
      activeFileContent === undefined ||
      gitHeadContent === undefined
    ) {
      return [];
    }
    return computeGitLineChanges(gitHeadContent, activeFileContent);
  }, [activeFileContent, gitHeadContent, isTextFile]);

  const showAgentWork =
    isTextFile &&
    !isReviewDisplay &&
    !reviewingSnapshot &&
    !reviewerSource &&
    activeFileWorkRanges.length > 0;

  useEffect(() => {
    const view = viewRef.current;
    const filePath = activeFile?.relativePath;
    if (!view || !isTextFile || !filePath) return;
    const next = showAgentWork ? activeFileWorkRanges : [];
    const current = view.state.field(agentWorkRangesField, false) ?? [];
    if (current.length === 0 && next.length === 0) return;
    view.dispatch({
      effects: setAgentWorkRangesEffect.of(next),
      annotations: Transaction.addToHistory.of(false),
    });
  }, [
    activeFile?.relativePath,
    activeFileWorkRanges,
    editorReadyRevision,
    isTextFile,
    showAgentWork,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    const filePath = activeFile?.relativePath;
    if (!view || !isTextFile || !filePath) return;
    return () => {
      const mapped = collectMappedAgentWorkRanges(view.state);
      if (mapped.size > 0) {
        useAgentChatStore.getState().syncActiveWorkRanges(filePath, mapped);
      }
    };
  }, [activeFileId, activeFile?.relativePath, editorReadyRevision, isTextFile]);

  useEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      (isMergeActiveRef.current &&
        pendingChangeRef.current?.source !== "proposal")
    )
      return;
    const changes =
      isMergeActiveRef.current && gitHeadContent !== undefined
        ? computeGitLineChanges(gitHeadContent, view.state.doc.toString())
        : gitLineChanges;
    view.dispatch({
      effects: gitGutterCompartmentRef.current.reconfigure(
        changes.length > 0 ? createGitLineChangeGutter(changes) : [],
      ),
    });
  }, [activeFileChange, editorReadyRevision, gitLineChanges, gitHeadContent]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isTextFile) return;
    view.dispatch({
      effects: selectionHighlightsCompartmentRef.current.reconfigure(
        isReviewDisplay
          ? []
          : createSelectionCaseAwareHighlights(isSearchOpen, isSearchOpen),
      ),
    });
  }, [isReviewDisplay, isSearchOpen, isTextFile]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isTextFile) return;
    const previewRange =
      selectionPreviewRange?.fileId === activeFileId
        ? {
            start: selectionPreviewRange.start,
            end: selectionPreviewRange.end,
          }
        : null;
    view.dispatch({
      effects: selectionChipPreviewCompartmentRef.current.reconfigure(
        createSelectionChipPreviewHighlight(
          previewRange,
          view.state.doc.length,
        ),
      ),
    });
  }, [activeFileId, isTextFile, selectionPreviewRange]);

  // CodeMirror retains these callbacks across edits. Bind them to the file
  // identity so comment updates don't capture successive editor renders.
  const commentFileActions = useMemo<InlineCommentActions>(
    () => ({
      onAttach:
        selectionAiEnabled && inlineCommentFilePath
          ? (comment) => {
              const filter =
                useSettingsStore.getState().editorCommentFilterByProject[
                  JSON.stringify(projectRoot)
                ] ?? "all";
              if (
                filter === "all" ||
                (filter === "agent") === !!comment.origin
              ) {
                setCommentNavigationSelection({
                  fileId: activeFileId,
                  id: comment.id,
                });
              }
              attachCommentToChat(projectRoot, inlineCommentFilePath, comment);
            }
          : undefined,
      onResize: inlineCommentFilePath
        ? (id, range) => {
            const filePath = inlineCommentFilePath;
            setInlineCommentsByFile(
              (current) => ({
                ...current,
                [filePath]: (current[filePath] ?? []).map((comment) =>
                  comment.id === id
                    ? {
                        ...comment,
                        ...range,
                        positionReset: false,
                        removedAnchor: undefined,
                      }
                    : comment,
                ),
              }),
              true,
            );
          }
        : undefined,
    }),
    [
      activeFileId,
      inlineCommentFilePath,
      projectRoot,
      selectionAiEnabled,
      setInlineCommentsByFile,
    ],
  );

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isTextFile) return;
    const commentsForDocument = isReviewDisplay
      ? []
      : activeFileDocumentComments;
    view.dispatch({
      effects: updateInlineCommentsEffect.of({
        comments: commentsForDocument,
        actions: {
          hidden: !displayComments || isReviewDisplay,
          historyScope:
            commentScope && activeFile
              ? { root: commentScope, filePath: activeFile.relativePath }
              : undefined,
          selectedCommentIds,
          ...commentFileActions,
          onSave: handleSaveInlineComment,
          onResolve: handleResolveInlineComment,
          onEdit: handleEditInlineComment,
          onSelect: selectAnnotation,
          onDelete: handleDeleteInlineComment,
          onCancel: handleCancelInlineComment,
        },
      }),
    });
  }, [
    commentFileActions,
    activeFileDocumentComments,
    displayComments,
    selectedCommentIds,
    editorReadyRevision,
    handleDeleteInlineComment,
    handleCancelInlineComment,
    handleEditInlineComment,
    handleResolveInlineComment,
    handleSaveInlineComment,
    selectAnnotation,
    commentScope,
    activeFile?.relativePath,
    isReviewDisplay,
    isTextFile,
  ]);

  const documentStatistics = useDocumentStatistics(activeFileContent ?? "");
  const editorTextStatistics = useMemo(() => {
    return {
      selectedWords: countMarkdownWords(editorSelectedText),
      selectedCharacters: countMarkdownCharacters(editorSelectedText),
      ...documentStatistics,
    };
  }, [documentStatistics, editorSelectedText]);

  const applyMarkdownInlineFormat = useCallback(
    (format: MarkdownInlineFormat) => {
      const view = viewRef.current;
      if (view && isMarkdownDocument) formatMarkdownInline(view, format);
    },
    [isMarkdownDocument],
  );
  const applyMarkdownBlockFormat = useCallback(
    (format: MarkdownBlockFormat) => {
      const view = viewRef.current;
      if (!view || !isMarkdownDocument) return;
      formatMarkdownBlock(view, format);
      const { from, to } = view.state.selection.main;
      setEditorSelectedText(view.state.sliceDoc(from, to));
    },
    [isMarkdownDocument],
  );

  const applyLatexInlineFormat = useCallback(
    (format: LatexInlineFormat) => {
      const view = viewRef.current;
      if (!view || !isLatexDocument) return;

      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);

      if (format === "link") {
        const destination = "https://";
        const label = selected || "link text";
        const prefix = `\\href{${destination}}{`;
        const inserted = `${prefix}${label}}`;
        view.dispatch({
          changes: { from, to, insert: inserted },
          selection: selected
            ? {
                anchor: from + "\\href{".length,
                head: from + "\\href{".length + destination.length,
              }
            : {
                anchor: from + prefix.length,
                head: from + prefix.length + label.length,
              },
          scrollIntoView: true,
          annotations: Transaction.userEvent.of("input"),
        });
        view.focus();
        return;
      }

      const command =
        format === "bold"
          ? "textbf"
          : format === "italic"
            ? "textit"
            : format === "code"
              ? "texttt"
              : null;
      const prefix = command ? `\\${command}{` : "$";
      const suffix = command ? "}" : "$";
      const placeholder = format === "inline-math" ? "formula" : "text";
      const hasWrappingMarkers =
        selected.length > 0 &&
        from >= prefix.length &&
        view.state.sliceDoc(from - prefix.length, from) === prefix &&
        view.state.sliceDoc(to, to + suffix.length) === suffix;

      if (hasWrappingMarkers) {
        view.dispatch({
          changes: [
            { from: from - prefix.length, to: from, insert: "" },
            { from: to, to: to + suffix.length, insert: "" },
          ],
          selection: {
            anchor: from - prefix.length,
            head: to - prefix.length,
          },
          scrollIntoView: true,
          annotations: Transaction.userEvent.of("input"),
        });
      } else {
        const innerText = selected || placeholder;
        view.dispatch({
          changes: { from, to, insert: `${prefix}${innerText}${suffix}` },
          selection: {
            anchor: from + prefix.length,
            head: from + prefix.length + innerText.length,
          },
          scrollIntoView: true,
          annotations: Transaction.userEvent.of("input"),
        });
      }
      view.focus();
    },
    [isLatexDocument],
  );

  const applyLatexBlockFormat = useCallback(
    (format: LatexBlockFormat) => {
      const view = viewRef.current;
      if (!view || !isLatexDocument) return;

      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);

      if (
        format === "part" ||
        format === "chapter" ||
        format === "section" ||
        format === "subsection" ||
        format === "subsubsection" ||
        format === "paragraph" ||
        format === "subparagraph"
      ) {
        const title = selected || "Title";
        const prefix = `\\${format}{`;
        view.dispatch({
          changes: { from, to, insert: `${prefix}${title}}` },
          selection: {
            anchor: from + prefix.length,
            head: from + prefix.length + title.length,
          },
          scrollIntoView: true,
          annotations: Transaction.userEvent.of("input"),
        });
        window.setTimeout(() => view.focus(), 0);
        return;
      }

      const environment =
        format === "quote"
          ? "quote"
          : format === "unordered-list"
            ? "itemize"
            : "enumerate";
      const source = selected || (format === "quote" ? "Quote" : "Item");
      const body =
        format === "quote"
          ? source
          : source
              .split("\n")
              .map((line) => `\\item ${line}`)
              .join("\n");
      const prefix = `\\begin{${environment}}\n`;
      const suffix = `\n\\end{${environment}}`;
      view.dispatch({
        changes: { from, to, insert: `${prefix}${body}${suffix}` },
        selection: {
          anchor: from + prefix.length + (format === "quote" ? 0 : 6),
          head:
            from +
            prefix.length +
            (selected ? body.length : format === "quote" ? source.length : 10),
        },
        scrollIntoView: true,
        annotations: Transaction.userEvent.of("input"),
      });
      window.setTimeout(() => view.focus(), 0);
    },
    [isLatexDocument],
  );

  const editorActionTarget = useActionTarget(
    () => viewRef.current?.contentDOM ?? null,
    activeFileId,
  );
  const editorActionsAvailable =
    !!activeFile &&
    isTextFile &&
    !isLargeFileNotLoaded &&
    !activeGitFileConflict &&
    !reviewingSnapshot;
  useAppAction({
    id: "save-file",
    label: "Save",
    run: saveFile,
    enabled: editorActionsAvailable && isTextEditorEditable,
    menu: { group: "File", section: 2, order: 0 },
  });
  const editorSearchAvailable = searchAvailable && !showMarkdownPreview;
  const editorFindAvailable = editorSearchAvailable && editorActionsAvailable;
  const [findAction] = useAppActions(
    editorSearchActions(
      openSearch,
      editorSearchAvailable,
      editorFindAvailable,
      editorFindAvailable && isTextEditorEditable,
    ),
    editorActionTarget ? "active" : "fallback",
  );
  const addCommentAction = useAppAction(
    {
      id: "add-comment",
      label:
        editorToolbarActions.find((action) => action.id === "comment")?.label ??
        "Comment",
      run: () => openCommentForSelection(),
      visible: editorToolbarActions.some((action) => action.id === "comment"),
      enabled:
        editorActionsAvailable &&
        isTextEditorEditable &&
        !isReviewDisplay &&
        inlineCommentsLoaded &&
        !!selectionRange &&
        selectionRange.start !== selectionRange.end,
      menu: { group: "Edit", section: 0, order: 0, submenu: "Comments" },
    },
    editorActionTarget ? "active" : "inactive",
  );

  const isWholeFileReview =
    !!activeFileChange && (activeFileChange.binary || !isTextFile);
  useFileDecisionShortcut(
    !!reviewer?.textDecisionShortcut &&
      !!activeFileChange &&
      !isWholeFileReview &&
      !isReviewApplying,
    (accept) => (accept ? handleKeepAllRef : handleUndoAllRef).current(),
    reviewer?.textDecisionShortcut,
  );
  const isPdf = activeFile?.type === "pdf";
  const isImage = activeFile?.type === "image";
  const isFilePreview = !isTextFile && !isPdf && !!activeFile;
  const canShowProblems =
    !isPdf &&
    !isFilePreview &&
    !isLargeFileNotLoaded &&
    !isReviewDisplay &&
    problemDiagnostics.length > 0;
  const canShowComments =
    !isPdf &&
    !isFilePreview &&
    !isLargeFileNotLoaded &&
    !isReviewDisplay &&
    allActiveFileInlineComments.length > 0;

  const showSearchBar =
    searchAvailable &&
    isSearchOpen &&
    !commentsPanelOpen &&
    !problemsPanelOpen &&
    !isWholeFileReview &&
    !activeGitFileConflict &&
    !isPdf &&
    !isFilePreview &&
    !isLargeFileNotLoaded;
  const showInfoBar =
    (canShowProblems && problemsPanelOpen) ||
    (canShowComments && commentsPanelOpen);
  const renderSearchBar = useEditorSearchBarMotion(
    showSearchBar,
    showInfoBar,
    searchPanelRef,
    focusSearchInput,
  );

  const problemsSummary = (
    <div className="flex shrink-0 items-center">
      <ProblemsMotion
        kind="button"
        open={canShowProblems && !problemsPanelOpen}
      >
        <div className="flex items-center">
          <div
            aria-hidden="true"
            className="mx-2 h-4 w-px shrink-0 bg-border"
          />
          <ProblemsSummaryButton
            diagnostics={problemDiagnostics}
            onOpen={() => {
              if (showSearchBar) closeSearch();
              setEditorInfoBar(panelsProjectKey, "problems");
            }}
          />
        </div>
      </ProblemsMotion>
      <ProblemsMotion
        kind="button"
        open={canShowComments && !commentsPanelOpen}
      >
        <div className="flex items-center">
          <div
            aria-hidden="true"
            className="mx-2 h-4 w-px shrink-0 bg-border"
          />
          <CommentsSummaryButton
            comments={allActiveFileInlineComments}
            onOpen={() => {
              if (showSearchBar) closeSearch();
              setEditorInfoBar(panelsProjectKey, "comments");
            }}
          />
        </div>
      </ProblemsMotion>
    </div>
  );
  const canEnableFindInSelection = !!selectionRangeForSearch;
  const canToggleFindInSelection =
    searchState.findInSelection || canEnableFindInSelection;
  const canReplace =
    !!searchState.findText && searchQueryObject.valid && matchCount > 0;
  // The minimap and search controls sit outside CodeMirror's scroller.
  const resumeEditorSync = () => {
    if (followingPdfRef.current) ignoreScrollSyncUntilRef.current = 0;
    followingPdfRef.current = null;
  };
  const showToolbar = !suppressToolbar;
  const toolbarNode = showToolbar ? <EditorToolbar /> : null;
  const shouldRenderInlineToolbar =
    showToolbar && (!useGlobalToolbar || !globalToolbarTarget);

  return (
    <div
      data-workspace-editor-shell=""
      onPointerDownCapture={resumeEditorSync}
      onKeyDownCapture={resumeEditorSync}
      className="flex h-full min-h-0 flex-col bg-background"
      style={
        separateConflictPanels ? { backgroundColor: "transparent" } : undefined
      }
    >
      {/* Toolbar — adapts to file type */}
      {shouldRenderInlineToolbar ? (
        <div className="h-10 shrink-0">{toolbarNode}</div>
      ) : null}
      {!shouldRenderInlineToolbar && toolbarNode && globalToolbarTarget
        ? createPortal(toolbarNode, globalToolbarTarget)
        : null}
      {separateConflictPanels && currentConflictContent}
      <WorkspacePanel
        expansion={separateConflictPanels ? undefined : expansion}
        data-drawer-shell="true"
        className={
          separateConflictPanels
            ? "hidden"
            : `flex flex-1 flex-col ${markdownView !== undefined ? "relative" : ""} ${
                showToolbar && !useGlobalToolbar ? "mt-2" : ""
              }`
        }
      >
        <EditorPanelContent
          preview={
            markdownView === undefined ? undefined : showMarkdownPreview ? (
              <MarkdownPreview
                commentScope={reviewerSource ? commentScope : undefined}
                markdownView={availableMarkdownView}
                layoutAnimating={layoutAnimating}
              />
            ) : null
          }
          beforeHeader={
            activeFile?.externalChange &&
            !activeFileChange &&
            !activeGitConflict && (
              <ExternalFileReviewBar
                change={activeFile.externalChange}
                content={activeFile.content ?? ""}
                disabled={isResolvingGitConflict}
                error={gitConflictError}
                onSettle={settleExternal}
                getReviewedContent={() => viewRef.current?.state.doc.toString()}
              />
            )
          }
          header={
            <>
              {isMarkdownDocument && !reviewingSnapshot ? (
                <MarkdownEditorHeader
                  markdownView={availableMarkdownView}
                  selectedWords={editorTextStatistics.selectedWords}
                  selectedCharacters={editorTextStatistics.selectedCharacters}
                  wordCount={editorTextStatistics.wordCount}
                  characterCount={editorTextStatistics.characterCount}
                  trailingContent={problemsSummary}
                  findAction={editorFindAvailable ? findAction.run : undefined}
                  findOpen={showSearchBar}
                  actionTarget={editorActionTarget}
                  actionsEnabled={isTextEditorEditable}
                  onInlineFormat={applyMarkdownInlineFormat}
                  onBlockFormat={applyMarkdownBlockFormat}
                />
              ) : null}
              {isLatexDocument && !reviewingSnapshot && !reviewerSource ? (
                <LatexEditorHeader
                  selectedWords={editorTextStatistics.selectedWords}
                  selectedCharacters={editorTextStatistics.selectedCharacters}
                  wordCount={editorTextStatistics.wordCount}
                  characterCount={editorTextStatistics.characterCount}
                  trailingContent={problemsSummary}
                  findAction={editorFindAvailable ? findAction.run : undefined}
                  findOpen={showSearchBar}
                  actionTarget={editorActionTarget}
                  actionsEnabled={isTextEditorEditable}
                  onInlineFormat={applyLatexInlineFormat}
                  onBlockFormat={applyLatexBlockFormat}
                />
              ) : null}
              {!isPdf &&
                !isFilePreview &&
                !isWholeFileReview &&
                (!(isMarkdownDocument || isLatexDocument) ||
                  reviewingSnapshot ||
                  (reviewerSource && !isMarkdownDocument)) && (
                  <FilePanelHeader
                    textEditor
                    findAction={
                      editorFindAvailable ? findAction.run : undefined
                    }
                    findOpen={showSearchBar}
                    fileName={activeFile?.name}
                    textStatistics={
                      isTextFile && !isLargeFileNotLoaded
                        ? editorTextStatistics
                        : undefined
                    }
                  >
                    {problemsSummary}
                  </FilePanelHeader>
                )}
            </>
          }
          beforeReview={
            <>
              {!isPdf &&
                !isFilePreview &&
                !isLargeFileNotLoaded &&
                reviewingSnapshot && (
                  <div
                    data-editor-history-bar=""
                    className="flex h-9 shrink-0 items-center justify-between border-border border-b bg-amber-500/10 px-3"
                  >
                    <div className="flex items-center gap-2 text-xs">
                      <RotateCcwIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="font-medium text-amber-700 dark:text-amber-300">
                        Reviewing history
                      </span>
                      <span className="text-muted-foreground">
                        {reviewingSnapshot.message.replace(/^\[.*?\]\s*/, "")}{" "}
                        &middot; {reviewingSnapshot.id.slice(0, 7)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs"
                        onClick={handleHistoryRestore}
                      >
                        <RotateCcwIcon className="size-3" />
                        Restore
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs"
                        onClick={() => {
                          setHistoryLabelDialogOpen(true);
                          setHistoryLabelValue("");
                        }}
                      >
                        <TagIcon className="size-3" />
                        Label
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs"
                        onClick={handleHistoryCopySha}
                      >
                        <CopyIcon className="size-3" />
                        SHA
                      </Button>
                      <div className="mx-0.5 h-4 w-px bg-border" />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        onClick={handleHistoryClose}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
              {!isPdf &&
                !isFilePreview &&
                !isLargeFileNotLoaded &&
                !reviewerWholeFileConflict &&
                (activeGitConflict || activeGitDeletionConflict) && (
                  <GitConflictPanel
                    threeWay={!!activeGitConflict?.conflictContents}
                    ancestorContent={
                      activeGitConflict
                        ? activeGitConflict.ancestorContent
                        : (activeGitDeletionConflict?.ancestor?.text ??
                          undefined)
                    }
                    onUseStarting={
                      activeGitConflict?.conflictContents
                        ? useStartingRegions
                        : activeGitConflict
                          ? useGitStartingFile
                          : activeGitDeletionConflict
                            ? () => void resolveGitDeletionConflict("ancestor")
                            : undefined
                    }
                    currentDeleted={
                      activeGitDeletionConflict
                        ? !activeGitDeletionConflict.current
                        : false
                    }
                    incomingDeleted={
                      activeGitDeletionConflict
                        ? !activeGitDeletionConflict.incoming
                        : false
                    }
                    mergeChunkInfo={
                      activeGitDeletionConflict
                        ? { total: 0, current: 0 }
                        : mergeChunkInfo
                    }
                    resolving={isResolvingGitConflict}
                    error={gitConflictError}
                    onPreviousChunk={() =>
                      goToChunk(
                        mergeChunkInfo.current <= 1
                          ? mergeChunkInfo.total - 1
                          : mergeChunkInfo.current - 2,
                      )
                    }
                    onNextChunk={() =>
                      goToChunk(
                        mergeChunkInfo.current >= mergeChunkInfo.total
                          ? 0
                          : mergeChunkInfo.current,
                      )
                    }
                    onAcceptIncoming={() => handleKeepAllRef.current()}
                    onKeepCurrent={() => handleUndoAllRef.current()}
                  />
                )}
            </>
          }
          review={
            !isWholeFileReview &&
            !isPdf &&
            !isFilePreview &&
            !isLargeFileNotLoaded &&
            !activeGitConflict &&
            activeFileChange &&
            renderReviewToolbar(
              <ProposedChangesPanel
                disabled={isReviewApplying}
                threeWay={!!activeFileChange.conflictContents}
                onUseStarting={useStartingRegions}
                showChunkNavigation={!reviewToolbarTarget}
                change={activeFileChange}
                mergeChunkInfo={mergeChunkInfo}
                onPreviousChunk={() =>
                  goToChunk(
                    mergeChunkInfo.current <= 1
                      ? mergeChunkInfo.total - 1
                      : mergeChunkInfo.current - 2,
                  )
                }
                onNextChunk={() =>
                  goToChunk(
                    mergeChunkInfo.current >= mergeChunkInfo.total
                      ? 0
                      : mergeChunkInfo.current,
                  )
                }
                onKeep={() => handleKeepAllRef.current()}
                onUndo={() => handleUndoAllRef.current()}
                settlementError={workspaceSettlementError}
              />,
            )
          }
          afterReview={
            <ProblemsMotion kind="bar" open={showInfoBar || showSearchBar}>
              <div>
                <div hidden={renderSearchBar || commentsPanelOpen}>
                  <ProblemsPanel
                    navigationSelection={
                      minimapProblemSelection?.fileId === activeFileId
                        ? minimapProblemSelection
                        : undefined
                    }
                    onClose={() => setEditorInfoBar(panelsProjectKey, null)}
                    diagnostics={problemDiagnostics}
                    onFixAllWithChat={
                      showSidecarUi
                        ? (filteredDiagnostics) => {
                            const fileName =
                              activeFile?.relativePath ?? "main.tex";
                            const problems = filteredDiagnostics
                              .map(
                                (diagnostic) =>
                                  `- ${fileName}${diagnostic.line === null ? " (last compile)" : `:${diagnostic.line}`} — ${diagnostic.message}`,
                              )
                              .join("\n");
                            useAgentChatStore
                              .getState()
                              .sendPrompt(
                                `[Problems in ${fileName}]\n${problems}\n\nFix all these problems.`,
                              );
                          }
                        : undefined
                    }
                    fileName={activeFile?.relativePath ?? "main.tex"}
                    onNavigate={(from) => {
                      const view = viewRef.current;
                      if (!view) return;
                      view.dispatch({
                        selection: { anchor: from },
                        effects: EditorView.scrollIntoView(from, {
                          y: "center",
                        }),
                      });
                      view.focus();
                    }}
                  />
                </div>
                <div hidden={renderSearchBar || !commentsPanelOpen}>
                  <CommentsPanel
                    navigationSelection={
                      commentNavigationSelection?.fileId === activeFileId
                        ? commentNavigationSelection
                        : undefined
                    }
                    key={activeFile?.relativePath}
                    comments={allActiveFileInlineComments}
                    filter={commentFilter}
                    onFilter={setCommentFilter}
                    onClose={() => setEditorInfoBar(panelsProjectKey, null)}
                    onNavigate={(comment) => {
                      const view = viewRef.current;
                      if (!view) return;
                      if (
                        selectionAiEnabled &&
                        activeFile &&
                        !comment.isEditing
                      ) {
                        attachCommentToChat(
                          projectRoot,
                          activeFile.relativePath,
                          comment,
                        );
                      }
                      const from = Math.max(
                        0,
                        Math.min(comment.from, view.state.doc.length),
                      );
                      scrollToEditorPosition(view, from, {
                        commentId: comment.id,
                      });
                    }}
                  />
                </div>
                {renderSearchBar && (
                  <EditorSearchBar
                    ref={searchPanelRef}
                    findText={searchState.findText}
                    replaceText={searchState.replaceText}
                    isReplaceOpen={searchState.showReplace}
                    isCaseSensitive={searchState.caseSensitive}
                    isWholeWord={searchState.wholeWord}
                    isRegex={searchState.useRegex}
                    scope={searchState.scope}
                    preserveCase={searchState.preserveCase}
                    findInSelection={searchState.findInSelection}
                    canEnableFindInSelection={canToggleFindInSelection}
                    isQueryValid={findQuery.valid}
                    canReplace={canReplace}
                    onFindTextChange={(findText) => {
                      setFindHistoryIndex(-1);
                      findHistoryDraftRef.current = "";
                      setSearchState((prev) => ({ ...prev, findText }));
                    }}
                    onReplaceTextChange={(replaceText) => {
                      setReplaceHistoryIndex(-1);
                      replaceHistoryDraftRef.current = "";
                      setSearchState((prev) => ({ ...prev, replaceText }));
                    }}
                    onToggleReplace={() =>
                      setSearchState((prev) => ({
                        ...prev,
                        showReplace: !prev.showReplace,
                      }))
                    }
                    onToggleCaseSensitive={() =>
                      setSearchState((prev) => ({
                        ...prev,
                        caseSensitive: !prev.caseSensitive,
                      }))
                    }
                    onToggleWholeWord={() =>
                      setSearchState((prev) => ({
                        ...prev,
                        wholeWord: !prev.wholeWord,
                      }))
                    }
                    onToggleRegex={() =>
                      setSearchState((prev) => ({
                        ...prev,
                        useRegex: !prev.useRegex,
                      }))
                    }
                    onTogglePreserveCase={() =>
                      setSearchState((prev) => ({
                        ...prev,
                        preserveCase: !prev.preserveCase,
                      }))
                    }
                    onToggleFindInSelection={() => {
                      setSearchState((prev) => {
                        if (prev.findInSelection) {
                          setSearchScopeRange(null);
                          return { ...prev, findInSelection: false };
                        }
                        if (!selectionRangeForSearch) return prev;
                        setSearchScopeRange(selectionRangeForSearch);
                        return { ...prev, findInSelection: true };
                      });
                    }}
                    onScopeChange={(scope) =>
                      setSearchState((prev) => ({ ...prev, scope }))
                    }
                    onHistoryNavigate={navigateHistory}
                    onClose={closeSearch}
                    onFindNext={handleFindNext}
                    onFindPrevious={handleFindPrevious}
                    onFindCurrent={() => {
                      const view = viewRef.current;
                      if (view)
                        navigateSearchMatch(view, view.state.selection.main);
                    }}
                    onReplaceNext={handleReplaceNext}
                    onReplaceAll={handleReplaceAll}
                    commentRange={searchScopeRange}
                    matchCount={matchCount}
                    currentMatch={currentMatch}
                  />
                )}
              </div>
            </ProblemsMotion>
          }
          bodyRef={
            isWholeFileReview || isPdf || isFilePreview ? undefined : parentRef
          }
          drawerHost
        >
          {isWholeFileReview && agentFileReviewContent}
          {activeGitFileConflict &&
            !separateConflictPanels &&
            currentConflictContent}
          {/* PDF content */}
          {!isWholeFileReview &&
            !activeGitFileConflict &&
            isPdf &&
            activeFile && (
              <InlinePdfContent
                layoutAnimating={layoutAnimating}
                layoutTarget={layoutTarget}
                file={activeFile}
                aiEnabled={selectionAiEnabled}
                pdfAnchorRef={pdfAnchorRef}
                reviewer={reviewer}
              />
            )}
          {/* Image content */}
          {!isWholeFileReview &&
            !activeGitFileConflict &&
            isImage &&
            activeFile && (
              <ImagePreview
                file={activeFile}
                scale={imageScale}
                onScaleChange={setImageScale}
              />
            )}
          {!isWholeFileReview &&
            !activeGitFileConflict &&
            isFilePreview &&
            !isImage &&
            activeFile && <FilePreview file={activeFile} />}
          {/* Large file warning */}
          {!isWholeFileReview &&
            !activeGitFileConflict &&
            isLargeFileNotLoaded &&
            activeFile && (
              <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
                <div className="max-w-md rounded-lg border border-border bg-card/50 p-6 shadow-sm">
                  <p className="mb-1 font-medium text-foreground text-sm">
                    {activeFile.name}
                  </p>
                  {(activeFile.fileSize ?? 0) > MAX_TEXT_FILE_BYTES ? (
                    <p className="text-muted-foreground text-xs">
                      This file exceeds the {formatSize(MAX_TEXT_FILE_BYTES)}{" "}
                      text editor limit.
                    </p>
                  ) : (
                    <>
                      <p className="mb-4 text-muted-foreground text-xs">
                        This file is large (
                        {activeFile.fileSize != null
                          ? formatSize(activeFile.fileSize)
                          : "unknown size"}
                        ). Opening it may slow down the editor.
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => loadFileContent(activeFile.id)}
                      >
                        Open Anyway
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}
          {/* Text editor content */}
          {!isWholeFileReview &&
            !activeGitFileConflict &&
            !isPdf &&
            !isFilePreview &&
            !isLargeFileNotLoaded && (
              <>
                {viewRef.current &&
                  (isLatexDocument ||
                    /\.tex$/i.test(activeFile?.relativePath ?? "")) && (
                    <CitationPopup
                      key={editorReadyRevision}
                      view={viewRef.current}
                      controls={citationControls}
                      editable={
                        !isEditorReadOnly &&
                        !isReviewDisplay &&
                        !reviewingSnapshot
                      }
                    />
                  )}
                {showAgentWork && viewRef.current && (
                  <AgentWorkGutterOverlay
                    key={`${activeFileId}:${editorReadyRevision}`}
                    view={viewRef.current}
                  />
                )}
                <EditorTextHost
                  hostRef={containerRef}
                  hidden={!!reviewingSnapshot}
                  minimap={
                    showEditorMinimap &&
                    !reviewingSnapshot &&
                    viewRef.current && (
                      <EditorMinimap
                        key={`${activeFileId}:${editorReadyRevision}`}
                        view={viewRef.current}
                        gitChanges={gitLineChanges}
                        gitHeadContent={gitHeadContent}
                        comments={
                          activeMergeChange ? [] : allActiveFileInlineComments
                        }
                        diagnostics={problemDiagnostics}
                        isConflict={
                          !!activeGitConflict || !!activeGitDeletionConflict
                        }
                        onNavigateMarkers={(markers) => {
                          const commentMarker = markers.find((marker) => {
                            const comment = allActiveFileInlineComments.find(
                              (item) => item.id === marker.commentId,
                            );
                            return (
                              comment &&
                              (commentFilter === "all" ||
                                (commentFilter === "agent") ===
                                  !!comment.origin)
                            );
                          });
                          if (commentMarker?.commentId) {
                            setCommentNavigationSelection({
                              fileId: activeFileId,
                              id: commentMarker.commentId,
                            });
                          }
                          const diagnostics = markers.flatMap((marker) => {
                            const diagnostic =
                              marker.diagnosticIndex === undefined
                                ? undefined
                                : problemDiagnostics[marker.diagnosticIndex];
                            return diagnostic ? [diagnostic] : [];
                          });
                          if (diagnostics.length) {
                            setMinimapProblemSelection({
                              fileId: activeFileId,
                              diagnostics,
                            });
                          }
                        }}
                      />
                    )
                  }
                />
                {reviewingSnapshot && historyDiffResult && (
                  <HistoryDiffView diffs={historyDiffResult} />
                )}
                {selectionContext && toolbarPosition && !isReviewDisplay && (
                  <SelectionToolbar
                    position={toolbarPosition}
                    getAnchor={getToolbarAnchor}
                    contextLabel={selectionContext.label}
                    selectionContext={selectionContext}
                    actions={editorToolbarActions}
                    commentColorsDisabled={!addCommentAction.enabled}
                    onHighlight={
                      editorToolbarActions.length
                        ? openCommentForSelection
                        : undefined
                    }
                    onAction={addCommentAction.run}
                    onDismiss={handleToolbarDismiss}
                  />
                )}
                {displayComments &&
                  !isReviewDisplay &&
                  (!selectionRange ||
                    viewRef.current?.state.field(searchSelectionField)) &&
                  activeAnnotation &&
                  !activeAnnotation.origin &&
                  !activeAnnotation.isEditing &&
                  !activeAnnotation.resolved && (
                    <CommentSelectionToolbar
                      key={activeAnnotation.id}
                      comment={activeAnnotation}
                      getAnchor={selectedAnnotationAnchor}
                      onDismiss={dismissAnnotation}
                      onColor={(color) =>
                        recolorAnnotation(activeAnnotation.id, color)
                      }
                      onEdit={() => {
                        dismissAnnotation();
                        handleEditInlineComment(activeAnnotation.id);
                      }}
                      onDelete={() => {
                        dismissAnnotation();
                        handleDeleteInlineComment(activeAnnotation.id);
                      }}
                    />
                  )}
              </>
            )}
        </EditorPanelContent>
      </WorkspacePanel>
      {/* History label dialog */}
      <Dialog
        open={historyLabelDialogOpen}
        onOpenChange={setHistoryLabelDialogOpen}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Add Label</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <Input
              placeholder="e.g. Draft v1"
              value={historyLabelValue}
              onChange={(e) => setHistoryLabelValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleHistoryAddLabel();
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setHistoryLabelDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={handleHistoryAddLabel}
              disabled={!historyLabelValue.trim()}
            >
              Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Inline PDF Content (data loading + MuPDF PdfViewer) ───

function InlinePdfContent({
  file,
  aiEnabled,
  layoutAnimating,
  layoutTarget,
  pdfAnchorRef,
  reviewer,
}: {
  file: ProjectFile;
  reviewer?: ReviewerPdfControls;
  aiEnabled: boolean;
  layoutAnimating: boolean;
  layoutTarget?: PdfLayoutTarget;
  pdfAnchorRef?: React.RefObject<PdfReadingAnchorControl | null>;
}) {
  const [pdfData, setPdfData] = useState<PdfSource | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPdfData(null);
    setError(null);

    openPdfSource(file.absolutePath)
      .then((data) => {
        if (!cancelled) setPdfData(data);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [file.absolutePath, file.diskModifiedAt]);

  if (pdfData) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PdfPreview
          layoutAnimating={layoutAnimating}
          layoutTarget={layoutTarget}
          aiEnabled={aiEnabled}
          reviewer={reviewer}
          standalonePdfData={pdfData}
          standaloneRootFileId={file.id}
          panelReadingAnchorRef={pdfAnchorRef}
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
        Failed to load PDF: {error}
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
      Loading PDF...
    </div>
  );
}

// ─── History Diff View (git-diff style combined view) ───

function HistoryDiffView({ diffs }: { diffs: FileDiff[] }) {
  return (
    <div className="app-scrollbar absolute inset-0 overflow-y-auto bg-background font-mono text-xs leading-relaxed">
      {diffs.map((diff) => (
        <div key={diff.file_path} className="border-border border-b">
          {/* File header */}
          <div
            data-workspace-separator=""
            className="sticky top-0 z-10 flex items-center gap-2 border-border border-b bg-muted/80 px-4 py-1.5 backdrop-blur-sm"
          >
            <span
              className={
                diff.status === "added"
                  ? "font-bold text-green-600 dark:text-green-400"
                  : diff.status === "deleted"
                    ? "font-bold text-red-600 dark:text-red-400"
                    : "font-bold text-blue-600 dark:text-blue-400"
              }
            >
              {diff.status === "added"
                ? "+"
                : diff.status === "deleted"
                  ? "−"
                  : "~"}
            </span>
            <span className="font-medium text-foreground">
              {diff.file_path}
            </span>
            <span className="text-muted-foreground">({diff.status})</span>
          </div>
          {/* Diff lines */}
          <DiffLines diff={diff} />
        </div>
      ))}
      {diffs.length === 0 && (
        <div className="flex h-full items-center justify-center text-muted-foreground">
          No changes in this snapshot
        </div>
      )}
    </div>
  );
}

function DiffLines({ diff }: { diff: FileDiff }) {
  const oldLines = diff.old_content?.split("\n") ?? [];
  const newLines = diff.new_content?.split("\n") ?? [];

  if (diff.status === "added") {
    return (
      <div className="px-1">
        {newLines.map((line, i) => (
          <div key={i} className="flex bg-green-500/10">
            <span className="w-12 shrink-0 select-none pr-2 text-right text-green-500/50">
              {i + 1}
            </span>
            <span className="mr-1 select-none text-green-500/50">+</span>
            <span className="text-green-700 dark:text-green-400">
              {line || " "}
            </span>
          </div>
        ))}
      </div>
    );
  }

  if (diff.status === "deleted") {
    return (
      <div className="px-1">
        {oldLines.map((line, i) => (
          <div key={i} className="flex bg-red-500/10">
            <span className="w-12 shrink-0 select-none pr-2 text-right text-red-500/50">
              {i + 1}
            </span>
            <span className="mr-1 select-none text-red-500/50">−</span>
            <span className="text-red-700 dark:text-red-400">
              {line || " "}
            </span>
          </div>
        ))}
      </div>
    );
  }

  // Modified: compute unified diff with context
  const hunks = computeUnifiedHunks(oldLines, newLines, 3);

  return (
    <div className="px-1">
      {hunks.map((hunk, hi) => (
        <div key={hi}>
          {/* Hunk header */}
          <div className="bg-blue-500/10 px-1 text-blue-600 dark:text-blue-400">
            @@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount}{" "}
            @@
          </div>
          {hunk.lines.map((line, li) => (
            <div
              key={li}
              className={
                line.type === "del"
                  ? "flex bg-red-500/10"
                  : line.type === "add"
                    ? "flex bg-green-500/10"
                    : "flex"
              }
            >
              <span
                className={`w-12 shrink-0 select-none pr-2 text-right ${
                  line.type === "del"
                    ? "text-red-500/50"
                    : line.type === "add"
                      ? "text-green-500/50"
                      : "text-muted-foreground/50"
                }`}
              >
                {line.type !== "add" ? line.oldNum : ""}
              </span>
              <span
                className={`w-12 shrink-0 select-none pr-2 text-right ${
                  line.type === "del"
                    ? "text-red-500/50"
                    : line.type === "add"
                      ? "text-green-500/50"
                      : "text-muted-foreground/50"
                }`}
              >
                {line.type !== "del" ? line.newNum : ""}
              </span>
              <span
                className={`mr-1 select-none ${
                  line.type === "del"
                    ? "text-red-500/50"
                    : line.type === "add"
                      ? "text-green-500/50"
                      : "text-muted-foreground/30"
                }`}
              >
                {line.type === "del" ? "−" : line.type === "add" ? "+" : " "}
              </span>
              <span
                className={
                  line.type === "del"
                    ? "text-red-700 dark:text-red-400"
                    : line.type === "add"
                      ? "text-green-700 dark:text-green-400"
                      : "text-muted-foreground"
                }
              >
                {line.text || " "}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

interface DiffLine {
  type: "ctx" | "del" | "add";
  text: string;
  oldNum?: number;
  newNum?: number;
}

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

function computeUnifiedHunks(
  oldLines: string[],
  newLines: string[],
  context: number,
): Hunk[] {
  // Simple line-by-line diff to find changed regions
  const ops: {
    type: "eq" | "del" | "add";
    oldIdx?: number;
    newIdx?: number;
    text: string;
  }[] = [];
  let i = 0;
  let j = 0;

  while (i < oldLines.length || j < newLines.length) {
    if (
      i < oldLines.length &&
      j < newLines.length &&
      oldLines[i] === newLines[j]
    ) {
      ops.push({ type: "eq", oldIdx: i, newIdx: j, text: oldLines[i] });
      i++;
      j++;
    } else {
      // Find the next matching line
      let foundOld = -1;
      let foundNew = -1;
      const searchLimit = Math.min(
        50,
        Math.max(oldLines.length - i, newLines.length - j),
      );
      for (let look = 1; look <= searchLimit; look++) {
        if (
          i + look < oldLines.length &&
          j < newLines.length &&
          oldLines[i + look] === newLines[j]
        ) {
          foundOld = i + look;
          break;
        }
        if (
          j + look < newLines.length &&
          i < oldLines.length &&
          newLines[j + look] === oldLines[i]
        ) {
          foundNew = j + look;
          break;
        }
      }

      if (foundOld >= 0) {
        // Delete lines from old until match
        while (i < foundOld) {
          ops.push({ type: "del", oldIdx: i, text: oldLines[i] });
          i++;
        }
      } else if (foundNew >= 0) {
        // Add lines from new until match
        while (j < foundNew) {
          ops.push({ type: "add", newIdx: j, text: newLines[j] });
          j++;
        }
      } else {
        // No match found nearby, emit del+add
        if (i < oldLines.length) {
          ops.push({ type: "del", oldIdx: i, text: oldLines[i] });
          i++;
        }
        if (j < newLines.length) {
          ops.push({ type: "add", newIdx: j, text: newLines[j] });
          j++;
        }
      }
    }
  }

  // Group into hunks with context lines
  const changedIndices = new Set<number>();
  ops.forEach((op, idx) => {
    if (op.type !== "eq") {
      for (
        let c = Math.max(0, idx - context);
        c <= Math.min(ops.length - 1, idx + context);
        c++
      ) {
        changedIndices.add(c);
      }
    }
  });

  const hunks: Hunk[] = [];
  let currentHunk: Hunk | null = null;

  for (let idx = 0; idx < ops.length; idx++) {
    if (!changedIndices.has(idx)) {
      if (currentHunk) {
        hunks.push(currentHunk);
        currentHunk = null;
      }
      continue;
    }

    const op = ops[idx];
    if (!currentHunk) {
      const oldStart =
        op.type !== "add"
          ? (op.oldIdx ?? 0) + 1
          : (ops[idx + 1]?.oldIdx ?? 0) + 1;
      const newStart =
        op.type !== "del"
          ? (op.newIdx ?? 0) + 1
          : (ops[idx + 1]?.newIdx ?? 0) + 1;
      currentHunk = { oldStart, oldCount: 0, newStart, newCount: 0, lines: [] };
    }

    if (op.type === "eq") {
      currentHunk.lines.push({
        type: "ctx",
        text: op.text,
        oldNum: (op.oldIdx ?? 0) + 1,
        newNum: (op.newIdx ?? 0) + 1,
      });
      currentHunk.oldCount++;
      currentHunk.newCount++;
    } else if (op.type === "del") {
      currentHunk.lines.push({
        type: "del",
        text: op.text,
        oldNum: (op.oldIdx ?? 0) + 1,
      });
      currentHunk.oldCount++;
    } else {
      currentHunk.lines.push({
        type: "add",
        text: op.text,
        newNum: (op.newIdx ?? 0) + 1,
      });
      currentHunk.newCount++;
    }
  }
  if (currentHunk) hunks.push(currentHunk);

  return hunks;
}
