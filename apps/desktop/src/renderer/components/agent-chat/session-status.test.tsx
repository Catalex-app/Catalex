import { act } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@/lib/desktop/core";
import { SHARED_SESSION_SAVED_EVENT } from "@/lib/workspace-events";
import { SessionSelector } from "./session-selector";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentQuestion } from "@/stores/agent-question-store";
import type { ReviewQueueEntry } from "@/stores/agent-review-queue-store";
import { type TabState, useAgentChatStore } from "@/stores/agent-chat-store";
import { SessionStatusIndicator, useSessionStatus } from "./session-status";

const state = vi.hoisted(() => ({
  questions: [] as AgentQuestion[],
  entries: [] as ReviewQueueEntry[],
  projectRoot: "/project" as string | null,
}));

vi.mock("@/stores/agent-question-store", () => ({
  useAgentQuestionStore: (select: (value: typeof state) => unknown) =>
    select(state),
}));
vi.mock("@/stores/agent-review-queue-store", () => ({
  useAgentReviewQueueStore: (select: (value: typeof state) => unknown) =>
    select(state),
}));
vi.mock("@/stores/document-store", () => ({
  useDocumentStore: (select: (value: typeof state) => unknown) => select(state),
}));

const question: AgentQuestion = {
  requestId: "question-1",
  tabId: "tab-1",
  sessionId: "runtime-1",
  projectRoot: "/project",
  question: "Which changes should I keep?",
  options: [{ label: "Update draft" }],
};

function Status({ tab }: { tab: TabState }) {
  return <SessionStatusIndicator status={useSessionStatus()(tab)} />;
}

function render(patch: Partial<TabState> = {}) {
  const tab = {
    ...useAgentChatStore.getState().tabs[0],
    id: "tab-1",
    runtimeSessionKey: "runtime-1",
    isStreaming: false,
    messages: [],
    ...patch,
  };
  return renderToStaticMarkup(<Status tab={tab} />);
}

function enqueue(phase: ReviewQueueEntry["phase"], projectRoot = "/project") {
  state.entries = [
    {
      session: {
        version: 2,
        sessionId: "workspace-1",
        tabId: "tab-1",
        projectRoot,
        mode: "edit",
        status: "review",
        createdAt: 0,
        updatedAt: 0,
        sourceCommit: "fixture-source",
        baselineCommit: "fixture-baseline",
        candidateRoot: "/candidate",
        warnings: [],
      },
      phase,
      conflicts: [],
    },
  ];
}

beforeEach(() => {
  state.questions = [];
  state.entries = [];
  state.projectRoot = "/project";
});

it("refreshes session history on open and matching saves only while open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const list = vi.fn(async () => []);
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "list_shared_sessions" ? list() : undefined,
  );
  const save = (projectRoot = "/project") =>
    act(async () => {
      window.dispatchEvent(
        new CustomEvent(SHARED_SESSION_SAVED_EVENT, {
          detail: { projectRoot },
        }),
      );
    });
  try {
    await act(async () => root.render(<SessionSelector />));
    await save();
    expect(list).not.toHaveBeenCalled();
    await act(async () => {
      host
        .querySelector("button")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
    });
    expect(list).toHaveBeenCalledOnce();
    await save("/other");
    expect(list).toHaveBeenCalledOnce();
    await save();
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await save();
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.mocked(invoke).mockReset();
    vi.unstubAllGlobals();
  }
});

