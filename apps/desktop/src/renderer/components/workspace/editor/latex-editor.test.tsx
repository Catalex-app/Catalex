import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import { flushSync } from "react-dom";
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
import * as projectLifecycle from "@/lib/project-chat-lifecycle";
import * as navigation from "@/lib/project-navigation";
import { COMMENT_PATHS_CHANGED_EVENT } from "./comment-paths";
import { COMMENTS_RESTORED_EVENT } from "./inline-comment-storage";
import {
  compileDiagnosticField,
  replaceCompileDiagnostics,
} from "./compile-diagnostics";
import {
  clearEditorStateCache,
  createGitLineChangeGutter,
  LatexEditor,
} from "./latex-editor";

vi.mock("@codemirror/merge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/merge")>();
  return { ...actual, getChunks: vi.fn(actual.getChunks) };
});

function setupEditor(sessionId: string | null = null) {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "git_head_file_content") return { repo_found: false };
    if (command === "git_panel_conflicts") return { files: [] };
    if (command === "read_project_comments_anchored")
      return { files: {}, sources: {}, documents: {}, counters: [1, 0] };
  });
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
  clearEditorStateCache();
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
    clearEditorStateCache();
    host.remove();
    useDocumentStore.setState(before, true);
    useProposedChangesStore.setState(proposals, true);
    ranges.mockRestore();
    vi.mocked(invoke).mockReset();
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

function renameEditorFile(from: string, to: string) {
  window.dispatchEvent(
    new CustomEvent(COMMENT_PATHS_CHANGED_EVENT, {
      detail: {
        projectRoot: "/paper",
        changes: [{ oldPath: from, newPath: to }],
      },
    }),
  );
}

it.each([
  false,
  true,
])("retains cursor, scroll, mapped diagnostics and undo across tabs (Rewind %s)", (rewind) => {
  const editor = setupEditor();
  const get = useDocumentStore.getState;
  try {
    const file = get().files[0];
    const second = {
      ...file,
      id: "b.tex",
      name: "b.tex",
      relativePath: "b.tex",
      content: "Second",
    };
    useDocumentStore.setState({
      projectRoot: "/paper",
      files: [file, second],
      compileDiagnosticsCache: new Map([
        [
          file.id,
          [{ file: file.id, line: 2, severity: "error", message: "Line two" }],
        ],
      ]),
    });
    const { view } = renderFocusedEditor(editor);
    if (rewind) {
      act(() => view.dispatch({ changes: { from: 0, insert: "before" } }));
      act(() => {
        window.dispatchEvent(
          new CustomEvent(COMMENTS_RESTORED_EVENT, {
            detail: { projectRoot: "/paper" },
          }),
        );
      });
      expect(undo(view)).toBe(false);
    }
    const original = view.state.sliceDoc();
    act(() =>
      view.dispatch({
        changes: { from: 0, insert: "new\n" },
        selection: { anchor: 3 },
      }),
    );
    const marker = view.state.field(compileDiagnosticField).diagnostics[0];
    expect(marker.from).toBe(view.state.doc.line(3).from);
    view.scrollDOM.scrollTop = 8;
    act(() => get().setActiveFile(second.id));
    expect(editor.host.querySelector(".cm-content")?.textContent).toBe(
      "Second",
    );
    act(() => get().setActiveFile(file.id));
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    const restored = EditorView.findFromDOM(
      editor.host.querySelector(".cm-content")!,
    )!;
    expect(restored.state.selection.main.head).toBe(3);
    expect(restored.scrollDOM.scrollTop).toBe(8);
    expect(restored.state.field(compileDiagnosticField).diagnostics).toEqual([
      marker,
    ]);
    act(() => {
      expect(undo(restored)).toBe(true);
    });
    expect(restored.state.sliceDoc()).toBe(original);
    expect(undo(restored)).toBe(false);
  } finally {
    editor.cleanup();
  }
});

it("carries the mounted file's history through a rename", () => {
  const editor = setupEditor();
  try {
    useDocumentStore.setState({ projectRoot: "/paper" });
    const { view } = renderFocusedEditor(editor);
    act(() => view.dispatch({ changes: { from: 0, insert: "edit" } }));
    const file = useDocumentStore.getState().files[0];
    const id = "renamed.tex";
    act(() => {
      renameEditorFile(file.id, id);
      useDocumentStore.setState({
        files: [{ ...file, id, name: id, relativePath: id }],
        activeFileId: id,
      });
    });
    const renamed = EditorView.findFromDOM(
      editor.host.querySelector(".cm-content")!,
    )!;
    act(() => {
      expect(undo(renamed)).toBe(true);
    });
    expect(renamed.state.sliceDoc()).toBe(editor.content);
  } finally {
    editor.cleanup();
  }
});

