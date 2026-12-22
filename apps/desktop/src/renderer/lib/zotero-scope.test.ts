import { describe, expect, it } from "vitest";
import {
  buildZoteroCollectionTree,
  clearTagScope,
  filterZoteroCollectionTree,
  flattenZoteroCollectionTree,
  formatAuthorsShort,
  formatZoteroConnectionState,
  formatZoteroScopeSummary,
  formatZoteroSyncToast,
  getCollectionCheckState,
  getLibraryCheckState,
  getSelectAllCheckState,
  parseZoteroCollectionSelectionKey,
  resolveZoteroItemOpenTarget,
  toggleCollectionScope,
  toggleLibraryScope,
  toggleSelectAllScope,
  toggleTagScope,
  zoteroCollectionSelectionKey,
  zoteroItemWebUrl,
  zoteroPdfAnnotationUrl,
} from "@/lib/zotero-scope";
import type {
  ZoteroCollection,
  ZoteroLibrary,
  ZoteroProjectScope,
} from "@/lib/zotero-api";

const LIBRARIES: ZoteroLibrary[] = [
  { id: "user", kind: "user", name: "My Library", groupId: null },
  { id: "group:42", kind: "group", name: "Lab Group", groupId: 42 },
];

const COLLECTIONS: ZoteroCollection[] = [
  {
    key: "ROOT_B",
    libraryId: "user",
    name: "Systems",
    parentKey: null,
    itemCount: 3,
  },
  {
    key: "ROOT_A",
    libraryId: "user",
    name: "ML Papers",
    parentKey: null,
    itemCount: 12,
  },
  {
    key: "CHILD_1",
    libraryId: "user",
    name: "Transformers",
    parentKey: "ROOT_A",
    itemCount: 7,
  },
  {
    key: "GRANDCHILD_1",
    libraryId: "user",
    name: "Long Context",
    parentKey: "CHILD_1",
    itemCount: 4,
  },
  {
    key: "ORPHAN",
    libraryId: "user",
    name: "Orphaned",
    parentKey: "MISSING_PARENT",
    itemCount: 1,
  },
  {
    key: "GRP_ROOT",
    libraryId: "group:42",
    name: "Shared Reading",
    parentKey: null,
    itemCount: 9,
  },
];

