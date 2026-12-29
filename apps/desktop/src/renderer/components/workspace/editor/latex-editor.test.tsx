import { EditorView } from "@codemirror/view";
import {
  deleteCharBackward,
  redo,
  selectAll,
  undo,
} from "@codemirror/commands";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useScrollSyncChannel } from "@/lib/scroll-sync";
import { useDocumentStore } from "@/stores/document-store";
import { getChunks } from "@codemirror/merge";
import * as agentWork from "./agent-work-gutter";
import { createGitLineChangeGutter, LatexEditor } from "./latex-editor";

vi.mock("@codemirror/merge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/merge")>();
  return { ...actual, getChunks: vi.fn(actual.getChunks) };
});

function setupEditor(sessionId: string | null = null) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  // jsdom has no text geometry for CodeMirror's selection layer.
  const createRange = document.createRange.bind(document);
  const ranges = vi.spyOn(document, "createRange").mockImplementation(() =>
    Object.assign(createRange(), {
      getClientRects: () => [],
      getBoundingClientRect: () => new DOMRect(),
    }),
  );
  const proposals = useProposedChangesStore.getState();
  const before = useDocumentStore.getState();
  const id = "paper.tex";
  const content = "one\ntwo\nthree";
  if (sessionId)
    useProposedChangesStore.setState({
      changes: [
        {
          id: sessionId,
          filePath: id,
          absolutePath: "/paper.tex",
          oldContent: "old",
          newContent: content,
          workspaceSessionId: sessionId,
          toolName: "Edit",
          timestamp: 0,
        },
      ],
    });
  useDocumentStore.setState({
    agentWorkspaceSessionId: sessionId,
    agentWorkspaceRoot: sessionId ? "/draft" : null,
    files: [
      {
        id,
        name: id,
        relativePath: id,
        absolutePath: "/paper.tex",
        type: "tex",
        content,
        isDirty: false,
      },
    ],
    activeFileId: id,
    openFileIds: [id],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const cleanup = () => {
    act(() => root.unmount());
    host.remove();
    useDocumentStore.setState(before, true);
    useProposedChangesStore.setState(proposals, true);
    ranges.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
  return { host, root, cleanup, content };
}

it("keeps a live PDF target through late Split reflow until source input", () => {
  const { host, root, cleanup, content } = setupEditor();
  const forward = vi.fn();
  function Harness({ paused }: { paused: boolean }) {
    const channel = useScrollSyncChannel({ position: 4, lineFraction: 0.25 });
    return (
      <LatexEditor
        suppressToolbar
        scrollSyncEnabled
        scrollSyncPaused={paused}
        scrollSyncTarget={channel}
        onScrollPositionChange={forward}
      />
    );
  }
  try {
    act(() => root.render(<Harness paused />));
    act(() => root.render(<Harness paused={false} />));
    const scroll = host.querySelector<HTMLElement>(".cm-scroller")!;
    const reflow = () => {
      scroll.scrollTop = 100;
      scroll.dispatchEvent(new Event("scroll"));
      act(() => {
        vi.advanceTimersToNextFrame();
      });
    };
    act(() => {
      vi.advanceTimersByTime(300);
    });
    reflow();
    expect(forward).not.toHaveBeenCalled();
    scroll.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 10, bubbles: true }),
    );
    reflow();
    expect(forward).toHaveBeenCalledWith(content.length, 4);
  } finally {
    cleanup();
  }
});

function renderFocusedEditor({ host, root }: ReturnType<typeof setupEditor>) {
  // jsdom cannot evaluate the merge theme's :has() rules during measurement.
  vi.stubGlobal("getComputedStyle", () => document.createElement("div").style);
  const toolbar = () =>
    host.querySelector("[data-selection-toolbar]") ??
    document.querySelector("[data-selection-toolbar]");
  act(() => root.render(<LatexEditor />));
  const view = EditorView.findFromDOM(host.querySelector(".cm-content")!)!;
  vi.spyOn(view, "coordsAtPos").mockReturnValue(new DOMRect(10, 10, 2, 16));
  vi.spyOn(view, "hasFocus", "get").mockReturnValue(true);
  return { view, toolbar };
}

it("clamps stale jumps to the editor document and consumes each request", () => {
  const editor = setupEditor();
  try {
    const { view } = renderFocusedEditor(editor);
    const get = useDocumentStore.getState;
    act(() => get().requestJumpToPosition(editor.content.length + 10));
    expect(view.state.selection.main.head).toBe(editor.content.length);
    expect(get().jumpToPosition).toBeNull();
    act(() => get().requestJumpToPosition(-1));
    expect(view.state.selection.main.head).toBe(0);
    expect(get().jumpToPosition).toBeNull();
  } finally {
    editor.cleanup();
  }
});

