import { useAgentReviewQueueStore } from "./agent-review-queue-store";
import {
  findReferencedBibSources,
  normalizeRelativeBibPath,
  resolveTargetBibPath,
} from "@/lib/bibliography";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import {
  createFileOnDisk,
  deleteFileFromDisk,
  readTexFileContent,
} from "@/lib/project-files";
import {
  getWorkspaceMutationSnapshot,
  useDocumentStore,
  type ProjectFile,
} from "@/stores/document-store";
import {
  handleZoteroConfigChanged,
  useZoteroStore,
} from "@/stores/zotero-store";
import type {
  ZoteroBibMergeResponse,
  ZoteroProjectConfig,
  ZoteroStatus,
} from "@/lib/zotero-api";

vi.mock("@/lib/project-files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/project-files")>();
  return {
    ...actual,
    readTexFileContent: vi.fn(),
    deleteFileFromDisk: vi.fn(async () => {}),
    createFileOnDisk: vi.fn(
      async (root: string, rel: string) => `${root}/${rel}`,
    ),
  };
});

const LOCAL_STATUS: ZoteroStatus = {
  extensionEnabled: true,
  connected: true,
  activeTransport: "local",
  localAvailable: true,
  localStatus: "available",
  bbtAvailable: true,
  webConfigured: false,
  webUsername: null,
  webUserId: null,
  localEnabled: true,
  bbtEnabled: true,
  webEnabled: true,
  localPort: 23119,
  localEndpoint: "http://127.0.0.1:23119/api",
  bbtEndpoint: "http://127.0.0.1:23119/better-bibtex/json-rpc",
  webEndpoint: "https://api.zotero.org",
  mcpEnabled: true,
  availableTools: [
    {
      name: "zotero_browse",
      description: "Scope, collections, tags, optional targetBibPath.",
    },
    {
      name: "zotero_search",
      description: "Search project scope or all Zotero.",
    },
    {
      name: "zotero_get_item",
      description:
        "Get 1-10 items with BibTeX, abstracts, notes and highlights.",
    },
  ],
  enabledTools: ["zotero_browse", "zotero_search", "zotero_get_item"],
};

const DEFAULT_CONFIG: ZoteroProjectConfig = {
  enabled: true,
  scope: { mode: "all", libraries: [], collections: [], tags: [] },
  targetBibPath: null,
  lastSyncedAt: null,
  itemKeyMap: {},
};

