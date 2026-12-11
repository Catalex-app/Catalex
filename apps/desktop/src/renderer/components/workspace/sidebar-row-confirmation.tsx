import type { ReactNode } from "react";
import { CheckIcon, XIcon } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
export const SIDEBAR_CONFIRM_SHIFT = 100;
/** Shared sliding confirmation used by session archive and review point deletion. */
export function SidebarRowConfirmation({
  open,
  hidden,
  disabled,
  label,
  question,
  confirmLabel,
  cancelLabel,
  confirmTooltip = confirmLabel,
  cancelTooltip = cancelLabel,
  destructive = false,
  icon,
  onReveal,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  hidden?: boolean;
  disabled?: boolean;
  label: string;
  question: string;
  confirmLabel: string;
  cancelLabel: string;
  confirmTooltip?: string;
  cancelTooltip?: string;
  destructive?: boolean;
  icon: ReactNode;
  onReveal: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <Hint content={label}>
        <button
          type="button"
          disabled={disabled}
          className="absolute top-1/2 right-2 z-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-opacity duration-150 hover:bg-muted hover:text-foreground data-[hidden=true]:pointer-events-none data-[hidden=true]:opacity-0"
          data-hidden={open}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onReveal();
          }}
          aria-label={label}
          hidden={hidden}
        >
          {icon}
        </button>
      </Hint>
      <div
        inert={!open}
        aria-hidden={!open}
        className={cn(
          "absolute inset-y-0 right-0 z-10 w-[132px] overflow-hidden",
          open ? "pointer-events-auto" : "pointer-events-none",
        )}
        style={{
          transform: open
            ? "translateX(0)"
            : `translateX(${SIDEBAR_CONFIRM_SHIFT}px)`,
          transition: "transform 200ms",
        }}
      >
        <div
          className={cn(
            "absolute inset-y-0 right-0 flex w-[132px] items-center justify-end gap-2.5 px-2",
            open ? "border-l bg-muted/30" : "border-l-0 bg-transparent",
          )}
        >
          <span
            className={cn(
              "font-medium text-muted-foreground text-xs transition-opacity duration-150",
              open ? "opacity-100" : "opacity-0",
            )}
          >
            {question}
          </span>
          <div
            className={cn(
              "flex items-center gap-1 transition-opacity duration-150",
              open ? "opacity-100" : "opacity-0",
            )}
          >
            <Hint content={confirmTooltip}>
              <Button
                size="sm"
                disabled={disabled}
                className="h-6 w-6 p-0"
                variant={destructive ? "destructive" : "default"}
                aria-label={confirmLabel}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onConfirm();
                }}
              >
                <CheckIcon
                  className={cn(
                    "size-3.5 text-white",
                    !destructive && "dark:text-black",
                  )}
                />
              </Button>
            </Hint>
            <Hint content={cancelTooltip}>
              <Button
                size="sm"
                disabled={disabled}
                variant="outline"
                className="h-6 w-6 p-0"
                aria-label={cancelLabel}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onCancel();
                }}
              >
                <XIcon className="size-3.5" />
              </Button>
            </Hint>
          </div>
        </div>
      </div>
    </>
  );
}
