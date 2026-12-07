import type { ProjectRole } from "../../project-role";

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
    ready: documentEditor || Boolean(state.agentProjectRoot),
    syncPapers: documentEditor ? undefined : syncPapers,
  };
}
