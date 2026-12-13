import { isNavigationScrolling } from "@/lib/navigation-scroll";
import { EditorView, ViewPlugin } from "@codemirror/view";

const drawers = new WeakMap<EditorView, HTMLElement>();
const corrections = new WeakMap<EditorView, number>();

export function isViewportCorrection(view: EditorView) {
  if (corrections.get(view) === view.scrollDOM.scrollTop) return true;
  corrections.delete(view);
  return false;
}

function correct(view: EditorView, delta: number) {
  if (Math.abs(delta) <= 1) return;
  view.scrollDOM.scrollTop += delta;
  corrections.set(view, view.scrollDOM.scrollTop);
}

export function editorInset(view: EditorView) {
  return Number.parseFloat(view.scrollDOM.style.scrollPaddingBottom) || 0;
}

// The floating drawer may be over the other pane, or absent entirely.
export function observeDrawer(view: EditorView, drawer: HTMLElement) {
  drawers.set(view, drawer);
  const scroll = view.scrollDOM;
  const measure = () => {
    const box = scroll.getBoundingClientRect();
    const panel = drawer.getBoundingClientRect();
    const overlap =
      panel.right > box.left &&
      panel.left < box.right &&
      panel.bottom > box.top &&
      panel.top < box.bottom &&
      panel.height > 0;
    scroll.style.scrollPaddingBottom = overlap
      ? `${Math.ceil(box.bottom - panel.top)}px`
      : "";
  };
  const observer = new ResizeObserver(measure);
  observer.observe(drawer);
  observer.observe(scroll);
  drawer.addEventListener("transitionend", measure);
  measure();
  return () => {
    drawers.delete(view);
    observer.disconnect();
    drawer.removeEventListener("transitionend", measure);
    scroll.style.scrollPaddingBottom = "";
  };
}

const restorations = new WeakMap<
  EditorView,
  { stop: () => void; yieldToReveal: boolean }
>();

export function cancelViewportHold(view: EditorView) {
  restorations.get(view)?.stop();
}

/** Follow layout changes during the handoff, yielding immediately to user input. */
export function holdViewport(
  view: EditorView,
  apply: () => void,
  {
    onInteraction,
    settle,
    yieldToReveal = false,
    untilInteraction = false,
  }: {
    onInteraction?: () => void;
    settle?: HTMLElement;
    yieldToReveal?: boolean;
    untilInteraction?: boolean;
  } = {},
) {
  cancelViewportHold(view);
  let frame = 0;
  let quiet = 0;
  const drawer = drawers.get(view);
  const events = ["wheel", "pointerdown", "keydown", "touchstart"];
  const measure = () => {
    frame = 0;
    if (!view.dom.isConnected) return stop();
    if (settle && drawer?.querySelector('[data-context-presence="exiting"]'))
      quiet = 0;
    if (settle && ++quiet < 4) {
      frame = requestAnimationFrame(measure);
      return;
    }
    if (view.scrollDOM.clientWidth && view.scrollDOM.clientHeight) apply();
    if (settle) stop();
  };
  const schedule = () => {
    quiet = 0;
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const observer = new ResizeObserver(schedule);
  const stop = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    clearTimeout(timeout);
    for (const event of events) {
      view.dom.ownerDocument.removeEventListener(event, interacted, true);
    }
    restorations.delete(view);
  };
  const interacted = () => {
    stop();
    onInteraction?.();
  };
  for (const event of events) {
    view.dom.ownerDocument.addEventListener(event, interacted, {
      capture: true,
      passive: true,
    });
  }
  observer.observe(view.scrollDOM);
  observer.observe(view.contentDOM);
  if (settle) {
    observer.observe(settle);
    if (drawer) observer.observe(drawer);
  }
  // Review follows the handoff until input, even after a long idle period.
  const timeout = untilInteraction ? undefined : window.setTimeout(stop, 650);
  restorations.set(view, { stop, yieldToReveal });
  schedule();
}

// A nested cell has its own text coordinates inside the outer block.
export function holdSelection(
  view: EditorView,
  coords: () => { top: number; bottom: number } | null | undefined,
) {
  const before = coords();
  const box = view.scrollDOM.getBoundingClientRect();
  if (!before || before.top < box.top || before.bottom > box.bottom) return;
  holdViewport(
    view,
    () => {
      const after = coords();
      if (after) correct(view, after.top - before.top);
    },
    { yieldToReveal: true },
  );
}

