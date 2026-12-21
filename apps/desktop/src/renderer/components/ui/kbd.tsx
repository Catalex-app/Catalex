import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export type KbdVariant = "keycap" | "soft" | "on-color";
export type ShortcutKeyPart = string | { text: string; ariaLabel?: string };

// Hide the flex item as well as the keys so toolbar probes reclaim the gap.
export const hideShortcutKeysClassName =
  "[&_kbd]:hidden [&_[data-slot=shortcut-keys]]:hidden";

export function Kbd({
  variant = "keycap",
  className,
  ...props
}: ComponentProps<"kbd"> & { variant?: KbdVariant }) {
  return (
    <kbd
      {...props}
      data-slot="kbd"
      data-variant={variant}
      className={cn(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap text-center font-normal font-sans",
        variant === "keycap" && "shadow-xs",
        className,
      )}
    />
  );
}

export function ShortcutKeys({
  keys,
  variant = "soft",
  className,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  keys: readonly ShortcutKeyPart[];
  variant?: KbdVariant;
}) {
  if (keys.length === 0) return null;

  return (
    <span
      {...props}
      data-slot="shortcut-keys"
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap",
        variant === "keycap" ? "gap-1" : "gap-[2px]",
        className,
      )}
    >
      {keys.map((part, index) => (
        <Kbd
          key={index}
          variant={variant}
          aria-label={typeof part === "string" ? undefined : part.ariaLabel}
        >
          {typeof part === "string" ? part : part.text}
        </Kbd>
      ))}
    </span>
  );
}
