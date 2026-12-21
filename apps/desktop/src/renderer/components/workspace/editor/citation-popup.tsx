import { EditorView } from "@codemirror/view";
import { FileTextIcon, LoaderIcon } from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import {
  PopupSeparator,
  popupSurfaceClassName,
} from "@/components/ui/popup-surface";
import { projectBibPaths, resolveTargetBibPath } from "@/lib/bibliography";
import {
  buildProjectCitationIndex,
  getCitationContextAtCursor,
  getCitationKeyAtPosition,
  matchCitationEntries,
  type BibliographyCache,
  type CitationContext,
  type ProjectCitationEntry,
} from "@/lib/citation-index";
import { cn } from "@/lib/utils";
import type { ZoteroItemSummary } from "@/lib/zotero-api";
import {
  findProjectCitationForZoteroItem,
  formatAuthorsShort,
} from "@/lib/zotero-scope";
import { checkWorkspaceOperation } from "@/lib/extensions/workspace-guard";
import {
  useDocumentStore,
  getWorkspaceMutationSnapshot,
} from "@/stores/document-store";
import { useZoteroStore } from "@/stores/zotero-store";
import {
  showZoteroBibMergeToast,
  type OpenZoteroQuickCiteDetail,
} from "../zotero-dialog";
import { animateEditorPopup } from "./popup-animation";

export interface CitationControls {
  update: () => void;
  key: (key: string) => boolean;
}

type Candidate = ProjectCitationEntry | ZoteroItemSummary;
type Hover = NonNullable<ReturnType<typeof getCitationKeyAtPosition>>;

// Start on a complete line so the parser sees any preceding comment marker.
function citationAt<T extends CitationContext | Hover>(
  view: EditorView,
  pos: number,
  parse: (text: string, pos: number) => T | null,
): T | null {
  const { doc } = view.state;
  const start = doc.lineAt(Math.max(0, pos - 4096)).from;
  const end = Math.min(doc.length, pos + 2048);
  const result = parse(doc.sliceString(start, end), pos - start);
  if (!result || !start) return result;
  result.from += start;
  result.to += start;
  if ("braceFrom" in result) {
    result.braceFrom += start;
    result.braceTo += start;
  }
  return result;
}

function basename(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

function groupBySource(matches: ProjectCitationEntry[], query: string) {
  const sources = new Map<string, ProjectCitationEntry[]>();
  const counts = new Map<string, number>();
  for (const entry of matches) {
    const path = entry.sourcePath;
    const group = sources.get(path);
    if (group) {
      group.push(entry);
    } else {
      sources.set(path, [entry]);
      const name = basename(path).toLowerCase();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }

  // Keep the best match's group first when searching.
  const groups = Array.from(sources);
  if (!query.trim()) {
    groups.sort(
      ([aPath, a], [bPath, b]) =>
        Number(b[0].referenced) - Number(a[0].referenced) ||
        Number(a[0].entryType === "bibitem") -
          Number(b[0].entryType === "bibitem") ||
        basename(aPath).localeCompare(basename(bPath), undefined, {
          sensitivity: "base",
        }) ||
        aPath.localeCompare(bPath),
    );
  }
  let offset = 0;
  return groups.map(([sourcePath, entries]) => {
    const name = basename(sourcePath);
    const label = counts.get(name.toLowerCase()) === 1 ? name : sourcePath;
    const start = offset;
    offset += entries.length;
    return { sourcePath, label, entries, start };
  });
}

function metadata(entry: Candidate) {
  return [formatAuthorsShort(entry.authors), entry.year, entry.venue]
    .filter(Boolean)
    .join(" · ");
}

function useZoteroMatches(query: string | null) {
  const scope = useZoteroStore((s) => s.projectConfig?.scope);
  const root = useZoteroStore((s) => s.activeProjectRoot);
  const requestId = useRef(0);
  const [items, setItems] = useState<ZoteroItemSummary[] | null>(null);
  useLayoutEffect(() => {
    setItems(null);
    if (query === null) return;
    const id = ++requestId.current;
    const timer = window.setTimeout(async () => {
      try {
        const result = await useZoteroStore.getState().searchItems({
          scopeMode: "project",
          query: query.trim() || undefined,
          limit: 15,
          offset: 0,
        });
        if (id === requestId.current) setItems(result.items);
      } catch {
        if (id === requestId.current) setItems([]);
      }
    }, 180);
    return () => {
      requestId.current++;
      window.clearTimeout(timer);
    };
  }, [query, scope, root]);
  return items;
}

function editorBlocked(view: EditorView) {
  return (
    checkWorkspaceOperation("editor-mutate", {
      editorReadOnly: view.state.readOnly,
      editorEditable: view.state.facet(EditorView.editable),
    }).length > 0
  );
}

function insertKey(view: EditorView, from: number, to: number, insert: string) {
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
    userEvent: "input.complete",
  });
}

