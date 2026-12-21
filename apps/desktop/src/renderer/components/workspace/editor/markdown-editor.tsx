import {
  builtinEditorExtensions,
  editorReviewMode,
} from "@/lib/extensions/editor-extensions";
import {
  createEditorColorSchemeExtensions,
  createEditorFontSizeTheme,
  editorDiffExtensions,
  editorLineExtensions,
  editorTextSurfaceExtensions,
} from "./editor-appearance";
import { EditorMinimap, editorMinimapUpdateListener } from "./editor-minimap";
import { EditorPanelContent, EditorTextHost } from "./editor-panel-content";
import { markdownMathPreview } from "./markdown-math-preview";
import type { MarkdownView } from "./markdown-view-switch";
import { MarkdownPreview } from "../preview/markdown-preview";
import {
  createSelectionCaseAwareHighlights,
  editorSearchActions,
  editorSearchExtensions,
  searchSelectionField,
} from "./editor-search";
import { EditorSearchBar } from "./search-panel";
import { ProblemsMotion } from "./problems-motion";
import { useGuidedEditorSearch } from "./use-guided-editor-search";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  MarkdownEditorHeader,
  type MarkdownInlineFormat,
  type MarkdownBlockFormat,
} from "./markdown-editor-header";
import {
  countMarkdownWords,
  countMarkdownCharacters,
  useDocumentStatistics,
} from "./use-document-statistics";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  Compartment,
  EditorState,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  EditorView,
  keymap,
  placeholder as editorPlaceholder,
} from "@codemirror/view";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { useActionTarget } from "@/hooks/use-action-target";
import { useAppActions } from "@/hooks/use-app-actions";
import { cancelReviewViewport } from "./review-viewport";
import { ProposedChangesPanel } from "@/components/agent-chat/proposed-changes-panel";
import type { AgentMergeSegment } from "@/lib/agent-workspace";
import {
  captureEditorHistory,
  createReviewedEditHistory,
  retainEditorHistory,
  reviewDecisionHistory,
  type EditorHistorySnapshot,
} from "./editor-history";
import {
  createProposalControls,
  createReviewMergeView,
  focusReviewChunk,
  getReviewChunkInfo,
  getReviewRanges,
} from "./proposal-review";
import {
  chooseThreeWayVersion,
  createThreeWayMergeExtension,
  getThreeWaySelections,
  isThreeWayDeletion,
  type ThreeWayVersion,
} from "./three-way-merge-extension";
import type { ExternalFileBuffer } from "@/lib/external-file-changes";
import {
  ExternalFileReviewBar,
  externalReviewEdited,
} from "./external-file-review";

const noMinimapMarkers: never[] = [];
const ignoreMinimapMarkers = () => {};
const noExtraExtensions: Extension = [];

export interface MarkdownSelection {
  text: string;
  from: number;
  to: number;
  clear?: () => void;
}

interface MarkdownEditorProps {
  onSelectionChange?: (selection: MarkdownSelection | null) => void;
  revealRange?: { from: number; to: number };
  value: string;
  onChange?: (value: string) => void;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
  onSave?: () => void;
  onBlur?: () => void;
  leadingContent?: ReactNode;
  markdownView?: MarkdownView;
  infoBar?: ReactNode;
  placeholder?: string;
  overlayInset?: number;
  hideMinimap?: boolean;
  extraExtensions?: Extension;
  review?: {
    id: string;
    filename: string;
    revision?: string;
    original: string;
    proposed: string;
    reviewedContent?: string;
    segments?: AgentMergeSegment[];
    missingVersions?: ThreeWayVersion[];
    settlementError?: string | null;
    disabled?: boolean;
    onEdit?: (content: string) => void;
    onAccept?: (content: string, deleteFile: boolean) => Promise<unknown>;
    onReject?: () => Promise<unknown>;
    external?: {
      change: NonNullable<ExternalFileBuffer["externalChange"]>;
      onSettle: (text: string | null) => Promise<void>;
    };
  };
}

