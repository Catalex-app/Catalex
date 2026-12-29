import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDocumentStore } from "@/stores/document-store";
import * as toolbar from "../editor/selection-toolbar";
import { MarkdownComments } from "./markdown-comments";
import { markdownSelectionRange } from "./markdown-comment-source";

const setFiles = vi.fn();
vi.mock("../editor/use-project-comments", () => ({
  useProjectComments: () => [{}, setFiles, null, true],
}));

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

function select(
  source: string,
  chunks: { text: string; from: number; to: number }[],
  start: number,
  end: number,
) {
  for (const chunk of chunks) {
    const span = document.createElement("span");
    span.dataset.commentStart = String(chunk.from);
    span.dataset.commentEnd = String(chunk.to);
    span.textContent = chunk.text;
    document.body.append(span);
  }
  const range = document.createRange();
  range.setStart(document.body.firstChild!.firstChild!, start);
  range.setEnd(document.body.lastChild!.firstChild!, end);
  const selection = document.getSelection()!;
  selection.addRange(range);
  return markdownSelectionRange(selection, source);
}

describe("Markdown comment selection", () => {
  it("rejects highlight and comment writes when the file changes after selection", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const before = useDocumentStore.getState();
    const root = createRoot(document.createElement("div"));
    const selectionToolbar = vi
      .spyOn(toolbar, "SelectionToolbar")
      .mockReturnValue(null);
    const id = "paper.md";
    const source = "velocity";
    const file = {
      id,
      name: id,
      relativePath: id,
      absolutePath: "/paper.md",
      type: "other" as const,
      isDirty: true,
      content: source,
    };
    try {
      document.body.id = "write";
      useDocumentStore.setState({ projectRoot: "/project", files: [file] });
      act(() =>
        root.render(
          createElement(MarkdownComments, {
            frameDocument: document,
            source,
            filePath: id,
            editorVisible: true,
            layoutAnimating: false,
            toolbarHost: null,
            panelHost: null,
          }),
        ),
      );
      select(
        source,
        [{ text: source, from: 0, to: source.length }],
        0,
        source.length,
      );
      act(() => {
        document.dispatchEvent(new Event("selectionchange"));
      });
      const actions = selectionToolbar.mock.lastCall![0];
      act(() => {
        useDocumentStore.setState({
          files: [{ ...file, content: "new velocity" }],
        });
        actions.onHighlight!("yellow");
        actions.onAction("comment");
      });
      expect(setFiles).not.toHaveBeenCalled();
      act(() => {
        useDocumentStore.setState({ files: [file] });
        actions.onHighlight!("yellow");
      });
      expect(setFiles).toHaveBeenCalledOnce();
    } finally {
      act(() => root.unmount());
      document.body.removeAttribute("id");
      useDocumentStore.setState(before, true);
      selectionToolbar.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("anchors repeated text to its own source occurrence", () => {
    expect(
      select("same **same**", [{ text: "same", from: 7, to: 11 }], 1, 4),
    ).toEqual({ from: 8, to: 11, line: 1 });
  });
  it("includes formatting between endpoints spanning multiple blocks", () => {
    expect(
      select(
        "**one**\n\ntwo",
        [
          { text: "one", from: 2, to: 5 },
          { text: "two", from: 9, to: 12 },
        ],
        1,
        2,
      ),
    ).toEqual({ from: 3, to: 11, line: 1 });
  });
  it("maps decoded entities to the entire entity", () => {
    expect(select("&amp;", [{ text: "&", from: 0, to: 5 }], 0, 1)).toEqual({
      from: 0,
      to: 5,
      line: 1,
    });
  });
  it("uses UTF-16 offsets matching the editor", () => {
    expect(
      select("# 标题\n\n你好🌏", [{ text: "你好🌏", from: 6, to: 10 }], 2, 4),
    ).toEqual({ from: 8, to: 10, line: 3 });
  });
});
