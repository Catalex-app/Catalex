import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZoteroPanel } from "./zotero-panel";
import { ZoteroQuickCiteDialog } from "./zotero-quick-cite-dialog";
import { Sidebar } from "./sidebar";
import { useZoteroStore } from "@/stores/zotero-store";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useSettingsStore } from "@/stores/settings-store";
import { invoke } from "@/lib/desktop/core";
import { open as openExternal } from "@/lib/desktop/shell";
import { toast } from "sonner";
import type {
  ZoteroBibMergeResponse,
  ZoteroCollection,
  ZoteroItemDetail,
  ZoteroItemSummary,
  ZoteroLibrary,
  ZoteroProjectConfig,
  ZoteroStatus,
} from "@/lib/zotero-api";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/ui/tooltip", () => ({
  Hint: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const CONNECTED_STATUS: ZoteroStatus = {
  connected: true,
  activeTransport: "local",
  localAvailable: true,
  localStatus: "available",
  bbtAvailable: true,
  webConfigured: false,
  webUsername: null,
  webUserId: null,
};

const LIBRARIES: ZoteroLibrary[] = [
  { id: "user", kind: "user", name: "My Library", groupId: null },
  { id: "group:9", kind: "group", name: "NLP Group", groupId: 9 },
];

const COLLECTIONS: ZoteroCollection[] = [
  {
    key: "ROOT1",
    libraryId: "user",
    name: "Reading List",
    parentKey: null,
    itemCount: 8,
  },
  {
    key: "SUB1",
    libraryId: "user",
    name: "Transformers",
    parentKey: "ROOT1",
    itemCount: 4,
  },
  {
    key: "SUB2",
    libraryId: "user",
    name: "Long Context",
    parentKey: "SUB1",
    itemCount: 2,
  },
];

const ITEM_A: ZoteroItemSummary = {
  key: "ITEM_A",
  libraryId: "user",
  itemType: "conferencePaper",
  citekey: "vaswani2017",
  title: "Attention Is All You Need",
  authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
  year: "2017",
  venue: "NeurIPS",
  doi: "10.48550/arXiv.1706.03762",
  url: null,
  tags: ["transformers", "attention"],
  collections: ["SUB1"],
  numChildren: 2,
  hasPdf: true,
  pdfAttachmentKey: "PDFA",
};

const ITEM_B: ZoteroItemSummary = {
  key: "ITEM_B",
  libraryId: "group:9",
  itemType: "journalArticle",
  citekey: "su2021roformer",
  title: "RoFormer: Enhanced Transformer with Rotary Position Embedding",
  authors: ["Jianlin Su", "Yu Lu"],
  year: "2021",
  venue: "Neurocomputing",
  doi: null,
  url: "https://arxiv.org/abs/2104.09864",
  tags: ["positional-encoding"],
  collections: [],
  numChildren: 1,
  hasPdf: true,
  pdfAttachmentKey: "PDFB",
};

const DETAIL_A: ZoteroItemDetail = {
  ...ITEM_A,
  abstractText: "The dominant sequence transduction models are based on RNNs.",
  notes: ["Key baseline for scaled dot-product attention."],
  annotations: [
    {
      annotationKey: "ANN_1",
      attachmentKey: "PDFA",
      text: "We propose a new simple network architecture, the Transformer.",
      comment: "Cite in introduction",
      pageLabel: "1",
      color: "#ffd400",
    },
  ],
  attachments: [],
  bibtex: "@inproceedings{vaswani2017,\n  title={Attention Is All You Need}\n}",
  fulltext: null,
  fulltextTruncated: false,
};

const DETAIL_B: ZoteroItemDetail = {
  ...ITEM_B,
  abstractText: "Rotary position embeddings encode relative positions.",
  notes: [],
  annotations: [],
  attachments: [],
  bibtex: "@article{su2021roformer,\n  title={RoFormer}\n}",
  fulltext: null,
  fulltextTruncated: false,
};

function makeFile(relativePath: string): ProjectFile {
  return {
    id: relativePath,
    name: relativePath.split("/").pop() ?? relativePath,
    relativePath,
    absolutePath: `/proj/${relativePath}`,
    type: relativePath.endsWith(".bib") ? "bib" : "tex",
    content: "",
    isDirty: false,
  };
}

