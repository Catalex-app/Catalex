import * as math from "./normalize-chat-math";
import * as agentChatStore from "@/stores/agent-chat-store";
import {
  REVIEWER_REFERENCE_EVENT,
  type ReviewerReferenceRequest,
} from "@/lib/reviewer-references";
import { useDocumentStore } from "@/stores/document-store";
import { act, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ChatMessages } from "./chat-messages";

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: { messageIndex: number }[];
    itemContent: (index: number, item: { messageIndex: number }) => ReactNode;
  }) => (
    <>
      {data.map((item, index) => (
        <Fragment key={item.messageIndex}>{itemContent(index, item)}</Fragment>
      ))}
    </>
  ),
}));

function setReviewerReply(text: string, isStreaming: boolean) {
  useDocumentStore.setState({ projectRole: "reviewer" });
  useAgentChatStore.setState({
    isStreaming,
    messages: [
      { type: "assistant", message: { content: [{ type: "text", text }] } },
    ],
  });
}

async function renderReply(text: string, { streaming = false } = {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const { projectRole } = useDocumentStore.getState();
  const { messages, isStreaming } = useAgentChatStore.getState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    setReviewerReply(text, streaming);
    await act(async () => root.render(<ChatMessages />));
    return container.cloneNode(true) as HTMLElement;
  } finally {
    await act(async () => root.unmount());
    useAgentChatStore.setState({ messages, isStreaming });
    useDocumentStore.setState({ projectRole });
    vi.unstubAllGlobals();
  }
}

const paper = '<ref file="paper.pdf" page="4">A passage from the paper.</ref>';
const supplement =
  '<ref file="supplement.pdf" page="2">A supporting passage.</ref>';
const panelSelector = '[role="group"][aria-label="References"]';
const { useAgentChatStore } = agentChatStore;

it("expands and collapses completed Bash output in the chat", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const before = useAgentChatStore.getState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    const { activeTabId, _applyActivity } = before;
    _applyActivity(activeTabId, {
      kind: "tool_started",
      id: "command-1",
      name: "Bash",
      input: { command: "git status" },
    });
    _applyActivity(activeTabId, {
      kind: "tool_completed",
      id: "command-1",
      content: "Working tree clean",
      isError: false,
    });
    await act(async () => root.render(<ChatMessages />));
    const widget = container.querySelector('[data-testid="bash-tool-widget"]')!;
    const button = widget.querySelector("button")!;
    expect(button.textContent).toContain("git status");
    expect(widget.querySelector("pre")).toBeNull();
    await act(async () => button.click());
    expect(widget.querySelector("pre")?.textContent).toBe("Working tree clean");
    await act(async () => button.click());
    expect(widget.querySelector("pre")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    useAgentChatStore.setState(before, true);
    vi.unstubAllGlobals();
  }
});

