import { create } from "zustand";
import {
  browseZotero,
  clearZoteroWebApiKey,
  getZoteroItems,
  getZoteroProjectConfig,
  getZoteroStatus,
  migrateZoteroLegacy,
  prepareZoteroBibMerge,
  recordZoteroSync,
  saveZoteroWebApiKey,
  searchZotero,
  setZoteroProjectConfig,
  type ZoteroBibMergeMode,
  type ZoteroBibMergeResponse,
  type ZoteroBrowseOptions,
  type ZoteroCollection,
  type ZoteroItemDetail,
  type ZoteroItemRef,
  type ZoteroLegacyMigrationPayload,
  type ZoteroLibrary,
  type ZoteroProjectConfig,
  type ZoteroProjectScope,
  type ZoteroSearchRequest,
  type ZoteroSearchResult,
  type ZoteroStatus,
  type ZoteroTag,
} from "@/lib/zotero-api";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { createFileOnDisk } from "@/lib/project-files";
import { createLogger } from "@/lib/debug/logger";

const log = createLogger("zotero");

const LEGACY_STORAGE_KEY = "catalex-zotero";

export function normalizeRelativeBibPath(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "");
  if (!cleaned) return null;
  const parts = cleaned.split("/").filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some((part) => part === "." || part === "..")
  ) {
    return null;
  }
  if (parts.length === 1 && parts[0] === ".bib") {
    return "references.bib";
  }
  return parts.join("/");
}

export function resolveTargetBibPath(
  configuredPath: string | null | undefined,
  files: Pick<ProjectFile, "relativePath" | "type">[],
): string {
  if (configuredPath) {
    const normalized = normalizeRelativeBibPath(configuredPath);
    if (normalized) return normalized;
  }

  const bibFiles = files
    .filter(
      (file) =>
        file.type === "bib" || file.relativePath.toLowerCase().endsWith(".bib"),
    )
    .map((file) => normalizeRelativeBibPath(file.relativePath))
    .filter((rel): rel is string => rel !== null);

  const rootReferences = bibFiles.find(
    (rel) => rel.toLowerCase() === "references.bib",
  );
  if (rootReferences) return rootReferences;

  const firstRootBib = bibFiles.find((rel) => !rel.includes("/"));
  if (firstRootBib) return firstRootBib;

  if (bibFiles.length > 0) return bibFiles[0];

  return "references.bib";
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
}

let legacyMigrationInFlight: Promise<void> | null = null;

async function runLegacyMigrationOnce(): Promise<void> {
  if (typeof localStorage === "undefined") return;
  if (legacyMigrationInFlight) return legacyMigrationInFlight;

  const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
  if (!raw) return;

  legacyMigrationInFlight = (async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      log.warn("Removing malformed legacy catalex-zotero localStorage entry");
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      return;
    }

    const container =
      parsed && typeof parsed === "object" && "state" in parsed
        ? (parsed as { state?: unknown }).state
        : parsed;

    if (!container || typeof container !== "object") {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      return;
    }

    const state = container as ZoteroLegacyMigrationPayload;
    const hasKey =
      typeof state.apiKey === "string" && state.apiKey.trim().length > 0;
    const hasSynced =
      state.syncedCollections != null &&
      typeof state.syncedCollections === "object" &&
      Object.keys(state.syncedCollections).length > 0;

    if (!hasKey && !hasSynced) {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      return;
    }

    await migrateZoteroLegacy({
      apiKey: state.apiKey ?? null,
      userID: state.userID ?? null,
      username: state.username ?? null,
      syncedCollections: state.syncedCollections ?? {},
    });
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    log.info("Migrated legacy Zotero settings from localStorage to Rust");
  })().finally(() => {
    legacyMigrationInFlight = null;
  });

  return legacyMigrationInFlight;
}

interface ZoteroState {
  activeProjectRoot: string | null;
  status: ZoteroStatus | null;
  projectConfig: ZoteroProjectConfig | null;
  libraries: ZoteroLibrary[];
  collections: ZoteroCollection[];
  tags: ZoteroTag[];
  isLoadingStatus: boolean;
  isLoadingBrowse: boolean;
  isValidating: boolean;
  isSyncing: boolean;
  error: string | null;

