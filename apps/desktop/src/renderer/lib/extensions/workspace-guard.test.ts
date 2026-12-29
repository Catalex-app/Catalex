// @vitest-environment jsdom
import "@/__tests__/mocks/desktop";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentWorkspaceSession } from "@/lib/agent-workspace";
import { invoke } from "@/lib/desktop/core";
import {
  useDocumentStore,
  getWorkspaceMutationSnapshot,
} from "@/stores/document-store";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { useHistoryWorkspaceStore } from "@/stores/history-workspace-store";
import { useHistoryStore } from "@/stores/history-store";
import {
  useWorkspaceOperationBlockers,
  assertWorkspaceOperation,
  checkWorkspaceOperation,
  checkTargetGitConflict,
  commitWorkspaceFile,
} from "./workspace-guard";

const session: AgentWorkspaceSession = {
  version: 1,
  sessionId: "session",
  projectRoot: "/paper",
  tabId: "tab",
  mode: "edit",
  status: "review",
  createdAt: 0,
  updatedAt: 0,
  candidateRoot: "/draft",
  warnings: [],
};
const target = { projectRoot: "/paper", targetRelativePath: "refs.bib" };
const file = {
  id: "refs.bib",
  relativePath: "refs.bib",
  absolutePath: "/paper/refs.bib",
  name: "refs.bib",
  type: "bib" as const,
  content: "",
  isDirty: false,
};
const codes = () =>
  checkWorkspaceOperation("project-file-write", target).map((b) => b.code);
beforeEach(() => {
  useDocumentStore.setState({
    projectRoot: "/paper",
    projectRole: "author",
    activeFileId: "main.tex",
    files: [
      { ...file, id: "main.tex", relativePath: "main.tex", type: "tex" },
      file,
    ],
  });
});
afterEach(() => {
  useDocumentStore.setState(useDocumentStore.getInitialState());
  useHistoryStore.setState(useHistoryStore.getInitialState());
  useHistoryWorkspaceStore.setState(useHistoryWorkspaceStore.getInitialState());
  useProposedChangesStore.setState(useProposedChangesStore.getInitialState());
  useAgentReviewQueueStore.setState(useAgentReviewQueueStore.getInitialState());
});

it.each([
  "project-file-write",
  "project-file-delete",
  "project-file-create",
] as const)("enforces all source restrictions on %s", (op) => {
  expect(checkWorkspaceOperation(op, target)).toEqual([]);
  useDocumentStore.setState({
    projectRole: "reviewer",
    agentWorkspaceRoot: "/draft",
    isApplyingAgentDraft: true,
    isGitOperationRunning: true,
  });
  useHistoryStore.setState({ isRestoring: true });
  useHistoryWorkspaceStore.setState({ isOpen: true });
  const blockers = checkWorkspaceOperation(
    op,
    { ...target, conflictPaths: ["refs.bib"] },
    () => [],
  );
  expect(blockers.map((b) => b.code)).toEqual(
    expect.arrayContaining([
      "unsupported-role",
      "agent-draft-active",
      "agent-draft-applying",
      "git-operation-running",
      "rewind-open",
      "rewind-restoring",
      "target-git-conflict",
    ]),
  );
  expect(() =>
    assertWorkspaceOperation(op, target, () => [
      { code: "extra", reason: "Stricter" },
    ]),
  ).toThrow(blockers[0].reason);
  expect(checkWorkspaceOperation(op, { projectRoot: "/other" })[0].code).toBe(
    "project-unavailable",
  );
  useDocumentStore.setState({ projectRoot: null });
  expect(checkWorkspaceOperation(op)[0].code).toBe("project-unavailable");
});

it("allows editable draft edits but never source updates, even before review", () => {
  useDocumentStore.setState({ agentWorkspaceRoot: "/draft" });
  expect(codes()).toEqual(["agent-draft-active"]);
  expect(checkWorkspaceOperation("editor-mutate")).toEqual([]);
  useDocumentStore.setState({
    agentWorkspaceRoot: null,
    isAgentWorkspaceReadOnly: true,
  });
  expect(codes()).toEqual(["agent-draft-active"]);
  expect(checkWorkspaceOperation("editor-mutate")[0].code).toBe(
    "editor-readonly",
  );
});

it.each([
  "queued",
  "checking",
  "question",
  "review",
  "revising",
  "applying",
] as const)("blocks %s for the matching project and role", (phase) => {
  const entry = { session, phase, conflicts: [] };
  useAgentReviewQueueStore.setState({
    entries: [
      { ...entry, session: { ...session, projectRole: "reviewer" } },
      { ...entry, session: { ...session, projectRoot: "/other" } },
    ],
  });
  expect(codes()).toEqual([]);
  useAgentReviewQueueStore.setState({ entries: [entry] });
  expect(codes()).toEqual(["agent-review-queue-busy"]);
});

it("includes pending proposals and reviews applying after the last decision", () => {
  useProposedChangesStore.setState({
    activeProjectRoot: "/other",
    changes: [
      {
        id: "1",
        absolutePath: "/paper/a",
        filePath: "a",
        oldContent: "",
        newContent: "a",
        timestamp: 0,
        toolName: "Edit",
      },
    ],
  });
  expect(codes()).toEqual([]);
  useProposedChangesStore.setState({ activeProjectRoot: "/paper" });
  expect(codes()).toEqual(["agent-review-pending"]);
  useProposedChangesStore.setState({
    changes: [],
    workspaceReview: {
      session,
      originalChanges: [],
      decisions: {},
      settlementError: null,
      isApplying: true,
    },
  });
  expect(codes()).toEqual(["agent-review-pending"]);
});