it.each([
  false,
  true,
])("resets archived rows and restore confirmation on reopen (mid-fade: %s)", async (midFade) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.mocked(invoke).mockResolvedValue([
    {
      shared_session_id: "old",
      archived: true,
      title: "Old chat",
      last_provider: "claude",
      last_modified: Date.now(),
    },
  ]);
  // Radix reads a live animation name to decide whether to keep closing rows mounted.
  const computedStyle = window.getComputedStyle;
  if (midFade)
    vi.stubGlobal("getComputedStyle", (element: Element) => {
      const style = computedStyle(element);
      if (element.matches('[role="menu"]')) {
        Object.defineProperty(style, "animationName", {
          get: () =>
            element.getAttribute("data-state") === "closed"
              ? "fade-out"
              : "fade-in",
        });
      }
      return style;
    });
  const open = () =>
    act(async () => {
      host
        .querySelector("button")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
    });
  const toggleArchived = () =>
    act(() => {
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent === "Archived (1)")!
        .click();
    });
  const restore = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Restore chat"]');
  const confirmation = () =>
    Array.from(document.querySelectorAll("span")).find(
      (span) => span.textContent === "Restore?",
    )!;
  try {
    await act(async () => root.render(<SessionSelector />));
    await open();
    toggleArchived();
    act(() => restore()!.click());
    expect(confirmation().classList.contains("opacity-100")).toBe(true);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    if (midFade)
      expect(confirmation().classList.contains("opacity-100")).toBe(true);
    else expect(restore()).toBeNull();
    await open();
    expect(restore()).toBeNull();
    toggleArchived();
    expect(confirmation().classList.contains("opacity-0")).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.mocked(invoke).mockReset();
    vi.unstubAllGlobals();
  }
});

describe("session status", () => {
  it("animates working agents and leaves idle sessions unmarked", () => {
    expect(render()).toBe("");
    expect(render({ isStreaming: true })).toContain(
      'aria-label="Agent working"',
    );
    expect(render({ isStreaming: true })).toContain("animate-ping");
  });

  it("prioritizes a live question over streaming with an accessible amber indicator", () => {
    state.questions = [question];
    const html = render({ isStreaming: true });
    expect(html).toContain('aria-label="Awaiting your answer"');
    expect(html).not.toContain('title="Awaiting your answer"');
    expect(html).toContain("text-amber-500");
    expect(html).not.toContain("animate-ping");
  });

  it("ignores live questions for an old runtime or a different project", () => {
    state.questions = [{ ...question, sessionId: "old-runtime" }];
    expect(render({ isStreaming: true })).toContain(
      'aria-label="Agent working"',
    );
    state.questions = [{ ...question, projectRoot: "/other" }];
    expect(render({ isStreaming: true })).toContain(
      'aria-label="Agent working"',
    );
  });

  it("restores an unanswered saved question but ignores answered or foreign questions", () => {
    expect(render({ pendingQuestion: question })).toContain(
      'aria-label="Awaiting your answer"',
    );
    expect(
      render({ pendingQuestion: { ...question, projectRoot: "/other" } }),
    ).toBe("");
    expect(
      render({
        pendingQuestion: question,
        messages: [{ type: "user", uuid: "question-answer-question-1" }],
      }),
    ).toBe("");
  });

  it.each([
    "queued",
    "checking",
  ] as const)("shows a purple queue clock for %s", (phase) => {
    enqueue(phase);
    const html = render();
    expect(html).toContain('aria-label="Waiting for review"');
    expect(html).toContain("text-violet-600");
    expect(html).toContain("lucide-clock");
  });

  it("shows amber review and conflict question states", () => {
    enqueue("review");
    expect(render()).toContain('aria-label="Draft ready for review"');
    expect(render()).toContain("text-amber-500");
    enqueue("question");
    expect(render({ isStreaming: true })).toContain(
      'aria-label="Awaiting your answer"',
    );
  });

  it("shows pause state and gives an unanswered question priority", () => {
    expect(render({ pauseState: "paused" })).toContain(
      'aria-label="Agent paused"',
    );
    expect(
      render({ pauseState: "paused", pendingQuestion: question }),
    ).toContain('aria-label="Awaiting your answer"');
  });

  it("ignores review entries belonging to another project", () => {
    enqueue("review", "/other");
    expect(render()).toBe("");
  });
});