it.each([
  false,
  true,
])("does not repopulate closed project history or diagnostics (delayed unmount %s)", async (delayed) => {
  const editor = setupEditor();
  const get = useDocumentStore.getState;
  const commentListeners: Array<(event: { payload: unknown }) => void> = [];
  const origListen = vi.mocked(listen).getMockImplementation();
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    if (event === "catalex-comments-changed") {
      commentListeners.push(handler as (event: { payload: unknown }) => void);
      return () => {
        const index = commentListeners.indexOf(
          handler as (event: { payload: unknown }) => void,
        );
        if (index >= 0) commentListeners.splice(index, 1);
      };
    }
    return () => {};
  });
  const exit = vi
    .spyOn(projectLifecycle, "prepareProjectExit")
    .mockResolvedValue();
  const screen = vi
    .spyOn(navigation, "updateProjectScreen")
    .mockImplementation(async (_, update) => {
      if (delayed) {
        await Promise.resolve();
        // A late comment and rename can still arrive while transition capture runs.
        for (const handler of [...commentListeners]) {
          handler({
            payload: {
              projectRoot: "/paper",
              patch: {
                filePath: "notes.tex",
                id: "late-1",
                before: null,
                after: {
                  id: "late-1",
                  from: 0,
                  to: 5,
                  line: 1,
                  text: "Late note",
                  createdAt: "2026-01-01T00:00:00Z",
                },
              },
            },
          });
        }
        renameEditorFile("paper.tex", "renamed.tex");
        flushSync(() => editor.root.render(null));
      }
      update();
    });
  try {
    const notes = {
      ...get().files[0],
      id: "notes.tex",
      name: "notes.tex",
      relativePath: "notes.tex",
      absolutePath: "/paper/notes.tex",
      content: "Notes body",
    };
    useDocumentStore.setState({
      projectRoot: "/paper",
      files: [get().files[0], notes],
    });
    renderFocusedEditor(editor);
    // Let initial microtasks and useProjectComments listener registration settle.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const view = EditorView.findFromDOM(
      editor.host.querySelector(".cm-content")!,
    )!;
    expect(commentListeners.length).toBeGreaterThan(0);
    act(() =>
      view.dispatch({
        changes: { from: 0, insert: "edit" },
        effects: replaceCompileDiagnostics.of({
          results: [],
          diagnostics: [],
          unlocated: [{ severity: "error", message: "Old issue" }],
        }),
      }),
    );
    const edited = get().files[0];
    const destroy = vi.spyOn(view, "destroy");
    await act(async () => {
      expect(await get().closeProject()).toBe(true);
    });
    expect(destroy).toHaveBeenCalledOnce();
    const id = delayed ? "renamed.tex" : edited.id;
    act(() =>
      useDocumentStore.setState({
        projectRoot: "/paper",
        activeFileId: id,
        openFileIds: [id, notes.id],
        files: [{ ...edited, id, name: id, relativePath: id }, notes],
      }),
    );
    const { view: reopened } = renderFocusedEditor(editor);
    expect(reopened.state.sliceDoc()).toBe(`edit${editor.content}`);
    expect(undo(reopened)).toBe(false);
    expect(
      reopened.state.field(compileDiagnosticField).unlocated ?? [],
    ).toEqual([]);
    expect(get().promptDiagnostics).toBeNull();
    if (delayed) {
      act(() => get().setActiveFile(notes.id));
      const reopenedNotes = EditorView.findFromDOM(
        editor.host.querySelector(".cm-content")!,
      )!;
      expect(undo(reopenedNotes)).toBe(false);
    }
  } finally {
    if (origListen) vi.mocked(listen).mockImplementation(origListen);
    else vi.mocked(listen).mockReset();
    screen.mockRestore();
    exit.mockRestore();
    editor.cleanup();
  }
});

it("only snapshots mounted text for real prompt issues, clearing on resolution and unmount", () => {
  const editor = setupEditor();
  const get = useDocumentStore.getState;
  const set = vi.spyOn(useDocumentStore, "setState");
  try {
    const { view } = renderFocusedEditor(editor);
    const stringify = vi.spyOn(view.state.doc, "toString");
    const snapshots = () =>
      set.mock.calls.flatMap(([patch]) =>
        typeof patch === "object" && "promptDiagnostics" in patch
          ? [patch.promptDiagnostics]
          : [],
      );
    // Invalidate the active file without triggering the separate text sync effect.
    act(() =>
      useDocumentStore.setState({
        files: [{ ...get().files[0], isDirty: true }],
      }),
    );
    expect(stringify).not.toHaveBeenCalled();
    expect(snapshots()).toEqual([]);
    expect(get().promptDiagnostics).toBeNull();
    stringify.mockRestore();
    const showIssue = () =>
      act(() =>
        useDocumentStore.setState({
          compileErrorCache: new Map([["paper.tex", "Missing package"]]),
        }),
      );
    showIssue();
    act(() => view.dispatch({ changes: { from: 0, insert: "new " } }));
    expect(get().promptDiagnostics).toEqual({
      projectRoot: null,
      draftSessionId: null,
      filePath: "paper.tex",
      content: `new ${editor.content}`,
      issues: [
        {
          from: null,
          to: null,
          line: null,
          endLine: null,
          severity: "error",
          message: "Missing package",
        },
      ],
    });
    expect(snapshots()).not.toContain(null);
    act(() => useDocumentStore.setState({ compileErrorCache: new Map() }));
    expect(get().promptDiagnostics).toBeNull();
    expect(snapshots().filter((value) => value === null)).toHaveLength(1);
    showIssue();
    expect(get().promptDiagnostics).not.toBeNull();
    act(() => editor.root.render(null));
    expect(get().promptDiagnostics).toBeNull();
  } finally {
    set.mockRestore();
    editor.cleanup();
  }
});