describe("Reviewer reply references", () => {
  it("skips unchanged reference-free Markdown while a later answer streams", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    const { projectRole } = useDocumentStore.getState();
    const { messages, isStreaming } = useAgentChatStore.getState();
    const normalize = vi.spyOn(math, "normalizeChatMath");
    const stream = (text: string) =>
      useAgentChatStore.setState({
        isStreaming: true,
        messages: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "Earlier answer" }] },
          },
          {
            type: "user",
            message: { content: [{ type: "text", text: "Next" }] },
          },
          { type: "assistant", message: { content: [{ type: "text", text }] } },
        ],
      });
    try {
      useDocumentStore.setState({ projectRole: "reviewer" });
      stream("Later");
      await act(async () => root.render(<ChatMessages />));
      expect(normalize).toHaveBeenCalledWith("Earlier answer");
      normalize.mockClear();
      await act(async () => stream("Later answer"));
      expect(normalize).toHaveBeenCalledWith("Later answer");
      expect(normalize).not.toHaveBeenCalledWith("Earlier answer");
    } finally {
      act(() => root.unmount());
      normalize.mockRestore();
      useAgentChatStore.setState({ messages, isStreaming });
      useDocumentStore.setState({ projectRole });
      vi.unstubAllGlobals();
    }
  });

  it("renders number-only inline markers and one chip per reference in first-use order", async () => {
    const reply = await renderReply(
      `First. ${paper} then ${supplement} and ${paper}.`,
    );
    const markdown = reply.querySelector(".chat-markdown");
    const markers = reply.querySelectorAll(".chat-markdown p button");
    expect(markers[0].parentElement?.previousSibling?.textContent).toBe(
      "First.",
    );
    expect(Array.from(markers, (marker) => marker.textContent)).toEqual([
      "1",
      "2",
      "1",
    ]);

    const panel = reply.querySelector(panelSelector);
    expect(markdown?.nextElementSibling).toBe(panel);
    const chips = reply.querySelectorAll(
      `${panelSelector} [data-selection-chip]`,
    );
    expect(
      Array.from(chips, (chip) => [
        chip.previousElementSibling?.textContent,
        chip.getAttribute("aria-label"),
      ]),
    ).toEqual([
      [
        "1",
        "Show selection PDF p.4 · @paper.pdf · “A passage from the paper.”",
      ],
      [
        "2",
        "Show selection PDF p.2 · @supplement.pdf · “A supporting passage.”",
      ],
    ]);
  });

  it.each([
    "A reply without references.",
    'Invalid <ref file="paper.pdf" page="0">A passage.</ref>',
  ])("omits the references panel for %s", async (text) => {
    expect((await renderReply(text)).querySelector(panelSelector)).toBeNull();
  });

  it("shows complete references during streaming and hides unfinished ones", async () => {
    const reply = await renderReply(
      `${paper} <ref file="paper.pdf" page="3">unfinished`,
      {
        streaming: true,
      },
    );
    expect(
      reply.querySelectorAll(`${panelSelector} [data-selection-chip]`),
    ).toHaveLength(1);
    expect(reply.querySelector(".chat-markdown")?.textContent?.trim()).toBe(
      "1",
    );
  });

  it("folds the panel while keeping reference pills linked and actionable", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const chat = document.createElement("div");
    const root = createRoot(chat);
    const { projectRole } = useDocumentStore.getState();
    const { messages, isStreaming } = useAgentChatStore.getState();
    try {
      setReviewerReply(
        `First. ${paper} Again. ${paper} Another. ${supplement}`,
        false,
      );
      await act(async () => root.render(<ChatMessages />));
      const panel = chat.querySelector(panelSelector)!;
      const disclosure = panel.querySelector<HTMLButtonElement>(
        "button[aria-expanded]",
      )!;
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(panel.querySelectorAll("[data-selection-chip]")).toHaveLength(2);

      await act(async () => disclosure.click());
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      expect(panel.querySelectorAll("[data-selection-chip]")).toHaveLength(0);
      const pills = panel.querySelectorAll<HTMLButtonElement>(
        "button[aria-label^='Show reference']",
      );
      expect(Array.from(pills, (pill) => pill.textContent)).toEqual(["1", "2"]);
      const markerSelector =
        ".chat-markdown button[data-reference-marked='true']";
      await act(async () => {
        pills[0].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      expect(chat.querySelectorAll(markerSelector)).toHaveLength(2);
      await act(async () => {
        pills[0].dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      });
      expect(chat.querySelectorAll(markerSelector)).toHaveLength(0);

      let request: ReviewerReferenceRequest | undefined;
      window.addEventListener(
        REVIEWER_REFERENCE_EVENT,
        (event) => {
          request = (event as CustomEvent<ReviewerReferenceRequest>).detail;
        },
        { once: true },
      );
      await act(async () => pills[0].click());
      expect(request).toMatchObject({ file: "paper.pdf", page: 4 });
      await act(async () => request?.onMarkChange?.(true));
      expect(pills[0].getAttribute("data-reference-marked")).toBe("true");
      expect(chat.querySelectorAll(markerSelector)).toHaveLength(2);

      await act(async () => disclosure.click());
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(panel.querySelectorAll("[data-selection-chip]")).toHaveLength(2);
      expect(
        panel
          .querySelector('[data-reference-entry="1"]')
          ?.getAttribute("data-reference-marked"),
      ).toBe("true");
    } finally {
      await act(async () => root.unmount());
      useAgentChatStore.setState({ messages, isStreaming });
      useDocumentStore.setState({ projectRole });
      vi.unstubAllGlobals();
    }
  });

  it("continues numbering across tools and history pages and resets at the next prompt", async () => {
    const { projectRole } = useDocumentStore.getState();
    const { messages, tabs, activeTabId, chatProjectRoot } =
      useAgentChatStore.getState();
    const response: agentChatStore.AgentStreamMessage[] = [
      {
        type: "user",
        message: { content: [{ type: "text", text: "Review this." }] },
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: `First ${paper}` },
            { type: "tool_use", id: "read", name: "read_pdf" },
          ],
        },
      },
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "read" }] },
      },
      {
        type: "assistant",
        message: {
          content: [{ type: "text", text: `Then ${supplement} and ${paper}` }],
        },
      },
      {
        type: "user",
        message: { content: [{ type: "text", text: "Review again." }] },
      },
      {
        type: "assistant",
        message: {
          content: [{ type: "text", text: `New answer ${supplement}` }],
        },
      },
    ];
    useDocumentStore.setState({ projectRole: "reviewer" });
    useAgentChatStore.setState({ messages: response });
    const readHistory = vi
      .spyOn(agentChatStore, "readChatHistoryWindow")
      .mockImplementation(async (_, __, start, limit) =>
        response.slice(start, start + limit),
      );
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const chat = document.createElement("div");
    const root = createRoot(chat);
    try {
      await act(async () => root.render(<ChatMessages />));
      const first = chat.querySelector('[data-message-index="1"]');
      const last = chat.querySelector('[data-message-index="3"]');
      const next = chat.querySelector('[data-message-index="5"]');
      const numbers = (row: Element | null) =>
        Array.from(
          row?.querySelectorAll(".chat-markdown p button") ?? [],
          (marker) => marker.textContent,
        );
      expect(numbers(first)).toEqual(["1"]);
      expect(first?.querySelector(panelSelector)).toBeNull();
      expect(numbers(last)).toEqual(["2", "1"]);
      expect(
        last?.querySelectorAll(`${panelSelector} [data-selection-chip]`),
      ).toHaveLength(2);
      expect(numbers(next)).toEqual(["1"]);
      expect(chat.querySelectorAll(panelSelector)).toHaveLength(2);

      const firstMarker = first?.querySelector(
        "button[aria-label='Show reference 1']",
      ) as HTMLButtonElement;
      const repeated = last?.querySelector(
        "button[aria-label='Show reference 1']",
      );
      const entry = last?.querySelector('[data-reference-entry="1"]');
      const nextMarker = next?.querySelector(
        "button[aria-label='Show reference 1']",
      );
      const marked = (node: Element | null | undefined) =>
        node?.getAttribute("data-reference-marked");
      const mouse = async (node: Element | null | undefined, type: string) => {
        await act(async () => {
          node?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
        });
      };
      await mouse(firstMarker, "mouseover");
      expect(marked(entry)).toBe("true");
      expect(marked(nextMarker)).toBeNull();
      await mouse(firstMarker, "mouseout");
      expect(marked(entry)).toBeNull();
      await mouse(entry, "mouseover");
      expect(marked(firstMarker)).toBe("true");
      expect(marked(repeated)).toBe("true");
      await mouse(entry, "mouseout");

      let request: ReviewerReferenceRequest | undefined;
      window.addEventListener(
        REVIEWER_REFERENCE_EVENT,
        (event) => {
          request = (event as CustomEvent<ReviewerReferenceRequest>).detail;
        },
        { once: true },
      );
      await act(async () => firstMarker.click());
      expect(request?.file).toBe("paper.pdf");
      expect(marked(entry)).toBeNull();
      await act(async () => request?.onMarkChange?.(true));
      expect(marked(firstMarker)).toBe("true");
      expect(marked(repeated)).toBe("true");
      expect(marked(entry)).toBe("true");
      await act(async () => request?.onMarkChange?.(false));
      expect(marked(firstMarker)).toBeNull();
      expect(marked(entry)).toBeNull();

      async function showPage(start: number) {
        await act(async () => {
          useAgentChatStore.setState({
            chatProjectRoot: "/paged-review",
            messages: response.slice(start, start + 2),
            tabs: tabs.map((tab) =>
              tab.id === activeTabId
                ? { ...tab, history: { start, total: response.length } }
                : tab,
            ),
          });
        });
      }
      await showPage(1);
      expect(numbers(chat.querySelector('[data-message-index="1"]'))).toEqual([
        "1",
      ]);
      expect(chat.querySelector(panelSelector)).toBeNull();
      await showPage(3);
      expect(numbers(chat.querySelector('[data-message-index="3"]'))).toEqual([
        "2",
        "1",
      ]);
      expect(
        chat.querySelectorAll(`${panelSelector} [data-selection-chip]`),
      ).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
      readHistory.mockRestore();
      useAgentChatStore.setState({ messages, tabs, chatProjectRoot });
      useDocumentStore.setState({ projectRole });
    }
  });
});
