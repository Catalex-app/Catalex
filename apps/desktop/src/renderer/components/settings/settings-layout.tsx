import { ButtonGroup } from "@/components/ui/button-group";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SettingsRow({
  id,
  title,
  titleAction,
  children,
  contentClassName,
}: {
  id?: string;
  title: string;
  titleAction?: ReactNode;
  children: ReactNode;
  contentClassName?: string;
}) {
  return (
    <div
      data-settings-row-id={id}
      className="grid min-h-10 scroll-mt-4 gap-3 border-border/45 border-t py-2 first:border-t-0 sm:grid-cols-[max-content_minmax(0,1fr)] sm:items-center"
    >
      <div className="flex min-h-8 min-w-0 items-center gap-1.5">
        {title ? (
          <div className="whitespace-nowrap font-normal text-muted-foreground text-sm">
            {title}
          </div>
        ) : null}
        {titleAction}
      </div>
      <div
        className={cn(
          "flex min-h-8 min-w-0 items-center justify-end font-mono font-normal text-foreground text-sm",
          contentClassName,
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function SettingsGroup({
  title,
  titleAction,
  children,
}: {
  title?: string;
  titleAction?: ReactNode;
  children: ReactNode;
}) {
  const normalizedTitle = title?.trim();

  return (
    <div>
      {normalizedTitle ? (
        <div className="flex items-center justify-between border-border/45 border-b pt-3 pb-1 font-semibold text-foreground text-xs">
          <span>{normalizedTitle}</span>
          {titleAction}
        </div>
      ) : null}
      <div>{children}</div>
    </div>
  );
}

export const PROJECT_ROLE_TABS = [
  { value: "author", label: "Author" },
  { value: "reviewer", label: "Reviewer" },
] as const;

export function SettingsTabBar<T extends string>({
  id,
  panelId,
  label,
  value,
  options,
  onChange,
  wide,
}: {
  id: string;
  panelId: string;
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange: (next: T) => void;
  wide?: boolean;
}) {
  return (
    <ButtonGroup
      role="tablist"
      aria-label={label}
      className={cn(
        "flex h-8 w-fit items-center",
        wide ? "min-w-64" : "min-w-48",
      )}
    >
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          id={`${id}-tab-${option.value}`}
          aria-controls={panelId}
          aria-selected={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          className={cn(
            "flex h-6 flex-1 items-center justify-center whitespace-nowrap rounded-md font-medium text-xs transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring",
            wide ? "px-2" : "px-3",
            value === option.value
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
          )}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            const count = options.length;
            let next: number;
            switch (event.key) {
              case "Home":
                next = 0;
                break;
              case "End":
                next = count - 1;
                break;
              case "ArrowLeft":
                next = (index + count - 1) % count;
                break;
              case "ArrowRight":
                next = (index + 1) % count;
                break;
              default:
                return;
            }
            event.preventDefault();
            onChange(options[next].value);
            event.currentTarget.ownerDocument
              .getElementById(`${id}-tab-${options[next].value}`)
              ?.focus();
          }}
        >
          {option.label}
        </button>
      ))}
    </ButtonGroup>
  );
}