export function revealComment(view: EditorView, editor: HTMLTextAreaElement) {
  const card = editor.closest<HTMLElement>(".cm-inlineCommentCard");
  if (!card) return;
  // Clearing the selection also removes its chip from the animated drawer.
  holdViewport(
    view,
    () => {
      if (editor.ownerDocument.activeElement !== editor) return;
      const box = view.scrollDOM.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      const bottom = box.bottom - editorInset(view);
      const end = Math.max(
        bounds.bottom,
        editor.getBoundingClientRect().bottom,
      );
      const top = box.top + 8;
      if (end <= bottom) return;
      if (end - bounds.top > bottom - top) correct(view, bounds.top - top);
      else correct(view, end - bottom + 8);
    },
    { settle: card },
  );
}

export interface TextAnchor {
  position: number;
  offset: number;
  block?: boolean;
}

export function textAnchor(view: EditorView): TextAnchor | undefined {
  const scroll = view.scrollDOM;
  if (!scroll.clientWidth || !scroll.clientHeight) return;
  const position = view.state.selection.main.head;
  // At the document start the browser already pins both the cursor and
  // viewport. A pending hold there would undo a subsequent scroll to end.
  if (!position && !scroll.scrollTop) return;
  const box = scroll.getBoundingClientRect();
  const caret = view.coordsAtPos(position);
  if (
    caret &&
    caret.top >= box.top &&
    caret.bottom <= box.bottom - editorInset(view)
  )
    return { position, offset: caret.top - box.top };
  const line = view.lineBlockAtHeight(scroll.scrollTop);
  return {
    position: line.from,
    offset: line.top - scroll.scrollTop,
    block: true,
  };
}

export function holdText(
  view: EditorView,
  anchor = textAnchor(view),
  transition?: "file" | "mode" | "find",
) {
  if (!anchor) return;
  const doc = view.state.doc;
  const position = Math.min(anchor.position, doc.length);
  // The animated Find bar also moves the top edge of the scroller.
  const top =
    transition === "find"
      ? view.scrollDOM.getBoundingClientRect().top
      : undefined;
  const apply = () => {
    if (isNavigationScrolling(view.scrollDOM) || view.state.doc !== doc)
      return cancelViewportHold(view);
    const scroll = view.scrollDOM;
    const offset =
      top === undefined
        ? anchor.offset
        : anchor.offset + top - scroll.getBoundingClientRect().top;
    if (anchor.block) {
      correct(view, view.lineBlockAt(position).top - scroll.scrollTop - offset);
      return;
    }
    const caret = view.coordsAtPos(position);
    if (
      caret &&
      Math.abs(caret.top - scroll.getBoundingClientRect().top - offset) <= 1
    )
      return;
    view.dispatch({
      effects: EditorView.scrollIntoView(position, {
        y: "start",
        yMargin: offset,
      }),
    });
    // Flush CM's pending measure before recording the exact applied scroll.
    view.coordsAtPos(position);
    corrections.set(view, scroll.scrollTop);
  };
  holdViewport(view, apply, { yieldToReveal: transition !== "file" });
  if (
    (transition === "mode" || transition === "find") &&
    view.scrollDOM.clientWidth &&
    view.scrollDOM.clientHeight
  )
    apply();
}

// Use CodeMirror's own layout notifications. Keep a source point from before
// reflow, even when a pane temporarily collapses to zero width.
export const markdownViewport = [
  EditorView.scrollHandler.of((view, _range, options) => {
    const active = restorations.get(view);
    if (options.y !== "start" && active?.yieldToReveal) active.stop();
    return false;
  }),
  ViewPlugin.define((view) => {
    const scroll = view.scrollDOM;
    let previous:
      | { width: number; top: number; anchor: TextAnchor }
      | undefined;
    const remember = {
      read() {
        const anchor = textAnchor(view);
        if (anchor)
          previous = {
            width: scroll.clientWidth,
            top: scroll.scrollTop,
            anchor,
          };
        else if (scroll.clientWidth && scroll.clientHeight)
          previous = undefined;
      },
    };
    const save = () => view.requestMeasure(remember);
    const reflow = (image?: Event) => {
      if (
        previous &&
        (!image || previous.top === scroll.scrollTop) &&
        !restorations.has(view) &&
        !isNavigationScrolling(view.scrollDOM)
      )
        holdText(view, previous.anchor);
    };
    view.contentDOM.addEventListener("load", reflow, true);
    view.scrollDOM.addEventListener("scroll", save);
    save();
    return {
      update(update) {
        if (update.docChanged || update.selectionSet) previous = undefined;
        if (
          update.geometryChanged &&
          previous &&
          previous.width !== view.scrollDOM.clientWidth
        )
          reflow();
        if (update.geometryChanged || update.selectionSet || update.docChanged)
          save();
      },
      destroy() {
        view.contentDOM.removeEventListener("load", reflow, true);
        view.scrollDOM.removeEventListener("scroll", save);
      },
    };
  }),
];
