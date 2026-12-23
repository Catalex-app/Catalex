import { useEffect } from "react";
import { create } from "zustand";
import { toast } from "sonner";
import { invoke } from "@/lib/desktop/core";
import { useSettingsStore } from "./settings-store";
import {
  changePromptCatalog,
  resolvePromptCatalog,
  type PromptCatalogChange,
  type PromptCatalogSnapshot,
  type PromptMode,
} from "../../prompt-library";

const usePromptCatalogStore = create(() => ({
  author: {
    mode: "author",
    revision: 0,
    prompts: resolvePromptCatalog("author", undefined),
  } as PromptCatalogSnapshot,
  reviewer: {
    mode: "reviewer",
    revision: 0,
    prompts: resolvePromptCatalog("reviewer", undefined),
  } as PromptCatalogSnapshot,
}));
const pending = new Map<PromptMode, Promise<void>>();
function apply(snapshot: PromptCatalogSnapshot) {
  if (
    snapshot.revision <=
    usePromptCatalogStore.getState()[snapshot.mode].revision
  )
    return;
  usePromptCatalogStore.setState({ [snapshot.mode]: snapshot });
}
const unlisten = window.catalex?.listen("desktop:prompts:changed", (payload) =>
  apply(payload as PromptCatalogSnapshot),
);
if (import.meta.hot) import.meta.hot.dispose(() => unlisten?.());

function load(mode: PromptMode) {
  if (!window.catalex || pending.has(mode)) return;
  const task = invoke<PromptCatalogSnapshot>("desktop:prompts:read", { mode })
    .then(apply)
    .catch((error) => {
      pending.delete(mode);
      toast.error(`Could not load prompts: ${String(error)}`);
    });
  pending.set(mode, task);
  return task;
}

export function usePromptLibrary(mode: PromptMode) {
  const snapshot = usePromptCatalogStore((state) => state[mode]);
  const legacy = useSettingsStore((state) => state.promptLibrary);
  useEffect(() => {
    void load(mode);
  }, [mode]);
  // Browser harnesses keep their existing in-memory settings adapter.
  return !window.catalex && mode === "author"
    ? resolvePromptCatalog(mode, legacy)
    : snapshot.prompts;
}

export async function updatePromptLibrary(
  mode: PromptMode,
  change: PromptCatalogChange,
): Promise<boolean> {
  try {
    if (window.catalex) {
      apply(
        await invoke<PromptCatalogSnapshot>("desktop:prompts:update", {
          mode,
          change,
        }),
      );
    } else if (mode === "author") {
      const state = useSettingsStore.getState();
      const prompts = resolvePromptCatalog(mode, state.promptLibrary);
      if ("enabled" in change) {
        const prompt =
          state.promptLibrary.find((item) => item.id === change.id) ??
          prompts.find((item) => item.id === change.id);
        if (prompt)
          state.saveLibraryPrompt({ ...prompt, enabled: change.enabled });
      } else
        state.moveLibraryPrompt(
          change.id,
          change.direction,
          prompts.map((item) => item.id),
        );
    } else {
      const current = usePromptCatalogStore.getState()[mode];
      apply({
        ...current,
        revision: current.revision + 1,
        prompts: changePromptCatalog(current.prompts, change),
      });
    }
    return true;
  } catch (error) {
    toast.error(`Could not save prompts: ${String(error)}`);
    if (window.catalex && "direction" in change) {
      // The host may have persisted the move before the request failed.
      pending.delete(mode);
      await load(mode);
    }
    return false;
  }
}
