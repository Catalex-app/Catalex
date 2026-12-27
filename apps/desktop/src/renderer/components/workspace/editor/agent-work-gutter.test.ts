import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  agentWorkOwnsLine,
  agentWorkRangesField,
  collectMappedAgentWorkRanges,
  getAgentWorkBlocks,
  setAgentWorkRangesEffect,
} from "./agent-work-gutter";
import { createDocumentChangeSet, diskRefresh } from "./document-changes";

describe("agentWorkRangesField", () => {
  it("maps active work ranges across live edits, collapses deleted spans, and preserves mapped offsets on concurrent tab updates", () => {
    const initialDoc = [
      "Line 1",
      "Line 2 target alpha",
      "Line 3 target beta",
      "Line 4 tail",
    ].join("\n");
    const targetStart = initialDoc.indexOf("Line 2");
    const targetEnd =
      initialDoc.indexOf("Line 3 target beta") + "Line 3 target beta".length;

    let state = EditorState.create({
      doc: initialDoc,
      extensions: [agentWorkRangesField],
    });
    const entry1 = {
      id: "work-1",
      tabId: "tab-1",
      tabTitle: "Improve writing",
      provider: "claude" as const,
      filePath: "main.tex",
      start: targetStart,
      end: targetEnd,
    };
    state = state.update({
      effects: setAgentWorkRangesEffect.of([entry1]),
    }).state;
    expect(getAgentWorkBlocks(state)).toMatchObject([
      { startLine: 2, endLine: 3 },
    ]);
    expect(agentWorkOwnsLine(state, 2)).toBe(true);
    expect(agentWorkOwnsLine(state, 4)).toBe(false);

    const replaced = state.update({
      changes: { from: targetStart, to: targetEnd, insert: "New content" },
    }).state;
    expect(collectMappedAgentWorkRanges(replaced).get("work-1")).toBeNull();
    expect(getAgentWorkBlocks(replaced)).toEqual([]);

    // Inserting two lines at the top slides the active range down automatically.
    state = state.update({
      changes: { from: 0, to: 0, insert: "Prefix A\nPrefix B\n" },
    }).state;
    expect(getAgentWorkBlocks(state)).toMatchObject([
      { startLine: 4, endLine: 5 },
    ]);

    // A second concurrent tab starting preserves Tab 1's live-mapped offsets.
    const tailLine = state.doc.line(6);
    const entry2 = {
      id: "work-2",
      tabId: "tab-2",
      tabTitle: "Tighten tail",
      provider: "codex" as const,
      filePath: "main.tex",
      start: tailLine.from,
      end: tailLine.to,
    };
    state = state.update({
      effects: setAgentWorkRangesEffect.of([entry1, entry2]),
    }).state;
    expect(getAgentWorkBlocks(state)).toMatchObject([
      { startLine: 4, endLine: 5 },
      { startLine: 6, endLine: 6 },
    ]);

    // Deleting the entire first span collapses it permanently without resurrecting on re-sync.
    const block1 = getAgentWorkBlocks(state)[0];
    state = state.update({
      changes: { from: block1.from, to: block1.to, insert: "" },
    }).state;
    expect(collectMappedAgentWorkRanges(state).get("work-1")).toBeNull();
    expect(getAgentWorkBlocks(state)).toHaveLength(1);
    expect(getAgentWorkBlocks(state)[0].tabs[0].tabId).toBe("tab-2");

    state = state.update({
      effects: setAgentWorkRangesEffect.of([entry1, entry2]),
    }).state;
    expect(getAgentWorkBlocks(state)).toHaveLength(1);
    expect(getAgentWorkBlocks(state)[0].tabs[0].tabId).toBe("tab-2");
  });

  it("clears a work range on inferred whole-span replacement", () => {
    const before = "hello world\n";
    const after = "totally different\n";
    let state = EditorState.create({
      doc: before,
      extensions: [agentWorkRangesField],
    });
    state = state.update({
      effects: setAgentWorkRangesEffect.of([
        {
          id: "work-inferred",
          tabId: "tab-1",
          tabTitle: "Refine",
          provider: "claude",
          filePath: "main.tex",
          start: 0,
          end: 5,
        },
      ]),
    }).state;
    expect(getAgentWorkBlocks(state)).toHaveLength(1);

    state = state.update({
      changes: createDocumentChangeSet(before, after),
      annotations: [diskRefresh.of("inferred")],
    }).state;
    expect(collectMappedAgentWorkRanges(state).get("work-inferred")).toBeNull();
    expect(getAgentWorkBlocks(state)).toEqual([]);
  });
});
