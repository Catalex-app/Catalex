import {
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleHelpIcon,
  GripVerticalIcon,
  LoaderCircleIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { guardInputKey } from "@/lib/keyboard-events";
import { cn } from "@/lib/utils";
import { SettingsSwitch } from "./settings-switch";

type SettingsInputProps = Omit<ComponentProps<"input">, "size"> & {
  mono?: boolean;
  startActions?: ReactNode;
  endActions?: ReactNode;
  containerClassName?: string;
  inputClassName?: string;
  inputRef?: Ref<HTMLInputElement>;
};

export function SettingsInput({
  mono = false,
  startActions,
  endActions,
  containerClassName,
  inputClassName,
  inputRef,
  className,
  onKeyDown,
  ...props
}: SettingsInputProps) {
  return (
    <div
      data-settings-input=""
      className={cn(
        "flex h-8 min-w-0 max-w-full items-center rounded-lg border border-input bg-background shadow-xs transition-[color,border-color,box-shadow] dark:bg-input/30",
        "focus-within:border-foreground has-[[aria-invalid=true]]:border-destructive",
        startActions && "pl-1",
        endActions && "pr-1",
        containerClassName,
        className,
      )}
    >
      {startActions && (
        <div className="flex shrink-0 items-center gap-0.5">{startActions}</div>
      )}
      <input
        ref={inputRef}
        className={cn(
          "h-full w-full min-w-0 flex-1 bg-transparent text-foreground text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
          mono ? "font-mono" : "font-sans",
          startActions ? "pl-1.5" : "pl-2.5",
          endActions ? "pr-1.5" : "pr-2.5",
          inputClassName,
        )}
        {...props}
        onKeyDown={(event) => guardInputKey(event, onKeyDown)}
      />
      {endActions && (
        <div className="flex shrink-0 items-center gap-0.5">{endActions}</div>
      )}
    </div>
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
}) {
  return (
    <div
      className={cn(
        "flex min-h-9 items-center gap-2 border-border/45 border-t py-1 first:border-t-0",
        fixed && "pl-7 text-muted-foreground",
        reorder?.target && "rounded-md bg-muted",
      )}
      onDragOver={(event) => {
        if (!reorder?.active) return;
        event.preventDefault();
        reorder.hover();
      }}
      onDrop={(event) => {
        if (!reorder?.active) return;
        event.preventDefault();
        reorder.drop();
      }}
    >
      {reorder && (
        <button
          type="button"
          draggable
          aria-label={`Move ${title}`}
          title="Drag or use ↑ and ↓"
          aria-keyshortcuts="ArrowUp ArrowDown"
          className="flex h-7 w-5 shrink-0 cursor-grab items-center rounded text-muted-foreground hover:text-foreground active:cursor-grabbing"
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", title);
            reorder.start();
          }}
          onDragEnd={reorder.end}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            reorder.move(reorder.index + (event.key === "ArrowUp" ? -1 : 1));
          }}
        >
          <GripVerticalIcon className="size-4" />
        </button>
      )}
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
    </div>
  );
}

export function SettingsEmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="py-3 text-center text-muted-foreground text-xs">{children}</p>
  );
}