async function mergeCitation(
  view: EditorView,
  from: number,
  to: number,
  item: ZoteroItemSummary,
) {
  const { activeFileId, projectRoot } = useDocumentStore.getState();
  const { workspaceGeneration } = getWorkspaceMutationSnapshot();
  const beforeText = view.state.sliceDoc(from, to);
  const { doc, selection } = view.state;
  const focused = view.hasFocus;
  const { libraryId, key, citekey } = item;
  let outcome;
  try {
    outcome = await useZoteroStore
      .getState()
      .mergeItemsIntoBib([{ libraryId, key }]);
    if (!outcome)
      throw new Error(
        useZoteroStore.getState().error || "Zotero sync unavailable",
      );
  } catch (error) {
    toast.error("Could not update project .bib", {
      description: String(error),
    });
    return;
  }
  showZoteroBibMergeToast(outcome);
  const finalKey = outcome.itemKeyMap[`${libraryId}:${key}`] ?? citekey;
  const current = useDocumentStore.getState();
  if (
    view.dom.isConnected &&
    (!focused || view.hasFocus) &&
    !editorBlocked(view) &&
    current.activeFileId === activeFileId &&
    current.projectRoot === projectRoot &&
    getWorkspaceMutationSnapshot().workspaceGeneration ===
      workspaceGeneration &&
    view.state.doc === doc &&
    view.state.selection.eq(selection) &&
    to <= view.state.doc.length &&
    view.state.sliceDoc(from, to) === beforeText
  ) {
    insertKey(view, from, to, finalKey);
  } else {
    toast.info(`Added ${finalKey} to ${outcome.targetBibPath}`, {
      description:
        "The editor changed before insertion. Insert the citation again where you want it.",
    });
  }
}

