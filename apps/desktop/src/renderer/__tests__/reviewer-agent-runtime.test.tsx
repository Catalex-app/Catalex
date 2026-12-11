import { useAgentEvents } from "@/hooks/use-agent-events";
import {
  recoverLatestAgentWorkspace,
  type AgentWorkspaceChange,
  type AgentWorkspaceSession,
} from "@/lib/agent-workspace";
import { invoke } from "@/lib/desktop/core";
import { listen, type Event } from "@/lib/desktop/event";
import * as projectFiles from "@/lib/project-files";
import { prepareReviewFiles } from "@/lib/reviewer-evidence";
import {
  reviewerStageSelectionContext,
  switchReviewerAgentRound,
} from "@/lib/reviewer-agent-runtime";
import { subscribeProjectChats } from "@/lib/project-chat-lifecycle";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import { useDocumentStore } from "@/stores/document-store";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { useSettingsStore } from "@/stores/settings-store";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/reviewer-evidence", () => ({ prepareReviewFiles: vi.fn() }));

const sourceRoot = "/review-source";
const firstRound = "/app/reviews/first/project";
const secondRound = "/app/reviews/second/project";
const papers = [
  {
    file: "paper.pdf",
    documentRevision: "paper-fingerprint",
    pages: [{ page: 1, text: "Paper evidence." }],
  },
];
const draft: AgentWorkspaceSession = {
  version: 2,
  projectRoot: firstRound,
  projectRole: "reviewer",
  sessionId: "review-draft",
  tabId: "review-tab",
  candidateRoot: "/app/reviews/first/agent-workspaces/review-draft/candidate",
  mode: "ask",
  status: "active",
  createdAt: 1,
  updatedAt: 1,
  warnings: [],
};
const proposedChange: AgentWorkspaceChange = {
  id: "summary-change",
  kind: "modified",
  filePath: "summary.md",
  oldFilePath: "summary.md",
  newFilePath: "summary.md",
  sourceAbsolutePath: `${firstRound}/summary.md`,
  candidateAbsolutePath: `${draft.candidateRoot}/summary.md`,
  oldContent: "Original round summary.",
  newContent: "Suggested round summary.",
  binary: false,
  sourceChanged: false,
};

function AgentEvents() {
  useAgentEvents();
  return null;
}

