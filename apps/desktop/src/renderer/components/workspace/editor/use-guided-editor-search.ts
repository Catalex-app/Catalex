import { setSearchQuery } from "@codemirror/search";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildSearchQuery,
  countSearchMatches,
  DEFAULT_SEARCH_STATE,
  editorFindSignature,
  editorSearchShortcut,
  EMPTY_SEARCH_QUERY,
  focusEditorSearchInput,
  getCurrentMatchIndex,
  getNextMatch,
  getPreviousMatch,
  getSearchHistoryStep,
  normalizeSearchSeed,
  pushHistoryEntry,
  replaceAllEditorSearchMatches,
  replaceEditorSearchMatch,
  searchSelectionField,
  selectClosestEditorSearchMatch,
  selectSearchMatch,
  type HistoryDirection,
  type HistoryField,
  type SearchRange,
} from "./editor-search";
import { useEditorSearchBarMotion } from "./search-panel";

export function useGuidedEditorSearch(
  view: EditorView | null,
  editorState: EditorState | null,
  replaceAvailable: boolean,
  overlayInset: number,
) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(DEFAULT_SEARCH_STATE);
  const [selectionScope, setSelectionScope] = useState<SearchRange | null>(
    null,
  );
  const barRef = useRef<HTMLDivElement>(null);
  const history = useRef({
    find: { entries: [] as string[], index: -1, draft: "" },
    replace: { entries: [] as string[], index: -1, draft: "" },
  });

  const resetHistory = (field: HistoryField) => {
    history.current[field].index = -1;
    history.current[field].draft = "";
  };
  const recordHistory = (field: HistoryField, value: string) => {
    const item = history.current[field];
    item.entries = pushHistoryEntry(item.entries, value);
  };
  const changeText = (field: HistoryField, value: string) => {
    resetHistory(field);
    const key = field === "find" ? "findText" : "replaceText";
    setState((prev) => ({ ...prev, [key]: value }));
  };
  const navigateHistory = (
    field: HistoryField,
    direction: HistoryDirection,
  ) => {
    const item = history.current[field];
    const key = field === "find" ? "findText" : "replaceText";
    const step = getSearchHistoryStep(
      item.entries,
      item.index,
      item.draft,
      state[key],
      direction,
    );
    if (!step) return;
    item.index = step.index;
    item.draft = step.draft;
    setState((prev) => ({ ...prev, [key]: step.value }));
  };

  const query = useMemo(
    () => (open ? buildSearchQuery(state, selectionScope) : EMPTY_SEARCH_QUERY),
    [open, state, selectionScope],
  );
  const focusSearchInput = useCallback(
    () => focusEditorSearchInput(barRef.current),
    [],
  );
  const renderBar = useEditorSearchBarMotion(
    open,
    false,
    barRef,
    focusSearchInput,
  );
  const openSearch = useCallback(
    (showReplace = false) => {
      if (!view) return;
      if (open) focusSearchInput();
      const { from, to } = view.state.selection.main;
      const seed = normalizeSearchSeed(view.state.sliceDoc(from, to));
      setState((prev) => ({
        ...prev,
        findText: prev.findText || seed,
        showReplace: replaceAvailable && (showReplace || prev.showReplace),
      }));
      setOpen(true);
    },
    [view, open, replaceAvailable, focusSearchInput],
  );

  const closeSearch = () => {
    recordHistory("find", state.findText);
    recordHistory("replace", state.replaceText);
    resetHistory("find");
    resetHistory("replace");
    setOpen(false);
    setSelectionScope(null);
    setState((prev) => ({ ...prev, findInSelection: false }));
    view?.focus();
  };
  useEffect(() => {
    if (!view) return;
    const onKeyDown = (event: KeyboardEvent) => {
      editorSearchShortcut(
        event,
        view,
        open ? barRef.current : null,
        openSearch,
      );
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, open, openSearch]);

  useEffect(() => {
    view?.dispatch({ effects: setSearchQuery.of(query) });
  }, [view, query]);

  const previousMatchQuery = useRef<
    { view: EditorView; signature: string } | undefined
  >(undefined);
  const signature = editorFindSignature(state, selectionScope);
  useEffect(() => {
    if (!open || !view || !query.valid) {
      previousMatchQuery.current = undefined;
    } else if (
      previousMatchQuery.current?.view !== view ||
      previousMatchQuery.current.signature !== signature
    ) {
      previousMatchQuery.current = { view, signature };
      selectClosestEditorSearchMatch(view, query, overlayInset);
    }
  }, [view, query, signature, open, overlayInset]);

  const navigate = (direction: "next" | "previous") => {
    if (!view || !query.valid) return;
    recordHistory("find", state.findText);
    const { from, to } = view.state.selection.main;
    const match =
      direction === "next"
        ? getNextMatch(view.state, query, to)
        : getPreviousMatch(view.state, query, from);
    if (match) selectSearchMatch(view, match, overlayInset);
  };
  const replace = (all: boolean) => {
    if (!view || !replaceAvailable || view.state.readOnly || !query.valid)
      return;
    recordHistory("find", state.findText);
    recordHistory("replace", state.replaceText);
    if (all) replaceAllEditorSearchMatches(view, query, state);
    else replaceEditorSearchMatch(view, query, state, overlayInset);
    view.focus();
  };

  const currentSelection = editorState?.selection.main;
  const canSetScope = !!(
    currentSelection &&
    !currentSelection.empty &&
    !editorState?.field(searchSelectionField)
  );
  const matchCount =
    editorState && query.valid ? countSearchMatches(editorState, query) : 0;
  const currentMatch =
    editorState && currentSelection && matchCount
      ? Math.max(1, getCurrentMatchIndex(editorState, query, currentSelection))
      : 0;
  const toggle = (
    option:
      | "showReplace"
      | "caseSensitive"
      | "wholeWord"
      | "useRegex"
      | "preserveCase",
  ) => setState((prev) => ({ ...prev, [option]: !prev[option] }));

  return {
    open,
    openSearch,
    renderBar,
    barProps: {
      ref: barRef,
      findText: state.findText,
      replaceText: state.replaceText,
      isReplaceOpen: replaceAvailable && state.showReplace,
      isCaseSensitive: state.caseSensitive,
      isWholeWord: state.wholeWord,
      isRegex: state.useRegex,
      scope: "text" as const,
      preserveCase: state.preserveCase,
      findInSelection: !!selectionScope,
      canEnableFindInSelection: canSetScope,
      isQueryValid: !state.findText || query.valid,
      replaceAvailable,
      canReplace: replaceAvailable && matchCount > 0,
      matchCount,
      currentMatch,
      onFindTextChange: (value: string) => changeText("find", value),
      onReplaceTextChange: (value: string) => changeText("replace", value),
      onToggleReplace: () => toggle("showReplace"),
      onToggleCaseSensitive: () => toggle("caseSensitive"),
      onToggleWholeWord: () => toggle("wholeWord"),
      onToggleRegex: () => toggle("useRegex"),
      onTogglePreserveCase: () => toggle("preserveCase"),
      onToggleFindInSelection: () => {
        if (!selectionScope && !canSetScope) return;
        setSelectionScope(selectionScope ? null : currentSelection!);
        setState((prev) => ({ ...prev, findInSelection: !selectionScope }));
      },
      onHistoryNavigate: navigateHistory,
      onClose: closeSearch,
      onFindNext: () => navigate("next"),
      onFindPrevious: () => navigate("previous"),
      onReplaceNext: () => replace(false),
      onReplaceAll: () => replace(true),
    },
  };
}
