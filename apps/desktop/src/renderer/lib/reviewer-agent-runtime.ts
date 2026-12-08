import { invoke } from "@/lib/desktop/core";
import { offsetToLineCol, useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import type { AgentComposerContext } from "@/components/agent-chat/chat-composer";
import type { MarkdownSelection } from "@/components/workspace/editor/markdown-editor";
import { isSameSelectionContext, type ChatContextBadge } from "./chat-context";
import { PRODUCT_NAME } from "../../branding";
import type { LibraryPrompt } from "../../prompt-library";
import type { ReviewStep } from "../../reviewer-guidance";
import type { ReviewerProject } from "./reviewer-project";
import {
  flushReviewerWorkflowWrites,
  isTextStage,
  reviewerStageFileName,
} from "./reviewer-workflow";
import { recoverLatestAgentWorkspace } from "./agent-workspace";
import {
  prepareProjectExit,
  restoreProjectChats,
} from "./project-chat-lifecycle";

export function selectReviewerStageChat(
  stage: ReviewStep,
  chatId?: string | null,
) {
  const chat = useAgentChatStore.getState();
  if (!chat.chatProjectRoot || chat.isLeavingProject) return;
  const active = chat.tabs.find(
    (tab) => tab.id === chat.activeTabId && !tab.archived,
  );
  if (active?.reviewStage && active.reviewStage !== stage)
    useAgentChatStore.setState({
      reviewStageSelections: {
        ...chat.reviewStageSelections,
        [active.reviewStage]: active.id,
      },
    });
  const tabs = chat.tabs.filter(
    (tab) => tab.reviewStage === stage && !tab.archived,
  );
  const preferredId =
    active?.reviewStage === stage
      ? active.id
      : chat.reviewStageSelections[stage];
  const selected =
    chatId === undefined
      ? (tabs.find((tab) => tab.id === preferredId) ?? tabs[0])
      : tabs.find((tab) => tab.id === chatId);
  if (selected) chat.setActiveTab(selected.id);
  else if (chatId == null) chat.createTab(stage);
}

export function reviewerStageSelectionContext(
  stage: { id: ReviewStep; label: string },
  text: string,
  { text: excerpt, from, to }: MarkdownSelection,
): ChatContextBadge | null {
  if (!excerpt.trim() || text.slice(from, to) !== excerpt) return null;
  const start = offsetToLineCol(text, from);
  const end = offsetToLineCol(text, to);
  return {
    label: `@${stage.label}:${start.line}:${start.col}-${end.line}:${end.col}`,
    filePath: reviewerStageFileName(stage.id),
    selectedText: excerpt,
  };
}

export function reviewerComposerContext(
  stage: ReviewStep,
  library: LibraryPrompt[],
  paper: Pick<
    AgentComposerContext,
    | "liveContexts"
    | "onRemoveLiveContext"
    | "onActivateContext"
    | "onPreviewContext"
  >,
  hasStageText = false,
  proposalWaiting = false,
): AgentComposerContext {
  const textStage = isTextStage(stage);
  return {
    ...paper,
    placeholder: `Write with ${PRODUCT_NAME}…`,
    prompts: library.filter(
      (prompt) => prompt.enabled && prompt.stages?.includes(stage),
    ),
    onAccepted: textStage
      ? useAgentChatStore.getState().requestDrawerOpen
      : undefined,
    resolvePrompt: (prompt, contexts) => {
      if (textStage && proposalWaiting)
        return { unavailable: "Review the proposal first" };
      if (textStage && !hasStageText)
        return {
          unavailable:
            stage === "summary"
              ? "Write your summary first"
              : "Write your text first",
        };
      const selections = contexts.filter(
        (badge) => badge.pdf && badge.selectedText.trim(),
      );
      const context =
        selections.find((badge) => !badge.selectionPinned) ?? selections[0];
      return prompt.availability === "selection" && !context
        ? { unavailable: "Select text first" }
        : { context };
    },
  };
}

export function attachReviewerPaper(
  stage: ReviewStep,
  badge: ChatContextBadge,
) {
  const chat = useAgentChatStore.getState();
  const tab = chat.tabs.find(({ id }) => id === chat.activeTabId);
  if (tab?.reviewStage !== stage || chat.isLeavingProject) return;
  const { pinnedContexts } = tab.draft;
  chat.saveDraft(tab.id, {
    ...tab.draft,
    pinnedContexts: [
      ...pinnedContexts.filter((item) => !isSameSelectionContext(item, badge)),
      badge,
    ],
  });
}

export async function syncReviewerAgentPapers(projectRoot: string) {
  await flushReviewerWorkflowWrites();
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