describe("zotero-scope helpers", () => {
  it("builds validated personal and group web links", () => {
    expect(zoteroItemWebUrl("user", " A1 ", " a/b c ")).toBe(
      "https://www.zotero.org/a%2Fb%20c/items/A1",
    );
    expect(zoteroItemWebUrl("group:42", "B2")).toBe(
      "https://www.zotero.org/groups/42/items/B2",
    );
    expect(zoteroItemWebUrl("user", "A1", " ")).toBeNull();
    expect(zoteroItemWebUrl("group:no", "A1")).toBeNull();
    expect(zoteroItemWebUrl("group:42", "A1/")).toBeNull();
  });

  it("builds alphabetically sorted multi-library nested trees and retains orphans", () => {
    const trees = buildZoteroCollectionTree(COLLECTIONS);

    const userRoots = trees.get("user") ?? [];
    expect(userRoots.map((n) => n.collection.name)).toEqual([
      "ML Papers",
      "Orphaned",
      "Systems",
    ]);
    expect(userRoots[0].children.map((n) => n.collection.name)).toEqual([
      "Transformers",
    ]);
    expect(
      userRoots[0].children[0].children.map((n) => n.collection.name),
    ).toEqual(["Long Context"]);

    const groupRoots = trees.get("group:42") ?? [];
    expect(groupRoots.map((n) => n.collection.name)).toEqual([
      "Shared Reading",
    ]);

    const flat = flattenZoteroCollectionTree(userRoots);
    expect(flat.map((f) => [f.collection.name, f.depth])).toEqual([
      ["ML Papers", 0],
      ["Transformers", 1],
      ["Long Context", 2],
      ["Orphaned", 0],
      ["Systems", 0],
    ]);
  });

  it("handles cyclic parentKey graphs safely without dropping nodes or recursing forever", () => {
    const cyclic: ZoteroCollection[] = [
      {
        key: "A",
        libraryId: "user",
        name: "Alpha",
        parentKey: "B",
        itemCount: 1,
      },
      {
        key: "B",
        libraryId: "user",
        name: "Beta",
        parentKey: "A",
        itemCount: 2,
      },
      {
        key: "C",
        libraryId: "user",
        name: "ChildOfA",
        parentKey: "A",
        itemCount: 3,
      },
      {
        key: "SELF",
        libraryId: "user",
        name: "SelfRef",
        parentKey: "SELF",
        itemCount: 1,
      },
    ];
    const trees = buildZoteroCollectionTree(cyclic);
    const roots = trees.get("user") ?? [];
    const flat = flattenZoteroCollectionTree(roots);

    expect(flat.map((n) => n.collection.key).sort()).toEqual([
      "A",
      "B",
      "C",
      "SELF",
    ]);
    // ChildOfA is not part of the cycle itself and remains attached under A.
    const alpha = roots.find((n) => n.collection.key === "A");
    expect(alpha?.children.map((c) => c.collection.key)).toEqual(["C"]);
  });

  it("filters collection trees while preserving ancestor paths to matching subcollections", () => {
    const userRoots = buildZoteroCollectionTree(COLLECTIONS).get("user") ?? [];
    const filtered = filterZoteroCollectionTree(userRoots, "long context");

    expect(filtered).toHaveLength(1);
    expect(filtered[0].collection.name).toBe("ML Papers");
    expect(filtered[0].children).toHaveLength(1);
    expect(filtered[0].children[0].collection.name).toBe("Transformers");
    expect(filtered[0].children[0].children).toHaveLength(1);
    expect(filtered[0].children[0].children[0].collection.name).toBe(
      "Long Context",
    );
  });

  it("formats concise scope summaries for all, empty, single, and mixed selections", () => {
    expect(formatZoteroScopeSummary(null, LIBRARIES, COLLECTIONS)).toBe(
      "All Zotero",
    );
    expect(
      formatZoteroScopeSummary(
        { mode: "all", libraries: ["user"], collections: [], tags: [] },
        LIBRARIES,
        COLLECTIONS,
      ),
    ).toBe("All Zotero");
    expect(
      formatZoteroScopeSummary(
        { mode: "custom", libraries: [], collections: [], tags: [] },
        LIBRARIES,
        COLLECTIONS,
      ),
    ).toBe("Empty scope");
    expect(
      formatZoteroScopeSummary(
        { mode: "custom", libraries: ["group:42"], collections: [], tags: [] },
        LIBRARIES,
        COLLECTIONS,
      ),
    ).toBe("Lab Group");
    expect(
      formatZoteroScopeSummary(
        {
          mode: "custom",
          libraries: [],
          collections: [{ libraryId: "user", key: "GRANDCHILD_1" }],
          tags: [],
        },
        LIBRARIES,
        COLLECTIONS,
      ),
    ).toBe("Long Context");
    expect(
      formatZoteroScopeSummary(
        { mode: "custom", libraries: [], collections: [], tags: ["survey"] },
        LIBRARIES,
        COLLECTIONS,
      ),
    ).toBe("#survey");
    expect(
      formatZoteroScopeSummary(
        {
          mode: "custom",
          libraries: ["group:42"],
          collections: [
            { libraryId: "user", key: "ROOT_A" },
            { libraryId: "user", key: "CHILD_1" },
          ],
          tags: ["ml"],
        },
        LIBRARIES,
        COLLECTIONS,
      ),
    ).toBe("1 library · 2 collections · 1 tag");
  });

  it("formats source labels, compact connector labels, sync toasts, short authors, and safe PDF annotation deep links", () => {
    const baseStatus = {
      extensionEnabled: true,
      localEnabled: true,
      bbtEnabled: true,
      webEnabled: true,
      localPort: 23119,
      localEndpoint: "http://127.0.0.1:23119/api",
      bbtEndpoint: "http://127.0.0.1:23119/better-bibtex/json-rpc",
      webEndpoint: "https://api.zotero.org",
      mcpEnabled: true,
      availableTools: [],
      enabledTools: [],
    };
    const localWithBbt = {
      ...baseStatus,
      connected: true,
      activeTransport: "local" as const,
      localAvailable: true,
      localStatus: "available" as const,
      bbtAvailable: true,
      webConfigured: false,
      webUsername: null,
      webUserId: null,
    };
    const localOnly = {
      ...localWithBbt,
      bbtEnabled: false,
      bbtAvailable: false,
    };
    const webActive = {
      ...baseStatus,
      connected: true,
      activeTransport: "web" as const,
      localAvailable: false,
      localStatus: "not_running" as const,
      bbtAvailable: false,
      webConfigured: true,
      webUsername: "alice",
      webUserId: "42",
    };
    const disconnected = {
      ...baseStatus,
      connected: false,
      activeTransport: "none" as const,
      localAvailable: false,
      localStatus: "not_running" as const,
      bbtAvailable: false,
      webConfigured: false,
      webUsername: null,
      webUserId: null,
    };
    const localApiDisabled = {
      ...disconnected,
      localStatus: "local_api_disabled" as const,
    };

    const desktop = {
      target: "desktop",
      url: "zotero://select/library/items/A1",
    };
    expect(resolveZoteroItemOpenTarget("user", "A1", localOnly)).toEqual(
      desktop,
    );
    expect(resolveZoteroItemOpenTarget("user", "A1", null)).toEqual(desktop);
    expect(resolveZoteroItemOpenTarget("user", "A1", webActive)).toEqual({
      target: "web",
      url: "https://www.zotero.org/alice/items/A1",
    });
    expect(
      resolveZoteroItemOpenTarget("user", "A1", {
        ...webActive,
        localAvailable: true,
      }),
    ).toEqual(desktop);
    expect(
      resolveZoteroItemOpenTarget("user", "A1", {
        ...webActive,
        webUsername: null,
      }),
    ).toEqual(desktop);
    expect(
      resolveZoteroItemOpenTarget("group:42", "../", webActive),
    ).toBeNull();

    expect(formatZoteroConnectionState(null)).toMatchObject({
      kind: "local_error",
      sourceLabel: "Not connected",
      compactLabel: "Offline",
      sidebarTooltip: "Retry the connection.",
      showWebApiKeyButton: false,
    });
    expect(
      formatZoteroConnectionState(null, { isLoading: true }),
    ).toMatchObject({
      kind: "loading",
      overviewLabel: "Checking…",
      compactLabel: "Checking…",
      sidebarTooltip: "Checking Zotero connection…",
      showWebApiKeyButton: false,
    });
    for (const [status, sourceLabel, compactLabel] of [
      [localWithBbt, "Local · Zotero + BBT", "Local, BBT"],
      [localOnly, "Local · Zotero", "Local"],
      [webActive, "Web · alice", "Web"],
    ] as const) {
      expect(
        formatZoteroConnectionState(status, { isLoading: true }),
      ).toMatchObject({
        kind: "connected",
        sourceLabel,
        sidebarTooltip: sourceLabel,
        compactLabel,
        settingsHint: null,
        showWebApiKeyButton: false,
      });
    }
    for (const webEnabled of [true, false]) {
      for (const [probe, kind, compactLabel, sidebarTooltip] of [
        [disconnected, "local_not_running", "Offline", "Is Zotero open?"],
        [
          { ...disconnected, localPort: 1234 },
          "local_not_running",
          "Offline",
          "Is Zotero open? (port 1234)",
        ],
        [
          localApiDisabled,
          "local_api_disabled",
          "API disabled",
          "Enable Local API in Zotero Settings → Advanced.",
        ],
        [
          { ...disconnected, localStatus: "available" },
          "local_error",
          "Offline",
          "Check the local connection and retry.",
        ],
        [
          { ...disconnected, localEnabled: false },
          webEnabled ? "web_unconfigured" : "disabled_all",
          webEnabled ? "Offline" : "Disabled",
          webEnabled
            ? "Add a Web API key or enable Local API."
            : "Enable a connector in Catalex Settings → Zotero.",
        ],
      ] as const) {
        const state = formatZoteroConnectionState({ ...probe, webEnabled });
        expect(state).toMatchObject({
          kind,
          compactLabel,
          sidebarTooltip,
          showWebApiKeyButton: webEnabled,
        });
        expect(state.settingsHint?.includes("Web API")).toBe(webEnabled);
        expect(state.dialogDescription.includes("Web API")).toBe(webEnabled);
      }
    }
    expect(
      formatZoteroConnectionState({ ...disconnected, extensionEnabled: false }),
    ).toMatchObject({
      sidebarTooltip: "Enable a connector in Catalex Settings → Zotero.",
      showWebApiKeyButton: false,
    });

    expect(
      formatZoteroSyncToast("references.bib", {
        created: true,
        addedCount: 1,
        updatedCount: 0,
      }),
    ).toBe("Created references.bib · 1 added");
    expect(
      formatZoteroSyncToast("references.bib", {
        created: true,
        addedCount: 0,
        updatedCount: 0,
      }),
    ).toBe("Created references.bib");
    expect(
      formatZoteroSyncToast("references.bib", {
        addedCount: 0,
        updatedCount: 0,
      }),
    ).toBe("references.bib is up to date");
    expect(
      formatZoteroSyncToast("bib/refs.bib", { addedCount: 3, updatedCount: 1 }),
    ).toBe("Synced bib/refs.bib · 3 added, 1 updated");

    expect(formatAuthorsShort([])).toBe("");
    expect(formatAuthorsShort(["Vaswani"])).toBe("Vaswani");
    expect(formatAuthorsShort(["Vaswani", "Shazeer"])).toBe(
      "Vaswani & Shazeer",
    );
    expect(formatAuthorsShort(["Vaswani", "Shazeer", "Parmar"])).toBe(
      "Vaswani et al.",
    );

    expect(zoteroPdfAnnotationUrl("user", "PDFKEY1", "4", "ANN1")).toBe(
      "zotero://open-pdf/library/items/PDFKEY1?page=4&annotation=ANN1",
    );
    expect(zoteroPdfAnnotationUrl("group:42", "PDFKEY2", "12")).toBe(
      "zotero://open-pdf/groups/42/items/PDFKEY2?page=12",
    );
    expect(zoteroPdfAnnotationUrl("user", "bad key/../../")).toBeNull();
    expect(zoteroPdfAnnotationUrl("group:abc", "PDFKEY1")).toBeNull();

    const encoded = zoteroCollectionSelectionKey("group:42", "GRP_ROOT");
    expect(parseZoteroCollectionSelectionKey(encoded)).toEqual({
      libraryId: "group:42",
      key: "GRP_ROOT",
    });
  });

  describe("unified Library -> Collection checkbox tree logic", () => {
    const TREE_COLLECTIONS: ZoteroCollection[] = [
      {
        key: "EVAL",
        libraryId: "user",
        name: "Evaluation Benchmarks",
        parentKey: null,
        itemCount: 2,
      },
      {
        key: "READING",
        libraryId: "user",
        name: "Reading List",
        parentKey: null,
        itemCount: 5,
      },
      {
        key: "TRANS",
        libraryId: "user",
        name: "Transformers",
        parentKey: "READING",
        itemCount: 4,
      },
      {
        key: "DIFFUSION",
        libraryId: "user",
        name: "Diffusion",
        parentKey: "READING",
        itemCount: 1,
      },
      {
        key: "LONG_CTX",
        libraryId: "user",
        name: "Long Context",
        parentKey: "TRANS",
        itemCount: 3,
      },
      {
        key: "SPARSE",
        libraryId: "user",
        name: "Sparse Attention",
        parentKey: "TRANS",
        itemCount: 1,
      },
      {
        key: "SHARED",
        libraryId: "group:42",
        name: "Shared Baselines",
        parentKey: null,
        itemCount: 1,
      },
    ];
    const trees = buildZoteroCollectionTree(TREE_COLLECTIONS);
    const ALL_SCOPE: ZoteroProjectScope = {
      mode: "all",
      libraries: [],
      collections: [],
      tags: [],
    };
    const EMPTY_SCOPE: ZoteroProjectScope = {
      mode: "custom",
      libraries: [],
      collections: [],
      tags: [],
    };

    it("computes checked / mixed / unchecked states across Select All, libraries, and nested collections", () => {
      // All Zotero checks Select All, every library, and every collection
      expect(getSelectAllCheckState(ALL_SCOPE)).toBe("checked");
      expect(getLibraryCheckState(ALL_SCOPE, "user")).toBe("checked");
      expect(getLibraryCheckState(ALL_SCOPE, "group:42")).toBe("checked");
      expect(getCollectionCheckState(ALL_SCOPE, "user", "EVAL", trees)).toBe(
        "checked",
      );
      expect(
        getCollectionCheckState(ALL_SCOPE, "user", "LONG_CTX", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(ALL_SCOPE, "group:42", "SHARED", trees),
      ).toBe("checked");

      // Empty custom scope unchecks everything
      expect(getSelectAllCheckState(EMPTY_SCOPE)).toBe("unchecked");
      expect(getLibraryCheckState(EMPTY_SCOPE, "user")).toBe("unchecked");
      expect(
        getCollectionCheckState(EMPTY_SCOPE, "user", "READING", trees),
      ).toBe("unchecked");

      // Single leaf collection checked -> ancestors, parent library, and Select All become mixed
      const leafScope: ZoteroProjectScope = {
        mode: "custom",
        libraries: [],
        collections: [{ libraryId: "user", key: "LONG_CTX" }],
        tags: [],
      };
      expect(getSelectAllCheckState(leafScope)).toBe("mixed");
      expect(getLibraryCheckState(leafScope, "user")).toBe("mixed");
      expect(getLibraryCheckState(leafScope, "group:42")).toBe("unchecked");
      expect(getCollectionCheckState(leafScope, "user", "READING", trees)).toBe(
        "mixed",
      );
      expect(getCollectionCheckState(leafScope, "user", "TRANS", trees)).toBe(
        "mixed",
      );
      expect(
        getCollectionCheckState(leafScope, "user", "LONG_CTX", trees),
      ).toBe("checked");
      expect(getCollectionCheckState(leafScope, "user", "SPARSE", trees)).toBe(
        "unchecked",
      );
      expect(getCollectionCheckState(leafScope, "user", "EVAL", trees)).toBe(
        "unchecked",
      );

      // Middle collection checked -> descendants checked, parent mixed
      const midScope: ZoteroProjectScope = {
        mode: "custom",
        libraries: [],
        collections: [{ libraryId: "user", key: "TRANS" }],
        tags: [],
      };
      expect(getCollectionCheckState(midScope, "user", "READING", trees)).toBe(
        "mixed",
      );
      expect(getCollectionCheckState(midScope, "user", "TRANS", trees)).toBe(
        "checked",
      );
      expect(getCollectionCheckState(midScope, "user", "LONG_CTX", trees)).toBe(
        "checked",
      );
      expect(getCollectionCheckState(midScope, "user", "SPARSE", trees)).toBe(
        "checked",
      );
      expect(
        getCollectionCheckState(midScope, "user", "DIFFUSION", trees),
      ).toBe("unchecked");

      // Whole library checked -> all collections in that library are checked
      const userLibScope: ZoteroProjectScope = {
        mode: "custom",
        libraries: ["user"],
        collections: [],
        tags: [],
      };
      expect(getSelectAllCheckState(userLibScope)).toBe("mixed");
      expect(getLibraryCheckState(userLibScope, "user")).toBe("checked");
      expect(getLibraryCheckState(userLibScope, "group:42")).toBe("unchecked");
      expect(
        getCollectionCheckState(userLibScope, "user", "LONG_CTX", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(userLibScope, "group:42", "SHARED", trees),
      ).toBe("unchecked");
    });

    it("toggles Select All cleanly between All Zotero and empty custom scope", () => {
      expect(toggleSelectAllScope(ALL_SCOPE)).toEqual(EMPTY_SCOPE);
      expect(toggleSelectAllScope(EMPTY_SCOPE)).toEqual(ALL_SCOPE);
      expect(
        toggleSelectAllScope({
          mode: "custom",
          libraries: ["user"],
          collections: [],
          tags: ["transformers"],
        }),
      ).toEqual(ALL_SCOPE);
    });

    it("toggles libraries with redundant collection pruning and auto-normalization to All Zotero", () => {
      // Unchecking one library from All Zotero keeps the other library
      const onlyGroup = toggleLibraryScope(ALL_SCOPE, "user", LIBRARIES);
      expect(onlyGroup).toEqual({
        mode: "custom",
        libraries: ["group:42"],
        collections: [],
        tags: [],
      });

      // Re-checking that library auto-normalizes back to All Zotero
      expect(toggleLibraryScope(onlyGroup, "user", LIBRARIES)).toEqual(
        ALL_SCOPE,
      );

      // Checking a mixed library prunes redundant collections under that library
      const mixedUser: ZoteroProjectScope = {
        mode: "custom",
        libraries: ["group:42"],
        collections: [{ libraryId: "user", key: "LONG_CTX" }],
        tags: [],
      };
      expect(toggleLibraryScope(mixedUser, "user", LIBRARIES)).toEqual(
        ALL_SCOPE,
      );

      // When tags are present, checking all libraries preserves tags (does NOT reset to mode: "all")
      const withTag: ZoteroProjectScope = {
        mode: "custom",
        libraries: ["group:42"],
        collections: [{ libraryId: "user", key: "TRANS" }],
        tags: ["long-context"],
      };
      const allLibsWithTag = toggleLibraryScope(withTag, "user", LIBRARIES);
      expect(allLibsWithTag).toEqual({
        mode: "custom",
        libraries: ["group:42", "user"],
        collections: [],
        tags: ["long-context"],
      });

      // Unchecking a custom library removes it and any collections under it while preserving tags
      expect(toggleLibraryScope(allLibsWithTag, "user", LIBRARIES)).toEqual({
        mode: "custom",
        libraries: ["group:42"],
        collections: [],
        tags: ["long-context"],
      });
    });

    it("toggles collections cleanly across checking, direct uncheck, ancestor expansion, and whole-library expansion", () => {
      // Checking an unchecked leaf
      const step1 = toggleCollectionScope(
        EMPTY_SCOPE,
        "user",
        "LONG_CTX",
        LIBRARIES,
        trees,
      );
      expect(step1).toEqual({
        mode: "custom",
        libraries: [],
        collections: [{ libraryId: "user", key: "LONG_CTX" }],
        tags: [],
      });

      // Checking a mixed parent prunes descendant selections cleanly
      const step2 = toggleCollectionScope(
        step1,
        "user",
        "TRANS",
        LIBRARIES,
        trees,
      );
      expect(step2).toEqual({
        mode: "custom",
        libraries: [],
        collections: [{ libraryId: "user", key: "TRANS" }],
        tags: [],
      });

      // Case A: directly unchecking TRANS removes it
      expect(
        toggleCollectionScope(step2, "user", "TRANS", LIBRARIES, trees),
      ).toEqual(EMPTY_SCOPE);

      // Case B: unchecking LONG_CTX while ancestor READING is selected replaces READING
      // with sibling branches (DIFFUSION and SPARSE) while unchecking LONG_CTX
      const readingScope: ZoteroProjectScope = {
        mode: "custom",
        libraries: [],
        collections: [{ libraryId: "user", key: "READING" }],
        tags: ["transformers"],
      };
      const afterUncheckLeaf = toggleCollectionScope(
        readingScope,
        "user",
        "LONG_CTX",
        LIBRARIES,
        trees,
      );
      expect(afterUncheckLeaf).toEqual({
        mode: "custom",
        libraries: [],
        collections: [
          { libraryId: "user", key: "DIFFUSION" },
          { libraryId: "user", key: "SPARSE" },
        ],
        tags: ["transformers"],
      });
      expect(
        getCollectionCheckState(afterUncheckLeaf, "user", "READING", trees),
      ).toBe("mixed");
      expect(
        getCollectionCheckState(afterUncheckLeaf, "user", "TRANS", trees),
      ).toBe("mixed");
      expect(
        getCollectionCheckState(afterUncheckLeaf, "user", "DIFFUSION", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(afterUncheckLeaf, "user", "SPARSE", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(afterUncheckLeaf, "user", "LONG_CTX", trees),
      ).toBe("unchecked");

      // Case C from All Zotero: unchecking EVAL keeps group:42 + READING
      const withoutEval = toggleCollectionScope(
        ALL_SCOPE,
        "user",
        "EVAL",
        LIBRARIES,
        trees,
      );
      expect(withoutEval).toEqual({
        mode: "custom",
        libraries: ["group:42"],
        collections: [{ libraryId: "user", key: "READING" }],
        tags: [],
      });
      expect(getSelectAllCheckState(withoutEval)).toBe("mixed");
      expect(getLibraryCheckState(withoutEval, "user")).toBe("mixed");
      expect(getLibraryCheckState(withoutEval, "group:42")).toBe("checked");
      expect(getCollectionCheckState(withoutEval, "user", "EVAL", trees)).toBe(
        "unchecked",
      );
      expect(
        getCollectionCheckState(withoutEval, "user", "READING", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(withoutEval, "user", "LONG_CTX", trees),
      ).toBe("checked");

      // Case C deep uncheck from custom library with tag: unchecking LONG_CTX expands all sibling branches
      const userWithTag: ZoteroProjectScope = {
        mode: "custom",
        libraries: ["user"],
        collections: [{ libraryId: "group:42", key: "SHARED" }],
        tags: ["retrieval"],
      };
      const withoutLongCtx = toggleCollectionScope(
        userWithTag,
        "user",
        "LONG_CTX",
        LIBRARIES,
        trees,
      );
      expect(withoutLongCtx).toEqual({
        mode: "custom",
        libraries: [],
        collections: [
          { libraryId: "group:42", key: "SHARED" },
          { libraryId: "user", key: "EVAL" },
          { libraryId: "user", key: "DIFFUSION" },
          { libraryId: "user", key: "SPARSE" },
        ],
        tags: ["retrieval"],
      });
      expect(
        getCollectionCheckState(withoutLongCtx, "user", "LONG_CTX", trees),
      ).toBe("unchecked");
      expect(
        getCollectionCheckState(withoutLongCtx, "user", "EVAL", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(withoutLongCtx, "user", "SPARSE", trees),
      ).toBe("checked");
      expect(
        getCollectionCheckState(withoutLongCtx, "user", "READING", trees),
      ).toBe("mixed");
    });

    it("toggles and clears tags from All Zotero while preserving library checks and auto-normalizing back", () => {
      // Tapping a tag from All Zotero preserves all libraries as checked
      const tagged = toggleTagScope(ALL_SCOPE, "long-context", LIBRARIES);
      expect(tagged).toEqual({
        mode: "custom",
        libraries: ["user", "group:42"],
        collections: [],
        tags: ["long-context"],
      });
      expect(getSelectAllCheckState(tagged)).toBe("mixed");
      expect(getLibraryCheckState(tagged, "user")).toBe("checked");
      expect(getLibraryCheckState(tagged, "group:42")).toBe("checked");
      expect(getCollectionCheckState(tagged, "user", "LONG_CTX", trees)).toBe(
        "checked",
      );

      // Adding a second tag appends cleanly
      const twoTags = toggleTagScope(tagged, "transformers", LIBRARIES);
      expect(twoTags.tags).toEqual(["long-context", "transformers"]);

      // Untapping one leaves the other
      const oneTag = toggleTagScope(twoTags, "long-context", LIBRARIES);
      expect(oneTag).toEqual({
        mode: "custom",
        libraries: ["user", "group:42"],
        collections: [],
        tags: ["transformers"],
      });

      // Untapping the last tag auto-normalizes cleanly back to All Zotero
      expect(toggleTagScope(oneTag, "transformers", LIBRARIES)).toEqual(
        ALL_SCOPE,
      );

      // Clearing all tags from multi-tag full-library scope also normalizes to All Zotero
      expect(clearTagScope(twoTags, LIBRARIES)).toEqual(ALL_SCOPE);

      // Untapping the last tag when only one library is selected stays custom
      const partialTagged: ZoteroProjectScope = {
        mode: "custom",
        libraries: ["user"],
        collections: [],
        tags: ["transformers"],
      };
      expect(toggleTagScope(partialTagged, "transformers", LIBRARIES)).toEqual({
        mode: "custom",
        libraries: ["user"],
        collections: [],
        tags: [],
      });
    });
  });
});
