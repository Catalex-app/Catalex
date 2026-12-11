import { defaultKeymap } from "@codemirror/commands";
import { Compartment, EditorSelection, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useLayoutEffect, useRef } from "react";
import {
  liveMarkdownLanguage,
  markdownLiveDecorations,
  markdownWidgetRenderer,
  selectionTouches,
} from "./markdown-live-decorations";
import {
  attachMarkdownLiveView,
  type MarkdownSourceEditor,
} from "./markdown-live-sync";
import {
  freezeMarkdownDuringPointer,
  markdownMouseSelection,
  markdownPreserveScrollRange,
} from "./markdown-live-interaction";
import { markdownMathPreview } from "./markdown-live-math-preview";
import { MarkdownWidgetRenderer } from "./markdown-live-widgets";
import type { MarkdownMathPlugin } from "./markdown-preview-rendering";

function moveIntoBlock(view: EditorView, forward: boolean, extend: boolean) {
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

export function useMarkdownLiveEditor(
  source: MarkdownSourceEditor | null,
  frame: Document | null,
  math: MarkdownMathPlugin | undefined,
  assetPaths: string,
  resolveImage: (url: string | undefined) => string | undefined,
  onLink: (url: string) => void,
) {
  const view = useRef<EditorView | null>(null);
  const renderCompartment = useRef(new Compartment());
  const handlers = useRef({ resolveImage, onLink });
  useLayoutEffect(() => {
    handlers.current = { resolveImage, onLink };
  }, [resolveImage, onLink]);

  useLayoutEffect(() => {
    const root = frame?.getElementById("write");
    const frameWindow = frame?.defaultView;
    if (!source || !frame || !root || !frameWindow) return;
    const host = frame.createElement("div");
    host.className = "markdown-live-editor";
    host.dataset.testid = "markdown-live-editor";
    root.append(host);
    const editor = attachMarkdownLiveView(source, host, [
      liveMarkdownLanguage,
      markdownLiveDecorations,
      markdownMouseSelection,
      markdownPreserveScrollRange,
      markdownMathPreview,
      renderCompartment.current.of([]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        "aria-label": "Live Markdown editor",
        "data-panel-content-focus": "",
        spellcheck: "true",
      }),
      EditorView.domEventHandlers({
        mousedown(event) {
          return (
            event.button === 0 &&
            event.metaKey &&
            !!(event.target as Element | null)?.closest?.(
              "[data-markdown-link]",
            )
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
              handlers.current.onLink(url);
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
      keymap.of(defaultKeymap),
    ]);
    view.current = editor.view;
    const scrollRoom = frame.getElementById("markdown-scroll-room");
    const placeCaretAtEnd = (event: MouseEvent) => {
      const target = event.target;
      if (
        event.button !== 0 ||
        !(
          target === scrollRoom ||
          ((target === root ||
            target === frame.body ||
            target === frame.documentElement) &&
            event.clientY >= host.getBoundingClientRect().bottom)
        )
      )
        return;
      editor.view.focus();
      editor.view.dispatch({
        selection: { anchor: editor.view.state.doc.length },
        scrollIntoView: true,
        userEvent: "select.pointer",
      });
    };
    frame.addEventListener("click", placeCaretAtEnd);
    const releasePointerListeners = freezeMarkdownDuringPointer(editor.view);
    const observer = new ResizeObserver(() => editor.view.requestMeasure());
    observer.observe(editor.view.contentDOM);
    const measure = () => editor.view.requestMeasure();
    frame.fonts.addEventListener("loadingdone", measure);
    host.addEventListener("load", measure, true);
    return () => {
      frame.removeEventListener("click", placeCaretAtEnd);
      releasePointerListeners();
      observer.disconnect();
      frame.fonts.removeEventListener("loadingdone", measure);
      host.removeEventListener("load", measure, true);
      view.current = null;
      editor.destroy();
      host.remove();
    };
  }, [source, frame]);

  useLayoutEffect(() => {
    if (!view.current) return;
    const renderer = new MarkdownWidgetRenderer(math, (url) =>
      handlers.current.resolveImage(url),
    );
    view.current.dispatch({
      effects: renderCompartment.current.reconfigure(
        markdownWidgetRenderer.of(renderer),
      ),
    });
    // A new frame/source recreates the view. Changes to the asset map also
    // invalidate cached fragments so renamed or replaced paths resolve again.
  }, [math, assetPaths, frame, source]);

  return view;
}
