import {
  normalizeRelativeBibPath,
  resolveTargetBibPath,
} from "@/lib/bibliography";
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
  setZoteroConnectorSettings,
  setZoteroProjectConfig,
  type ZoteroBibMergeMode,
  type ZoteroBibMergeResponse,
  type ZoteroBrowseOptions,
  type ZoteroCollection,
  type ZoteroConnectorSettingsPatch,
  type ZoteroDuplicateBehavior,
  type ZoteroItemDetail,
  type ZoteroItemRef,
  type ZoteroLegacyMigrationPayload,
  type ZoteroLibrary,
  type ZoteroProjectConfig,
  type ZoteroProjectConfigPatch,
  type ZoteroProjectScope,
  type ZoteroSearchRequest,
  type ZoteroSearchResult,
  type ZoteroStatus,
  type ZoteroTag,
} from "@/lib/zotero-api";
import {
  useDocumentStore,
  getWorkspaceMutationSnapshot,
  assertWorkspaceGeneration,
} from "@/stores/document-store";
import { useHistoryStore } from "./history-store";
import {
  assertWorkspaceOperation,
  checkTargetGitConflict,
  commitWorkspaceFile,
} from "@/lib/extensions/workspace-guard";
import { readTexFileContent } from "@/lib/project-files";
import { normalizeDocumentText } from "@/lib/document-text";
import { createLogger } from "@/lib/debug/logger";

const log = createLogger("zotero");

const LEGACY_STORAGE_KEY = "catalex-zotero";

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
}

let legacyMigrationInFlight: Promise<void> | null = null;

// Per-project sequence & serialized write queue for instant-apply scope toggles.
let scopeUpdateSeq = 0;
const latestScopeSeqByProject = new Map<string, number>();
const inFlightScopeCountByProject = new Map<string, number>();
const pendingScopeByProject = new Map<string, ZoteroProjectScope>();
const lastConfirmedConfigByProject = new Map<string, ZoteroProjectConfig>();
let scopeWriteChain: Promise<void> = Promise.resolve();
let activeScopeFlush: Promise<void> | null = null;

function mergePendingScope(
  projectRoot: string,
  config: ZoteroProjectConfig,
): ZoteroProjectConfig {
  const pendingScope = pendingScopeByProject.get(projectRoot);
  return pendingScope ? { ...config, scope: pendingScope } : config;
}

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

export interface ZoteroBibMergeOutcome extends ZoteroBibMergeResponse {
  targetBibPath: string;
  created: boolean;
  changed: boolean;
  metadataSyncError?: string;
  undo: (() => Promise<boolean>) | null;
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
  updateConnectorSettings: (
    patch: ZoteroConnectorSettingsPatch,
  ) => Promise<ZoteroStatus | null>;
  setProjectEnabled: (enabled: boolean) => Promise<void>;
  updateProjectScope: (scope: ZoteroProjectScope) => Promise<void>;
  setTargetBibPath: (path: string | null) => Promise<void>;
  setDuplicateBehavior: (behavior: ZoteroDuplicateBehavior) => Promise<void>;
  syncScopeToBib: () => Promise<ZoteroBibMergeOutcome | null>;
  mergeItemsIntoBib: (
    items: ZoteroItemRef[],
  ) => Promise<ZoteroBibMergeOutcome | null>;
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
  async function saveBibSetting(
    patch: Pick<
      ZoteroProjectConfigPatch,
      "targetBibPath" | "duplicateBehavior"
    >,
    fallback: string,
  ) {
    const projectRoot =
      get().activeProjectRoot ?? useDocumentStore.getState().projectRoot;
    if (!projectRoot) return;
    set({ error: null });
    try {
      const updated = await setZoteroProjectConfig(projectRoot, patch);
      if (get().activeProjectRoot === projectRoot || !get().activeProjectRoot) {
        set({
          activeProjectRoot: projectRoot,
          projectConfig: mergePendingScope(projectRoot, updated),
        });
      }
    } catch (err) {
      set({ error: errorMessage(err, fallback) });
    }
  }

