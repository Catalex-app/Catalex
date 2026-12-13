import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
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

  it("shares a scan across selection changes and refreshes on edits and file switches", () => {
    const query = buildSearchQuery(
      { ...DEFAULT_SEARCH_STATE, findText: "cat" },
      null,
    );
    const scan = vi.spyOn(query, "getCursor");
    const editor = EditorState.create({ doc: "cat cat" });
    expect(countSearchMatches(editor, query)).toBe(2);
    const next = getNextMatch(editor, query, 3)!;
    const selected = editor.update({
      selection: { anchor: next.from, head: next.to },
    }).state;
    expect(getCurrentMatchIndex(selected, query, selected.selection.main)).toBe(
      2,
    );
    expect(getPreviousMatch(selected, query, 0)).toEqual(next);
    expect(getNextMatch(selected, query, next.to)).toEqual({ from: 0, to: 3 });
    expect(scan).toHaveBeenCalledTimes(1);

    const edited = selected.update({
      changes: { from: 0, to: 3, insert: "dog" },
    }).state;
    expect(countSearchMatches(edited, query)).toBe(1);
    expect(getCurrentMatchIndex(edited, query, next)).toBe(1);
    const other = EditorState.create({ doc: "cat dog" });
    expect(getNextMatch(other, query, 0)).toEqual({ from: 0, to: 3 });
    expect(getNextMatch(edited, query, 0)).toEqual(next);
  });

  it("agrees with fresh cursors across options, scopes, overlaps and wrap-around", () => {
    const editor = EditorState.create({ doc: "aaaa Cat cats cat CAT cAt" });
    for (const { scope, ...options } of [
      { findText: "aa" },
      { findText: "cat" },
      { findText: "cat", caseSensitive: true },
      { findText: "cat", wholeWord: true },
      { findText: "c.t[s]?", useRegex: true },
      { findText: "missing" },
      { findText: "cat", scope: { from: 5, to: 13 } },
      { findText: "cat", scope: { from: 14, to: 25 } },
    ]) {
      const query = buildSearchQuery(
        {
          ...DEFAULT_SEARCH_STATE,
          ...options,
          findInSelection: !!scope,
        },
        scope ?? null,
      );
      const cursor = query.getCursor(editor);
      const matches = [];
      for (let step = cursor.next(); !step.done; step = cursor.next()) {
        const { from, to } = step.value;
        matches.push({ from, to });
        expect(getCurrentMatchIndex(editor, query, { from, to })).toBe(
          matches.length,
        );
        expect(getCurrentMatchIndex(editor, query, { from, to: from })).toBe(0);
      }
      expect(countSearchMatches(editor, query)).toBe(matches.length);
      for (let pos = 0; pos <= editor.doc.length; pos++) {
        const next = query.getCursor(editor, pos).next();
        const expected = next.done
          ? query.getCursor(editor, 0, pos).next()
          : next;
        expect(getNextMatch(editor, query, pos)).toEqual(
          expected.done
            ? null
            : { from: expected.value.from, to: expected.value.to },
        );
        const previous =
          matches.filter((match) => match.to <= pos).pop() ??
          matches[matches.length - 1] ??
          null;
        expect(getPreviousMatch(editor, query, pos)).toEqual(previous);
      }
    }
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
