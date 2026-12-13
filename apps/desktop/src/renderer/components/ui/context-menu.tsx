import { CheckIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";
import { ContextMenu as ContextMenuPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { getContextMenuCoordinator } from "@/lib/context-menu-coordinator";
import { Hint } from "@/components/ui/tooltip";

const ContextMenuOpenContext = React.createContext(false);

export const contextMenuContentClassName =
  "app-scrollbar popup-glass popup-motion z-50 max-h-(--radix-context-menu-content-available-height) min-w-[8rem] overflow-y-auto overflow-x-hidden rounded-md border border-[color:var(--popup-surface-border,var(--border))] bg-[var(--popup-surface-background,var(--popover))] p-1 text-popover-foreground shadow-[0_0_0_transparent,var(--popup-surface-shadow,var(--shadow-md))]";
export const contextMenuItemClassName =
  "data-[variant=destructive]:*:[svg]:!text-destructive relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[inset]:pl-8 data-[variant=destructive]:text-destructive data-[disabled]:opacity-50 data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0";

function ContextMenu({
  onOpenChange,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  const [open, setOpen] = React.useState(false);
  return (
    <ContextMenuOpenContext.Provider value={open}>
      <ContextMenuPrimitive.Root
        data-slot="context-menu"
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          onOpenChange?.(nextOpen);
        }}
        {...props}
      />
    </ContextMenuOpenContext.Provider>
  );
}

function ContextMenuTrigger({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  const open = React.useContext(ContextMenuOpenContext);
  return (
    <ContextMenuPrimitive.Trigger
      {...props}
      data-slot="context-menu-trigger"
      data-context-menu-open={open || undefined}
    />
  );
}

type MenuHost = Pick<
  React.ComponentProps<typeof ContextMenuPrimitive.Content>,
  "onEscapeKeyDown"
> & { portalContainer?: HTMLElement };
const ContextMenuHost = React.createContext<MenuHost>({});

function ContextMenuContent({
  portalContainer,
  className,
  onKeyDown,
  onKeyUp,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content> & {
  portalContainer?: HTMLElement;
}) {
  const open = React.useContext(ContextMenuOpenContext);
  const [content, setContent] = React.useState<HTMLDivElement | null>(null);
  const release = React.useRef<(() => void) | null>(null);
  React.useLayoutEffect(() => {
    if (!open || !content) return;
    const coordinator = getContextMenuCoordinator(
      portalContainer?.ownerDocument ?? document,
    );
    const menu = Symbol("context-menu");
    coordinator.acquire(menu, content);
    const cleanup = () => coordinator.release(menu);
    release.current = cleanup;
    return cleanup;
  }, [open, portalContainer, content]);
  const handleEscape: NonNullable<MenuHost["onEscapeKeyDown"]> = (event) => {
    // Restore background focusability before the caller restores focus.
    release.current?.();
    onEscapeKeyDown?.(event);
  };
  return (
    <ContextMenuHost.Provider
      value={{ portalContainer, onEscapeKeyDown: handleEscape }}
    >
      <ContextMenuPrimitive.Portal container={portalContainer}>
        <ContextMenuPrimitive.Content
          ref={setContent}
          data-slot="context-menu-content"
          collisionPadding={14}
          className={cn(contextMenuContentClassName, className)}
          {...props}
          onEscapeKeyDown={handleEscape}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            event.stopPropagation();
          }}
          onKeyUp={(event) => {
            onKeyUp?.(event);
            event.stopPropagation();
          }}
        />
      </ContextMenuPrimitive.Portal>
    </ContextMenuHost.Provider>
  );
}

function ContextMenuSub({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Sub>) {
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        contextMenuItemClassName,
        "data-[state=open]:bg-accent data-[state=open]:text-accent-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-4" />
    </ContextMenuPrimitive.SubTrigger>
  );
}

function ContextMenuSubContent({
  className,
  // Clear the parent menu’s 4px padding and 1px border, then leave a 4px gap.
  sideOffset = 9,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  const { portalContainer, onEscapeKeyDown } =
    React.useContext(ContextMenuHost);
  return (
    <ContextMenuPrimitive.Portal container={portalContainer}>
      <ContextMenuPrimitive.SubContent
        data-slot="context-menu-sub-content"
        sideOffset={sideOffset}
        collisionPadding={14}
        onEscapeKeyDown={onEscapeKeyDown}
        className={cn(contextMenuContentClassName, className)}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuItem({
  checked,
  className,
  inset,
  variant = "default",
  disabled,
  disabledReason,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  checked?: boolean;
  disabledReason?: string;
}) {
  const Item =
    checked === undefined
      ? ContextMenuPrimitive.Item
      : ContextMenuPrimitive.CheckboxItem;
  const item = (
    <Item
      checked={checked}
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      disabled={disabled || !!disabledReason}
      aria-description={disabledReason}
      className={cn(
        contextMenuItemClassName,
        checked !== undefined && "pr-8",
        className,
      )}
      {...props}
    >
      {checked === undefined ? (
        props.children
      ) : (
        <>
          {props.children}
          <ContextMenuPrimitive.ItemIndicator className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center">
            <CheckIcon className="size-4" />
          </ContextMenuPrimitive.ItemIndicator>
        </>
      )}
    </Item>
  );
  return disabledReason ? (
    <Hint content={disabledReason}>
      <div>{item}</div>
    </Hint>
  ) : (
    item
  );
}

/** Two-step menu action shared by file deletion and chat archiving. */
function ContextMenuConfirmItem({
  label,
  icon: Icon,
  tone = "destructive",
  disabled,
  disabledReason,
  onConfirm,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: "destructive" | "neutral";
  disabled?: boolean;
  disabledReason?: string;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = React.useState(false);
  const open = React.useContext(ContextMenuOpenContext);
  React.useEffect(() => {
    // Content remains mounted during its exit animation; reset on close too.
    if (!open || disabled || disabledReason) setConfirming(false);
  }, [open, disabled, disabledReason]);
  return (
    <ContextMenuItem
      variant={tone === "destructive" ? "destructive" : "default"}
      className="trash-context-menu-item"
      data-tone={tone}
      data-confirming={confirming}
      aria-label={confirming ? "Confirm" : label}
      textValue={confirming ? "Confirm" : label}
      disabled={disabled}
      disabledReason={disabledReason}
      onSelect={(event) => {
        if (!confirming) {
          event.preventDefault();
          setConfirming(true);
          return;
        }
        setConfirming(false);
        onConfirm();
      }}
    >
      <span className="trash-menu-label" aria-hidden="true">
        <Icon
          className={cn(
            "mr-2 size-4",
            tone === "destructive" && "text-current",
          )}
        />
        {label}
      </span>
      <span className="trash-menu-confirmation" aria-hidden="true">
        <Icon className="mr-2 size-4 text-current" />
        Confirm
      </span>
    </ContextMenuItem>
  );
}

function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuConfirmItem,
};