it("uses the cross-file target for conflicts, disk changes, and unloaded files", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      files: [{ path: "sub/refs.bib", document_path: "refs.bib" }],
    })
    .mockRejectedValueOnce(new Error("not a repository"));
  expect((await checkTargetGitConflict("/paper", "refs.bib"))?.code).toBe(
    "target-git-conflict",
  );
  expect(await checkTargetGitConflict("/paper", "refs.bib")).toBeNull();
  useDocumentStore.setState({
    files: [
      {
        ...file,
        content: undefined,
        externalChange: { id: "1", base: "", disk: null },
      },
    ],
  });
  for (const op of ["project-file-write", "project-file-delete"] as const)
    expect(checkWorkspaceOperation(op, target).map((b) => b.code)).toEqual([
      "target-unloaded",
      "target-external-change",
    ]);
  expect(checkWorkspaceOperation("project-file-create", target)).toEqual([]);
});

it("publishes the path lock during a coordinated commit and releases on error", async () => {
  await expect(
    commitWorkspaceFile(
      {
        projectRoot: "/paper",
        relativePath: "refs.bib",
        file,
        content: "new",
        expected: getWorkspaceMutationSnapshot(),
        afterWrite: async (recheck) => recheck(),
        beforeWrite: async () => {
          expect(codes()).toEqual(["document-path-mutating"]);
          throw new Error("abort");
        },
      },
      () => [],
    ),
  ).rejects.toThrow("abort");
  expect(codes()).toEqual([]);
});

it("checks CodeMirror facets, conflict views and snapshot review", () => {
  for (const context of [
    { editorReadOnly: true },
    { editorEditable: false },
    { editorInConflictView: true },
    { editorReviewingSnapshot: true },
  ])
    expect(checkWorkspaceOperation("editor-mutate", context)[0].code).toBe(
      "editor-readonly",
    );
  useHistoryStore.setState({
    reviewingSnapshot: {
      id: "1",
      timestamp: 1,
      message: "",
      labels: [],
      changed_files: [],
    },
    isRestoring: true,
  });
  useHistoryWorkspaceStore.setState({ isOpen: true });
  useDocumentStore.setState({ isApplyingAgentDraft: true });
  expect(checkWorkspaceOperation("editor-mutate").map((b) => b.code)).toEqual(
    expect.arrayContaining([
      "editor-readonly",
      "agent-draft-applying",
      "rewind-open",
      "rewind-restoring",
    ]),
  );
});

it.each([
  "extension-read",
  "chat-attach",
] as const)("allows %s unless a required project or extension policy blocks it", (op) => {
  useDocumentStore.setState({
    projectRoot: null,
    projectRole: "reviewer",
    isGitOperationRunning: true,
  });
  useHistoryWorkspaceStore.setState({ isOpen: true });
  expect(checkWorkspaceOperation(op)).toEqual([]);
  expect(
    checkWorkspaceOperation(op, target, () => [
      { code: "disabled", reason: "Disabled" },
    ]).map((b) => b.code),
  ).toEqual(["project-unavailable", "disabled"]);
});

it("detects the interval before Rewind enters the Git queue and the overlap", async () => {
  useHistoryStore.setState({ isRestoring: true });
  expect(codes()).toEqual(["rewind-restoring"]);
  useDocumentStore.setState({ refreshFiles: async () => {} });
  await useDocumentStore.getState().runGitOperation("/paper", {}, async () => {
    expect(codes()).toEqual(["git-operation-running", "rewind-restoring"]);
  });
  expect(codes()).toEqual(["rewind-restoring"]);
});

it("does not treat an unreadable Git index as an unversioned project", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("Could not read index"));
  await expect(checkTargetGitConflict("/paper", "refs.bib")).rejects.toThrow(
    "Could not read index",
  );
});

it("skips disabled targets and renders only for changes to target blockers", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const renders = vi.fn();
  const [other] = useDocumentStore.getState().files;
  const scan = vi.spyOn(useDocumentStore.getState().files, "find");
  function Probe({ enabled }: { enabled: boolean }) {
    const blockers = useWorkspaceOperationBlockers(
      "project-file-write",
      target,
      undefined,
      enabled,
    );
    renders(blockers);
    return null;
  }
  try {
    act(() => root.render(createElement(Probe, { enabled: false })));
    act(() => root.render(createElement(Probe, { enabled: false })));
    expect(scan).not.toHaveBeenCalled();
    expect(renders.mock.calls[0][0]).toBe(renders.mock.calls[1][0]);
    act(() => root.render(createElement(Probe, { enabled: true })));
    renders.mockClear();
    act(() =>
      useDocumentStore.setState({
        files: [
          { ...other, content: "edited" },
          { ...file, content: "loaded" },
        ],
      }),
    );
    expect(renders).not.toHaveBeenCalled();
    act(() =>
      useDocumentStore.setState({
        files: [other, { ...file, content: undefined }],
      }),
    );
    expect(renders).toHaveBeenLastCalledWith([
      expect.objectContaining({ code: "target-unloaded" }),
    ]);
    act(() =>
      useDocumentStore.setState({
        files: [
          other,
          { ...file, externalChange: { id: "1", base: "", disk: null } },
        ],
      }),
    );
    expect(renders).toHaveBeenLastCalledWith([
      expect.objectContaining({ code: "target-external-change" }),
    ]);
  } finally {
    act(() => root.unmount());
    scan.mockRestore();
    vi.unstubAllGlobals();
  }
});
