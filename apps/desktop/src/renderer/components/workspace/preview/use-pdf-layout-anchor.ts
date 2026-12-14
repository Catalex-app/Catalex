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
    // CSS transitions can advance before ResizeObserver delivers the next
    // size. Panel drags can also change flex between frames. Share one guard
    // so a style notification and the next frame never align the same size.
    const panel = layoutAnimating && container.closest("[data-panel]");
    let previousWidth = -1;
    let previousHeight = -1;
    let frame = 0;
    let stableFrames = 0;
    const restore = () => {
      if (!preserving.current) return;
      const { width, height } = container.getBoundingClientRect();
      if (width === previousWidth && height === previousHeight) return;
      previousWidth = width;
      previousHeight = height;
      stableFrames = 0;
      control.current.restore();
    };
    const tick = () => {
      if (!preserving.current) return;
      stableFrames++;
      restore();
      if (!layoutAnimating && stableFrames >= 3) {
        preserving.current = false;
        setCaptured(false);
      } else frame = requestAnimationFrame(tick);
    };
    const observer = panel ? new MutationObserver(restore) : null;
    if (panel) observer?.observe(panel, { attributeFilter: ["style"] });
    tick();
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [containerRef, layoutAnimating, captured, scale, sizes, documentIdentity]);

  return { control: control.current, preserving: captured };
}
