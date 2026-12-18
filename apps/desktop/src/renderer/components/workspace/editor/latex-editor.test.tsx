import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useScrollSyncChannel } from "@/lib/scroll-sync";
import { useDocumentStore } from "@/stores/document-store";
import { LatexEditor } from "./latex-editor";

it("keeps a live PDF target through late Split reflow until source input", () => {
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
  const before = useDocumentStore.getState();
  const id = "paper.tex";
  const content = "one\ntwo\nthree";
  useDocumentStore.setState({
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
    act(() => root.unmount());
    useDocumentStore.setState(before, true);
    ranges.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
