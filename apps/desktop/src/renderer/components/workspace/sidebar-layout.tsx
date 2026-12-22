import { Button } from "@/components/ui/button";
import { SettingsSwitch } from "@/components/settings/settings-switch";
import { Hint } from "@/components/ui/tooltip";
import { useCollapsedSidebarBody } from "@/hooks/use-collapsed-sidebar-body";
import {
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { Slot } from "radix-ui";
import {
  BotMessageSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  HistoryIcon,
  ListChecksIcon,
  ListIcon,
  MessageSquareTextIcon,
  type LucideIcon,
} from "lucide-react";
import type { ProjectRole } from "../../../project-role";
import { cn } from "@/lib/utils";

/** Single source of truth for built-in core sidebar section labels and icons. */
export const CORE_SIDEBAR_SECTIONS = {
  sessions: { title: "Sessions", Icon: HistoryIcon },
  review: { title: "Review", Icon: ListChecksIcon },
  files: { title: "Files", Icon: FolderIcon },
  outline: { title: "Outline", Icon: ListIcon },
  "system-prompts": { title: "System Prompts", Icon: BotMessageSquareIcon },
  "comment-visibility": { title: "Comments", Icon: MessageSquareTextIcon },
} as const satisfies Record<string, { title: string; Icon: LucideIcon }>;

export type CoreSidebarSectionKey = keyof typeof CORE_SIDEBAR_SECTIONS;

export const CORE_SIDEBAR_ORDER: Record<
  ProjectRole,
  readonly CoreSidebarSectionKey[]
> = {
  author: ["files", "outline", "system-prompts", "comment-visibility"],
  reviewer: ["review", "files", "outline", "comment-visibility"],
};

// 16px to the parent glyph plus 6px so a nested row's highlight clears the guide.
const SIDEBAR_TREE_INDENT = 22;
// Center a 1px guide under the midpoint of the parent's 16px icon slot.
const SIDEBAR_GUIDE_ICON_OFFSET = (16 - 1) / 2;
export const SIDEBAR_ROW_INSET = "px-[var(--sidebar-inset)]";
export const SIDEBAR_OVERLAY_ACTION_SPACE = "sidebar-overlay-action-space";

export function SidebarSectionBody({
  className,
  ...props
}: ComponentProps<"div">) {
  return <div data-sidebar-body className={cn("py-1", className)} {...props} />;
}

export function SidebarRow({
  asChild = false,
  depth = 0,
  className,
  style,
  type = "button",
  "aria-label": label,
  children,
  trailing,
  ...props
}: ComponentProps<"button"> & {
  asChild?: boolean;
  depth?: number;
  trailing?: ReactNode;
}) {
  // Keep the file-selection button and interactive status controls as siblings.
  const hasTrailing = trailing != null;
  const Comp = asChild || hasTrailing ? Slot.Root : "button";
  const indent = depth * SIDEBAR_TREE_INDENT;
  return (
    <Comp
      type={asChild || hasTrailing ? undefined : type}
      aria-label={hasTrailing ? undefined : label}
      data-sidebar-row
      className={cn(
        "flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md menu-open:bg-sidebar-accent/50 py-1 text-left text-sm transition-colors hover:bg-sidebar-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-45",
        SIDEBAR_ROW_INSET,
        className,
      )}
      style={{
        marginInlineStart: indent || undefined,
        width: indent ? `calc(100% - ${indent}px)` : undefined,
        ...style,
      }}
      {...props}
    >
      {hasTrailing ? (
        <div>
          <button
            type={type}
            aria-label={label}
            disabled={props.disabled}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            {children}
          </button>
          {trailing}
        </div>
      ) : (
        children
      )}
    </Comp>
  );
}

export function SidebarRowIcon({
  className,
  ...props
}: ComponentProps<"span">) {
  return (
    <span
      data-sidebar-row-icon
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarToggleRow({
  label,
  detail,
  Icon,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  detail?: string;
  Icon: ComponentType<{ className?: string }>;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <SidebarRow
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
    >
      <SidebarRowIcon className="text-foreground">
        <Icon className="size-4" />
      </SidebarRowIcon>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs">{label}</span>
        {detail && (
          <span className="block truncate text-[10px] text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
      <SettingsSwitch checked={checked} size="sm" indicatorOnly />
    </SidebarRow>
  );
}

export function SidebarSectionAction({
  icon: Icon,
  className,
  ...props
}: ComponentProps<"button"> & { icon: LucideIcon }) {
  return (
    <Button
      {...props}
      variant="ghost"
      size="icon"
      className={cn("sidebar-action size-5", className)}
    >
      <Icon className="size-3" />
    </Button>
  );
}

export type SidebarSectionIndicator = "active" | "inactive" | "warning";

export function SidebarSectionHeader({
  title,
  icon,
  collapsed,
  onToggle,
  actions,
  indicator,
  indicatorLabel,
  section,
  label,
  wideActions = false,
}: {
  title: string;
  icon: ReactNode;
  collapsed?: boolean;
  onToggle?: () => void;
  actions?: ReactNode;
  indicator?: SidebarSectionIndicator;
  indicatorLabel?: string;
  section?: string;
  label?: string;
  wideActions?: boolean;
}) {
  const content = (
    <>
      {onToggle && (
        <span className="absolute left-[var(--sidebar-inset)] flex size-4 items-center justify-center text-muted-foreground">
          {collapsed ? (
            <ChevronRightIcon className="size-3.5" />
          ) : (
            <ChevronDownIcon className="size-3.5" />
          )}
        </span>
      )}
      <span className="flex min-w-0 items-center justify-center gap-2">
        <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
          {icon}
        </span>
        <span className="truncate font-semibold text-xs">{title}</span>
      </span>
    </>
  );
  const needsWidePadding =
    wideActions || (Boolean(actions) && Boolean(indicator));
  const titleClass = cn(
    "relative flex h-full w-full min-w-0 items-center justify-center",
    needsWidePadding ? "px-13" : "px-8",
  );
  return (
    <div data-sidebar-header className="relative h-8 shrink-0">
      {onToggle ? (
        <button
          type="button"
          data-sidebar-toggle={section}
          aria-label={label ?? title}
          aria-expanded={!collapsed}
          onClick={onToggle}
          className={cn(
            titleClass,
            "rounded-md transition-colors hover:bg-sidebar-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset",
          )}
        >
          {content}
        </button>
      ) : (
        <div className={titleClass}>{content}</div>
      )}
      {(actions || indicator) && (
        <div
          data-sidebar-header-actions
          className="sidebar-overlay-action pointer-events-none absolute inset-y-0 flex items-center gap-0.5"
        >
          {actions ? (
            <div className="pointer-events-auto flex items-center gap-0.5">
              {actions}
            </div>
          ) : null}
          {indicator ? (
            indicatorLabel ? (
              <span
                data-sidebar-indicator={indicator}
                role="img"
                aria-label={indicatorLabel}
                className="flex size-5 shrink-0 items-center justify-center"
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full transition-colors",
                    indicator === "active"
                      ? "bg-emerald-600 dark:bg-emerald-400"
                      : indicator === "warning"
                        ? "bg-amber-500 dark:bg-amber-400"
                        : "bg-muted-foreground/30",
                  )}
                />
              </span>
            ) : (
              <span
                data-sidebar-indicator={indicator}
                aria-hidden="true"
                className="flex size-5 shrink-0 items-center justify-center"
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full transition-colors",
                    indicator === "active"
                      ? "bg-emerald-600 dark:bg-emerald-400"
                      : indicator === "warning"
                        ? "bg-amber-500 dark:bg-amber-400"
                        : "bg-muted-foreground/30",
                  )}
                />
              </span>
            )
          ) : null}
        </div>
      )}
    </div>
  );
}

// Measure untransformed text so every character fits without changing the control width.
export function SidebarFittedMarker({
  text,
  width = 16,
}: {
  text: string;
  width?: number;
}) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const container = containerRef.current;
    const label = textRef.current;
    if (!container || !label) return;
    const fit = () =>
      setScale(
        Math.min(1, container.clientWidth / Math.max(1, label.scrollWidth)),
      );
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    observer.observe(label);
    return () => observer.disconnect();
  }, [text, width]);
  return (
    <SidebarRowIcon ref={containerRef} style={{ width }}>
      <span
        ref={textRef}
        className={cn(
          "block shrink-0 whitespace-nowrap text-center",
          text.length > 2 ? "text-[8px]" : "text-[10px]",
        )}
        style={{ transform: `scaleX(${scale})` }}
      >
        {text}
      </span>
    </SidebarRowIcon>
  );
}

