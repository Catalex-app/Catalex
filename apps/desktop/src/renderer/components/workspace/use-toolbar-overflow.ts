import { useSidebarMotion } from "./sidebar-motion";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
} from "react";

type ToolbarLayout = { level: number; extraInOverflow: boolean };
type ReadWidths = (
  probeWidth: (index: number) => number,
) => { available: number; required: (level: number) => number } | undefined;

export const toolbarProbesClassName =
  "pointer-events-none absolute -z-10 h-0 overflow-hidden opacity-0";

export function useToolbarOverflow({
  setLayout,
  lastLevel,
  readWidths,
  resizeTargets,
  animating = false,
  extraWidth = 0,
}: {
  setLayout: Dispatch<SetStateAction<ToolbarLayout>>;
  lastLevel: number;
  readWidths: ReadWidths;
  resizeTargets: (probes: HTMLDivElement | null) => (Element | null)[];
  animating?: boolean;
  extraWidth?: number;
}) {
  const sidebarMoving = useSidebarMotion();
  const probesRef = useRef<HTMLDivElement>(null);
  const scheduleMeasure = useCallback(() => {
    const frame = requestAnimationFrame(() => {
      if (sidebarMoving) return;
      const widths = readWidths(
        (index) => probesRef.current?.children.item(index)?.scrollWidth ?? 0,
      );
      if (!widths) return;
      setLayout((previous) => {
        let next = { level: lastLevel, extraInOverflow: !!extraWidth };
        for (let level = 0; level <= lastLevel; level++) {
          if (level < previous.level && animating) continue;
          const expanding = level < previous.level || previous.extraInOverflow;
          if (
            widths.required(level) + extraWidth + (expanding ? 16 : 0) >
            widths.available
          )
            continue;
          next = { level, extraInOverflow: false };
          break;
        }
        return previous.level === next.level &&
          previous.extraInOverflow === next.extraInOverflow
          ? previous
          : next;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [readWidths, setLayout, lastLevel, animating, extraWidth, sidebarMoving]);

  useEffect(() => {
    if (sidebarMoving) return;
    const targets = resizeTargets(probesRef.current).filter(
      (target) => target !== null,
    );
    if (targets.length === 0 || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(scheduleMeasure);
    for (const target of targets) observer.observe(target);
    return () => observer.disconnect();
  }, [resizeTargets, scheduleMeasure, sidebarMoving]);

  return { probesRef, scheduleMeasure };
}
