import { Button } from "@/components/ui/button";
import { SettingsSwitch } from "@/components/settings/settings-switch";
import { Hint } from "@/components/ui/tooltip";
import { useCollapsedSidebarBody } from "@/hooks/use-collapsed-sidebar-body";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { Slot } from "radix-ui";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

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
    const primaryMinimum = 32 + 64;
    const deficit = Math.max(0, usedHeight + primaryMinimum - stackHeight);
    const flexibleHeight = Object.entries(baseHeights).reduce(
      (sum, [key, value]) =>
        key === primaryKey ? sum : sum + Math.max(0, value - 32),
      0,
    );
    if (deficit > 0 && flexibleHeight > 0) {
      const fraction = Math.min(1, deficit / flexibleHeight);
      for (const key of Object.keys(baseHeights)) {
        if (key !== primaryKey)
          baseHeights[key] -= Math.max(0, baseHeights[key] - 32) * fraction;
      }
    }
    const remainingUsedHeight = Object.entries(baseHeights).reduce(
      (sum, [key, value]) => (key === primaryKey ? sum : sum + value),
      0,
    );
    baseHeights[primaryKey] = Math.max(0, stackHeight - remainingUsedHeight);
  }

  return baseHeights;
}

export function useSidebarStackHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const stack = ref.current;
    if (!stack) return;
    const update = () => setHeight(stack.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stack);
    return () => observer.disconnect();
  }, []);
  return { ref, height };
}

/** Sized section shared by both workspace sidebars. */
export function SidebarSectionFrame({
  section,
  height,
  transitionDuration = "180ms",
  className,
  onResize,
  inert,
  children,
}: {
  section: string;
  height: number;
  transitionDuration?: string;
  className?: string;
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
        <Hint content={`Resize ${section}`}>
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
