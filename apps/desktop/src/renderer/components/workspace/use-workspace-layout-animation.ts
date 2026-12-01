import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PdfLayoutTarget } from "./preview/pdf-preview";
import type { ImperativePanelGroupHandle } from "react-resizable-panels";

// Shared with composer handoff, which waits for panel expansion to finish.
export const WORKSPACE_PANEL_EXPAND_ANIMATION_MS = 220;

export function areWorkspaceLayoutsClose(left: number[], right: number[]) {
  return (
    left.length === right.length &&
    left.every((value, index) => Math.abs(value - right[index]) < 0.25)
  );
}

type AnimatedPanel = {
  index: number;
  ref: RefObject<HTMLElement | null>;
};

const pdfPaneWidth = (total: number, percent: number) =>
  Math.max(0, (total * percent) / 100 - 2);

/** Fit standalone and compiled PDFs in panes that are changing size. */
export function useWorkspacePdfLayoutTargets({
  pdf,
  editor: { index: editorIndex, ref: editor } = pdf,
}: {
  editor?: AnimatedPanel;
  pdf: AnimatedPanel;
}) {
  const { index: pdfIndex, ref: preview } = pdf;
  const [targets, setTargets] =
    useState<Partial<Record<"editor" | "pdf", PdfLayoutTarget>>>();
  const measureWidth = useCallback(() => {
    const group = preview.current?.closest("[data-panel-group]");
    return Array.from(
      group?.querySelectorAll(":scope > [data-panel]") ?? [],
    ).reduce((sum, panel) => sum + panel.getBoundingClientRect().width, 0);
  }, [preview]);
  const start = useCallback(
    (from: number[], to: number[]) => {
      const width = measureWidth();
      const target = (
        index: number,
        element: HTMLElement | null,
      ): PdfLayoutTarget | undefined =>
        from[index] === to[index]
          ? undefined
          : {
              from: from[index],
              to: to[index],
              width: pdfPaneWidth(width, to[index]),
              currentWidth: element?.clientWidth ?? 0,
            };
      const next = {
        editor: target(editorIndex, editor.current),
        pdf: target(pdfIndex, preview.current),
      };
      setTargets(next.editor || next.pdf ? next : undefined);
    },
    [editor, editorIndex, measureWidth, pdfIndex, preview],
  );
  const frame = useCallback(
    (layout: number[], width = measureWidth()) => {
      setTargets((current) => {
        if (!current) return current;
        const target = (
          previous: PdfLayoutTarget | undefined,
          index: number,
        ): PdfLayoutTarget | undefined =>
          previous && {
            ...previous,
            width: pdfPaneWidth(width, previous.to),
            currentWidth: pdfPaneWidth(width, layout[index]),
          };
        return {
          editor: target(current.editor, editorIndex),
          pdf: target(current.pdf, pdfIndex),
        };
      });
    },
    [editorIndex, measureWidth, pdfIndex],
  );
  return { targets, measureWidth, start, frame };
}

/** Shared panel motion; layout selection and pane-specific effects stay with the caller. */
export function useWorkspaceLayoutAnimation({
  groupRef,
  panels,
  onStart,
  onFrame,
  onStop,
  onComplete,
}: {
  groupRef: RefObject<ImperativePanelGroupHandle | null>;
  panels: readonly AnimatedPanel[];
  onStart: (from: number[], to: number[]) => void;
  onFrame?: (layout: number[], progress: number) => void;
  onStop?: () => void;
  onComplete: (layout: number[]) => void;
}) {
  const targetRef = useRef<number[] | null>(null);
  const frameRef = useRef<number | null>(null);
  const isAnimatingRef = useRef(false);
  const [isAnimating, setIsAnimating] = useState(false);

  const stop = useCallback(() => {
    if (frameRef.current != null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    targetRef.current = null;
    isAnimatingRef.current = false;
    setIsAnimating(false);
    onStop?.();
  }, [onStop]);

  const applyOpacity = useCallback(
    (layout: number[]) => {
      for (const { index, ref } of panels) {
        if (ref.current)
          ref.current.style.opacity = layout[index] <= 0.5 ? "0" : "1";
      }
    },
    [panels],
  );

  const animate = useCallback(
    (
      from: number[],
      to: number[],
      duration = WORKSPACE_PANEL_EXPAND_ANIMATION_MS,
    ) => {
      // Layout effects can request the same destination after a mode commit.
      // Preserve the running transition instead of restarting its timing.
      if (
        isAnimatingRef.current &&
        targetRef.current &&
        areWorkspaceLayoutsClose(targetRef.current, to)
      )
        return;
      stop();
      const group = groupRef.current;
      if (!group) return;
      if (areWorkspaceLayoutsClose(from, to)) {
        group.setLayout(to);
        applyOpacity(to);
        onComplete(to);
        return;
      }

      targetRef.current = [...to];
      onStart(from, to);
      isAnimatingRef.current = true;
      setIsAnimating(true);
      // Reveal opening content immediately; closing content remains until completion.
      for (const { index, ref } of panels) {
        if (!ref.current) continue;
        if (from[index] <= 0.5 && to[index] > 0.5)
          ref.current.style.opacity = "1";
      }

      // Preserve rendered-frame timing: editor setup must not skip visible motion.
      let previousFrame: number | null = null;
      let elapsed = 0;
      const tick = (now: number) => {
        if (previousFrame !== null)
          elapsed += Math.min(32, Math.max(0, now - previousFrame));
        previousFrame = now;
        const progress = Math.min(1, elapsed / duration);
        const eased = 1 - (1 - progress) ** 3;
        const layout = from.map(
          (value, index) => value + (to[index] - value) * eased,
        );
        group.setLayout(layout);
        onFrame?.(layout, progress);
        if (progress < 1) {
          frameRef.current = requestAnimationFrame(tick);
          return;
        }
        group.setLayout(to);
        applyOpacity(to);
        targetRef.current = null;
        onStop?.();
        isAnimatingRef.current = false;
        setIsAnimating(false);
        onComplete(to);
        frameRef.current = null;
      };
      frameRef.current = requestAnimationFrame(tick);
    },
    [
      stop,
      groupRef,
      applyOpacity,
      onComplete,
      onStart,
      onFrame,
      onStop,
      panels,
    ],
  );

  useEffect(() => stop, [stop]);
  return { animate, stop, applyOpacity, isAnimating, isAnimatingRef };
}
