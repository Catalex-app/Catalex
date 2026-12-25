import { expect, it, vi } from "vitest";
import { useDocumentStore } from "@/stores/document-store";
import { PROVIDER_SETUP_STORES } from "@/stores/provider-stores";
import { PROVIDER_ORDER } from "./agent-harness";
import { openPanelWindow, openReviewerPanelWindow } from "./panel-windows";

it("shares every provider setup store with both Author and Reviewer pop-outs", () => {
  vi.useFakeTimers();
  const child = { closed: false };
  const open = vi.spyOn(window, "open").mockReturnValue(child as Window);
  const original = useDocumentStore.getState();
  const sessions = window.__catalexPanelSessions;
  window.__catalexPanelSessions = new Map();
  try {
    useDocumentStore.setState({
      projectRoot: "/project",
      projectRole: "author",
      activeFileId: "draft",
      files: [
        {
          id: "draft",
          name: "draft.tex",
          relativePath: "draft.tex",
          absolutePath: "/project/draft.tex",
          type: "tex",
          content: "",
          isDirty: false,
        },
      ],
    });
    openPanelWindow("editor", "duet");
    openReviewerPanelWindow("reviewer-review", "/review", "review", {
      getState: () => null,
      subscribe: () => () => {},
    });
    const panels = Array.from(window.__catalexPanelSessions.values());
    expect(panels.map((panel) => panel.kind)).toEqual([
      "editor",
      "reviewer-review",
    ]);
    for (const panel of panels) {
      for (const provider of PROVIDER_ORDER) {
        expect(panel.stores[provider]).toBe(PROVIDER_SETUP_STORES[provider]);
      }
    }
  } finally {
    child.closed = true;
    vi.advanceTimersByTime(1000);
    window.__catalexPanelSessions = sessions;
    useDocumentStore.setState(original, true);
    open.mockRestore();
    vi.useRealTimers();
  }
});
