import {
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
} from "@codemirror/search";
import {
  Annotation,
  type EditorState,
  type Extension,
  RangeSetBuilder,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { SearchScope } from "@/lib/preview-search";
import type { AppAction } from "@/hooks/use-app-actions";

export interface SearchRange {
  from: number;
  to: number;
}

export interface EditorSearchState {
  findText: string;
  replaceText: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  showReplace: boolean;
  preserveCase: boolean;
  findInSelection: boolean;
  scope: SearchScope;
}

export type HistoryField = "find" | "replace";
export type HistoryDirection = "up" | "down";

const SEARCH_HISTORY_LIMIT = 20;
export const SEARCH_SELECTION_SEED_WINDOW_MS = 1000;
const SEARCH_SELECTION_SEED_MAX_CHARS = 200;
const SEARCH_FOCUS_VIEWPORT_RATIO = 0.38;
export const DEFAULT_SEARCH_STATE: EditorSearchState = {
  findText: "",
  replaceText: "",
  caseSensitive: false,
  wholeWord: false,
  useRegex: false,
  showReplace: false,
  preserveCase: false,
  findInSelection: false,
  scope: "all",
};
export const EMPTY_SEARCH_QUERY = new SearchQuery({ search: "" });

export function buildSearchQuery(
  state: EditorSearchState,
  selectionScope: SearchRange | null,
): SearchQuery {
  const scope =
    state.findInSelection && selectionScope
      ? {
          from: Math.min(selectionScope.from, selectionScope.to),
          to: Math.max(selectionScope.from, selectionScope.to),
        }
      : null;

  return new SearchQuery({
    search: state.findText,
    replace: state.replaceText,
    caseSensitive: state.caseSensitive,
    wholeWord: state.wholeWord,
    regexp: state.useRegex,
    literal: !state.useRegex,
    test: scope
      ? (_match, _state, from, to) => from >= scope.from && to <= scope.to
      : undefined,
  });
}

// Both editors memoize the query, including its selection-scope predicate.
// Store endpoints in parallel arrays so frequent matches don't retain hundreds
// of thousands of cursor objects or regexp captures.
const matchCache = new WeakMap<
  SearchQuery,
  {
    doc: EditorState["doc"];
    from: number[];
    to: number[];
  }
>();

function searchMatches(state: EditorState, query: SearchQuery) {
  const cached = matchCache.get(query);
  if (cached?.doc === state.doc) return cached;

  const from: number[] = [];
  const to: number[] = [];
  if (query.valid) {
    const cursor = query.getCursor(state);
    for (let step = cursor.next(); !step.done; step = cursor.next()) {
      from.push(step.value.from);
      to.push(step.value.to);
    }
  }
  const matches = { doc: state.doc, from, to };
  matchCache.set(query, matches);
  return matches;
}

// Cursor matches are non-overlapping, so both endpoints are ordered.
function lowerBound(positions: number[], pos: number) {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (positions[mid] < pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function countSearchMatches(
  editorState: EditorState,
  query: SearchQuery,
): number {
  return searchMatches(editorState, query).from.length;
}

export function getCurrentMatchIndex(
  editorState: EditorState,
  query: SearchQuery,
  selection: SearchRange,
): number {
  const { from, to } = searchMatches(editorState, query);
  const index = lowerBound(from, selection.from);
  return from[index] === selection.from && to[index] === selection.to
    ? index + 1
    : 0;
}

export function getNextMatch(
  editorState: EditorState,
  query: SearchQuery,
  startPos: number,
): SearchRange | null {
  const { from, to } = searchMatches(editorState, query);
  if (!from.length) return null;
  const index = lowerBound(from, startPos);
  // A manually placed caret inside a match can start an overlapping
  // match absent from the list (e.g. "aa" in "aaa" at offset 1).
  if (index && to[index - 1] > startPos) {
    const next = query.getCursor(editorState, startPos).next();
    const result = next.done
      ? query.getCursor(editorState, 0, startPos).next()
      : next;
    return result.done
      ? null
      : { from: result.value.from, to: result.value.to };
  }
  const next = index === from.length ? 0 : index;
  return { from: from[next], to: to[next] };
}

export function getPreviousMatch(
  editorState: EditorState,
  query: SearchQuery,
  startPos: number,
): SearchRange | null {
  const { from, to } = searchMatches(editorState, query);
  if (!from.length) return null;
  const previous = (lowerBound(to, startPos + 1) || to.length) - 1;
  return { from: from[previous], to: to[previous] };
}

function scrollSearchFocusIntoView(
  view: EditorView,
  pos: number,
  bottomInset = 0,
): void {
  const scroll = view.scrollDOM;
  const maxScrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);

  const apply = () => {
    const block = view.lineBlockAt(pos);
    const desiredTop =
      block.top -
      Math.max(0, scroll.clientHeight - bottomInset) *
        SEARCH_FOCUS_VIEWPORT_RATIO +
      block.height / 2;
    const nextScrollTop = Math.max(0, Math.min(maxScrollTop, desiredTop));
    scroll.scrollTop = nextScrollTop;
  };

  requestAnimationFrame(() => {
    apply();
    requestAnimationFrame(apply);
  });
}

const searchSelection = Annotation.define<boolean>();
// Keep the selection's origin when the editor regains focus without a new selection.
export const searchSelectionField = StateField.define<boolean>({
  create: () => false,
  update(previous, transaction) {
    if (!transaction.selection) return previous;
    return (
      transaction.annotation(searchSelection) === true ||
      transaction.isUserEvent("input.replace")
    );
  },
});

export function selectSearchMatch(
  view: EditorView,
  match: SearchRange,
  bottomInset = 0,
) {
  view.dispatch({
    selection: { anchor: match.from, head: match.to },
    annotations: searchSelection.of(true),
  });
  scrollSearchFocusIntoView(view, match.from, bottomInset);
}

export function pushHistoryEntry(
  entries: string[],
  nextValue: string,
): string[] {
  const trimmed = nextValue.trim();
  if (!trimmed) return entries;
  const deduped = [trimmed, ...entries.filter((entry) => entry !== trimmed)];
  return deduped.slice(0, SEARCH_HISTORY_LIMIT);
}

export function normalizeSearchSeed(value: string): string {
  if (!value) return "";
  if (value.trim().length === 0) return "";
  if (value.length > SEARCH_SELECTION_SEED_MAX_CHARS) return "";
  return value;
}

function applyPreserveCase(matchText: string, replaceText: string): string {
  if (!replaceText) return replaceText;
  if (matchText.toUpperCase() === matchText && /[A-Z]/i.test(matchText)) {
    return replaceText.toUpperCase();
  }
  if (matchText.toLowerCase() === matchText && /[A-Z]/i.test(matchText)) {
    return replaceText.toLowerCase();
  }
  if (/^[A-Z][a-z0-9]+$/.test(matchText)) {
    return (
      replaceText.charAt(0).toUpperCase() + replaceText.slice(1).toLowerCase()
    );
  }
  return replaceText;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const selectionExactHighlight = Decoration.mark({ class: "cm-selectionMatch" });
const selectionActiveHighlight = Decoration.mark({
  class: "cm-selectionMatchActive",
});
const selectionVariantHighlight = Decoration.mark({
  class: "cm-selectionMatchVariant",
});

function buildSelectionHighlights(
  view: EditorView,
  includeActiveSelection: boolean,
  useSearchQuery: boolean,
): DecorationSet {
  const { state } = view;
  if (useSearchQuery) {
    const query = getSearchQuery(state);
    if (!query.search || !query.valid) {
      return Decoration.none;
    }

    const selection = state.selection.main;
    const builder = new RangeSetBuilder<Decoration>();
    const matches = searchMatches(state, query);
    let index = 0;
    for (const range of view.visibleRanges) {
      index = Math.max(index, lowerBound(matches.to, range.from + 1));
      while (index < matches.from.length && matches.from[index] < range.to) {
        const from = matches.from[index];
        const to = matches.to[index++];
        if (from === to) continue;
        const active = from === selection.from && to === selection.to;
        if (!includeActiveSelection && active) continue;
        builder.add(
          from,
          to,
          active ? selectionActiveHighlight : selectionExactHighlight,
        );
      }
    }

    return builder.finish();
  }

  const selection = state.selection.main;
  if (selection.empty || state.selection.ranges.length !== 1) {
    return Decoration.none;
  }

  const selectedText = state.sliceDoc(selection.from, selection.to);
  if (!selectedText || selectedText.length > 200) {
    return Decoration.none;
  }
  if (!/[\p{L}\p{N}]/u.test(selectedText)) {
    return Decoration.none;
  }

  const pattern = new RegExp(escapeRegExp(selectedText), "gi");
  const docText = state.doc.toString();
  const builder = new RangeSetBuilder<Decoration>();
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(docText))) {
    const from = match.index;
    const to = from + match[0].length;
    const isActiveSelection = from === selection.from && to === selection.to;
    if (!includeActiveSelection && isActiveSelection) {
      continue;
    }
    const isExactCase = match[0] === selectedText;
    const decoration = isActiveSelection
      ? selectionActiveHighlight
      : isExactCase
        ? selectionExactHighlight
        : selectionVariantHighlight;
    builder.add(from, to, decoration);

    // Guard against zero-length regex loops.
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
    }
  }

  return builder.finish();
}

