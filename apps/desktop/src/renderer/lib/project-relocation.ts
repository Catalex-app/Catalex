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
) {
  await invoke("desktop:project:relocate", { from, to, role });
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
}
