import type { ProjectRole } from "../../project-role";
import {
  REVIEW_GUIDANCE_STAGES,
  type ReviewStep,
} from "../../reviewer-guidance";

export interface AgentProjectIdentity {
  projectRoot: string | null;
  projectRole?: ProjectRole;
  agentProjectRoot?: string | null;
}

async function syncPapers(root: string) {
  const { syncReviewerAgentPapers } = await import("./reviewer-agent-runtime");
  await syncReviewerAgentPapers(root);
}

export function agentProjectRoot(state: AgentProjectIdentity) {
  return state.projectRole === "reviewer" &&
    state.agentProjectRoot !== undefined
    ? state.agentProjectRoot
    : state.projectRoot;
}

export function agentRuntimeProject(state: AgentProjectIdentity) {
  const documentEditor = state.projectRole !== "reviewer";
  return {
    projectRoot: agentProjectRoot(state),
    documentEditor,
    canArchiveChats: documentEditor,
    ready: documentEditor || Boolean(state.agentProjectRoot),
    syncPapers: documentEditor ? undefined : syncPapers,
    initialInstructions: (
      settings: {
        globalAgentPrompt: string;
        reviewerAgentPrompt: string;
      },
      stage?: ReviewStep,
    ) => {
      if (documentEditor) {
        const prompt = settings.globalAgentPrompt.trim();
        return prompt ? `[Global]\n${prompt}` : "";
      }
      const guidance = REVIEW_GUIDANCE_STAGES.find(({ id }) => id === stage);
      const prompt = settings.reviewerAgentPrompt.trim();
      return [
        prompt && `[Reviewer]\n${prompt}`,
        guidance && `[${guidance.label}]\n${guidance.instructions}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  };
}
