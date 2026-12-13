import type { EditorView } from "@codemirror/view";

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
      const top = box.top + 8;
      if (bounds.top < box.top) correct(view, bounds.top - top);
      else if (end > bottom)
        correct(view, Math.min(bounds.top - top, end - bottom + 8));
    },
    { settle: card },
  );
}
