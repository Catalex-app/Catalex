import { useExtensionAction } from "@/lib/extensions/actions";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AtSignIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  CornerUpRightIcon,
  ExternalLinkIcon,
  FileSlidersIcon,
  FileTextIcon,
  FilterIcon,
  HighlighterIcon,
  LibraryIcon,
  LoaderIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  ReplaceIcon,
  SearchIcon,
  StickyNoteIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox, CheckboxIndicator } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogIconHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DialogList } from "@/components/ui/dialog-list";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PopupHeader, PopupSeparator } from "@/components/ui/popup-surface";
import { Hint } from "@/components/ui/tooltip";
import {
  createZoteroContextBadge,
  mergePendingAttachments,
} from "@/lib/chat-context";
import { projectBibPaths, resolveTargetBibPath } from "@/lib/bibliography";
import {
  type BibliographyCache,
  buildProjectCitationIndex,
  type ProjectCitationEntry,
} from "@/lib/citation-index";
import { open as openExternal } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";
import type {
  ZoteroItemDetail,
  ZoteroItemRef,
  ZoteroItemSummary,
} from "@/lib/zotero-api";
import {
  findProjectCitationForZoteroItem,
  formatAuthorsShort,
  formatZoteroScopeSummary,
  formatZoteroConnectionState,
  formatZoteroSyncToast,
  resolveZoteroItemOpenTarget,
  zoteroPdfAnnotationUrl,
} from "@/lib/zotero-scope";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useWorkspaceOperationBlockers } from "@/lib/extensions/workspace-guard";
import { useWorkspaceGitConflicts } from "./use-workspace-git-conflicts";
import { type ProjectFile, useDocumentStore } from "@/stores/document-store";
import {
  useZoteroStore,
  type ZoteroBibMergeOutcome,
} from "@/stores/zotero-store";
import {
  ZOTERO_DIALOG_SEARCH_INPUT_CLASS,
  ZOTERO_STAGE_CARD_BASE_CLASS,
  ZOTERO_STAGE_NARROW_CARD_CLASS,
  ZOTERO_STAGE_WIDE_CARD_CLASS,
  ZoteroScopeCard,
} from "./zotero-scope-tab";

export type ZoteroDialogTab = "scope" | "cite";

const ZOTERO_DIALOG_TABS = [
  { value: "scope", label: "Scope", icon: FilterIcon },
  { value: "cite", label: "Cite", icon: AtSignIcon },
] as const;

const SEARCH_DEBOUNCE_MS = 180;
const SEARCH_PAGE_SIZE = 100;
const SKIP_HINT = "Keep existing .bib entries untouched.";
const UPDATE_HINT =
  "Overwrites matching entries in this .bib — manual edits or renamed citekeys may be replaced (undoable).";

const EMPTY_FILES: ProjectFile[] = [];

async function runUndoBibMerge(
  undo: () => Promise<boolean>,
  path: string,
  created: boolean,
) {
  if (await undo()) {
    toast.success(created ? `Removed ${path}` : `Restored ${path}`);
  } else {
    toast.info(`${path} was modified — use Rewind to restore`);
  }
}

export function showZoteroBibMergeToast(outcome: ZoteroBibMergeOutcome) {
  const { changed, created, undo, targetBibPath } = outcome;
  if (outcome.metadataSyncError) {
    toast.warning(
      `${targetBibPath} was updated, but Zotero sync metadata could not be recorded.`,
      { description: outcome.metadataSyncError },
    );
    return;
  }
  const text = formatZoteroSyncToast(targetBibPath, outcome);
  if (changed && undo) {
    toast.success(text, {
      // Radix disables pointer events outside an open modal, including Sonner.
      classNames: { actionButton: "pointer-events-auto" },
      action: {
        label: "Undo",
        onClick: () => void runUndoBibMerge(undo, targetBibPath, created),
      },
    });
  } else {
    toast.success(text);
  }
}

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

