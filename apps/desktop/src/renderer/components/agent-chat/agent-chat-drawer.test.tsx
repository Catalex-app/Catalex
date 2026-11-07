import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentChatDrawer, ChatDisplayControl } from "./agent-chat-drawer";

vi.mock("@/stores/agent-chat-store", () => ({
  useAgentChatStore: () => {
    throw new Error("Reviewer drawer accessed author chat state");
  },
}));
vi.mock("./agent-question-prompt", () => ({
  AgentDraftNotice: () => null,
  useActiveAgentQuestion: () => {
    throw new Error("Reviewer drawer accessed author questions");
  },
}));
vi.mock("./chat-messages", () => ({ ChatMessages: () => null }));
vi.mock("./chat-composer", () => ({ ChatComposer: () => null }));
vi.mock("./chat-tab-bar", () => ({ ChatTabBar: () => null }));
vi.mock("./session-selector", () => ({ SessionSelector: () => null }));

it("keeps reviewer content independent of author state while switching Mini/Half", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  function Reviewer() {
    const [open, setOpen] = useState(false);
    return (
      <AgentChatDrawer
        open={open}
        onOpenChange={setOpen}
        displayControl={
          <ChatDisplayControl
            mode={open ? "half" : "mini"}
            modes={["mini", "half"]}
            onChange={(mode) => setOpen(mode === "half")}
          />
        }
        controller={{
          header: () => <span>Point discussion</span>,
          composer: () => (
            <textarea
              aria-label="Review discussion"
              defaultValue="Unsent reply"
            />
          ),
          messages: <p>Reviewer response</p>,
        }}
      />
    );
  }
  try {
    act(() => root.render(<Reviewer />));
    const composer = container.querySelector("textarea")!;
    expect(composer.value).toBe("Unsent reply");
    expect(container.textContent).not.toContain("Reviewer response");
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle drawer"]',
    )!;
    act(() => toggle.click());
    expect(
      container.querySelector('[data-chat-drawer-mode="half"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Reviewer response");
    expect(container.querySelector("textarea")).toBe(composer);
    expect(
      container.querySelector('[data-chat-display="Workspace"]'),
    ).toBeNull();
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-chat-display="Collapsed"]')!
        .click(),
    );
    expect(
      container.querySelector('[data-chat-drawer-mode="mini"]'),
    ).not.toBeNull();
    expect(container.querySelector("textarea")).toBe(composer);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
