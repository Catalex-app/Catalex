import { CheckIcon, type LucideIcon } from "lucide-react";
import type { PropsWithChildren } from "react";
import { cn } from "@/lib/utils";

export function DialogSectionTitle({
  children,
  as: Tag = "div",
}: PropsWithChildren<{ as?: "div" | "h2" }>) {
  return (
    <Tag className="font-semibold text-foreground text-sm">{children}</Tag>
  );
}

export function DialogActions<T extends string>({
  actions,
  selected,
  titles,
  onSelect,
  announceSelection = false,
}: {
  actions: readonly {
    value: T;
    label?: string;
    icon: LucideIcon;
    disabled?: boolean;
    destructive?: boolean;
  }[];
  selected: T | null;
  titles?: Partial<Record<T, string | null>>;
  onSelect: (action: T) => void;
  announceSelection?: boolean;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted">
      {actions.map(
        ({ value, label = value, icon: Icon, disabled, destructive }) => {
          const checked = selected === value;
          const selectedDestructive = checked && destructive;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={announceSelection ? checked : undefined}
              disabled={disabled}
              title={titles?.[value] ?? undefined}
              onClick={() => onSelect(value)}
              className={cn(
                "flex w-full items-center justify-between border-sidebar-border border-b py-2 pr-3 pl-2 text-left text-sm transition-colors last:border-b-0 hover:bg-muted/35 disabled:pointer-events-none disabled:opacity-50",
                titles?.[value] && "disabled:pointer-events-auto",
                destructive && "text-foreground",
                selectedDestructive &&
                  "text-destructive focus:text-destructive",
              )}
            >
              <span className="inline-flex items-center gap-2">
                <Icon
                  className={cn(
                    "size-3.5 text-muted-foreground",
                    selectedDestructive && "text-destructive",
                  )}
                />
                <span>{label}</span>
              </span>
              {checked && <CheckIcon className="size-4 text-foreground" />}
            </button>
          );
        },
      )}
    </div>
  );
}
