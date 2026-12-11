import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { EditorState, StateEffect, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  freezeMarkdownReveal,
  liveMarkdownLanguage,
  markdownLiveDecorations,
  markdownWidgetRenderer,
} from "./markdown-live-decorations";
import {
  attachMarkdownLiveView,
  markdownLiveSource,
} from "./markdown-live-sync";
import { MarkdownWidgetRenderer } from "./markdown-live-widgets";

describe("live Markdown view sync", () => {
  let source: EditorView;
  let live: ReturnType<typeof attachMarkdownLiveView>;
  const onSourceChange = vi.fn();
  const onLiveChange = vi.fn();
  let editable = true;
  let mismatches: string[];

  beforeEach(() => {
    editable = true;
    mismatches = [];
    source = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: "abc",
        extensions: [
          history(),
          markdownLiveSource,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              if (!update.state.doc.eq(live.view.state.doc))
                mismatches.push(
                  "Source update observed a different live document",
                );
              onSourceChange(update);
            }
          }),
        ],
      }),
    });
    live = attachMarkdownLiveView(
      {
        view: source,
        fileId: "test.md",
        projectRoot: null,
        canEdit: () => editable,
      },
      document.body,
      [
        liveMarkdownLanguage,
        markdownLiveDecorations,
        markdownWidgetRenderer.of(
          new MarkdownWidgetRenderer(undefined, (url) => url),
        ),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            if (!update.state.doc.eq(source.state.doc))
              mismatches.push(
                "Live update observed a different source document",
              );
            onLiveChange(update);
          }
        }),
      ],
    );
  });

  afterEach(() => {
    live.destroy();
    source.destroy();
    vi.clearAllMocks();
    expect(mismatches).toEqual([]);
  });

  function textIs(text: string) {
    expect(source.state.doc.toString()).toBe(text);
    expect(live.view.state.doc.toString()).toBe(text);
  }

  function insert(view: EditorView, text: string) {
    view.dispatch({
      changes: { from: view.state.doc.length, insert: text },
      userEvent: "input.type",
    });
  }

  it("forwards one source transaction, mirrors with no echo, and keeps local selections", () => {
    live.view.dispatch({
      changes: { from: 2, insert: "**" },
      selection: { anchor: 4 },
      userEvent: "input.type",
    });
    textIs("ab**c");
    expect(onSourceChange).toHaveBeenCalledTimes(1);
    expect(onLiveChange).toHaveBeenCalledTimes(1);
    expect(undoDepth(source.state)).toBe(1);
    expect(source.state.selection.main.head).toBe(0);
    expect(live.view.state.selection.main.head).toBe(4);

    expect(undo(source)).toBe(true);
    textIs("abc");
    expect(onLiveChange).toHaveBeenCalledTimes(2);
    expect(undo(source)).toBe(false);
  });

  it("groups adjacent typing in one pane and replays alternating panes in order", () => {
    insert(source, "L");
    insert(live.view, "R");
    insert(live.view, "r");
    insert(source, "S");
    textIs("abcLRrS");
    expect(undoDepth(source.state)).toBe(3);
    for (const text of ["abcLRr", "abcL", "abc"]) {
      expect(undo(source)).toBe(true);
      textIs(text);
    }
    for (const text of ["abcL", "abcLRr", "abcLRrS"]) {
      expect(redo(source)).toBe(true);
      textIs(text);
    }
  });

  it("rejects live input once the source becomes unavailable", () => {
    editable = false;
    insert(live.view, "blocked");
    textIs("abc");
    expect(onSourceChange).not.toHaveBeenCalled();
    expect(undoDepth(source.state)).toBe(0);
  });

  it("mirrors a store refresh and a source batch without adding history", () => {
    const replacement = source.state.update({
      changes: { from: 0, to: 3, insert: "# Replacement\n\nTail." },
      annotations: Transaction.addToHistory.of(false),
    });
    const batchTail = replacement.state.update({
      changes: [
        { from: 2, insert: "New " },
        { from: 15, insert: "!" },
      ],
      annotations: Transaction.addToHistory.of(false),
    });
    source.dispatch([replacement, batchTail]);
    textIs(batchTail.newDoc.toString());
    expect(onSourceChange).toHaveBeenCalledTimes(1);
    expect(onLiveChange).toHaveBeenCalledTimes(1);
    expect(undoDepth(source.state)).toBe(0);
  });

  it("forwards each live edit in a batch even if the first needs a larger redraw", () => {
    const first = live.view.state.update({
      changes: [
        { from: 0, insert: "L" },
        { from: 3, insert: "R" },
      ],
      selection: { anchor: 5 },
      userEvent: "input.type",
    });
    const second = first.state.update({
      changes: { from: 5, insert: "!" },
      selection: { anchor: 6 },
      userEvent: "input.type",
    });
    live.view.dispatch([first, second]);

    textIs("LabcR!");
    expect(live.view.state.selection.main.head).toBe(6);
    const observed = onLiveChange.mock.calls.map(([update]) =>
      update.state.doc.toString(),
    );
    expect(observed).toEqual(["LabcR", "LabcR!"]);
  });

  it.each([
    "xyz",
    "A much longer document",
  ])("discards stale live edits and repairs from the source (%s)", (updated) => {
    const stale = live.view.state.update({
      changes: { from: 1, insert: "stale" },
      userEvent: "input.type",
    });
    // Simulate an out-of-band replacement that bypasses update listeners.
    source.setState(
      source.state.update({
        changes: { from: 0, to: 3, insert: updated },
      }).state,
    );
    live.view.dispatch(stale);
    textIs(updated);
    expect(onSourceChange).not.toHaveBeenCalled();
    insert(live.view, "!");
    textIs(`${updated}!`);
  });

  it("does not replay an old live transaction after both panes caught up", () => {
    const stale = live.view.state.update({
      changes: { from: 1, insert: "stale" },
      userEvent: "input.type",
    });
    source.dispatch({ changes: { from: 0, to: 3, insert: "xyz" } });
    live.view.dispatch(stale);
    textIs("xyz");
    expect(onSourceChange).toHaveBeenCalledTimes(1);
  });

  it("uses the accepted source text when a filter modifies or rejects live input", () => {
    source.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorState.transactionFilter.of((tr) => {
          if (!tr.isUserEvent("input.type")) return tr;
          return tr.newDoc.toString().endsWith("bad")
            ? []
            : {
                changes: { from: tr.startState.doc.length, insert: "filtered" },
              };
        }),
      ),
    });
    insert(live.view, "bad");
    textIs("abc");
    insert(live.view, "!");
    textIs("abcfiltered");
    expect(onLiveChange).toHaveBeenCalledTimes(1);
  });

  it("mirrors a nested source edit triggered while persisting a live edit", () => {
    onSourceChange.mockImplementationOnce(() => {
      textIs("abcR");
      source.dispatch({ changes: { from: 0, to: 3, insert: "new source" } });
    });
    insert(live.view, "R");
    textIs("new sourceR");
    expect(onLiveChange).toHaveBeenCalledTimes(2);
  });

  it.each([
    "pointer",
    "export",
  ] as const)("refreshes document and decorations during a %s freeze", (reason) => {
    source.dispatch({
      changes: { from: 0, to: 3, insert: "# Old\n\n$$\nold\n$$" },
    });
    const liveView = live.view;
    liveView.focus();
    const focus = liveView.state.facet(EditorView.focusChangeEffect)[0](
      liveView.state,
      true,
    );
    liveView.dispatch({ selection: { anchor: 11 }, effects: focus ?? [] });
    expect(liveView.dom.querySelector(".md-live-source-start")).not.toBeNull();
    liveView.dispatch({
      effects: freezeMarkdownReveal.of({ for: reason, frozen: true }),
    });
    const replacement = "## New\n\nText with $new$";
    source.dispatch({
      changes: { from: 0, to: source.state.doc.length, insert: replacement },
      annotations: Transaction.addToHistory.of(false),
    });
    textIs(replacement);
    expect(liveView.state.field(markdownLiveDecorations)).toMatchObject({
      frozen: true,
    });
    expect(liveView.dom.querySelector(".md-live-source-start")).toBeNull();
    expect(
      liveView.dom.querySelector('[data-markdown-widget="display-math"]'),
    ).toBeNull();
    expect(
      liveView.dom.querySelector('[data-markdown-widget="inline-math"]'),
    ).not.toBeNull();
    liveView.dispatch({
      effects: freezeMarkdownReveal.of({ for: reason, frozen: false }),
    });
    textIs(replacement);
  });

  it("maps the frozen reveal position through the original disjoint edits", () => {
    const document = "# Start\n\nText with **bold** and $x$\n\nEnd";
    source.dispatch({ changes: { from: 0, to: 3, insert: document } });
    const liveView = live.view;
    liveView.focus();
    const caret = document.indexOf("bold") + 2;
    liveView.dispatch({ selection: { anchor: caret } });
    liveView.dispatch({
      effects: freezeMarkdownReveal.of({ for: "pointer", frozen: true }),
    });

    source.dispatch({
      changes: [
        { from: 2, insert: "New " },
        { from: document.length, insert: "!" },
      ],
      annotations: Transaction.addToHistory.of(false),
    });
    textIs("# New Start\n\nText with **bold** and $x$\n\nEnd!");
    expect(liveView.state.selection.main.head).toBe(caret + 4);
    expect(
      liveView.state.field(markdownLiveDecorations).revealedSelection.main.head,
    ).toBe(caret + 4);
  });

  it("owns composition edits on the source across a non-history refresh", () => {
    live.view.dispatch({
      changes: { from: 1, insert: "你" },
      userEvent: "input.type.compose",
    });
    textIs("a你bc");
    source.dispatch({
      changes: [
        { from: 0, to: 1, insert: "A" },
        { from: 3, to: 4, insert: "C" },
      ],
      annotations: Transaction.addToHistory.of(false),
    });
    textIs("A你bC");
    live.view.dispatch({
      changes: { from: 1, to: 2, insert: "你好" },
      userEvent: "input.type.compose",
    });
    textIs("A你好bC");
  });

  it("preserves the exact document through mixed edit sequences", () => {
    let seed = 438;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    let expected = "abc";
    const inserts = ["x", "", "字", "\n", "**", "$y$", "longer text"];
    for (let step = 0; step < 120; step++) {
      const kind = random(7);
      if (kind === 0) {
        const next = `# Refresh ${step}\n\n$z$\n\nKeep this tail.\n`;
        source.dispatch({
          changes: { from: 0, to: expected.length, insert: next },
          annotations: Transaction.addToHistory.of(false),
        });
        expected = next;
      } else {
        const editor = kind < 4 ? source : live.view;
        const from = random(expected.length + 1);
        const to = from + random(expected.length - from + 1);
        const insert = inserts[random(inserts.length)];
        editor.dispatch({
          changes: { from, to, insert },
          userEvent: "input.type",
        });
        expected = expected.slice(0, from) + insert + expected.slice(to);
      }
      textIs(expected);
    }
  });
});
