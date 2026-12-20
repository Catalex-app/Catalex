import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  LibraryIcon,
  LoaderIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { CheckboxIndicator } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ZoteroLibrary, ZoteroProjectScope } from "@/lib/zotero-api";
import {
  ALL_ZOTERO_SCOPE_LABEL,
  buildZoteroCollectionTree,
  clearTagScope,
  filterZoteroCollectionTree,
  getCollectionCheckState,
  getLibraryCheckState,
  getSelectAllCheckState,
  toggleCollectionScope,
  toggleLibraryScope,
  toggleSelectAllScope,
  toggleTagScope,
  zoteroCollectionSelectionKey,
  type ZoteroCheckState,
  type ZoteroCollectionTreeNode,
} from "@/lib/zotero-scope";
import { useZoteroStore } from "@/stores/zotero-store";
import { SidebarTreeGuide } from "./sidebar-layout";

export const ZOTERO_DIALOG_SEARCH_INPUT_CLASS =
  "h-8 rounded-lg border-border/70 bg-muted/40 pr-7 pl-8 text-xs shadow-none focus:border-border focus-visible:border-ring/70 focus-visible:ring-2 focus-visible:ring-ring/25 md:text-xs dark:bg-muted/60";

export const ZOTERO_STAGE_CARD_BASE_CLASS =
  "flex h-full shrink-0 flex-col overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted/30";

// Both views share the same Papers width and a 12px gap.
export const ZOTERO_STAGE_WIDE_CARD_CLASS = "w-[calc((100%-12px)*0.58)]";
export const ZOTERO_STAGE_NARROW_CARD_CLASS = "w-[calc((100%-12px)*0.42)]";

export const ZOTERO_SELECT_ALL_ROW_CLASS =
  "flex h-9 w-full shrink-0 items-center gap-2 border-border/60 border-b px-3 py-2 text-left text-xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50";

const DEFAULT_ALL_SCOPE: ZoteroProjectScope = {
  mode: "all",
  libraries: [],
  collections: [],
  tags: [],
};

const TREE_INDENT_PX = 22;

function libraryExpandKey(libraryId: string): string {
  return `library::${libraryId}`;
}

function collectionExpandKey(libraryId: string, key: string): string {
  return `collection::${zoteroCollectionSelectionKey(libraryId, key)}`;
}

function checkStateToAria(state: ZoteroCheckState): boolean | "mixed" {
  if (state === "checked") return true;
  if (state === "mixed") return "mixed";
  return false;
}

function collectDefaultExpandedKeys(
  libraries: readonly ZoteroLibrary[],
  treesByLibrary: ReadonlyMap<string, ZoteroCollectionTreeNode[]>,
): Set<string> {
  const expanded = new Set<string>();
  for (const lib of libraries) {
    expanded.add(libraryExpandKey(lib.id));
  }
  for (const [libraryId, roots] of treesByLibrary) {
    expanded.add(libraryExpandKey(libraryId));
    const walk = (
      nodes: readonly ZoteroCollectionTreeNode[],
      collectionDepth: number,
    ) => {
      for (const node of nodes) {
        if (node.children.length > 0 && collectionDepth < 2) {
          expanded.add(collectionExpandKey(libraryId, node.collection.key));
          walk(node.children, collectionDepth + 1);
        }
      }
    };
    walk(roots, 0);
  }
  return expanded;
}

