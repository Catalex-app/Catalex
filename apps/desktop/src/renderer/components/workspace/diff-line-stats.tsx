import { cn } from "@/lib/utils";

interface DiffLineStatsProps {
  added?: number;
  deleted?: number;
  className?: string;
}

export function DiffLineStats({
  added = 0,
  deleted = 0,
  className,
}: DiffLineStatsProps) {
  if (added <= 0 && deleted <= 0) return null;

  // Matched OKLCH lightness (L 0.76, C 0.125, hues 145° and 22°) reduces
  // the apparent vertical offset between the signs on dark backgrounds.
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 tabular-nums",
        className,
      )}
    >
      {added > 0 && (
        <span className="text-emerald-600 dark:text-[#7cc67f]">+{added}</span>
      )}
      {deleted > 0 && (
        <span className="text-red-600 dark:text-[#f6908d]">−{deleted}</span>
      )}
    </span>
  );
}