export function createSelectionCaseAwareHighlights(
  includeActiveSelection: boolean,
  useSearchQuery: boolean,
): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildSelectionHighlights(
          view,
          includeActiveSelection,
          useSearchQuery,
        );
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          (useSearchQuery &&
            (update.viewportChanged ||
              getSearchQuery(update.startState) !==
                getSearchQuery(update.state)))
        ) {
          this.decorations = buildSelectionHighlights(
            update.view,
            includeActiveSelection,
            useSearchQuery,
          );
        }
      }
    },
    {
      decorations: (value) => value.decorations,
    },
  );
}

export const editorSearchExtensions = [search(), searchSelectionField];

export function selectClosestEditorSearchMatch(
  view: EditorView,
  query: SearchQuery,
  bottomInset = 0,
) {
  const selected = view.state.selection.main;
  if (getCurrentMatchIndex(view.state, query, selected) > 0) {
    scrollSearchFocusIntoView(view, selected.from, bottomInset);
  } else {
    const next = getNextMatch(view.state, query, selected.to);
    if (next) selectSearchMatch(view, next, bottomInset);
  }
}

export function replaceEditorSearchMatch(
  view: EditorView,
  query: SearchQuery,
  state: EditorSearchState,
  bottomInset = 0,
) {
  if (!state.preserveCase || state.useRegex) {
    replaceNext(view);
    return;
  }
  const match = getNextMatch(view.state, query, view.state.selection.main.to);
  if (!match) return;
  const matchedText = view.state.sliceDoc(match.from, match.to);
  const replacement = applyPreserveCase(matchedText, state.replaceText);
  const anchor = match.from + replacement.length;
  view.dispatch({
    changes: { from: match.from, to: match.to, insert: replacement },
    selection: { anchor, head: anchor },
  });
  scrollSearchFocusIntoView(view, anchor, bottomInset);
}

