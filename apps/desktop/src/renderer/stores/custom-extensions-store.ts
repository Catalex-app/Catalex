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
    actionIndex: number,
    expectedRevision: string,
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
    expectedPreviousRevision: string | null,
  ): Promise<InstalledExtensionSummary>;
  removeExtension(id: string, expectedRevision: string): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  setSidebarOrder(role: ProjectRole, order: string[]): Promise<void>;
  getSettings(id: string): Promise<ExtensionSettings>;
  updateSettings(id: string, values: Record<string, unknown>): Promise<void>;
  setSecret(id: string, key: string, value: string): Promise<void>;
  clearSecret(id: string, key: string): Promise<void>;
}

export const useCustomExtensionsStore = create<CustomExtensionsState>(
  (set, get) => {
    let pendingRefresh: Promise<void> | undefined;
    let dirty = false;
    function revision(id: string) {
      const extension = get().extensions.find((entry) => entry.id === id);
      if (!extension) throw new Error("Extension is no longer installed.");
      return extension.installRevision;
    }
    async function mutate<T = void>(
      command: string,
      args: Record<string, unknown>,
    ) {
      const result = await invoke<T>(command, args);
      // The native change event precedes the mutation reply.
      await (pendingRefresh ?? get().refresh());
      return result;
    }
    return {
      extensions: [],
      sidebarOrder: { author: [], reviewer: [] },
      loaded: false,
      loading: false,
      error: null,
      refresh() {
        if (!isDesktop()) {
          set({ loaded: true, loading: false, error: null });
          return Promise.resolve();
        }
        if (pendingRefresh) {
          dirty = true;
          return pendingRefresh;
        }
        async function read() {
          set({ loading: true });
          try {
            do {
              dirty = false;
              try {
                const list = await invoke<ExtensionList>("extensions_list");
                if (!dirty) set({ ...list, loaded: true, error: null });
              } catch (error) {
                if (!dirty)
                  set({ extensions: [], loaded: true, error: String(error) });
              }
            } while (dirty);
          } finally {
            pendingRefresh = undefined;
            set({ loading: false });
          }
        }
        pendingRefresh = read();
        return pendingRefresh;
      },
      getAuthoringInfo: () => invoke("extensions_authoring_info"),
      exportStarter: (destinationDir, template) =>
        invoke("extensions_export_starter", { destinationDir, template }),
      invokeSidebarAction: (id, actionIndex, expectedRevision) =>
        invoke("extensions_invoke_sidebar_action", {
          id,
          actionIndex,
          expectedRevision,
        }),
      refreshMcpTools: async (id) => {
        try {
          return await invoke<InstalledExtensionSummary>(
            "extensions_refresh_mcp_tools",
            { id },
          );
        } finally {
          await (pendingRefresh ?? get().refresh());
        }
      },
      setMcpEnabled: (id, enabled) =>
        mutate("extensions_set_mcp_enabled", {
          id,
          enabled,
          expectedRevision: revision(id),
        }),
      setToolEnabled: (id, tool, enabled) =>
        mutate("extensions_set_tool_enabled", {
          id,
          tool,
          enabled,
          expectedRevision: revision(id),
        }),
      previewDraft: (draftDir) =>
        invoke("extensions_preview_draft", { draftDir }),
      installFromDraft: (
        draftDir,
        expectedDigest,
        trustMcp,
        expectedPreviousRevision,
      ) =>
        mutate<InstalledExtensionSummary>("extensions_install", {
          draftDir,
          expectedDigest,
          expectedPreviousRevision,
          trustMcp,
        }),
      removeExtension: (id, expectedRevision) =>
        mutate("extensions_remove", { id, expectedRevision }),
      setEnabled: (id, enabled) =>
        mutate("extensions_set_enabled", {
          id,
          enabled,
          expectedRevision: revision(id),
        }),
      setSidebarOrder: (role, order) =>
        mutate("extensions_set_sidebar_order", { role, order }),
      getSettings: (id) => invoke("extensions_get_settings", { id }),
      updateSettings: (id, values) =>
        mutate("extensions_update_settings", {
          id,
          values,
          expectedRevision: revision(id),
        }),
      setSecret: (id, key, value) =>
        mutate("extensions_set_secret", {
          id,
          key,
          value,
          expectedRevision: revision(id),
        }),
      clearSecret: (id, key) =>
        mutate("extensions_clear_secret", {
          id,
          key,
          expectedRevision: revision(id),
        }),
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
      if (isDesktop())
        stop = listen("extensions:changed", refreshOnChange).catch(
          () => () => {},
        );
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