function makeConfig(
  overrides: Partial<ZoteroProjectConfig> = {},
): ZoteroProjectConfig {
  return {
    enabled: true,
    scope: { mode: "all", libraries: [], collections: [], tags: [] },
    targetBibPath: null,
    lastSyncedAt: null,
    itemKeyMap: {},
    ...overrides,
  };
}

describe("ZoteroPanel & ZoteroQuickCiteDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  const originalActions = {
    setProjectEnabled: useZoteroStore.getState().setProjectEnabled,
    updateProjectScope: useZoteroStore.getState().updateProjectScope,
    setTargetBibPath: useZoteroStore.getState().setTargetBibPath,
    syncScopeToBib: useZoteroStore.getState().syncScopeToBib,
    mergeItemsIntoBib: useZoteroStore.getState().mergeItemsIntoBib,
    searchItems: useZoteroStore.getState().searchItems,
    getItemDetails: useZoteroStore.getState().getItemDetails,
    refreshStatus: useZoteroStore.getState().refreshStatus,
    refreshBrowse: useZoteroStore.getState().refreshBrowse,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockResolvedValue(null);
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    }
    if (typeof ResizeObserver === "undefined") {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    useSettingsStore.setState({ keyboardShortcutOverrides: {} });
    useDocumentStore.setState({
      projectRoot: "/proj",
      files: [makeFile("main.tex"), makeFile("references.bib")],
      activeFileId: "main.tex",
    });
    useZoteroStore.setState({
      activeProjectRoot: "/proj",
      status: CONNECTED_STATUS,
      projectConfig: makeConfig(),
      libraries: LIBRARIES,
      collections: COLLECTIONS,
      tags: [
        { tag: "transformers", libraryId: "user", itemCount: 5 },
        { tag: "survey", libraryId: "user", itemCount: 3 },
      ],
      isLoadingStatus: false,
      isLoadingBrowse: false,
      isValidating: false,
      isSyncing: false,
      error: null,
      ...originalActions,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    useZoteroStore.setState(originalActions);
    vi.unstubAllGlobals();
  });

  it("renders OFF state with 1-click Enable action and Local API disabled hint when disconnected", async () => {
    const setProjectEnabled = vi.fn(async () => {});
    const refreshStatus = vi.fn(async () => CONNECTED_STATUS);
    const onOpenApiKeyDialog = vi.fn();

    useZoteroStore.setState({
      projectConfig: makeConfig({ enabled: false }),
      setProjectEnabled,
      refreshStatus,
    });

    await act(async () => {
      root.render(
        <ZoteroPanel
          onOpenQuickCite={vi.fn()}
          onOpenApiKeyDialog={onOpenApiKeyDialog}
        />,
      );
    });

    expect(container.textContent).toContain("Zotero is off for this project.");
    const enableBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Enable",
    );
    expect(enableBtn).toBeDefined();

    await act(async () => {
      enableBtn?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(true);

    // Switch to ON + disconnected (local_api_disabled)
    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({ enabled: true }),
        status: {
          ...CONNECTED_STATUS,
          connected: false,
          activeTransport: "none",
          localAvailable: false,
          localStatus: "local_api_disabled",
        },
      });
    });

    expect(container.textContent).toContain("Local API disabled");
    expect(container.textContent).toContain(
      "Enable in Zotero → Settings → Advanced",
    );

    const apiKeyBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Web API key",
    );
    await act(async () => {
      apiKeyBtn?.click();
    });
    expect(onOpenApiKeyDialog).toHaveBeenCalledTimes(1);
  });

  it("updates custom Scope via nested collection tree & tags, picks target .bib, and syncs with toast", async () => {
    const updateProjectScope = vi.fn(async (scope) => {
      useZoteroStore.setState((state) => ({
        projectConfig: state.projectConfig
          ? { ...state.projectConfig, scope }
          : null,
      }));
    });
    const setTargetBibPath = vi.fn(async (targetBibPath) => {
      useZoteroStore.setState((state) => ({
        projectConfig: state.projectConfig
          ? { ...state.projectConfig, targetBibPath }
          : null,
      }));
    });
    const syncScopeToBib = vi.fn(
      async (): Promise<ZoteroBibMergeResponse> => ({
        mergedBibtex: "@article{a}",
        citekeys: ["a"],
        addedCount: 2,
        updatedCount: 1,
        unchangedCount: 0,
        totalItems: 3,
        itemKeyMap: {},
      }),
    );

    useZoteroStore.setState({
      updateProjectScope,
      setTargetBibPath,
      syncScopeToBib,
    });

    await act(async () => {
      root.render(
        <ZoteroPanel onOpenQuickCite={vi.fn()} onOpenApiKeyDialog={vi.fn()} />,
      );
    });

    // Open Scope popover
    const scopeTrigger = container.querySelector(
      'button[aria-label^="Zotero scope:"]',
    ) as HTMLButtonElement | null;
    expect(scopeTrigger).not.toBeNull();
    expect(scopeTrigger?.textContent).toContain("All Zotero");

    await act(async () => {
      scopeTrigger?.click();
    });

    // Switch to Custom mode
    const customBtn = document.body.querySelector(
      'button[aria-label="Custom"]',
    ) as HTMLButtonElement | null;
    expect(customBtn).not.toBeNull();
    await act(async () => {
      customBtn?.click();
    });
    expect(updateProjectScope).toHaveBeenLastCalledWith({
      mode: "custom",
      libraries: [],
      collections: [],
      tags: [],
    });

    // Nested 3rd-level collection ("Long Context") should be rendered & selectable
    const nestedCheckbox = document.body.querySelector(
      'input[aria-label="Include collection Long Context"]',
    ) as HTMLInputElement | null;
    expect(nestedCheckbox).not.toBeNull();
    await act(async () => {
      nestedCheckbox?.click();
    });
    expect(updateProjectScope).toHaveBeenLastCalledWith({
      mode: "custom",
      libraries: [],
      collections: [{ libraryId: "user", key: "SUB2" }],
      tags: [],
    });

    // Select a tag
    const tagBtn = Array.from(
      document.body.querySelectorAll('button[role="checkbox"]'),
    ).find((btn) => btn.textContent?.trim() === "survey") as
      | HTMLButtonElement
      | undefined;
    expect(tagBtn).toBeDefined();
    await act(async () => {
      tagBtn?.click();
    });
    expect(updateProjectScope).toHaveBeenLastCalledWith({
      mode: "custom",
      libraries: [],
      collections: [{ libraryId: "user", key: "SUB2" }],
      tags: ["survey"],
    });

    // Close Scope popover via Done button
    const doneBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Done",
    );
    expect(doneBtn).toBeDefined();
    await act(async () => {
      doneBtn?.click();
    });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(scopeTrigger);
    });
    expect(scopeTrigger?.getAttribute("data-state")).toBe("closed");
    expect(scopeTrigger?.textContent).toContain("1 collection · 1 tag");

    // Pick custom target .bib
    const bibTrigger = container.querySelector(
      'button[aria-label="Target bibliography: references.bib"]',
    ) as HTMLButtonElement | null;
    expect(bibTrigger).not.toBeNull();
    await act(async () => {
      bibTrigger?.click();
    });
    expect(bibTrigger?.getAttribute("data-state")).toBe("open");
    const customInput = document.body.querySelector(
      'input[aria-label="Custom .bib path"]',
    ) as HTMLInputElement | null;
    expect(customInput).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(customInput, "bib/custom");
      customInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const setBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Set",
    );
    await act(async () => {
      setBtn?.click();
    });
    expect(setTargetBibPath).toHaveBeenCalledWith("bib/custom.bib");

    // Trigger Sync
    const syncBtn = container.querySelector(
      'button[aria-label="Sync Zotero scope to bibliography"]',
    ) as HTMLButtonElement | null;
    expect(syncBtn).not.toBeNull();
    await act(async () => {
      syncBtn?.click();
    });
    expect(syncScopeToBib).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(
      "Synced bib/custom.bib · 2 added, 1 updated",
    );
  });

  it("supports multi-select Insert \\cite{...}, PDF highlight deep links, and Attach to chat in Quick Cite", async () => {
    const searchItems = vi.fn(async () => ({
      items: [ITEM_A, ITEM_B],
      totalResults: 2,
      effectiveScope: "all" as const,
    }));
    const getItemDetails = vi.fn(async (refs: { key: string }[]) =>
      refs.map((ref) => (ref.key === "ITEM_A" ? DETAIL_A : DETAIL_B)),
    );
    const mergeItemsIntoBib = vi.fn(
      async (): Promise<ZoteroBibMergeResponse> => ({
        mergedBibtex: "@inproceedings{vaswani2017}\n@article{su2021roformer}\n",
        citekeys: ["vaswani2017", "su2021roformer"],
        addedCount: 2,
        updatedCount: 0,
        unchangedCount: 0,
        totalItems: 2,
        itemKeyMap: {
          "user:ITEM_A": "vaswani2017",
          "group:9:ITEM_B": "su2021roformer",
        },
      }),
    );

    const addPendingAttachment = vi.fn();
    const requestDrawerOpen = vi.fn();
    const prevAddPending = useAgentChatStore.getState().addPendingAttachment;
    const prevRequestDrawer = useAgentChatStore.getState().requestDrawerOpen;
    useAgentChatStore.setState({
      addPendingAttachment,
      requestDrawerOpen,
    });

    useZoteroStore.setState({
      searchItems,
      getItemDetails,
      mergeItemsIntoBib,
    });

    const onOpenChange = vi.fn();
    const insertedEvents: Array<{ text: string; inserted?: boolean }> = [];
    const onInsert = (event: Event) => {
      const detail = (
        event as CustomEvent<{ text: string; inserted?: boolean }>
      ).detail;
      detail.inserted = true;
      insertedEvents.push(detail);
    };
    window.addEventListener("catalex-insert-editor-text", onInsert);

    try {
      await act(async () => {
        root.render(
          <ZoteroQuickCiteDialog
            open={true}
            onOpenChange={onOpenChange}
            onOpenApiKeyDialog={vi.fn()}
          />,
        );
      });

      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(
          "Attention Is All You Need",
        );
        expect(document.body.textContent).toContain("Cite in introduction");
      });

      // Click PDF highlight to open zotero://open-pdf/...
      const highlightBtn = Array.from(
        document.body.querySelectorAll("button"),
      ).find((btn) =>
        btn.textContent?.includes(
          "We propose a new simple network architecture",
        ),
      );
      expect(highlightBtn).toBeDefined();
      await act(async () => {
        highlightBtn?.click();
      });
      expect(openExternal).toHaveBeenCalledWith(
        "zotero://open-pdf/library/items/PDFA?page=1&annotation=ANN_1",
      );

      // Multi-select both items
      const checkA = document.body.querySelector(
        'input[aria-label="Select Attention Is All You Need"]',
      ) as HTMLInputElement | null;
      const checkB = document.body.querySelector(
        'input[aria-label="Select RoFormer: Enhanced Transformer with Rotary Position Embedding"]',
      ) as HTMLInputElement | null;
      expect(checkA).not.toBeNull();
      expect(checkB).not.toBeNull();

      await act(async () => {
        checkA?.click();
        checkB?.click();
      });

      expect(document.body.textContent).toContain(
        "\\cite{vaswani2017,su2021roformer}",
      );

      // Attach both selected items to chat
      const attachBtn = Array.from(
        document.body.querySelectorAll("button"),
      ).find((btn) => btn.textContent?.trim() === "Attach to chat");
      expect(attachBtn).toBeDefined();
      await act(async () => {
        attachBtn?.click();
      });

      expect(addPendingAttachment).toHaveBeenCalledTimes(2);
      expect(addPendingAttachment).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          label: "Zotero · vaswani2017",
          zotero: expect.objectContaining({
            libraryId: "user",
            itemKey: "ITEM_A",
            citekey: "vaswani2017",
            bibtex: DETAIL_A.bibtex,
          }),
        }),
      );
      expect(addPendingAttachment).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          label: "Zotero · su2021roformer",
          zotero: expect.objectContaining({
            libraryId: "group:9",
            itemKey: "ITEM_B",
            citekey: "su2021roformer",
          }),
        }),
      );
      expect(requestDrawerOpen).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);

      // Insert \cite{vaswani2017,su2021roformer}
      onOpenChange.mockClear();
      const insertBtn = Array.from(
        document.body.querySelectorAll("button"),
      ).find((btn) => btn.textContent?.trim() === "Insert \\cite");
      expect(insertBtn).toBeDefined();
      await act(async () => {
        insertBtn?.click();
      });

      expect(mergeItemsIntoBib).toHaveBeenCalledWith([
        { libraryId: "user", key: "ITEM_A" },
        { libraryId: "group:9", key: "ITEM_B" },
      ]);
      expect(insertedEvents).toEqual([
        { text: "\\cite{vaswani2017,su2021roformer}", inserted: true },
      ]);
      expect(toast.success).toHaveBeenCalledWith(
        "Inserted \\cite{vaswani2017,su2021roformer} · synced references.bib",
      );
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      window.removeEventListener("catalex-insert-editor-text", onInsert);
      useAgentChatStore.setState({
        addPendingAttachment: prevAddPending,
        requestDrawerOpen: prevRequestDrawer,
      });
    }
  });

  it("keeps Quick Cite open on merge error and shows 1-click Enable prompt when Zotero is OFF", async () => {
    const mergeItemsIntoBib = vi.fn(async () => {
      useZoteroStore.setState({
        error: "Cannot update .bib while a Git operation is running.",
      });
      return null;
    });
    useZoteroStore.setState({
      searchItems: vi.fn(async () => ({
        items: [ITEM_A],
        totalResults: 1,
        effectiveScope: "all" as const,
      })),
      getItemDetails: vi.fn(async () => [DETAIL_A]),
      mergeItemsIntoBib,
    });

    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(
        <ZoteroQuickCiteDialog
          open={true}
          onOpenChange={onOpenChange}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Attention Is All You Need");
    });

    const insertBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Insert \\cite",
    );
    await act(async () => {
      insertBtn?.click();
    });

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.body.textContent).toContain(
      "Cannot update .bib while a Git operation is running.",
    );

    // OFF state inside Quick Cite shows 1-click enable button
    const setProjectEnabled = vi.fn(async () => {});
    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({ enabled: false }),
        setProjectEnabled,
      });
    });

    const enableBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Enable Zotero for this project",
    );
    expect(enableBtn).toBeDefined();
    await act(async () => {
      enableBtn?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(true);
  });

  it("guards against stale detail responses during rapid item navigation and offers Search all Zotero on empty scope", async () => {
    let resolveFirst: ((value: ZoteroItemDetail[]) => void) | null = null;
    const searchItems = vi.fn(async (req?: { scopeMode?: string }) =>
      req?.scopeMode === "project"
        ? { items: [], totalResults: 0, effectiveScope: "project" as const }
        : {
            items: [ITEM_A, ITEM_B],
            totalResults: 2,
            effectiveScope: "all" as const,
          },
    );
    const getItemDetails = vi.fn((refs: { key: string }[]) => {
      if (refs[0]?.key === "ITEM_A") {
        return new Promise<ZoteroItemDetail[]>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve([DETAIL_B]);
    });

    useZoteroStore.setState({
      projectConfig: makeConfig({
        enabled: true,
        scope: {
          mode: "custom",
          libraries: [],
          collections: [{ libraryId: "user", key: "SUB2" }],
          tags: [],
        },
      }),
      searchItems,
      getItemDetails,
    });

    await act(async () => {
      root.render(
        <ZoteroQuickCiteDialog
          open={true}
          onOpenChange={vi.fn()}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });

    // Starts in project scope -> empty state with 1-click "Search all Zotero" button
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "No matches in project scope.",
      );
    });
    const searchAllBtn = Array.from(
      document.body.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Search all Zotero");
    expect(searchAllBtn).toBeDefined();

    await act(async () => {
      searchAllBtn?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Attention Is All You Need");
    });

    // Quickly select Item B before Item A's slow detail request resolves
    const rowB = document.body.querySelector(
      '[data-zotero-item-id="group:9:ITEM_B"]',
    ) as HTMLElement | null;
    expect(rowB).not.toBeNull();
    await act(async () => {
      rowB?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Rotary position embeddings encode relative positions.",
      );
    });

    // Resolve stale Item A detail AFTER Item B is already shown — must be ignored!
    await act(async () => {
      resolveFirst?.([DETAIL_A]);
    });
    expect(document.body.textContent).toContain(
      "Rotary position embeddings encode relative positions.",
    );
    expect(document.body.textContent).not.toContain(
      "The dominant sequence transduction models are based on RNNs.",
    );
  });

  it("toggles Zotero ON and OFF in 1 click from the Sidebar header and expands/collapses the section", async () => {
    const setProjectEnabled = vi.fn(async (enabled: boolean) => {
      useZoteroStore.setState((state) => ({
        projectConfig: state.projectConfig
          ? { ...state.projectConfig, enabled }
          : makeConfig({ enabled }),
      }));
    });
    useZoteroStore.setState({
      projectConfig: makeConfig({ enabled: false }),
      setProjectEnabled,
    });

    await act(async () => {
      root.render(<Sidebar disableInteractiveIntegrations />);
    });

    const zoteroSection = container.querySelector(
      '[data-sidebar-section="zotero"]',
    );
    expect(zoteroSection).not.toBeNull();
    const headerToggle = zoteroSection?.querySelector(
      '[data-sidebar-toggle="zotero"]',
    ) as HTMLButtonElement | null;
    const enableSwitch = zoteroSection?.querySelector(
      'button[role="switch"]',
    ) as HTMLButtonElement | null;
    expect(headerToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(enableSwitch?.getAttribute("aria-checked")).toBe("false");

    // 1-click ON -> calls setProjectEnabled(true) AND expands Zotero section
    await act(async () => {
      enableSwitch?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(true);
    expect(headerToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(enableSwitch?.getAttribute("aria-checked")).toBe("true");

    // 1-click OFF -> calls setProjectEnabled(false) AND collapses Zotero section
    await act(async () => {
      enableSwitch?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(false);
    expect(headerToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(enableSwitch?.getAttribute("aria-checked")).toBe("false");
  });

  it("refreshes browse metadata after Retry reconnects in ZoteroPanel and ZoteroQuickCiteDialog", async () => {
    const disconnectedStatus: ZoteroStatus = {
      ...CONNECTED_STATUS,
      connected: false,
      activeTransport: "none",
      localAvailable: false,
      localStatus: "not_running",
    };

    const refreshBrowse = vi.fn(async () => {
      useZoteroStore.setState({
        libraries: LIBRARIES,
        collections: COLLECTIONS,
      });
    });
    const refreshStatus = vi
      .fn<() => Promise<ZoteroStatus | null>>()
      .mockResolvedValueOnce(disconnectedStatus)
      .mockImplementation(async () => {
        useZoteroStore.setState({ status: CONNECTED_STATUS });
        return CONNECTED_STATUS;
      });

    useZoteroStore.setState({
      status: disconnectedStatus,
      projectConfig: makeConfig({
        enabled: true,
        scope: {
          mode: "custom",
          libraries: [],
          collections: [{ libraryId: "user", key: "SUB2" }],
          tags: [],
        },
      }),
      libraries: [],
      collections: [],
      tags: [],
      refreshStatus,
      refreshBrowse,
    });

    await act(async () => {
      root.render(
        <ZoteroPanel onOpenQuickCite={vi.fn()} onOpenApiKeyDialog={vi.fn()} />,
      );
    });

    const panelRetry = () =>
      Array.from(container.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Retry",
      );

    // First Retry stays disconnected -> must NOT call refreshBrowse
    await act(async () => {
      panelRetry()?.click();
    });
    expect(refreshStatus).toHaveBeenCalledTimes(1);
    expect(refreshBrowse).not.toHaveBeenCalled();

    // Second Retry reconnects -> calls refreshBrowse and resolves Scope name
    await act(async () => {
      panelRetry()?.click();
    });
    expect(refreshStatus).toHaveBeenCalledTimes(2);
    expect(refreshBrowse).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Long Context");

    // Verify Quick Cite Retry also calls refreshBrowse after reconnecting
    refreshStatus.mockClear();
    refreshBrowse.mockClear();
    useZoteroStore.setState({
      status: disconnectedStatus,
      libraries: [],
      collections: [],
      tags: [],
      searchItems: vi.fn(async () => ({
        items: [],
        totalResults: 0,
        effectiveScope: "project" as const,
      })),
    });

    await act(async () => {
      root.render(
        <ZoteroQuickCiteDialog
          open={true}
          onOpenChange={vi.fn()}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });

    const dialogRetry = Array.from(
      document.body.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Retry");
    expect(dialogRetry).toBeDefined();

    await act(async () => {
      dialogRetry?.click();
    });
    expect(refreshStatus).toHaveBeenCalledTimes(1);
    expect(refreshBrowse).toHaveBeenCalledTimes(1);
  });
});
