import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { HomeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Shared project exit control, including the author workspace's exact sizing. */
export function ProjectHomeButton(props: ComponentProps<typeof Button>) {
  return (
    <Hint content="Close project">
      <Button
        variant="ghost"
        size="icon"
        className="size-6 [-webkit-app-region:no-drag]"
        aria-label="Close project"
        {...props}
      >
        <HomeIcon className="size-3.5" />
      </Button>
    </Hint>
  );
}

interface TrafficLightSafeHeaderProps {
  children?: ReactNode;
  trailing?: ReactNode;
  className?: string;
  trafficLightInset?: CSSProperties["width"];
}

export function TrafficLightSafeHeader({
  children,
  trailing,
  className,
  trafficLightInset,
}: TrafficLightSafeHeaderProps) {
  return (
    <div
      className={cn("relative flex h-10 shrink-0 items-center px-2", className)}
    >
      <div
        className="w-[var(--traffic-light-width)] shrink-0"
        style={
          trafficLightInset !== undefined
            ? { width: trafficLightInset }
            : undefined
        }
        aria-hidden="true"
      />
      {children}
      <div data-window-drag-region className="min-w-0 flex-1 self-stretch" />
      {trailing}
    </div>
  );
}
