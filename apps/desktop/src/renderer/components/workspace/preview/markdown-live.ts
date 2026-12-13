import { holdText, textAnchor } from "../editor/editor-viewport";
import { tableAt } from "./markdown-live-table";
import { tableEditor, cellEditor } from "./markdown-live-table-editor";
import { useDocumentStore } from "@/stores/document-store";

import { resolveMarkdownProjectFile } from "@/lib/markdown";
import { openMarkdownProjectLink } from "./markdown-preview";
import { isDesktop } from "@/lib/desktop/bridge";
import { open as openExternal } from "@/lib/desktop/shell";
import { toast } from "sonner";
import { Prec, EditorSelection, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import "./markdown-live-editor.css";
import {
  liveMarkdownLanguage,
  markdownLiveDecorations,
  markdownWidgetRenderer,
  selectionTouches,
  setMarkdownFindOpen,
} from "./markdown-live-decorations";
import { markdownMouseSelection } from "./markdown-live-interaction";
import { markdownMathPreview } from "./markdown-live-math-preview";
import type { MarkdownWidgetRenderer } from "./markdown-live-widgets";

export function syncMarkdownFind(view: EditorView, open: boolean) {
  const live = view.state.field(markdownLiveDecorations, false);
  if (!live || live.findOpen === open) return;
  const anchor = textAnchor(view);
  if (open) view.plugin(tableEditor)?.dismiss();
  view.dispatch({ effects: setMarkdownFindOpen.of(open) });
  if (anchor) holdText(view, anchor, "find");
}

function moveIntoBlock(view: EditorView, forward: boolean, extend: boolean) {
  if (view.state.field(markdownLiveDecorations).findOpen) return false;
  const { doc, selection } = view.state;
  const range = selection.main;
  const destination = view.moveVertically(range, forward).head;
  const line = doc.lineAt(range.head);
  const adjacent = line.number + (forward ? 1 : -1);
  if (adjacent < 1 || adjacent > doc.lines) return false;
  const { renderedWidgets } = view.state.field(markdownLiveDecorations).plan;
  const candidates = forward ? renderedWidgets : [...renderedWidgets].reverse();
  const entering = candidates.find(
    (widget) =>
      widget.block &&
      !selectionTouches(selection, widget) &&
      (forward
        ? range.head < widget.from && destination >= widget.from
        : range.head > widget.to && destination <= widget.to),
  );
  if (
    entering?.kind === "table" &&
    !extend &&
    view.state.doc.lineAt(forward ? entering.from : entering.to).number ===
      adjacent
  ) {
    const table = tableAt(view.state, entering.from);
    const editor = view.plugin(tableEditor);
    if (
      table &&
      editor &&
      !view.state.readOnly &&
      Array.from(
        view.contentDOM.querySelectorAll('[data-markdown-widget="table"]'),
      ).some((el) => view.posAtDOM(el) === entering.from)
    ) {
      editor.enter(table, forward ? 0 : table.rows.length - 1, 0);
      return true;
    }
  }
  const editing = renderedWidgets.some(
    (widget) =>
      widget.block && widget.from <= range.head && range.head <= widget.to,
  );
  if (!entering && !editing) return false;
  const edge = entering && (forward ? entering.from : entering.to);
  let head: number;
  if (edge !== undefined && doc.lineAt(edge).number === adjacent) {
    head = edge;
  } else if (Math.abs(doc.lineAt(destination).number - line.number) > 1) {
    // A tall widget can make CodeMirror's coordinate-based step pass several
    // source rows. Keep the adjacent row reachable on both sides of the widget.
    const next = doc.line(adjacent);
    head = Math.min(next.to, next.from + range.head - line.from);
  } else {
    return false;
  }
  view.dispatch({
    selection: EditorSelection.single(extend ? range.anchor : head, head),
    scrollIntoView: true,
    userEvent: extend ? "select.keyboard" : "select",
  });
  return true;
}

async function onLink(url: string, isCurrent: () => boolean) {
  const before = useDocumentStore.getState();
  const active = before.files.find((f) => f.id === before.activeFileId);
  if (!active) return;
  const resolved = url.startsWith("#")
    ? { file: active, suffix: url }
    : resolveMarkdownProjectFile(url, active, before.files);
  if (!resolved) {
    if (/^(?:https?:|mailto:)/i.test(url)) {
      if (isDesktop()) await openExternal(url);
      else window.open(url, "_blank", "noreferrer");
    }
    return;
  }
  await openMarkdownProjectLink(resolved, isCurrent);
}

// Disjoint edits can leave stale text between replacement widgets. Redraw
// the same mapped state so comments, selection and undo keep the exact diff.
export function redrawMarkdownChanges(
  view: EditorView,
  transactions: readonly Transaction[],
) {
  if (!view.state.field(markdownLiveDecorations, false)) return;
  let count = 0;
  for (const transaction of transactions) {
    transaction.changes.iterChangedRanges(() => {
      count++;
    });
  }
  if (count > 1 && !cellEditor(view)) {
    const anchor = textAnchor(view);
    view.setState(view.state);
    if (anchor) holdText(view, anchor);
  }
}

export function markdownLive(renderer: MarkdownWidgetRenderer) {
  let linkRequest = 0;
  return [
    Prec.high(liveMarkdownLanguage.language),
    EditorView.editorAttributes.of({
      class: "markdown-live-editor",
      "data-testid": "markdown-live-editor",
    }),
    markdownWidgetRenderer.of(renderer),
    markdownLiveDecorations,
    markdownMouseSelection,
    tableEditor,
    // Undo requests a scroll to the replacement block. Use the actual cell instead.
    EditorView.scrollHandler.of((view, range, options) => {
      const active = view.plugin(tableEditor);
      if (
        !active?.inner ||
        options.y !== "nearest" ||
        range.head !== view.state.selection.main.head
      )
        return false;
      active.reveal = true;
      active.schedule();
      return true;
    }),
    markdownMathPreview,
    EditorView.domEventHandlers({
      mousedown(event) {
        return (
          event.button === 0 &&
          event.metaKey &&
          !!(event.target as Element | null)?.closest?.("[data-markdown-link]")
        );
      },
      auxclick(event) {
        return !!(event.target as Element | null)?.closest?.(
          "[data-markdown-link]",
        );
      },
      click(event) {
        if (event.button !== 0) return false;
        const target = event.target as Element | null;
        if (target?.closest?.('[data-markdown-widget="html"] summary')) {
          // A summary click reveals the source through the editor selection.
          // Keep the native toggle from changing layout before that reveal.
          event.preventDefault();
          return true;
        }
        const url = target?.closest?.<HTMLElement>("[data-markdown-link]")
          ?.dataset.markdownLink;
        if (url) {
          event.preventDefault();
          if (event.metaKey) {
            const request = ++linkRequest;
            void onLink(url, () => request === linkRequest).catch(() =>
              toast.error("Could not open link"),
            );
            return true;
          }
        }
        return false;
      },
    }),
    Prec.high(
      keymap.of([
        {
          key: "ArrowDown",
          run: (view) => moveIntoBlock(view, true, false),
          shift: (view) => moveIntoBlock(view, true, true),
        },
        {
          key: "ArrowUp",
          run: (view) => moveIntoBlock(view, false, false),
          shift: (view) => moveIntoBlock(view, false, true),
        },
      ]),
    ),
  ];
}
