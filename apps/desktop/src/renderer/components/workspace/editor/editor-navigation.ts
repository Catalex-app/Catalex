import type { EditorView } from "@codemirror/view";
import {
  followScroll,
  highlightNavigationTarget,
  readScrollViewportRange,
  scrollForNavigation,
} from "@/lib/navigation-scroll";

function sourceLineAtHeight(view: EditorView, y: number) {
  const block = view.lineBlockAtHeight(y);
  const line = view.state.doc.lineAt(block.from);
  const fraction = Math.max(
    0,
    Math.min(1, (y - block.top) / Math.max(1, block.height)),
  );
  return { line, fraction };
}

function editorCenterHeight(view: EditorView) {
  const scroll = view.scrollDOM;
  return (
    scroll.getBoundingClientRect().top +
    scroll.clientHeight / 2 -
    view.documentTop
  );
}

export function readLatexViewportRange(view: EditorView) {
  const scroll = view.scrollDOM;
  const start = editorCenterHeight(view) - scroll.scrollTop;
  return readScrollViewportRange(scroll, (top) => {
    const { line, fraction } = sourceLineAtHeight(view, start + top);
    return line.number + fraction;
  });
}

export function readLatexScrollPosition(view: EditorView) {
  const scroll = view.scrollDOM;
  const { doc } = view.state;
  if (scroll.scrollTop <= 1) return { position: 0, lineCoordinate: 1 };
  if (scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 1)
    return { position: doc.length, lineCoordinate: doc.lines + 1 };

  const { line, fraction } = sourceLineAtHeight(view, editorCenterHeight(view));
  return {
    position: line.from + Math.round(line.length * fraction),
    lineCoordinate: line.number + fraction,
  };
}

export function scrollToEditorPosition(
  view: EditorView,
  position: number,
  {
    commentId,
    highlight,
    follow = false,
    lineCoordinate,
  }: {
    commentId?: string;
    highlight?: boolean;
    follow?: boolean;
    lineCoordinate?: number;
  } = {},
) {
  const scroll = view.scrollDOM;
  const targetPosition = Math.max(0, Math.min(position, view.state.doc.length));
  const centerInViewport = (y: number) =>
    scroll.scrollTop +
    y -
    scroll.getBoundingClientRect().top -
    scroll.clientHeight / 2;
  const destination = () => {
    if (lineCoordinate !== undefined) {
      const { doc } = view.state;
      if (lineCoordinate <= 1) return 0;
      if (lineCoordinate >= doc.lines + 1) return scroll.scrollHeight;
      const line = doc.line(Math.floor(lineCoordinate));
      const block = view.lineBlockAt(line.from);
      const fraction =
        block.from === line.from ? lineCoordinate - line.number : 0.5;
      return centerInViewport(
        view.documentTop + block.top + block.height * fraction,
      );
    }
    const card = commentId
      ? Array.from(
          view.dom.querySelectorAll<HTMLElement>(".cm-inlineCommentCard"),
        ).find((candidate) => candidate.dataset.inlineCommentId === commentId)
      : null;
    // Refine the line estimate when the synchronized position is rendered.
    const bounds =
      card?.getBoundingClientRect() ??
      (follow ? view.coordsAtPos(targetPosition) : null);
    const block = bounds ? null : view.lineBlockAt(targetPosition);
    const center = bounds
      ? (bounds.top + bounds.bottom) / 2
      : view.documentTop + block!.top + block!.height / 2;
    return centerInViewport(center);
  };
  if (follow) return followScroll(scroll, destination);
  scrollForNavigation(
    scroll,
    () => ({ top: destination() }),
    highlight ? () => highlightEditorPosition(view, targetPosition) : undefined,
  );
}

export function highlightEditorPosition(view: EditorView, position: number) {
  highlightNavigationTarget(view.scrollDOM, "editor", () => {
    if (position > view.state.doc.length) return null;
    const { node } = view.domAtPos(position);
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest(".cm-line")?.getBoundingClientRect() ?? null;
  });
}
