import { describe, expect, it } from "vitest";
import {
  buildZoteroCollectionTree,
  filterZoteroCollectionTree,
  flattenZoteroCollectionTree,
  formatAuthorsShort,
  formatZoteroScopeSummary,
  formatZoteroSourceLabel,
  formatZoteroSyncToast,
  parseZoteroCollectionSelectionKey,
  zoteroCollectionSelectionKey,
  zoteroPdfAnnotationUrl,
} from "@/lib/zotero-scope";
import type { ZoteroCollection, ZoteroLibrary } from "@/lib/zotero-api";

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

  it("formats source labels, sync toasts, short authors, and safe PDF annotation deep links", () => {
    expect(formatZoteroSourceLabel(null)).toBe("Not connected");
    expect(
      formatZoteroSourceLabel({
        connected: true,
        activeTransport: "local",
        localAvailable: true,
        localStatus: "available",
        bbtAvailable: true,
        webConfigured: false,
        webUsername: null,
        webUserId: null,
      }),
    ).toBe("Local · Zotero + BBT");
    expect(
      formatZoteroSourceLabel({
        connected: true,
        activeTransport: "web",
        localAvailable: false,
        localStatus: "not_running",
        bbtAvailable: false,
        webConfigured: true,
        webUsername: "alice",
        webUserId: "42",
      }),
    ).toBe("Web · alice");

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
});
