import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";

const layout = "divide-y divide-border/60 [&>li]:flex [&>li]:gap-3 [&>li]:p-3";

export function DialogList({ className, children }: ComponentProps<"ol">) {
  return <ol className={cn(layout, className)}>{children}</ol>;
}
