import { memo, useEffect, useMemo, useState } from "react";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { OutlineItem } from "@/lib/document-outline";
import {
  CORE_SIDEBAR_SECTIONS,
  SidebarSectionHeader,
  CollapsibleSectionBody,
  SidebarSectionBody,
  SidebarRow,
  SidebarFittedMarker,
  SidebarTreeGuide,
  SIDEBAR_GUIDE_CHILD_TOP,
  SIDEBAR_GUIDE_BOTTOM,
} from "./sidebar-layout";

/** Shared Author outline presentation, independent of source headings/bookmarks. */
export const SidebarOutline = memo(function SidebarOutline({
  items,
  documentKey,
  markdown = false,
  currentLine,
  collapsed,
  onToggle,
  onNavigate,
  emptyState = "No sections found",
}: {
  items: (OutlineItem & { disabled?: boolean })[];
  documentKey: unknown;
  markdown?: boolean;
  currentLine: number | null;
  collapsed: boolean;
  onToggle: () => void;
  onNavigate: (line: number) => void;
  emptyState?: string;
}) {
  const [collapsedOutlineHeadings, setCollapsedOutlineHeadings] = useState<
    Set<string>
  >(new Set());
  useEffect(() => {
    setCollapsedOutlineHeadings(new Set());
  }, [documentKey]);
  const rows = useMemo(() => {
    const rows: Array<
      (typeof items)[number] & {
        hasChildren: boolean;
        isCollapsed: boolean;
        ancestorLevels: number[];
      }
    > = [];
    const ancestorLevels: number[] = [];
    let hiddenDescendantLevel: number | null = null;
    items.forEach((item, index) => {
      if (hiddenDescendantLevel !== null) {
        if (item.level > hiddenDescendantLevel) return;
        hiddenDescendantLevel = null;
      }

      const key = `${item.line}:${item.level}:${item.title}`;
      const hasChildren = (items[index + 1]?.level ?? 0) > item.level;
      const isCollapsed = hasChildren && collapsedOutlineHeadings.has(key);
      while (
        ancestorLevels.length &&
        ancestorLevels[ancestorLevels.length - 1] >= item.level
      ) {
        ancestorLevels.pop();
      }
      rows.push({
        ...item,
        hasChildren,
        isCollapsed,
        ancestorLevels: [...ancestorLevels],
      });
      if (hasChildren && !isCollapsed) ancestorLevels.push(item.level);
      if (isCollapsed) hiddenDescendantLevel = item.level;
    });
    return rows;
  }, [collapsedOutlineHeadings, items]);
  const baseLevel = markdown
    ? 1
    : Math.min(...items.map((item) => item.level), 2);
  const toggleHeading = (key: string) => {
    setCollapsedOutlineHeadings((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const visibleCurrentLine =
    [...rows]
      .reverse()
      .find((item) => currentLine !== null && item.line <= currentLine)?.line ??
    null;
  const { title: outlineTitle, Icon: OutlineIcon } =
    CORE_SIDEBAR_SECTIONS.outline;
  return (
    <>
      <SidebarSectionHeader
        section="outline"
        title={outlineTitle}
        icon={<OutlineIcon className="size-3.5" />}
        collapsed={collapsed}
        onToggle={onToggle}
      />
      <CollapsibleSectionBody expanded={!collapsed} className="min-h-0 flex-1">
        <div className="h-full min-h-0">
          <SidebarSectionBody className="app-scrollbar h-full overflow-y-auto">
            {items.length > 0 ? (
              rows.map((item, index) => {
                const key = `${item.line}:${item.level}:${item.title}`;
                const marker = markdown ? `H${item.level}` : item.number;
                const markerContent = (
                  <SidebarFittedMarker
                    text={marker}
                    width={markdown ? 16 : 20}
                  />
                );
                return (
                  <div
                    key={key}
                    className="relative"
                    style={{ paddingLeft: (item.level - baseLevel) * 16 + 4 }}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                    >
                      {item.ancestorLevels.map((level) => (
                        <SidebarTreeGuide
                          key={level}
                          data-outline-guide={level}
                          depth={level - baseLevel}
                          top={
                            rows[index - 1]?.level === level
                              ? SIDEBAR_GUIDE_CHILD_TOP
                              : 0
                          }
                          bottom={
                            (rows[index + 1]?.level ?? 0) <= level
                              ? SIDEBAR_GUIDE_BOTTOM
                              : 0
                          }
                        />
                      ))}
                      {item.hasChildren && !item.isCollapsed && (
                        <SidebarTreeGuide
                          data-outline-guide-start={item.level}
                          depth={item.level - baseLevel}
                          top="100%"
                          bottom={0}
                        />
                      )}
                    </span>
                    <SidebarRow
                      asChild
                      data-sidebar-selected={item.line === visibleCurrentLine}
                      className="gap-0 py-0 pr-0 hover:bg-transparent"
                      style={{ paddingLeft: 0 }}
                    >
                      <div>
                        <span className="flex w-6 shrink-0 items-center font-mono text-[10px] text-muted-foreground">
                          {item.hasChildren ? (
                            <Hint
                              content={`${marker} — ${item.isCollapsed ? "Expand" : "Collapse"} ${item.title}`}
                            >
                              <button
                                type="button"
                                className="flex h-5 w-6 items-center rounded transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[expanded=false]:bg-sidebar-accent aria-[expanded=false]:font-semibold aria-[expanded=false]:text-foreground"
                                style={{
                                  paddingInline: markdown ? 4 : 2,
                                }}
                                aria-label={`${item.isCollapsed ? "Expand" : "Collapse"} ${item.title}`}
                                aria-expanded={!item.isCollapsed}
                                data-outline-disclosure
                                onClick={() => toggleHeading(key)}
                              >
                                {markerContent}
                              </button>
                            </Hint>
                          ) : (
                            <Hint content={marker}>
                              <span
                                style={{
                                  paddingInline: markdown ? 4 : 2,
                                }}
                              >
                                {markerContent}
                              </span>
                            </Hint>
                          )}
                        </span>
                        <button
                          type="button"
                          disabled={item.disabled}
                          data-outline-level={item.level}
                          data-outline-line={item.line}
                          aria-current={
                            item.line === visibleCurrentLine
                              ? "location"
                              : undefined
                          }
                          className={cn(
                            "min-w-0 flex-1 truncate rounded-md py-1.5 pr-2 text-left text-sm transition-colors hover:bg-sidebar-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-45",
                            markdown ? "pl-2" : "ml-0.5 pl-1.5",
                            item.line === visibleCurrentLine &&
                              "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent",
                          )}
                          onClick={() => onNavigate(item.line)}
                        >
                          {item.title}
                        </button>
                      </div>
                    </SidebarRow>
                  </div>
                );
              })
            ) : (
              <div className="px-2 py-1 text-muted-foreground text-xs">
                {emptyState}
              </div>
            )}
          </SidebarSectionBody>
        </div>
      </CollapsibleSectionBody>
    </>
  );
});
