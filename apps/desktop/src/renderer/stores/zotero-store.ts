import {
  normalizeRelativeBibPath,
  resolveTargetBibPath,
} from "@/lib/bibliography";
import {
  createPanelStore,
  getPanelWindowSession,
} from "@/lib/panel-window-runtime";
import { bindChatContextAvailability } from "@/lib/extensions/chat-context-providers";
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

interface MergeOptions {
  originFileId?: string | null;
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
  detachProject: () => void;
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
  syncScopeToBib: (
    options?: MergeOptions,
  ) => Promise<ZoteroBibMergeOutcome | null>;
  mergeItemsIntoBib: (
    items: ZoteroItemRef[],
    options?: MergeOptions,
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

const create = createPanelStore("zotero");
let statusSeq = 0;
let validateSeq = 0;
// Only the active project can merge. Disabling it invalidates work even after re-enabling.
let disableGeneration = 0;
let browseSeq = 0;
let configSeq = 0;
let syncSeq = 0;

function invalidateZoteroWork() {
  disableGeneration++;
  // An invalidated Undo no longer owns the busy flag in its finally block.
  if (useZoteroStore.getState().isSyncing)
    useZoteroStore.setState({ isSyncing: false });
}

export const useZoteroStore = create<ZoteroState>((set, get) => {
  const pendingTools = new Map<
    string,
    NonNullable<ZoteroConnectorSettingsPatch["toolToggle"]>
  >();
  function withPendingTools(status: ZoteroStatus): ZoteroStatus {
    if (!pendingTools.size) return status;
    const enabledTools = status.availableTools
      .map((tool) => tool.name)
      .filter(
        (name) =>
          pendingTools.get(name)?.enabled ?? status.enabledTools.includes(name),
      );
    return { ...status, enabledTools };
  }

  function publishConnectorStatus(next: ZoteroStatus) {
    const status = withPendingTools(next);
    set(
      status.connected
        ? { status }
        : { status, libraries: [], collections: [], tags: [] },
    );
  }

  function canPublishProjectConfig(projectRoot: string) {
    const { activeProjectRoot } = get();
    return (
      activeProjectRoot === projectRoot ||
      (activeProjectRoot === null &&
        useDocumentStore.getState().projectRoot === projectRoot)
    );
  }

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
      if (canPublishProjectConfig(projectRoot)) {
        set({
          activeProjectRoot: projectRoot,
          projectConfig: mergePendingScope(projectRoot, updated),
        });
      }
    } catch (err) {
      if (canPublishProjectConfig(projectRoot))
        set({ error: errorMessage(err, fallback) });
    }
  }

  async function applyBibMerge(
    params: {
      mode: ZoteroBibMergeMode;
      items?: ZoteroItemRef[];
    },
    options?: MergeOptions,
  ): Promise<ZoteroBibMergeOutcome | null> {
    if (get().isSyncing) return null;
    const { projectRoot, projectRole } = useDocumentStore.getState();
    const expected = getWorkspaceMutationSnapshot();
    const generation = disableGeneration;
    const seq = ++syncSeq;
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
        if (
          generation !== disableGeneration ||
          (activeProjectRoot && activeProjectRoot !== projectRoot)
        )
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
      const origin =
        options?.originFileId === undefined
          ? doc.activeFileId
          : options.originFileId;
      const active = doc.files.find((f) => f.id === origin);
      if (options?.originFileId && !active)
        throw new Error("The originating file is no longer available.");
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
          generation !== disableGeneration ||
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
              recheck();
              if (changed) {
                const counts = `+${addedCount}${updatedCount ? `, ~${updatedCount}` : ""}`;
                await snapshot(
                  `${file ? "Synced" : "Created"} ${targetBibPath} (${counts})`,
                );
                recheck();
              }
              try {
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
      const verifiedTarget = () => {
        const current = findTarget();
        if (
          !current ||
          current.id !== (file?.id ?? targetBibPath) ||
          current.content !== mergedBibtex ||
          current.externalChange ||
          current.isDirty
        )
          throw new Error(
            "The target .bib file changed after sync. Try again.",
          );
        return current;
      };
      if (generation !== disableGeneration) return null;
      // Even a metadata-only warning can authorize citation insertion.
      verifiedTarget();
      const verifyWorkspace = (revision: ZoteroProjectConfig) => {
        assertWorkspaceGeneration(committed);
        assertWorkspaceOperation(
          "project-file-write",
          target,
          policy(revision),
        );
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
        verifyWorkspace(policy(updated)().length ? config : updated);
        publishConfig(updated);
      } catch {
        // Metadata is durable, but the workspace moved on. Do not publish
        // a stale config or offer Undo against a different workspace.
        return { ...outcome, undo: null };
      }

      const verifyUndo = () => {
        verifyWorkspace(updated);
        return verifiedTarget();
      };
      const undo = async () => {
        if (generation !== disableGeneration || get().isSyncing) return false;
        set({ isSyncing: true });
        try {
          const current = verifyUndo();
          // Another window can commit before its config broadcast arrives.
          const saved = await getZoteroProjectConfig(projectRoot);
          verifyUndo();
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
          verifyUndo();
          if (conflict) return false;
          // Reject stale toasts before reserving a deletion. The final disk
          // check runs inside the queue, after the deletion checkpoint.
          if (
            !file &&
            (await readTexFileContent(current.absolutePath)) !== mergedBibtex
          )
            return false;
          verifyUndo();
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
          if (generation === disableGeneration) set({ isSyncing: false });
        }
      };
      return { ...outcome, undo: changed ? undo : null };
    } catch (error) {
      if (seq === syncSeq)
        set({ error: errorMessage(error, "Zotero sync failed.") });
      return null;
    } finally {
      if (seq === syncSeq) set({ isSyncing: false });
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

    detachProject: () => {
      configSeq++;
      syncSeq++;
      statusSeq++;
      browseSeq++;
      disableGeneration++;
      set({
        activeProjectRoot: null,
        projectConfig: null,
        libraries: [],
        collections: [],
        tags: [],
        isLoadingStatus: false,
        isLoadingBrowse: false,
        isSyncing: false,
        error: null,
      });
    },

    initForProject: async (projectRoot) => {
      set({
        activeProjectRoot: projectRoot,
        error: null,
        ...(projectRoot && get().activeProjectRoot === projectRoot
          ? {}
          : { projectConfig: null }),
      });

      const seq = ++configSeq;
      try {
        await runLegacyMigrationOnce();
      } catch (err) {
        log.warn("Legacy Zotero migration failed", { error: String(err) });
      }
      if (get().activeProjectRoot !== projectRoot) return;
      // A project-only broadcast can supersede this config fetch during
      // migration, but it cannot take the place of the initial status probe.
      if (seq !== configSeq) {
        if (!get().isLoadingStatus && !get().status)
          await get().refreshStatus();
        return;
      }

      const previous = get().projectConfig;
      try {
        const [, config] = await Promise.all([
          get().refreshStatus(),
          projectRoot ? getZoteroProjectConfig(projectRoot) : null,
        ]);
        if (seq !== configSeq || get().activeProjectRoot !== projectRoot)
          return;
        if (get().projectConfig === previous) {
          set({
            projectConfig:
              projectRoot && config
                ? mergePendingScope(projectRoot, config)
                : config,
          });
        }
        const { status, projectConfig } = get();
        if (
          status?.extensionEnabled &&
          projectConfig?.enabled &&
          status.connected
        )
          await get().refreshBrowse();
      } catch (err) {
        if (seq !== configSeq) return;
        log.warn("Failed to initialize Zotero state", { error: String(err) });
        set({ error: errorMessage(err, "Failed to initialize Zotero.") });
      }
    },

    clearError: () => set({ error: null }),

    refreshStatus: async () => {
      const seq = ++statusSeq;
      set({ isLoadingStatus: true });
      try {
        const status = await getZoteroStatus();
        if (seq !== statusSeq) return null;
        set({ status: withPendingTools(status), isLoadingStatus: false });
        return status;
      } catch (err) {
        if (seq !== statusSeq) return null;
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
      if (get().status?.extensionEnabled === false) return;
      const seq = ++browseSeq;
      const statusAtStart = statusSeq;
      set({ isLoadingBrowse: true, error: null });
      try {
        const result = await browseZotero({
          ...options,
          projectRoot,
        });
        if (seq !== browseSeq) return;
        set({
          ...(statusAtStart === statusSeq ? { status: result.status } : {}),
          libraries: result.libraries,
          collections: result.collections,
          tags: result.tags,
          isLoadingBrowse: false,
        });
      } catch (err) {
        if (seq !== browseSeq) return;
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
      const seq = ++statusSeq;
      const validation = ++validateSeq;
      set({ isLoadingStatus: false, isValidating: true, error: null });
      try {
        const status = await saveZoteroWebApiKey(trimmed);
        if (seq === statusSeq) {
          set({ status });
          if (status.connected) await get().refreshBrowse();
        }
        return true;
      } catch (err) {
        if (seq === statusSeq)
          set({
            error: errorMessage(err, "Failed to save Zotero Web API key."),
          });
        return false;
      } finally {
        if (validation === validateSeq) set({ isValidating: false });
      }
    },

    clearWebApiKey: async () => {
      const seq = ++statusSeq;
      set({ isLoadingStatus: false, error: null });
      try {
        const status = await clearZoteroWebApiKey();
        if (seq !== statusSeq) return;
        publishConnectorStatus(status);
      } catch (err) {
        if (seq !== statusSeq) return;
        set({
          error: errorMessage(err, "Failed to clear Zotero Web API key."),
        });
      }
    },

    updateConnectorSettings: async (patch) => {
      if (patch.extensionEnabled === false) invalidateZoteroWork();
      const seq = ++statusSeq;
      const wasConnected = Boolean(get().status?.connected);
      set({ isLoadingStatus: false, error: null });
      try {
        const toggle = patch.toolToggle;
        const current = get().status;
        if (toggle && current) {
          pendingTools.set(toggle.name, toggle);
          set({ status: withPendingTools(current) });
        }
        const status = await setZoteroConnectorSettings(patch).finally(() => {
          if (toggle && pendingTools.get(toggle.name) === toggle)
            pendingTools.delete(toggle.name);
        });
        // Settings still needs its own acknowledgement for shortcut reconciliation.
        if (seq !== statusSeq) return status;
        publishConnectorStatus(status);
        if (!wasConnected && status.connected) {
          await get().refreshBrowse();
        }
        return status;
      } catch (err) {
        if (patch.toolToggle) await get().refreshStatus();
        else if (seq !== statusSeq) return null;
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
      if (!enabled) invalidateZoteroWork();
      set({ error: null });
      try {
        const updated = await setZoteroProjectConfig(projectRoot, { enabled });
        if (!canPublishProjectConfig(projectRoot)) return;
        set({
          activeProjectRoot: projectRoot,
          projectConfig: mergePendingScope(projectRoot, updated),
        });
        if (enabled && canPublishProjectConfig(projectRoot)) {
          const status = await get().refreshStatus();
          if (status?.connected && canPublishProjectConfig(projectRoot)) {
            await get().refreshBrowse();
          }
        }
      } catch (err) {
        if (!canPublishProjectConfig(projectRoot)) return;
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
      const { projectConfig } = get();
      if (prevCount === 0 && projectConfig) {
        lastConfirmedConfigByProject.set(projectRoot, projectConfig);
      }
      inFlightScopeCountByProject.set(projectRoot, prevCount + 1);
      pendingScopeByProject.set(projectRoot, scope);

      // Apply scope optimistically while writes are serialized.
      set({
        activeProjectRoot: projectRoot,
        error: null,
        projectConfig: projectConfig ? { ...projectConfig, scope } : null,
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
            canPublishProjectConfig(projectRoot)
          ) {
            set({ activeProjectRoot: projectRoot, projectConfig: updated });
          }
        } catch (err) {
          if (
            latestScopeSeqByProject.get(projectRoot) === seq &&
            canPublishProjectConfig(projectRoot)
          ) {
            const rollback = lastConfirmedConfigByProject.get(projectRoot);
            set({
              error: errorMessage(
                err,
                "Failed to update Zotero project scope.",
              ),
              ...(rollback ? { projectConfig: rollback } : {}),
            });
          }
        }
      };

      const queued = scopeWriteChain.then(runWrite, runWrite).finally(() => {
        const remaining =
          (inFlightScopeCountByProject.get(projectRoot) ?? 1) - 1;
        if (remaining <= 0) {
          inFlightScopeCountByProject.delete(projectRoot);
          lastConfirmedConfigByProject.delete(projectRoot);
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

    syncScopeToBib: (options) => applyBibMerge({ mode: "scope" }, options),

    mergeItemsIntoBib: (items, options) =>
      applyBibMerge({ mode: "items", items }, options),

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
  const data = payload as {
    projectRoot?: string | null;
    enabled?: boolean | null;
  } | null;
  const state = useZoteroStore.getState();
  const isGlobalChange = !data?.projectRoot;
  // A subsequent enable can already be on disk when the refresh runs.
  if (
    data?.enabled === false &&
    (isGlobalChange || data.projectRoot === state.activeProjectRoot)
  )
    invalidateZoteroWork();
  if (isGlobalChange) {
    const wasConnected = Boolean(
      state.status?.extensionEnabled && state.status.connected,
    );
    void state.refreshStatus().then((nextStatus) => {
      const latest = useZoteroStore.getState();
      if (
        latest.activeProjectRoot === state.activeProjectRoot &&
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
    const request = ++configSeq;
    const before = state.projectConfig;
    const seqBefore = latestScopeSeqByProject.get(activeRoot) ?? 0;
    void getZoteroProjectConfig(activeRoot)
      .then((config) => {
        if (
          request === configSeq &&
          useZoteroStore.getState().projectConfig === before &&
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

// Saved attachments can be read without importing this store or initializing a connector.
bindChatContextAvailability("zotero", {
  get: () =>
    useDocumentStore.getState().projectRole === "author" &&
    useZoteroStore.getState().status?.extensionEnabled === true,
  subscribe(listener) {
    const stopStatus = useZoteroStore.subscribe(listener);
    const stopRole = useDocumentStore.subscribe(listener);
    return () => {
      stopStatus();
      stopRole();
    };
  },
});

// Only the owner invalidates requests and receives native broadcasts. Even an
// A -> B -> A transition must disqualify responses from the first project.
if (typeof window !== "undefined" && !getPanelWindowSession()) {
  // Install on first use because the document store also imports extensions.
  let stopDocument: (() => void) | undefined;
  const stop = useZoteroStore.subscribe((state, previous) => {
    stopDocument ??= useDocumentStore.subscribe?.((doc, before) => {
      if (before.projectRoot !== null && doc.projectRoot === null)
        useZoteroStore.getState().detachProject();
    });
    const switched = state.activeProjectRoot !== previous.activeProjectRoot;
    const toggled =
      state.status?.extensionEnabled !== previous.status?.extensionEnabled;
    if (
      (toggled && state.status?.extensionEnabled === false) ||
      (previous.projectConfig?.enabled &&
        state.projectConfig?.enabled === false)
    )
      invalidateZoteroWork();
    if (switched) configSeq++;
    if (!switched && !toggled) return;
    statusSeq++;
    browseSeq++;
    useZoteroStore.setState({
      isLoadingStatus: false,
      isLoadingBrowse: false,
      ...(switched || !state.status?.extensionEnabled
        ? { libraries: [], collections: [], tags: [] }
        : {}),
    });
  });
  // Settings owns its own status listener while the connector page is mounted.
  const settingsWindow = new URLSearchParams(window.location.search).has(
    "settings",
  );
  const unlisten = !settingsWindow
    ? window.catalex?.listen("zotero:config-changed", handleZoteroConfigChanged)
    : undefined;
  const resync = () => {
    if (
      useZoteroStore.getState().activeProjectRoot &&
      useDocumentStore.getState().projectRole === "author"
    )
      handleZoteroConfigChanged(null);
  };
  if (!settingsWindow) window.addEventListener("focus", resync);
  import.meta.hot?.dispose(() => {
    stopDocument?.();
    stop();
    unlisten?.();
    window.removeEventListener("focus", resync);
  });
}