it.each([
  "word",
  "document",
])("restores a deleted %s on undo and only publishes a partial selection", (target) => {
  const editor = setupEditor();
  const get = useDocumentStore.getState;
  try {
    const { view, toolbar } = renderFocusedEditor(editor);
    act(() => {
      if (target === "document") selectAll(view);
      else view.dispatch({ selection: { anchor: 4, head: 7 } });
    });
    act(() => {
      expect(deleteCharBackward(view)).toBe(true);
    });
    expect(view.state.selection.main.empty).toBe(true);
    expect(get().selectionRange).toBeNull();
    expect(toolbar()).toBeNull();
    act(() => {
      expect(undo(view)).toBe(true);
    });
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe(
      target === "document" ? editor.content : "two",
    );
    if (target === "document") {
      expect(get().selectionRange).toBeNull();
      expect(toolbar()).toBeNull();
    } else {
      expect(get().selectionRange).toMatchObject({
        start: 4,
        end: 7,
        selectedText: "two",
      });
      expect(toolbar()).toBeTruthy();
    }
  } finally {
    editor.cleanup();
  }
});

it.each([
  null,
  "proposal",
])("tracks the live editor span without reclaiming other selections (draft %s)", (sessionId) => {
  const editor = setupEditor(sessionId);
  const get = useDocumentStore.getState;
  try {
    const { view, toolbar } = renderFocusedEditor(editor);
    const select = () =>
      act(() => {
        view.dispatch({ selection: { anchor: 4, head: 7 } });
      });
    const edit = (from: number, to: number, insert: string) =>
      act(() => {
        view.dispatch({ changes: { from, to, insert } });
      });
    select();
    expect(get().selectionRange).toMatchObject({
      start: 4,
      end: 7,
      selectedText: "two",
    });
    expect(get().selectionRange?.proposedDraft?.sessionId ?? null).toBe(
      sessionId,
    );
    if (!sessionId) {
      expect(toolbar()).toBeTruthy();
      act(() =>
        document.body.dispatchEvent(
          new FocusEvent("focusin", { bubbles: true }),
        ),
      );
      expect(toolbar()).toBeNull();
    }
    edit(0, 0, "a\n");
    expect(get().selectionRange).toMatchObject({
      start: 6,
      end: 9,
      label: "@paper.tex:3:1-3:4",
      selectedText: "two",
    });
    expect(toolbar()).toBeNull();
    edit(7, 7, "!");
    expect(get().selectionRange).toMatchObject({
      end: 10,
      selectedText: "t!wo",
    });
    act(() => {
      expect(undo(view)).toBe(true);
    });
    expect(get().selectionRange?.selectedText).toBe("two");
    expect(toolbar()).toBeNull();
    act(() => {
      expect(redo(view)).toBe(true);
    });
    expect(get().selectionRange?.selectedText).toBe("t!wo");
    expect(toolbar()).toBeNull();
    edit(6, 10, "");
    expect(get().selectionRange).toBeNull();
    select();
    edit(4, 7, "new");
    expect(get().selectionRange).toBeNull();
    expect(view.state.selection.main.empty).toBe(true);
    select();
    edit(0, view.state.doc.length, "entirely different");
    expect(get().selectionRange).toBeNull();
    const owner = {
      label: "other",
      filePath: "paper.tex",
      selectedText: "passage",
    };
    for (const key of [
      "pdfSelectionContext",
      "markdownSelectionContext",
      "commentSelectionContext",
    ] as const) {
      select();
      act(() => {
        useDocumentStore.setState({ [key]: owner });
      });
      edit(0, 0, "x");
      expect(get()[key]).toBe(owner);
      expect(get().selectionRange?.start).toBe(4);
      for (const command of [undo, redo]) {
        act(() => {
          expect(command(view)).toBe(true);
        });
        expect(get()[key]).toBe(owner);
        expect(get().selectionRange?.start).toBe(4);
      }
    }
  } finally {
    editor.cleanup();
  }
});

it("rebases a dirty proposal edit against a concurrent store edit instead of overwriting it", () => {
  const editor = setupEditor("proposal");
  vi.stubGlobal("getComputedStyle", () => document.createElement("div").style);
  try {
    act(() => editor.root.render(<LatexEditor />));
    const view = EditorView.findFromDOM(
      editor.host.querySelector(".cm-content")!,
    )!;
    // Simulate a dirty concurrent edit already stored from another view before
    // this view mirrors it (prepend "X " at offset 0).
    act(() => {
      useDocumentStore.setState((state) => ({
        isAgentWorkspaceReadOnly: false,
        files: state.files.map((file) =>
          file.id === "paper.tex"
            ? { ...file, content: `X ${editor.content}`, isDirty: true }
            : file,
        ),
      }));
    });
    // Append " Y" in this stale view without running the store-sync effect first.
    act(() => {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: " Y" },
      });
    });
    const saved = useDocumentStore
      .getState()
      .files.find((file) => file.id === "paper.tex")?.content;
    expect(saved).toBe(`X ${editor.content} Y`);
  } finally {
    editor.cleanup();
  }
});

it("checks review and agent ownership only for lines with Git markers", () => {
  const review = vi.mocked(getChunks).mockClear();
  const work = vi.spyOn(agentWork, "agentWorkOwnsLine");
  try {
    for (const changes of [[], [{ line: 2, kind: "add" as const }]]) {
      const view = new EditorView({
        doc: "a\nb\nc",
        extensions: [createGitLineChangeGutter(changes)],
      });
      try {
        expect(review).toHaveBeenCalledTimes(changes.length);
        expect(work).toHaveBeenCalledTimes(changes.length);
        if (changes.length) expect(work).toHaveBeenCalledWith(view.state, 2);
      } finally {
        view.destroy();
      }
    }
  } finally {
    review.mockClear();
    work.mockRestore();
  }
});
