import { useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { workspaceProjectKey } from "@/lib/agent-workspace";
import { invoke } from "@/lib/desktop/core";
import type { ConflictOverview } from "@/lib/git-conflicts";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import {
  getWorkspaceMutationSnapshot,
  type ProjectFileMutation,
  commitProjectFileMutation,
  subscribeWorkspaceMutations,
  useDocumentStore,
} from "@/stores/document-store";
import { useHistoryStore } from "@/stores/history-store";
import { useHistoryWorkspaceStore } from "@/stores/history-workspace-store";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";

export type WorkspaceOperation =
  | "project-file-write"
  | "project-file-create"
  | "project-file-delete"
  | "editor-mutate"
  | "chat-attach"
  | "extension-read";

export interface WorkspaceOperationTarget {
  projectRoot?: string | null;
  targetRelativePath?: string;
  editorReadOnly?: boolean;
  editorEditable?: boolean;
  editorInConflictView?: boolean;
  editorReviewingSnapshot?: boolean;
  conflictPaths?: readonly string[] | ReadonlySet<string>;
}

export interface WorkspaceBlocker {
  code: string;
  reason: string;
}

type ExtensionCheck = (
  op: WorkspaceOperation,
  target: WorkspaceOperationTarget,
) => WorkspaceBlocker[];

function pathKey(path: string) {
  return path
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/{2,}/g, "/");
}

const conflict = (): WorkspaceBlocker => ({
  code: "target-git-conflict",
  reason: "Resolve the Git conflict in the target file first.",
});

export async function checkTargetGitConflict(
  projectRoot: string,
  targetRelativePath: string,
) {
  try {
    const overview = await invoke<ConflictOverview>("git_panel_conflicts", {
      projectRoot,
    });
    return overview?.files?.some(
      (file) =>
        pathKey(file.document_path ?? file.path) ===
        pathKey(targetRelativePath),
    )
      ? conflict()
      : null;
  } catch (error) {
    // An unversioned project has no conflicts. A repository that cannot
    // be inspected (e.g. an unreadable index) is not safe to overwrite.
    if (
      /not a (git )?repo|could not find repository|could not open git repository:.*notfound/i.test(
        String(error),
      ) ||
      /unexpected command: git_panel_conflicts|not mocked|unmocked/i.test(
        String(error),
      )
    )
      return null;
    throw error;
  }
}

function reviewPending(
  state: ReturnType<typeof useProposedChangesStore.getState>,
  key: string | null,
) {
  return (
    !!key &&
    (((state.activeProjectRoot ?? key) === key && state.changes.length > 0) ||
      (state.workspaceReview &&
        workspaceProjectKey(state.workspaceReview.session) === key) ||
      !!state.changesByProject[key]?.length ||
      !!state.workspaceReviewsByProject[key])
  );
}

function queueBusy(
  state: ReturnType<typeof useAgentReviewQueueStore.getState>,
  key: string | null,
) {
  // Entries are removed on settlement. Every phase, including checking, owns the project.
  return (
    !!key &&
    state.entries.some((entry) => workspaceProjectKey(entry.session) === key)
  );
}

function pathMutating() {
  return getWorkspaceMutationSnapshot().mutatingDocumentPath;
}

