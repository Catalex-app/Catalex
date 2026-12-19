import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LibraryIcon,
  LoaderIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PopupHeader, PopupSeparator } from "@/components/ui/popup-surface";
import { SidebarTreeGuide } from "./sidebar-layout";
import { cn } from "@/lib/utils";
import type { ZoteroProjectScope } from "@/lib/zotero-api";
import {
  buildZoteroCollectionTree,
  filterZoteroCollectionTree,
  formatZoteroScopeSummary,
  zoteroCollectionSelectionKey,
  type ZoteroCollectionTreeNode,
} from "@/lib/zotero-scope";
import { useZoteroStore } from "@/stores/zotero-store";

const EMPTY_CUSTOM_SCOPE: ZoteroProjectScope = {
  mode: "custom",
  libraries: [],
  collections: [],
  tags: [],
};

const DEFAULT_ALL_SCOPE: ZoteroProjectScope = {
  mode: "all",
  libraries: [],
  collections: [],
  tags: [],
};

const TREE_INDENT_PX = 22;

function collectInitialExpandedKeys(
  treesByLibrary: Map<string, ZoteroCollectionTreeNode[]>,
): Set<string> {
  const expanded = new Set<string>();
  for (const [libraryId, roots] of treesByLibrary) {
    const walk = (
      nodes: readonly ZoteroCollectionTreeNode[],
      depth: number,
    ) => {
      for (const node of nodes) {
        if (node.children.length > 0 && depth < 2) {
          expanded.add(
            zoteroCollectionSelectionKey(libraryId, node.collection.key),
          );
          walk(node.children, depth + 1);
        }
      }
    };
    walk(roots, 0);
  }
  return expanded;
}

