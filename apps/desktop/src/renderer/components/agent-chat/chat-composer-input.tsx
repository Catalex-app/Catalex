import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Shared prompt shelf: folded prompts float above Half's composer. */
export function ChatPromptShelf({
  expanded,
  full = false,
  children,
}: {
  expanded: boolean;
  full?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-prompt-shelf={expanded ? "expanded" : "folded"}
      aria-hidden={full && !expanded ? true : undefined}
      inert={full && !expanded}
      className={cn(
        "pointer-events-none relative z-10 mb-2 shrink-0 transition-[margin-top,opacity,visibility] duration-200 ease-out motion-reduce:transition-none [&>[data-prompt-suggestions]]:pointer-events-auto",
        expanded ? "mt-0" : "-mt-[38px]",
        full && !expanded && "invisible opacity-0",
      )}
    >
      {children}
    </div>
  );
}
