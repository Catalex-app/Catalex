import type { ReactNode } from "react";
import { CheckIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Shared choice rows for dialogs, including Git commit and the project role. */
export function ActionSelector<T extends string>({
  value,
  onChange,
  options,
  disabled = false,
  label = "Action",
}: {
  value: T;
  onChange: (value: T) => void;
  options: {
    value: T;
    label: string;
    /** A few words after the label saying what the choice is for. */
    description?: string;
    icon: LucideIcon;
    destructive?: boolean;
    disabled?: boolean;
    accessory?: ReactNode;
    accessoryPosition?: "inline" | "below";
  }[];
  disabled?: boolean;
  /** Accessible name of the group. */
  label?: string;
}) {
  const aligned = options.some((option) => option.description);
  return (
    <div
      role="group"
      aria-label={label}
      className="overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted"
    >
      {options.map((option, index) => (
        <div
          key={option.value}
          className={cn(
            option.accessoryPosition === "below"
              ? "flex flex-col"
              : "flex items-center",
            index < options.length - 1 && "border-sidebar-border border-b",
          )}
        >
          <button
            type="button"
            disabled={disabled || option.disabled}
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex w-full items-center justify-between py-2 pr-3 pl-2 text-left text-sm transition-colors hover:bg-muted/35 disabled:opacity-50",
              option.destructive && "text-destructive",
            )}
          >
            <span className="inline-flex items-center gap-2">
              <option.icon
                className={cn(
                  "size-3.5",
                  !option.destructive && "text-muted-foreground",
                )}
              />
              {aligned ? (
                // Label and description sit on one text baseline. Every label
                // shares one cell, so the descriptions line up.
                <span className="inline-flex items-baseline gap-2">
                  <span className="inline-grid">
                    {options.map((other) => (
                      <span
                        key={other.value}
                        aria-hidden={other !== option || undefined}
                        className={cn(
                          "col-start-1 row-start-1",
                          other !== option && "invisible",
                        )}
                      >
                        {other.label}
                      </span>
                    ))}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {option.description}
                  </span>
                </span>
              ) : (
                <span>{option.label}</span>
              )}
            </span>
            {value === option.value &&
            (!option.accessory || option.accessoryPosition === "below") ? (
              <CheckIcon className="size-4 shrink-0" />
            ) : null}
          </button>
          {option.accessory}
          {value === option.value &&
            option.accessory &&
            option.accessoryPosition !== "below" && (
              <span
                aria-hidden="true"
                className={cn(
                  "shrink-0 pr-3",
                  option.destructive && "text-destructive",
                  (disabled || option.disabled) && "opacity-50",
                )}
              >
                <CheckIcon className="size-4" />
              </span>
            )}
        </div>
      ))}
    </div>
  );
}
