import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PageSize } from "@/lib/mupdf/types";
import {
  cancelNavigationScroll,
  isNavigationScrolling,
} from "@/lib/navigation-scroll";
import {
  alignPdfReadingAnchor,
  createPdfAnchorInterpolator,
  highlightPdfPosition,
  readPdfReadingAnchor,
  type PdfReadingAnchor,
  type PdfReadingAnchorControl,
} from "./pdf-reading-anchor";

/** Scroll synchronization and panel motion share this exact PDF reading point. */
export function usePdfLayoutAnchor(
  containerRef: RefObject<HTMLDivElement | null>,
  layoutAnimating: boolean,
  scale: number,
  sizes: PageSize[],
  documentIdentity: string | Uint8Array,
) {
  const interpolate = useMemo(
    () => createPdfAnchorInterpolator(sizes),
    [sizes],
  );
  const interpolateRef = useRef(interpolate);
  interpolateRef.current = interpolate;
  const anchor = useRef<PdfReadingAnchor | null>(null);
  const preserving = useRef(false);
  const [captured, setCaptured] = useState(false);
  const pending = useRef(false);
  const sizesRef = useRef(sizes);
  sizesRef.current = sizes;
  const control = useRef<PdfReadingAnchorControl>({
    read: () => {
      const container = containerRef.current;
      if (!preserving.current && !pending.current && container) {
        anchor.current =
          readPdfReadingAnchor(
            container,
            sizesRef.current,
            interpolateRef.current,
          ) ?? anchor.current;
      }
      return anchor.current;
    },
    get interpolate() {
      return interpolateRef.current;
    },
    align: (point, animate, live) => {
      const container = containerRef.current;
      if (animate === false && container && isNavigationScrolling(container))
        return;
      anchor.current = point;
      pending.current =
        !container ||
        !alignPdfReadingAnchor(
          container,
          sizesRef.current,
          point,
          animate,
          live ? interpolateRef.current : undefined,
        );
    },
    highlight: (point) => {
      const container = containerRef.current;
      if (container) highlightPdfPosition(container, sizesRef.current, point);
    },
    restore: () => {
      const container = containerRef.current;
      if (
        (preserving.current || pending.current) &&
        anchor.current &&
        container
      ) {
        pending.current = !alignPdfReadingAnchor(
          container,
          sizesRef.current,
          anchor.current,
        );
      }
    },
    preserving: () => preserving.current,
    beginLayout: () => {
      if (preserving.current) return;
      control.current.read();
      preserving.current = true;
      setCaptured(true);
    },
    releaseForScroll: () => {
      preserving.current = false;
      pending.current = false;
      setCaptured(false);
    },
  });

  useLayoutEffect(() => {
    if (containerRef.current) cancelNavigationScroll(containerRef.current);
    anchor.current = null;
    pending.current = false;
    preserving.current = false;
    setCaptured(false);
    return () => {
      if (containerRef.current) cancelNavigationScroll(containerRef.current);
    };
  }, [documentIdentity, containerRef]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!layoutAnimating && !preserving.current) {
      if (pending.current && anchor.current) {
        pending.current = !alignPdfReadingAnchor(
          container,
          sizes,
          anchor.current,
        );
      }
      return;
    }
    // Read the resting paper before switching its dimensions to container units.
    control.current.beginLayout();
    // PanelGroup can commit a new flex size between animation frames.
    // Correct that change in the same turn. The frame loop below follows
    // CSS transitions, which don't mutate the panel's inline style.
    const panel = layoutAnimating && container.closest("[data-panel]");
    const observer = panel
      ? new MutationObserver(control.current.restore)
      : null;
    if (panel) observer?.observe(panel, { attributeFilter: ["style"] });
    let frame = 0;
    let previousGeometry = "";
    let stableFrames = 0;
    const restore = () => {
      if (!preserving.current) return;
      const rect = anchor.current
        ? alignPdfReadingAnchor(container, sizes, anchor.current)
        : null;
      pending.current = anchor.current !== null && !rect;
      const geometry = `${container.clientWidth}:${container.clientHeight}:${rect?.width}:${rect?.height}:${scale}`;
      stableFrames = geometry === previousGeometry ? stableFrames + 1 : 0;
      previousGeometry = geometry;
      if (!layoutAnimating && stableFrames >= 3) {
        preserving.current = false;
        setCaptured(false);
      } else frame = requestAnimationFrame(restore);
    };
    restore();
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [containerRef, layoutAnimating, captured, scale, sizes, documentIdentity]);

  return { control: control.current, preserving: captured };
}