export function MarkdownEditor({
  value,
  onChange,
  ariaLabel,
  className,
  disabled = false,
  onSave,
  onBlur,
  leadingContent,
  markdownView,
  infoBar,
  placeholder,
  overlayInset = 0,
  hideMinimap,
  extraExtensions = noExtraExtensions,
  onSelectionChange,
  revealRange,
  review,
}: MarkdownEditorProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const syncingValueRef = useRef(false);
  const selectionChangeRef = useRef(onSelectionChange);
  selectionChangeRef.current = onSelectionChange;
  const saveRef = useRef(onSave);
  const blurRef = useRef(onBlur);
  saveRef.current = onSave;
  blurRef.current = onBlur;
  const editable = useRef(new Compartment());
  const merge = useRef(new Compartment());
  const editorHistory = useRef(new Compartment());
  const reviewHistory = useRef<EditorHistorySnapshot | null>(null);
  const settling = useRef(false);
  const [chunkInfo, setChunkInfo] = useState({ total: 0, current: 0 });
  const theme = useRef(new Compartment());
  const fontSize = useRef(new Compartment());
  const scrollMargins = useRef(new Compartment());
  const searchHighlights = useRef(new Compartment());
  const extra = useRef(new Compartment());
  const [view, setView] = useState<EditorView | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  const [selection, setSelection] = useState("");
  const statistics = useDocumentStatistics(
    review?.reviewedContent ?? review?.proposed ?? value,
  );
  const { resolvedTheme } = useTheme();
  const editorColorScheme = useSettingsStore((s) => s.editorColorScheme);
  const editorFontSize = useSettingsStore((s) => s.editorFontSize);
  const availableMarkdownView = review ? undefined : markdownView;
  const showPreview = !!availableMarkdownView?.preview;
  const editableText = !showPreview && !disabled && !review?.disabled;
  const find = useGuidedEditorSearch(
    view,
    editorState,
    editableText,
    overlayInset,
  );
  const searchActionTarget = useActionTarget(
    () => panelRef.current,
    view,
    undefined,
    true,
  );
  const [findAction] = useAppActions(
    editorSearchActions(
      find.openSearch,
      !!view && !showPreview,
      !!view && !showPreview,
      !!view && editableText,
    ),
    searchActionTarget ? "active" : "inactive",
  );

  const finishReview = (
    view: EditorView,
    decision: "agent" | "current" | "ancestor" | "complete",
  ) => {
    const pending = reviewRef.current;
    if (
      !pending?.onAccept ||
      !pending.onReject ||
      pending.disabled ||
      settling.current
    )
      return;
    settling.current = true;
    if (decision === "agent" || decision === "ancestor")
      chooseThreeWayVersion(view, decision);
    const content = view.state.doc.toString();
    const choices = getThreeWaySelections(view.state);
    const deleteFile = pending.segments
      ? isThreeWayDeletion(
          view.state,
          pending.segments,
          pending.missingVersions,
        )
      : false;
    const accept =
      decision !== "current" &&
      (decision !== "complete" ||
        content !== pending.original ||
        Object.values(choices).includes("agent"));
    view.focus();
    void (
      accept ? pending.onAccept(content, deleteFile) : pending.onReject()
    ).finally(() => {
      settling.current = false;
    });
  };

  const navigateChunk = (direction: -1 | 1) => {
    if (!view || !chunkInfo.total) return;
    const { current, total } = chunkInfo;
    focusReviewChunk(
      view,
      getReviewRanges(view.state)[(current - 1 + direction + total) % total],
    );
  };

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!containerRef.current) return;

    const extensions: Extension[] = [
      editorLineExtensions,
      extra.current.of(noExtraExtensions),
      editorHistory.current.of(history()),
      keymap.of([
        {
          key: "Mod-y",
          run: (view) => {
            if (!reviewRef.current) return false;
            finishReview(view, "agent");
            return true;
          },
        },
        {
          key: "Mod-n",
          run: (view) => {
            if (!reviewRef.current) return false;
            finishReview(view, "current");
            return true;
          },
        },
        {
          key: "Mod-s",
          run: () => {
            saveRef.current?.();
            return !!saveRef.current;
          },
        },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      markdownMathPreview,
      placeholder ? editorPlaceholder(placeholder) : [],
      builtinEditorExtensions("document.md"),
      theme.current.of([]),
      fontSize.current.of([]),
      scrollMargins.current.of([]),
      editorSearchExtensions,
      searchHighlights.current.of([]),
      EditorView.updateListener.of((update) => {
        const pending = reviewRef.current;
        if (
          !syncingValueRef.current &&
          (pending?.external ? externalReviewEdited(update) : update.docChanged)
        ) {
          const content = update.state.doc.toString();
          if (pending) pending.onEdit?.(content);
          else onChangeRef.current?.(content);
        }
        if (pending && reviewHistory.current) {
          const info = getReviewChunkInfo(update.state);
          setChunkInfo(info);
          if (
            info.total === 0 &&
            !pending.external &&
            !syncingValueRef.current &&
            (update.docChanged ||
              update.transactions.some(
                (tr) => tr.isUserEvent("accept") || tr.isUserEvent("revert"),
              ))
          ) {
            const snapshot = reviewHistory.current;
            queueMicrotask(() => {
              if (
                viewRef.current === update.view &&
                reviewHistory.current === snapshot &&
                !getReviewRanges(update.view.state).length
              )
                finishReview(update.view, "complete");
            });
          }
        }
        if (update.selectionSet || update.docChanged) {
          const { from, to, head } = update.state.selection.main;
          const text = update.state.sliceDoc(from, to);
          const clear = () =>
            update.view.dispatch({ selection: { anchor: head } });
          setEditorState(update.state);
          setSelection(text);
          selectionChangeRef.current?.(
            from === to || update.state.field(searchSelectionField)
              ? null
              : { text, from, to, clear },
          );
        }
      }),
      editable.current.of([
        EditorState.readOnly.of(!editableText),
        EditorView.editable.of(editableText),
      ]),
      merge.current.of(editorReviewMode.of(Boolean(review))),
      EditorView.domEventHandlers({
        blur: () => {
          blurRef.current?.();
        },
      }),
      EditorView.contentAttributes.of({
        "aria-label": ariaLabel,
        tabindex: "0",
      }),
      editorMinimapUpdateListener,
      editorTextSurfaceExtensions,
    ];

    const view = new EditorView({
      parent: containerRef.current,
      state: EditorState.create({
        doc: value,
        extensions,
      }),
    });
    viewRef.current = view;
    setView(view);
    setEditorState(view.state);

    return () => {
      cancelReviewViewport(view);
      view.destroy();
      viewRef.current = null;
      selectionChangeRef.current?.(null);
    };
  }, [ariaLabel, placeholder]);

  useEffect(() => {
    if (view && extra.current.get(view.state) !== extraExtensions) {
      view.dispatch({ effects: extra.current.reconfigure(extraExtensions) });
    }
  }, [view, extraExtensions]);

  useEffect(() => {
    view?.dispatch({
      effects: searchHighlights.current.reconfigure(
        find.open ? createSelectionCaseAwareHighlights(true, true) : [],
      ),
    });
  }, [view, find.open]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editable.current.reconfigure([
        EditorState.readOnly.of(!editableText),
        EditorView.editable.of(editableText),
      ]),
    });
  }, [view, editableText]);

  useEffect(() => {
    view?.dispatch({
      effects: theme.current.reconfigure(
        createEditorColorSchemeExtensions(
          editorColorScheme,
          resolvedTheme === "dark" ? "dark" : "light",
        ),
      ),
    });
  }, [view, editorColorScheme, resolvedTheme]);

  useEffect(() => {
    view?.dispatch({
      effects: fontSize.current.reconfigure(
        createEditorFontSizeTheme(editorFontSize),
      ),
    });
  }, [view, editorFontSize]);

  useEffect(() => {
    if (!view) return;
    view.scrollDOM.style.scrollPaddingBottom = overlayInset
      ? `${overlayInset}px`
      : "";
    view.dispatch({
      effects: scrollMargins.current.reconfigure(
        overlayInset
          ? EditorView.scrollMargins.of(() => ({ bottom: overlayInset }))
          : [],
      ),
    });
  }, [view, overlayInset]);

  useEffect(() => {
    if (!view || (!review && !reviewHistory.current)) return;
    const snapshot = reviewHistory.current;
    const content = review?.reviewedContent ?? review?.proposed ?? value;
    syncingValueRef.current = true;
    if (review)
      reviewHistory.current =
        snapshot ?? captureEditorHistory(view.state, review.original);
    else reviewHistory.current = null;
    view.dispatch({
      effects: merge.current.reconfigure(
        review
          ? [
              editorReviewMode.of(true),
              editorDiffExtensions,
              createReviewMergeView(
                review.original,
                review.external
                  ? true
                  : createProposalControls(
                      () => viewRef.current,
                      () => reviewRef.current?.disabled || settling.current,
                    ),
                !review.external,
              ),
              review.segments
                ? createThreeWayMergeExtension({
                    segments: review.segments,
                    original: review.original,
                    proposed: content,
                    palette: "agent",
                  })
                : [],
              reviewDecisionHistory,
              EditorState.transactionFilter.of((tr) =>
                tr.startState.readOnly && tr.isUserEvent("accept.threeWay")
                  ? []
                  : tr,
              ),
            ]
          : [],
      ),
      changes: { from: 0, to: view.state.doc.length, insert: content },
      ...(review ? { selection: { anchor: 0 } } : {}),
      annotations: Transaction.addToHistory.of(false),
    });
    view.dispatch({
      effects: editorHistory.current.reconfigure(
        review || !snapshot
          ? retainEditorHistory(EditorState.create({ extensions: [history()] }))
          : createReviewedEditHistory(view.state, snapshot, content),
      ),
    });
    if (!review?.external) review?.onEdit?.(content);
    syncingValueRef.current = false;
  }, [view, review?.id, review?.revision, review?.original, review?.proposed]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || reviewRef.current) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    syncingValueRef.current = true;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
    syncingValueRef.current = false;
  }, [value]);

  useEffect(() => {
    if (!view || !revealRange) return;
    const from = Math.max(0, Math.min(revealRange.from, view.state.doc.length));
    const to = Math.max(from, Math.min(revealRange.to, view.state.doc.length));
    if (from === to) return;
    view.dispatch({
      selection: { anchor: from, head: to },
      effects: EditorView.scrollIntoView(Math.floor((from + to) / 2), {
        y: "center",
      }),
    });
    view.focus();
  }, [view, revealRange]);

  return (
    <div
      ref={panelRef}
      className={cn("flex h-full min-h-0 flex-col", className)}
    >
      <EditorPanelContent
        beforeHeader={
          review?.external && (
            <ExternalFileReviewBar
              change={review.external.change}
              content={review.original}
              disabled={disabled}
              error={review.settlementError ?? null}
              onSettle={review.external.onSettle}
              getReviewedContent={() => viewRef.current?.state.doc.toString()}
            />
          )
        }
        header={
          <MarkdownEditorHeader
            {...statistics}
            actionsEnabled={editableText}
            findAction={findAction.enabled ? findAction.run : undefined}
            findOpen={!showPreview && find.open}
            selectedWords={showPreview ? 0 : countMarkdownWords(selection)}
            selectedCharacters={
              showPreview ? 0 : countMarkdownCharacters(selection)
            }
            leadingContent={showPreview ? false : leadingContent}
            markdownView={availableMarkdownView}
            onInlineFormat={(format) => {
              if (editableText && viewRef.current)
                formatMarkdownInline(viewRef.current, format);
            }}
            onBlockFormat={(format) => {
              if (editableText && viewRef.current)
                formatMarkdownBlock(viewRef.current, format);
            }}
          />
        }
        review={
          review && !review.external ? (
            <ProposedChangesPanel
              change={{
                id: review.id,
                filePath: review.filename,
                absolutePath: "",
                oldContent: review.original,
                newContent: review.proposed,
                toolName: "Edit",
                timestamp: 0,
                workspaceSessionId: review.id,
                workspaceChangeKind: "modified",
              }}
              mergeChunkInfo={chunkInfo}
              threeWay={!!review.segments}
              onUseStarting={() => view && finishReview(view, "ancestor")}
              onPreviousChunk={() => navigateChunk(-1)}
              onNextChunk={() => navigateChunk(1)}
              disabled={review.disabled}
              onKeep={() => view && finishReview(view, "agent")}
              onUndo={() => view && finishReview(view, "current")}
              settlementError={review.settlementError}
            />
          ) : (
            infoBar
          )
        }
        afterReview={
          <ProblemsMotion kind="bar" open={!showPreview && find.open}>
            {find.renderBar && <EditorSearchBar {...find.barProps} />}
          </ProblemsMotion>
        }
      >
        <EditorTextHost
          hostRef={containerRef}
          hidden={showPreview}
          minimap={
            !showPreview &&
            !hideMinimap &&
            view && (
              <div
                className="pointer-events-none absolute inset-x-0 top-0 [&_[data-editor-minimap]]:pointer-events-auto"
                style={{ bottom: overlayInset }}
              >
                <EditorMinimap
                  view={view}
                  gitChanges={noMinimapMarkers}
                  gitHeadContent={null}
                  comments={noMinimapMarkers}
                  diagnostics={noMinimapMarkers}
                  isConflict={false}
                  onNavigateMarkers={ignoreMinimapMarkers}
                />
              </div>
            )
          }
        />
        {showPreview && (
          <div className="absolute inset-0" style={{ bottom: overlayInset }}>
            <MarkdownPreview content={value} />
          </div>
        )}
      </EditorPanelContent>
    </div>
  );
}

