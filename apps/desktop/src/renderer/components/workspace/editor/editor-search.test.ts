import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  buildSearchQuery,
  countSearchMatches,
  DEFAULT_SEARCH_STATE,
  getCurrentMatchIndex,
  getNextMatch,
  getPreviousMatch,
  getSearchHistoryStep,
} from "./editor-search";

describe("document editor search", () => {
  it("navigates and wraps in the current document", () => {
    const editor = EditorState.create({ doc: "Result result other." });
    const query = buildSearchQuery(
      { ...DEFAULT_SEARCH_STATE, findText: "result", wholeWord: true },
      null,
    );
    const first = { from: 0, to: 6 };
    const second = { from: 7, to: 13 };
    expect(countSearchMatches(editor, query)).toBe(2);
    expect(getCurrentMatchIndex(editor, query, second)).toBe(2);
    expect(getNextMatch(editor, query, first.to)).toEqual(second);
    expect(getNextMatch(editor, query, second.to)).toEqual(first);
    expect(getPreviousMatch(editor, query, first.from)).toEqual(second);
    expect(
      countSearchMatches(
        EditorState.create({ doc: "A different document." }),
        query,
      ),
    ).toBe(0);
  });

  it("searches only inside the selected range when scoped", () => {
    const editor = EditorState.create({ doc: "Result result results" });
    const query = buildSearchQuery(
      {
        ...DEFAULT_SEARCH_STATE,
        findText: "result",
        caseSensitive: true,
        wholeWord: true,
        findInSelection: true,
      },
      { from: 14, to: 0 },
    );
    expect(countSearchMatches(editor, query)).toBe(1);
    expect(getNextMatch(editor, query, 0)).toEqual({ from: 7, to: 13 });
  });

  it("recovers the current search after navigating its history", () => {
    const entries = ["methods", "evaluation"];
    const first = getSearchHistoryStep(entries, -1, "", "results", "up");
    expect(first).toEqual({ index: 0, draft: "results", value: "methods" });
    expect(
      getSearchHistoryStep(entries, 0, first!.draft, first!.value, "down"),
    ).toEqual({ index: -1, draft: "results", value: "results" });
  });
});