describe("Reviewer round agent runtime", () => {
  let round = "first";
  let workspace: AgentWorkspaceSession | undefined;
  let appliedSummary: string | null;
  const checkpoints = new Map<string, unknown>();
  const shared = new Map<string, string>();
  const handlers = new Map<string, (event: Event<unknown>) => void>();
  const initialDocument = useDocumentStore.getInitialState();
  const initialSettings = useSettingsStore.getInitialState();
  const originalBridge = window.catalex;

  beforeEach(() => {
    round = "first";
    workspace = undefined;
    appliedSummary = null;
    checkpoints.clear();
    shared.clear();
    handlers.clear();
    localStorage.clear();
    useDocumentStore.setState(initialDocument);
    useAgentChatStore.getState().restoreProjectTabs(null);
    useAgentReviewQueueStore.setState({ entries: [] });
    useProposedChangesStore.setState(useProposedChangesStore.getInitialState());
    useSettingsStore.setState({
      defaultAgent: "codex",
      defaultAgentExecutionMode: "default",
      enabledProviders: { ...initialSettings.enabledProviders, codex: true },
    });
    Object.defineProperty(window, "catalex", {
      configurable: true,
      value: {},
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(prepareReviewFiles).mockResolvedValue(papers);
    vi.mocked(listen).mockImplementation(async (name, handler) => {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    });
    vi.spyOn(projectFiles, "scanProjectFolder").mockImplementation(
      async (root) => ({
        folders: [],
        files: [
          {
            relativePath: "paper.pdf",
            absolutePath: `${root}/paper.pdf`,
            type: "pdf",
            fileSize: 42,
          },
          {
            relativePath: "summary.md",
            absolutePath: `${root}/summary.md`,
            type: "other",
            fileSize: 42,
          },
        ],
      }),
    );
    vi.spyOn(projectFiles, "readTexFileContent").mockImplementation(
      async (file) =>
        file.startsWith(sourceRoot)
          ? "A separate file in the user's folder."
          : "Original round summary.",
    );
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const root = `/app/reviews/${round}/project`;
      switch (command) {
        case "desktop:project:context":
          return {
            role: "reviewer",
            projectRoot: sourceRoot,
            agentProjectRoot: root,
          };
        case "desktop:project:acquire":
          return "review-lease";
        case "desktop:reviewer:context":
          return {
            projectRoot: sourceRoot,
            agentProjectRoot: root,
            project: {
              review: { id: round },
              reviewFiles: { paths: ["paper.pdf"] },
            },
          };
        case "desktop:reviewer:switch-round":
          round = String(args?.id);
          return { review: { id: round } };
        case "desktop:workspace-state:read":
          return { value: null, revision: null };
        case "desktop:chat:checkpoint-save":
          expect(args?.projectRoot).toBe(root);
          checkpoints.set(root, structuredClone(args?.snapshot));
          return undefined;
        case "desktop:chat:checkpoint-load":
          expect(args?.projectRoot).toBe(root);
          return checkpoints.get(root) ?? null;
        case "list_shared_sessions":
          expect(args?.projectPath).toBe(root);
          return shared.has(root)
            ? [{ shared_session_id: shared.get(root) }]
            : [];
        case "save_shared_session":
          expect(args?.projectPath).toBe(root);
          shared.set(root, `shared-${round}`);
          return { shared_session_id: shared.get(root) };
        case "list_agent_questions":
          return [];
        case "list_agent_workspaces":
          expect(args?.projectRoot).toBe(root);
          return workspace?.projectRoot === root ? [workspace] : [];
        case "prepare_agent_workspace":
          workspace = {
            ...draft,
            tabId: String(args?.tabId),
            sharedSessionId: String(args?.sharedSessionId),
          };
          return workspace;
        case "reconcile_agent_workspace":
          if (!workspace) throw new Error("No draft to reconcile.");
          workspace = { ...workspace, status: "review" };
          return { session: workspace, changes: [proposedChange] };
        case "resume_agent_workspace":
          if (!workspace || args?.sessionId !== workspace.sessionId)
            throw new Error("No draft to resume.");
          workspace = { ...workspace, status: "active" };
          return workspace;
        case "preview_agent_workspace":
          return {
            session: workspace,
            changes: [proposedChange],
            sourceRevision: "preview-revision",
            projectRevision: "round-revision",
            mergedContents: { [proposedChange.id]: proposedChange.newContent },
            currentContents: { [proposedChange.id]: proposedChange.oldContent },
            conflicts: [],
          };
        case "review_project_state":
          expect(args?.projectRoot).toBe(root);
          return { revision: "round-revision", gitPending: false };
        case "apply_agent_workspace": {
          const decisions = args?.decisions as { content?: string }[];
          appliedSummary = decisions[0]?.content ?? proposedChange.newContent;
          return { applied: true, changedPaths: ["summary.md"], conflicts: [] };
        }
        case "discard_agent_workspace":
          workspace = undefined;
          return undefined;
        default:
          return undefined;
      }
    });
  });

  afterEach(async () => {
    await useDocumentStore.getState().closeProject();
    Object.defineProperty(window, "catalex", {
      configurable: true,
      value: originalBridge,
    });
    useSettingsStore.setState(initialSettings);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openFirstRound() {
    await useDocumentStore.getState().openProject(sourceRoot, "reviewer");
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("list_agent_workspaces", {
        projectRoot: firstRound,
      }),
    );
  }

  it("syncs the selected papers, reviews the provider draft, and applies the accepted change to the round", async () => {
    const container = document.createElement("div");
    const reactRoot = createRoot(container);
    try {
      await openFirstRound();
      await act(async () => reactRoot.render(<AgentEvents />));
      await vi.waitFor(() => expect(handlers.has("codex-complete")).toBe(true));
      const tabId = useAgentChatStore.getState().activeTabId;
      await act(async () => {
        await useAgentChatStore.getState().sendPrompt("Draft a new summary.");
      });
      expect(prepareReviewFiles).toHaveBeenCalledWith(sourceRoot, [
        "paper.pdf",
      ]);
      expect(invoke).toHaveBeenCalledWith(
        "reviewer_agent_sync_papers",
        expect.objectContaining({
          expectedReviewId: "first",
          paperFiles: papers,
        }),
      );
      expect(invoke).toHaveBeenCalledWith(
        "prepare_agent_workspace",
        expect.objectContaining({
          projectRoot: firstRound,
          tabId,
          mode: "ask",
        }),
      );
      expect(invoke).toHaveBeenCalledWith(
        "execute_codex_code",
        expect.objectContaining({
          projectPath: draft.candidateRoot,
          sourceProjectPath: firstRound,
          prompt: expect.stringContaining("Draft a new summary."),
          tabId,
        }),
      );
      const calls = vi.mocked(invoke).mock.calls.map(([name]) => name);
      expect(calls.indexOf("reviewer_agent_sync_papers")).toBeLessThan(
        calls.indexOf("prepare_agent_workspace"),
      );
      expect(calls.indexOf("prepare_agent_workspace")).toBeLessThan(
        calls.indexOf("execute_codex_code"),
      );

      await act(async () => {
        handlers.get("codex-complete")?.({
          event: "codex-complete",
          id: 1,
          payload: { tab_id: tabId, success: true },
        });
        await vi.waitFor(() =>
          expect(useAgentReviewQueueStore.getState().entries).toEqual([
            expect.objectContaining({ phase: "review" }),
          ]),
        );
        await vi.waitFor(() =>
          expect(
            useAgentChatStore.getState().tabs.find((tab) => tab.id === tabId),
          ).toMatchObject({ isSettling: false }),
        );
      });
      expect(invoke).toHaveBeenCalledWith("reconcile_agent_workspace", {
        projectRoot: firstRound,
        sessionId: draft.sessionId,
        outcome: "success",
      });
      expect(
        useDocumentStore.getState().files.map((file) => file.absolutePath),
      ).toEqual([`${sourceRoot}/paper.pdf`, `${sourceRoot}/summary.md`]);
      const review = useProposedChangesStore.getState();
      expect(review.changes).toHaveLength(1);
      await act(async () => review.keepChange(review.changes[0].id));
      expect(invoke).toHaveBeenCalledWith(
        "apply_agent_workspace",
        expect.objectContaining({
          projectRoot: firstRound,
          sessionId: draft.sessionId,
          decisions: [
            expect.objectContaining({
              changeId: proposedChange.id,
              accept: true,
            }),
          ],
        }),
      );
      expect(appliedSummary).toBe(proposedChange.newContent);
      expect(shared.get(firstRound)).toBe("shared-first");
    } finally {
      await act(async () => reactRoot.unmount());
    }
  });

  it("refines the owning stage chat's draft with a proposed selection", async () => {
    await openFirstRound();
    await recoverLatestAgentWorkspace(firstRound, "reviewer");
    const chat = useAgentChatStore.getState();
    const tabId = chat.createTab("summary");
    const tab = useAgentChatStore
      .getState()
      .tabs.find(({ id }) => id === tabId)!;
    const reviewSession: AgentWorkspaceSession = {
      ...draft,
      tabId,
      sharedSessionId: tab.sharedSessionId,
      status: "review",
    };
    workspace = reviewSession;
    chat._setAgentWorkspace(tabId, reviewSession);
    await useAgentReviewQueueStore.getState().enqueue(reviewSession);
    expect(useDocumentStore.getState().agentWorkspaceSessionId).toBeNull();
    expect(useProposedChangesStore.getState().workspaceReview?.session).toEqual(
      reviewSession,
    );

    const selection = reviewerStageSelectionContext(
      { id: "summary", label: "Summary" },
      proposedChange.newContent!,
      { from: 0, to: 9, text: "Suggested", clear: () => {} },
    );
    expect(selection?.label).toBe("@Summary:1:1-1:10");
    await chat.sendPrompt("Make the selected wording more specific.", [
      selection!,
    ]);
    chat._setStreaming(tabId, false);
    expect(
      useAgentChatStore.getState().tabs.find(({ id }) => id === tabId)?.error,
    ).toBeNull();

    expect(invoke).toHaveBeenCalledWith("resume_agent_workspace", {
      projectRoot: firstRound,
      sessionId: draft.sessionId,
      tabId,
      sharedSessionId: tab.sharedSessionId,
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "prepare_agent_workspace",
      expect.anything(),
    );
    expect(invoke).toHaveBeenCalledWith(
      "execute_codex_code",
      expect.objectContaining({
        projectPath: draft.candidateRoot,
        sourceProjectPath: firstRound,
        tabId,
        prompt: expect.stringContaining(
          "User feedback:\n[Selected text]\nFile: summary.md\nRange: line 1, column 1 to line 1, column 10\nText:\nSuggested",
        ),
      }),
    );
    expect(useAgentReviewQueueStore.getState().entries[0]).toMatchObject({
      phase: "revising",
      session: { sessionId: draft.sessionId, status: "active" },
    });
  });

  it("checkpoints chats per round and restores each when switching back", async () => {
    await openFirstRound();
    const onSaveError = vi.fn();
    const stopSaving = subscribeProjectChats(onSaveError);
    async function changeRound(id: string) {
      await switchReviewerAgentRound(() =>
        invoke("desktop:reviewer:switch-round", { id }),
      );
    }
    function addMessage(tabId: string, text: string) {
      useAgentChatStore.getState()._appendMessage(tabId, {
        type: "user",
        message: { content: [{ type: "text", text }] },
      });
    }
    function savedChat(id: string, text: string) {
      return expect.objectContaining({
        id,
        messages: [
          expect.objectContaining({
            message: { content: [{ type: "text", text }] },
          }),
        ],
      });
    }
    try {
      const firstId = useAgentChatStore.getState().activeTabId;
      addMessage(firstId, "First round chat");
      await vi.waitFor(() =>
        expect(checkpoints.get(firstRound)).toMatchObject({
          tabs: [savedChat(firstId, "First round chat")],
        }),
      );

      await changeRound("second");
      expect(useAgentChatStore.getState().chatProjectRoot).toBe(secondRound);
      expect(
        useAgentChatStore.getState().tabs.map((tab) => tab.id),
      ).not.toContain(firstId);
      const secondId = useAgentChatStore.getState().activeTabId;
      addMessage(secondId, "Second round chat");

      await changeRound("first");
      expect(useAgentChatStore.getState().chatProjectRoot).toBe(firstRound);
      expect(useAgentChatStore.getState().tabs).toContainEqual(
        savedChat(firstId, "First round chat"),
      );

      await changeRound("second");
      expect(useAgentChatStore.getState().tabs).toContainEqual(
        savedChat(secondId, "Second round chat"),
      );
      expect(onSaveError).not.toHaveBeenCalled();
    } finally {
      stopSaving();
    }
  });

  it("recovers a pending native draft when opening the round after a restart", async () => {
    workspace = { ...draft, status: "review" };
    await openFirstRound();
    await vi.waitFor(() =>
      expect(useAgentReviewQueueStore.getState().entries).toEqual([
        expect.objectContaining({
          phase: "review",
          session: expect.objectContaining({ sessionId: draft.sessionId }),
        }),
      ]),
    );
    expect(useProposedChangesStore.getState().changes).toEqual([
      expect.objectContaining({ filePath: "summary.md" }),
    ]);
  });
});
