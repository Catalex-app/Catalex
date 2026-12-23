import { guardInputKey } from "@/lib/keyboard-events";
import type * as React from "react";

import { cn } from "@/lib/utils";

type InputProps = React.ComponentProps<"input"> & {
  mono?: boolean;
  startActions?: React.ReactNode;
  endActions?: React.ReactNode;
  containerClassName?: string;
  inputClassName?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  "data-settings-input"?: string;
};

function Input({
  mono,
  startActions,
  endActions,
  containerClassName,
  inputClassName,
  inputRef,
  "data-settings-input": settingsInput,
  ref,
  className,
  type,
  onKeyDown,
  ...props
}: InputProps) {
  const grouped =
    startActions != null ||
    endActions != null ||
    containerClassName !== undefined;
  const input = (
    <input
      type={type}
      ref={inputRef ?? ref}
      data-slot={grouped ? undefined : "input"}
      className={cn(
        grouped
          ? [
              "h-full w-full min-w-0 flex-1 bg-transparent text-foreground text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
              mono ? "font-mono" : "font-sans",
              startActions ? "pl-1.5" : "pl-2.5",
              endActions ? "pr-1.5" : "pr-2.5",
            ]
          : [
              "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs outline-none transition-[color,border-color,box-shadow] selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:font-medium file:text-foreground file:text-sm placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
              "focus:border-foreground",
              "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
              mono && "font-mono",
            ],
        className,
        inputClassName,
      )}
      {...props}
      onKeyDown={(event) => guardInputKey(event, onKeyDown)}
    />
  );
  if (!grouped) return input;

  return (
    <div
      data-slot="input-group"
      data-settings-input={settingsInput}
      className={cn(
        "flex h-9 min-w-0 max-w-full items-center rounded-md border border-input bg-transparent shadow-xs transition-[color,border-color,box-shadow] focus-within:border-foreground has-[[aria-invalid=true]]:border-destructive dark:bg-input/30",
        startActions && "pl-1",
        endActions && "pr-1",
        containerClassName,
      )}
    >
      {startActions && (
        <div className="flex shrink-0 items-center gap-0.5">{startActions}</div>
      )}
      {input}
      {endActions && (
        <div className="flex shrink-0 items-center gap-0.5">{endActions}</div>
      )}
    </div>
  );
}

export { Input };
