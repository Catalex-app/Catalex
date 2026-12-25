import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  agentWorkOwnsLine,
  agentWorkRangesField,
  collectMappedAgentWorkRanges,
  getAgentWorkBlocks,
  setAgentWorkRangesEffect,
} from "./agent-work-gutter";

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
});
