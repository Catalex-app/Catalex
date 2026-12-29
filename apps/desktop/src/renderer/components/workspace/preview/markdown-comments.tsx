import { useSidebarMotion } from "../sidebar-motion";
import { useAppAction } from "@/hooks/use-app-actions";
import { useActionTarget } from "@/hooks/use-action-target";
import { canHandleEscape, consumeKey } from "@/lib/keyboard-events";
import { getActiveComment, setActiveComment } from "../editor/active-comment";
import type { CommentRange } from "../editor/comment-range";
import { attachCommentToChat } from "@/lib/comment-chat-context";
import { isReferencePanelWindow } from "@/lib/panel-window-runtime";
import {
  captureProposedDraft,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { createPortal } from "react-dom";
import { CommentsPanel, CommentsSummaryButton } from "../editor/comments-panel";
import { ProblemsMotion } from "../editor/problems-motion";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { MessageSquareTextIcon } from "lucide-react";
import { useDocumentStore } from "@/stores/document-store";
import { useSettingsStore } from "@/stores/settings-store";
import { offsetToLineCol, useAgentChatStore } from "@/stores/agent-chat-store";
import {
  PDF_COMMENT_NAVIGATE_EVENT,
  SELECTION_OWNER_EVENT,
} from "@/lib/workspace-events";
import {
  beginCommentEdit,
  isCommentHighlight,
  isNewCommentDraft,
  saveCommentText,
  type InlineEditorComment,
  type InlineCommentActions,
} from "../editor/inline-comments";
import { storedCommentColor, type CommentColor } from "@/lib/comment-colors";
import {
  SelectionToolbar,
  previewSelectionToolbarAnchor,
} from "../editor/selection-toolbar";
import { useProjectComments } from "../editor/use-project-comments";
import { setCommentDraft } from "../editor/comment-draft-history";
import {
  markdownSelectionRange,
  markdownTextOffsets,
} from "./markdown-comment-source";
import {
  PdfCommentInteraction,
  PreviewCommentLayer,
  pdfCommentTargets,
  type PreviewCommentRegion,
  type PdfCommentTarget,
} from "./pdf-comments";

const emptyLookup = async () => [];

function isCurrentSource(filePath: string, source: string) {
  return (
    useDocumentStore
      .getState()
      .files.find((file) => file.relativePath === filePath)?.content === source
  );
}

/** Markdown supplies source geometry; the PDF preview owns all comment UI. */
export function MarkdownComments({
  frameDocument,
  source,
  filePath,
  commentScope,
  editorVisible,
  previewVisible = true,
  layoutAnimating,
  toolbarHost,
  panelHost,
  closeSearch,
  onToolbarVisibilityChange,
}: {
  frameDocument: Document;
  source: string;
  filePath: string;
  commentScope?: string | null;
  editorVisible: boolean;
  previewVisible?: boolean;
  layoutAnimating: boolean;
  toolbarHost: HTMLDivElement | null;
  panelHost: HTMLDivElement | null;
  closeSearch?: () => void;
  onToolbarVisibilityChange?: (visible: boolean) => void;
}) {
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const commentRoot = commentScope === undefined ? projectRoot : commentScope;
  const selectedCommentIdsJson = useAgentChatStore((state) =>
    JSON.stringify(
      state.tabs
        .find((tab) => tab.id === state.activeTabId)
        ?.draft.pinnedContexts.filter(
          (context) => context.comment && context.filePath === filePath,
        )
        .map((context) => context.comment!.id) ?? [],
    ),
  );
  const selectedCommentIds = useMemo<string[]>(
    () => JSON.parse(selectedCommentIdsJson),
    [selectedCommentIdsJson],
  );
  const agentWorkspaceRoot = useDocumentStore((s) => s.agentWorkspaceRoot);
  const draftSessionId = useDocumentStore((s) => s.agentWorkspaceSessionId);
  // Wait for the iframe to catch up before matching live comment offsets.
  const projectFile = useDocumentStore((s) =>
    previewVisible
      ? s.files.find(
          (file) => file.relativePath === filePath && file.content === source,
        )
      : undefined,
  );
  const visible = useSettingsStore(
    (s) => s.displayComments && s.showPdfComments,
  );
  const [files, setFiles, , commentsLoaded] = useProjectComments(
    agentWorkspaceRoot ? null : commentRoot,
  );
  const [selection, setSelection] = useState<{
    range: Range;
    sourceRange: ReturnType<typeof markdownSelectionRange>;
  } | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [requestedCommentId, setRequestedCommentId] = useState<string | null>(
    null,
  );
  const [requestRevision, setRequestRevision] = useState(0);
  const panelsProjectKey = JSON.stringify(projectRoot);
  const panelOpen = useSettingsStore(
    (s) => s.editorCommentsPanelOpenByProject[panelsProjectKey] ?? false,
  );
  const filter = useSettingsStore(
    (s) => s.editorCommentFilterByProject[panelsProjectKey] ?? "all",
  );
  const setEditorInfoBar = useSettingsStore((s) => s.setEditorInfoBar);
  const saveFilter = useSettingsStore((s) => s.setEditorCommentFilter);
  const activeComments = (files[filePath] ?? []).filter(
    (comment) => !comment.resolved,
  );
  const showControls = !editorVisible && activeComments.length > 0;
  const toolbarVisible = showControls && !panelOpen;
  useLayoutEffect(() => {
    onToolbarVisibilityChange?.(toolbarVisible);
    return () => onToolbarVisibilityChange?.(false);
  }, [onToolbarVisibilityChange, toolbarVisible]);
  const pageElement = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<{
    width: number;
    pageLeft: number;
    pageWidth: number;
    height: number;
    scrollTop: number;
    scrollLeft: number;
    regions: PreviewCommentRegion[];
    links: { x: number; y: number; w: number; h: number }[];
  }>({
    width: 1,
    pageLeft: 0,
    pageWidth: 1,
    height: 1,
    scrollTop: 0,
    scrollLeft: 0,
    regions: [],
    links: [],
  });
  const [rangePreview, setRangePreview] = useState<{
    target: PdfCommentTarget;
    range: CommentRange;
  } | null>(null);
  const targets = useMemo(
    () => (projectFile ? pdfCommentTargets([projectFile], files) : []),
    [projectFile, files],
  );
  const navigate = useCallback(
    (target: PdfCommentTarget) => {
      setSelection(null);
      window.dispatchEvent(
        new CustomEvent(PDF_COMMENT_NAVIGATE_EVENT, {
          detail: {
            projectRoot: commentRoot,
            filePath: target.filePath,
            commentId: target.comment.id,
          },
        }),
      );
    },
    [commentRoot],
  );
  const context = useMemo(
    () =>
      visible && commentRoot && !agentWorkspaceRoot
        ? {
            targets,
            lookup: emptyLookup,
            navigate,
            selectionEnabled: true,
            clearSelection: () => {
              const store = useDocumentStore.getState();
              if (store.commentSelectionContext)
                store.setCommentSelectionContext(null);
            },
          }
        : null,
    [visible, commentRoot, agentWorkspaceRoot, targets, navigate],
  );

  useEffect(() => {
    setSelection(null);
    setRequestedCommentId(null);
  }, [source, filePath]);
  useEffect(() => {
    let publishedContext: ChatContextBadge | null = null;
    const clearContext = () => {
      const store = useDocumentStore.getState();
      if (
        publishedContext &&
        store.markdownSelectionContext === publishedContext
      )
        store.setMarkdownSelectionContext(null);
      publishedContext = null;
    };
    const update = () => {
      const selected = frameDocument.getSelection();
      const next =
        selected &&
        !selected.isCollapsed &&
        selected.rangeCount &&
        frameDocument.getElementById("write")?.contains(selected.anchorNode) &&
        frameDocument.getElementById("write")?.contains(selected.focusNode) &&
        selected.toString().trim()
          ? {
              range: selected.getRangeAt(0).cloneRange(),
              sourceRange: markdownSelectionRange(selected, source),
            }
          : null;
      setSelection(next);
      if (!next) {
        clearContext();
        return;
      }
      const start = next.sourceRange
        ? offsetToLineCol(source, next.sourceRange.from)
        : null;
      const end = next.sourceRange
        ? offsetToLineCol(source, next.sourceRange.to)
        : null;
      window.dispatchEvent(
        new CustomEvent(SELECTION_OWNER_EVENT, { detail: "markdown" }),
      );
      publishedContext = {
        markdown: true,
        label:
          start && end
            ? `@${filePath}:${start.line}:${start.col}-${end.line}:${end.col}`
            : `Markdown · @${filePath}`,
        filePath,
        selectedText: selected!.toString(),
        proposedDraft: captureProposedDraft(draftSessionId, source),
      };
      useDocumentStore.getState().setMarkdownSelectionContext(publishedContext);
    };
    const clearForOtherSelection = (event: Event) => {
      if ((event as CustomEvent).detail === "markdown") return;
      frameDocument.getSelection()?.removeAllRanges();
      setSelection(null);
      clearContext();
    };
    const click = (event: MouseEvent) => {
      if (
        event.detail > 1 ||
        !isCurrentSource(filePath, source) ||
        !frameDocument.getSelection()?.isCollapsed ||
        (event.target as Element).closest?.("a, button")
      )
        return;
      const frame =
        frameDocument.defaultView?.frameElement?.getBoundingClientRect();
      if (!frame) return;
      const x = event.clientX + frame.left;
      const y = event.clientY + frame.top;
      const hit = [
        ...(pageElement.current?.querySelectorAll<HTMLButtonElement>(
          "[data-pdf-comment-highlight]",
        ) ?? []),
      ]
        .reverse()
        .find((el) => {
          const rect = el.getBoundingClientRect();
          return (
            x >= rect.left &&
            x <= rect.right &&
            y >= rect.top &&
            y <= rect.bottom
          );
        });
      if (hit) hit.click();
      else pageElement.current?.click();
    };
    const key = (event: KeyboardEvent) => {
      if (
        !event.isComposing &&
        !event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        (event.key.toLowerCase() === "z" ||
          (event.ctrlKey && event.key.toLowerCase() === "y"))
      ) {
        const request = new CustomEvent("catalex-file-undo", {
          cancelable: true,
          detail: {
            root: commentRoot,
            filePath,
            redo: event.shiftKey || event.key.toLowerCase() === "y",
          },
        });
        window.dispatchEvent(request);
        if (request.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
        }
      }
      if (
        canHandleEscape(event) &&
        (selectionRef.current || getActiveComment())
      ) {
        consumeKey(event);
        if (selectionRef.current)
          frameDocument.getSelection()?.removeAllRanges();
        setSelection(null);
        setActiveComment(null);
      }
    };
    frameDocument.addEventListener("selectionchange", update);
    frameDocument.addEventListener("click", click);
    frameDocument.addEventListener("keydown", key);
    window.addEventListener(SELECTION_OWNER_EVENT, clearForOtherSelection);
    return () => {
      frameDocument.removeEventListener("selectionchange", update);
      frameDocument.removeEventListener("click", click);
      frameDocument.removeEventListener("keydown", key);
      window.removeEventListener(SELECTION_OWNER_EVENT, clearForOtherSelection);
      clearContext();
    };
  }, [frameDocument, source, filePath, commentRoot, draftSessionId]);

  const sidebarMoving = useSidebarMotion();
  useEffect(() => {
    if (!previewVisible || !projectFile || sidebarMoving) return;
    const update = () => {
      const scroll = frameDocument.scrollingElement;
      const scrollTop = scroll?.scrollTop ?? 0;
      const scrollLeft = scroll?.scrollLeft ?? 0;
      const spans = targets.length
        ? Array.from(
            frameDocument.querySelectorAll<HTMLElement>("[data-comment-start]"),
            (span) => ({
              span,
              from: Number(span.dataset.commentStart),
              to: Number(span.dataset.commentEnd),
            }),
          )
        : [];
      const writeBounds = frameDocument
        .getElementById("write")!
        .getBoundingClientRect();
      const pageLeft = writeBounds.left + scrollLeft;
      const regions: PreviewCommentRegion[] = [];
      for (const original of targets) {
        const target =
          rangePreview?.target.comment.id === original.comment.id
            ? {
                ...original,
                comment: { ...original.comment, ...rangePreview.range },
              }
            : original;
        const comment = target.comment;
        const targetRanges: PreviewCommentRegion["ranges"][number][] = [];
        for (const { span, from, to } of spans) {
          if (to <= comment.from || from >= comment.to || !span.firstChild)
            continue;
          const offsets = markdownTextOffsets(span, source);
          if (!offsets) continue;
          const start = Math.max(
            0,
            offsets.findIndex((offset) => offset >= comment.from),
          );
          const end = offsets.findIndex((offset) => offset >= comment.to);
          const range = frameDocument.createRange();
          range.setStart(span.firstChild, start);
          range.setEnd(span.firstChild, end < 0 ? offsets.length - 1 : end);
          for (const rect of range.getClientRects()) {
            if (!rect.width || !rect.height) continue;
            const bounds = {
              x: rect.left + scrollLeft - pageLeft,
              y: rect.top + scrollTop,
              w: rect.width,
              h: rect.height,
            };
            const region = regions.find(
              (r) =>
                Math.abs(r.bounds.y - bounds.y) < 1 &&
                Math.abs(r.bounds.h - bounds.h) < 1,
            );
            const highlight = {
              target,
              x: bounds.x,
              width: bounds.w,
              start: false,
              end: false,
            };
            targetRanges.push(highlight);
            if (region) {
              region.bounds.w =
                Math.max(
                  region.bounds.x + region.bounds.w,
                  bounds.x + bounds.w,
                ) - Math.min(region.bounds.x, bounds.x);
              region.bounds.x = Math.min(region.bounds.x, bounds.x);
              region.ranges.push(highlight);
            } else
              regions.push({
                bounds,
                ranges: [highlight],
              });
          }
        }
        if (targetRanges.length) {
          targetRanges[0].start = true;
          targetRanges[targetRanges.length - 1].end = true;
        }
      }
      const links = [...frameDocument.querySelectorAll("a")].flatMap((link) =>
        [...link.getClientRects()].map((rect) => ({
          x: rect.left + scrollLeft - pageLeft,
          y: rect.top + scrollTop,
          w: rect.width,
          h: rect.height,
        })),
      );
      setGeometry({
        pageLeft,
        pageWidth: writeBounds.width,
        width: Math.max(1, frameDocument.documentElement.clientWidth),
        height: Math.max(1, scroll?.scrollHeight ?? 1),
        scrollTop,
        scrollLeft,
        regions,
        links,
      });
    };
    let pending = 0;
    const schedule = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(update);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(frameDocument.documentElement);
    observer.observe(frameDocument.body);
    const mutations = new MutationObserver(schedule);
    mutations.observe(frameDocument.getElementById("write")!, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    frameDocument.addEventListener("scroll", schedule, true);
    frameDocument.defaultView?.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect();
      mutations.disconnect();
      frameDocument.removeEventListener("scroll", schedule, true);
      frameDocument.defaultView?.removeEventListener("resize", schedule);
    };
  }, [
    targets,
    frameDocument,
    source,
    rangePreview,
    sidebarMoving,
    previewVisible,
    projectFile,
  ]);

  const actionsFor = useCallback(
    (target: PdfCommentTarget): InlineCommentActions => {
      const update = (
        change: (c: InlineEditorComment) => InlineEditorComment | null,
      ) =>
        setFiles((current) => ({
          ...current,
          [filePath]: (current[filePath] ?? []).flatMap((c) => {
            if (c.id !== target.comment.id) return [c];
            const next = change(c);
            return next ? [next] : [];
          }),
        }));
      return {
        historyScope: commentRoot ? { root: commentRoot, filePath } : undefined,
        selectedCommentIds,
        onAttach:
          commentScope !== undefined || isReferencePanelWindow()
            ? undefined
            : (comment) => attachCommentToChat(projectRoot, filePath, comment),
        onResize: (id, range) => {
          if (!isCurrentSource(filePath, source)) return;
          setFiles(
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
        },
        onSave: (_id, text) => update((c) => saveCommentText(c, text)),
        onEdit: () => {
          update(beginCommentEdit);
          if (commentRoot && isCommentHighlight(target.comment))
            setCommentDraft(
              { root: commentRoot, filePath },
              target.comment.id,
              {
                comment: beginCommentEdit(target.comment),
                text: "",
              },
            );
        },
        onCancel: () =>
          update((c) =>
            isNewCommentDraft(c) ? null : { ...c, isEditing: false },
          ),
        onResolve: () =>
          update((c) => (isCommentHighlight(c) ? c : { ...c, resolved: true })),
        onColor: (color) =>
          update((c) =>
            c.origin ? c : { ...c, color: storedCommentColor(color) },
          ),
        onDelete: () => update(() => null),
      };
    },
    [
      filePath,
      source,
      setFiles,
      projectRoot,
      commentScope,
      commentRoot,
      selectedCommentIds,
    ],
  );
  const getAnchor = useCallback(() => {
    const frame =
      frameDocument.defaultView?.frameElement?.getBoundingClientRect();
    const rect = selection?.range.getBoundingClientRect();
    if (!frame || !rect) return null;
    return previewSelectionToolbarAnchor(
      {
        top: frame.top + rect.top,
        bottom: frame.top + rect.bottom,
        left: frame.left + rect.left,
        right: frame.left + rect.right,
      },
      frame,
    );
  }, [frameDocument, selection]);
  const dismiss = useCallback(() => setSelection(null), []);
  const addComment = (
    sourceRange: ReturnType<typeof markdownSelectionRange>,
    highlightColor?: CommentColor,
  ) => {
    if (!sourceRange || !commentsLoaded || !isCurrentSource(filePath, source))
      return;
    const id = crypto.randomUUID();
    const draftComment = {
      id,
      ...sourceRange,
      text: "",
      color: storedCommentColor(
        highlightColor ?? useSettingsStore.getState().lastCommentColor,
      ),
      createdAt: new Date().toISOString(),
      isEditing: highlightColor === undefined,
    };
    setFiles((current) => ({
      ...current,
      [filePath]: [
        ...(current[filePath] ?? []).filter((c) => !isNewCommentDraft(c)),
        draftComment,
      ],
    }));
    if (commentRoot && draftComment.isEditing)
      setCommentDraft({ root: commentRoot, filePath }, id, {
        comment: draftComment,
        text: "",
      });
    if (draftComment.isEditing) {
      setRequestRevision(0);
      setRequestedCommentId(id);
    }
    frameDocument.getSelection()?.removeAllRanges();
    setSelection(null);
  };
  const commentTarget = useActionTarget(
    () => frameDocument.body,
    filePath,
    frameDocument,
  );
  const addCommentAction = useAppAction(
    {
      id: "add-comment",
      label: "Comment",
      enabled: !!context && commentsLoaded && !!selection?.sourceRange,
      run: () => addComment(selection?.sourceRange ?? null),
      menu: { group: "Edit", section: 0, order: 0, submenu: "Comments" },
    },
    commentTarget ? "active" : "inactive",
  );

  if (!context) return null;
  return (
    <>
      {toolbarHost &&
        createPortal(
          <ProblemsMotion kind="button" open={toolbarVisible}>
            <div
              data-pdf-comments-summary
              className="flex shrink-0 items-center"
            >
              <div
                aria-hidden="true"
                className="mx-2 h-4 w-px shrink-0 bg-border"
              />
              <CommentsSummaryButton
                comments={activeComments}
                onOpen={() => {
                  closeSearch?.();
                  setEditorInfoBar(panelsProjectKey, "comments");
                }}
              />
            </div>
          </ProblemsMotion>,
          toolbarHost,
        )}
      {panelHost &&
        createPortal(
          <ProblemsMotion kind="bar" open={showControls && panelOpen}>
            <CommentsPanel
              comments={activeComments}
              filter={filter}
              onFilter={(value) => saveFilter(panelsProjectKey, value)}
              onClose={() => setEditorInfoBar(panelsProjectKey, null)}
              onNavigate={(comment) => {
                if (commentScope === undefined && !comment.isEditing)
                  attachCommentToChat(projectRoot, filePath, comment);
                setRequestedCommentId(comment.id);
                setRequestRevision((value) => value + 1);
              }}
            />
          </ProblemsMotion>,
          panelHost,
        )}
      <div
        className="pointer-events-none absolute inset-0 overflow-clip"
        data-testid="markdown-comments"
      >
        <PdfCommentInteraction
          context={context}
          scrollElement={frameDocument.scrollingElement}
          editorVisible={editorVisible}
          layoutAnimating={layoutAnimating}
          actionsFor={actionsFor}
          requestedCommentId={requestedCommentId}
          requestRevision={requestRevision}
          centerRequested={requestRevision > 0}
        >
          <div className="absolute inset-0" data-testid="pdf-scroll-container">
            <div
              className="absolute top-0 left-0"
              data-pdf-scroll-content
              style={{
                width: geometry.width,
                height: geometry.height,
                transform: `translate(${-geometry.scrollLeft}px, ${-geometry.scrollTop}px)`,
              }}
            >
              <div
                style={{ left: geometry.pageLeft, width: geometry.pageWidth }}
                ref={pageElement}
                className="absolute inset-0"
                data-page-number="1"
              >
                <PreviewCommentLayer
                  regions={geometry.regions}
                  onPreview={setRangePreview}
                  offsetAtPoint={(_target, x, y) => {
                    const frame =
                      frameDocument.defaultView?.frameElement?.getBoundingClientRect();
                    if (!frame) return null;
                    const caretDocument = frameDocument as Document & {
                      caretRangeFromPoint(x: number, y: number): Range | null;
                    };
                    const caret = caretDocument.caretRangeFromPoint(
                      x - frame.left,
                      y - frame.top,
                    );
                    const element =
                      caret?.startContainer.parentElement?.closest<HTMLElement>(
                        "[data-comment-start]",
                      );
                    if (!caret || !element) return null;
                    const offsets = markdownTextOffsets(element, source);
                    if (!offsets) return null;
                    const prefix = frameDocument.createRange();
                    prefix.selectNodeContents(element);
                    prefix.setEnd(caret.startContainer, caret.startOffset);
                    return offsets[prefix.toString().length] ?? null;
                  }}
                  pageNumber={1}
                  pageWidth={geometry.pageWidth}
                  pageHeight={geometry.height}
                  pageElement={pageElement}
                  links={geometry.links}
                />
              </div>
            </div>
          </div>
        </PdfCommentInteraction>
      </div>
      {selection && (
        <SelectionToolbar
          position={{ top: 0, left: 0 }}
          getAnchor={getAnchor}
          contextLabel="Markdown selection"
          actions={[
            {
              id: "comment",
              isAI: false,
              label: addCommentAction.label,
              icon: <MessageSquareTextIcon className="size-4" />,
              disabled: !addCommentAction.enabled,
              description: selection.sourceRange
                ? "Add comment"
                : "Couldn’t locate the source. Select more surrounding text.",
            },
          ]}
          commentColorsDisabled={!addCommentAction.enabled}
          onHighlight={(color) => addComment(selection.sourceRange, color)}
          onDismiss={dismiss}
          onAction={addCommentAction.run}
        />
      )}
    </>
  );
}