export function formatMarkdownInline(
  view: EditorView,
  format: MarkdownInlineFormat,
) {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);

  if (format === "link") {
    const linkText = selected || "link text";
    const destination = "https://";
    const inserted = `[${linkText}](${destination})`;
    const selection = selected
      ? {
          anchor: from + linkText.length + 3,
          head: from + linkText.length + 3 + destination.length,
        }
      : { anchor: from + 1, head: from + 1 + linkText.length };
    view.dispatch({
      changes: { from, to, insert: inserted },
      selection,
      scrollIntoView: true,
      annotations: Transaction.userEvent.of("input"),
    });
    view.focus();
    return;
  }

  const marker =
    format === "bold"
      ? "**"
      : format === "italic"
        ? "_"
        : format === "strikethrough"
          ? "~~"
          : "`";
  const placeholder = format === "code" ? "code" : "text";
  const hasWrappingMarkers =
    selected.length > 0 &&
    from >= marker.length &&
    view.state.sliceDoc(from - marker.length, from) === marker &&
    view.state.sliceDoc(to, to + marker.length) === marker;

  if (hasWrappingMarkers) {
    view.dispatch({
      changes: [
        { from: from - marker.length, to: from, insert: "" },
        { from: to, to: to + marker.length, insert: "" },
      ],
      selection: {
        anchor: from - marker.length,
        head: to - marker.length,
      },
      scrollIntoView: true,
      annotations: Transaction.userEvent.of("input"),
    });
  } else {
    const innerText = selected || placeholder;
    view.dispatch({
      changes: {
        from,
        to,
        insert: `${marker}${innerText}${marker}`,
      },
      selection: {
        anchor: from + marker.length,
        head: from + marker.length + innerText.length,
      },
      scrollIntoView: true,
      annotations: Transaction.userEvent.of("input"),
    });
  }
  view.focus();
}

