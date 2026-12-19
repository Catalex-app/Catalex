import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HighlighterIcon,
  LibraryIcon,
  LoaderIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SearchIcon,
  StickyNoteIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Hint } from "@/components/ui/tooltip";
import {
  createZoteroContextBadge,
  zoteroItemSelectUrl,
} from "@/lib/chat-context";
import { open as openExternal } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";
import type {
  ZoteroItemDetail,
  ZoteroItemRef,
  ZoteroItemSummary,
  ZoteroSearchScopeMode,
} from "@/lib/zotero-api";
import {
  buildZoteroCollectionTree,
  flattenZoteroCollectionTree,
  formatAuthorsShort,
  formatZoteroScopeSummary,
  parseZoteroCollectionSelectionKey,
  zoteroCollectionSelectionKey,
  zoteroPdfAnnotationUrl,
} from "@/lib/zotero-scope";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import { resolveTargetBibPath, useZoteroStore } from "@/stores/zotero-store";

const ALL_VALUE = "__all__";
const SEARCH_DEBOUNCE_MS = 180;

function itemRefId(ref: Pick<ZoteroItemRef, "libraryId" | "key">): string {
  return `${ref.libraryId}:${ref.key}`;
}

function normalizeDoiUrl(doi: string): string | null {
  const trimmed = doi.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const cleaned = trimmed.replace(/^doi:\s*/i, "");
  return cleaned ? `https://doi.org/${cleaned}` : null;
}