function positionPopup(dom: HTMLElement, view: EditorView, pos: number) {
  const rect = view.coordsAtPos(pos);
  if (!rect) {
    dom.style.visibility = "hidden";
    return;
  }
  dom.style.visibility = "";
  const { offsetWidth: width, offsetHeight: height } = dom;
  const above =
    rect.bottom + height + 12 > window.innerHeight &&
    rect.top > window.innerHeight - rect.bottom;
  dom.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  dom.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, above ? rect.top - height - 4 : rect.bottom + 4))}px`;
}

export function CitationPopup({
  view,
  editable,
  controls,
}: {
  view: EditorView;
  editable: boolean;
  controls: RefObject<CitationControls | null>;
}) {
  const files = useDocumentStore((s) => s.files);
  const activeFileId = useDocumentStore((s) => s.activeFileId);
  const config = useZoteroStore((s) => s.projectConfig);
  const status = useZoteroStore((s) => s.status);
  const [context, setContext] = useState<CitationContext | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [active, setActive] = useState(0);
  const merging = useRef(false);
  const dismissed = useRef<number | null>(null);
  const reopenFrame = useRef<number | null>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const hoveringCard = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);

  const bibCache = useMemo<BibliographyCache>(() => new WeakMap(), []);
  const completion = editable ? context : null;
  const needed = !!(completion || hover);
  const index = useMemo(
    () => (needed ? buildProjectCitationIndex(files, bibCache) : null),
    [files, needed, bibCache],
  );
  const local = useMemo(
    () =>
      completion && index
        ? matchCitationEntries(
            index.entries,
            completion.query,
            completion.existingKeys,
          )
        : [],
    [completion, index],
  );
  const localGroups = useMemo(
    () => groupBySource(local, completion?.query ?? ""),
    [local, completion?.query],
  );
  const zotero =
    (status?.extensionEnabled ?? true) &&
    !!config?.enabled &&
    !!status?.connected;
  const items = useZoteroMatches(
    zotero && completion ? completion.query : null,
  );
  const remote =
    (zotero && completion ? items : null)?.filter((item) => {
      const mapped = config?.itemKeyMap?.[`${item.libraryId}:${item.key}`];
      return (
        item.citekey &&
        !findProjectCitationForZoteroItem(index, config?.itemKeyMap, item) &&
        !(mapped && completion?.existingKeys.has(mapped)) &&
        !completion?.existingKeys.has(item.citekey)
      );
    }) ?? [];
  const showTarget = remote.length > 0;
  const targetBibPath = useMemo(() => {
    if (!showTarget) return "";
    const activeFile = files.find((f) => f.id === activeFileId);
    const activeTexContent =
      activeFile &&
      (activeFile.type === "tex" ||
        activeFile.relativePath.toLowerCase().endsWith(".tex"))
        ? activeFile.content
        : undefined;
    return resolveTargetBibPath(config?.targetBibPath, files, activeTexContent);
  }, [showTarget, files, activeFileId, config?.targetBibPath]);
  const targetBibLabel = useMemo(() => {
    if (!targetBibPath) return "";
    const name = basename(targetBibPath);
    const duplicate = projectBibPaths(files).some(
      (path) =>
        path !== targetBibPath &&
        basename(path).toLowerCase() === name.toLowerCase(),
    );
    return duplicate ? targetBibPath : name;
  }, [files, targetBibPath]);
  const candidates: Candidate[] = [
    ...localGroups.flatMap((group) => group.entries),
    ...remote,
  ];
  const hasAnySource = zotero || (index?.entries.length ?? 0) > 0;
  const open =
    !!completion &&
    hasAnySource &&
    (zotero || !!local.length || !!completion.query);
  const current = active < candidates.length ? active : 0;

  function cancelHoverTimers() {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    openTimer.current = undefined;
    closeTimer.current = undefined;
  }

  function hideHover() {
    cancelHoverTimers();
    setHover(null);
  }

  function startCloseTimer() {
    if (closeTimer.current !== undefined) return;
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined;
      if (!hoveringCard.current) setHover(null);
    }, 180);
  }

  function update(force = false) {
    hideHover();
    const { state } = view;
    const cursor = state.selection.main;
    const next =
      editable &&
      cursor.empty &&
      state.selection.ranges.length === 1 &&
      !state.readOnly &&
      state.facet(EditorView.editable) &&
      !view.composing
        ? citationAt(view, cursor.head, getCitationContextAtCursor)
        : null;
    if (force || !next || next.from !== dismissed.current)
      dismissed.current = null;
    setContext(dismissed.current === null ? next : null);
    setActive(0);
    return !!next;
  }

  function dismiss() {
    dismissed.current = completion?.from ?? null;
    setContext(null);
  }

  useEffect(() => {
    return () => {
      if (reopenFrame.current !== null)
        window.cancelAnimationFrame(reopenFrame.current);
    };
  }, []);

  function openTargetBibPicker() {
    const { activeFileId: originFileId, projectRoot: originProjectRoot } =
      useDocumentStore.getState();
    const initialQuery = completion?.query.trim() || undefined;
    dismiss();

    function onClose() {
      if (reopenFrame.current !== null)
        window.cancelAnimationFrame(reopenFrame.current);
      reopenFrame.current = window.requestAnimationFrame(() => {
        reopenFrame.current = null;
        if (!view.dom.isConnected || view.state.readOnly) return;
        const current = useDocumentStore.getState();
        if (
          current.activeFileId !== originFileId ||
          current.projectRoot !== originProjectRoot
        )
          return;
        view.focus();
        controls.current?.key("Ctrl-Space");
      });
    }

    window.dispatchEvent(
      new CustomEvent<OpenZoteroQuickCiteDetail>(
        "catalex-open-zotero-quick-cite",
        { detail: { initialQuery, openTargetBibPicker: true, onClose } },
      ),
    );
  }

  function accept(entry: Candidate) {
    if (!completion || merging.current || view.composing || editorBlocked(view))
      return;
    const { from, to } = completion;
    dismiss();
    if ("citekey" in entry) {
      merging.current = true;
      void mergeCitation(view, from, to, entry).finally(() => {
        merging.current = false;
      });
    } else {
      insertKey(view, from, to, entry.key);
    }
  }

  useLayoutEffect(() => {
    controls.current = {
      update,
      key(key) {
        if (view.composing) return false;
        if (key === "Ctrl-Space") return update(true);
        if (!open) return false;
        if (key === "Escape") dismiss();
        else if (!candidates.length) return false;
        else if (key === "Enter" || key === "Tab") accept(candidates[current]);
        else
          setActive(
            (current + (key === "ArrowDown" ? 1 : -1) + candidates.length) %
              candidates.length,
          );
        return true;
      },
    };
    return () => {
      controls.current = null;
    };
  });

  useEffect(() => {
    const content = view.contentDOM;
    function leaveKey() {
      window.clearTimeout(openTimer.current);
      openTimer.current = undefined;
      if (hover) startCloseTimer();
    }
    function leave(event: MouseEvent) {
      if (
        event.relatedTarget instanceof Node &&
        surface.current?.contains(event.relatedTarget)
      ) {
        cancelHoverTimers();
        return;
      }
      leaveKey();
    }
    function move(event: MouseEvent) {
      if (open) return;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return leaveKey();
      // posAtCoords reports the nearest caret, including the right half of the last letter.
      const caret = view.coordsAtPos(pos);
      const hit = caret && caret.left > event.clientX ? pos - 1 : pos;
      const nextKey = citationAt(view, hit, getCitationKeyAtPosition);
      if (!nextKey) return leaveKey();
      cancelHoverTimers();
      if (hover && nextKey.from === hover.from && nextKey.to === hover.to)
        return;
      openTimer.current = window.setTimeout(
        () => {
          openTimer.current = undefined;
          setHover(nextKey);
        },
        hover ? 120 : 220,
      );
    }
    function blur() {
      hideHover();
      setContext(null);
    }
    function endComposition() {
      update();
    }
    content.addEventListener("mousemove", move);
    content.addEventListener("mouseleave", leave);
    content.addEventListener("keydown", hideHover, true);
    content.addEventListener("blur", blur);
    content.addEventListener("compositionend", endComposition);
    view.scrollDOM.addEventListener("scroll", hideHover);
    return () => {
      content.removeEventListener("mousemove", move);
      content.removeEventListener("mouseleave", leave);
      content.removeEventListener("keydown", hideHover, true);
      content.removeEventListener("blur", blur);
      content.removeEventListener("compositionend", endComposition);
      view.scrollDOM.removeEventListener("scroll", hideHover);
    };
  }, [view, open, hover, editable]);

  // Use native events on both sides of the portal. React's synthetic enter
  // can run before the editor's native leave and strand a close timer.
  useEffect(() => {
    const card = surface.current;
    if (!card) return;
    function enter() {
      hoveringCard.current = true;
      cancelHoverTimers();
    }
    function leave() {
      hoveringCard.current = false;
      if (!open) startCloseTimer();
    }
    card.addEventListener("mouseenter", enter);
    card.addEventListener("mouseleave", leave);
    return () => {
      hoveringCard.current = false;
      card.removeEventListener("mouseenter", enter);
      card.removeEventListener("mouseleave", leave);
    };
  }, [open, !!hover]);

  useEffect(() => cancelHoverTimers, [view]);

  const anchor = open ? completion.from : hover?.from;
  useLayoutEffect(() => {
    const dom = surface.current;
    if (!dom || anchor === undefined) return;
    const position = () => positionPopup(dom, view, anchor);
    position();
    view.scrollDOM.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    return () => {
      view.scrollDOM.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    };
  }, [view, anchor, open, candidates.length, localGroups, hover, items]);
  useLayoutEffect(() => {
    const dom = surface.current;
    if (!dom) return;
    dom.style.opacity = "0";
    const animation = animateEditorPopup(dom, true, null);
    return () => animation?.cancel();
  }, [open, !!hover]);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest" });
  }, [current, completion, candidates.length]);

  if (!open && !hover) return null;

  function row(entry: Candidate, i: number) {
    const external = "citekey" in entry;
    const key = external ? entry.citekey : entry.key;
    const meta = metadata(entry);
    return (
      <button
        type="button"
        data-citation-candidate=""
        key={external ? `z:${entry.libraryId}:${entry.key}` : key}
        ref={i === current ? selected : null}
        tabIndex={-1}
        onMouseMove={() => setActive(i)}
        onClick={() => accept(entry)}
        className={cn(
          "block w-full rounded-lg px-2.5 py-1.5 text-left",
          i === current && "bg-accent text-accent-foreground",
        )}
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs">
            {entry.title || key}
          </span>
          {entry.title && (
            <span className="max-w-[48%] shrink-0 truncate font-mono text-[10px] text-muted-foreground">
              {key}
            </span>
          )}
        </span>
        {meta && (
          <span className="block truncate text-[11px] text-muted-foreground">
            {meta}
          </span>
        )}
      </button>
    );
  }

  function preview(key: string) {
    const entry = index?.byKey.get(key);
    if (!entry)
      return (
        <>
          <div className="truncate font-mono text-foreground text-xs">
            {key}
          </div>
          <div className="mt-0.5">Not found in project .bib</div>
        </>
      );
    const details = metadata(entry);
    function jump() {
      if (!entry) return;
      const store = useDocumentStore.getState();
      const file = store.files.find((f) => f.relativePath === entry.sourcePath);
      if (!file) return;
      hideHover();
      store.setActiveFile(file.id);
      useDocumentStore.getState().requestJumpToPosition(entry.offset, true);
    }
    return (
      <>
        <div className="line-clamp-3 font-medium text-foreground text-xs leading-snug">
          {entry.title || key}
        </div>
        {details && <div className="mt-1 line-clamp-3">{details}</div>}
        <div className="mt-2 flex items-center justify-between gap-2 border-border/50 border-t pt-1.5">
          <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
            {entry.key}
          </span>
          <button
            type="button"
            className="inline-flex max-w-[65%] shrink-0 items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            title={`Open ${entry.sourcePath}:${entry.line}`}
            onClick={jump}
          >
            <FileTextIcon className="size-3 shrink-0" />
            <span className="truncate">{basename(entry.sourcePath)}</span>
          </button>
        </div>
      </>
    );
  }

  return createPortal(
    <div
      ref={surface}
      style={{ maxHeight: "min(300px, 100vh - 16px)" }}
      data-ui-surface="popover"
      role="group"
      aria-label={open ? "Citation suggestions" : "Citation preview"}
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        popupSurfaceClassName,
        "app-scrollbar fixed z-50 max-w-[calc(100vw-16px)] overflow-y-auto text-[11px] text-muted-foreground",
        open
          ? "max-h-[300px] w-[360px]"
          : "w-max max-w-[min(340px,100vw-16px)] break-words p-3",
      )}
    >
      {open ? (
        <>
          {localGroups.map((group, index) => (
            <Fragment key={group.sourcePath}>
              {index > 0 && <PopupSeparator />}
              <div className="truncate px-2.5 py-1">{group.label}</div>
              {group.entries.map((entry, i) => row(entry, group.start + i))}
            </Fragment>
          ))}
          {zotero && (items === null || showTarget) && (
            <>
              {localGroups.length > 0 && <PopupSeparator />}
              <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                <span className="shrink-0">From Zotero</span>
                {!items ? (
                  <LoaderIcon className="size-3 animate-spin" />
                ) : (
                  <button
                    type="button"
                    tabIndex={-1}
                    title={`Adds BibTeX to ${targetBibPath} · Click to change in Zotero`}
                    className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground"
                    onClick={openTargetBibPicker}
                  >
                    → {targetBibLabel}
                  </button>
                )}
              </div>
              {remote.map((entry, i) => row(entry, i + local.length))}
            </>
          )}
          {!candidates.length && (!zotero || items) && (
            <div className="px-2.5 py-1">No matches</div>
          )}
        </>
      ) : (
        hover && preview(hover.key)
      )}
    </div>,
    document.body,
  );
}
