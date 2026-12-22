import { useEffect } from "react";
import { create } from "zustand";
import type { ProjectRole } from "../../project-role";
import { isDesktop } from "@/lib/desktop/bridge";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import type {
  AuthoringInfo,
  ExportStarterResult,
  StarterTemplateInfo,
  DraftPreview,
  ExtensionList,
  ExtensionSettings,
  InstalledExtensionSummary,
} from "@/lib/extensions/custom-types";

interface CustomExtensionsState extends ExtensionList {
  loaded: boolean;
  loading: boolean;
  error: string | null;
  getAuthoringInfo(): Promise<AuthoringInfo>;
  exportStarter(
    destinationDir: string,
    template: StarterTemplateInfo["id"],
  ): Promise<ExportStarterResult>;
  invokeSidebarAction(
    id: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<unknown>;
  refreshMcpTools(id: string): Promise<InstalledExtensionSummary>;
  setMcpEnabled(id: string, enabled: boolean): Promise<void>;
  setToolEnabled(id: string, tool: string, enabled: boolean): Promise<void>;
  refresh(): Promise<void>;
  previewDraft(draftDir: string): Promise<DraftPreview>;
  installFromDraft(
    draftDir: string,
    expectedDigest: string,
    trustMcp: boolean,
  ): Promise<InstalledExtensionSummary>;
  removeExtension(id: string): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  setSidebarOrder(role: ProjectRole, order: string[]): Promise<void>;
  getSettings(id: string): Promise<ExtensionSettings>;
  updateSettings(id: string, values: Record<string, unknown>): Promise<void>;
  setSecret(id: string, key: string, value: string): Promise<void>;
  clearSecret(id: string, key: string): Promise<void>;
}

export const useCustomExtensionsStore = create<CustomExtensionsState>(
  (set, get) => {
    let sequence = 0;
    async function mutate<T = void>(
      command: string,
      args: Record<string, unknown>,
    ) {
      const result = await invoke<T>(command, args);
      await get().refresh();
      return result;
    }
    return {
      extensions: [],
      sidebarOrder: { author: [], reviewer: [] },
      loaded: false,
      loading: false,
      error: null,
      async refresh() {
        const request = ++sequence;
        if (!isDesktop()) {
          set({ loaded: true, loading: false, error: null });
          return;
        }
        set({ loading: true });
        try {
          const list = await invoke<ExtensionList>("extensions_list");
          if (request === sequence)
            set({ ...list, loaded: true, loading: false, error: null });
        } catch (error) {
          if (request === sequence)
            set({
              extensions: [],
              loaded: true,
              loading: false,
              error: String(error),
            });
        }
      },
      getAuthoringInfo: () => invoke("extensions_authoring_info"),
      exportStarter: (destinationDir, template) =>
        invoke("extensions_export_starter", { destinationDir, template }),
      invokeSidebarAction: (id, tool, args) =>
        invoke("extensions_invoke_sidebar_action", {
          id,
          tool,
          arguments: args,
        }),
      refreshMcpTools: async (id) => {
        try {
          return await invoke<InstalledExtensionSummary>(
            "extensions_refresh_mcp_tools",
            { id },
          );
        } finally {
          await get().refresh();
        }
      },
      setMcpEnabled: (id, enabled) =>
        mutate("extensions_set_mcp_enabled", { id, enabled }),
      setToolEnabled: (id, tool, enabled) =>
        mutate("extensions_set_tool_enabled", { id, tool, enabled }),
      previewDraft: (draftDir) =>
        invoke("extensions_preview_draft", { draftDir }),
      installFromDraft: (draftDir, expectedDigest, trustMcp) =>
        mutate<InstalledExtensionSummary>("extensions_install", {
          draftDir,
          expectedDigest,
          trustMcp,
        }),
      removeExtension: (id) => mutate("extensions_remove", { id }),
      setEnabled: (id, enabled) =>
        mutate("extensions_set_enabled", { id, enabled }),
      setSidebarOrder: (role, order) =>
        mutate("extensions_set_sidebar_order", { role, order }),
      getSettings: (id) => invoke("extensions_get_settings", { id }),
      updateSettings: (id, values) =>
        invoke("extensions_update_settings", { id, values }),
      setSecret: (id, key, value) =>
        invoke("extensions_set_secret", { id, key, value }),
      clearSecret: (id, key) => invoke("extensions_clear_secret", { id, key }),
    };
  },
);

// Multiple mounted sidebar surfaces in one renderer share a single subscription.
let owners = 0;
let stop: ReturnType<typeof listen> | undefined;
function refreshOnChange() {
  void useCustomExtensionsStore.getState().refresh();
}
export function useCustomExtensionSync() {
  useEffect(() => {
    if (++owners === 1) {
      if (isDesktop()) stop = listen("extensions:changed", refreshOnChange);
      window.addEventListener("focus", refreshOnChange);
      refreshOnChange();
    }
    return () => {
      if (--owners === 0) {
        window.removeEventListener("focus", refreshOnChange);
        void stop?.then((unlisten) => unlisten());
        stop = undefined;
      }
    };
  }, []);
}
