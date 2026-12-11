import { invoke } from "@/lib/desktop/core";
import { copyProjectEntry, useProjectStore } from "@/stores/project-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useZoteroStore } from "@/stores/zotero-store";
import type { ProjectRole } from "../../project-role";

/**
 * Point a project at another folder. Its history, chats, comments and reviews
 * are stored under an ID, so they stay with the project.
 */
export async function relocateProject(
  from: string,
  role: ProjectRole,
  to: string,
  /** Accept a folder that has none of the project's files. */
  force = false,
): Promise<"moved" | "mismatch"> {
  const { status } = await invoke<{ status: string }>(
    "desktop:project:relocate",
    { from, to, role, force },
  );
  // Nothing was changed; the caller asks before trying again with force.
  if (status === "mismatch") return "mismatch";
  useSettingsStore.setState((state) => ({
    workspacePreferencesByProject: copyProjectEntry(
      state.workspacePreferencesByProject,
      from,
      to,
    ),
    scrollSyncByProject: copyProjectEntry(state.scrollSyncByProject, from, to),
    autoCompileByProject: copyProjectEntry(
      state.autoCompileByProject,
      from,
      to,
    ),
    editorProblemsPanelOpenByProject: copyProjectEntry(
      state.editorProblemsPanelOpenByProject,
      from,
      to,
    ),
    editorCommentsPanelOpenByProject: copyProjectEntry(
      state.editorCommentsPanelOpenByProject,
      from,
      to,
    ),
    editorCommentFilterByProject: copyProjectEntry(
      state.editorCommentFilterByProject,
      from,
      to,
    ),
  }));
  useZoteroStore.setState((state) => ({
    syncedCollections: copyProjectEntry(state.syncedCollections, from, to),
  }));
  useProjectStore.getState().relocateRecentProject(from, role, to);
  return "moved";
}