export function formatMarkdownBlock(
  view: EditorView,
  format: MarkdownBlockFormat,
) {
  const selection = view.state.selection.main;
  const startLine = view.state.doc.lineAt(selection.from);
  const endPosition =
    selection.to > selection.from &&
    view.state.doc.lineAt(selection.to).from === selection.to
      ? selection.to - 1
      : selection.to;
  const endLine = view.state.doc.lineAt(Math.max(0, endPosition));
  const lines = Array.from(
    { length: endLine.number - startLine.number + 1 },
    (_, index) => view.state.doc.line(startLine.number + index),
  );
  const changes: Array<{ from: number; to: number; insert: string }> = [];

  if (format === "paragraph" || format.startsWith("heading-")) {
    const headingLevel =
      format === "paragraph"
        ? 0
        : Number.parseInt(format.slice("heading-".length), 10);
    for (const line of lines) {
      const existingHeading = line.text.match(/^ {0,3}#{1,6}(?:[ \t]+|$)/);
      const insert = headingLevel > 0 ? `${"#".repeat(headingLevel)} ` : "";
      changes.push({
        from: line.from,
        to: line.from + (existingHeading?.[0].length ?? 0),
        insert,
      });
    }
  } else if (format === "blockquote") {
    const quoteMatches = lines.map((line) => line.text.match(/^(\s*)>\s?/));
    const removeQuotes = quoteMatches.every(Boolean);
    lines.forEach((line, index) => {
      const match = quoteMatches[index];
      const indentation = line.text.match(/^\s*/)?.[0] ?? "";
      if (removeQuotes && match) {
        changes.push({
          from: line.from + indentation.length,
          to: line.from + match[0].length,
          insert: "",
        });
      } else if (!match) {
        changes.push({
          from: line.from + indentation.length,
          to: line.from + indentation.length,
          insert: "> ",
        });
      }
    });
  } else {
    const listMatches = lines.map((line) =>
      line.text.match(
        /^(\s*)((?:[-+*][ \t]+\[[ xX]\])|[-+*]|\d+[.)])(?:[ \t]+|$)/,
      ),
    );
    const isOrdered = format === "ordered-list";
    const isChecklist = format === "checklist";
    const removeList = listMatches.every((match) => {
      if (!match) return false;
      if (isOrdered) return /^\d/.test(match[2]);
      if (isChecklist) return /^[-+*][ \t]+\[[ xX]\]$/.test(match[2]);
      return /^[-+*]$/.test(match[2]);
    });

    lines.forEach((line, index) => {
      const match = listMatches[index];
      const indentation = match?.[1] ?? line.text.match(/^\s*/)?.[0] ?? "";
      const markerFrom = line.from + indentation.length;
      const markerTo = line.from + (match?.[0].length ?? indentation.length);
      changes.push({
        from: markerFrom,
        to: markerTo,
        insert: removeList
          ? ""
          : isOrdered
            ? `${index + 1}. `
            : isChecklist
              ? "- [ ] "
              : "- ",
      });
    });
  }

  if (changes.length === 0) return;
  const changeSet = view.state.changes(changes);
  view.dispatch({
    changes: changeSet,
    selection: {
      anchor: changeSet.mapPos(selection.anchor, 1),
      head: changeSet.mapPos(selection.head, 1),
    },
    scrollIntoView: true,
    annotations: Transaction.userEvent.of("input"),
  });
  window.setTimeout(() => view.focus(), 0);
}
