import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentChatDrawer, ChatDisplayControl } from "./agent-chat-drawer";

vi.mock("@/stores/agent-chat-store", () => ({
  isNewChatTab: () => false,
  useAgentChatStore: (select: (state: object) => unknown) =>
    select({ activeTabId: "summary-chat", tabs: [], pendingAttachments: [] }),
}));
vi.mock("./agent-question-prompt", () => ({
  AgentDraftNotice: () => null,
  useActiveAgentQuestion: () => ({ resume: null }),
}));
vi.mock("./chat-messages", () => ({
  ChatMessages: () => <p>Reviewer response</p>,
}));
vi.mock("./chat-composer", () => ({
  ChatComposer: () => <textarea defaultValue="Unsent reply" />,
}));
vi.mock("./chat-tab-bar", () => ({
  ChatTabBar: ({ compact }: { compact: boolean }) => (
    <span>{compact ? "Mini session" : "Point discussion"}</span>
  ),
}));
vi.mock("./session-selector", () => ({
  SessionSelector: () => <button type="button">Session history</button>,
}));

it("keeps a Reviewer stage chat's shared composer mounted while switching Mini and Half", () => {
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
        sessionNavigation={{
          sessions: [],
          selectedId: "summary-chat",
          busy: false,
          onNew: vi.fn(),
          onSelect: vi.fn(),
        }}
      />
    );
  }
  try {
    act(() => root.render(<Reviewer />));
    expect(
      container.querySelector('[data-chat-drawer-mode="mini"]'),
    ).not.toBeNull();
    const composer = container.querySelector("textarea")!;
    expect(composer.value).toBe("Unsent reply");
    expect(container.textContent).toContain("Mini session");
    expect(container.textContent).not.toContain("Session history");
    expect(container.textContent).not.toContain("Reviewer response");
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle drawer"]',
    )!;
    act(() => toggle.click());
    expect(
      container.querySelector('[data-chat-drawer-mode="half"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Reviewer response");
    expect(container.textContent).toContain("Point discussion");
    expect(container.textContent).toContain("Session history");
    expect(
      container.querySelector('button[aria-label="New chat"]'),
    ).not.toBeNull();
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
