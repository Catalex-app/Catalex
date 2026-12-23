import {
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleHelpIcon,
  GripVerticalIcon,
  LoaderCircleIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { SettingsSwitch } from "./settings-switch";

export function SettingsInput({
  className,
  containerClassName,
  ...props
}: Omit<ComponentProps<typeof Input>, "size">) {
  return (
    <Input
      {...props}
      data-settings-input=""
      containerClassName={cn(
        "h-8 rounded-lg bg-background",
        containerClassName,
        className,
      )}
    />
  );
}

export function SettingsInputAction({
  className,
  iconOnly,
  emphasis,
  ...props
}: ComponentProps<"button"> & { iconOnly?: boolean; emphasis?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-6 shrink-0 items-center justify-center rounded-sm font-medium text-xs transition-colors",
        "hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35",
        emphasis ? "text-foreground" : "text-muted-foreground",
        iconOnly ? "w-6 [&_svg]:size-3.5" : "px-1.5",
        className,
      )}
      {...props}
    />
  );
}

export function SettingsAction({
  className,
  variant = "outline",
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={cn("h-7 px-2 text-xs", className)}
      {...props}
    />
  );
}

export function SettingsUtility({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <SettingsAction
      variant="ghost"
      className={cn("text-muted-foreground hover:text-foreground", className)}
      {...props}
    />
  );
}

export function SettingsIconAction({
  title,
  className,
  ...props
}: ComponentProps<"button"> & { title: string }) {
  return (
    <Hint content={title}>
      <Button
        type="button"
        aria-label={title}
        variant="ghost"
        size="icon-xs"
        className={cn(
          "size-7 text-muted-foreground [&_svg]:size-3.5",
          className,
        )}
        {...props}
      />
    </Hint>
  );
}

export function SettingsHelpTip({
  label,
  content,
}: {
  label: string;
  content: ReactNode;
}) {
  return (
    <Hint content={content}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="size-6 text-muted-foreground"
        aria-label={label}
      >
        <CircleHelpIcon className="size-3.5" />
      </Button>
    </Hint>
  );
}

const statusDots = {
  good: "bg-emerald-500",
  warning: "bg-amber-500",
  error: "bg-destructive",
  muted: "bg-muted-foreground/60",
};

export function SettingsStatus({
  tone = "good",
  children,
}: {
  tone?: keyof typeof statusDots | "busy";
  children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 align-middle text-muted-foreground text-xs">
      {tone === "busy" ? (
        <LoaderCircleIcon
          aria-hidden="true"
          className="size-3.5 animate-spin"
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn("size-2 rounded-full", statusDots[tone])}
        />
      )}
      {children}
    </span>
  );
}

const noticeTones = {
  error: ["text-destructive", CircleAlertIcon, "border-destructive/30"],
  warning: [
    "text-amber-700 dark:text-amber-400",
    TriangleAlertIcon,
    "border-amber-500/40",
  ],
  success: [
    "text-emerald-700 dark:text-emerald-400",
    CheckCircle2Icon,
    "border-emerald-500/35",
  ],
} as const;

export function SettingsNotice({
  tone,
  children,
  action,
  callout = false,
}: {
  tone: keyof typeof noticeTones;
  children: ReactNode;
  action?: ReactNode;
  callout?: boolean;
}) {
  const [color, Icon, border] = noticeTones[tone];
  return (
    <div
      className={cn(
        "flex items-center gap-2 py-1.5 text-xs",
        callout && "my-2 rounded-lg border bg-background/50 px-2.5",
        callout && border,
      )}
    >
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", color)} />
      <span className={cn("flex-1", !callout && color)}>{children}</span>
      {action}
    </div>
  );
}

type SettingsListReorder = {
  disabled?: boolean;
  leave?: () => void;
  index: number;
  active: boolean;
  target: boolean;
  start: () => void;
  hover: () => void;
  end: () => void;
  drop: () => void;
  move: (to: number) => void;
};

export function SettingsListItem({
  title,
  icon: Icon,
  subtitle,
  meta,
  action,
  fixed,
  checked,
  onCheckedChange,
  switchLabel = title,
  switchDisabled,
  reorder,
  reorderPosition = "start",
}: {
  title: string;
  icon?: LucideIcon;
  subtitle?: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
  fixed?: boolean;
  checked?: boolean;
  onCheckedChange?: (next: boolean) => void;
  switchLabel?: string;
  switchDisabled?: boolean;
  reorder?: SettingsListReorder;
  reorderPosition?: "start" | "end";
}) {
  const grip = reorder && (
    <button
      type="button"
      draggable={!reorder.disabled}
      aria-disabled={reorder.disabled}
      aria-label={`Move ${title}`}
      title="Drag or use ↑ and ↓"
      aria-keyshortcuts="ArrowUp ArrowDown"
      className={cn(
        "flex h-7 w-5 shrink-0 items-center rounded text-muted-foreground",
        reorder.disabled
          ? "cursor-default opacity-45"
          : "cursor-grab hover:text-foreground active:cursor-grabbing",
      )}
      onDragStart={(event) => {
        if (reorder.disabled) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", title);
        reorder.start();
      }}
      onDragEnd={reorder.end}
      onKeyDown={(event) => {
        if (reorder.disabled) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        reorder.move(reorder.index + (event.key === "ArrowUp" ? -1 : 1));
      }}
    >
      <GripVerticalIcon className="size-4" />
    </button>
  );

  return (
    <div
      className={cn(
        "flex min-h-9 items-center gap-2 py-1",
        fixed && "text-muted-foreground",
        reorder?.target && "rounded-md bg-muted",
      )}
      onDragOver={(event) => {
        if (!reorder?.active || reorder.disabled) return;
        event.preventDefault();
        reorder.hover();
      }}
      onDragLeave={(event) => {
        if (!reorder?.active || reorder.disabled) return;
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          reorder.leave?.();
      }}
      onDrop={(event) => {
        if (!reorder?.active || reorder.disabled) return;
        event.preventDefault();
        reorder.drop();
      }}
    >
      {reorderPosition === "start" && grip}
      {Icon && <Icon className="size-4 shrink-0 text-muted-foreground" />}
      <div className={cn("wrap-anywhere min-w-0 flex-1", subtitle && "py-1")}>
        <div className="text-sm">{title}</div>
        {subtitle && (
          <div className="text-muted-foreground text-xs">{subtitle}</div>
        )}
      </div>
      {meta && <span className="text-muted-foreground text-xs">{meta}</span>}
      {action}
      {checked !== undefined && (
        <SettingsSwitch
          size="sm"
          label={switchLabel}
          checked={checked}
          disabled={switchDisabled || !onCheckedChange}
          onCheckedChange={(next) => onCheckedChange?.(next)}
        />
      )}
      {reorderPosition === "end" && grip}
    </div>
  );
}

export function SettingsEmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="py-3 text-center text-muted-foreground text-xs">{children}</p>
  );
}