export function ZoteroDialog({
  open,
  activeTab,
  onTabChange,
  onOpenChange,
  onOpenApiKeyDialog,
  originFileId,
  targetChatId,
}: {
  originFileId?: string | null;
  targetChatId?: string | null;
  open: boolean;
  activeTab: ZoteroDialogTab;
  onTabChange: (tab: ZoteroDialogTab) => void;
  onOpenChange: (open: boolean) => void;
  onOpenApiKeyDialog: () => void;
}) {
  const status = useZoteroStore((s) => s.status);
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const libraries = useZoteroStore((s) => s.libraries);
  const collections = useZoteroStore((s) => s.collections);
  const isLoadingStatus = useZoteroStore((s) => s.isLoadingStatus);
  const isLoadingBrowse = useZoteroStore((s) => s.isLoadingBrowse);
  const isSyncing = useZoteroStore((s) => s.isSyncing);
  const storeError = useZoteroStore((s) => s.error);
  const clearError = useZoteroStore((s) => s.clearError);
  const setProjectEnabled = useZoteroStore((s) => s.setProjectEnabled);
  const refreshStatus = useZoteroStore((s) => s.refreshStatus);
  const refreshBrowse = useZoteroStore((s) => s.refreshBrowse);
  const setTargetBibPath = useZoteroStore((s) => s.setTargetBibPath);
  const setDuplicateBehavior = useZoteroStore((s) => s.setDuplicateBehavior);
  const searchItems = useZoteroStore((s) => s.searchItems);
  const getItemDetails = useZoteroStore((s) => s.getItemDetails);
  const mergeItemsIntoBib = useZoteroStore((s) => s.mergeItemsIntoBib);
  const files = useDocumentStore((s) => (open ? s.files : EMPTY_FILES));
  const activeFileId = useDocumentStore((s) => s.activeFileId);

  const effectiveOriginFileId = originFileId ?? activeFileId;
  const enabled =
    status?.extensionEnabled !== false && Boolean(projectConfig?.enabled);
  const projectRole = useDocumentStore((s) => s.projectRole);
  const connected = Boolean(status?.connected);
  const duplicateBehavior = projectConfig?.duplicateBehavior ?? "skip";
  const bibCache = useMemo<BibliographyCache>(() => new WeakMap(), []);
  const projectCitationIndex = useMemo(
    () =>
      open && enabled && connected
        ? buildProjectCitationIndex(files, bibCache)
        : null,
    [open, enabled, connected, files, bibCache],
  );
  function findExistingBibEntry(item: ZoteroItemSummary) {
    return findProjectCitationForZoteroItem(
      projectCitationIndex,
      projectConfig?.itemKeyMap,
      item,
    );
  }

  const isEmptyCustomScope = Boolean(
    projectConfig?.scope.mode === "custom" &&
      projectConfig.scope.libraries.length === 0 &&
      projectConfig.scope.collections.length === 0 &&
      projectConfig.scope.tags.length === 0,
  );
  const scopeKey = useMemo(
    () => JSON.stringify(projectConfig?.scope ?? null),
    [projectConfig?.scope],
  );
  const scopeSummary = useMemo(
    () =>
      formatZoteroScopeSummary(projectConfig?.scope, libraries, collections),
    [projectConfig?.scope, libraries, collections],
  );
  const connectionState = formatZoteroConnectionState(status, {
    isLoading: isLoadingStatus,
  });
  const { sourceLabel } = connectionState;
  const activeTexContent = useMemo(() => {
    if (!open) return undefined;
    const active = files.find((file) => file.id === effectiveOriginFileId);
    if (
      active &&
      (active.type === "tex" ||
        active.relativePath.toLowerCase().endsWith(".tex"))
    ) {
      return active.content;
    }
    return undefined;
  }, [open, files, effectiveOriginFileId]);
  const liveBibPath = useMemo(
    () =>
      open
        ? resolveTargetBibPath(
            projectConfig?.targetBibPath,
            files,
            activeTexContent,
          )
        : null,
    [open, projectConfig?.targetBibPath, files, activeTexContent],
  );
  // Retain the last display filename while the dialog fades out.
  const [lastBibPath, setLastBibPath] = useState("");
  if (liveBibPath !== null && liveBibPath !== lastBibPath) {
    setLastBibPath(liveBibPath);
  }
  const resolvedBibPath = liveBibPath ?? lastBibPath;

  const bibBasename = resolvedBibPath.split("/").pop();
  const showBibMenu = open && activeTab === "cite" && enabled && connected;
  const sourcesFor = (path: string) =>
    projectCitationIndex?.sources.get(path.toLowerCase());
  const projectBibFiles = useMemo(() => {
    if (!showBibMenu) return [];
    const paths = [...new Set(projectBibPaths(files))];
    return paths.sort((a, b) => {
      const depth = Number(a.includes("/")) - Number(b.includes("/"));
      return depth || a.localeCompare(b, undefined, { sensitivity: "base" });
    });
  }, [showBibMenu, files]);
  const resolvedExists = projectBibFiles.includes(resolvedBibPath);
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const { conflictPaths } = useWorkspaceGitConflicts(
    showBibMenu ? projectRoot : null,
    resolvedBibPath,
  );
  const [bibBlocker] = useWorkspaceOperationBlockers(
    resolvedExists ? "project-file-write" : "project-file-create",
    { projectRoot, targetRelativePath: resolvedBibPath, conflictPaths },
    undefined,
    open,
  );
  const resolvedInTex = sourcesFor(resolvedBibPath);
  const bibPaths = resolvedExists
    ? projectBibFiles
    : [...projectBibFiles, resolvedBibPath];

  const [query, setQuery] = useState("");
  const [bibMenuOpen, setBibMenuOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Single live search state shared across Scope and Cite (Card 2).
  const [results, setResults] = useState<ZoteroItemSummary[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [hasLoadedResults, setHasLoadedResults] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [activeIndex, setActiveIndex] = useState(0);
  const [scopeHighlightedId, setScopeHighlightedId] = useState<string | null>(
    null,
  );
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
  const checkboxIdPrefix = useId();
  const searchRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);
  const activeItemIdRef = useRef<string | null>(null);
  const detailCacheRef = useRef<Map<string, ZoteroItemDetail>>(new Map());
  const wasOpenRef = useRef(false);
  const pendingInitialQueryRef = useRef<string | null>(null);
  const pendingOpenBibPickerRef = useRef(false);
  const pendingOnCloseRef = useRef<(() => void) | null>(null);
  const browseAttemptedForOpenRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const attachGeneration = useRef(0);
  useLayoutEffect(() => {
    if (!enabled || !connected || projectRole !== "author")
      pendingOnCloseRef.current = null;
    return () => {
      attachGeneration.current++;
    };
  }, [open, enabled, connected, projectRoot, projectRole, targetChatId]);

  // Cmd+Shift+K and the editor citation popup both open the Cite tab.
  useExtensionAction("zotero-quick-cite", {
    enabled: Boolean(
      status?.extensionEnabled && projectRole === "author" && projectRoot,
    ),
    run(detail) {
      pendingInitialQueryRef.current = detail?.initialQuery?.trim() || null;
      pendingOpenBibPickerRef.current = Boolean(detail?.openTargetBibPicker);
      pendingOnCloseRef.current = detail?.onClose ?? null;
      onTabChange("cite");
      onOpenChange(true);
    },
  });

  useEffect(() => {
    return () => {
      pendingOnCloseRef.current = null;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    const justClosed = !open && wasOpenRef.current;
    wasOpenRef.current = open;
    if (justClosed) {
      setBibMenuOpen(false);
      pendingInitialQueryRef.current = null;
      pendingOpenBibPickerRef.current = false;
      const onClose = pendingOnCloseRef.current;
      pendingOnCloseRef.current = null;
      if (!window.closed && useZoteroStore.getState().status?.extensionEnabled)
        onClose?.();
    }
    if (!justOpened) return;

    activeItemIdRef.current = null;
    detailCacheRef.current.clear();
    clearError();
    setQuery(pendingInitialQueryRef.current ?? "");
    pendingInitialQueryRef.current = null;
    setBibMenuOpen(false);
    setActiveDetail(null);
    setSearchError(null);
    setDetailError(null);
    setBibtexExpanded(false);
    setAbstractExpanded(false);
  }, [open, clearError]);

  useEffect(() => {
    if (!showBibMenu) {
      setBibMenuOpen(false);
      return;
    }
    if (!pendingOpenBibPickerRef.current) return;
    pendingOpenBibPickerRef.current = false;
    // Let the dialog lay out the trigger before Radix positions the popover.
    const frame = window.requestAnimationFrame(() => setBibMenuOpen(true));
    return () => window.cancelAnimationFrame(frame);
  }, [showBibMenu]);

  // Preserve selections across searches, but never expose old rows under a new scope.
  useEffect(() => {
    if (!open) return;
    setResults([]);
    setTotalResults(0);
    setHasLoadedResults(false);
    setSelectedMap(new Map());
    setActiveIndex(0);
    setScopeHighlightedId(null);
  }, [open, scopeKey]);

  useEffect(() => {
    if (activeTab !== "scope") setScopeHighlightedId(null);
  }, [activeTab]);

  // Silently refresh libraries/collections/tags when opening or reconnecting while open.
  useEffect(() => {
    if (!open || !connected) {
      browseAttemptedForOpenRef.current = false;
      return;
    }
    if (!enabled || browseAttemptedForOpenRef.current) return;
    browseAttemptedForOpenRef.current = true;
    if (!useZoteroStore.getState().isLoadingBrowse) {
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

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    detailCacheRef.current.clear();
    setActiveDetail(null);
    try {
      const nextStatus = await refreshStatus();
      if (nextStatus?.connected) {
        await refreshBrowse();
        setRefreshTick((tick) => tick + 1);
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshStatus, refreshBrowse]);

  const handleHighlightPaperInScope = useCallback(
    (index: number) => {
      const target = results[index];
      if (!target) return;
      const id = itemRefId(target);
      activeItemIdRef.current = id;
      setScopeHighlightedId(id);
      setActiveIndex(index);
    },
    [results],
  );

  // Preview a paper from Scope without toggling its checkbox.
  const handleSelectPaperFromScope = useCallback(
    (index: number) => {
      const target = results[index];
      if (target) {
        activeItemIdRef.current = itemRefId(target);
      }
      setActiveIndex(index);
      onTabChange("cite");
    },
    [results, onTabChange],
  );

  // Single live debounced search within the project's active Scope (drives Card 2 on both tabs).
  const prevQueryRef = useRef(query);
  useEffect(() => {
    setHasMore(false);
    setIsLoadingMore(false);
    if (!open || !enabled || !connected) {
      searchRequestIdRef.current += 1;
      setIsSearching(false);
      return;
    }

    if (isEmptyCustomScope) {
      searchRequestIdRef.current += 1;
      prevQueryRef.current = query;
      setResults([]);
      setTotalResults(0);
      setActiveIndex(0);
      setSearchError(null);
      setIsSearching(false);
      setHasLoadedResults(true);
      return;
    }

    const queryChanged = prevQueryRef.current !== query;
    prevQueryRef.current = query;
    const delay =
      queryChanged && query.trim().length > 0 ? SEARCH_DEBOUNCE_MS : 0;

    const requestId = ++searchRequestIdRef.current;
    setIsSearching(true);
    setSearchError(null);

    const timer = window.setTimeout(() => {
      void searchItems({
        scopeMode: "project",
        query: query.trim() || undefined,
        limit: SEARCH_PAGE_SIZE,
        offset: 0,
      })
        .then((res) => {
          if (requestId !== searchRequestIdRef.current) return;
          const items = Array.isArray(res?.items) ? res.items : [];
          const total =
            typeof res?.totalResults === "number"
              ? res.totalResults
              : items.length;
          setResults(items);
          setTotalResults(total);
          setHasMore(Boolean(res?.hasMore ?? items.length < total));
          setHasLoadedResults(true);

          const prevId = activeItemIdRef.current;
          if (prevId) {
            const preservedIndex = items.findIndex(
              (entry) => itemRefId(entry) === prevId,
            );
            if (preservedIndex >= 0) {
              setActiveIndex(preservedIndex);
            } else {
              setActiveIndex((prev) =>
                items.length === 0
                  ? 0
                  : Math.min(prev, Math.max(0, items.length - 1)),
              );
            }
          } else {
            setActiveIndex((prev) =>
              items.length === 0
                ? 0
                : Math.min(prev, Math.max(0, items.length - 1)),
            );
          }
          setIsSearching(false);
        })
        .catch((err) => {
          if (requestId !== searchRequestIdRef.current) return;
          setSearchError(
            err instanceof Error ? err.message : String(err || "Search failed"),
          );
          setResults([]);
          setTotalResults(0);
          setHasLoadedResults(true);
          setIsSearching(false);
        });
    }, delay);

    return () => window.clearTimeout(timer);
  }, [
    open,
    enabled,
    connected,
    isEmptyCustomScope,
    query,
    scopeKey,
    refreshTick,
    searchItems,
  ]);

  async function handleLoadMore() {
    if (!hasMore || isLoadingMore || isSearching) return;
    const requestId = searchRequestIdRef.current;
    setIsLoadingMore(true);
    try {
      const page = await searchItems({
        scopeMode: "project",
        query: query.trim() || undefined,
        limit: SEARCH_PAGE_SIZE,
        offset: results.length,
      });
      if (requestId !== searchRequestIdRef.current) return;
      const seen = new Set(results.map(itemRefId));
      const next = [...results];
      for (const item of page.items) {
        const id = itemRefId(item);
        if (!seen.has(id)) {
          seen.add(id);
          next.push(item);
        }
      }
      setResults(next);
      setTotalResults(page.totalResults);
      setHasMore(
        next.length > results.length &&
          (page.hasMore ?? next.length < page.totalResults),
      );
    } catch (err) {
      if (requestId === searchRequestIdRef.current) {
        toast.error(
          err instanceof Error ? err.message : "Could not load more papers",
        );
      }
    } finally {
      if (requestId === searchRequestIdRef.current) setIsLoadingMore(false);
    }
  }

  const activeItem = results[activeIndex] ?? null;
  const activeItemId = activeItem ? itemRefId(activeItem) : null;
  activeItemIdRef.current = activeItemId;

  // Scroll highlighted row into view vertically inside Card 2 without shifting stage scrollLeft.
  useEffect(() => {
    if (!open || activeTab !== "cite" || !activeItemId) return;
    const container = listContainerRef.current;
    if (!container) return;
    const rows = container.querySelectorAll<HTMLElement>(
      "[data-zotero-item-id]",
    );
    for (const row of rows) {
      if (row.dataset.zoteroItemId === activeItemId) {
        const rowRect = row.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        if (rowRect.top < containerRect.top) {
          container.scrollTop -= containerRect.top - rowRect.top;
        } else if (rowRect.bottom > containerRect.bottom) {
          container.scrollTop += rowRect.bottom - containerRect.bottom;
        }
        break;
      }
    }
  }, [open, activeTab, activeItemId]);

  // Lazy-fetch detail for active item with race guard when viewing Cite (Card 3).
  useEffect(() => {
    const requestId = ++detailRequestIdRef.current;
    if (!open) {
      // Keep the current preview intact during the closing fade.
      setIsLoadingDetail(false);
      return;
    }
    if (activeTab !== "cite" || !enabled || !connected || !activeItem) {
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
  }, [
    open,
    activeTab,
    enabled,
    connected,
    activeItem,
    refreshTick,
    getItemDetails,
  ]);

  const displayedDetail =
    activeDetail && activeItem && itemRefId(activeDetail) === activeItemId
      ? activeDetail
      : null;

  const selectedItems = useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap],
  );
  const bibActionPrefix =
    duplicateBehavior === "update"
      ? selectedItems.length > 1
        ? `Update ${selectedItems.length} in `
        : "Update "
      : selectedItems.length > 1
        ? `Add ${selectedItems.length} to `
        : "Add to ";

  const toggleItemSelection = useCallback((item: ZoteroItemSummary) => {
    const id = itemRefId(item);
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, item);
      return next;
    });
  }, []);

  const visibleSelectedCount = results.filter((item) =>
    selectedMap.has(itemRefId(item)),
  ).length;
  const hiddenSelectedCount = Math.max(
    0,
    selectedMap.size - visibleSelectedCount,
  );
  const hasHiddenSelections = hiddenSelectedCount > 0;
  const allVisibleSelected =
    results.length > 0 && visibleSelectedCount === results.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  function handleToggleSelectAllPapers() {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const item of results) {
        const id = itemRefId(item);
        if (allVisibleSelected) next.delete(id);
        else next.set(id, item);
      }
      return next;
    });
  }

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

  const handleAddToBib = useCallback(async () => {
    if (selectedItems.length === 0 || isSyncing) return;
    clearError();
    const outcome = await mergeItemsIntoBib(
      selectedItems.map(({ libraryId, key }) => ({ libraryId, key })),
      { originFileId: effectiveOriginFileId },
    );
    if (outcome && !window.closed) showZoteroBibMergeToast(outcome);
  }, [
    selectedItems,
    isSyncing,
    clearError,
    mergeItemsIntoBib,
    effectiveOriginFileId,
  ]);

  const handleAttachToChat = useCallback(async () => {
    if (selectedItems.length === 0 || isAttaching) return;
    const chatId = targetChatId ?? useAgentChatStore.getState().activeTabId;
    const generation = attachGeneration.current;
    setIsAttaching(true);
    try {
      const missingRefs: ZoteroItemRef[] = [];
      for (const item of selectedItems) {
        if (!detailCacheRef.current.has(itemRefId(item))) {
          missingRefs.push({ libraryId: item.libraryId, key: item.key });
        }
      }

      const fetched = missingRefs.length
        ? await getItemDetails(missingRefs)
        : [];
      if (window.closed || generation !== attachGeneration.current) return;
      const doc = useDocumentStore.getState();
      const state = useZoteroStore.getState();
      const chat = useAgentChatStore.getState();
      const target = chat.tabs.find(
        (tab) => tab.id === chatId && !tab.archived,
      );
      if (
        !projectRoot ||
        projectRoot !== doc.projectRoot ||
        doc.projectRole !== "author" ||
        state.activeProjectRoot !== projectRoot ||
        !state.status?.extensionEnabled ||
        !state.projectConfig?.enabled ||
        chat.chatProjectRoot !== projectRoot ||
        chat.isLeavingProject ||
        !target
      ) {
        toast.error("The original chat or project is no longer available.");
        return;
      }
      for (const detail of fetched)
        detailCacheRef.current.set(itemRefId(detail), detail);
      const badges = selectedItems.map((item) => {
        const detail = detailCacheRef.current.get(itemRefId(item));
        return createZoteroContextBadge({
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
      });
      const attachedCount = badges.length;
      const singleCitekey = badges[0].zotero?.citekey;
      if (chat.activeTabId === chatId) {
        for (const badge of badges) chat.addPendingAttachment(badge);
        if (!targetChatId) chat.requestDrawerOpen();
      } else {
        // The pending queue follows the active tab. Preserve the captured tab instead.
        chat.saveDraft(chatId, {
          ...target.draft,
          pinnedContexts: mergePendingAttachments(
            target.draft.pinnedContexts,
            badges,
          ),
        });
      }
      toast.success(
        attachedCount === 1
          ? `Attached ${singleCitekey} to chat`
          : `Attached ${attachedCount} references to chat`,
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Failed to attach Zotero reference",
      );
    } finally {
      setIsAttaching(false);
    }
  }, [
    selectedItems,
    isAttaching,
    getItemDetails,
    onOpenChange,
    projectRoot,
    targetChatId,
  ]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (
        !enabled ||
        !connected ||
        activeTab !== "cite" ||
        event.nativeEvent.isComposing
      ) {
        return;
      }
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

      if (event.key === " " && isInList && !isInteractiveChild && activeItem) {
        event.preventDefault();
        if (!event.repeat) toggleItemSelection(activeItem);
        return;
      }

      if (
        event.key === "Enter" &&
        (isInSearchInput || (isInList && !isInteractiveChild)) &&
        selectedItems.length > 0
      ) {
        event.preventDefault();
        void handleAddToBib();
      }
    },
    [
      enabled,
      connected,
      activeTab,
      results.length,
      activeItem,
      toggleItemSelection,
      selectedItems.length,
      handleAddToBib,
    ],
  );

  const openInZoteroTarget = activeItem
    ? resolveZoteroItemOpenTarget(activeItem.libraryId, activeItem.key, status)
    : null;
  const displayCount = isEmptyCustomScope ? 0 : totalResults;
  const papersCountLabel = `${displayCount} ${displayCount === 1 ? "paper" : "papers"}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="wide"
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        onInteractOutside={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("[data-sonner-toast] [data-action]")
          ) {
            event.preventDefault();
          }
        }}
        className="gap-3.5 sm:max-w-[780px]"
      >
        <DialogHeader className="min-w-0 gap-3 text-left">
          {enabled && connected ? (
            <DialogIconHeader
              leading={
                <ButtonGroup
                  aria-label="Zotero views"
                  className="flex h-8 w-max shrink-0 items-center gap-0.5 bg-foreground/[0.045] dark:bg-muted/50"
                >
                  {ZOTERO_DIALOG_TABS.map((option) => {
                    const selected = activeTab === option.value;
                    const Icon = option.icon;
                    return (
                      <Button
                        key={option.value}
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={option.label}
                        aria-pressed={selected}
                        className={cn(
                          selected
                            ? "bg-background text-foreground shadow-sm hover:bg-background dark:hover:bg-background"
                            : "text-muted-foreground hover:bg-background/70 hover:text-foreground dark:hover:bg-background/40",
                        )}
                        onClick={() => onTabChange(option.value)}
                      >
                        <Icon aria-hidden="true" />
                        {option.label}
                      </Button>
                    );
                  })}
                </ButtonGroup>
              }
            />
          ) : (
            <DialogIconHeader>
              <LibraryIcon
                className="text-muted-foreground"
                aria-hidden="true"
              />
            </DialogIconHeader>
          )}

          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 sm:flex-nowrap">
            <DialogTitle className="shrink-0">
              {!enabled || !connected
                ? "Zotero"
                : activeTab === "scope"
                  ? "Project scope"
                  : "Cite references"}
            </DialogTitle>
            {enabled &&
              connected &&
              (isEmptyCustomScope ? (
                <span className="shrink-0 text-amber-600 text-xs dark:text-amber-400">
                  No items selected
                </span>
              ) : (
                <span
                  className="min-w-0 truncate text-muted-foreground text-xs tabular-nums"
                  title={scopeSummary}
                >
                  {scopeSummary}
                </span>
              ))}
          </div>

          <DialogDescription className="sr-only">
            Set your Zotero scope and add references to a .bib file.
          </DialogDescription>
        </DialogHeader>

        {!enabled ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border/70 bg-background px-6 py-10 text-center dark:bg-muted/30">
            <div className="flex size-10 items-center justify-center rounded-full border border-border/70 bg-muted/60 text-muted-foreground">
              <LibraryIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-foreground text-sm">
                Zotero is off for this project
              </h2>
              <p className="text-muted-foreground text-xs">
                Enable Zotero to search and add references.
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
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border/70 bg-background px-6 py-10 text-center dark:bg-muted/30">
            <div className="flex size-10 items-center justify-center rounded-full border border-border/70 bg-muted/60 text-muted-foreground">
              <LibraryIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-foreground text-sm">
                {connectionState.dialogTitle}
              </h2>
              <p className="text-muted-foreground text-xs">
                {connectionState.dialogDescription}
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
                  className={cn(isLoadingStatus && "animate-spin")}
                  aria-hidden="true"
                />
                Retry
              </Button>
              {connectionState.showWebApiKeyButton && (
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
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            {/* Sliding 3-Card Stage Viewport: [Scope Selectors] -> [Papers] -> [Details] */}
            <div
              data-zotero-stage-viewport
              className="w-full min-w-0 overflow-clip"
            >
              <div
                data-zotero-stage-track
                data-active-tab={activeTab}
                className={cn(
                  "flex h-[min(56vh,430px)] w-full flex-nowrap gap-3 transition-transform duration-200 ease-out motion-reduce:transition-none",
                  activeTab === "cite"
                    ? "-translate-x-[calc((100%-12px)*0.58+12px)]"
                    : "translate-x-0",
                )}
              >
                {/* Card 1: Scope Selectors (Unified Library -> Collection Tree + Tags) */}
                <ZoteroScopeCard inactive={activeTab !== "scope"} />

                {/* Card 2: Shared Center Papers Card (Always visible — never inert) */}
                <section
                  data-zotero-card="papers"
                  aria-label="Papers in scope"
                  className={cn(
                    ZOTERO_STAGE_CARD_BASE_CLASS,
                    ZOTERO_STAGE_NARROW_CARD_CLASS,
                  )}
                >
                  <div className="flex shrink-0 items-center gap-2 border-border/60 border-b p-2">
                    <div className="relative min-w-0 flex-1">
                      <SearchIcon
                        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <Input
                        ref={searchInputRef}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search papers in scope…"
                        aria-label="Search Zotero references"
                        className={ZOTERO_DIALOG_SEARCH_INPUT_CLASS}
                      />
                      {query ? (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => {
                            setQuery("");
                            searchInputRef.current?.focus({
                              preventScroll: true,
                            });
                          }}
                          className="absolute top-1/2 right-2 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                        >
                          <XIcon className="size-3" />
                        </button>
                      ) : null}
                    </div>

                    {isSearching && (
                      <LoaderIcon
                        className="mr-1 size-3 shrink-0 animate-spin text-muted-foreground"
                        aria-label="Searching papers"
                      />
                    )}
                  </div>

                  {activeTab === "scope" ? (
                    <div className="flex h-9 w-full shrink-0 items-center justify-between gap-2 border-border/60 border-b px-3 text-xs">
                      <span className="font-medium text-muted-foreground">
                        Papers
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                        {isSearching
                          ? "Searching…"
                          : hasLoadedResults || isEmptyCustomScope
                            ? papersCountLabel
                            : ""}
                      </span>
                    </div>
                  ) : (
                    <div className="flex h-9 w-full shrink-0 items-center border-border/60 border-b text-xs">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={
                          allVisibleSelected
                            ? true
                            : someVisibleSelected
                              ? "mixed"
                              : false
                        }
                        disabled={isEmptyCustomScope || results.length === 0}
                        onClick={handleToggleSelectAllPapers}
                        className={cn(
                          "flex h-full min-w-0 flex-1 items-center gap-2 py-2 text-left text-xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50",
                          hasHiddenSelections ? "pr-1.5 pl-3" : "px-3",
                        )}
                      >
                        <CheckboxIndicator
                          checked={allVisibleSelected}
                          mixed={someVisibleSelected}
                        />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          Select All
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                          {hasLoadedResults || isEmptyCustomScope
                            ? hasHiddenSelections
                              ? `${selectedMap.size} selected · ${visibleSelectedCount} / ${results.length} shown`
                              : `${visibleSelectedCount} / ${results.length} selected`
                            : ""}
                        </span>
                      </button>
                      {hasHiddenSelections && (
                        <button
                          type="button"
                          onClick={() => setSelectedMap(new Map())}
                          className="mr-2 shrink-0 rounded px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}

                  <div
                    ref={listContainerRef}
                    {...(activeTab === "cite"
                      ? {
                          role: "listbox",
                          "aria-label": "Zotero search results",
                        }
                      : {})}
                    tabIndex={activeTab === "cite" ? 0 : -1}
                    className="app-scrollbar min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {isEmptyCustomScope ? (
                      <div className="flex h-full flex-col items-center justify-center gap-1.5 px-5 text-center">
                        <p className="font-medium text-foreground text-xs">
                          No scope selected
                        </p>
                        <p className="max-w-[240px] text-[11px] text-muted-foreground leading-relaxed">
                          Check Select All or choose a library, collection, or
                          tag on the left.
                        </p>
                      </div>
                    ) : isSearching && results.length === 0 ? (
                      <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-xs">
                        <LoaderIcon className="size-3.5 animate-spin" />
                        <span>Searching Zotero…</span>
                      </div>
                    ) : searchError && results.length === 0 ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                        <p className="text-destructive text-xs">
                          {searchError}
                        </p>
                      </div>
                    ) : results.length === 0 ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                        <p className="text-muted-foreground text-xs">
                          {query.trim()
                            ? "No matching papers."
                            : "No papers match this scope."}
                        </p>
                        {query.trim() ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setQuery("")}
                          >
                            Clear search
                          </Button>
                        ) : null}
                      </div>
                    ) : (
                      <div
                        className={cn(
                          "transition-opacity duration-150",
                          isSearching && "opacity-60",
                        )}
                      >
                        <DialogList className="[&>li]:p-0">
                          {results.map((item, index) => {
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

                            const RowBlock =
                              activeTab === "scope" ? "span" : "div";
                            const existingBibEntry = findExistingBibEntry(item);
                            const hasIndicators =
                              Boolean(existingBibEntry) ||
                              item.hasPdf ||
                              item.numChildren > 0;
                            const paperContent = (
                              <>
                                <RowBlock className="line-clamp-2 font-medium text-foreground text-xs leading-snug">
                                  {item.title || "(Untitled)"}
                                </RowBlock>
                                {(metaLine || hasIndicators) && (
                                  <RowBlock className="flex min-w-0 items-center justify-between gap-2">
                                    {metaLine ? (
                                      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                                        {metaLine}
                                      </span>
                                    ) : (
                                      <span className="min-w-0 flex-1" />
                                    )}
                                    {hasIndicators && (
                                      <span className="flex shrink-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                                        {existingBibEntry && (
                                          <span
                                            className="inline-flex shrink-0 items-center rounded-md bg-emerald-500/15 px-1.5 py-px font-medium text-[10px] text-emerald-700 dark:text-emerald-400"
                                            title={`Already in ${existingBibEntry.sourcePath}`}
                                          >
                                            In .bib
                                          </span>
                                        )}
                                        {item.hasPdf && (
                                          <span
                                            role="img"
                                            className="inline-flex items-center"
                                            title="PDF attached"
                                            aria-label="PDF attached"
                                          >
                                            <FileTextIcon
                                              className="size-3"
                                              aria-hidden="true"
                                            />
                                          </span>
                                        )}
                                        {item.numChildren > 0 && (
                                          <span
                                            className="inline-flex items-center gap-0.5 tabular-nums"
                                            title={`${item.numChildren} child ${item.numChildren === 1 ? "item" : "items"}`}
                                          >
                                            <StickyNoteIcon
                                              className="size-3"
                                              aria-hidden="true"
                                            />
                                            {item.numChildren}
                                          </span>
                                        )}
                                      </span>
                                    )}
                                  </RowBlock>
                                )}
                              </>
                            );

                            if (activeTab === "scope") {
                              return (
                                <li key={id}>
                                  <button
                                    type="button"
                                    data-zotero-item-id={id}
                                    data-scope-highlighted={
                                      scopeHighlightedId === id || undefined
                                    }
                                    onClick={() =>
                                      handleHighlightPaperInScope(index)
                                    }
                                    onDoubleClick={() =>
                                      handleSelectPaperFromScope(index)
                                    }
                                    onKeyDown={(event) => {
                                      if (
                                        event.key === "Enter" &&
                                        !event.nativeEvent.isComposing
                                      ) {
                                        event.preventDefault();
                                        handleSelectPaperFromScope(index);
                                      }
                                    }}
                                    className={cn(
                                      "flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                                      scopeHighlightedId === id
                                        ? "bg-accent/65"
                                        : "hover:bg-accent/45",
                                    )}
                                  >
                                    {paperContent}
                                  </button>
                                </li>
                              );
                            }

                            const checkboxId = `${checkboxIdPrefix}-${id}`;
                            const handleTogglePaper = () => {
                              setActiveIndex(index);
                              toggleItemSelection(item);
                            };
                            return (
                              <li key={id} role="presentation">
                                <div
                                  role="option"
                                  aria-selected={isActive}
                                  data-zotero-item-id={id}
                                  className={cn(
                                    "flex w-full items-stretch transition-colors",
                                    isActive
                                      ? "bg-accent/70"
                                      : "hover:bg-accent/40",
                                  )}
                                >
                                  <label
                                    data-zotero-select-zone
                                    htmlFor={checkboxId}
                                    className="group/select flex shrink-0 cursor-pointer items-start self-stretch py-2.5 pr-2.5 pl-3"
                                  >
                                    <span className="mt-0.5 flex">
                                      <Checkbox
                                        id={checkboxId}
                                        className="group-hover/select:[&>span]:border-foreground"
                                        checked={isChecked}
                                        onChange={handleTogglePaper}
                                        aria-label={`Select ${item.title || item.citekey}`}
                                      />
                                    </span>
                                  </label>
                                  <div
                                    data-zotero-preview-zone
                                    onClick={() => setActiveIndex(index)}
                                    className="min-w-0 flex-1 cursor-pointer space-y-1 py-2.5 pr-3 pl-0.5"
                                  >
                                    {paperContent}
                                  </div>
                                </div>
                              </li>
                            );
                          })}
                        </DialogList>
                        {hasMore && (
                          <div className="flex items-center justify-center gap-2 border-border/60 border-t px-3 py-2 text-[11px] text-muted-foreground">
                            <span>
                              Showing {results.length} of {totalResults}
                            </span>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={isLoadingMore}
                              onClick={() => void handleLoadMore()}
                            >
                              {isLoadingMore && (
                                <LoaderIcon
                                  className="animate-spin"
                                  aria-hidden="true"
                                />
                              )}
                              Load more
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </section>

                {/* Card 3: Paper Details */}
                <section
                  data-zotero-card="details"
                  aria-label="Paper details"
                  inert={activeTab !== "cite"}
                  aria-hidden={activeTab !== "cite" || undefined}
                  className={cn(
                    ZOTERO_STAGE_CARD_BASE_CLASS,
                    ZOTERO_STAGE_WIDE_CARD_CLASS,
                  )}
                >
                  <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto p-3.5">
                    {!activeItem ? (
                      <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-muted-foreground">
                        <BookOpenIcon className="size-5 opacity-40" />
                        <p className="text-xs">
                          Select a reference to preview.
                        </p>
                      </div>
                    ) : (
                      <ItemDetailPreview
                        summary={activeItem}
                        activeExistingBibEntry={findExistingBibEntry(
                          activeItem,
                        )}
                        openInZoteroTarget={openInZoteroTarget}
                        detail={displayedDetail}
                        isLoading={isLoadingDetail}
                        error={detailError}
                        abstractExpanded={abstractExpanded}
                        onToggleAbstract={() =>
                          setAbstractExpanded((prev) => !prev)
                        }
                        bibtexExpanded={bibtexExpanded}
                        onToggleBibtex={() =>
                          setBibtexExpanded((prev) => !prev)
                        }
                        copiedField={copiedField}
                        onCopy={handleCopyText}
                      />
                    )}
                  </div>
                </section>
              </div>
            </div>

            {/* Inline error banner (shared across Scope & Cite) */}
            {storeError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-1.5 text-destructive text-xs"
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

            <DialogFooter className="min-h-8 min-w-0 flex-row items-center justify-between gap-3 sm:justify-between">
              <Hint
                content={
                  sourceLabel
                    ? `Refresh from Zotero (${sourceLabel})`
                    : "Refresh from Zotero"
                }
              >
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  aria-label="Refresh from Zotero"
                  disabled={isRefreshing || isLoadingBrowse || isLoadingStatus}
                  onClick={() => void handleRefresh()}
                >
                  <RefreshCwIcon
                    className={cn(
                      (isRefreshing || isLoadingBrowse) && "animate-spin",
                    )}
                    aria-hidden="true"
                  />
                  Refresh
                </Button>
              </Hint>
              {activeTab === "scope" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenChange(false)}
                >
                  Done
                </Button>
              ) : (
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={selectedItems.length === 0 || isAttaching}
                    onClick={() => void handleAttachToChat()}
                  >
                    {isAttaching ? (
                      <LoaderIcon className="animate-spin" aria-hidden="true" />
                    ) : (
                      <MessageSquarePlusIcon aria-hidden="true" />
                    )}
                    <span>Attach to chat</span>
                  </Button>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Hint content={bibBlocker?.reason}>
                      <Button
                        type="button"
                        size="sm"
                        className={cn(
                          "min-w-0",
                          bibBlocker && "disabled:pointer-events-auto",
                        )}
                        aria-description={bibBlocker?.reason}
                        disabled={
                          selectedItems.length === 0 ||
                          isSyncing ||
                          !!bibBlocker
                        }
                        onClick={() => void handleAddToBib()}
                      >
                        {isSyncing && (
                          <LoaderIcon
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        )}
                        <span className="inline-flex min-w-0 items-center">
                          <span className="shrink-0 whitespace-pre">
                            {bibActionPrefix}
                          </span>
                          <span
                            className="max-w-[160px] truncate"
                            title={resolvedBibPath}
                          >
                            {bibBasename}
                          </span>
                        </span>
                      </Button>
                    </Hint>
                    <Popover open={bibMenuOpen} onOpenChange={setBibMenuOpen}>
                      <Hint
                        content={
                          bibMenuOpen
                            ? undefined
                            : `Bibliography options · ${resolvedBibPath}`
                        }
                      >
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Bibliography options (${resolvedBibPath})`}
                            disabled={isSyncing}
                          >
                            <FileSlidersIcon
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </Button>
                        </PopoverTrigger>
                      </Hint>
                      <PopoverContent
                        side="top"
                        align="end"
                        sideOffset={8}
                        collisionPadding={8}
                        aria-label="Bibliography options"
                        onCloseAutoFocus={(event) => event.preventDefault()}
                        className="w-64 max-w-[calc(100vw-1rem)] p-1"
                      >
                        <PopupHeader>
                          <FileSlidersIcon
                            className="size-3.5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <h2>Bibliography</h2>
                        </PopupHeader>
                        <PopupSeparator />
                        <div className="px-2 py-1.5">
                          <div className="mb-1 font-medium text-muted-foreground text-xs">
                            Target .bib
                          </div>
                          <div
                            role="radiogroup"
                            aria-label="Target .bib"
                            className="app-scrollbar max-h-44 space-y-0.5 overflow-y-auto"
                          >
                            {bibPaths.map((bibPath) => {
                              const isSelected = bibPath === resolvedBibPath;
                              const sources = sourcesFor(bibPath);
                              return (
                                <button
                                  key={bibPath}
                                  type="button"
                                  role="radio"
                                  aria-checked={isSelected}
                                  onClick={() => void setTargetBibPath(bibPath)}
                                  className={cn(
                                    "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors",
                                    isSelected
                                      ? "bg-accent text-accent-foreground"
                                      : "hover:bg-accent",
                                  )}
                                >
                                  <FileTextIcon
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    aria-hidden="true"
                                  />
                                  <span className="min-w-0 flex-1 truncate font-mono">
                                    {bibPath}
                                  </span>
                                  {!resolvedExists && isSelected && (
                                    <span className="shrink-0 font-sans text-[10px] text-muted-foreground">
                                      new
                                    </span>
                                  )}
                                  {sources && (
                                    <span
                                      className="max-w-[115px] shrink-0 truncate font-sans text-[11px] text-muted-foreground"
                                      title={sources.join("\n")}
                                    >
                                      in {sources[0].split(/[\\/]/).pop()}
                                      {sources.length > 1 &&
                                        ` +${sources.length - 1}`}
                                    </span>
                                  )}
                                  {isSelected && (
                                    <CheckIcon
                                      className="size-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                          {!resolvedInTex && resolvedExists && (
                            <p className="mt-1.5 px-2 text-[11px] text-muted-foreground leading-snug">
                              Not linked in any .tex file yet
                            </p>
                          )}
                        </div>
                        <PopupSeparator />
                        <div className="shrink-0 px-2 py-1.5">
                          <div className="mb-1.5 font-medium text-muted-foreground text-xs">
                            If already in .bib
                          </div>
                          <ButtonGroup
                            aria-label="If already in .bib"
                            className="flex gap-1"
                          >
                            <Hint side="bottom" content={SKIP_HINT}>
                              <button
                                type="button"
                                aria-pressed={duplicateBehavior === "skip"}
                                className={cn(
                                  "flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1.5 font-medium text-xs transition-colors motion-reduce:transition-none",
                                  duplicateBehavior === "skip"
                                    ? "bg-background text-foreground shadow-sm"
                                    : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                                )}
                                onClick={() =>
                                  void setDuplicateBehavior("skip")
                                }
                              >
                                <CornerUpRightIcon
                                  className="size-3 shrink-0"
                                  aria-hidden="true"
                                />
                                Skip
                              </button>
                            </Hint>
                            <Hint side="bottom" content={UPDATE_HINT}>
                              <button
                                type="button"
                                aria-pressed={duplicateBehavior === "update"}
                                className={cn(
                                  "flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1.5 font-medium text-xs transition-colors motion-reduce:transition-none",
                                  duplicateBehavior === "update"
                                    ? "bg-background text-destructive shadow-sm"
                                    : "text-muted-foreground hover:bg-background/70 hover:text-destructive",
                                )}
                                onClick={() =>
                                  void setDuplicateBehavior("update")
                                }
                              >
                                <ReplaceIcon
                                  className="size-3 shrink-0"
                                  aria-hidden="true"
                                />
                                Update
                              </button>
                            </Hint>
                          </ButtonGroup>
                        </div>
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ItemDetailPreview({
  summary,
  activeExistingBibEntry,
  openInZoteroTarget,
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
  activeExistingBibEntry: ProjectCitationEntry | undefined;
  openInZoteroTarget: ReturnType<typeof resolveZoteroItemOpenTarget>;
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
          <div className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 py-0.5 pr-1 pl-2 font-mono text-[11px] text-foreground">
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

          {activeExistingBibEntry && (
            <span
              className="inline-flex h-6 items-center rounded-md bg-emerald-500/15 px-2 font-medium text-[11px] text-emerald-700 dark:text-emerald-400"
              title={`Present in ${activeExistingBibEntry.sourcePath}:${activeExistingBibEntry.line}`}
            >
              In {activeExistingBibEntry.sourcePath.split(/[\\/]/).pop()}
            </span>
          )}

          {doiUrl && (
            <button
              type="button"
              onClick={() => void openExternal(doiUrl)}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>DOI</span>
              <ExternalLinkIcon className="size-2.5" />
            </button>
          )}

          {externalUrl && (
            <button
              type="button"
              onClick={() => void openExternal(externalUrl)}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>Link</span>
              <ExternalLinkIcon className="size-2.5" />
            </button>
          )}

          {pdfUrl && (
            <button
              type="button"
              onClick={() => void openExternal(pdfUrl)}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <FileTextIcon className="size-2.5" />
              <span>PDF</span>
            </button>
          )}

          {openInZoteroTarget && (
            <Hint
              content={
                openInZoteroTarget.target === "web"
                  ? "Open in Zotero Web"
                  : "Open in Zotero Desktop"
              }
            >
              <button
                type="button"
                onClick={() => void openExternal(openInZoteroTarget.url)}
                className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <ExternalLinkIcon className="size-2.5" />
                <span>Zotero</span>
              </button>
            </Hint>
          )}
        </div>

        {item.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {item.tags.map((tag) => (
              <Badge
                key={tag}
                variant="outline"
                className="h-5 border-border/60 px-1.5 font-normal text-[10px] text-muted-foreground"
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