function makeFile(
  overrides: Partial<ProjectFile> & { relativePath: string },
): ProjectFile {
  const name =
    overrides.relativePath.split("/").pop() ?? overrides.relativePath;
  return {
    id: overrides.relativePath,
    name,
    absolutePath: `/proj/${overrides.relativePath}`,
    type: overrides.relativePath.endsWith(".bib") ? "bib" : "tex",
    content: "",
    isDirty: false,
    ...overrides,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function resetStores() {
  localStorage.clear();
  vi.clearAllMocks();
  useDocumentStore.setState({
    projectRoot: "/proj",
    projectRole: "author",
    agentWorkspaceRoot: null,
    isAgentWorkspaceReadOnly: false,
    isGitOperationRunning: false,
    files: [
      makeFile({
        relativePath: "main.tex",
        content: "\\documentclass{article}",
      }),
    ],
    activeFileId: "main.tex",
    openFileIds: ["main.tex"],
  });
  useZoteroStore.setState({
    activeProjectRoot: "/proj",
    status: LOCAL_STATUS,
    projectConfig: { ...DEFAULT_CONFIG },
    libraries: [],
    collections: [],
    tags: [],
    isLoadingStatus: false,
    isLoadingBrowse: false,
    isValidating: false,
    isSyncing: false,
    error: null,
  });
}

describe("useZoteroStore", () => {
  beforeEach(resetStores);

  it.each([
    true,
    false,
  ])("allows a new sync after detach and ignores the previous result (failed: %s)", async (failed) => {
    const old = deferred();
    const fresh = deferred();
    vi.mocked(invoke).mockImplementation(async (command, args: any) => {
      if (command !== "zotero_prepare_bib_merge") return DEFAULT_CONFIG;
      if (args.projectRoot === "/proj") {
        await old.promise;
        if (failed) throw new Error("old failure");
        return { mergedBibtex: "old" };
      }
      await fresh.promise;
      throw new Error("new failure");
    });
    const store = useZoteroStore;
    const first = store.getState().syncScopeToBib();
    expect(store.getState().isSyncing).toBe(true);
    store.getState().detachProject();
    expect(store.getState().isSyncing).toBe(false);
    useDocumentStore.setState({ projectRoot: "/new" });
    store.setState({
      activeProjectRoot: "/new",
      projectConfig: DEFAULT_CONFIG,
    });
    const second = store.getState().syncScopeToBib();
    old.resolve();
    expect(await first).toBeNull();
    expect(store.getState()).toMatchObject({ isSyncing: true, error: null });
    fresh.resolve();
    await second;
    expect(store.getState()).toMatchObject({
      isSyncing: false,
      error: "new failure",
    });
  });

  it("detaches on close and ignores late settings, enable and scope writes on focus", async () => {
    const gate = deferred();
    vi.mocked(invoke).mockImplementation(async () => {
      await gate.promise;
      return DEFAULT_CONFIG;
    });
    const store = useZoteroStore.getState();
    const writes = [
      store.setTargetBibPath("refs.bib"),
      store.setProjectEnabled(true),
      store.updateProjectScope(DEFAULT_CONFIG.scope),
    ];
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(3);
    useZoteroStore.setState({
      isLoadingStatus: true,
      isLoadingBrowse: true,
      error: "old",
      tags: [{ tag: "tag", libraryId: "user", itemCount: 1 }],
    });
    useDocumentStore.setState({ projectRoot: null });
    const detached = {
      activeProjectRoot: null,
      projectConfig: null,
      libraries: [],
      collections: [],
      tags: [],
      isLoadingStatus: false,
      isLoadingBrowse: false,
      error: null,
    };
    expect(useZoteroStore.getState()).toMatchObject(detached);
    gate.resolve();
    await Promise.all(writes);
    window.dispatchEvent(new Event("focus"));
    expect(useZoteroStore.getState()).toMatchObject(detached);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("does not restore an earlier scope after the last write settles and the project reopens without config", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(DEFAULT_CONFIG);
    await useZoteroStore.getState().updateProjectScope(DEFAULT_CONFIG.scope);
    useDocumentStore.setState({ projectRoot: null });
    useDocumentStore.setState({ projectRoot: "/proj" });
    vi.mocked(invoke).mockRejectedValueOnce(new Error("write failed"));
    await useZoteroStore.getState().updateProjectScope(DEFAULT_CONFIG.scope);
    expect(useZoteroStore.getState().projectConfig).toBeNull();
    expect(useZoteroStore.getState().error).toBe("write failed");
  });

  it.each([
    "project",
    "disabled",
    "newer",
  ])("discards late status and browse responses after %s", async (reason) => {
    let resolveStatus!: (status: ZoteroStatus) => void;
    let resolveBrowse!: (value: unknown) => void;
    vi.mocked(invoke)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStatus = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBrowse = resolve;
          }),
      );
    const status = useZoteroStore.getState().refreshStatus();
    const browse = useZoteroStore.getState().refreshBrowse();
    const updated = {
      ...LOCAL_STATUS,
      extensionEnabled: reason !== "disabled",
      connected: false,
    };
    if (reason === "newer") {
      vi.mocked(invoke).mockResolvedValueOnce(updated).mockResolvedValueOnce({
        status: updated,
        libraries: [],
        collections: [],
        tags: [],
      });
      await useZoteroStore.getState().refreshStatus();
      await useZoteroStore.getState().refreshBrowse();
    } else {
      useZoteroStore.setState({
        status: updated,
        activeProjectRoot: reason === "project" ? "/other" : "/proj",
      });
    }
    resolveStatus(LOCAL_STATUS);
    resolveBrowse({
      status: LOCAL_STATUS,
      libraries: [{ id: "old" }],
      collections: [],
      tags: [],
    });
    await Promise.all([status, browse]);
    expect(useZoteroStore.getState()).toMatchObject({
      status: updated,
      libraries: [],
      isLoadingBrowse: false,
      isLoadingStatus: false,
    });
  });

  it.each([
    "port",
    "save key",
    "clear key",
  ])("ignores a late %s reply after disable", async (action) => {
    const slow = deferred();
    const disabled = {
      ...LOCAL_STATUS,
      extensionEnabled: false,
      connected: false,
    };
    vi.mocked(invoke)
      .mockImplementationOnce(async () => {
        await slow.promise;
        return { ...LOCAL_STATUS, localPort: 23120 };
      })
      .mockResolvedValueOnce(disabled);
    const store = useZoteroStore.getState();
    const pending =
      action === "port"
        ? store.updateConnectorSettings({ localPort: 23120 })
        : action === "save key"
          ? store.saveWebApiKey("test")
          : store.clearWebApiKey();
    await store.updateConnectorSettings({ extensionEnabled: false });
    slow.resolve();
    await pending;
    expect(useZoteroStore.getState()).toMatchObject({
      status: disabled,
      isValidating: false,
      isLoadingStatus: false,
      libraries: [],
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("refreshes status and project settings on owner focus", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) =>
      cmd === "zotero_status"
        ? LOCAL_STATUS
        : { ...DEFAULT_CONFIG, targetBibPath: "focused.bib" },
    );
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() =>
      expect(useZoteroStore.getState().projectConfig?.targetBibPath).toBe(
        "focused.bib",
      ),
    );
    expect(
      vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "zotero_status"),
    ).toHaveLength(1);
  });

  it.each([
    "items",
    "scope",
  ])("resolves the initiating file for %s merges without changing the owner tab", async (mode) => {
    useDocumentStore.setState({
      files: [
        makeFile({
          relativePath: "main.tex",
          content: "\\bibliography{references}",
        }),
        makeFile({
          relativePath: "child.tex",
          content: "\\bibliography{child}",
        }),
        makeFile({ relativePath: "references.bib", content: "% owner" }),
        makeFile({ relativePath: "child.bib", content: "% child" }),
      ],
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "save_file_if_unchanged") return { written: true };
      if (command === "zotero_prepare_bib_merge")
        return {
          mergedBibtex: "% child\n@book{new}",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: { "user:ID": "new" },
        };
      if (command === "zotero_record_sync")
        return { ...DEFAULT_CONFIG, targetBibPath: "child.bib" };
      throw new Error(`Unexpected command: ${command}`);
    });
    const options = { originFileId: "child.tex" };
    const state = useZoteroStore.getState();
    const result =
      mode === "scope"
        ? await state.syncScopeToBib(options)
        : await state.mergeItemsIntoBib(
            [{ libraryId: "user", key: "ID" }],
            options,
          );
    expect(result?.targetBibPath).toBe("child.bib");
    expect(useDocumentStore.getState().activeFileId).toBe("main.tex");
    expect(useDocumentStore.getState().files[2].content).toBe("% owner");
    expect(useDocumentStore.getState().files[3].content).toContain(
      "@book{new}",
    );
  });

  it("saves only the duplicate setting and publishes the returned project config", async () => {
    const updated = {
      ...DEFAULT_CONFIG,
      targetBibPath: "refs.bib",
      duplicateBehavior: "update" as const,
    };
    vi.mocked(invoke).mockResolvedValueOnce(updated);
    await useZoteroStore.getState().setDuplicateBehavior("update");
    expect(invoke).toHaveBeenCalledWith("zotero_set_project_config", {
      projectRoot: "/proj",
      config: { duplicateBehavior: "update" },
    });
    expect(useZoteroStore.getState().projectConfig).toEqual(updated);
  });

  it("keeps the previous duplicate setting if saving fails", async () => {
    useZoteroStore.setState({
      projectConfig: { ...DEFAULT_CONFIG, duplicateBehavior: "skip" },
    });
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Write failed"));
    await useZoteroStore.getState().setDuplicateBehavior("update");
    expect(useZoteroStore.getState().error).toBe("Write failed");
    expect(useZoteroStore.getState().projectConfig?.duplicateBehavior).toBe(
      "skip",
    );
  });

  it("migrates legacy localStorage catalex-zotero payload to Rust and removes plaintext storage", async () => {
    localStorage.setItem(
      "catalex-zotero",
      JSON.stringify({
        state: {
          apiKey: "secret-legacy-key",
          userID: "42",
          username: "alice",
          syncedCollections: {
            "/proj": {
              COL1: {
                collectionKey: "COL1",
                name: "Papers",
                bibFileName: "papers.bib",
                libraryVersion: 7,
                keyMap: { ITEM1: "smith2024" },
              },
            },
          },
        },
        version: 0,
      }),
    );

    vi.mocked(invoke).mockImplementation(async (command) => {
      switch (command) {
        case "zotero_migrate_legacy":
          return { migrated: true };
        case "zotero_status":
          return LOCAL_STATUS;
        case "zotero_get_project_config":
          return {
            ...DEFAULT_CONFIG,
            enabled: true,
            targetBibPath: "papers.bib",
          };
        case "zotero_browse":
          return {
            status: LOCAL_STATUS,
            libraries: [
              { id: "user", kind: "user", name: "My Library", groupId: null },
            ],
            collections: [],
            tags: [],
          };
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });

    await useZoteroStore.getState().initForProject("/proj");

    expect(invoke).toHaveBeenCalledWith("zotero_migrate_legacy", {
      payload: {
        apiKey: "secret-legacy-key",
        userID: "42",
        username: "alice",
        syncedCollections: {
          "/proj": {
            COL1: {
              collectionKey: "COL1",
              name: "Papers",
              bibFileName: "papers.bib",
              libraryVersion: 7,
              keyMap: { ITEM1: "smith2024" },
            },
          },
        },
      },
    });
    expect(localStorage.getItem("catalex-zotero")).toBeNull();
    expect(useZoteroStore.getState().projectConfig?.targetBibPath).toBe(
      "papers.bib",
    );
  });

  it("creates a new .bib file with type 'bib' (not 'tex') and records sync only after write", async () => {
    const mergeResp: ZoteroBibMergeResponse = {
      mergedBibtex: "@article{smith2024,\n  title = {Paper}\n}\n",
      citekeys: ["smith2024"],
      addedCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
      totalItems: 1,
      itemKeyMap: { "user:ITEM1": "smith2024" },
    };
    const callOrder: string[] = [];
    const lockStates: boolean[] = [];

    vi.mocked(createFileOnDisk).mockImplementation(async (root, rel) => {
      callOrder.push(`create:${rel}`);
      lockStates.push(getWorkspaceMutationSnapshot().mutatingDocumentPath);
      return `${root}/${rel}`;
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      callOrder.push(command);
      lockStates.push(getWorkspaceMutationSnapshot().mutatingDocumentPath);
      if (command === "history_init" || command === "history_snapshot")
        return null;
      if (command === "zotero_set_project_config") return DEFAULT_CONFIG;
      if (command === "save_file_if_unchanged") return { written: true };
      if (command === "zotero_prepare_bib_merge") return mergeResp;
      if (
        command === "zotero_get_project_config" ||
        command === "zotero_record_sync"
      ) {
        return {
          ...DEFAULT_CONFIG,
          targetBibPath: "references.bib",
          lastSyncedAt: "2026-12-19T12:00:00Z",
          itemKeyMap: mergeResp.itemKeyMap,
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await useZoteroStore.getState().syncScopeToBib();

    expect(result).toMatchObject({
      ...mergeResp,
      created: true,
      changed: true,
      undo: expect.any(Function),
    });
    expect(callOrder).toEqual([
      "zotero_prepare_bib_merge",
      "git_panel_conflicts",
      "history_init",
      "history_snapshot",
      "create:references.bib",
      "history_snapshot",
      "zotero_record_sync",
    ]);

    // Preparation and Git lookup run outside the queue. Both snapshots,
    // creation and the metadata write share one uninterrupted reservation.
    expect(lockStates).toEqual([false, false, true, true, true, true, true]);

    const added = useDocumentStore
      .getState()
      .files.find((f) => f.relativePath === "references.bib");
    expect(added).toBeDefined();
    expect(added?.type).toBe("bib");
    expect(added?.content).toBe(mergeResp.mergedBibtex);
    // Creating a new .bib must not hijack the active .tex tab.
    expect(useDocumentStore.getState().activeFileId).toBe("main.tex");
    expect(useZoteroStore.getState().projectConfig?.lastSyncedAt).toBe(
      "2026-12-19T12:00:00Z",
    );
    expect(invoke).toHaveBeenCalledWith("history_snapshot", {
      projectRoot: "/proj",
      message: "[zotero] Created references.bib (+1)",
    });
    vi.mocked(readTexFileContent).mockResolvedValueOnce("external edit");
    expect(await result?.undo?.()).toBe(false);
    expect(deleteFileFromDisk).not.toHaveBeenCalled();
    vi.mocked(readTexFileContent).mockResolvedValue(mergeResp.mergedBibtex);
    expect(await result?.undo?.()).toBe(true);
    expect(deleteFileFromDisk).toHaveBeenCalledWith("/proj/references.bib");
    expect(useDocumentStore.getState().files.map((f) => f.id)).toEqual([
      "main.tex",
    ]);
    expect(invoke).toHaveBeenCalledWith("zotero_set_project_config", {
      projectRoot: "/proj",
      config: { targetBibPath: null, lastSyncedAt: null, itemKeyMap: {} },
    });
  });

  it("preserves edits during Trash and while recreating the bibliography", async () => {
    const path = "references.bib";
    const saved = {
      ...DEFAULT_CONFIG,
      targetBibPath: path,
      lastSyncedAt: "saved",
      itemKeyMap: { "user:X": "new" },
    };
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "zotero_prepare_bib_merge")
        return {
          mergedBibtex: "merged",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: saved.itemKeyMap,
        };
      if (
        command === "zotero_record_sync" ||
        command === "zotero_get_project_config"
      )
        return saved;
      return null;
    });
    const result = await useZoteroStore.getState().syncScopeToBib();
    useDocumentStore.setState({
      activeFileId: path,
      openFileIds: ["main.tex", path],
    });
    vi.mocked(readTexFileContent).mockResolvedValue("merged");
    const trash = deferred();
    const restore = deferred();
    vi.mocked(deleteFileFromDisk).mockReturnValueOnce(trash.promise);
    vi.mocked(createFileOnDisk).mockImplementationOnce(async () => {
      await restore.promise;
      return "/proj/references.bib";
    });
    const undo = result!.undo!();
    await vi.waitFor(() => expect(deleteFileFromDisk).toHaveBeenCalledOnce());
    useDocumentStore.getState().updateFileContent(path, "during Trash");
    trash.resolve();
    await vi.waitFor(() =>
      expect(createFileOnDisk).toHaveBeenLastCalledWith(
        "/proj",
        path,
        "during Trash",
      ),
    );
    useDocumentStore.getState().updateFileContent(path, "even newer");
    restore.resolve();
    expect(await undo).toBe(false);
    const doc = useDocumentStore.getState();
    expect(doc.openFileIds).toContain(path);
    expect(doc.activeFileId).toBe(path);
    expect(doc.files.find((file) => file.id === path)).toMatchObject({
      content: "even newer",
      diskContent: "during Trash",
      isDirty: true,
    });
    expect(useZoteroStore.getState().projectConfig).toEqual(saved);
    expect(invoke).not.toHaveBeenCalledWith(
      "zotero_set_project_config",
      expect.anything(),
    );
  });

  it.each([
    "unchanged",
    "restore",
    "failed follow-up",
    "detach during undo",
    "disable during undo",
    "edited",
    "busy",
    "read-only",
    "switched",
    "draft",
    "during checkpoint",
    "other window",
    "changed target",
    "disabled",
    "Git finished",
    "reopened",
  ])("guards sync checkpoints and undo for an existing bibliography (%s)", async (scenario) => {
    const path = "references.bib";
    const previous = "% my edits\n";
    const merged = scenario === "unchanged" ? previous : "@article{new}\n";
    const previousSync = {
      targetBibPath: null,
      lastSyncedAt: "earlier",
      itemKeyMap: { "user:X": "old" },
    };
    const config = { ...DEFAULT_CONFIG, ...previousSync };
    useZoteroStore.setState({ projectConfig: config });
    useDocumentStore.setState({
      files: [
        makeFile({
          relativePath: path,
          content: previous,
          isDirty: true,
          diskContent: "% original",
        }),
      ],
      agentWorkspaceRoot: scenario === "draft" ? "/draft" : null,
    });
    const checkpoints: string[] = [];
    const writes: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      switch (command) {
        case "zotero_prepare_bib_merge":
          return {
            mergedBibtex: merged,
            addedCount: 0,
            updatedCount: Number(merged !== previous),
            itemKeyMap: { "user:X": "new" },
          };
        case "history_init":
          return null;
        case "history_snapshot":
          checkpoints.push(String(args?.message));
          if (scenario === "during checkpoint")
            useDocumentStore.getState().updateFileContent(path, "newer");
          return null;
        case "save_file_if_unchanged":
          writes.push(String(args?.content));
          return { written: true };
        case "zotero_get_project_config":
        case "zotero_record_sync":
          return {
            ...config,
            targetBibPath: path,
            lastSyncedAt:
              scenario === "other window" &&
              command === "zotero_get_project_config"
                ? "newest"
                : "later",
            itemKeyMap: { "user:X": "new" },
          };
        case "zotero_set_project_config":
          return config;
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });
    const outcome = await useZoteroStore.getState().syncScopeToBib();
    const content = () => useDocumentStore.getState().files[0].content;
    if (scenario === "during checkpoint") {
      expect(outcome).toBeNull();
      expect(content()).toBe("newer");
      expect(writes).toEqual([previous]);
      return;
    }
    if (scenario === "unchanged" || scenario === "draft") {
      expect(checkpoints).toEqual([]);
      expect(writes).toEqual(scenario === "draft" ? [] : [previous]);
      expect(invoke).not.toHaveBeenCalledWith(
        "history_init",
        expect.anything(),
      );
      if (scenario === "unchanged")
        expect(outcome).toMatchObject({
          created: false,
          changed: false,
          undo: null,
        });
      if (scenario === "draft") {
        expect(outcome).toBeNull();
        expect(invoke).not.toHaveBeenCalled();
      }
      expect(content()).toBe(previous);
      return;
    }
    expect(outcome).toMatchObject({ changed: true, targetBibPath: path });
    expect(checkpoints).toEqual([
      "[zotero] Before Zotero sync",
      "[zotero] Synced references.bib (+0, ~1)",
    ]);
    expect(writes).toEqual([previous, merged]);
    if (scenario === "edited")
      useDocumentStore.getState().updateFileContent(path, "newer");
    if (scenario === "busy")
      useDocumentStore.setState({ isGitOperationRunning: true });
    if (scenario === "read-only")
      useDocumentStore.setState({ isAgentWorkspaceReadOnly: true });
    if (scenario === "switched")
      useDocumentStore.setState({ projectRoot: "/other" });
    if (scenario === "disabled")
      useZoteroStore.setState({
        status: { ...LOCAL_STATUS, extensionEnabled: false },
      });
    if (scenario === "changed target")
      useZoteroStore.setState({
        projectConfig: {
          ...config,
          lastSyncedAt: "later",
          targetBibPath: "other.bib",
        },
      });
    if (scenario === "reopened") {
      useDocumentStore.setState({ projectRoot: null });
      useDocumentStore.setState({ projectRoot: "/proj" });
    }
    if (scenario === "Git finished") {
      const { refreshFiles, runGitOperation } = useDocumentStore.getState();
      useDocumentStore.setState({ refreshFiles: async () => {} });
      try {
        await runGitOperation("/proj", {}, async () => {});
      } finally {
        useDocumentStore.setState({ refreshFiles });
      }
    }
    if (scenario === "failed follow-up") {
      vi.mocked(invoke).mockRejectedValueOnce(new Error("Preparation failed"));
      expect(await useZoteroStore.getState().syncScopeToBib()).toBeNull();
      expect(useZoteroStore.getState().error).toContain("Preparation failed");
      expect(writes).toEqual([previous, merged]);
    }
    if (
      scenario === "detach during undo" ||
      scenario === "disable during undo"
    ) {
      const gate = deferred();
      vi.mocked(invoke).mockImplementationOnce(async () => {
        await gate.promise;
        return useZoteroStore.getState().projectConfig;
      });
      const undo = outcome!.undo!();
      expect(useZoteroStore.getState().isSyncing).toBe(true);
      const detached = scenario === "detach during undo";
      if (detached) {
        useZoteroStore.getState().detachProject();
        useZoteroStore.setState({ activeProjectRoot: "/new", isSyncing: true });
      } else {
        useZoteroStore.setState({
          projectConfig: { ...config, enabled: false },
        });
      }
      gate.resolve();
      expect(await undo).toBe(false);
      expect(useZoteroStore.getState().isSyncing).toBe(detached);
      expect(writes).toEqual([previous, merged]);
      return;
    }
    if (scenario !== "restore" && scenario !== "failed follow-up") {
      expect(await outcome?.undo?.()).toBe(false);
      expect(content()).toBe(scenario === "edited" ? "newer" : merged);
      expect(checkpoints).toHaveLength(2);
      expect(invoke).not.toHaveBeenCalledWith(
        "zotero_set_project_config",
        expect.anything(),
      );
      return;
    }
    expect(await outcome?.undo?.()).toBe(true);
    expect(content()).toBe(previous);
    expect(writes).toEqual([previous, merged, previous]);
    expect(invoke).toHaveBeenCalledWith("zotero_set_project_config", {
      projectRoot: "/proj",
      config: previousSync,
    });
    expect(useZoteroStore.getState().projectConfig).toEqual(config);
    expect(checkpoints[checkpoints.length - 1]).toBe(
      "[zotero] Undid Zotero sync",
    );
  });

  it.each([
    "checking",
    "applying",
    "deleted",
    "external",
    "create race",
    "disabled",
    "project disabled",
    "reopened",
    "conflict",
    "target",
    "revision",
    "checkpoint",
  ])("aborts a stale preparation without touching disk or metadata (%s)", async (scenario) => {
    const bib = makeFile({ relativePath: "references.bib", content: "old" });
    const main = makeFile({ relativePath: "main.tex" });
    useDocumentStore.setState({
      files: scenario === "create race" ? [main] : [main, bib],
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "git_panel_conflicts")
        return {
          files:
            scenario === "conflict"
              ? [
                  {
                    path: "paper/references.bib",
                    document_path: "references.bib",
                  },
                ]
              : [],
        };
      if (command === "history_snapshot" && scenario === "checkpoint")
        useZoteroStore.setState({
          status: { ...LOCAL_STATUS, extensionEnabled: false },
        });
      if (command === "zotero_prepare_bib_merge") {
        if (scenario === "checking" || scenario === "applying")
          useAgentReviewQueueStore.setState({
            entries: [
              {
                session: {
                  version: 1,
                  projectRoot: "/proj",
                  sessionId: "1",
                  tabId: "tab",
                  mode: "edit",
                  status: "review",
                  createdAt: 0,
                  updatedAt: 0,
                  candidateRoot: "/draft",
                  warnings: [],
                },
                phase: scenario,
                conflicts: [],
              },
            ],
          });
        if (scenario === "reopened") {
          useDocumentStore.setState({ projectRoot: null });
          useDocumentStore.setState({ projectRoot: "/proj" });
        }
        if (scenario === "deleted")
          useDocumentStore.setState({ files: [main] });
        if (scenario === "external")
          useDocumentStore.setState({
            files: [
              main,
              { ...bib, externalChange: { id: "x", base: "old", disk: null } },
            ],
          });
        if (scenario === "create race")
          useDocumentStore.setState({ files: [main, bib] });
        if (scenario === "disabled")
          useZoteroStore.setState({
            status: { ...LOCAL_STATUS, extensionEnabled: false },
          });
        if (scenario === "project disabled")
          useZoteroStore.setState({
            projectConfig: { ...DEFAULT_CONFIG, enabled: false },
          });
        if (scenario === "target")
          useZoteroStore.setState({
            projectConfig: { ...DEFAULT_CONFIG, targetBibPath: "new.bib" },
          });
        if (scenario === "revision")
          useZoteroStore.setState({
            projectConfig: { ...DEFAULT_CONFIG, lastSyncedAt: "newer" },
          });
        return {
          mergedBibtex: "new",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: {},
        };
      }
      return null;
    });
    try {
      expect(await useZoteroStore.getState().syncScopeToBib()).toBeNull();
      if (scenario === "reopened")
        expect(useZoteroStore.getState().error).toBeNull();
      else expect(useZoteroStore.getState().error).toBeTruthy();
      expect(createFileOnDisk).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalledWith(
        "save_file_if_unchanged",
        expect.anything(),
      );
      expect(invoke).not.toHaveBeenCalledWith(
        "zotero_record_sync",
        expect.anything(),
      );
      expect(
        useDocumentStore.getState().files.some((f) => f.content === "new"),
      ).toBe(false);
    } finally {
      useAgentReviewQueueStore.setState({ entries: [] });
    }
  });

  it.each([
    "project",
    "global",
    "broadcast",
  ])("rejects a merge spanning a %s disable and re-enable", async (source) => {
    const prepare = deferred();
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "zotero_prepare_bib_merge") {
        await prepare.promise;
        return {
          mergedBibtex: "merged",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: {},
        };
      }
      if (cmd === "zotero_set_project_config")
        return { ...DEFAULT_CONFIG, ...(args?.config as object) };
      if (cmd === "zotero_get_project_config") return DEFAULT_CONFIG;
      if (cmd === "zotero_set_connector_settings")
        return {
          ...LOCAL_STATUS,
          connected: false,
          ...(args?.settings as object),
        };
      if (cmd === "zotero_status") return { ...LOCAL_STATUS, connected: false };
      return null;
    });
    const store = useZoteroStore.getState();
    const pending = store.mergeItemsIntoBib([{ libraryId: "user", key: "X" }]);
    expect(invoke).toHaveBeenCalledWith(
      "zotero_prepare_bib_merge",
      expect.anything(),
    );
    for (const enabled of [false, true]) {
      if (source === "project") await store.setProjectEnabled(enabled);
      else if (source === "global")
        await store.updateConnectorSettings({ extensionEnabled: enabled });
      else handleZoteroConfigChanged({ projectRoot: "/proj", enabled });
    }
    prepare.resolve();
    expect(await pending).toBeNull();
    expect(useZoteroStore.getState().error).toMatch(/try again/i);
    expect(createFileOnDisk).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith(
      "save_file_if_unchanged",
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "zotero_record_sync",
      expect.anything(),
    );
  });

  it.each([
    "save",
    "metadata",
    "metadata failure",
  ])("rejects a citation if the target is edited during %s", async (stage) => {
    const path = "references.bib";
    useDocumentStore.setState({
      files: [makeFile({ relativePath: path, content: "old" })],
    });
    const pause = deferred();
    const command =
      stage === "save" ? "save_file_if_unchanged" : "zotero_record_sync";
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "zotero_prepare_bib_merge")
        return {
          mergedBibtex: "merged",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: { "user:X": "new" },
        };
      if (cmd === command) await pause.promise;
      if (cmd === "save_file_if_unchanged") return { written: true };
      if (cmd === "zotero_record_sync") {
        if (stage === "metadata failure")
          throw new Error("metadata unavailable");
        return { ...DEFAULT_CONFIG, targetBibPath: path };
      }
      return null;
    });
    const pending = useZoteroStore
      .getState()
      .mergeItemsIntoBib([{ libraryId: "user", key: "X" }]);
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(command, expect.anything()),
    );
    useDocumentStore.getState().updateFileContent(path, "mine");
    pause.resolve();
    expect(await pending).toBeNull();
    expect(useDocumentStore.getState().files[0]).toMatchObject({
      content: "mine",
      diskContent: "merged",
      isDirty: true,
    });
    expect(useZoteroStore.getState().error).toMatch(/changed.*try again/i);
    if (stage === "save")
      expect(invoke).not.toHaveBeenCalledWith(
        "zotero_record_sync",
        expect.anything(),
      );
  });

  it.each([
    true,
    false,
  ])("keeps a successful disk change visible when recording metadata fails (create %s)", async (create) => {
    const file = makeFile({
      relativePath: "references.bib",
      content: "original",
    });
    if (!create) useDocumentStore.setState({ files: [file] });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "zotero_prepare_bib_merge")
        return {
          mergedBibtex: "merged",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: { "user:A": "new" },
        };
      if (command === "save_file_if_unchanged") return { written: true };
      if (command === "zotero_record_sync") throw new Error("Newer sync");
      return null;
    });
    const result = await useZoteroStore.getState().syncScopeToBib();
    expect(result).toMatchObject({
      changed: true,
      created: create,
      metadataSyncError: "Newer sync",
      undo: null,
    });
    expect(
      useDocumentStore.getState().files.find((f) => f.type === "bib"),
    ).toMatchObject({ content: "merged", isDirty: false });
    expect(useZoteroStore.getState().error).toMatch(/updated.*metadata/);
    expect(invoke).toHaveBeenCalledWith(
      "zotero_record_sync",
      expect.objectContaining({
        expectedLastSyncedAt: null,
        expectedTargetBibPath: null,
      }),
    );
  });

  it("prepares again against a dirty edit, flushes it before the checkpoint and refuses stale undo", async () => {
    const path = "references.bib";
    useDocumentStore.setState({
      files: [makeFile({ relativePath: path, content: "initial" })],
    });
    const inputs: string[] = [];
    const writes: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "zotero_prepare_bib_merge") {
        inputs.push(String(args?.existingContent));
        if (inputs.length === 1)
          useDocumentStore.getState().updateFileContent(path, "edit");
        return {
          mergedBibtex: "edit + new",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: {},
        };
      }
      if (command === "save_file_if_unchanged") {
        writes.push(String(args?.content));
        return { written: true };
      }
      if (command === "zotero_record_sync")
        return {
          ...DEFAULT_CONFIG,
          targetBibPath: path,
          lastSyncedAt: "current",
        };
      return null;
    });
    const result = await useZoteroStore.getState().syncScopeToBib();
    expect(inputs).toEqual(["initial", "edit"]);
    expect(writes).toEqual(["edit", "edit + new"]);
    useZoteroStore.setState({
      projectConfig: {
        ...DEFAULT_CONFIG,
        targetBibPath: path,
        lastSyncedAt: "newer",
      },
    });
    expect(await result?.undo?.()).toBe(false);
    expect(writes).toEqual(["edit", "edit + new"]);
  });

  it("does not publish or autosave a rejected replacement when the file disappears on disk", async () => {
    useDocumentStore.setState({
      files: [
        makeFile({ relativePath: "references.bib", content: "original" }),
      ],
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "zotero_prepare_bib_merge")
        return {
          mergedBibtex: "new",
          addedCount: 1,
          updatedCount: 0,
          itemKeyMap: {},
        };
      if (command === "save_file_if_unchanged")
        return { written: false, current: null };
      return null;
    });
    expect(await useZoteroStore.getState().syncScopeToBib()).toBeNull();
    expect(useDocumentStore.getState().files[0]).toMatchObject({
      content: "original",
      isDirty: false,
      externalChange: { disk: null },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "zotero_record_sync",
      expect.anything(),
    );
  });

  it("resolves target .bib by relativePath and never collides with nested chapters/references.bib", async () => {
    const nested = makeFile({
      relativePath: "chapters/references.bib",
      content: "% nested chapter bib\n",
    });
    useDocumentStore.setState({
      files: [makeFile({ relativePath: "main.tex" }), nested],
    });
    useZoteroStore.setState({
      projectConfig: {
        ...DEFAULT_CONFIG,
        targetBibPath: "references.bib",
      },
    });

    const mergeResp: ZoteroBibMergeResponse = {
      mergedBibtex: "@article{root2024,\n  title = {Root}\n}\n",
      citekeys: ["root2024"],
      addedCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
      totalItems: 1,
      itemKeyMap: { "user:R1": "root2024" },
    };

    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "save_file_if_unchanged") return { written: true };
      if (command === "zotero_prepare_bib_merge") return mergeResp;
      if (command === "zotero_record_sync") {
        return {
          ...DEFAULT_CONFIG,
          targetBibPath: "references.bib",
          itemKeyMap: mergeResp.itemKeyMap,
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await useZoteroStore
      .getState()
      .mergeItemsIntoBib([{ libraryId: "user", key: "R1" }]);

    // Must create root references.bib and leave chapters/references.bib untouched!
    expect(createFileOnDisk).toHaveBeenCalledWith(
      "/proj",
      "references.bib",
      mergeResp.mergedBibtex,
    );
    const files = useDocumentStore.getState().files;
    expect(
      files.find((f) => f.relativePath === "chapters/references.bib")?.content,
    ).toBe("% nested chapter bib\n");
    expect(files.find((f) => f.relativePath === "references.bib")?.type).toBe(
      "bib",
    );
  });

  it("blocks writes and preserves sync state when agent workspace is read-only or git operation is running", async () => {
    useDocumentStore.setState({
      files: [
        makeFile({ relativePath: "references.bib", content: "% original\n" }),
      ],
      isAgentWorkspaceReadOnly: true,
    });

    const res1 = await useZoteroStore.getState().syncScopeToBib();
    expect(res1).toBeNull();
    expect(useZoteroStore.getState().error).toMatch(/read-only/i);
    expect(invoke).not.toHaveBeenCalled();

    useDocumentStore.setState({
      isAgentWorkspaceReadOnly: false,
      isGitOperationRunning: true,
    });
    const res2 = await useZoteroStore.getState().syncScopeToBib();
    expect(res2).toBeNull();
    expect(useZoteroStore.getState().error).toMatch(/git/i);
    expect(invoke).not.toHaveBeenCalled();
    expect(useZoteroStore.getState().projectConfig?.lastSyncedAt).toBeNull();
  });

  it("blocks creating a new .bib file when agentWorkspaceRoot is set", async () => {
    useDocumentStore.setState({
      agentWorkspaceRoot: "/draft/candidate",
      files: [makeFile({ relativePath: "main.tex" })],
    });

    const res = await useZoteroStore.getState().syncScopeToBib();
    expect(res).toBeNull();
    expect(useZoteroStore.getState().error).toMatch(/draft workspace/i);
    expect(createFileOnDisk).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("blocks merging into an unloaded large .bib file (content === undefined)", async () => {
    useDocumentStore.setState({
      files: [
        makeFile({
          relativePath: "references.bib",
          content: undefined,
        }),
      ],
    });

    const res = await useZoteroStore.getState().syncScopeToBib();
    expect(res).toBeNull();
    expect(useZoteroStore.getState().error).toMatch(/too large|not loaded/i);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("cancels without writing or recording sync if projectRoot switches across await", async () => {
    useDocumentStore.setState({
      files: [
        makeFile({ relativePath: "references.bib", content: "% orig\n" }),
      ],
    });

    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "zotero_prepare_bib_merge") {
        // Simulate user switching project while Rust fetch is in flight.
        useDocumentStore.setState({
          projectRoot: "/other-proj",
          files: [
            makeFile({
              relativePath: "references.bib",
              absolutePath: "/other-proj/references.bib",
              content: "% other project\n",
            }),
          ],
        });
        return {
          mergedBibtex: "@article{shouldNotWrite, title={X}}\n",
          citekeys: ["shouldNotWrite"],
          addedCount: 1,
          updatedCount: 0,
          unchangedCount: 0,
          totalItems: 1,
          itemKeyMap: { "user:X": "shouldNotWrite" },
        };
      }
      throw new Error(`Should not have called ${command}`);
    });

    const res = await useZoteroStore.getState().syncScopeToBib();
    expect(res).toBeNull();
    expect(useZoteroStore.getState().error).toMatch(/changed/i);
    expect(invoke).not.toHaveBeenCalledWith(
      "zotero_record_sync",
      expect.anything(),
    );
    expect(
      useDocumentStore
        .getState()
        .files.find((f) => f.relativePath === "references.bib")?.content,
    ).toBe("% other project\n");
  });

  it("clearWebApiKey preserves per-project Zotero config", async () => {
    const customConfig: ZoteroProjectConfig = {
      enabled: true,
      scope: {
        mode: "custom",
        libraries: ["group:5"],
        collections: [{ libraryId: "user", key: "COL1" }],
        tags: ["ml"],
      },
      targetBibPath: "bib/custom.bib",
      lastSyncedAt: "2026-12-19T10:00:00Z",
      itemKeyMap: { "user:A": "smith2024" },
    };
    useZoteroStore.setState({
      status: {
        ...LOCAL_STATUS,
        localAvailable: false,
        localStatus: "not_running",
        activeTransport: "web",
        webConfigured: true,
        webUsername: "alice",
        webUserId: "42",
      },
      projectConfig: customConfig,
    });

    vi.mocked(invoke).mockResolvedValueOnce({
      ...LOCAL_STATUS,
      connected: false,
      activeTransport: "none",
      localAvailable: false,
      localStatus: "not_running",
      bbtAvailable: false,
      webConfigured: false,
      webUsername: null,
      webUserId: null,
    } satisfies ZoteroStatus);

    await useZoteroStore.getState().clearWebApiKey();

    expect(useZoteroStore.getState().status?.webConfigured).toBe(false);
    expect(useZoteroStore.getState().projectConfig).toEqual(customConfig);
  });

  it("groups normalized bibliography paths by unique TeX sources in project order", () => {
    const sources = findReferencedBibSources([
      makeFile({
        relativePath: "main.tex",
        content: String.raw`\bibliography{references}
          \addbibresource{bib/refs.bib}
          \bibliography{./REFERENCES.bib, bib/refs}`,
      }),
      makeFile({
        relativePath: "chapter/other.TEX",
        type: "other",
        content: "\\addbibresource[location=local]{References.bib}",
      }),
      makeFile({ relativePath: "References.bib" }),
    ]);
    expect(sources).toEqual(
      new Map([
        ["references.bib", ["main.tex", "chapter/other.TEX"]],
        ["bib/refs.bib", ["main.tex"]],
      ]),
    );
  });

  it("ignores commented commands, unloaded files and non-TeX content", () => {
    const sources = findReferencedBibSources([
      makeFile({
        relativePath: "main.tex",
        content: "% \\bibliography{old}\nText % \\addbibresource{unused.bib}",
      }),
      makeFile({ relativePath: "other.tex", content: undefined }),
      makeFile({ relativePath: "refs.bib", content: "\\bibliography{other}" }),
    ]);
    expect(sources.size).toBe(0);
  });

  it("auto-picks existing root references.bib, then root .bib, then nested .bib, else references.bib", () => {
    expect(
      resolveTargetBibPath(null, [
        makeFile({ relativePath: "chapters/a.bib" }),
        makeFile({ relativePath: "custom.bib" }),
        makeFile({ relativePath: "references.bib" }),
      ]),
    ).toBe("references.bib");

    expect(
      resolveTargetBibPath(null, [
        makeFile({ relativePath: "chapters/a.bib" }),
        makeFile({ relativePath: "custom.bib" }),
      ]),
    ).toBe("custom.bib");

    expect(
      resolveTargetBibPath(null, [
        makeFile({ relativePath: "chapters/a.bib" }),
      ]),
    ).toBe("chapters/a.bib");

    expect(
      resolveTargetBibPath(null, [makeFile({ relativePath: "main.tex" })]),
    ).toBe("references.bib");

    expect(normalizeRelativeBibPath("../escape.bib")).toBeNull();
    expect(normalizeRelativeBibPath(".bib")).toBe("references.bib");
    expect(normalizeRelativeBibPath("./bib\\refs.bib")).toBe("bib/refs.bib");
  });

  it("auto-detects \\bibliography and \\addbibresource from the active .tex file while ignoring comments", async () => {
    const projectFiles = [
      makeFile({ relativePath: "main.tex" }),
      makeFile({ relativePath: "references.bib" }),
      makeFile({ relativePath: "appendix.bib" }),
      makeFile({ relativePath: "bib/custom.bib" }),
    ];

    expect(
      resolveTargetBibPath(
        null,
        projectFiles,
        "% \\bibliography{references}\n\\bibliography{appendix}\n",
      ),
    ).toBe("appendix.bib");

    expect(
      resolveTargetBibPath(
        null,
        projectFiles,
        "\\addbibresource[location=local]{bib/custom.bib}\n",
      ),
    ).toBe("bib/custom.bib");

    // Falls back to references.bib when referenced file does not exist in project
    expect(
      resolveTargetBibPath(null, projectFiles, "\\bibliography{missing}\n"),
    ).toBe("references.bib");

    // Explicit targetBibPath always wins over active .tex auto-detection
    expect(
      resolveTargetBibPath(
        "bib/custom.bib",
        projectFiles,
        "\\bibliography{appendix}\n",
      ),
    ).toBe("bib/custom.bib");

    // applyBibMerge uses active .tex file's \bibliography{appendix}
    useDocumentStore.setState({
      projectRoot: "/proj",
      files: [
        makeFile({
          relativePath: "main.tex",
          content: "\\documentclass{article}\n\\bibliography{appendix}\n",
        }),
        makeFile({ relativePath: "references.bib", content: "% main refs\n" }),
        makeFile({ relativePath: "appendix.bib", content: "% appendix\n" }),
      ],
      activeFileId: "main.tex",
    });
    useZoteroStore.setState({
      projectConfig: { ...DEFAULT_CONFIG, targetBibPath: null },
    });

    const mergeResp: ZoteroBibMergeResponse = {
      mergedBibtex: "% appendix\n\n@article{app2026, title={App}}\n",
      citekeys: ["app2026"],
      addedCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
      totalItems: 1,
      itemKeyMap: { "user:APP1": "app2026" },
    };
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "save_file_if_unchanged") return { written: true };
      if (command === "zotero_prepare_bib_merge") return mergeResp;
      if (command === "zotero_record_sync") {
        return {
          ...DEFAULT_CONFIG,
          targetBibPath: "appendix.bib",
          itemKeyMap: mergeResp.itemKeyMap,
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await useZoteroStore
      .getState()
      .mergeItemsIntoBib([{ libraryId: "user", key: "APP1" }]);

    expect(invoke).toHaveBeenCalledWith("zotero_prepare_bib_merge", {
      projectRoot: "/proj",
      existingContent: "% appendix\n",
      mode: "items",
      items: [{ libraryId: "user", key: "APP1" }],
    });
    expect(
      useDocumentStore
        .getState()
        .files.find((f) => f.relativePath === "appendix.bib")?.content,
    ).toBe(mergeResp.mergedBibtex);
  });

  it("fetches project config on cold applyBibMerge so saved custom targetBibPath is never clobbered", async () => {
    useDocumentStore.setState({
      projectRoot: "/proj",
      files: [
        makeFile({ relativePath: "main.tex" }),
        makeFile({ relativePath: "bib/custom.bib", content: "% existing\n" }),
      ],
      activeFileId: "main.tex",
    });
    // Simulate cold store (before Zotero sidebar mounted/initialized).
    useZoteroStore.setState({
      activeProjectRoot: null,
      projectConfig: null,
    });

    const mergeResp: ZoteroBibMergeResponse = {
      mergedBibtex: "% existing\n\n@article{k1, title={Paper}}\n",
      citekeys: ["k1"],
      addedCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
      totalItems: 1,
      itemKeyMap: { "user:K1": "k1" },
    };

    vi.mocked(invoke).mockImplementation(async (command) => {
      switch (command) {
        case "zotero_get_project_config":
          return {
            ...DEFAULT_CONFIG,
            targetBibPath: "bib/custom.bib",
          };
        case "save_file_if_unchanged":
          return { written: true };
        case "zotero_prepare_bib_merge":
          return mergeResp;
        case "zotero_record_sync":
          return {
            ...DEFAULT_CONFIG,
            targetBibPath: "bib/custom.bib",
            itemKeyMap: mergeResp.itemKeyMap,
          };
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });

    const result = await useZoteroStore
      .getState()
      .mergeItemsIntoBib([{ libraryId: "user", key: "K1" }]);

    expect(result).toMatchObject({
      ...mergeResp,
      created: false,
      changed: true,
      undo: expect.any(Function),
    });
    expect(invoke).toHaveBeenCalledWith("zotero_get_project_config", {
      projectRoot: "/proj",
    });
    expect(invoke).toHaveBeenCalledWith("zotero_prepare_bib_merge", {
      projectRoot: "/proj",
      existingContent: "% existing\n",
      mode: "items",
      items: [{ libraryId: "user", key: "K1" }],
    });
    expect(createFileOnDisk).not.toHaveBeenCalled();
    expect(
      useDocumentStore
        .getState()
        .files.find((f) => f.relativePath === "bib/custom.bib")?.content,
    ).toBe(mergeResp.mergedBibtex);
  });

  it("skips redundant status probes on project-scoped config-changed events and probes on global events", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "zotero_get_project_config") {
        return { ...DEFAULT_CONFIG, enabled: false };
      }
      if (command === "zotero_status") {
        return LOCAL_STATUS;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    // Project-scoped event: refresh project config ONLY (no zotero_status probe).
    handleZoteroConfigChanged({ projectRoot: "/proj" });
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("zotero_get_project_config", {
        projectRoot: "/proj",
      });
    });
    expect(invoke).not.toHaveBeenCalledWith("zotero_status", expect.anything());

    vi.mocked(invoke).mockClear();

    // Global event (projectRoot: null): refresh BOTH status and active project config.
    handleZoteroConfigChanged({ projectRoot: null });
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("zotero_status", {
        localOnly: false,
      });
      expect(invoke).toHaveBeenCalledWith("zotero_get_project_config", {
        projectRoot: "/proj",
      });
    });
  });

  it("applies updateProjectScope optimistically and preserves final state across rapid sequential toggles, config-changed broadcasts, and immediate searches", async () => {
    const scope1 = {
      mode: "custom" as const,
      libraries: [],
      collections: [{ libraryId: "user", key: "COL_A" }],
      tags: [],
    };
    const scope2 = {
      mode: "custom" as const,
      libraries: [],
      collections: [
        { libraryId: "user", key: "COL_A" },
        { libraryId: "user", key: "COL_B" },
      ],
      tags: [],
    };
    const scope3 = {
      mode: "custom" as const,
      libraries: [],
      collections: [
        { libraryId: "user", key: "COL_A" },
        { libraryId: "user", key: "COL_B" },
        { libraryId: "user", key: "COL_C" },
      ],
      tags: ["ml"],
    };

    const persistedScopes: unknown[] = [];
    let releaseFirstWrite: (() => void) | null = null;
    let firstWriteStarted = false;

    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "zotero_set_project_config") {
        const config = (args as { config: { scope: typeof scope1 } }).config;
        persistedScopes.push(config.scope);
        if (!firstWriteStarted) {
          firstWriteStarted = true;
          await new Promise<void>((resolve) => {
            releaseFirstWrite = resolve;
          });
        }
        return { ...DEFAULT_CONFIG, scope: config.scope };
      }
      if (command === "zotero_get_project_config") {
        // Stale read returning scope1 while scope3 is still queued.
        return { ...DEFAULT_CONFIG, scope: scope1 };
      }
      if (command === "zotero_search") {
        return {
          items: [],
          totalResults: 0,
          effectiveScope: "project",
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const p1 = useZoteroStore.getState().updateProjectScope(scope1);
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scope1);

    // Wait for first IPC write to actually enter flight.
    await vi.waitFor(() => {
      expect(releaseFirstWrite).not.toBeNull();
    });

    // Rapidly toggle two more times while the first IPC is still pending.
    const p2 = useZoteroStore.getState().updateProjectScope(scope2);
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scope2);

    const p3 = useZoteroStore.getState().updateProjectScope(scope3);
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scope3);

    // A config-changed event arriving mid-burst must not clobber optimistic scope3.
    handleZoteroConfigChanged({ projectRoot: "/proj" });
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scope3);

    // Switching straight to Cite triggers searchItems while scope3 is still flushing;
    // searchItems must wait for the latest scope write before invoking zotero_search.
    const searchPromise = useZoteroStore
      .getState()
      .searchItems({ scopeMode: "project" });
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalledWith("zotero_search", expect.anything());

    // Resolve the slow first write (scope1): optimistic state must stay at scope3,
    // superseded intermediate scope2 is coalesced, and scope3 is persisted last.
    releaseFirstWrite!();
    await Promise.all([p1, p2, p3, searchPromise]);

    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scope3);
    expect(persistedScopes).toEqual([scope1, scope3]);
    expect(invoke).toHaveBeenCalledWith("zotero_search", {
      request: { scopeMode: "project", projectRoot: "/proj" },
    });
  });

  it("rolls back optimistic scope only when the latest updateProjectScope fails", async () => {
    const scopeFail = {
      mode: "custom" as const,
      libraries: [],
      collections: [{ libraryId: "user", key: "FAIL" }],
      tags: [],
    };
    const scopeWin = {
      mode: "custom" as const,
      libraries: [],
      collections: [{ libraryId: "user", key: "WIN" }],
      tags: [],
    };

    let rejectFirst: ((err: Error) => void) | null = null;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "zotero_set_project_config") {
        const config = (args as { config: { scope: typeof scopeFail } }).config;
        if (config.scope.collections[0]?.key === "FAIL") {
          return await new Promise((_, reject) => {
            rejectFirst = reject;
          });
        }
        return { ...DEFAULT_CONFIG, scope: config.scope };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    // Superseded failure followed by succeeding click: final state wins with no error.
    const pFail = useZoteroStore.getState().updateProjectScope(scopeFail);
    await vi.waitFor(() => {
      expect(rejectFirst).not.toBeNull();
    });
    const pWin = useZoteroStore.getState().updateProjectScope(scopeWin);
    rejectFirst!(new Error("transient write failure"));
    await Promise.all([pFail, pWin]);

    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scopeWin);
    expect(useZoteroStore.getState().error).toBeNull();

    // Standalone final failure: rolls back to last confirmed scope (scopeWin) and surfaces error.
    vi.mocked(invoke).mockRejectedValueOnce(new Error("disk full"));
    await useZoteroStore.getState().updateProjectScope(scopeFail);

    expect(useZoteroStore.getState().projectConfig?.scope).toEqual(scopeWin);
    expect(useZoteroStore.getState().error).toContain("disk full");
  });

  it("keeps both rapid tool toggles when the first reply arrives last", async () => {
    const first = deferred();
    const second = deferred();
    vi.mocked(invoke)
      .mockImplementationOnce(async () => {
        await first.promise;
        return {
          ...LOCAL_STATUS,
          enabledTools: ["zotero_browse", "zotero_get_item"],
        };
      })
      .mockImplementationOnce(async () => {
        await second.promise;
        return { ...LOCAL_STATUS, enabledTools: ["zotero_browse"] };
      });
    const disable = (name: string) =>
      useZoteroStore
        .getState()
        .updateConnectorSettings({ toolToggle: { name, enabled: false } });
    const search = disable("zotero_search");
    const item = disable("zotero_get_item");
    const enabled = () => useZoteroStore.getState().status?.enabledTools;
    expect(enabled()).toEqual(["zotero_browse"]);
    second.resolve();
    await item;
    first.resolve();
    await search;
    expect(enabled()).toEqual(["zotero_browse"]);
  });

  it("updates connector settings, clears lists on disconnect, and refreshes browse on reconnect", async () => {
    useZoteroStore.setState({
      status: LOCAL_STATUS,
      libraries: [
        { id: "user", kind: "user", name: "My Library", groupId: null },
      ],
      collections: [
        {
          key: "C1",
          libraryId: "user",
          name: "Papers",
          parentKey: null,
          itemCount: 2,
        },
      ],
      tags: [{ tag: "ml", libraryId: "user", itemCount: 2 }],
    });

    const disconnectedStatus: ZoteroStatus = {
      ...LOCAL_STATUS,
      connected: false,
      activeTransport: "none",
      localAvailable: false,
      localStatus: "not_running",
      bbtAvailable: false,
      localEnabled: false,
    };

    vi.mocked(invoke).mockResolvedValueOnce(disconnectedStatus);
    const afterDisable = await useZoteroStore
      .getState()
      .updateConnectorSettings({ localEnabled: false });

    expect(invoke).toHaveBeenCalledWith("zotero_set_connector_settings", {
      settings: { localEnabled: false },
    });
    expect(afterDisable).toEqual(disconnectedStatus);
    expect(useZoteroStore.getState().status).toEqual(disconnectedStatus);
    expect(useZoteroStore.getState().libraries).toEqual([]);
    expect(useZoteroStore.getState().collections).toEqual([]);
    expect(useZoteroStore.getState().tags).toEqual([]);

    // Re-enabling transitions from disconnected -> connected and refreshes browse metadata.
    const reconnectedStatus: ZoteroStatus = {
      ...LOCAL_STATUS,
      localPort: 23120,
      localEndpoint: "http://127.0.0.1:23120/api",
      bbtEndpoint: "http://127.0.0.1:23120/better-bibtex/json-rpc",
    };
    vi.mocked(invoke)
      .mockResolvedValueOnce(reconnectedStatus)
      .mockResolvedValueOnce({
        status: reconnectedStatus,
        libraries: [
          { id: "user", kind: "user", name: "My Library", groupId: null },
        ],
        collections: [],
        tags: [],
      });

    const afterEnable = await useZoteroStore
      .getState()
      .updateConnectorSettings({ localEnabled: true, localPort: 23120 });

    expect(afterEnable).toEqual(reconnectedStatus);
    expect(invoke).toHaveBeenCalledWith(
      "zotero_browse",
      expect.objectContaining({ projectRoot: "/proj" }),
    );
    expect(useZoteroStore.getState().libraries).toHaveLength(1);
  });
});

