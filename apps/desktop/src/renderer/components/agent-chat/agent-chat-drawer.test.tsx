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
    const [nano, setNano] = useState(true);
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
          nano,
          header: ({ sessionsInHeader }) =>
            nano ? (
              <button type="button" onClick={() => setNano(false)}>
                Check summary
              </button>
            ) : (
              <span>
                {sessionsInHeader ? "Point discussion" : "Mini session"}
              </span>
            ),
          headerLeading: <button type="button">Session history</button>,
          headerTrailing: <button type="button">New chat</button>,
          composer: () =>
            nano ? null : (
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
    expect(
      container.querySelector('[data-chat-drawer-mode="nano"]'),
    ).not.toBeNull();
    expect(container.querySelector('[aria-label="Toggle drawer"]')).toBeNull();
    expect(container.querySelector("[data-chat-display]")).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
    act(() => container.querySelector("button")!.click());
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
    expect(container.textContent).toContain("New chat");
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
