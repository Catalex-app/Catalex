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
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { useHistoryStore } from "./history-store";
import { createFileOnDisk, readTexFileContent } from "@/lib/project-files";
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

function stripLatexLineComment(line: string): string {
  let backslashes = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    if (ch === "%" && backslashes % 2 === 0) {
      return line.slice(0, i);
    }
    backslashes = 0;
  }
  return line;
}

export function extractLatexBibCandidates(texContent: string): string[] {
  const uncommented = texContent
    .split(/\r?\n/)
    .map(stripLatexLineComment)
    .join("\n");

  const candidates: string[] = [];
  const pattern =
    /\\(?:bibliography|addbibresource)(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g;

  for (const match of uncommented.matchAll(pattern)) {
    const body = match[1] ?? "";
    for (const rawEntry of body.split(",")) {
      const trimmed = rawEntry.trim();
      if (!trimmed || /^https?:\/\//i.test(trimmed)) continue;
      const withExt = trimmed.toLowerCase().endsWith(".bib")
        ? trimmed
        : `${trimmed}.bib`;
      const normalized = normalizeRelativeBibPath(withExt);
      if (normalized) candidates.push(normalized);
    }
  }
  return candidates;
}

// Use the same lowercase key for existing bibliographies and paths yet to be created.
export function findReferencedBibSources(
  files: Pick<ProjectFile, "relativePath" | "type" | "content">[],
): Map<string, string[]> {
  const sources = new Map<string, string[]>();
  for (const { type, relativePath, content } of files) {
    if (
      typeof content !== "string" ||
      (type !== "tex" && !relativePath.toLowerCase().endsWith(".tex"))
    ) {
      continue;
    }
    for (const candidate of extractLatexBibCandidates(content)) {
      const key = candidate.toLowerCase();
      const paths = sources.get(key);
      if (!paths) sources.set(key, [relativePath]);
      else if (!paths.includes(relativePath)) paths.push(relativePath);
    }
  }
  return sources;
}

export function projectBibPaths(
  files: Pick<ProjectFile, "relativePath" | "type">[],
): string[] {
  return files
    .filter(
      (file) =>
        file.type === "bib" || file.relativePath.toLowerCase().endsWith(".bib"),
    )
    .map((file) => normalizeRelativeBibPath(file.relativePath))
    .filter((rel): rel is string => rel !== null);
}

export function resolveTargetBibPath(
  configuredPath: string | null | undefined,
  files: Pick<ProjectFile, "relativePath" | "type">[],
  activeFileContent?: string | null,
): string {
  if (configuredPath) {
    const normalized = normalizeRelativeBibPath(configuredPath);
    if (normalized) return normalized;
  }

  const bibFiles = projectBibPaths(files);

  if (activeFileContent) {
    const candidates = extractLatexBibCandidates(activeFileContent);
    for (const candidate of candidates) {
      const exact = bibFiles.find((rel) => rel === candidate);
      if (exact) return exact;
      const lower = candidate.toLowerCase();
      const caseMatch = bibFiles.find((rel) => rel.toLowerCase() === lower);
      if (caseMatch) return caseMatch;
    }
  }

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

    if (activeScopeFlush) {
      while (activeScopeFlush) {
        await activeScopeFlush;
      }
      const postFlushDoc = useDocumentStore.getState();
      if (
        postFlushDoc.projectRoot !== projectRoot ||
        postFlushDoc.isAgentWorkspaceReadOnly ||
        postFlushDoc.isGitOperationRunning
      ) {
        set({
          error: "Workspace state changed before Zotero sync; canceled.",
        });
        return null;
      }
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
    const activeFile = activeDoc.files.find(
      (file) => file.id === activeDoc.activeFileId,
    );
    const activeTexContent =
      activeFile &&
      (activeFile.type === "tex" ||
        activeFile.relativePath.toLowerCase().endsWith(".tex"))
        ? activeFile.content
        : undefined;
    const targetBibPath = resolveTargetBibPath(
      projectConfig.targetBibPath,
      activeDoc.files,
      activeTexContent,
    );

    function writableDocument() {
      const doc = useDocumentStore.getState();
      if (
        doc.projectRoot !== projectRoot ||
        doc.agentWorkspaceRoot !== docStore.agentWorkspaceRoot ||
        doc.projectRole !== docStore.projectRole ||
        doc.isAgentWorkspaceReadOnly ||
        doc.isApplyingAgentDraft ||
        doc.isGitOperationRunning
      ) {
        throw new Error("Workspace changed or became busy during Zotero sync.");
      }
      return doc;
    }

    function currentTarget() {
      const doc = writableDocument();
      const file = doc.files.find(
        (entry) =>
          normalizeRelativeBibPath(entry.relativePath) === targetBibPath,
      );
      if (file && (file.content === undefined || file.externalChange)) {
        throw new Error(
          "Target .bib file is not loaded or changed on disk; cannot safely merge.",
        );
      }
      if (!file && doc.agentWorkspaceRoot) {
        throw new Error(
          "Cannot create a new .bib file while an agent draft workspace is active.",
        );
      }
      return file;
    }

    if (get().isSyncing) return null;
    set({ isSyncing: true, error: null });
    try {
      const initial = currentTarget();
      const prepare = (existingContent: string) =>
        prepareZoteroBibMerge({ projectRoot, existingContent, ...params });
      let mergeResult = await prepare(initial?.content ?? "");
      const latestExisting = currentTarget();
      if (initial && !latestExisting) {
        throw new Error("Target .bib file disappeared during Zotero sync.");
      }
      const previousContent = latestExisting?.content ?? null;
      if (previousContent !== (initial?.content ?? null)) {
        mergeResult = await prepare(previousContent ?? "");
      }
      const { mergedBibtex, addedCount, updatedCount } = mergeResult;
      const changed =
        !latestExisting ||
        addedCount > 0 ||
        updatedCount > 0 ||
        mergedBibtex !== previousContent;
      const latestDoc = writableDocument();
      const rewind =
        latestDoc.projectRole === "author" && !latestDoc.agentWorkspaceRoot;
      const snapshot = async (label: string) => {
        if (rewind) {
          await useHistoryStore
            .getState()
            .createSnapshot(projectRoot, `[zotero] ${label}`)
            .catch(() => {});
        }
      };

      const assertUnchanged = () => {
        const file = currentTarget();
        if (
          file?.id !== latestExisting?.id ||
          (file?.content ?? null) !== previousContent
        ) {
          throw new Error("Target .bib changed during Zotero sync. Try again.");
        }
      };
      assertUnchanged();
      const config =
        get().activeProjectRoot === projectRoot
          ? (get().projectConfig ?? projectConfig)
          : projectConfig;
      const previousSync = changed
        ? {
            targetBibPath: config.targetBibPath ?? null,
            itemKeyMap: { ...config.itemKeyMap },
            lastSyncedAt: config.lastSyncedAt ?? null,
          }
        : null;
      const flushTarget = async (id: string) => {
        await writableDocument()
          .saveFile(id)
          .catch(() => {});
        // A skipped or failed save must not advance sync metadata.
        const file = currentTarget();
        if (!file || (!latestDoc.agentWorkspaceRoot && file.isDirty)) {
          throw new Error(
            "Could not save the target .bib file. Check for changes and try again.",
          );
        }
      };
      if (changed && rewind) {
        if (latestExisting?.isDirty) await flushTarget(latestExisting.id);
        await useHistoryStore
          .getState()
          .init(projectRoot)
          .catch(() => {});
        await snapshot("Before Zotero sync");
        assertUnchanged();
      }

      if (changed && latestExisting) {
        latestDoc.updateFileContent(latestExisting.id, mergedBibtex);
        await flushTarget(latestExisting.id);
      } else if (!latestExisting) {
        const fullPath = await createFileOnDisk(
          projectRoot,
          targetBibPath,
          mergeResult.mergedBibtex,
        );
        const afterCreateDoc = writableDocument();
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

      if (changed) {
        const counts = `+${addedCount}${updatedCount ? `, ~${updatedCount}` : ""}`;
        await snapshot(
          `${latestExisting ? "Synced" : "Created"} ${targetBibPath} (${counts})`,
        );
      }
      const updatedConfig = await recordZoteroSync({
        projectRoot,
        targetBibPath,
        itemKeyMap: mergeResult.itemKeyMap,
      });
      const publishConfig = (config: ZoteroProjectConfig) => {
        if (get().activeProjectRoot === projectRoot) {
          set({ projectConfig: mergePendingScope(projectRoot, config) });
        }
      };
      publishConfig(updatedConfig);
      set({ isSyncing: false });

      const undo = async (): Promise<boolean> => {
        if (!previousSync || get().isSyncing) return false;
        set({ isSyncing: true });
        try {
          const file = currentTarget();
          if (!file || file.content !== mergedBibtex) return false;
          // Refuse an older toast after a later sync has replaced the key map.
          if (
            get().activeProjectRoot !== projectRoot ||
            get().projectConfig?.lastSyncedAt !== updatedConfig.lastSyncedAt
          )
            return false;

          if (previousContent === null) {
            // Deletion has no compare-and-write check, unlike saveFile.
            if (
              (await readTexFileContent(file.absolutePath)) !== mergedBibtex ||
              currentTarget()?.content !== mergedBibtex
            )
              return false;
            await writableDocument().deleteFile(file.id);
            if (currentTarget()) return false;
          } else {
            writableDocument().updateFileContent(file.id, previousContent);
            await flushTarget(file.id);
          }
          publishConfig(
            await setZoteroProjectConfig(projectRoot, previousSync),
          );
          await snapshot("Undid Zotero sync");
          return true;
        } catch (err) {
          log.warn("Could not undo Zotero sync", { error: String(err) });
          return false;
        } finally {
          set({ isSyncing: false });
        }
      };
      return {
        ...mergeResult,
        targetBibPath,
        created: !latestExisting,
        changed,
        undo: changed ? undo : null,
      };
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
