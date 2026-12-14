import { Hint } from "@/components/ui/tooltip";
import { useRef, useState, type ReactNode } from "react";
import {
  MAX_PROJECT_SIDEBAR_WIDTH,
  MIN_PROJECT_SIDEBAR_WIDTH,
  useProjectStore,
} from "@/stores/project-store";
import { cn } from "@/lib/utils";

// The welcome sidebar is w-60 (240px). Keep manual resizing independent of
// this default so widening one project never changes another project's layout.
const DEFAULT_PROJECT_SIDEBAR_WIDTH = 240;
// The resize handle is 4px wide with a 4px margin on either side.
export const PROJECT_SIDEBAR_HANDLE_WIDTH = 12;
export const SIDEBAR_TOGGLE_ANIMATION_MS = 320;

export function ProjectSidebarPanel({
  projectRoot,
  collapsed,
  transitioning,
  maxWidth = MAX_PROJECT_SIDEBAR_WIDTH,
  onToggle,
  onSettled,
  side = "left",
  children,
}: {
  projectRoot: string | null;
  collapsed: boolean;
  transitioning: boolean;
  /** Largest width that keeps the neighbouring panes usable. */
  maxWidth?: number;
  onToggle?: () => void;
  onSettled?: () => void;
  side?: "left" | "right";
  children: ReactNode;
}) {
  const savedWidth = useProjectStore((state) =>
    projectRoot ? state.sidebarWidthsByProject[projectRoot] : undefined,
  );
  const saveWidth = useProjectStore((state) => state.setProjectSidebarWidth);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const drag = useRef<{
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const direction = side === "left" ? 1 : -1;
  const clamp = (value: number) =>
    Math.min(maxWidth, Math.max(MIN_PROJECT_SIDEBAR_WIDTH, value));
  const width = clamp(dragWidth ?? savedWidth ?? DEFAULT_PROJECT_SIDEBAR_WIDTH);
  const persist = (value: number | null) => {
    if (projectRoot) saveWidth(projectRoot, value);
  };

  const handle = (
    <Hint content="Double-click to reset sidebar width">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-controls="project-sidebar"
        aria-valuemin={MIN_PROJECT_SIDEBAR_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={Math.round(width)}
        tabIndex={collapsed ? -1 : 0}
        className={cn(
          "relative shrink-0 touch-none select-none bg-transparent transition-[width,margin] duration-[320ms] ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
          collapsed
            ? "pointer-events-none mx-0 w-0"
            : "mx-1 w-1 cursor-col-resize",
        )}
        onDoubleClick={() => persist(null)}
        onPointerDown={(event) => {
          if (event.button !== 0 || collapsed) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { startX: event.clientX, startWidth: width, width };
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          const next = clamp(
            drag.current.startWidth +
              direction * (event.clientX - drag.current.startX),
          );
          drag.current.width = next;
          setDragWidth(next);
        }}
        onPointerUp={(event) => {
          if (!drag.current) return;
          const next = clamp(drag.current.width);
          if (next !== clamp(drag.current.startWidth)) persist(next);
          drag.current = null;
          setDragWidth(null);
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          setDragWidth(null);
        }}
        onKeyDown={(event) => {
          let next: number;
          switch (event.key) {
            case "ArrowLeft":
              next = clamp(width - 10 * direction);
              break;
            case "ArrowRight":
              next = clamp(width + 10 * direction);
              break;
            case "Home":
              next = MIN_PROJECT_SIDEBAR_WIDTH;
              break;
            case "End":
              next = maxWidth;
              break;
            case "Enter":
              event.preventDefault();
              onToggle?.();
              return;
            default:
              return;
          }
          event.preventDefault();
          if (next !== width) persist(next);
        }}
      >
        <span className="absolute -inset-x-1 inset-y-0" />
      </div>
    </Hint>
  );

  return (
    <>
      {side === "right" ? handle : null}
      <div
        id="project-sidebar"
        data-project-sidebar
        data-sidebar-side={side}
        className={cn(
          // Clip the full-width child without reflowing its contents.
          "h-full shrink-0 overflow-hidden [&>.bg-background]:w-[var(--sidebar-content-width)]",
          collapsed && !transitioning && "invisible",
          transitioning &&
            "transition-[width] duration-[320ms] ease-out motion-reduce:transition-none",
        )}
        style={
          {
            width: collapsed ? 0 : width,
            "--sidebar-content-width": `${width}px`,
          } as React.CSSProperties
        }
        onTransitionEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.propertyName === "width"
          )
            onSettled?.();
        }}
        inert={collapsed}
      >
        {children}
      </div>
      {side === "left" ? handle : null}
    </>
  );
}
