import { getChunks, unifiedMergeView } from "@codemirror/merge";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  captureReviewViewport,
  mapReviewViewport,
  restoreReviewViewport,
  type ReviewViewport,
} from "./review-viewport";
import { getThreeWayRegions } from "./three-way-merge-extension";

export function createReviewMergeView(
  original: string,
  mergeControls: Parameters<typeof unifiedMergeView>[0]["mergeControls"],
  proposal = true,
) {
  return unifiedMergeView({
    original,
    highlightChanges: true,
    gutter: true,
    mergeControls,
    diffConfig: proposal ? { scanLimit: 10000 } : undefined,
  });
}

export function getReviewRanges(
  state: EditorState,
): Array<{ fromB: number; toB: number }> {
  const regions = getThreeWayRegions(state);
  const chunks = getChunks(state)?.chunks ?? [];
  return [
    ...regions,
    ...chunks.filter(
      (chunk) =>
        !regions.some(
          (region) =>
            (region.fromB < chunk.toB && region.toB > chunk.fromB) ||
            (region.fromB === region.toB && region.fromB === chunk.fromB),
        ),
    ),
  ].sort((a, b) => a.fromB - b.fromB);
}

export function getReviewChunkInfo(state: EditorState) {
  const ranges = getReviewRanges(state);
  const total = ranges.length;
  const cursorPos = state.selection.main.head;
  let current = 0;
  for (let i = 0; i < ranges.length; i++) {
    if (cursorPos >= ranges[i].fromB) current = i + 1;
  }
  return { total, current: Math.min(Math.max(1, current), total) };
}

export function focusReviewChunk(view: EditorView, chunk: { fromB: number }) {
  view.dispatch({
    selection: { anchor: chunk.fromB },
    effects: EditorView.scrollIntoView(chunk.fromB, { y: "center" }),
  });
  view.focus();
}

export function createProposalControls(
  getView: () => EditorView | null,
  isApplying: () => boolean | undefined,
  onViewport?: (viewport: ReviewViewport) => void,
) {
  return (type: "accept" | "reject", action: (event: MouseEvent) => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.name = type;
    button.textContent = type === "accept" ? "Accept" : "Reject";
    button.onmousedown = (event) => {
      if (isApplying()) return;
      const view = getView();
      const widget = button.closest(".cm-deletedChunk");
      if (!view || !widget) return;
      const anchor = captureReviewViewport(view, view.posAtDOM(widget));
      onViewport?.(anchor);
      action(event);
      const mapped = mapReviewViewport(anchor, view.state.doc.toString());
      onViewport?.(mapped);
      view.dispatch({ selection: { anchor: mapped.cursor } });
      restoreReviewViewport(view, mapped);
    };
    return button;
  };
}
