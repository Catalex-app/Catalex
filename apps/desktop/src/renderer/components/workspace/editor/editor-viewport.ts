import { scrollForNavigation } from "@/lib/navigation-scroll";
import type { EditorView } from "@codemirror/view";

const drawers = new WeakMap<EditorView, HTMLElement>();
const corrections = new WeakMap<EditorView, number>();

export function isViewportCorrection(view: EditorView) {
  if (corrections.get(view) === view.scrollDOM.scrollTop) return true;
  corrections.delete(view);
  return false;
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

const restorations = new WeakMap<EditorView, () => void>();

export function cancelViewportHold(view: EditorView) {
  restorations.get(view)?.();
}

/** Follow layout changes during the handoff, yielding immediately to user input. */
export function holdViewport(
  view: EditorView,
  apply: () => void,
  {
    onInteraction,
    settle,
  }: {
    onInteraction?: () => void;
    settle?: HTMLElement;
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
  const timeout = settle ? window.setTimeout(stop, 650) : undefined;
  restorations.set(view, stop);
  schedule();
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
      if (bounds.top >= box.top && end <= bottom) return;
      // Glide so the eye can follow the text. The card may still be growing.
      const scroll = view.scrollDOM;
      scrollForNavigation(
        scroll,
        () => {
          const box = scroll.getBoundingClientRect();
          const bounds = card.getBoundingClientRect();
          const start = bounds.top - box.top - 8;
          const end =
            Math.max(bounds.bottom, editor.getBoundingClientRect().bottom) -
            (box.bottom - editorInset(view)) +
            8;
          return {
            top: scroll.scrollTop + (start < 0 ? start : Math.min(start, end)),
          };
        },
        () => corrections.set(view, scroll.scrollTop),
        true,
      );
    },
    { settle: card },
  );
}