  initForProject: (projectRoot: string | null) => Promise<void>;
  clearError: () => void;
  refreshStatus: () => Promise<ZoteroStatus | null>;
  refreshBrowse: (options?: ZoteroBrowseOptions) => Promise<void>;
  saveWebApiKey: (apiKey: string) => Promise<boolean>;
  clearWebApiKey: () => Promise<void>;
  setProjectEnabled: (enabled: boolean) => Promise<void>;
  updateProjectScope: (scope: ZoteroProjectScope) => Promise<void>;
  setTargetBibPath: (path: string | null) => Promise<void>;
  syncScopeToBib: () => Promise<ZoteroBibMergeResponse | null>;
  mergeItemsIntoBib: (
    items: ZoteroItemRef[],
  ) => Promise<ZoteroBibMergeResponse | null>;
  searchItems: (
    request?: Omit<ZoteroSearchRequest, "projectRoot"> & {
      projectRoot?: string;
    },
  ) => Promise<ZoteroSearchResult>;
  getItemDetails: (
    items: ZoteroItemRef[],
    includeFulltext?: boolean,
  ) => Promise<ZoteroItemDetail[]>;
}

export const useZoteroStore = create<ZoteroState>((set, get) => {
  async function applyBibMerge(params: {
    mode: ZoteroBibMergeMode;
    items?: ZoteroItemRef[];
  }): Promise<ZoteroBibMergeResponse | null> {
    const docStore = useDocumentStore.getState();
    const projectRoot = docStore.projectRoot;
    if (!projectRoot) {
      set({ error: "Open a project before updating bibliography files." });
      return null;
    }

    if (docStore.isAgentWorkspaceReadOnly) {
      set({
        error:
          "Cannot update .bib while viewing a read-only agent draft workspace.",
      });
      return null;
    }

    if (docStore.isGitOperationRunning) {
      set({
        error: "Cannot update .bib while a Git operation is running.",
      });
      return null;
    }

    let projectConfig =
      get().activeProjectRoot === projectRoot ? get().projectConfig : null;
    if (!projectConfig) {
      try {
        projectConfig = await getZoteroProjectConfig(projectRoot);
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to load Zotero project config."),
        });
        return null;
      }
      const afterConfigDoc = useDocumentStore.getState();
      if (
        afterConfigDoc.projectRoot !== projectRoot ||
        afterConfigDoc.isAgentWorkspaceReadOnly ||
        afterConfigDoc.isGitOperationRunning
      ) {
        set({
          error: "Workspace state changed before Zotero sync; canceled.",
        });
        return null;
      }
      if (get().activeProjectRoot === projectRoot || !get().activeProjectRoot) {
        set({ activeProjectRoot: projectRoot, projectConfig });
      }
    }

    const activeDoc = useDocumentStore.getState();
    const targetBibPath = resolveTargetBibPath(
      projectConfig.targetBibPath,
      activeDoc.files,
    );

    const existingFile = activeDoc.files.find(
      (file) => normalizeRelativeBibPath(file.relativePath) === targetBibPath,
    );

    if (existingFile && existingFile.content === undefined) {
      set({
        error:
          "Target .bib file is too large or not loaded in the editor; cannot safely merge.",
      });
      return null;
    }

    if (!existingFile && activeDoc.agentWorkspaceRoot) {
      set({
        error:
          "Cannot create a new .bib file while an agent draft workspace is active.",
      });
      return null;
    }

    set({ isSyncing: true, error: null });

    try {
      const initialContent = existingFile?.content ?? "";
      let mergeResult = await prepareZoteroBibMerge({
        projectRoot,
        existingContent: initialContent,
        mode: params.mode,
        items: params.items,
      });

      let latestDoc = useDocumentStore.getState();
      if (latestDoc.projectRoot !== projectRoot) {
        set({
          error: "Active project changed during Zotero sync; canceled.",
          isSyncing: false,
        });
        return null;
      }

      if (
        latestDoc.isAgentWorkspaceReadOnly ||
        latestDoc.isGitOperationRunning
      ) {
        set({
          error:
            "Workspace became read-only or busy during Zotero sync; canceled.",
          isSyncing: false,
        });
        return null;
      }

      let latestExisting = latestDoc.files.find(
        (file) => normalizeRelativeBibPath(file.relativePath) === targetBibPath,
      );

      if (latestExisting) {
        if (latestExisting.content === undefined) {
          set({
            error:
              "Target .bib file is too large or not loaded in the editor; cannot safely merge.",
            isSyncing: false,
          });
          return null;
        }
        // Re-merge if the open .bib buffer changed while the Zotero fetch ran.
        if (latestExisting.content !== initialContent) {
          mergeResult = await prepareZoteroBibMerge({
            projectRoot,
            existingContent: latestExisting.content,
            mode: params.mode,
            items: params.items,
          });
          latestDoc = useDocumentStore.getState();
          if (
            latestDoc.projectRoot !== projectRoot ||
            latestDoc.isAgentWorkspaceReadOnly ||
            latestDoc.isGitOperationRunning
          ) {
            set({
              error: "Workspace state changed during Zotero sync; canceled.",
              isSyncing: false,
            });
            return null;
          }
          latestExisting = latestDoc.files.find(
            (file) =>
              normalizeRelativeBibPath(file.relativePath) === targetBibPath,
          );
          if (!latestExisting || latestExisting.content === undefined) {
            set({
              error: "Target .bib file is no longer writable; canceled.",
              isSyncing: false,
            });
            return null;
          }
        }
        latestDoc.updateFileContent(
          latestExisting.id,
          mergeResult.mergedBibtex,
        );
      } else {
        if (latestDoc.agentWorkspaceRoot) {
          set({
            error:
              "Cannot create a new .bib file while an agent draft workspace is active.",
            isSyncing: false,
          });
          return null;
        }
        const fullPath = await createFileOnDisk(
          projectRoot,
          targetBibPath,
          mergeResult.mergedBibtex,
        );
        const afterCreateDoc = useDocumentStore.getState();
        if (
          afterCreateDoc.projectRoot !== projectRoot ||
          afterCreateDoc.agentWorkspaceRoot
        ) {
          set({
            error: "Workspace changed while creating .bib file; canceled.",
            isSyncing: false,
          });
          return null;
        }
        const prevActiveFileId = afterCreateDoc.activeFileId;
        const fileName = targetBibPath.split("/").pop() ?? targetBibPath;
        afterCreateDoc.addFile({
          name: fileName,
          relativePath: targetBibPath,
          absolutePath: fullPath,
          type: "bib",
          content: mergeResult.mergedBibtex,
        });
        if (prevActiveFileId && prevActiveFileId !== targetBibPath) {
          useDocumentStore.setState((state) =>
            state.activeFileId === targetBibPath &&
            state.files.some((file) => file.id === prevActiveFileId)
              ? { activeFileId: prevActiveFileId }
              : state,
          );
        }
      }

      const updatedConfig = await recordZoteroSync({
        projectRoot,
        targetBibPath,
        itemKeyMap: mergeResult.itemKeyMap,
      });

      set((state) => ({
        projectConfig:
          state.activeProjectRoot === projectRoot
            ? updatedConfig
            : state.projectConfig,
        isSyncing: false,
      }));
      return mergeResult;
    } catch (err) {
      set({
        error: errorMessage(err, "Zotero sync failed."),
        isSyncing: false,
      });
      return null;
    }
  }

  return {
    activeProjectRoot: null,
    status: null,
    projectConfig: null,
    libraries: [],
    collections: [],
    tags: [],
    isLoadingStatus: false,
    isLoadingBrowse: false,
    isValidating: false,
    isSyncing: false,
    error: null,

    initForProject: async (projectRoot) => {
      set({
        activeProjectRoot: projectRoot,
        error: null,
        ...(projectRoot ? {} : { projectConfig: null }),
      });

      try {
        await runLegacyMigrationOnce();
      } catch (err) {
        log.warn("Legacy Zotero migration failed", { error: String(err) });
      }

      set({ isLoadingStatus: true });
      try {
        const [status, projectConfig] = await Promise.all([
          getZoteroStatus(),
          projectRoot
            ? getZoteroProjectConfig(projectRoot)
            : Promise.resolve(null),
        ]);

        if (get().activeProjectRoot !== projectRoot) {
          set({ status, isLoadingStatus: false });
          return;
        }

        set({ status, projectConfig, isLoadingStatus: false });

        if (projectConfig?.enabled && status.connected) {
          await get().refreshBrowse();
        }
      } catch (err) {
        log.warn("Failed to initialize Zotero state", { error: String(err) });
        set({
          error: errorMessage(err, "Failed to initialize Zotero."),
          isLoadingStatus: false,
        });
      }
    },

    clearError: () => set({ error: null }),

    refreshStatus: async () => {
      set({ isLoadingStatus: true });
      try {
        const status = await getZoteroStatus();
        set({ status, isLoadingStatus: false });
        return status;
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to check Zotero status."),
          isLoadingStatus: false,
        });
        return null;
      }
    },

    refreshBrowse: async (options = {}) => {
      const projectRoot =
        options.projectRoot ?? get().activeProjectRoot ?? undefined;
      set({ isLoadingBrowse: true, error: null });
      try {
        const result = await browseZotero({
          ...options,
          projectRoot,
        });
        set({
          status: result.status,
          libraries: result.libraries,
          collections: result.collections,
          tags: result.tags,
          isLoadingBrowse: false,
        });
      } catch (err) {
        log.error("Failed to browse Zotero", { error: String(err) });
        set({
          error: errorMessage(err, "Failed to load Zotero libraries."),
          isLoadingBrowse: false,
        });
      }
    },

    saveWebApiKey: async (apiKey) => {
      const trimmed = apiKey.trim();
      if (!trimmed) {
        set({ error: "Enter a Zotero Web API key." });
        return false;
      }
      set({ isValidating: true, error: null });
      try {
        const status = await saveZoteroWebApiKey(trimmed);
        set({ status, isValidating: false });
        if (status.connected) {
          await get().refreshBrowse();
        }
        return true;
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to save Zotero Web API key."),
          isValidating: false,
        });
        return false;
      }
    },

    clearWebApiKey: async () => {
      set({ error: null });
      try {
        const status = await clearZoteroWebApiKey();
        set((state) => ({
          status,
          libraries: status.connected ? state.libraries : [],
          collections: status.connected ? state.collections : [],
          tags: status.connected ? state.tags : [],
        }));
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to clear Zotero Web API key."),
        });
      }
    },

    setProjectEnabled: async (enabled) => {
      const projectRoot =
        get().activeProjectRoot ?? useDocumentStore.getState().projectRoot;
      if (!projectRoot) return;
      set({ error: null });
      try {
        const updated = await setZoteroProjectConfig(projectRoot, { enabled });
        if (
          get().activeProjectRoot === projectRoot ||
          !get().activeProjectRoot
        ) {
          set({ activeProjectRoot: projectRoot, projectConfig: updated });
        }
        if (enabled) {
          const status = await get().refreshStatus();
          if (status?.connected) {
            await get().refreshBrowse();
          }
        }
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to update Zotero project toggle."),
        });
      }
    },

    updateProjectScope: async (scope) => {
      const projectRoot =
        get().activeProjectRoot ?? useDocumentStore.getState().projectRoot;
      if (!projectRoot) return;
      set({ error: null });
      try {
        const updated = await setZoteroProjectConfig(projectRoot, { scope });
        if (
          get().activeProjectRoot === projectRoot ||
          !get().activeProjectRoot
        ) {
          set({ activeProjectRoot: projectRoot, projectConfig: updated });
        }
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to update Zotero project scope."),
        });
      }
    },

    setTargetBibPath: async (path) => {
      const projectRoot =
        get().activeProjectRoot ?? useDocumentStore.getState().projectRoot;
      if (!projectRoot) return;
      const normalized = path === null ? null : normalizeRelativeBibPath(path);
      if (path !== null && !normalized) {
        set({ error: "Invalid target .bib path." });
        return;
      }
      set({ error: null });
      try {
        const updated = await setZoteroProjectConfig(projectRoot, {
          targetBibPath: normalized,
        });
        if (
          get().activeProjectRoot === projectRoot ||
          !get().activeProjectRoot
        ) {
          set({ activeProjectRoot: projectRoot, projectConfig: updated });
        }
      } catch (err) {
        set({
          error: errorMessage(err, "Failed to update target .bib path."),
        });
      }
    },

    syncScopeToBib: () => applyBibMerge({ mode: "scope" }),

    mergeItemsIntoBib: (items) => applyBibMerge({ mode: "items", items }),

    searchItems: (request = {}) => {
      const projectRoot =
        request.projectRoot ??
        get().activeProjectRoot ??
        useDocumentStore.getState().projectRoot ??
        undefined;
      return searchZotero({
        ...request,
        projectRoot,
      });
    },

    getItemDetails: (items, includeFulltext = false) =>
      getZoteroItems(items, { includeFulltext }),
  };
});

export function handleZoteroConfigChanged(payload: unknown) {
  const data = payload as { projectRoot?: string | null } | null;
  const state = useZoteroStore.getState();
  const isGlobalChange = !data?.projectRoot;
  if (isGlobalChange) {
    void state.refreshStatus();
  }
  const activeRoot = state.activeProjectRoot;
  if (activeRoot && (isGlobalChange || data.projectRoot === activeRoot)) {
    void getZoteroProjectConfig(activeRoot)
      .then((config) => {
        if (useZoteroStore.getState().activeProjectRoot === activeRoot) {
          useZoteroStore.setState({ projectConfig: config });
        }
      })
      .catch(() => {});
  }
}

// Cross-window synchronization driven by Rust `zotero:config-changed` broadcasts.
const unlistenZoteroConfig =
  typeof window !== "undefined"
    ? window.catalex?.listen("zotero:config-changed", handleZoteroConfigChanged)
    : undefined;

if (import.meta.hot) {
  import.meta.hot.dispose(() => unlistenZoteroConfig?.());
}