export function replaceAllEditorSearchMatches(
  view: EditorView,
  query: SearchQuery,
  state: EditorSearchState,
) {
  if (!state.preserveCase || state.useRegex) {
    replaceAll(view);
    return;
  }
  const matches = searchMatches(view.state, query);
  if (!matches.from.length) return;
  view.dispatch({
    changes: matches.from.map((from, i) => ({
      from,
      to: matches.to[i],
      insert: applyPreserveCase(
        view.state.sliceDoc(from, matches.to[i]),
        state.replaceText,
      ),
    })),
  });
}

export function focusEditorSearchInput(bar: HTMLElement | null) {
  const input = bar?.querySelector<HTMLInputElement>(
    'input[aria-label="Search"]',
  );
  input?.focus({ preventScroll: true });
  input?.select();
}

export function editorSearchShortcut(
  event: KeyboardEvent,
  view: EditorView | null,
  searchBar: HTMLElement | null,
  open: (showReplace: boolean) => void,
) {
  if (!(event.metaKey || event.ctrlKey)) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  // The workspace and Guided drawer can share the editor's panel.
  if (!view?.dom.contains(target) && !searchBar?.contains(target)) return;
  if (event.key !== "f" && event.key !== "h") return;
  event.preventDefault();
  open(event.key === "h");
}

export function editorSearchActions(
  open: (showReplace: boolean) => void,
  visible: boolean,
  findEnabled: boolean,
  replaceEnabled: boolean,
): AppAction[] {
  return [
    {
      id: "find",
      label: "Find…",
      run: () => open(false),
      visible,
      enabled: findEnabled,
      shortcut: "Mod+KeyF",
      menu: { group: "Edit", section: 1, order: 0 },
    },
    {
      id: "replace",
      label: "Find and Replace…",
      run: () => open(true),
      visible,
      enabled: replaceEnabled,
      shortcut: "Mod+Alt+KeyF",
      menu: { group: "Edit", section: 1, order: 1 },
    },
  ];
}

export function editorFindSignature(
  state: EditorSearchState,
  scope: SearchRange | null,
) {
  return JSON.stringify({
    findText: state.findText,
    caseSensitive: state.caseSensitive,
    wholeWord: state.wholeWord,
    useRegex: state.useRegex,
    findInSelection: state.findInSelection,
    scopeFrom: scope?.from ?? null,
    scopeTo: scope?.to ?? null,
  });
}

export function getSearchHistoryStep(
  entries: string[],
  index: number,
  draft: string,
  value: string,
  direction: HistoryDirection,
) {
  if (!entries.length) return null;
  if (direction === "up") {
    const next = Math.min(index + 1, entries.length - 1);
    return {
      index: next,
      draft: index < 0 ? value : draft,
      value: entries[next] ?? value,
    };
  }
  if (index < 0) return null;
  return index === 0
    ? { index: -1, draft, value: draft }
    : { index: index - 1, draft, value: entries[index - 1] ?? value };
}