it("shares the opener store and registers native and focus listeners only in the owner", async ({
  onTestFinished,
}) => {
  const listen = vi.fn((_event: string) => () => {});
  vi.stubGlobal("catalex", { listen });
  const add = vi.spyOn(window, "addEventListener");
  const originalUrl = location.href;
  onTestFinished(() => {
    history.replaceState(null, "", originalUrl);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });
  vi.resetModules();
  const owner = (await import("./zotero-store")).useZoteroStore;
  const historyWorkspace = (await import("./history-workspace-store"))
    .useHistoryWorkspaceStore;
  const nativeCount = () =>
    listen.mock.calls.filter(([event]) => event === "zotero:config-changed")
      .length;
  expect(nativeCount()).toBe(1);
  const focusCount = () =>
    add.mock.calls.filter(([event]) => event === "focus").length;
  expect(focusCount()).toBeGreaterThan(0);
  const count = focusCount();
  history.replaceState(null, "", "?panel-window=child");
  vi.stubGlobal("opener", {
    location,
    __catalexPanelSessions: new Map([
      [
        "child",
        {
          kind: "editor",
          fileId: "child.tex",
          document: useDocumentStore,
          stores: { zotero: owner, historyWorkspace },
        },
      ],
    ]),
  });
  vi.resetModules();
  const child = (await import("./zotero-store")).useZoteroStore;
  expect(child.getState()).toBe(owner.getState());
  const childGuard = await import("@/lib/extensions/workspace-guard");
  for (const open of [true, false]) {
    historyWorkspace.getState().setOpen(open);
    expect(
      childGuard
        .checkWorkspaceOperation("editor-mutate")
        .some(({ code }) => code === "rewind-open"),
    ).toBe(open);
  }
  expect(nativeCount()).toBe(1);
  expect(focusCount()).toBe(count);
});