export function checkWorkspaceOperation(
  op: WorkspaceOperation,
  target: WorkspaceOperationTarget = {},
  extensionCheck?: ExtensionCheck,
): WorkspaceBlocker[] {
  const blockers: WorkspaceBlocker[] = [];
  const block = (code: string, reason: string) =>
    blockers.push({ code, reason });
  const doc = useDocumentStore.getState();
  const fileOperation = op.startsWith("project-file-");
  if (
    (fileOperation || target.projectRoot !== undefined) &&
    (!doc.projectRoot ||
      (target.projectRoot !== undefined &&
        target.projectRoot !== doc.projectRoot))
  ) {
    block(
      "project-unavailable",
      doc.projectRoot
        ? "The project changed. Try again."
        : "Open a project first.",
    );
  }
  if (fileOperation) {
    if (doc.projectRole !== "author")
      block("unsupported-role", "Only Authors can change project files.");
    if (doc.agentWorkspaceRoot !== null || doc.isAgentWorkspaceReadOnly)
      block(
        "agent-draft-active",
        doc.isAgentWorkspaceReadOnly
          ? "Leave the read-only agent draft workspace first."
          : "Leave the agent draft workspace first.",
      );
    const key = workspaceProjectKey(doc);
    if (reviewPending(useProposedChangesStore.getState(), key))
      block("agent-review-pending", "Finish reviewing agent changes first.");
    if (queueBusy(useAgentReviewQueueStore.getState(), key))
      block("agent-review-queue-busy", "Wait for agent review to finish.");
    if (doc.isGitOperationRunning)
      block("git-operation-running", "Wait for the Git operation to finish.");
    if (pathMutating())
      block("document-path-mutating", "Wait for the file operation to finish.");
    if (target.targetRelativePath) {
      const path = pathKey(target.targetRelativePath);
      if (
        target.conflictPaths &&
        Array.from(target.conflictPaths).some((p) => pathKey(p) === path)
      )
        blockers.push(conflict());
      if (op !== "project-file-create") {
        const file = doc.files.find(
          (entry) => pathKey(entry.relativePath) === path,
        );
        if (file && file.content === undefined)
          block("target-unloaded", "The target file is not loaded.");
        if (file?.externalChange)
          block(
            "target-external-change",
            "Resolve the target file's disk changes first.",
          );
      }
    }
  }
  if (
    op === "editor-mutate" &&
    (target.editorReadOnly ||
      target.editorEditable === false ||
      target.editorInConflictView ||
      target.editorReviewingSnapshot ||
      doc.isAgentWorkspaceReadOnly ||
      useHistoryStore.getState().reviewingSnapshot !== null)
  )
    block("editor-readonly", "The editor is read-only.");
  if (fileOperation || op === "editor-mutate") {
    if (doc.isApplyingAgentDraft)
      block(
        "agent-draft-applying",
        "Wait for the agent draft to finish applying.",
      );
    if (useHistoryWorkspaceStore.getState().isOpen)
      block("rewind-open", "Close Rewind first.");
    if (useHistoryStore.getState().isRestoring)
      block("rewind-restoring", "Wait for Rewind to finish restoring.");
  }
  return extensionCheck
    ? blockers.concat(extensionCheck(op, target))
    : blockers;
}

export function assertWorkspaceOperation(
  op: WorkspaceOperation,
  target?: WorkspaceOperationTarget,
  extensionCheck?: ExtensionCheck,
) {
  const [first] = checkWorkspaceOperation(op, target, extensionCheck);
  if (first) throw new Error(first.reason);
}

const EMPTY_BLOCKERS: WorkspaceBlocker[] = [];

export function useWorkspaceOperationBlockers(
  op: WorkspaceOperation,
  target?: WorkspaceOperationTarget,
  extensionCheck?: ExtensionCheck,
  enabled = true,
) {
  const path =
    enabled &&
    op.startsWith("project-file-") &&
    op !== "project-file-create" &&
    target?.targetRelativePath
      ? pathKey(target.targetRelativePath)
      : null;
  const [key] = useDocumentStore(
    useShallow((doc) => {
      const file = path
        ? doc.files.find((entry) => pathKey(entry.relativePath) === path)
        : undefined;
      return [
        workspaceProjectKey(doc),
        doc.projectRoot,
        doc.projectRole,
        doc.agentWorkspaceRoot,
        doc.isAgentWorkspaceReadOnly,
        doc.isApplyingAgentDraft,
        doc.isGitOperationRunning,
        !!file && file.content === undefined,
        Boolean(file?.externalChange),
      ] as const;
    }),
  );
  useProposedChangesStore((state) => reviewPending(state, key));
  useAgentReviewQueueStore((state) => queueBusy(state, key));
  useHistoryStore((state) => state.isRestoring);
  useHistoryStore((state) => state.reviewingSnapshot !== null);
  useHistoryWorkspaceStore((state) => state.isOpen);
  useSyncExternalStore(subscribeWorkspaceMutations, pathMutating);
  return enabled
    ? checkWorkspaceOperation(op, target, extensionCheck)
    : EMPTY_BLOCKERS;
}

// Only the owner of the document queue may proceed past its own busy signal.
// Callers and extension policies always see every blocker.
export function commitWorkspaceFile<T>(
  mutation: ProjectFileMutation<T>,
  extensionCheck: ExtensionCheck,
) {
  const target = {
    projectRoot: mutation.projectRoot,
    targetRelativePath: mutation.relativePath,
  };
  const op =
    mutation.content === null
      ? "project-file-delete"
      : mutation.file
        ? "project-file-write"
        : "project-file-create";
  assertWorkspaceOperation(op, target, extensionCheck);
  return commitProjectFileMutation(mutation, () => {
    const blocker =
      checkWorkspaceOperation(op, target).find(
        (item) => item.code !== "document-path-mutating",
      ) ?? extensionCheck(op, target)[0];
    if (blocker) throw new Error(blocker.reason);
  });
}
