import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  workspace: vi.fn(() => null),
  processed: vi.fn(),
  stopEvents: vi.fn(),
  ask: vi.fn(),
  prepare: vi.fn(),
  subscribe: vi.fn(() => () => {}),
  setChatState: vi.fn(),
  toast: vi.fn(),
  project: { projectRoot: null as string | null, projectRole: "author" },
  handler: null as
    | null
    | ((event: { preventDefault: () => void }) => Promise<void>),
}));
vi.mock("@/lib/desktop/window", () => ({
  getCurrentWindow: () => ({
    close: mocks.close,
    setTitle: vi.fn(),
    onCloseRequested: async (handler: typeof mocks.handler) => {
      mocks.handler = handler;
      return () => {};
    },
  }),
}));
vi.mock("@/lib/desktop/dialog", () => ({ ask: mocks.ask }));
vi.mock("@/lib/project-chat-lifecycle", () => ({
  prepareProjectExit: mocks.prepare,
  subscribeProjectChats: mocks.subscribe,
  ProjectExitCanceled: class extends Error {},
  CommentSaveExitError: class extends Error {},
}));
vi.mock("@/stores/document-store", () => ({
  useDocumentStore: (select: (state: typeof mocks.project) => unknown) =>
    select(mocks.project),
}));
vi.mock("@/components/reviewer-project", () => ({
  ReviewerProjectScreen: () => <div data-testid="reviewer-project" />,
}));
vi.mock("@/stores/agent-chat-store", () => ({
  useAgentChatStore: { setState: mocks.setChatState },
}));
vi.mock("@/stores/onboarding-store", () => ({
  useOnboardingStore: (select: (state: { completed: boolean }) => unknown) =>
    select({ completed: true }),
}));
vi.mock("@/stores/proposed-changes-store", () => ({
  getProposedChangesProjectKey: vi.fn(),
  useProposedChangesStore: { getState: () => ({ activateProject: vi.fn() }) },
}));
vi.mock("@/hooks/use-keyboard-shortcuts", () => ({
  useKeyboardShortcuts: vi.fn(),
}));
vi.mock("@/hooks/use-project-file-watch", () => ({
  useProjectFileWatch: vi.fn(),
}));
vi.mock("@/hooks/use-agent-events", () => ({
  useAgentEvents() {
    const [updates, setUpdates] = useState(0);
    useEffect(() => {
      const update = () => setUpdates((count) => count + 1);
      window.addEventListener("background-chat", update);
      return () => {
        mocks.stopEvents();
        window.removeEventListener("background-chat", update);
      };
    }, []);
    mocks.processed(updates);
  },
}));
vi.mock("@/components/project-picker", () => ({ ProjectPicker: () => null }));
vi.mock("@/components/onboarding", () => ({ Onboarding: () => null }));
vi.mock("@/components/comment-close-dialog", () => ({
  CommentCloseDialog: () => null,
}));
vi.mock("@/components/agent-chat/agent-question-prompt", () => ({
  ProjectChangedDialog: () => null,
}));
vi.mock("@/components/workspace/git-credential-recovery", () => ({
  GitCredentialRecovery: () => null,
}));
vi.mock("@/components/workspace/history-workspace", () => ({
  HistoryWorkspace: mocks.workspace,
}));
vi.mock("@/components/workspace/workspace-layout", () => ({
  WorkspaceLayout: () => null,
}));
vi.mock("@/components/settings/solar-mode-effect", () => ({
  SolarModeEffect: () => null,
}));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));
vi.mock("sonner", () => ({ toast: { error: mocks.toast } }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("project screen", () => {
  afterEach(() => {
    mocks.project = { projectRoot: null, projectRole: "author" };
  });

  it("processes background chat updates without rendering the Author history tree again", async () => {
    mocks.project.projectRoot = "/paper";
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(<App />));
      expect(mocks.workspace).toHaveBeenCalledOnce();
      act(() => {
        window.dispatchEvent(new Event("background-chat"));
      });
      expect(mocks.processed).toHaveBeenLastCalledWith(1);
      expect(mocks.workspace).toHaveBeenCalledOnce();
    } finally {
      act(() => root.unmount());
    }
    expect(mocks.stopEvents).toHaveBeenCalledOnce();
  });

  it("shows a Reviewer project inside the shared, animated project screen", async () => {
    mocks.project = { projectRoot: "/paper", projectRole: "reviewer" };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<App />));
    // Leaving a project animates only from inside [data-project-screen].
    expect(
      container.querySelector(
        '[data-project-screen] [data-testid="reviewer-project"]',
      ),
    ).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });
});

describe("window close after a save failure", () => {
  let root: Root;
  let container: HTMLDivElement;
  const requestClose = () => mocks.handler!({ preventDefault: vi.fn() });
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.close.mockResolvedValue(undefined);
    mocks.prepare.mockResolvedValue(undefined);
    mocks.ask.mockResolvedValue(false);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<App />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("keeps the normal save-before-close path without asking to discard", async () => {
    await act(async () => requestClose());
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("defaults to staying open and permits retry without discarding buffers", async () => {
    mocks.prepare.mockRejectedValueOnce(
      new Error("Native service is unavailable"),
    );
    await act(async () => requestClose());
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.ask).toHaveBeenCalledWith(
      expect.stringContaining("unsaved manuscript, chat, and comment changes"),
      expect.objectContaining({
        defaultButton: "cancel",
        cancelLabel: "Stay open",
        okLabel: "Close anyway",
      }),
    );
    expect(mocks.setChatState.mock.calls).toEqual([
      [{ isLeavingProject: false }],
    ]);
    await act(async () => requestClose());
    expect(mocks.prepare).toHaveBeenCalledTimes(2);
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("cancels a pending update restart when a failed save is declined", async () => {
    const invoke = vi.fn();
    const previous = window.catalex;
    window.catalex = { invoke } as unknown as typeof window.catalex;
    try {
      mocks.prepare.mockRejectedValueOnce(new Error("Save failed"));
      await act(async () => requestClose());
      expect(invoke).toHaveBeenCalledWith("desktop:window:cancelClose");
      expect(mocks.close).not.toHaveBeenCalled();
    } finally {
      window.catalex = previous;
    }
  });

  it("closes after explicit discard without retrying the failed save", async () => {
    mocks.prepare.mockRejectedValueOnce(
      new Error("Native service is unavailable"),
    );
    mocks.ask.mockResolvedValueOnce(true);
    await act(async () => requestClose());
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("keeps duplicate close requests from opening multiple discard dialogs", async () => {
    mocks.prepare.mockRejectedValueOnce(new Error("Save failed"));
    let answer!: (value: boolean) => void;
    mocks.ask.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    let first!: Promise<void>;
    await act(async () => {
      first = requestClose();
      await Promise.resolve();
    });
    await act(async () => requestClose());
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mocks.prepare).toHaveBeenCalledOnce();
    await act(async () => {
      answer(false);
      await first;
    });
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("stays open if the confirmation cannot be shown", async () => {
    mocks.prepare.mockRejectedValueOnce(new Error("Save failed"));
    mocks.ask.mockRejectedValueOnce(new Error("Dialog unavailable"));
    await act(async () => requestClose());
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining("Dialog unavailable"),
    );
  });
});
