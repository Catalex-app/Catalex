import { invoke } from "@/lib/desktop/core";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import type { ReviewerProject } from "./reviewer-project";
import { recoverLatestAgentWorkspace } from "./agent-workspace";
import {
  prepareProjectExit,
  restoreProjectChats,
} from "./project-chat-lifecycle";

export async function syncReviewerAgentPapers(projectRoot: string) {
  const context = await invoke<{
    projectRoot: string;
    project: ReviewerProject;
  }>("desktop:reviewer:context");
  const { prepareReviewFiles } = await import("./reviewer-evidence");
  const paperFiles = await prepareReviewFiles(
    context.projectRoot,
    context.project.reviewFiles.paths,
  );
  if (useDocumentStore.getState().agentProjectRoot !== projectRoot)
    throw new Error("The active review round has changed.");
  await invoke("reviewer_agent_sync_papers", {
    projectRoot: context.projectRoot,
    expectedReviewId: context.project.review.id,
    paperFiles,
  });
}

export async function switchReviewerAgentRound<T>(
  switchRound: () => Promise<T>,
) {
  if (!useDocumentStore.getState().agentProjectRoot) return switchRound();
  try {
    await prepareProjectExit();
    const result = await switchRound();
    useAgentChatStore.getState().restoreProjectTabs(null);
    useDocumentStore.setState({ agentProjectRoot: null });
    try {
      const { agentProjectRoot } = await invoke<{ agentProjectRoot: string }>(
        "desktop:project:context",
      );
      useDocumentStore.setState({ agentProjectRoot });
      await restoreProjectChats(agentProjectRoot);
      await recoverLatestAgentWorkspace(agentProjectRoot, "reviewer");
    } catch (error) {
      console.error("Could not restore round chats", error);
    }
    return result;
  } finally {
    useAgentChatStore.setState({ isLeavingProject: false });
  }
}