// Shared 32px rows: begin 4px into the first child and end 6px before its last edge.
export const SIDEBAR_GUIDE_CHILD_TOP = 4;
export const SIDEBAR_GUIDE_BOTTOM = 6;

export function SidebarTreeGuide({
  depth,
  top = 32 + SIDEBAR_GUIDE_CHILD_TOP,
  bottom = SIDEBAR_GUIDE_BOTTOM,
  style,
  ...props
}: ComponentProps<"span"> & {
  depth: number;
  top?: number | string;
  bottom?: number | string;
}) {
  const left = `calc(var(--sidebar-inset) + ${depth * SIDEBAR_TREE_INDENT + SIDEBAR_GUIDE_ICON_OFFSET}px)`;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute z-10 w-px bg-muted-foreground/25"
      style={{ left, top, bottom, ...style }}
      {...props}
    />
  );
}

export function CollapsibleSectionBody({
  expanded,
  className,
  children,
}: {
  expanded: boolean;
  className?: string;
  children: ReactNode;
}) {
  const bodyRef = useCollapsedSidebarBody(!expanded);
  return (
    <div
      ref={bodyRef}
      aria-hidden={!expanded}
      className={cn(
        "grid min-h-0 overflow-hidden transition-[grid-template-rows] ease-out",
        expanded ? "grid-rows-[1fr]" : "pointer-events-none grid-rows-[0fr]",
        className,
      )}
      style={{ transitionDuration: "180ms" }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

export const SIDEBAR_SECTION_HEADER_HEIGHT = 32;

const MIN_BOTTOM_SECTION_HEIGHT = 56;
const MAX_BOTTOM_SECTION_HEIGHT = 720;
const MIN_PRIMARY_SECTION_HEIGHT = 64;
export const SIDEBAR_SECTION_TRANSITION_MS = 180;

type BodyHeights = Record<string, number>;
type CollapsedSections = Record<string, boolean>;
type OptionalSection = { key: string; defaultBodyHeight: number };

function clampSectionHeight(
  height: number,
  max = MAX_BOTTOM_SECTION_HEIGHT,
  min = MIN_BOTTOM_SECTION_HEIGHT,
) {
  return Math.max(min, Math.min(max, height));
}

export function getDefaultOpenedSectionHeight(
  stackHeight: number,
  collapsedPanelCount: number,
) {
  return clampSectionHeight(
    (stackHeight - SIDEBAR_SECTION_HEADER_HEIGHT * collapsedPanelCount) / 2,
  );
}

// Sessions and Files share the stack but keep independent Outline toggles.
// A suppressed optional section keeps its state and its slot in the Files
// resize budget. An absent extension or Artisan's hidden prompts have no slot.
export function sidebarSections(
  optional: readonly OptionalSection[],
  sessions: boolean,
  artisan: boolean,
) {
  return [
    { key: "sessions", suppressed: !sessions, defaultBodyHeight: 0 },
    { key: "files", suppressed: false, defaultBodyHeight: 220 },
    { key: "outline", suppressed: false, defaultBodyHeight: 180 },
    ...(artisan
      ? []
      : [{ key: "system-prompts", suppressed: false, defaultBodyHeight: 72 }]),
    ...optional.map(({ key, defaultBodyHeight }) => ({
      key,
      defaultBodyHeight,
      suppressed: sessions,
    })),
  ].map((section) => ({
    ...section,
    collapseKey:
      section.key === "outline" && sessions ? "sessions-outline" : section.key,
  }));
}

type Sections = ReturnType<typeof sidebarSections>;

function isCollapsed(key: string, collapsed: CollapsedSections) {
  return collapsed[key] ?? !["sessions", "files", "outline"].includes(key);
}

function openSections(sections: Sections, collapsed: CollapsedSections) {
  return sections.filter(
    (section) =>
      !section.suppressed && !isCollapsed(section.collapseKey, collapsed),
  );
}

export function ensureOpenSection(
  sections: Sections,
  collapsed: CollapsedSections,
) {
  return openSections(sections, collapsed).length
    ? collapsed
    : { ...collapsed, files: false };
}

export function toggleSidebarSection(
  sections: Sections,
  previous: CollapsedSections,
  key: string,
) {
  const collapsed = ensureOpenSection(sections, previous);
  const section = sections.find((item) => item.key === key);
  if (!section || section.suppressed) return collapsed;
  const closed = isCollapsed(section.collapseKey, collapsed);
  const canCollapsePanel = openSections(sections, collapsed).length > 1;
  if (!closed && !canCollapsePanel) return collapsed;
  return { ...collapsed, [section.collapseKey]: !closed };
}

export function sidebarLayout(
  sections: Sections,
  collapsed: CollapsedSections,
  requested: BodyHeights,
  stackHeight: number,
) {
  const effective = ensureOpenSection(sections, collapsed);
  const open = openSections(sections, effective);
  const primary = open[0].key;
  const resizable = open.slice(1).map((section) => section.key);
  const bodies: BodyHeights = {};
  const base: BodyHeights = {};
  const closed: CollapsedSections = {};
  for (const section of sections) {
    const { key, defaultBodyHeight, suppressed, collapseKey } = section;
    bodies[key] = requested[key] ?? clampSectionHeight(defaultBodyHeight);
    closed[key] = isCollapsed(collapseKey, effective);
    base[key] = suppressed
      ? 0
      : sidebarSectionBaseHeight(closed[key], key === primary, bodies[key]);
  }

  // Files has its own 56–720px bounds below Sessions. Only the lower
  // panels participate in neighbor bounds and ordered trimming.
  const lower = sections.slice(2);
  const visible = sections.filter((section) => !section.suppressed);
  const available =
    stackHeight - visible.length * SIDEBAR_SECTION_HEADER_HEIGHT;
  const trimOrder = lower.filter((s) => resizable.includes(s.key));
  const budget = available - MIN_PRIMARY_SECTION_HEIGHT;
  function resize(key: string, height: number) {
    if (!stackHeight || key === "files") return clampSectionHeight(height);
    const neighbors = lower.reduce(
      (sum, s) =>
        s.key !== key && open.includes(s) ? sum + bodies[s.key] : sum,
      0,
    );
    return clampSectionHeight(
      height,
      (key === primary ? available : budget) - neighbors,
    );
  }
  function trim() {
    if (!stackHeight) return requested;
    let excess = trimOrder.reduce((sum, s) => sum + bodies[s.key], 0) - budget;
    let next = requested;
    for (const { key } of trimOrder) {
      if (excess <= 0) break;
      const cut = Math.min(excess, bodies[key] - MIN_BOTTOM_SECTION_HEIGHT);
      if (cut > 0) {
        if (next === requested) next = { ...requested };
        next[key] = bodies[key] - cut;
        excess -= cut;
      }
    }
    return next;
  }
  return {
    primary,
    resizable,
    bodies,
    closed,
    resize,
    trim,
    collapsedCount: visible.filter((s) => !open.includes(s)).length,
    heights: allocateSidebarSectionHeights(stackHeight, primary, base),
  };
}

type ResizeStart = React.PointerEvent<HTMLDivElement>;

function useSectionDrag(
  canResize: (key: string) => boolean,
  onMove: (key: string, height: number) => void,
  onResizingChange?: (active: boolean) => void,
) {
  const drag = useRef<{ key: string; stop: () => void } | null>(null);
  const move = useRef(onMove);
  useLayoutEffect(() => {
    move.current = onMove;
    if (drag.current && !canResize(drag.current.key)) drag.current.stop();
  });
  useLayoutEffect(() => () => drag.current?.stop(), []);

  return (key: string, height: number) => (event: ResizeStart) => {
    if (!canResize(key)) return;
    event.preventDefault();
    event.stopPropagation();
    drag.current?.stop();
    const { currentTarget: handle, pointerId, clientY } = event;
    const view = handle.ownerDocument.defaultView ?? window;
    const style = handle.ownerDocument.body.style;
    const { cursor, userSelect } = style;
    const pointerMove = (e: PointerEvent) => {
      if (e.pointerId === pointerId)
        move.current(key, height + clientY - e.clientY);
    };
    const stop = () => {
      view.removeEventListener("pointermove", pointerMove);
      view.removeEventListener("pointerup", pointerEnd);
      view.removeEventListener("pointercancel", pointerEnd);
      view.removeEventListener("blur", stop);
      handle.removeEventListener("lostpointercapture", pointerEnd);
      drag.current = null;
      style.cursor = cursor;
      style.userSelect = userSelect;
      onResizingChange?.(false);
      if (handle.hasPointerCapture?.(pointerId))
        handle.releasePointerCapture(pointerId);
    };
    const pointerEnd = (e: PointerEvent) => {
      if (e.pointerId === pointerId) stop();
    };
    handle.setPointerCapture?.(pointerId);
    drag.current = { key, stop };
    style.cursor = "row-resize";
    style.userSelect = "none";
    onResizingChange?.(true);
    view.addEventListener("pointermove", pointerMove);
    view.addEventListener("pointerup", pointerEnd);
    view.addEventListener("pointercancel", pointerEnd);
    view.addEventListener("blur", stop);
    handle.addEventListener("lostpointercapture", pointerEnd);
  };
}

// Reviewer uses individual panels with the same pointer lifecycle.
export function useBottomSectionResize(
  initialHeight: number,
  getBounds?: () => { min?: number; max?: number },
  onResizingChange?: (active: boolean) => void,
  canResize = true,
  allocatedHeight?: number,
) {
  const [height, setRawHeight] = useState(() =>
    clampSectionHeight(initialHeight),
  );
  function setHeight(value: number) {
    const bounds = getBounds?.();
    setRawHeight(clampSectionHeight(value, bounds?.max, bounds?.min));
  }
  const start = useSectionDrag(
    () => canResize,
    (_, value) => setHeight(value),
    onResizingChange,
  );
  return {
    height,
    setHeight,
    startResize: start(
      "panel",
      allocatedHeight === undefined
        ? height
        : Math.max(0, allocatedHeight - SIDEBAR_SECTION_HEADER_HEIGHT),
    ),
  };
}

export function useKeyedSidebarSections(
  optional: readonly OptionalSection[],
  sessions: boolean,
  artisan: boolean,
) {
  const { ref, height, comments } = useSidebarStackHeight();
  const sections = useMemo(
    () => sidebarSections(optional, sessions, artisan),
    [optional, sessions, artisan],
  );
  const [collapsed, setCollapsed] = useState<CollapsedSections>({});
  const [requested, setRequested] = useState<BodyHeights>({});
  const [isSectionResizing, setResizing] = useState(false);
  const initialized = useRef(false);
  const layout = useMemo(
    () => sidebarLayout(sections, collapsed, requested, height),
    [sections, collapsed, requested, height],
  );

  useLayoutEffect(() => {
    setCollapsed((previous) => ensureOpenSection(sections, previous));
  }, [sections]);

  // Give fixed controls two frames to settle before sizing Outline once.
  useEffect(() => {
    if (!height || initialized.current || isSectionResizing) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        initialized.current = true;
        const initial = getDefaultOpenedSectionHeight(
          height,
          layout.collapsedCount,
        );
        setRequested((previous) => ({
          ...previous,
          outline: layout.resize("outline", initial),
        }));
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [height, layout, isSectionResizing]);

  useEffect(() => {
    if (!isSectionResizing) {
      const trimmed = layout.trim();
      if (trimmed !== requested) setRequested(trimmed);
    }
  }, [layout, requested, isSectionResizing]);

  const start = useSectionDrag(
    (key) => layout.resizable.includes(key),
    (key, value) =>
      setRequested((previous) => ({
        ...previous,
        [key]: layout.resize(key, value),
      })),
    setResizing,
  );
  return {
    ref,
    comments,
    stackClassName: sidebarStackClassName(height, layout.heights),
    ...layout,
    transitionDuration: isSectionResizing
      ? "0ms"
      : `${SIDEBAR_SECTION_TRANSITION_MS}ms`,
    onResize: (key: string) =>
      layout.resizable.includes(key)
        ? start(key, layout.bodies[key])
        : undefined,
    toggle: (key: string) =>
      setCollapsed((previous) => toggleSidebarSection(sections, previous, key)),
  };
}

export function sidebarSectionBaseHeight(
  collapsed: boolean,
  primary: boolean,
  bodyHeight = 0,
) {
  if (collapsed) return SIDEBAR_SECTION_HEADER_HEIGHT;
  return primary ? 0 : bodyHeight + SIDEBAR_SECTION_HEADER_HEIGHT;
}

/** The first open section takes the space left by the lower sections. */
export function allocateSidebarSectionHeights(
  stackHeight: number,
  primaryKey: string | null,
  requestedHeights: Record<string, number>,
  allowStackScroll = true,
): Record<string, number> {
  const baseHeights = { ...requestedHeights };
  if (
    stackHeight > 0 &&
    primaryKey &&
    Object.prototype.hasOwnProperty.call(baseHeights, primaryKey)
  ) {
    const usedHeight = Object.entries(baseHeights).reduce(
      (sum, [key, value]) => (key === primaryKey ? sum : sum + value),
      0,
    );
    // Reserve room for the primary panel when fixed controls reduce the stack.
    const primaryMinimum =
      SIDEBAR_SECTION_HEADER_HEIGHT + MIN_PRIMARY_SECTION_HEIGHT;
    const deficit = Math.max(0, usedHeight + primaryMinimum - stackHeight);
    const flexibleHeight = Object.entries(baseHeights).reduce(
      (sum, [key, value]) =>
        key === primaryKey
          ? sum
          : sum + Math.max(0, value - SIDEBAR_SECTION_HEADER_HEIGHT),
      0,
    );
    if (deficit > 0 && flexibleHeight > 0) {
      const fraction = Math.min(1, deficit / flexibleHeight);
      for (const key of Object.keys(baseHeights)) {
        if (
          key === primaryKey ||
          baseHeights[key] <= SIDEBAR_SECTION_HEADER_HEIGHT
        )
          continue;
        // With many extensions even the headers may exceed the viewport.
        // Leave one 28px row per open panel and let the stack scroll.
        const body = baseHeights[key] - SIDEBAR_SECTION_HEADER_HEIGHT;
        baseHeights[key] =
          SIDEBAR_SECTION_HEADER_HEIGHT +
          Math.max(allowStackScroll ? 28 : 0, body * (1 - fraction));
      }
    }
    const remainingUsedHeight = Object.entries(baseHeights).reduce(
      (sum, [key, value]) => (key === primaryKey ? sum : sum + value),
      0,
    );
    baseHeights[primaryKey] = Math.max(
      allowStackScroll ? primaryMinimum : 0,
      stackHeight - remainingUsedHeight,
    );
  }

  return baseHeights;
}

// Use the targets so a transition alone never flashes a scrollbar.
export function sidebarStackClassName(height: number, heights: BodyHeights) {
  const total = Object.values(heights).reduce((sum, value) => sum + value, 0);
  return cn(
    "flex min-h-0 flex-1 flex-col",
    height > 0 && total > height + 0.5
      ? "app-scrollbar overflow-y-auto overflow-x-hidden"
      : "overflow-hidden",
  );
}

function useMeasuredHeight() {
  const [height, setHeight] = useState(0);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, height };
}

// Reserve the final natural height once. Measuring an animating frame would
// restart the other panels' transitions on every frame.
export function useSidebarStackHeight(hasComments = true) {
  const stack = useMeasuredHeight();
  const body = useMeasuredHeight();
  const [collapsed, setCollapsed] = useState(true);
  const commentsHeight = hasComments
    ? SIDEBAR_SECTION_HEADER_HEIGHT + 1 + (collapsed ? 0 : body.height)
    : 0;
  return {
    ref: stack.ref,
    height: Math.max(0, stack.height - commentsHeight),
    comments: {
      bodyRef: body.ref,
      height: commentsHeight,
      collapsed,
      onToggle: () => setCollapsed((value) => !value),
    },
  };
}

/** Sized section shared by both workspace sidebars. */
export function SidebarSectionFrame({
  section,
  height,
  transitionDuration = "180ms",
  className,
  onResize,
  resizeLabel = section,
  inert,
  children,
}: {
  section: string;
  height: number;
  transitionDuration?: string;
  className?: string;
  resizeLabel?: string;
  onResize?: ComponentProps<"div">["onPointerDown"];
  inert?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-sidebar-section={section}
      inert={inert}
      className={cn(
        "relative flex min-h-0 shrink-0 flex-col transition-[height] ease-out",
        className,
      )}
      style={{ height, transitionDuration }}
    >
      {onResize && (
        <Hint content={`Resize ${resizeLabel}`}>
          <div
            className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
            onPointerDown={onResize}
          />
        </Hint>
      )}
      {children}
    </div>
  );
}
