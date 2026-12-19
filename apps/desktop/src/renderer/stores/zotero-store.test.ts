import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { createFileOnDisk } from "@/lib/project-files";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import {
  handleZoteroConfigChanged,
  normalizeRelativeBibPath,
  resolveTargetBibPath,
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
    createFileOnDisk: vi.fn(
      async (root: string, rel: string) => `${root}/${rel}`,
    ),
  };
});

const LOCAL_STATUS: ZoteroStatus = {
  connected: true,
  activeTransport: "local",
  localAvailable: true,
  localStatus: "available",
  bbtAvailable: true,
  webConfigured: false,
  webUsername: null,
  webUserId: null,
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

function resetStores() {
  localStorage.clear();
  vi.clearAllMocks();
  useDocumentStore.setState({
    projectRoot: "/proj",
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

    vi.mocked(createFileOnDisk).mockImplementation(async (root, rel) => {
      callOrder.push(`create:${rel}`);
      return `${root}/${rel}`;
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      callOrder.push(command);
      if (command === "zotero_prepare_bib_merge") return mergeResp;
      if (command === "zotero_record_sync") {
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

    expect(result).toEqual(mergeResp);
    expect(callOrder).toEqual([
      "zotero_prepare_bib_merge",
      "create:references.bib",
      "zotero_record_sync",
    ]);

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

    expect(result).toEqual(mergeResp);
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
});
