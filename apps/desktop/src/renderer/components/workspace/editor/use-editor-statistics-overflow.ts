import { useLayoutEffect, useRef, useState } from "react";
import { documentBarFindControlWidth } from "../document-navigation-styles";
import { useWorkspacePanelMotion } from "../workspace-panel";

/** Keep counts inline until even the compact formatting menu needs their space. */
export function useEditorStatisticsOverflow(
  showFind = false,
  commandWidth = 0,
) {
  const headerRef = useRef<HTMLDivElement>(null);
  const statisticsRef = useRef<HTMLDivElement>(null);
  const otherControlsRef = useRef<HTMLDivElement>(null);
  const leadingRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [findInOverflow, setFindInOverflow] = useState(false);
  const [leadingInOverflow, setLeadingInOverflow] = useState(false);
  const [otherControlsVisible, setOtherControlsVisible] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const animating = useWorkspacePanelMotion()?.animating ?? false;

  useLayoutEffect(() => {
    const header = headerRef.current;
    const statistics = statisticsRef.current;
    const other = otherControlsRef.current;
    const leading = leadingRef.current;
    if (!header || !other) return;
    const typeLabel = header.querySelector<HTMLElement>(
      "[data-editor-type-label] > span",
    );
    const measure = () => {
      const style = getComputedStyle(header);
      const formatting = header.querySelector<HTMLElement>(
        "[data-formatting-collapsed]",
      );
      const minimumFormattingWidth = formatting
        ? Number.parseFloat(getComputedStyle(formatting).minWidth)
        : (header.querySelector<HTMLElement>("[data-header-command]")
            ?.offsetWidth ?? Math.min(120, typeLabel?.offsetWidth ?? 44));
      const gestureWidth =
        header.querySelector<HTMLElement>("[data-panel-header-space]")
          ?.offsetWidth ?? 56;
      // Measure the counts even when hidden. Reserve the menu and separator so
      // removing the counts never immediately makes them fit again.
      const requiredWithLeading =
        Math.max(minimumFormattingWidth, commandWidth) +
        gestureWidth +
        other.offsetWidth +
        (leading?.offsetWidth ?? 0) +
        41 +
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight) +
        2 * (Number.parseFloat(style.columnGap) || 0);
      const requiredWithFind =
        requiredWithLeading + (showFind ? documentBarFindControlWidth : 0);
      setLeadingInOverflow((previous) => {
        if (!leading) return false;
        if (previous && (actionsOpen || animating)) return true;
        return header.clientWidth < requiredWithLeading + (previous ? 16 : 0);
      });
      setFindInOverflow((previous) => {
        if (!showFind) return false;
        if (previous && (actionsOpen || animating)) return true;
        return header.clientWidth < requiredWithFind + (previous ? 16 : 0);
      });
      setOtherControlsVisible(other.offsetWidth > 0);
      setOverflow((previous) => {
        if (!statistics) return false;
        if (previous && (actionsOpen || animating)) return true;
        return (
          header.clientWidth <
          requiredWithFind + statistics.offsetWidth + (previous ? 16 : 0)
        );
      });
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    for (const element of [header, statistics, other, typeLabel, leading])
      if (element) observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [actionsOpen, animating, showFind, commandWidth]);

  return {
    headerRef,
    statisticsRef,
    otherControlsRef,
    leadingRef,
    leadingInOverflow,
    overflow,
    findInOverflow,
    otherControlsVisible,
    setActionsOpen,
  };
}
