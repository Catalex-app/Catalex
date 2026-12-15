import { CircleArrowUpIcon } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Button } from "@/components/ui/button";
import { SidebarRowIcon } from "@/components/workspace/sidebar-layout";
import { useUpdaterStore, type UpdateStatus } from "@/stores/updater-store";

export function formatTimeLeft(seconds: number, accessible = false) {
  if (seconds < 60)
    return accessible ? "less than a minute left" : "<1 min left";
  const minutes = Math.ceil(seconds / 60);
  return accessible
    ? `${minutes} minute${minutes === 1 ? "" : "s"} left`
    : `${minutes} min left`;
}

export function UpdateButton({
  status,
  className,
  onManual,
}: {
  status: UpdateStatus;
  className: string;
  onManual?: () => void;
}) {
  const { installUpdate, skipUpdate, openRelease } = useUpdaterStore();
  const downloading = status.state === "downloading";
  const ready = status.state === "ready";
  if (!downloading && !ready && status.state !== "available") return null;
  const seconds = downloading ? status.remainingSeconds : undefined;
  const label = downloading
    ? `Downloading update, ${status.percent}%${seconds === undefined ? "" : `, ${formatTimeLeft(seconds, true)}`}`
    : ready
      ? "Restart to update"
      : `Update available: Catalex ${status.version}`;
  const button = (
    <Button
      type="button"
      className={`@container/update h-7 min-w-0 justify-start gap-2 bg-[#d96b17] px-2 text-white text-xs hover:bg-[#c55d10] disabled:opacity-100 ${className}`}
      aria-label={label}
      disabled={downloading}
      onClick={
        status.state === "available" && status.mode === "manual" && onManual
          ? onManual
          : installUpdate
      }
    >
      <SidebarRowIcon>
        {downloading ? (
          <svg
            viewBox="0 0 16 16"
            className="size-4 -rotate-90"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="8" cy="8" r="6" opacity=".35" />
            <circle
              cx="8"
              cy="8"
              r="6"
              pathLength="100"
              strokeDasharray={`${status.percent} 100`}
            />
          </svg>
        ) : (
          <CircleArrowUpIcon className="size-4" />
        )}
      </SidebarRowIcon>
      <span className="min-w-0 flex-1 text-center">
        {downloading ? (
          <span className="tabular-nums">
            {status.percent}%
            {seconds !== undefined && (
              <span className="@[120px]/update:inline hidden">
                {" "}
                · {formatTimeLeft(seconds)}
              </span>
            )}
          </span>
        ) : (
          <span className="@max-[68px]/update:text-[10px] @max-[68px]/update:tracking-tight">
            {ready ? "Restart" : "Update"}
            <span className="@[120px]/update:inline hidden">
              {ready ? " to update" : " available"}
            </span>
          </span>
        )}
      </span>
    </Button>
  );
  if (status.state !== "available") return button;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={skipUpdate}>
          Skip this version
        </ContextMenuItem>
        <ContextMenuItem onSelect={openRelease}>View release</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