export function ZoteroScopePopover({
  children,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: {
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;

  const status = useZoteroStore((s) => s.status);
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const libraries = useZoteroStore((s) => s.libraries);
  const collections = useZoteroStore((s) => s.collections);
  const tags = useZoteroStore((s) => s.tags);
  const isLoadingBrowse = useZoteroStore((s) => s.isLoadingBrowse);
  const refreshBrowse = useZoteroStore((s) => s.refreshBrowse);
  const updateProjectScope = useZoteroStore((s) => s.updateProjectScope);

  const persistedScope = projectConfig?.scope ?? DEFAULT_ALL_SCOPE;
  const [localScope, setLocalScope] =
    useState<ZoteroProjectScope>(persistedScope);
  const latestScopeRef = useRef<ZoteroProjectScope>(persistedScope);
  const [filterQuery, setFilterQuery] = useState("");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() =>
    collectInitialExpandedKeys(buildZoteroCollectionTree(collections)),
  );
  const hasSeededExpandedRef = useRef(collections.length > 0);

  useEffect(() => {
    setLocalScope(persistedScope);
    latestScopeRef.current = persistedScope;
  }, [persistedScope]);

  const treesByLibrary = useMemo(
    () => buildZoteroCollectionTree(collections),
    [collections],
  );

  useEffect(() => {
    if (collections.length > 0 && !hasSeededExpandedRef.current) {
      hasSeededExpandedRef.current = true;
      setExpandedKeys(collectInitialExpandedKeys(treesByLibrary));
    }
  }, [collections.length, treesByLibrary]);

  useEffect(() => {
    if (!open) {
      setFilterQuery("");
      return;
    }
    if (
      status?.connected &&
      libraries.length === 0 &&
      collections.length === 0 &&
      !isLoadingBrowse
    ) {
      void refreshBrowse();
    }
  }, [
    open,
    status?.connected,
    libraries.length,
    collections.length,
    isLoadingBrowse,
    refreshBrowse,
  ]);

  const commitScope = useCallback(
    (updater: (prev: ZoteroProjectScope) => ZoteroProjectScope) => {
      const next = updater(latestScopeRef.current);
      latestScopeRef.current = next;
      setLocalScope(next);
      void updateProjectScope(next);
    },
    [updateProjectScope],
  );

  const handleModeChange = useCallback(
    (mode: "all" | "custom") => {
      commitScope((prev) => ({ ...prev, mode }));
    },
    [commitScope],
  );

  const toggleLibrary = useCallback(
    (libraryId: string) => {
      commitScope((prev) => {
        const exists = prev.libraries.includes(libraryId);
        return {
          ...prev,
          mode: "custom",
          libraries: exists
            ? prev.libraries.filter((id) => id !== libraryId)
            : [...prev.libraries, libraryId],
        };
      });
    },
    [commitScope],
  );

  const toggleCollection = useCallback(
    (libraryId: string, key: string) => {
      commitScope((prev) => {
        const exists = prev.collections.some(
          (entry) => entry.libraryId === libraryId && entry.key === key,
        );
        return {
          ...prev,
          mode: "custom",
          collections: exists
            ? prev.collections.filter(
                (entry) =>
                  !(entry.libraryId === libraryId && entry.key === key),
              )
            : [...prev.collections, { libraryId, key }],
        };
      });
    },
    [commitScope],
  );

  const toggleTag = useCallback(
    (tag: string) => {
      commitScope((prev) => {
        const exists = prev.tags.includes(tag);
        return {
          ...prev,
          mode: "custom",
          tags: exists
            ? prev.tags.filter((item) => item !== tag)
            : [...prev.tags, tag],
        };
      });
    },
    [commitScope],
  );

  const handleClear = useCallback(() => {
    commitScope(() => ({ ...EMPTY_CUSTOM_SCOPE }));
  }, [commitScope]);

  const toggleExpanded = useCallback((selectionKey: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(selectionKey)) next.delete(selectionKey);
      else next.add(selectionKey);
      return next;
    });
  }, []);

  const normalizedQuery = filterQuery.trim().toLowerCase();

  const filteredLibraries = useMemo(() => {
    if (!normalizedQuery) return libraries;
    return libraries.filter((lib) =>
      lib.name.toLowerCase().includes(normalizedQuery),
    );
  }, [libraries, normalizedQuery]);

  const orderedLibraryIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const lib of libraries) {
      if (treesByLibrary.has(lib.id)) {
        ids.push(lib.id);
        seen.add(lib.id);
      }
    }
    for (const libId of treesByLibrary.keys()) {
      if (!seen.has(libId)) ids.push(libId);
    }
    return ids;
  }, [libraries, treesByLibrary]);

  const filteredCollectionGroups = useMemo(() => {
    const groups: {
      libraryId: string;
      libraryName: string;
      roots: ZoteroCollectionTreeNode[];
    }[] = [];

    for (const libraryId of orderedLibraryIds) {
      const roots = treesByLibrary.get(libraryId) ?? [];
      const filtered = filterZoteroCollectionTree(roots, filterQuery);
      if (filtered.length === 0) continue;
      const lib = libraries.find((entry) => entry.id === libraryId);
      groups.push({
        libraryId,
        libraryName:
          lib?.name ?? (libraryId === "user" ? "My Library" : libraryId),
        roots: filtered,
      });
    }
    return groups;
  }, [orderedLibraryIds, treesByLibrary, filterQuery, libraries]);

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

  const selectedLibrarySet = useMemo(
    () => new Set(localScope.libraries),
    [localScope.libraries],
  );
  const selectedCollectionSet = useMemo(
    () =>
      new Set(
        localScope.collections.map((entry) =>
          zoteroCollectionSelectionKey(entry.libraryId, entry.key),
        ),
      ),
    [localScope.collections],
  );
  const selectedTagSet = useMemo(
    () => new Set(localScope.tags),
    [localScope.tags],
  );

  const selectionCount =
    localScope.libraries.length +
    localScope.collections.length +
    localScope.tags.length;
  const scopeSummary = formatZoteroScopeSummary(
    localScope,
    libraries,
    collections,
  );
  const hasAnyMatches =
    filteredLibraries.length > 0 ||
    filteredCollectionGroups.length > 0 ||
    filteredTags.length > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        aria-label="Zotero project scope"
        className="w-80 p-0"
      >
        <PopupHeader>
          <LibraryIcon className="size-3.5 text-muted-foreground" />
          <span>Zotero Scope</span>
        </PopupHeader>

        <div className="px-2.5 pb-2">
          <ButtonGroup
            className="w-full [&>button]:flex-1"
            selection={{
              compactLabel: "Scope mode",
              value: localScope.mode,
              onValueChange: handleModeChange,
              options: [
                { value: "all", label: "All Zotero" },
                { value: "custom", label: "Custom" },
              ],
            }}
          />
        </div>

        {localScope.mode === "all" ? (
          <>
            <PopupSeparator className="my-0" />
            <div className="space-y-1.5 px-3 py-2.5">
              <p className="text-muted-foreground text-xs leading-snug">
                Search, chat, and bibliography sync use your entire Zotero
                library.
              </p>
              <p className="text-[11px] text-muted-foreground tabular-nums">
                {isLoadingBrowse
                  ? "Loading libraries…"
                  : `${libraries.length} ${libraries.length === 1 ? "library" : "libraries"} · ${collections.length} ${collections.length === 1 ? "collection" : "collections"} · ${uniqueTags.length} ${uniqueTags.length === 1 ? "tag" : "tags"}`}
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="px-2.5 pb-2">
              <div className="relative">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter collections or tags…"
                  aria-label="Filter collections or tags"
                  className="h-7 bg-background pr-7 pl-7 text-xs"
                />
                {filterQuery ? (
                  <button
                    type="button"
                    aria-label="Clear scope filter"
                    onClick={() => setFilterQuery("")}
                    className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : null}
              </div>
            </div>

            <PopupSeparator className="my-0" />

            <div className="app-scrollbar max-h-[min(58vh,430px)] space-y-2.5 overflow-y-auto px-1.5 py-1.5">
              {isLoadingBrowse &&
              libraries.length === 0 &&
              collections.length === 0 ? (
                <div className="flex items-center gap-1.5 px-2 py-3 text-muted-foreground text-xs">
                  <LoaderIcon className="size-3.5 animate-spin" />
                  <span>Loading Zotero…</span>
                </div>
              ) : !hasAnyMatches ? (
                <p className="px-2 py-3 text-center text-muted-foreground text-xs">
                  No matching libraries, collections, or tags.
                </p>
              ) : (
                <>
                  {filteredLibraries.length > 0 && (
                    <section aria-label="Libraries">
                      <div className="px-2 pb-1 font-medium text-[11px] text-muted-foreground">
                        Libraries
                      </div>
                      <div className="space-y-0.5">
                        {filteredLibraries.map((lib) => {
                          const checked = selectedLibrarySet.has(lib.id);
                          return (
                            <div
                              key={lib.id}
                              className="flex min-h-6 items-center gap-2 rounded-md px-[var(--sidebar-inset)] py-0.5 text-xs transition-colors hover:bg-accent/60"
                            >
                              <Checkbox
                                checked={checked}
                                onChange={() => toggleLibrary(lib.id)}
                                aria-label={`Include library ${lib.name}`}
                              />
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                onClick={() => toggleLibrary(lib.id)}
                              >
                                <LibraryIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate text-foreground">
                                  {lib.name}
                                </span>
                                {lib.kind === "group" && (
                                  <span className="shrink-0 text-[10px] text-muted-foreground">
                                    Group
                                  </span>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {filteredCollectionGroups.length > 0 && (
                    <section aria-label="Collections">
                      <div className="px-2 pb-1 font-medium text-[11px] text-muted-foreground">
                        Collections
                      </div>
                      <div className="space-y-1.5">
                        {filteredCollectionGroups.map((group) => (
                          <div key={group.libraryId} className="space-y-0.5">
                            {libraries.length > 1 && (
                              <div className="truncate px-2 pt-0.5 text-[11px] text-muted-foreground/80">
                                {group.libraryName}
                              </div>
                            )}
                            {group.roots.map((node) => (
                              <ScopeCollectionNode
                                key={zoteroCollectionSelectionKey(
                                  group.libraryId,
                                  node.collection.key,
                                )}
                                node={node}
                                depth={0}
                                forceExpand={normalizedQuery.length > 0}
                                expandedKeys={expandedKeys}
                                selectedCollections={selectedCollectionSet}
                                onToggleExpand={toggleExpanded}
                                onToggleSelect={toggleCollection}
                              />
                            ))}
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {filteredTags.length > 0 && (
                    <section aria-label="Tags">
                      <div className="flex items-center justify-between px-2 pb-1 text-[11px] text-muted-foreground">
                        <span className="font-medium">Tags</span>
                        <span className="tabular-nums">
                          {filteredTags.length}
                        </span>
                      </div>
                      <div className="app-scrollbar flex max-h-28 flex-wrap gap-1 overflow-y-auto px-2 py-0.5">
                        {filteredTags.map(({ tag }) => {
                          const selected = selectedTagSet.has(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              role="checkbox"
                              aria-checked={selected}
                              onClick={() => toggleTag(tag)}
                              className={cn(
                                "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                selected
                                  ? "border-foreground bg-foreground text-background"
                                  : "border-border/80 bg-background/70 text-foreground/85 hover:bg-accent hover:text-accent-foreground",
                              )}
                            >
                              {selected && (
                                <CheckIcon
                                  className="size-2.5 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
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

            <PopupSeparator className="my-0" />
            <div className="flex items-center justify-between gap-2 px-2.5 py-2">
              <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                {selectionCount > 0 ? scopeSummary : "No scope items selected"}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                {selectionCount > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={handleClear}
                  >
                    Clear
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => setOpen(false)}
                >
                  Done
                </Button>
              </div>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ScopeCollectionNode({
  node,
  depth,
  forceExpand,
  expandedKeys,
  selectedCollections,
  onToggleExpand,
  onToggleSelect,
}: {
  node: ZoteroCollectionTreeNode;
  depth: number;
  forceExpand: boolean;
  expandedKeys: ReadonlySet<string>;
  selectedCollections: ReadonlySet<string>;
  onToggleExpand: (selectionKey: string) => void;
  onToggleSelect: (libraryId: string, key: string) => void;
}) {
  const { collection, children } = node;
  const selectionKey = zoteroCollectionSelectionKey(
    collection.libraryId,
    collection.key,
  );
  const hasChildren = children.length > 0;
  const isExpanded = forceExpand || expandedKeys.has(selectionKey);
  const isSelected = selectedCollections.has(selectionKey);
  const indent = depth * TREE_INDENT_PX;

  return (
    <div className="relative">
      {hasChildren && isExpanded && (
        <SidebarTreeGuide depth={depth} top={24} bottom={3} />
      )}
      <div
        className="flex min-h-6 items-center gap-1.5 rounded-md px-[var(--sidebar-inset)] py-0.5 text-xs transition-colors hover:bg-accent/60"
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
            onClick={() => onToggleExpand(selectionKey)}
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

        <Checkbox
          checked={isSelected}
          onChange={() => onToggleSelect(collection.libraryId, collection.key)}
          aria-label={`Include collection ${collection.name}`}
        />

        <button
          type="button"
          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
          onClick={() => onToggleSelect(collection.libraryId, collection.key)}
        >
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
            forceExpand={forceExpand}
            expandedKeys={expandedKeys}
            selectedCollections={selectedCollections}
            onToggleExpand={onToggleExpand}
            onToggleSelect={onToggleSelect}
          />
        ))}
    </div>
  );
}