export function ZoteroQuickCiteDialog({
  open,
  onOpenChange,
  onOpenApiKeyDialog,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenApiKeyDialog: () => void;
}) {
  const status = useZoteroStore((s) => s.status);
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const libraries = useZoteroStore((s) => s.libraries);
  const collections = useZoteroStore((s) => s.collections);
  const tags = useZoteroStore((s) => s.tags);
  const isLoadingStatus = useZoteroStore((s) => s.isLoadingStatus);
  const isSyncing = useZoteroStore((s) => s.isSyncing);
  const storeError = useZoteroStore((s) => s.error);
  const clearError = useZoteroStore((s) => s.clearError);
  const setProjectEnabled = useZoteroStore((s) => s.setProjectEnabled);
  const refreshStatus = useZoteroStore((s) => s.refreshStatus);
  const refreshBrowse = useZoteroStore((s) => s.refreshBrowse);
  const searchItems = useZoteroStore((s) => s.searchItems);
  const getItemDetails = useZoteroStore((s) => s.getItemDetails);
  const mergeItemsIntoBib = useZoteroStore((s) => s.mergeItemsIntoBib);
  const files = useDocumentStore((s) => s.files);

  const enabled = Boolean(projectConfig?.enabled);
  const connected = Boolean(status?.connected);
  const hasCustomScope = projectConfig?.scope.mode === "custom";
  const scopeSummary = useMemo(
    () =>
      formatZoteroScopeSummary(projectConfig?.scope, libraries, collections),
    [projectConfig?.scope, libraries, collections],
  );
  const resolvedBibPath = useMemo(
    () => resolveTargetBibPath(projectConfig?.targetBibPath, files),
    [projectConfig?.targetBibPath, files],
  );

  const [query, setQuery] = useState("");
  const [scopeMode, setScopeMode] = useState<ZoteroSearchScopeMode>("all");
  const [libraryFilter, setLibraryFilter] = useState<string>(ALL_VALUE);
  const [collectionFilter, setCollectionFilter] = useState<string>(ALL_VALUE);
  const [tagFilters, setTagFilters] = useState<string[]>([]);
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [tagFilterQuery, setTagFilterQuery] = useState("");

  const [results, setResults] = useState<ZoteroItemSummary[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedMap, setSelectedMap] = useState<
    Map<string, ZoteroItemSummary>
  >(() => new Map());

  const [activeDetail, setActiveDetail] = useState<ZoteroItemDetail | null>(
    null,
  );
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [bibtexExpanded, setBibtexExpanded] = useState(false);
  const [abstractExpanded, setAbstractExpanded] = useState(false);
  const [copiedField, setCopiedField] = useState<"citekey" | "bibtex" | null>(
    null,
  );
  const [isAttaching, setIsAttaching] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const searchRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);
  const detailCacheRef = useRef<Map<string, ZoteroItemDetail>>(new Map());
  const insertedToEditorRef = useRef(false);
  const wasOpenRef = useRef(false);
  const browseAttemptedForOpenRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  // Listen for Cmd+Shift+K global event in Author workspace.
  useEffect(() => {
    const handleOpen = () => onOpenChange(true);
    window.addEventListener("catalex-open-zotero-quick-cite", handleOpen);
    return () => {
      window.removeEventListener("catalex-open-zotero-quick-cite", handleOpen);
    };
  }, [onOpenChange]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Reset transient state each time dialog opens.
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    insertedToEditorRef.current = false;
    detailCacheRef.current.clear();
    clearError();
    setQuery("");
    setScopeMode(
      useZoteroStore.getState().projectConfig?.scope.mode === "custom"
        ? "project"
        : "all",
    );
    setLibraryFilter(ALL_VALUE);
    setCollectionFilter(ALL_VALUE);
    setTagFilters([]);
    setTagFilterQuery("");
    setSelectedMap(new Map());
    setActiveIndex(0);
    setActiveDetail(null);
    setSearchError(null);
    setDetailError(null);
    setBibtexExpanded(false);
    setAbstractExpanded(false);
  }, [open, clearError]);

  // Ensure libraries/collections/tags load when opening or reconnecting while open.
  useEffect(() => {
    if (!open || !connected) {
      browseAttemptedForOpenRef.current = false;
      return;
    }
    if (!enabled || browseAttemptedForOpenRef.current) return;
    const state = useZoteroStore.getState();
    if (state.libraries.length > 0 || state.collections.length > 0) {
      browseAttemptedForOpenRef.current = true;
      return;
    }
    if (!state.isLoadingBrowse) {
      browseAttemptedForOpenRef.current = true;
      void refreshBrowse();
    }
  }, [open, enabled, connected, refreshBrowse]);

  const handleRetry = useCallback(async () => {
    const nextStatus = await refreshStatus();
    if (nextStatus?.connected && !browseAttemptedForOpenRef.current) {
      browseAttemptedForOpenRef.current = true;
      if (!useZoteroStore.getState().isLoadingBrowse) {
        await refreshBrowse();
      }
    }
  }, [refreshBrowse, refreshStatus]);

  // Focus search input when entering connected state while open.
  useEffect(() => {
    if (!open || !enabled || !connected) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, enabled, connected]);

  // Flattened hierarchical collection options filtered by libraryFilter.
  const collectionOptions = useMemo(() => {
    const trees = buildZoteroCollectionTree(collections);
    const orderedLibIds =
      libraryFilter !== ALL_VALUE
        ? [libraryFilter]
        : [
            ...libraries.map((lib) => lib.id),
            ...Array.from(trees.keys()).filter(
              (id) => !libraries.some((lib) => lib.id === id),
            ),
          ];

    const multiLib = libraryFilter === ALL_VALUE && libraries.length > 1;
    const items: {
      value: string;
      label: string;
      libraryName: string;
      depth: number;
    }[] = [];

    for (const libId of orderedLibIds) {
      const roots = trees.get(libId);
      if (!roots?.length) continue;
      const libName =
        libraries.find((lib) => lib.id === libId)?.name ??
        (libId === "user" ? "My Library" : libId);
      for (const flat of flattenZoteroCollectionTree(roots)) {
        const prefix = flat.depth > 0 ? `${"— ".repeat(flat.depth)}` : "";
        items.push({
          value: zoteroCollectionSelectionKey(libId, flat.collection.key),
          label: multiLib
            ? `${libName} / ${prefix}${flat.collection.name}`
            : `${prefix}${flat.collection.name}`,
          libraryName: libName,
          depth: flat.depth,
        });
      }
    }
    return items;
  }, [collections, libraries, libraryFilter]);

  const uniqueTags = useMemo(() => {
    const set = new Set<string>();
    for (const entry of tags) {
      if (libraryFilter !== ALL_VALUE && entry.libraryId !== libraryFilter) {
        continue;
      }
      set.add(entry.tag);
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [tags, libraryFilter]);

  const filteredTagOptions = useMemo(() => {
    const q = tagFilterQuery.trim().toLowerCase();
    if (!q) return uniqueTags;
    return uniqueTags.filter((tag) => tag.toLowerCase().includes(q));
  }, [uniqueTags, tagFilterQuery]);

  // Execute debounced search whenever open & connected & inputs change.
  const prevQueryRef = useRef(query);
  useEffect(() => {
    if (!open || !enabled || !connected) return;

    const queryChanged = prevQueryRef.current !== query;
    prevQueryRef.current = query;
    const delay =
      queryChanged && query.trim().length > 0 ? SEARCH_DEBOUNCE_MS : 0;

    const requestId = ++searchRequestIdRef.current;
    const parsedCollection =
      collectionFilter !== ALL_VALUE
        ? parseZoteroCollectionSelectionKey(collectionFilter)
        : null;
    const effectiveLibraryId =
      parsedCollection?.libraryId ??
      (libraryFilter !== ALL_VALUE ? libraryFilter : undefined);
    const effectiveCollectionKey = parsedCollection?.key;

    setIsSearching(true);
    setSearchError(null);

    const timer = window.setTimeout(() => {
      void searchItems({
        scopeMode,
        query: query.trim() || undefined,
        libraryId: effectiveLibraryId,
        collectionKey: effectiveCollectionKey,
        tags: tagFilters.length > 0 ? tagFilters : undefined,
        limit: 50,
      })
        .then((res) => {
          if (requestId !== searchRequestIdRef.current) return;
          setResults(res.items);
          setTotalResults(res.totalResults);
          setActiveIndex((prev) =>
            res.items.length === 0
              ? 0
              : Math.min(prev, Math.max(0, res.items.length - 1)),
          );
          setIsSearching(false);
        })
        .catch((err) => {
          if (requestId !== searchRequestIdRef.current) return;
          setSearchError(
            err instanceof Error ? err.message : String(err || "Search failed"),
          );
          setResults([]);
          setTotalResults(0);
          setIsSearching(false);
        });
    }, delay);

    return () => window.clearTimeout(timer);
  }, [
    open,
    enabled,
    connected,
    query,
    scopeMode,
    libraryFilter,
    collectionFilter,
    tagFilters,
    searchItems,
  ]);

  const activeItem = results[activeIndex] ?? null;
  const activeItemId = activeItem ? itemRefId(activeItem) : null;

  // Scroll highlighted row into view when navigating via keyboard.
  useEffect(() => {
    if (!open || !activeItemId) return;
    const rows = listContainerRef.current?.querySelectorAll<HTMLElement>(
      "[data-zotero-item-id]",
    );
    if (!rows) return;
    for (const row of rows) {
      if (row.dataset.zoteroItemId === activeItemId) {
        row.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }, [open, activeItemId]);

  // Lazy-fetch detail for active item with race guard.
  useEffect(() => {
    if (!open || !enabled || !connected || !activeItem) {
      setActiveDetail(null);
      setIsLoadingDetail(false);
      setDetailError(null);
      return;
    }

    setAbstractExpanded(false);
    setDetailError(null);

    const key = itemRefId(activeItem);
    const cached = detailCacheRef.current.get(key);
    if (cached) {
      setActiveDetail(cached);
      setIsLoadingDetail(false);
      return;
    }

    const requestId = ++detailRequestIdRef.current;
    setIsLoadingDetail(true);

    void getItemDetails([
      { libraryId: activeItem.libraryId, key: activeItem.key },
    ])
      .then((details) => {
        if (requestId !== detailRequestIdRef.current) return;
        const found = details[0] ?? null;
        if (found) {
          detailCacheRef.current.set(key, found);
        }
        setActiveDetail(found);
        setIsLoadingDetail(false);
      })
      .catch((err) => {
        if (requestId !== detailRequestIdRef.current) return;
        setDetailError(
          err instanceof Error
            ? err.message
            : String(err || "Failed to load item details"),
        );
        setIsLoadingDetail(false);
      });
  }, [open, enabled, connected, activeItem, getItemDetails]);

  const displayedDetail =
    activeDetail && activeItem && itemRefId(activeDetail) === activeItemId
      ? activeDetail
      : null;

  const selectedItems = useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap],
  );
  const targetItems = useMemo(
    () =>
      selectedItems.length > 0 ? selectedItems : activeItem ? [activeItem] : [],
    [selectedItems, activeItem],
  );

  const toggleItemSelection = useCallback((item: ZoteroItemSummary) => {
    const id = itemRefId(item);
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, item);
      return next;
    });
  }, []);

  const handleCopyText = useCallback(
    async (field: "citekey" | "bibtex", text: string) => {
      try {
        await navigator.clipboard?.writeText(text);
        setCopiedField(field);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedField(null);
        }, 1500);
      } catch {
        toast.error("Could not copy to clipboard");
      }
    },
    [],
  );

  const handleInsertCitation = useCallback(async () => {
    if (targetItems.length === 0 || isSyncing) return;
    clearError();
    const refs: ZoteroItemRef[] = targetItems.map((item) => ({
      libraryId: item.libraryId,
      key: item.key,
    }));
    const merged = await mergeItemsIntoBib(refs);
    if (!merged) {
      return;
    }

    const citation = `\\cite{${merged.citekeys.join(",")}}`;
    const detail = { text: citation, inserted: false };
    window.dispatchEvent(
      new CustomEvent("catalex-insert-editor-text", { detail }),
    );

    if (detail.inserted) {
      insertedToEditorRef.current = true;
      toast.success(`Inserted ${citation} · synced ${resolvedBibPath}`);
    } else {
      try {
        await navigator.clipboard?.writeText(citation);
      } catch {
        // Clipboard may be unavailable in headless environments.
      }
      toast.success(`Merged into ${resolvedBibPath} · copied ${citation}`);
    }
    onOpenChange(false);
  }, [
    targetItems,
    isSyncing,
    clearError,
    mergeItemsIntoBib,
    resolvedBibPath,
    onOpenChange,
  ]);

  const handleAttachToChat = useCallback(async () => {
    if (targetItems.length === 0 || isAttaching) return;
    setIsAttaching(true);
    try {
      const missingRefs: ZoteroItemRef[] = [];
      for (const item of targetItems) {
        if (!detailCacheRef.current.has(itemRefId(item))) {
          missingRefs.push({ libraryId: item.libraryId, key: item.key });
        }
      }

      if (missingRefs.length > 0) {
        const fetched = await getItemDetails(missingRefs);
        for (const detail of fetched) {
          detailCacheRef.current.set(itemRefId(detail), detail);
        }
      }

      const chat = useAgentChatStore.getState();
      let attachedCount = 0;
      let singleCitekey = "";

      for (const item of targetItems) {
        const detail = detailCacheRef.current.get(itemRefId(item));
        const badge = createZoteroContextBadge({
          libraryId: detail?.libraryId ?? item.libraryId,
          itemKey: detail?.key ?? item.key,
          citekey: detail?.citekey ?? item.citekey,
          title: detail?.title ?? item.title,
          authors: detail?.authors ?? item.authors,
          year: detail?.year ?? item.year,
          venue: detail?.venue ?? item.venue,
          abstractText: detail?.abstractText ?? null,
          bibtex: detail?.bibtex ?? "",
        });
        chat.addPendingAttachment(badge);
        singleCitekey = detail?.citekey ?? item.citekey;
        attachedCount += 1;
      }

      if (attachedCount > 0) {
        chat.requestDrawerOpen();
        toast.success(
          attachedCount === 1
            ? `Attached ${singleCitekey} to chat`
            : `Attached ${attachedCount} references to chat`,
        );
        onOpenChange(false);
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Failed to attach Zotero reference",
      );
    } finally {
      setIsAttaching(false);
    }
  }, [targetItems, isAttaching, getItemDetails, onOpenChange]);

  const handleOpenInZotero = useCallback(() => {
    if (!activeItem) return;
    const url = zoteroItemSelectUrl(activeItem.libraryId, activeItem.key);
    if (url) void openExternal(url);
  }, [activeItem]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (!enabled || !connected || event.nativeEvent.isComposing) return;
      const target = event.target as HTMLElement | null;
      const isInSearchInput = target === searchInputRef.current;
      const isInList = Boolean(
        target && listContainerRef.current?.contains(target),
      );
      const isInteractiveChild = Boolean(
        target?.closest(
          'button, [role="combobox"], [role="option"], [role="menuitem"], input[type="checkbox"]',
        ),
      );

      if (event.key === "ArrowDown" && (isInSearchInput || isInList)) {
        if (results.length === 0) return;
        event.preventDefault();
        setActiveIndex((prev) => Math.min(results.length - 1, prev + 1));
        return;
      }

      if (event.key === "ArrowUp" && (isInSearchInput || isInList)) {
        if (results.length === 0) return;
        event.preventDefault();
        setActiveIndex((prev) => Math.max(0, prev - 1));
        return;
      }

      if (
        event.key === "Enter" &&
        (isInSearchInput || (isInList && !isInteractiveChild)) &&
        targetItems.length > 0
      ) {
        event.preventDefault();
        void handleInsertCitation();
      }
    },
    [
      enabled,
      connected,
      results.length,
      targetItems.length,
      handleInsertCitation,
    ],
  );

  const hasFilters =
    libraryFilter !== ALL_VALUE ||
    collectionFilter !== ALL_VALUE ||
    tagFilters.length > 0;
  const showFilterBar =
    libraries.length > 1 || collections.length > 0 || tags.length > 0;

  const citePreview =
    targetItems.length > 0
      ? `\\cite{${targetItems.map((item) => item.citekey).join(",")}}`
      : null;
  const activeSelectUrl = activeItem
    ? zoteroItemSelectUrl(activeItem.libraryId, activeItem.key)
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="wide"
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        onCloseAutoFocus={(event) => {
          if (insertedToEditorRef.current) {
            event.preventDefault();
            insertedToEditorRef.current = false;
          }
        }}
        className="gap-0 overflow-hidden bg-background p-0 sm:max-w-3xl"
      >
        <DialogTitle className="sr-only">Zotero Quick Cite</DialogTitle>
        <DialogDescription className="sr-only">
          Search Zotero references, inspect metadata and highlights, insert
          citations, or attach to chat.
        </DialogDescription>

        {!enabled ? (
          <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
            <div className="flex size-10 items-center justify-center rounded-full border border-border/70 bg-muted/60 text-muted-foreground">
              <LibraryIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-foreground text-sm">
                Zotero is off for this project
              </h2>
              <p className="text-muted-foreground text-xs">
                Enable Zotero to search references and insert citations.
              </p>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void setProjectEnabled(true)}
              >
                Enable Zotero for this project
              </Button>
            </div>
          </div>
        ) : !connected ? (
          <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
            <div className="flex size-10 items-center justify-center rounded-full border border-border/70 bg-muted/60 text-muted-foreground">
              <LibraryIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-foreground text-sm">
                {status?.localStatus === "local_api_disabled"
                  ? "Local API disabled"
                  : "Zotero not running"}
              </h2>
              <p className="text-muted-foreground text-xs">
                {status?.localStatus === "local_api_disabled"
                  ? "Enable Local API in Zotero → Settings → Advanced."
                  : "Open Zotero Desktop or add a Web API key."}
              </p>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleRetry()}
                disabled={isLoadingStatus}
              >
                <RefreshCwIcon
                  className={cn("size-3.5", isLoadingStatus && "animate-spin")}
                />
                Retry
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  onOpenChange(false);
                  onOpenApiKeyDialog();
                }}
              >
                Web API key
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-col">
            {/* Search & Scope Bar */}
            <div className="flex items-center gap-2 border-border/70 border-b bg-muted/25 px-3 py-2.5">
              <div className="relative min-w-0 flex-1">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  ref={searchInputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search title, author, year, citekey…"
                  aria-label="Search Zotero references"
                  className="h-8 bg-background pr-7 pl-8 text-xs"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="absolute top-1/2 right-2 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : null}
              </div>

              <ButtonGroup
                selection={{
                  compactLabel: "Search scope",
                  value: scopeMode,
                  onValueChange: setScopeMode,
                  options: [
                    {
                      value: "project",
                      label: "Scope",
                      hint: hasCustomScope
                        ? `Project scope: ${scopeSummary}`
                        : "Project scope (All Zotero)",
                    },
                    { value: "all", label: "All Zotero" },
                  ],
                }}
              />

              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Close Quick Cite"
                onClick={() => onOpenChange(false)}
                className="size-7 text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-4" />
              </Button>
            </div>

            {/* Compact 1-Row Filter Bar */}
            {showFilterBar && (
              <div className="flex flex-wrap items-center gap-1.5 border-border/70 border-b bg-muted/15 px-3 py-1.5">
                {libraries.length > 1 && (
                  <Select
                    value={libraryFilter}
                    onValueChange={(nextLib) => {
                      setLibraryFilter(nextLib);
                      if (collectionFilter !== ALL_VALUE) {
                        const parsed =
                          parseZoteroCollectionSelectionKey(collectionFilter);
                        if (
                          parsed &&
                          nextLib !== ALL_VALUE &&
                          parsed.libraryId !== nextLib
                        ) {
                          setCollectionFilter(ALL_VALUE);
                        }
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="Filter by library"
                      className="h-7 max-w-[155px] bg-background px-2 text-xs"
                    >
                      <SelectValue placeholder="All libraries" />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value={ALL_VALUE} className="text-xs">
                        All libraries
                      </SelectItem>
                      {libraries.map((lib) => (
                        <SelectItem
                          key={lib.id}
                          value={lib.id}
                          className="text-xs"
                        >
                          {lib.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                {collectionOptions.length > 0 && (
                  <Select
                    value={collectionFilter}
                    onValueChange={setCollectionFilter}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="Filter by collection"
                      className="h-7 max-w-[210px] bg-background px-2 text-xs"
                    >
                      <SelectValue placeholder="All collections" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-64">
                      <SelectItem value={ALL_VALUE} className="text-xs">
                        All collections
                      </SelectItem>
                      {collectionOptions.map((option) => (
                        <SelectItem
                          key={option.value}
                          value={option.value}
                          className="text-xs"
                        >
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                {uniqueTags.length > 0 && (
                  <Popover
                    open={tagPopoverOpen}
                    onOpenChange={(nextOpen) => {
                      setTagPopoverOpen(nextOpen);
                      if (!nextOpen) setTagFilterQuery("");
                    }}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        aria-label="Filter by tags"
                        className="h-7 gap-1 bg-background px-2 font-normal text-xs"
                      >
                        <TagIcon className="size-3 text-muted-foreground" />
                        <span>Tags</span>
                        {tagFilters.length > 0 && (
                          <span className="rounded bg-foreground px-1 text-[10px] text-background tabular-nums">
                            {tagFilters.length}
                          </span>
                        )}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      collisionPadding={12}
                      className="w-60 p-2"
                    >
                      <Input
                        value={tagFilterQuery}
                        onChange={(e) => setTagFilterQuery(e.target.value)}
                        placeholder="Filter tags…"
                        aria-label="Search tag filter"
                        className="mb-2 h-7 bg-background text-xs"
                      />
                      <div className="app-scrollbar max-h-44 space-y-0.5 overflow-y-auto">
                        {filteredTagOptions.length === 0 ? (
                          <p className="px-2 py-1.5 text-muted-foreground text-xs">
                            No matching tags.
                          </p>
                        ) : (
                          filteredTagOptions.map((tag) => {
                            const checked = tagFilters.includes(tag);
                            const toggleTagFilter = () =>
                              setTagFilters((prev) =>
                                prev.includes(tag)
                                  ? prev.filter((item) => item !== tag)
                                  : [...prev, tag],
                              );
                            return (
                              <div
                                key={tag}
                                className="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-accent/70"
                              >
                                <Checkbox
                                  checked={checked}
                                  aria-label={`Filter tag ${tag}`}
                                  onChange={toggleTagFilter}
                                />
                                <button
                                  type="button"
                                  onClick={toggleTagFilter}
                                  className="min-w-0 flex-1 truncate text-left"
                                >
                                  {tag}
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </PopoverContent>
                  </Popover>
                )}

                {tagFilters.map((tag) => (
                  <Badge
                    key={tag}
                    variant="secondary"
                    className="h-6 gap-1 pr-1 pl-2 font-normal text-[11px]"
                  >
                    <span className="max-w-[110px] truncate">{tag}</span>
                    <button
                      type="button"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() =>
                        setTagFilters((prev) =>
                          prev.filter((item) => item !== tag),
                        )
                      }
                      className="flex size-3.5 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                    >
                      <XIcon className="size-2.5" />
                    </button>
                  </Badge>
                ))}

                {hasFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-6 px-1.5 text-[11px] text-muted-foreground"
                    onClick={() => {
                      setLibraryFilter(ALL_VALUE);
                      setCollectionFilter(ALL_VALUE);
                      setTagFilters([]);
                    }}
                  >
                    Reset
                  </Button>
                )}

                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">
                  {isSearching
                    ? "Searching…"
                    : `${totalResults} ${totalResults === 1 ? "item" : "items"}`}
                </span>
              </div>
            )}

            {/* Two-Pane Body */}
            <div className="grid h-[min(68vh,480px)] min-h-0 grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] divide-x divide-border/70">
              {/* Left Pane: Item List */}
              <div
                ref={listContainerRef}
                role="listbox"
                aria-label="Zotero search results"
                tabIndex={-1}
                className="app-scrollbar min-h-0 space-y-0.5 overflow-y-auto p-1.5 outline-none"
              >
                {isSearching && results.length === 0 ? (
                  <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-xs">
                    <LoaderIcon className="size-3.5 animate-spin" />
                    <span>Searching Zotero…</span>
                  </div>
                ) : searchError ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                    <p className="text-destructive text-xs">{searchError}</p>
                  </div>
                ) : results.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                    <p className="text-muted-foreground text-xs">
                      {scopeMode === "project" && hasCustomScope
                        ? "No matches in project scope."
                        : "No references found."}
                    </p>
                    {scopeMode === "project" && hasCustomScope ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setScopeMode("all")}
                      >
                        Search all Zotero
                      </Button>
                    ) : hasFilters || query.trim() ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setQuery("");
                          setLibraryFilter(ALL_VALUE);
                          setCollectionFilter(ALL_VALUE);
                          setTagFilters([]);
                        }}
                      >
                        Clear filters
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  results.map((item, index) => {
                    const id = itemRefId(item);
                    const isActive = index === activeIndex;
                    const isChecked = selectedMap.has(id);
                    const metaLine = [
                      formatAuthorsShort(item.authors),
                      item.year,
                      item.venue,
                    ]
                      .filter(Boolean)
                      .join(" · ");

                    return (
                      <div
                        key={id}
                        role="option"
                        aria-selected={isActive}
                        data-zotero-item-id={id}
                        onClick={() => setActiveIndex(index)}
                        className={cn(
                          "flex cursor-pointer items-start gap-2 rounded-lg border px-2 py-2 transition-colors",
                          isActive
                            ? "border-border bg-accent/80"
                            : "border-transparent hover:bg-accent/40",
                        )}
                      >
                        <div
                          className="pt-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Checkbox
                            checked={isChecked}
                            onChange={() => toggleItemSelection(item)}
                            aria-label={`Select ${item.title || item.citekey}`}
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="line-clamp-2 font-medium text-foreground text-xs leading-snug">
                            {item.title || "(Untitled)"}
                          </div>
                          {metaLine && (
                            <div className="truncate text-[11px] text-muted-foreground">
                              {metaLine}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant="secondary"
                              className="h-4 max-w-full rounded px-1.5 font-mono font-normal text-[10px]"
                            >
                              <span className="truncate">{item.citekey}</span>
                            </Badge>
                            {item.hasPdf && (
                              <span
                                className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground"
                                title="PDF attached"
                              >
                                <FileTextIcon className="size-2.5" />
                                PDF
                              </span>
                            )}
                            {item.numChildren > 0 && (
                              <span
                                className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground tabular-nums"
                                title={`${item.numChildren} child items`}
                              >
                                <StickyNoteIcon className="size-2.5" />
                                {item.numChildren}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Right Pane: Item Detail Preview */}
              <div className="app-scrollbar min-h-0 overflow-y-auto p-3.5">
                {!activeItem ? (
                  <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-muted-foreground">
                    <BookOpenIcon className="size-5 opacity-40" />
                    <p className="text-xs">Select a reference to preview.</p>
                  </div>
                ) : (
                  <ItemDetailPreview
                    summary={activeItem}
                    detail={displayedDetail}
                    isLoading={isLoadingDetail}
                    error={detailError}
                    abstractExpanded={abstractExpanded}
                    onToggleAbstract={() =>
                      setAbstractExpanded((prev) => !prev)
                    }
                    bibtexExpanded={bibtexExpanded}
                    onToggleBibtex={() => setBibtexExpanded((prev) => !prev)}
                    copiedField={copiedField}
                    onCopy={handleCopyText}
                  />
                )}
              </div>
            </div>

            {/* Inline merge error */}
            {storeError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 border-border/70 border-t bg-destructive/10 px-3.5 py-1.5 text-destructive text-xs"
              >
                <span className="min-w-0 flex-1 break-words">{storeError}</span>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={clearError}
                  className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-destructive/15"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            )}

            {/* Footer Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-border/70 border-t bg-muted/25 px-3.5 py-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
                {citePreview ? (
                  <>
                    <code
                      className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                      title={citePreview}
                    >
                      {citePreview}
                    </code>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      → {resolvedBibPath}
                    </span>
                    {selectedItems.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedMap(new Map())}
                        className="shrink-0 rounded px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        Clear ({selectedItems.length})
                      </button>
                    )}
                  </>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    Target: {resolvedBibPath}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Hint content="Open in Zotero">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={!activeSelectUrl}
                    onClick={handleOpenInZotero}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    <span>Zotero</span>
                  </Button>
                </Hint>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={targetItems.length === 0 || isAttaching}
                  onClick={() => void handleAttachToChat()}
                >
                  {isAttaching ? (
                    <LoaderIcon className="size-3.5 animate-spin" />
                  ) : (
                    <MessageSquarePlusIcon className="size-3.5" />
                  )}
                  <span>Attach to chat</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  className="h-7 gap-1.5 px-3 text-xs"
                  disabled={targetItems.length === 0 || isSyncing}
                  onClick={() => void handleInsertCitation()}
                >
                  {isSyncing && (
                    <LoaderIcon className="size-3.5 animate-spin" />
                  )}
                  <span>Insert \cite</span>
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ItemDetailPreview({
  summary,
  detail,
  isLoading,
  error,
  abstractExpanded,
  onToggleAbstract,
  bibtexExpanded,
  onToggleBibtex,
  copiedField,
  onCopy,
}: {
  summary: ZoteroItemSummary;
  detail: ZoteroItemDetail | null;
  isLoading: boolean;
  error: string | null;
  abstractExpanded: boolean;
  onToggleAbstract: () => void;
  bibtexExpanded: boolean;
  onToggleBibtex: () => void;
  copiedField: "citekey" | "bibtex" | null;
  onCopy: (field: "citekey" | "bibtex", text: string) => Promise<void>;
}) {
  const item = detail ?? summary;
  const doiUrl = item.doi ? normalizeDoiUrl(item.doi) : null;
  const externalUrl =
    !doiUrl && item.url && /^https?:\/\//i.test(item.url.trim())
      ? item.url.trim()
      : null;
  const pdfUrl = item.pdfAttachmentKey
    ? zoteroPdfAnnotationUrl(item.libraryId, item.pdfAttachmentKey)
    : null;
  const venueLine = [item.year, item.venue].filter(Boolean).join(" · ");
  const abstractText = detail?.abstractText?.trim() ?? "";
  const isLongAbstract = abstractText.length > 260;

  return (
    <div className="space-y-3">
      {/* Header metadata */}
      <div className="space-y-1.5">
        <h3 className="font-semibold text-foreground text-sm leading-snug">
          {item.title || "(Untitled)"}
        </h3>
        {item.authors.length > 0 && (
          <p className="text-muted-foreground text-xs leading-snug">
            {item.authors.join(", ")}
          </p>
        )}
        {venueLine && (
          <p className="text-[11px] text-muted-foreground">{venueLine}</p>
        )}

        {/* Citekey + links */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <div className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-muted/40 py-0.5 pr-1 pl-2 font-mono text-[11px] text-foreground">
            <span>{item.citekey}</span>
            <Hint
              content={
                copiedField === "citekey" ? "Copied citekey" : "Copy citekey"
              }
            >
              <button
                type="button"
                aria-label="Copy citekey"
                onClick={() => void onCopy("citekey", item.citekey)}
                className="flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {copiedField === "citekey" ? (
                  <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <CopyIcon className="size-3" />
                )}
              </button>
            </Hint>
          </div>

          {doiUrl && (
            <button
              type="button"
              onClick={() => void openExternal(doiUrl)}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>DOI</span>
              <ExternalLinkIcon className="size-2.5" />
            </button>
          )}

          {externalUrl && (
            <button
              type="button"
              onClick={() => void openExternal(externalUrl)}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>Link</span>
              <ExternalLinkIcon className="size-2.5" />
            </button>
          )}

          {pdfUrl && (
            <button
              type="button"
              onClick={() => void openExternal(pdfUrl)}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <FileTextIcon className="size-2.5" />
              <span>PDF</span>
            </button>
          )}
        </div>

        {item.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {item.tags.map((tag) => (
              <Badge
                key={tag}
                variant="outline"
                className="h-5 px-1.5 font-normal text-[10px] text-muted-foreground"
              >
                {tag}
              </Badge>
            ))}
          </div>
        )}
      </div>

      {isLoading && !detail ? (
        <div className="flex items-center gap-1.5 py-2 text-muted-foreground text-xs">
          <LoaderIcon className="size-3.5 animate-spin" />
          <span>Loading details…</span>
        </div>
      ) : error && !detail ? (
        <p className="text-destructive text-xs">{error}</p>
      ) : null}

      {/* Abstract */}
      {abstractText && (
        <section className="space-y-1">
          <h4 className="font-medium text-[11px] text-muted-foreground">
            Abstract
          </h4>
          <p
            className={cn(
              "text-foreground/85 text-xs leading-relaxed",
              !abstractExpanded && isLongAbstract && "line-clamp-3",
            )}
          >
            {abstractText}
          </p>
          {isLongAbstract && (
            <button
              type="button"
              onClick={onToggleAbstract}
              className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
            >
              {abstractExpanded ? "Show less" : "Show more"}
            </button>
          )}
        </section>
      )}

      {/* Notes */}
      {detail && detail.notes.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <StickyNoteIcon className="size-3" />
            <h4 className="font-medium">Notes</h4>
            <span className="tabular-nums">({detail.notes.length})</span>
          </div>
          <div className="space-y-1.5">
            {detail.notes.map((note, idx) => (
              <div
                key={`note-${idx}`}
                className="whitespace-pre-wrap rounded-md border border-border/60 bg-muted/35 p-2 text-foreground/85 text-xs leading-relaxed"
              >
                {note}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* PDF Highlights & Annotations */}
      {detail && detail.annotations.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <HighlighterIcon className="size-3" />
            <h4 className="font-medium">PDF Highlights</h4>
            <span className="tabular-nums">({detail.annotations.length})</span>
          </div>
          <div className="space-y-1.5">
            {detail.annotations.map((ann) => {
              const annUrl = zoteroPdfAnnotationUrl(
                detail.libraryId,
                ann.attachmentKey,
                ann.pageLabel,
                ann.annotationKey,
              );
              return (
                <button
                  key={ann.annotationKey}
                  type="button"
                  disabled={!annUrl}
                  onClick={() => {
                    if (annUrl) void openExternal(annUrl);
                  }}
                  className="group relative flex w-full gap-2 rounded-md border border-border/60 bg-muted/30 p-2 text-left transition-colors hover:bg-accent/60 disabled:cursor-default"
                >
                  <span
                    aria-hidden="true"
                    className="w-0.5 shrink-0 rounded-full bg-amber-500/80"
                    style={
                      ann.color ? { backgroundColor: ann.color } : undefined
                    }
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      {ann.pageLabel ? (
                        <span className="rounded bg-background/80 px-1 py-0.25 font-mono text-[10px] text-muted-foreground">
                          p. {ann.pageLabel}
                        </span>
                      ) : (
                        <span />
                      )}
                      {annUrl && (
                        <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                      )}
                    </div>
                    {ann.text && (
                      <p className="text-foreground text-xs leading-snug">
                        “{ann.text}”
                      </p>
                    )}
                    {ann.comment && (
                      <p className="text-[11px] text-muted-foreground italic leading-snug">
                        {ann.comment}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Collapsible BibTeX */}
      {detail?.bibtex && (
        <section className="space-y-1.5 border-border/60 border-t pt-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={bibtexExpanded}
              onClick={onToggleBibtex}
              className="inline-flex items-center gap-1 font-medium text-[11px] text-muted-foreground hover:text-foreground"
            >
              {bibtexExpanded ? (
                <ChevronDownIcon className="size-3" />
              ) : (
                <ChevronRightIcon className="size-3" />
              )}
              <span>BibTeX</span>
            </button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-5 gap-1 px-1.5 text-[11px] text-muted-foreground"
              onClick={() => void onCopy("bibtex", detail.bibtex)}
            >
              {copiedField === "bibtex" ? (
                <>
                  <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <CopyIcon className="size-3" />
                  <span>Copy BibTeX</span>
                </>
              )}
            </Button>
          </div>
          {bibtexExpanded && (
            <pre className="app-scrollbar max-h-40 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2 font-mono text-[11px] text-foreground/90 leading-relaxed">
              {detail.bibtex}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