export function ZoteroScopeCard({ inactive }: { inactive: boolean }) {
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const libraries = useZoteroStore((s) => s.libraries);
  const collections = useZoteroStore((s) => s.collections);
  const tags = useZoteroStore((s) => s.tags);
  const isLoadingBrowse = useZoteroStore((s) => s.isLoadingBrowse);
  const updateProjectScope = useZoteroStore((s) => s.updateProjectScope);

  const scope = projectConfig?.scope ?? DEFAULT_ALL_SCOPE;
  const [filterQuery, setFilterQuery] = useState("");
  const filterInputRef = useRef<HTMLInputElement>(null);

  const treesByLibrary = useMemo(
    () => buildZoteroCollectionTree(collections),
    [collections],
  );

  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() =>
    collectDefaultExpandedKeys(libraries, treesByLibrary),
  );
  const seededDefaultKeysRef = useRef<Set<string>>(
    collectDefaultExpandedKeys(libraries, treesByLibrary),
  );

  // Seed newly loaded libraries and top-2 collection levels without disturbing manual collapses.
  useEffect(() => {
    const defaults = collectDefaultExpandedKeys(libraries, treesByLibrary);
    const newlyDiscovered: string[] = [];
    for (const key of defaults) {
      if (!seededDefaultKeysRef.current.has(key)) {
        seededDefaultKeysRef.current.add(key);
        newlyDiscovered.push(key);
      }
    }
    if (newlyDiscovered.length === 0) return;
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      for (const key of newlyDiscovered) next.add(key);
      return next;
    });
  }, [libraries, treesByLibrary]);

  const applyScopeToggle = useCallback(
    (
      computeNext: (
        prev: ZoteroProjectScope,
        latestLibraries: readonly ZoteroLibrary[],
        latestTrees: ReadonlyMap<string, ZoteroCollectionTreeNode[]>,
      ) => ZoteroProjectScope,
    ) => {
      // Read latest optimistic state directly from the store so rapid same-tick
      // toggles compose cleanly without stale closure overwrites.
      const latest = useZoteroStore.getState();
      const current = latest.projectConfig?.scope ?? DEFAULT_ALL_SCOPE;
      const latestTrees = buildZoteroCollectionTree(latest.collections);
      const next = computeNext(current, latest.libraries, latestTrees);
      void updateProjectScope(next);
    },
    [updateProjectScope],
  );

  const handleToggleSelectAll = useCallback(() => {
    applyScopeToggle((prev) => toggleSelectAllScope(prev));
  }, [applyScopeToggle]);

  const handleToggleLibrary = useCallback(
    (libraryId: string) => {
      applyScopeToggle((prev, latestLibraries) =>
        toggleLibraryScope(prev, libraryId, latestLibraries),
      );
    },
    [applyScopeToggle],
  );

  const handleToggleCollection = useCallback(
    (libraryId: string, key: string) => {
      applyScopeToggle((prev, latestLibraries, latestTrees) =>
        toggleCollectionScope(
          prev,
          libraryId,
          key,
          latestLibraries,
          latestTrees,
        ),
      );
    },
    [applyScopeToggle],
  );

  const handleToggleTag = useCallback(
    (tag: string) => {
      applyScopeToggle((prev, latestLibraries) =>
        toggleTagScope(prev, tag, latestLibraries),
      );
    },
    [applyScopeToggle],
  );

  const handleClearTags = useCallback(() => {
    applyScopeToggle((prev, latestLibraries) =>
      clearTagScope(prev, latestLibraries),
    );
  }, [applyScopeToggle]);

  const toggleExpanded = useCallback((expandKey: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(expandKey)) next.delete(expandKey);
      else next.add(expandKey);
      return next;
    });
  }, []);

  const normalizedQuery = filterQuery.trim().toLowerCase();

  const filteredLibraryEntries = useMemo(() => {
    const orderedLibraries: ZoteroLibrary[] = [...libraries];
    const seen = new Set(libraries.map((lib) => lib.id));
    for (const libraryId of treesByLibrary.keys()) {
      if (!seen.has(libraryId)) {
        seen.add(libraryId);
        orderedLibraries.push({
          id: libraryId,
          kind: libraryId.startsWith("group:") ? "group" : "user",
          name: libraryId === "user" ? "My Library" : libraryId,
          groupId: null,
        });
      }
    }

    const entries: {
      library: ZoteroLibrary;
      roots: ZoteroCollectionTreeNode[];
    }[] = [];

    for (const library of orderedLibraries) {
      const allRoots = treesByLibrary.get(library.id) ?? [];
      if (!normalizedQuery) {
        entries.push({ library, roots: allRoots });
        continue;
      }
      const libMatches = library.name.toLowerCase().includes(normalizedQuery);
      const filteredRoots = libMatches
        ? allRoots
        : filterZoteroCollectionTree(allRoots, filterQuery);
      if (libMatches || filteredRoots.length > 0) {
        entries.push({ library, roots: filteredRoots });
      }
    }

    return entries;
  }, [libraries, treesByLibrary, normalizedQuery, filterQuery]);

  const uniqueTags = useMemo(() => {
    const byName = new Map<string, number | null>();
    for (const entry of tags) {
      const prev = byName.get(entry.tag);
      if (prev === undefined) {
        byName.set(entry.tag, entry.itemCount);
      } else if (prev !== null && entry.itemCount !== null) {
        byName.set(entry.tag, prev + entry.itemCount);
      }
    }
    return Array.from(byName.entries())
      .map(([tag, itemCount]) => ({ tag, itemCount }))
      .sort((a, b) =>
        a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" }),
      );
  }, [tags]);

  const filteredTags = useMemo(() => {
    if (!normalizedQuery) return uniqueTags;
    return uniqueTags.filter((entry) =>
      entry.tag.toLowerCase().includes(normalizedQuery),
    );
  }, [uniqueTags, normalizedQuery]);

  const selectedTagSet = useMemo(
    () => (scope.mode === "all" ? new Set<string>() : new Set(scope.tags)),
    [scope.mode, scope.tags],
  );
  const totalTags = uniqueTags.length;
  const isEmptyCustomScope =
    scope.mode === "custom" &&
    scope.libraries.length === 0 &&
    scope.collections.length === 0 &&
    scope.tags.length === 0;
  const activeTagCount =
    selectedTagSet.size > 0
      ? selectedTagSet.size
      : isEmptyCustomScope
        ? 0
        : totalTags;

  const selectAllState = getSelectAllCheckState(scope);
  const hasSelectorMatches =
    filteredLibraryEntries.length > 0 || filteredTags.length > 0;

  return (
    <section
      data-zotero-card="scope"
      aria-label="Scope selectors"
      inert={inactive}
      aria-hidden={inactive || undefined}
      className={cn(ZOTERO_STAGE_CARD_BASE_CLASS, ZOTERO_STAGE_WIDE_CARD_CLASS)}
    >
      {/* Card Header: Filter Input */}
      <div className="shrink-0 border-border/60 border-b p-2">
        <div className="relative min-w-0">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={filterInputRef}
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter libraries, collections, or tags…"
            aria-label="Filter libraries, collections, or tags"
            className={ZOTERO_DIALOG_SEARCH_INPUT_CLASS}
          />
          {filterQuery ? (
            <button
              type="button"
              aria-label="Clear scope filter"
              onClick={() => {
                setFilterQuery("");
                filterInputRef.current?.focus({ preventScroll: true });
              }}
              className="absolute top-1/2 right-2 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Fixed Top Select All Row */}
      <button
        type="button"
        role="checkbox"
        aria-checked={checkStateToAria(selectAllState)}
        onClick={handleToggleSelectAll}
        className={ZOTERO_SELECT_ALL_ROW_CLASS}
      >
        <CheckboxIndicator
          checked={selectAllState === "checked"}
          mixed={selectAllState === "mixed"}
        />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          Select All
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {ALL_ZOTERO_SCOPE_LABEL}
        </span>
      </button>

      {/* Scrollable Unified Tree + Tags */}
      <div className="app-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto px-1.5 py-2">
        {isLoadingBrowse &&
        libraries.length === 0 &&
        collections.length === 0 &&
        uniqueTags.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-xs">
            <LoaderIcon className="size-3.5 animate-spin" />
            <span>Loading Zotero…</span>
          </div>
        ) : !hasSelectorMatches ? (
          <p className="px-2 py-8 text-center text-muted-foreground text-xs">
            No matching libraries, collections, or tags.
          </p>
        ) : (
          <>
            {filteredLibraryEntries.length > 0 && (
              <section
                aria-label="Libraries and collections"
                className="space-y-1"
              >
                {filteredLibraryEntries.map(({ library, roots }) => {
                  const libState = getLibraryCheckState(scope, library.id);
                  const hasChildren = roots.length > 0;
                  const expandKey = libraryExpandKey(library.id);
                  const isExpanded =
                    normalizedQuery.length > 0 || expandedKeys.has(expandKey);

                  return (
                    <div
                      key={library.id}
                      data-zotero-library-id={library.id}
                      className="relative"
                    >
                      {hasChildren && isExpanded && (
                        <SidebarTreeGuide depth={0} top={26} bottom={4} />
                      )}
                      <div className="flex min-h-7 items-center gap-1.5 rounded-md px-[var(--sidebar-inset)] py-0.5 text-xs transition-colors hover:bg-accent/60">
                        {hasChildren ? (
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${library.name}`}
                            onClick={() => toggleExpanded(expandKey)}
                            className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {isExpanded ? (
                              <ChevronDownIcon className="size-3.5" />
                            ) : (
                              <ChevronRightIcon className="size-3.5" />
                            )}
                          </button>
                        ) : (
                          <span
                            className="size-4 shrink-0"
                            aria-hidden="true"
                          />
                        )}

                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checkStateToAria(libState)}
                          aria-label={`Include library ${library.name}`}
                          onClick={() => handleToggleLibrary(library.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <CheckboxIndicator
                            checked={libState === "checked"}
                            mixed={libState === "mixed"}
                          />
                          <LibraryIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                            {library.name}
                          </span>
                          {library.kind === "group" && (
                            <span className="shrink-0 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              Group
                            </span>
                          )}
                        </button>
                      </div>

                      {hasChildren &&
                        isExpanded &&
                        roots.map((node) => (
                          <ScopeCollectionNode
                            key={zoteroCollectionSelectionKey(
                              library.id,
                              node.collection.key,
                            )}
                            node={node}
                            depth={1}
                            scope={scope}
                            treesByLibrary={treesByLibrary}
                            forceExpand={normalizedQuery.length > 0}
                            expandedKeys={expandedKeys}
                            onToggleExpand={toggleExpanded}
                            onToggleSelect={handleToggleCollection}
                          />
                        ))}
                    </div>
                  );
                })}
              </section>
            )}

            {filteredTags.length > 0 && (
              <section
                aria-label="Tags"
                className={cn(
                  filteredLibraryEntries.length > 0 &&
                    "border-border/50 border-t pt-2.5",
                )}
              >
                <div className="flex items-center justify-between gap-2 px-2 pb-1.5">
                  <div className="flex items-center gap-1.5 py-0.5">
                    <span className="font-medium text-[11px] text-muted-foreground">
                      Tags
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {activeTagCount} / {totalTags}
                    </span>
                  </div>
                  {scope.mode === "custom" && scope.tags.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearTags}
                      className="rounded px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 px-2 pb-1">
                  {filteredTags.map(({ tag }) => {
                    const selected = selectedTagSet.has(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        onClick={() => handleToggleTag(tag)}
                        className={cn(
                          "inline-flex max-w-full items-center rounded-md border px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "border-foreground bg-foreground text-background"
                            : "border-border/70 bg-muted/40 text-foreground/85 hover:bg-accent hover:text-accent-foreground dark:bg-muted/60",
                        )}
                      >
                        <span className="truncate">{tag}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function ScopeCollectionNode({
  node,
  depth,
  scope,
  treesByLibrary,
  forceExpand,
  expandedKeys,
  onToggleExpand,
  onToggleSelect,
}: {
  node: ZoteroCollectionTreeNode;
  depth: number;
  scope: ZoteroProjectScope;
  treesByLibrary: ReadonlyMap<string, ZoteroCollectionTreeNode[]>;
  forceExpand: boolean;
  expandedKeys: ReadonlySet<string>;
  onToggleExpand: (expandKey: string) => void;
  onToggleSelect: (libraryId: string, key: string) => void;
}) {
  const { collection, children } = node;
  const expandKey = collectionExpandKey(collection.libraryId, collection.key);
  const hasChildren = children.length > 0;
  const isExpanded = forceExpand || expandedKeys.has(expandKey);
  const colState = getCollectionCheckState(
    scope,
    collection.libraryId,
    collection.key,
    treesByLibrary,
  );
  const indent = depth * TREE_INDENT_PX;

  return (
    <div
      data-zotero-collection-key={zoteroCollectionSelectionKey(
        collection.libraryId,
        collection.key,
      )}
      className="relative"
    >
      {hasChildren && isExpanded && (
        <SidebarTreeGuide depth={depth} top={26} bottom={4} />
      )}
      <div
        className="flex min-h-7 items-center gap-1.5 rounded-md px-[var(--sidebar-inset)] py-0.5 text-xs transition-colors hover:bg-accent/60"
        style={{
          marginInlineStart: indent || undefined,
          width: indent ? `calc(100% - ${indent}px)` : undefined,
        }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${collection.name}`}
            onClick={() => onToggleExpand(expandKey)}
            className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {isExpanded ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )}
          </button>
        ) : (
          <span className="size-4 shrink-0" aria-hidden="true" />
        )}

        <button
          type="button"
          role="checkbox"
          aria-checked={checkStateToAria(colState)}
          aria-label={`Include collection ${collection.name}`}
          onClick={() => onToggleSelect(collection.libraryId, collection.key)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CheckboxIndicator
            checked={colState === "checked"}
            mixed={colState === "mixed"}
          />
          <span className="min-w-0 flex-1 truncate text-foreground">
            {collection.name}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {collection.itemCount}
          </span>
        </button>
      </div>

      {hasChildren &&
        isExpanded &&
        children.map((child) => (
          <ScopeCollectionNode
            key={zoteroCollectionSelectionKey(
              child.collection.libraryId,
              child.collection.key,
            )}
            node={child}
            depth={depth + 1}
            scope={scope}
            treesByLibrary={treesByLibrary}
            forceExpand={forceExpand}
            expandedKeys={expandedKeys}
            onToggleExpand={onToggleExpand}
            onToggleSelect={onToggleSelect}
          />
        ))}
    </div>
  );
}