  async function applyBibMerge(params: {
    mode: ZoteroBibMergeMode;
    items?: ZoteroItemRef[];
  }): Promise<ZoteroBibMergeOutcome | null> {
    if (get().isSyncing) return null;
    const { projectRoot, projectRole } = useDocumentStore.getState();
    const expected = getWorkspaceMutationSnapshot();
    set({ isSyncing: true, error: null });
    try {
      if (!projectRoot) throw new Error("Open a project first.");
      const checkProject = () => {
        assertWorkspaceGeneration(expected);
        assertWorkspaceOperation("project-file-write", { projectRoot });
        const { status, activeProjectRoot, projectConfig } = get();
        if (
          !status?.extensionEnabled ||
          (activeProjectRoot === projectRoot &&
            projectConfig &&
            !projectConfig.enabled)
        )
          throw new Error("Enable Zotero for this project first.");
        if (activeProjectRoot && activeProjectRoot !== projectRoot)
          throw new Error("The Zotero project changed. Try again.");
      };
      checkProject();
      while (activeScopeFlush) {
        await activeScopeFlush;
        checkProject();
      }
      let config =
        get().activeProjectRoot === projectRoot ? get().projectConfig : null;
      if (!config) {
        const loaded = await getZoteroProjectConfig(projectRoot);
        checkProject();
        config =
          get().activeProjectRoot === projectRoot
            ? (get().projectConfig ?? loaded)
            : loaded;
        set({ activeProjectRoot: projectRoot, projectConfig: config });
      }
      const doc = useDocumentStore.getState();
      const active = doc.files.find((f) => f.id === doc.activeFileId);
      const targetBibPath = resolveTargetBibPath(
        config.targetBibPath,
        doc.files,
        active && (active.type === "tex" || /\.tex$/i.test(active.relativePath))
          ? active.content
          : undefined,
      );
      const target = { projectRoot, targetRelativePath: targetBibPath };
      const findTarget = () =>
        useDocumentStore
          .getState()
          .files.find(
            (f) => normalizeRelativeBibPath(f.relativePath) === targetBibPath,
          );
      const initial = findTarget();
      const op = initial ? "project-file-write" : "project-file-create";
      const policy = (revision: ZoteroProjectConfig) => () => {
        const { status, projectConfig, activeProjectRoot } = get();
        if (!status?.extensionEnabled || !projectConfig?.enabled)
          return [
            {
              code: "zotero-disabled",
              reason: "Enable Zotero for this project first.",
            },
          ];
        if (
          activeProjectRoot !== projectRoot ||
          useDocumentStore.getState().projectRole !== projectRole ||
          projectConfig.lastSyncedAt !== revision.lastSyncedAt ||
          projectConfig.targetBibPath !== revision.targetBibPath
        )
          return [
            {
              code: "zotero-changed",
              reason: "Zotero sync settings changed. Try again.",
            },
          ];
        return [];
      };
      const check = () => {
        assertWorkspaceGeneration(expected);
        assertWorkspaceOperation(op, target, policy(config));
        const file = findTarget();
        if (file?.id !== initial?.id)
          throw new Error("The target .bib file changed. Try again.");
        return file;
      };
      const prepare = (existingContent: string) =>
        prepareZoteroBibMerge({ projectRoot, existingContent, ...params });
      check();
      let result = await prepare(initial?.content ?? "");
      const file = check();
      if (file?.content !== initial?.content) {
        result = await prepare(file?.content ?? "");
        check();
      }
      const conflict = await checkTargetGitConflict(projectRoot, targetBibPath);
      if (check()?.content !== file?.content)
        throw new Error("The target .bib file changed. Try again.");
      if (conflict) throw new Error(conflict.reason);

      const { addedCount, updatedCount } = result;
      const mergedBibtex = normalizeDocumentText(result.mergedBibtex);
      const changed =
        !file ||
        addedCount > 0 ||
        updatedCount > 0 ||
        mergedBibtex !== file.content;
      const outcome = {
        ...result,
        mergedBibtex,
        targetBibPath,
        created: !file,
        changed,
      };
      const snapshot = (label: string) =>
        useHistoryStore
          .getState()
          .createSnapshot(projectRoot, `[zotero] ${label}`)
          .catch(() => {});
      const publishConfig = (updated: ZoteroProjectConfig) => {
        if (get().activeProjectRoot === projectRoot)
          set({ projectConfig: mergePendingScope(projectRoot, updated) });
      };
      const { generation: committed, value: record } =
        await commitWorkspaceFile(
          {
            projectRoot,
            relativePath: targetBibPath,
            expected,
            file,
            content: mergedBibtex,
            beforeWrite: changed
              ? async (recheck) => {
                  await useHistoryStore
                    .getState()
                    .init(projectRoot)
                    .catch(() => {});
                  recheck();
                  await snapshot("Before Zotero sync");
                }
              : undefined,
            afterWrite: async (recheck) => {
              try {
                recheck();
                if (changed) {
                  const counts = `+${addedCount}${updatedCount ? `, ~${updatedCount}` : ""}`;
                  await snapshot(
                    `${file ? "Synced" : "Created"} ${targetBibPath} (${counts})`,
                  );
                  recheck();
                }
                const updated = await recordZoteroSync({
                  projectRoot,
                  targetBibPath,
                  itemKeyMap: result.itemKeyMap,
                  expectedLastSyncedAt: config.lastSyncedAt ?? null,
                  expectedTargetBibPath: config.targetBibPath ?? null,
                });
                return { updated };
              } catch (error) {
                return {
                  metadataSyncError: errorMessage(
                    error,
                    "Could not record Zotero sync metadata.",
                  ),
                };
              }
            },
          },
          policy(config),
        );
      const verifyCommitted = (revision: ZoteroProjectConfig) => {
        assertWorkspaceGeneration(committed);
        assertWorkspaceOperation(
          "project-file-write",
          target,
          policy(revision),
        );
        const current = findTarget();
        if (
          !current ||
          current.id !== (file?.id ?? targetBibPath) ||
          current.content !== mergedBibtex ||
          current.isDirty
        )
          throw new Error("The target .bib file changed after sync.");
        return current;
      };
      if (!record.updated) {
        const { metadataSyncError } = record;
        set({
          error: `${targetBibPath} was updated, but sync metadata could not be recorded. ${metadataSyncError}`,
        });
        return { ...outcome, metadataSyncError, undo: null };
      }
      const { updated } = record;
      try {
        // A config broadcast may already have delivered our own revision.
        verifyCommitted(policy(updated)().length ? config : updated);
        publishConfig(updated);
      } catch {
        // Metadata is durable, but the workspace moved on. Do not publish
        // a stale config or offer Undo against a different workspace.
        return { ...outcome, undo: null };
      }

      const undo = async () => {
        if (get().isSyncing) return false;
        set({ isSyncing: true });
        try {
          const current = verifyCommitted(updated);
          // Another window can commit before its config broadcast arrives.
          const saved = await getZoteroProjectConfig(projectRoot);
          verifyCommitted(updated);
          if (
            !saved.enabled ||
            saved.lastSyncedAt !== updated.lastSyncedAt ||
            saved.targetBibPath !== updated.targetBibPath
          )
            return false;
          const conflict = await checkTargetGitConflict(
            projectRoot,
            targetBibPath,
          );
          verifyCommitted(updated);
          if (conflict) return false;
          // Reject stale toasts before reserving a deletion. The final disk
          // check runs inside the queue, after the deletion checkpoint.
          if (
            !file &&
            (await readTexFileContent(current.absolutePath)) !== mergedBibtex
          )
            return false;
          verifyCommitted(updated);
          const { generation: reverted, value: restored } =
            await commitWorkspaceFile(
              {
                projectRoot,
                relativePath: targetBibPath,
                expected: committed,
                file: current,
                content: file?.content ?? null,
                afterWrite: async (recheck) => {
                  recheck();
                  await snapshot("Undid Zotero sync");
                  recheck();
                  return setZoteroProjectConfig(projectRoot, {
                    targetBibPath: config.targetBibPath ?? null,
                    lastSyncedAt: config.lastSyncedAt ?? null,
                    itemKeyMap: config.itemKeyMap,
                  });
                },
              },
              policy(updated),
            );
          assertWorkspaceGeneration(reverted);
          assertWorkspaceOperation(
            "project-file-write",
            target,
            policy(restored)().length ? policy(updated) : policy(restored),
          );
          publishConfig(restored);
          return true;
        } catch (error) {
          log.warn("Could not undo Zotero sync", { error: String(error) });
          return false;
        } finally {
          set({ isSyncing: false });
        }
      };
      return { ...outcome, undo: changed ? undo : null };
    } catch (error) {
      set({ error: errorMessage(error, "Zotero sync failed.") });
      return null;
    } finally {
      set({ isSyncing: false });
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
        ...(projectRoot && get().activeProjectRoot === projectRoot
          ? {}
          : { projectConfig: null }),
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

        set({
          status,
          projectConfig:
            projectRoot && projectConfig
              ? mergePendingScope(projectRoot, projectConfig)
              : projectConfig,
          isLoadingStatus: false,
        });

        if (
          status.extensionEnabled &&
          projectConfig?.enabled &&
          status.connected
        ) {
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

    updateConnectorSettings: async (patch) => {
      const wasConnected = Boolean(get().status?.connected);
      set({ error: null });
      try {
        const status = await setZoteroConnectorSettings(patch);
        set((state) => ({
          status,
          libraries: status.connected ? state.libraries : [],
          collections: status.connected ? state.collections : [],
          tags: status.connected ? state.tags : [],
        }));
        if (!wasConnected && status.connected) {
          await get().refreshBrowse();
        }
        return status;
      } catch (err) {
        set({
          error: errorMessage(
            err,
            "Failed to update Zotero connector settings.",
          ),
        });
        return null;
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
          set({
            activeProjectRoot: projectRoot,
            projectConfig: mergePendingScope(projectRoot, updated),
          });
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

      const seq = ++scopeUpdateSeq;
      latestScopeSeqByProject.set(projectRoot, seq);

      const prevCount = inFlightScopeCountByProject.get(projectRoot) ?? 0;
      if (prevCount === 0) {
        const current = get();
        if (
          current.projectConfig &&
          (current.activeProjectRoot === projectRoot ||
            !current.activeProjectRoot)
        ) {
          lastConfirmedConfigByProject.set(projectRoot, current.projectConfig);
        }
      }
      inFlightScopeCountByProject.set(projectRoot, prevCount + 1);
      pendingScopeByProject.set(projectRoot, scope);

      // Apply scope optimistically right away for zero-latency instant-apply UI.
      set((state) => {
        if (
          state.activeProjectRoot !== projectRoot &&
          state.activeProjectRoot !== null
        ) {
          return { error: null };
        }
        return {
          activeProjectRoot: projectRoot,
          error: null,
          projectConfig: state.projectConfig
            ? { ...state.projectConfig, scope }
            : state.projectConfig,
        };
      });

      const runWrite = async () => {
        // Coalesce superseded intermediate writes for the same project.
        if (latestScopeSeqByProject.get(projectRoot) !== seq) {
          return;
        }
        try {
          const updated = await setZoteroProjectConfig(projectRoot, { scope });
          lastConfirmedConfigByProject.set(projectRoot, updated);
          if (
            latestScopeSeqByProject.get(projectRoot) === seq &&
            (get().activeProjectRoot === projectRoot ||
              !get().activeProjectRoot)
          ) {
            set({ activeProjectRoot: projectRoot, projectConfig: updated });
          }
        } catch (err) {
          if (latestScopeSeqByProject.get(projectRoot) === seq) {
            const rollback = lastConfirmedConfigByProject.get(projectRoot);
            set((state) => ({
              error: errorMessage(
                err,
                "Failed to update Zotero project scope.",
              ),
              ...(rollback &&
              (state.activeProjectRoot === projectRoot ||
                !state.activeProjectRoot)
                ? { projectConfig: rollback }
                : {}),
            }));
          }
        }
      };

      const queued = scopeWriteChain.then(runWrite, runWrite).finally(() => {
        const remaining =
          (inFlightScopeCountByProject.get(projectRoot) ?? 1) - 1;
        if (remaining <= 0) {
          inFlightScopeCountByProject.delete(projectRoot);
          if (latestScopeSeqByProject.get(projectRoot) === seq) {
            pendingScopeByProject.delete(projectRoot);
          }
        } else {
          inFlightScopeCountByProject.set(projectRoot, remaining);
        }
        if (activeScopeFlush === queued) {
          activeScopeFlush = null;
        }
      });

      scopeWriteChain = queued;
      activeScopeFlush = queued;
      return queued;
    },

    setTargetBibPath: async (path) => {
      const normalized = path === null ? null : normalizeRelativeBibPath(path);
      if (path !== null && !normalized) {
        set({ error: "Invalid target .bib path." });
        return;
      }
      return saveBibSetting(
        { targetBibPath: normalized },
        "Failed to update target .bib path.",
      );
    },

    setDuplicateBehavior: (behavior) =>
      saveBibSetting(
        { duplicateBehavior: behavior },
        "Failed to update duplicate behavior.",
      ),

    syncScopeToBib: () => applyBibMerge({ mode: "scope" }),

    mergeItemsIntoBib: (items) => applyBibMerge({ mode: "items", items }),

    searchItems: async (request = {}) => {
      while (activeScopeFlush) {
        await activeScopeFlush;
      }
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
    const wasConnected = Boolean(state.status?.connected);
    void state.refreshStatus().then((nextStatus) => {
      const latest = useZoteroStore.getState();
      if (
        !wasConnected &&
        nextStatus?.extensionEnabled &&
        nextStatus.connected &&
        latest.projectConfig?.enabled
      ) {
        void latest.refreshBrowse();
      }
    });
  }
  const activeRoot = state.activeProjectRoot;
  if (activeRoot && (isGlobalChange || data.projectRoot === activeRoot)) {
    if ((inFlightScopeCountByProject.get(activeRoot) ?? 0) > 0) {
      return;
    }
    const seqBefore = latestScopeSeqByProject.get(activeRoot) ?? 0;
    void getZoteroProjectConfig(activeRoot)
      .then((config) => {
        if (
          useZoteroStore.getState().activeProjectRoot === activeRoot &&
          (inFlightScopeCountByProject.get(activeRoot) ?? 0) === 0 &&
          (latestScopeSeqByProject.get(activeRoot) ?? 0) === seqBefore
        ) {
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
