import * as bibliography from "@/lib/bibliography";
import { runExtensionAction } from "@/lib/extensions/actions";
import { Profiler, act, useState, type ComponentProps } from "react";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOOLTIP_HOVER_DELAY_MS } from "@/components/ui/tooltip";
import { LatexEditorHeader } from "./editor/latex-editor-header";
import * as sidebarFiles from "./sidebar-files";
import { EditableSidebarFiles, Sidebar } from "./sidebar";
import { ZoteroDialog, type ZoteroDialogTab } from "./zotero-dialog";
import { ZoteroPanel } from "./zotero-panel";
import {
  useZoteroStore,
  type ZoteroBibMergeOutcome,
} from "@/stores/zotero-store";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useSettingsStore } from "@/stores/settings-store";
import * as projectFiles from "@/lib/project-files";
import { invoke } from "@/lib/desktop/core";
import { open as openExternal } from "@/lib/desktop/shell";
import { toast } from "sonner";
import type {
  ZoteroCollection,
  ZoteroDuplicateBehavior,
  ZoteroItemDetail,
  ZoteroItemSummary,
  ZoteroLibrary,
  ZoteroProjectConfig,
  ZoteroStatus,
} from "@/lib/zotero-api";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/ui/tooltip", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/tooltip")>();
  return {
    ...actual,
    Hint: (props: ComponentProps<typeof actual.Hint>) => (
      <actual.Hint
        {...props}
        data-hint-content={
          typeof props.content === "string" ? props.content : undefined
        }
      />
    ),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

const CONNECTED_STATUS: ZoteroStatus = {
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

function makeFile(relativePath: string, content = ""): ProjectFile {
  return {
    id: relativePath,
    name: relativePath.split("/").pop() ?? relativePath,
    relativePath,
    absolutePath: `/proj/${relativePath}`,
    type: relativePath.endsWith(".bib") ? "bib" : "tex",
    content,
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

function ControlledZoteroDialog({
  originFileId,
  targetChatId,
  initialOpen = true,
  initialTab = "cite",
  onOpenChangeSpy,
  onOpenApiKeyDialog = vi.fn(),
}: {
  originFileId?: string;
  targetChatId?: string;
  initialOpen?: boolean;
  initialTab?: ZoteroDialogTab;
  onOpenChangeSpy?: (open: boolean) => void;
  onOpenApiKeyDialog?: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [activeTab, setActiveTab] = useState<ZoteroDialogTab>(initialTab);
  return (
    <ZoteroDialog
      originFileId={originFileId}
      targetChatId={targetChatId}
      open={open}
      activeTab={activeTab}
      onTabChange={(tab) => {
        setActiveTab(tab);
        setOpen(true);
      }}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChangeSpy?.(next);
      }}
      onOpenApiKeyDialog={onOpenApiKeyDialog}
    />
  );
}

describe("ZoteroPanel & ZoteroDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  const originalActions = {
    setProjectEnabled: useZoteroStore.getState().setProjectEnabled,
    updateProjectScope: useZoteroStore.getState().updateProjectScope,
    setTargetBibPath: useZoteroStore.getState().setTargetBibPath,
    setDuplicateBehavior: useZoteroStore.getState().setDuplicateBehavior,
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

  it("keeps LatexEditorHeader cleanly free of any Zotero Cite button", async () => {
    useZoteroStore.setState({
      projectConfig: makeConfig({ enabled: true }),
      status: CONNECTED_STATUS,
    });

    await act(async () => {
      root.render(
        <LatexEditorHeader
          wordCount={120}
          characterCount={750}
          selectedWords={0}
          selectedCharacters={0}
          onInlineFormat={vi.fn()}
          onBlockFormat={vi.fn()}
        />,
      );
    });

    expect(
      container.querySelector('button[aria-label="Cite from Zotero"]'),
    ).toBeNull();
    expect(container.textContent).not.toContain("Cite");
  });

  it("always renders all 4 sidebar rows across OFF, ON+connected, and ON+disconnected without hiding/folding", async () => {
    const setProjectEnabled = vi.fn(async () => {});
    const refreshStatus = vi.fn(async () => CONNECTED_STATUS);
    const onOpenDialog = vi.fn();
    const onOpenSettings = vi.fn();

    useZoteroStore.setState({
      projectConfig: makeConfig({ enabled: false }),
      setProjectEnabled,
      refreshStatus,
    });

    await act(async () => {
      root.render(
        <ZoteroPanel
          onOpenDialog={onOpenDialog}
          onOpenSettings={onOpenSettings}
        />,
      );
    });

    // OFF state keeps all 4 rows visible: Enable Zotero (enabled), Scope (disabled),
    // Cite & browse (disabled), and Connection + Manage (enabled).
    expect(container.querySelectorAll("[data-sidebar-row]")).toHaveLength(4);
    const enableSwitch = container.querySelector(
      'button[role="switch"]',
    ) as HTMLButtonElement | null;
    expect(enableSwitch?.textContent).toBe("Enable Zotero");
    expect(enableSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(enableSwitch?.disabled).toBe(false);
    const enableIcon = enableSwitch?.querySelector("svg");
    expect(enableIcon?.getAttribute("class")).toContain("size-4");
    expect(enableIcon?.classList.contains("lucide-eye")).toBe(true);

    const scopeRowOff = container.querySelector(
      'button[aria-label^="Zotero scope:"]',
    ) as HTMLButtonElement | null;
    const citeRowOff = container.querySelector(
      'button[aria-label="Cite and browse Zotero"]',
    ) as HTMLButtonElement | null;
    expect(scopeRowOff?.disabled).toBe(true);
    expect(citeRowOff?.disabled).toBe(true);

    const manageRowOff = container.querySelector(
      "[data-zotero-connection-row]",
    );
    expect(manageRowOff?.textContent).toContain("Source · Local, BBT");
    const manageBtnOff = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Manage",
    );
    expect(manageBtnOff).toBeDefined();
    expect(manageBtnOff?.disabled).toBe(false);
    await act(async () => {
      manageBtnOff?.click();
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    await act(async () => {
      enableSwitch?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(true);

    // Switch to ON + connected: all 4 rows enabled; Cite & browse uses AtSignIcon,
    // a shared shortcut keycap, and right-aligned ChevronRightIcon.
    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({ enabled: true }),
        status: CONNECTED_STATUS,
      });
    });

    const connectedRows = container.querySelectorAll("[data-sidebar-row]");
    expect(connectedRows).toHaveLength(4);
    expect(container.textContent).toContain("Enable Zotero");
    expect(container.textContent).toContain("Scope");
    expect(container.textContent).toContain("Cite & browse");
    expect(container.textContent).toContain("Source · Local, BBT");

    // Every Zotero sidebar row icon uses text-foreground + size-4
    const rowIcons = Array.from(
      container.querySelectorAll("[data-sidebar-row-icon]"),
    );
    expect(rowIcons).toHaveLength(4);
    for (const iconWrap of rowIcons) {
      expect(iconWrap.className).toContain("text-foreground");
      const svg = iconWrap.querySelector("svg");
      expect(svg?.getAttribute("class")).toContain("size-4");
    }

    const scopeRow = container.querySelector(
      'button[aria-label^="Zotero scope:"]',
    ) as HTMLButtonElement | null;
    expect(scopeRow).not.toBeNull();
    expect(scopeRow?.disabled).toBe(false);
    await act(async () => {
      scopeRow?.click();
    });
    expect(onOpenDialog).toHaveBeenLastCalledWith("scope");

    const citeRow = container.querySelector(
      'button[aria-label="Cite and browse Zotero"]',
    ) as HTMLButtonElement | null;
    expect(citeRow).not.toBeNull();
    expect(citeRow?.disabled).toBe(false);
    const citeIconSvg = citeRow?.querySelector("[data-sidebar-row-icon] svg");
    expect(citeIconSvg?.getAttribute("class")).toContain("lucide-at-sign");
    const citeKeys = () =>
      Array.from(citeRow!.querySelectorAll('[data-slot="shortcut-keys"] kbd'));
    expect(citeKeys().map((key) => key.textContent)).toEqual(
      isMacPlatform() ? ["⌘", "⇧", "K"] : ["Ctrl", "Shift", "K"],
    );
    for (const key of citeKeys()) {
      expect(key.getAttribute("data-variant")).toBe("soft");
      expect(key.classList).toContain("font-sans");
      expect(key.classList).toContain("font-normal");
      expect(key.classList).not.toContain("font-mono");
    }
    const citeChevron = citeRow!.querySelector("svg.lucide-chevron-right");
    expect(citeChevron).not.toBeNull();
    act(() => {
      useSettingsStore.setState({
        keyboardShortcutOverrides: { "zotero-quick-cite": "Alt+KeyJ" },
      });
    });
    expect(citeKeys().map((key) => key.textContent)).toEqual([
      isMacPlatform() ? "⌥" : "Alt",
      "J",
    ]);
    act(() => {
      useSettingsStore.setState({
        keyboardShortcutOverrides: { "zotero-quick-cite": null },
      });
    });
    expect(citeRow!.querySelector('[data-slot="shortcut-keys"]')).toBeNull();
    expect(citeRow!.querySelector("svg.lucide-chevron-right")).toBe(
      citeChevron,
    );

    const sourceRow = container.querySelector("[data-zotero-connection-row]");
    const linkIconSvg = sourceRow?.querySelector("[data-sidebar-row-icon] svg");
    expect(linkIconSvg?.getAttribute("class")).toContain("lucide-link-2");
    const sourceLabelEl = sourceRow?.querySelector<HTMLElement>(
      "[data-zotero-source-label]",
    );
    expect(sourceLabelEl?.tabIndex).toBe(0);
    expect(sourceLabelEl?.getAttribute("title")).toBeNull();
    expect(sourceLabelEl?.getAttribute("aria-label")).toBe(
      "Source · Local, BBT, Local · Zotero + BBT",
    );
    expect(sourceLabelEl?.children[0]?.textContent).toBe("Source");
    expect(sourceLabelEl?.children[0]?.className).toContain("text-foreground");
    expect(sourceLabelEl?.children[1]?.textContent).toBe(" · Local, BBT");
    expect(sourceLabelEl?.children[1]?.className).toContain(
      "text-muted-foreground",
    );

    await act(async () => {
      citeRow?.click();
    });
    expect(onOpenDialog).toHaveBeenLastCalledWith("cite");
    expect(onOpenDialog).toHaveBeenCalledTimes(2);

    // Switch to Local without BBT -> Row 4 updates cleanly to "Source · Local"
    await act(async () => {
      useZoteroStore.setState({
        status: {
          ...CONNECTED_STATUS,
          bbtEnabled: false,
          bbtAvailable: false,
        },
      });
    });
    expect(
      container.querySelector("[data-zotero-connection-row]")?.textContent,
    ).toContain("Source · Local");
    expect(
      container.querySelector("[data-zotero-connection-row]")?.textContent,
    ).not.toContain("Local, BBT");

    // Switch to Web API -> Row 4 updates cleanly to "Source · Web"
    await act(async () => {
      useZoteroStore.setState({
        status: {
          ...CONNECTED_STATUS,
          activeTransport: "web",
          localAvailable: false,
          localStatus: "not_running",
          bbtAvailable: false,
          webConfigured: true,
          webUsername: "alice",
          webUserId: "42",
        },
      });
    });
    expect(
      container.querySelector("[data-zotero-connection-row]")?.textContent,
    ).toContain("Source · Web");

    expect(sourceRow?.textContent).not.toContain("Is Zotero open?");

    // Switch to ON + disconnected (local_api_disabled): keeps all 4 rows,
    // grays out Scope & Cite & browse, shows inline Retry + Manage on Row 4.
    await act(async () => {
      useZoteroStore.setState({
        status: {
          ...CONNECTED_STATUS,
          connected: false,
          activeTransport: "none",
          localAvailable: false,
          localStatus: "local_api_disabled",
          bbtAvailable: false,
        },
      });
    });

    expect(container.querySelectorAll("[data-sidebar-row]")).toHaveLength(4);
    expect(enableSwitch?.getAttribute("aria-checked")).toBe("true");
    expect(scopeRow?.disabled).toBe(true);
    expect(citeRow?.disabled).toBe(true);
    expect(
      container.querySelector("[data-zotero-connection-row]")?.textContent,
    ).toContain("Source · API disabled");
    expect(
      container.querySelector('button[aria-label="Retry Zotero connection"]'),
    ).not.toBeNull();

    expect(sourceRow?.textContent).not.toContain("Is Zotero open?");

    // Switch to offline disconnected -> Row 4 updates cleanly to "Source · Offline"
    await act(async () => {
      useZoteroStore.setState({
        status: {
          ...CONNECTED_STATUS,
          connected: false,
          activeTransport: "none",
          localAvailable: false,
          localStatus: "not_running",
          bbtAvailable: false,
        },
      });
    });
    expect(
      container.querySelector("[data-zotero-connection-row]")?.textContent,
    ).toContain("Source · Offline");

    expect(sourceRow?.textContent).not.toContain("Is Zotero open?");
    expect(sourceLabelEl?.children).toHaveLength(2);
    expect(sourceLabelEl?.getAttribute("aria-label")).toBe(
      "Source · Offline, Is Zotero open?",
    );
    const offline = useZoteroStore.getState().status!;
    act(() =>
      useZoteroStore.setState({
        status: { ...offline, webEnabled: false, localPort: 1234 },
      }),
    );
    expect(sourceLabelEl?.getAttribute("aria-label")).toBe(
      "Source · Offline, Is Zotero open? (port 1234)",
    );
    act(() =>
      useZoteroStore.setState({
        status: { ...offline, localEnabled: false, webEnabled: false },
      }),
    );
    expect(sourceRow?.textContent).toContain("Source · Disabled");
    expect(sourceRow?.textContent).not.toContain("Is Zotero open?");
    expect(sourceLabelEl?.getAttribute("aria-label")).toBe(
      "Source · Disabled, Enable a connector in Catalex Settings → Zotero.",
    );
    act(() => {
      useZoteroStore.setState({ status: null });
      useZoteroStore.setState({ isLoadingStatus: true });
    });
    expect(sourceRow?.textContent).toContain("Source · Checking…");
    expect(sourceRow?.textContent).not.toContain("Is Zotero open?");
    act(() =>
      useZoteroStore.setState({ status: offline, isLoadingStatus: false }),
    );

    const manageBtnDisconnected = Array.from(
      container.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Manage");
    await act(async () => {
      manageBtnDisconnected?.click();
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(2);
  });

  it("renders 2-layer DialogIconHeader with ButtonGroup, footer Refresh, contextual DialogTitle, unified Library->Collection tree, sliding 3-card stage, and shared DialogFooter", async () => {
    const updateProjectScope = vi.fn(async (scope) => {
      useZoteroStore.setState((state) => ({
        projectConfig: state.projectConfig
          ? { ...state.projectConfig, scope }
          : null,
      }));
    });
    const refreshStatus = vi.fn(async () => CONNECTED_STATUS);
    const refreshBrowse = vi.fn(async () => {});
    const searchItems = vi.fn(async () => {
      const scope = useZoteroStore.getState().projectConfig?.scope;
      const hasSub2 =
        scope?.mode === "custom" &&
        scope.collections.some((c) => c.key === "SUB2");
      return {
        items: hasSub2 ? [ITEM_B] : [ITEM_A, ITEM_B],
        totalResults: hasSub2 ? 1 : 2,
        effectiveScope: "project" as const,
      };
    });
    const getItemDetails = vi.fn(async (refs: { key: string }[]) =>
      refs.map((ref) => (ref.key === "ITEM_A" ? DETAIL_A : DETAIL_B)),
    );
    const onOpenChangeSpy = vi.fn();

    useZoteroStore.setState({
      updateProjectScope,
      refreshStatus,
      refreshBrowse,
      searchItems,
      getItemDetails,
    });

    await act(async () => {
      root.render(
        <ControlledZoteroDialog
          initialTab="scope"
          onOpenChangeSpy={onOpenChangeSpy}
        />,
      );
    });

    // Only one unified dialog exists (no modal stacking) and auto-refreshes browse on open.
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(refreshBrowse).toHaveBeenCalledTimes(1);

    // Native 2-layer Catalex dialog header:
    // Layer 1 (DialogIconHeader): ButtonGroup (Scope | Cite) top-left, Close alone top-right
    // Layer 2: Contextual DialogTitle ("Project scope") + live status on the right
    const headerEl = document.body.querySelector('[data-slot="dialog-header"]');
    const titleEl = headerEl?.querySelector('[data-slot="dialog-title"]');
    const viewGroupEl = headerEl?.querySelector(
      '[data-slot="button-group"][aria-label="Zotero views"]',
    );
    const scopeFooter = document.body.querySelector(
      '[data-slot="dialog-footer"]',
    )!;
    const refreshBtn = scopeFooter.querySelector(
      'button[aria-label="Refresh from Zotero"]',
    ) as HTMLButtonElement | null;
    const closeBtn = headerEl?.querySelector(
      'button[aria-label="Close"]',
    ) as HTMLButtonElement | null;

    expect(titleEl?.textContent?.trim()).toBe("Project scope");
    expect(titleEl?.className).not.toContain("sr-only");
    expect(viewGroupEl).not.toBeNull();
    expect(refreshBtn).not.toBeNull();
    expect(closeBtn).not.toBeNull();

    // ButtonGroup sits in Layer 1 above Layer 2 DialogTitle
    expect(
      ((viewGroupEl?.compareDocumentPosition(titleEl!) ?? 0) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
    ).toBe(true);
    expect(
      headerEl?.querySelector('[aria-label="Refresh from Zotero"]'),
    ).toBeNull();
    expect(closeBtn?.parentElement?.children).toHaveLength(1);
    expect(viewGroupEl?.nextElementSibling).toBe(closeBtn?.parentElement);
    expect(refreshBtn?.dataset.size).toBe("sm");
    expect(refreshBtn?.dataset.variant).toBe("ghost");
    // Connection source is tucked into Refresh tooltip, NOT rendered as a header pill
    expect(refreshBtn?.getAttribute("data-hint-content")).toBe(
      "Refresh from Zotero (Local · Zotero + BBT)",
    );
    expect(document.body.textContent).not.toContain("Local · Zotero + BBT");

    const viewButtons = Array.from(
      viewGroupEl?.querySelectorAll("button") ?? [],
    ) as HTMLButtonElement[];
    expect(viewButtons.map((btn) => btn.textContent?.trim())).toEqual([
      "Scope",
      "Cite",
    ]);
    expect(viewButtons[0]?.getAttribute("aria-label")).toBe("Scope");
    expect(viewButtons[1]?.getAttribute("aria-label")).toBe("Cite");
    expect(viewButtons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(viewButtons[1]?.getAttribute("aria-pressed")).toBe("false");
    for (const btn of viewButtons) {
      const icon = btn.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
    }

    expect(
      Array.from(scopeFooter.querySelectorAll("button"), (btn) =>
        btn.textContent?.trim(),
      ),
    ).toEqual(["Refresh", "Done"]);
    const initialDoneBtn = Array.from(
      scopeFooter?.querySelectorAll('button[data-slot="button"]') ?? [],
    ).find((btn) => btn.textContent?.trim() === "Done") as
      | HTMLButtonElement
      | undefined;
    expect(initialDoneBtn).toBeDefined();
    expect(initialDoneBtn?.getAttribute("data-size")).toBe("sm");
    expect(initialDoneBtn?.className).not.toContain("h-7");
    expect(initialDoneBtn?.className).not.toContain("text-xs");

    // Zero duplicate tab-switching buttons anywhere inside the dialog (no "Cite papers", no FilterIcon scope chip)
    expect(
      Array.from(document.body.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Cite papers",
      ),
    ).toBeUndefined();
    expect(
      document.body.querySelector('button[aria-label^="Edit Zotero scope:"]'),
    ).toBeNull();

    // No Save / Cancel buttons on Scope tab — instant apply + clean Done footer
    expect(
      Array.from(document.body.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Save",
      ),
    ).toBeUndefined();
    expect(
      Array.from(document.body.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Cancel",
      ),
    ).toBeUndefined();

    // Single 3-card sliding stage track is mounted with Scope, Papers, and Details cards
    const track = document.body.querySelector(
      "[data-zotero-stage-track]",
    ) as HTMLElement | null;
    const scopeCard = document.body.querySelector(
      '[data-zotero-card="scope"]',
    ) as HTMLElement | null;
    const papersCard = document.body.querySelector(
      '[data-zotero-card="papers"]',
    ) as HTMLElement | null;
    const detailsCard = document.body.querySelector(
      '[data-zotero-card="details"]',
    ) as HTMLElement | null;
    expect(track).not.toBeNull();
    expect(scopeCard).not.toBeNull();
    expect(papersCard).not.toBeNull();
    expect(detailsCard).not.toBeNull();
    const expectStageCards = () => {
      for (const card of [scopeCard, papersCard, detailsCard]) {
        expect(card?.classList).toContain("bg-background");
        expect(card?.classList).toContain("dark:bg-muted/30");
        expect(card?.classList).not.toContain("bg-background/55");
        expect(card?.classList).not.toContain("dark:bg-muted/15");
      }
      expect(scopeCard?.classList).toContain("w-[calc((100%-12px)*0.58)]");
      expect(papersCard?.classList).toContain("w-[calc((100%-12px)*0.42)]");
      expect(detailsCard?.classList).toContain("w-[calc((100%-12px)*0.58)]");
    };

    expect(track?.dataset.activeTab).toBe("scope");
    expect(track?.className).toContain("translate-x-0");
    expectStageCards();
    expect(scopeCard?.hasAttribute("inert")).toBe(false);
    expect(papersCard?.hasAttribute("inert")).toBe(false);
    expect(detailsCard?.hasAttribute("inert")).toBe(true);
    expect(detailsCard?.getAttribute("aria-hidden")).toBe("true");

    // Unified Library -> Collection tree: collections render nested inside their parent library node
    const userLibNode = scopeCard?.querySelector(
      '[data-zotero-library-id="user"]',
    );
    const groupLibNode = scopeCard?.querySelector(
      '[data-zotero-library-id="group:9"]',
    );
    expect(userLibNode).not.toBeNull();
    expect(groupLibNode).not.toBeNull();
    expect(
      userLibNode?.querySelector('[data-zotero-collection-key="user::ROOT1"]'),
    ).not.toBeNull();
    expect(
      userLibNode?.querySelector('[data-zotero-collection-key="user::SUB1"]'),
    ).not.toBeNull();
    expect(
      userLibNode?.querySelector('[data-zotero-collection-key="user::SUB2"]'),
    ).not.toBeNull();

    // Under All Zotero, Select All, every library, and every nested collection are visually checked
    const selectAllBtn = Array.from(
      scopeCard?.querySelectorAll('button[role="checkbox"]') ?? [],
    ).find((btn) => btn.textContent?.includes("Select All")) as
      | HTMLButtonElement
      | undefined;
    const myLibBtn = scopeCard?.querySelector(
      'button[aria-label="Include library My Library"]',
    ) as HTMLButtonElement | null;
    const groupLibBtn = scopeCard?.querySelector(
      'button[aria-label="Include library NLP Group"]',
    ) as HTMLButtonElement | null;
    const readingListBtn = scopeCard?.querySelector(
      'button[aria-label="Include collection Reading List"]',
    ) as HTMLButtonElement | null;
    const transformersBtn = scopeCard?.querySelector(
      'button[aria-label="Include collection Transformers"]',
    ) as HTMLButtonElement | null;
    const longContextBtn = scopeCard?.querySelector(
      'button[aria-label="Include collection Long Context"]',
    ) as HTMLButtonElement | null;

    expect(selectAllBtn?.getAttribute("aria-checked")).toBe("true");
    expect(myLibBtn?.getAttribute("aria-checked")).toBe("true");
    expect(groupLibBtn?.getAttribute("aria-checked")).toBe("true");
    expect(readingListBtn?.getAttribute("aria-checked")).toBe("true");
    expect(transformersBtn?.getAttribute("aria-checked")).toBe("true");
    expect(longContextBtn?.getAttribute("aria-checked")).toBe("true");

    expect(selectAllBtn?.lastElementChild?.textContent).toBe("All Zotero");
    const paperStatus = papersCard?.firstElementChild?.nextElementSibling;
    expect(paperStatus?.firstElementChild?.textContent).toBe("Papers");
    expect(paperStatus?.classList.contains("h-9")).toBe(true);

    // Shared center Papers card renders live papers immediately on Scope tab
    await vi.waitFor(() => {
      expect(papersCard?.textContent).toContain("Attention Is All You Need");
      expect(papersCard?.textContent).toContain(
        "RoFormer: Enhanced Transformer with Rotary Position Embedding",
      );
      expect(paperStatus?.lastElementChild?.textContent).toBe("2 papers");
      expect(papersCard?.firstElementChild?.textContent).toBe("");
      expect(titleEl?.nextElementSibling?.textContent).toBe("All Zotero");
    });

    const highlightedRows = () =>
      papersCard?.querySelectorAll("[data-scope-highlighted]");
    expect(highlightedRows()).toHaveLength(0);

    // Shared footer Refresh button works on Scope tab
    await act(async () => {
      refreshBtn?.click();
    });
    expect(refreshStatus).toHaveBeenCalledTimes(1);
    expect(refreshBrowse).toHaveBeenCalledTimes(2);

    // Tapping a tag from All Zotero preserves all libraries as checked (Select All becomes mixed)
    const surveyTagBtn = Array.from(
      scopeCard?.querySelectorAll('button[role="checkbox"]') ?? [],
    ).find((btn) => btn.textContent?.trim() === "survey") as
      | HTMLButtonElement
      | undefined;
    const expectSurveyTag = (selected: boolean) => {
      expect(surveyTagBtn?.getAttribute("aria-checked")).toBe(String(selected));
      expect(surveyTagBtn?.classList.contains("bg-foreground")).toBe(selected);
      expect(surveyTagBtn?.classList.contains("text-background")).toBe(
        selected,
      );
      expect(surveyTagBtn?.querySelector("svg")).toBeNull();
    };
    const tagCount = scopeCard?.querySelector(
      '[aria-label="Tags"] .tabular-nums',
    );
    expect(tagCount?.textContent).toBe("2 / 2");
    expectSurveyTag(false);

    await act(async () => {
      surveyTagBtn?.click();
    });
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual({
      mode: "custom",
      libraries: ["user", "group:9"],
      collections: [],
      tags: ["survey"],
    });
    expect(selectAllBtn?.getAttribute("aria-checked")).toBe("mixed");
    expect(myLibBtn?.getAttribute("aria-checked")).toBe("true");
    expect(groupLibBtn?.getAttribute("aria-checked")).toBe("true");
    expect(longContextBtn?.getAttribute("aria-checked")).toBe("true");
    expectSurveyTag(true);
    expect(tagCount?.textContent).toBe("1 / 2");

    // Untapping the last tag auto-normalizes cleanly back to All Zotero
    await act(async () => {
      surveyTagBtn?.click();
    });
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual({
      mode: "all",
      libraries: [],
      collections: [],
      tags: [],
    });
    expect(selectAllBtn?.getAttribute("aria-checked")).toBe("true");
    expectSurveyTag(false);
    expect(tagCount?.textContent).toBe("2 / 2");

    // Clicking Select All while all clears every library & collection and updates Papers card immediately
    await act(async () => {
      selectAllBtn?.click();
    });
    expect(selectAllBtn?.getAttribute("aria-checked")).toBe("false");
    expect(tagCount?.textContent).toBe("0 / 2");
    expect(myLibBtn?.getAttribute("aria-checked")).toBe("false");
    expect(longContextBtn?.getAttribute("aria-checked")).toBe("false");
    expect(titleEl?.nextElementSibling?.textContent).toBe("No items selected");
    expect(paperStatus?.lastElementChild?.textContent).toBe("0 papers");
    expect(scopeFooter.textContent).toBe("RefreshDone");
    expect(titleEl?.nextElementSibling?.className).toContain("text-amber");
    expect(papersCard?.textContent).toContain("No scope selected");
    expect(updateProjectScope).toHaveBeenLastCalledWith({
      mode: "custom",
      libraries: [],
      collections: [],
      tags: [],
    });

    // Checking a nested collection + tag marks ancestor collections, parent library, and Select All as mixed
    await act(async () => {
      longContextBtn?.click();
      surveyTagBtn?.click();
    });
    expect(useZoteroStore.getState().projectConfig?.scope).toEqual({
      mode: "custom",
      libraries: [],
      collections: [{ libraryId: "user", key: "SUB2" }],
      tags: ["survey"],
    });
    expect(selectAllBtn?.getAttribute("aria-checked")).toBe("mixed");
    expect(myLibBtn?.getAttribute("aria-checked")).toBe("mixed");
    expect(groupLibBtn?.getAttribute("aria-checked")).toBe("false");
    expect(readingListBtn?.getAttribute("aria-checked")).toBe("mixed");
    expect(transformersBtn?.getAttribute("aria-checked")).toBe("mixed");
    expect(longContextBtn?.getAttribute("aria-checked")).toBe("true");
    await vi.waitFor(() => {
      expect(titleEl?.nextElementSibling?.textContent).toBe(
        "1 collection · 1 tag",
      );
      expect(paperStatus?.lastElementChild?.textContent).toBe("1 paper");
      expect(papersCard?.textContent).toContain(
        "RoFormer: Enhanced Transformer with Rotary Position Embedding",
      );
      expect(papersCard?.textContent).not.toContain(
        "Attention Is All You Need",
      );
    });

    const scopePaper = (paper: ZoteroItemSummary) =>
      papersCard?.querySelector<HTMLButtonElement>(
        `button[data-zotero-item-id="${paper.libraryId}:${paper.key}"]`,
      );
    await act(async () => {
      scopePaper(ITEM_B)?.click();
    });
    expect(highlightedRows()).toHaveLength(1);

    // The same paper stays visible after a scope change, but loses its highlight.
    await act(async () => {
      selectAllBtn?.click();
    });
    await vi.waitFor(() => {
      expect(papersCard?.textContent).toContain("Attention Is All You Need");
      expect(papersCard?.textContent).toContain(
        "RoFormer: Enhanced Transformer with Rotary Position Embedding",
      );
    });

    const searchCountBeforeSlide = searchItems.mock.calls.length;
    expect(highlightedRows()).toHaveLength(0);
    const roformerPreviewBtn = scopePaper(ITEM_B);
    await act(async () => {
      roformerPreviewBtn?.click();
    });

    expect(track?.dataset.activeTab).toBe("scope");
    expect(highlightedRows()).toHaveLength(1);
    expect(roformerPreviewBtn?.dataset.scopeHighlighted).toBe("true");
    expect(getItemDetails).not.toHaveBeenCalled();

    await act(async () => {
      roformerPreviewBtn?.focus();
      roformerPreviewBtn?.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true }),
      );
    });

    // Sliding to Cite uses the shared live list (zero extra search call), updates DialogTitle, translates track, and flips inert cards
    expect(searchItems.mock.calls.length).toBe(searchCountBeforeSlide);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(
      headerEl
        ?.querySelector('[data-slot="dialog-title"]')
        ?.textContent?.trim(),
    ).toBe("Cite references");
    const updatedViewButtons = Array.from(
      headerEl?.querySelectorAll(
        '[data-slot="button-group"][aria-label="Zotero views"] button',
      ) ?? [],
    ) as HTMLButtonElement[];
    expect(updatedViewButtons[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(updatedViewButtons[1]?.getAttribute("aria-pressed")).toBe("true");
    expect(track?.dataset.activeTab).toBe("cite");
    expect(track?.classList).toContain(
      "-translate-x-[calc((100%-12px)*0.58+12px)]",
    );
    expectStageCards();
    expect(scopeCard?.hasAttribute("inert")).toBe(true);
    expect(scopeCard?.getAttribute("aria-hidden")).toBe("true");
    expect(papersCard?.hasAttribute("inert")).toBe(false);
    expect(detailsCard?.hasAttribute("inert")).toBe(false);

    const citeFooter = document.querySelector('[data-slot="dialog-footer"]')!;
    const buttons = Array.from(citeFooter.querySelectorAll("button"));
    expect(buttons[0]).toBe(refreshBtn);
    expect(buttons.map((btn) => btn.textContent?.trim())).toEqual([
      "Refresh",
      "Attach to chat",
      "Add to references.bib",
      "",
    ]);
    expect(buttons.map((btn) => btn.dataset.variant)).toEqual([
      "ghost",
      "outline",
      "default",
      "outline",
    ]);
    expect(buttons.map((btn) => btn.dataset.size)).toEqual([
      "sm",
      "sm",
      "sm",
      "icon-sm",
    ]);
    const [, attach, add, options] = buttons;
    expect(attach.nextElementSibling).toBe(add.parentElement);
    expect(add.nextElementSibling).toBe(options);
    expect(options.getAttribute("aria-label")).toBe(
      "Bibliography options (references.bib)",
    );
    expect(options.dataset.hintContent).toBe(
      "Bibliography options · references.bib",
    );
    expect(options.querySelector(".lucide-file-sliders")).not.toBeNull();
    expect(add.classList).not.toContain("rounded-r-none");

    const expectPreview = async (paper: ZoteroItemDetail) => {
      expect(track?.dataset.activeTab).toBe("cite");
      await new Promise(requestAnimationFrame);
      const search = papersCard?.querySelector(
        '[aria-label="Search Zotero references"]',
      );
      expect(search).toBeTruthy();
      expect(document.activeElement).not.toBe(search);
      const row = papersCard?.querySelector(
        `[data-zotero-item-id="${paper.libraryId}:${paper.key}"]`,
      );
      expect(row?.getAttribute("aria-selected")).toBe("true");
      expect(row?.querySelector("input")?.checked).toBe(false);
      expect(
        papersCard?.querySelector('[role="checkbox"]')?.textContent,
      ).toContain("0 / 2 selected");
      await vi.waitFor(() => {
        expect(detailsCard?.querySelector("h3")?.textContent).toBe(paper.title);
        expect(detailsCard?.textContent).toContain(paper.abstractText);
      });
    };
    await expectPreview(DETAIL_B);

    const returnToScope = async () => {
      await act(async () => {
        updatedViewButtons[0]?.click();
      });
      expect(track?.dataset.activeTab).toBe("scope");
      expect(highlightedRows()).toHaveLength(0);
    };
    await returnToScope();

    // Switching tabs manually previews the last single-clicked paper.
    await act(async () => {
      scopePaper(ITEM_A)?.click();
    });
    expect(track?.dataset.activeTab).toBe("scope");
    await act(async () => {
      updatedViewButtons[1]?.focus();
      updatedViewButtons[1]?.click();
    });
    await expectPreview(DETAIL_A);
    await returnToScope();

    // Enter opens the focused row, even when another paper was active.
    const focusedPaper = scopePaper(ITEM_B);
    const pressEnter = async (isComposing: boolean) => {
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing,
      });
      await act(async () => {
        focusedPaper?.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    focusedPaper?.focus();
    expect(document.activeElement).toBe(focusedPaper);
    expect(await pressEnter(true)).toBe(false);
    expect(track?.dataset.activeTab).toBe("scope");
    expect(await pressEnter(false)).toBe(true);
    await expectPreview(DETAIL_B);
    await returnToScope();
    expect(
      headerEl
        ?.querySelector('[data-slot="dialog-title"]')
        ?.textContent?.trim(),
    ).toBe("Project scope");
    expect(track?.dataset.activeTab).toBe("scope");
    expect(track?.className).toContain("translate-x-0");
    expectStageCards();
    expect(scopeCard?.hasAttribute("inert")).toBe(false);
    expect(detailsCard?.hasAttribute("inert")).toBe(true);

    const doneBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(
        '[data-slot="dialog-footer"] button',
      ),
    ).find((btn) => btn.textContent?.trim() === "Done");
    expect(doneBtn).toBeDefined();
    await act(async () => {
      doneBtn?.click();
    });
    expect(onOpenChangeSpy).toHaveBeenCalledWith(false);
  });

  it("keeps paper titles and metadata consistent across tabs and citekeys in the preview", async () => {
    const sparse = {
      ...ITEM_B,
      authors: [],
      year: null,
      venue: null,
      hasPdf: false,
      pdfAttachmentKey: null,
    };
    const items = [
      ITEM_A,
      sparse,
      { ...sparse, key: "title-only", numChildren: 0 },
      { ...sparse, key: "metadata-only", year: "2024", numChildren: 0 },
    ];
    useZoteroStore.setState({
      refreshBrowse: async () => {},
      searchItems: async () => ({
        items,
        totalResults: items.length,
        effectiveScope: "project",
      }),
      getItemDetails: async () => [DETAIL_A],
    });
    await act(async () =>
      root.render(<ControlledZoteroDialog initialTab="scope" />),
    );
    const papers = document.querySelector('[data-zotero-card="papers"]')!;
    await vi.waitFor(() =>
      expect(papers.querySelectorAll("[data-zotero-item-id]")).toHaveLength(
        items.length,
      ),
    );

    for (const tab of ["scope", "cite"]) {
      const scope = tab === "scope";
      if (!scope) {
        await act(async () =>
          document
            .querySelector<HTMLButtonElement>('button[aria-label="Cite"]')!
            .click(),
        );
      }
      const [paper, childOnly, titleOnly, metadataOnly] =
        papers.querySelectorAll(
          scope ? "button[data-zotero-item-id]" : "[data-zotero-preview-zone]",
        );
      expect(papers.textContent).not.toContain(ITEM_A.citekey);
      expect(papers.textContent).not.toContain(ITEM_B.citekey);
      expect(paper.children).toHaveLength(2);
      const [title, line] = paper.children;
      expect(title.textContent).toBe(ITEM_A.title);
      expect(title.classList).toContain("line-clamp-2");
      expect(line.localName).toBe(scope ? "span" : "div");
      expect(line.classList).toContain("justify-between");
      const [metadata, indicators] = line.children;
      expect(metadata.textContent).toBe(
        "Ashish Vaswani et al. · 2017 · NeurIPS",
      );
      expect(metadata.classList).toContain("truncate");
      expect(metadata.classList).toContain("flex-1");
      expect(indicators.classList).toContain("shrink-0");
      const [pdf, children] = indicators.children;
      expect(pdf.getAttribute("role")).toBe("img");
      expect(pdf.getAttribute("aria-label")).toBe("PDF attached");
      expect(pdf.getAttribute("title")).toBe("PDF attached");
      expect(pdf.textContent).toBe("");
      expect(pdf.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      expect(children.getAttribute("title")).toBe("2 child items");
      expect(children.textContent).toBe("2");
      expect(children.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      expect(childOnly.children).toHaveLength(2);
      expect(childOnly.lastElementChild?.firstElementChild?.textContent).toBe(
        "",
      );
      expect(
        childOnly.querySelector('[title="1 child item"]')?.textContent,
      ).toBe("1");
      expect(childOnly.querySelector('[aria-label="PDF attached"]')).toBeNull();
      expect(titleOnly.children).toHaveLength(1);
      expect(metadataOnly.lastElementChild?.textContent).toBe("2024");
      expect(metadataOnly.lastElementChild?.children).toHaveLength(1);
    }
    const details = document.querySelector('[data-zotero-card="details"]')!;
    expect(
      details.querySelector('[aria-label="Copy citekey"]')?.parentElement
        ?.textContent,
    ).toBe(ITEM_A.citekey);
  });

  it("appends a deduplicated second page without moving the preview or losing checks", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const first = [
      ITEM_A,
      ITEM_B,
      ...Array.from({ length: 98 }, (_, i) => ({
        ...ITEM_A,
        key: `K${i}`,
        title: `Paper ${i}`,
      })),
    ];
    const searchItems = vi.fn(async ({ offset }: { offset?: number } = {}) => ({
      items: offset
        ? [ITEM_B, { ...ITEM_A, key: "LAST", title: "Last paper" }]
        : first,
      totalResults: 101,
      hasMore: !offset,
      effectiveScope: "project" as const,
    }));
    useZoteroStore.setState({
      refreshBrowse: async () => {},
      searchItems,
      getItemDetails: async (refs) =>
        refs.map((ref) => (ref.key === "ITEM_A" ? DETAIL_A : DETAIL_B)),
    });
    await act(async () => root.render(<ControlledZoteroDialog />));
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(searchItems).toHaveBeenCalledWith({
      scopeMode: "project",
      query: undefined,
      limit: 100,
      offset: 0,
    });
    const papers = document.querySelector('[data-zotero-card="papers"]')!;
    const rows = () => papers.querySelectorAll<HTMLElement>('[role="option"]');
    expect(rows()).toHaveLength(100);
    await act(async () => rows()[0].querySelector("input")!.click());
    await act(async () =>
      rows()[1]
        .querySelector<HTMLElement>("[data-zotero-preview-zone]")!
        .click(),
    );
    const more = Array.from(papers.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Load more",
    );
    expect(papers.textContent).toContain("Showing 100 of 101");
    await act(async () => more!.click());
    expect(searchItems).toHaveBeenLastCalledWith({
      scopeMode: "project",
      query: undefined,
      limit: 100,
      offset: 100,
    });
    expect(rows()).toHaveLength(101);
    expect(rows()[100].textContent).toContain("Last paper");
    expect(rows()[0].querySelector("input")?.checked).toBe(true);
    expect(rows()[1].getAttribute("aria-selected")).toBe("true");
    expect(papers.textContent).toContain("1 / 101 selected");
    expect(papers.textContent).not.toContain("Load more");
  });

  it.each([
    "switched",
    "archived",
    "disabled",
    "project",
    "explicit",
  ])("uses the child bibliography and rechecks the captured chat when %s", async (scenario) => {
    const chat = useAgentChatStore.getState();
    const first = chat.tabs[0];
    const second = {
      ...first,
      id: "second",
      draft: { input: "keep", pinnedContexts: [] },
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      useAgentChatStore.setState({
        chatProjectRoot: "/proj",
        tabs: [first, second],
        activeTabId: first.id,
        pendingAttachments: [],
      });
      useDocumentStore.setState({
        files: [
          makeFile("main.tex", "\\bibliography{references}"),
          makeFile("child.tex", "\\bibliography{child}"),
          makeFile("references.bib"),
          makeFile("child.bib"),
        ],
      });
      const mergeItemsIntoBib = vi.fn(async () => null);
      let finish!: (items: ZoteroItemDetail[]) => void;
      const delayed = new Promise<ZoteroItemDetail[]>((resolve) => {
        finish = resolve;
      });
      useZoteroStore.setState({
        mergeItemsIntoBib,
        refreshBrowse: async () => {},
        searchItems: async () => ({
          items: [ITEM_A, ITEM_B],
          totalResults: 2,
          effectiveScope: "project",
        }),
        getItemDetails: async (refs) =>
          refs.some((ref) => ref.key === ITEM_B.key) ? delayed : [DETAIL_A],
      });
      await act(async () =>
        root.render(
          <ControlledZoteroDialog
            originFileId="child.tex"
            targetChatId={scenario === "explicit" ? second.id : undefined}
          />,
        ),
      );
      await act(async () => {
        await vi.runOnlyPendingTimersAsync();
      });
      expect(
        document.querySelector(
          'button[aria-label="Bibliography options (child.bib)"]',
        ),
      ).not.toBeNull();
      const papers = document.querySelector('[data-zotero-card="papers"]')!;
      await act(async () =>
        papers
          .querySelector<HTMLButtonElement>('button[role="checkbox"]')!
          .click(),
      );
      const input = papers.querySelector(
        "input[aria-label='Search Zotero references']",
      )!;
      await act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });
      expect(mergeItemsIntoBib).toHaveBeenCalledWith(expect.any(Array), {
        originFileId: "child.tex",
      });
      const attach = [...document.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Attach to chat",
      )!;
      await act(async () => attach.click());
      expect(useAgentChatStore.getState().pendingAttachments).toEqual([]);
      await act(async () => {
        if (scenario === "archived")
          useAgentChatStore.setState({
            tabs: [{ ...first, archived: true }, second],
          });
        if (scenario === "switched")
          useAgentChatStore.setState({ activeTabId: second.id });
        if (scenario === "disabled")
          useZoteroStore.setState({
            status: { ...CONNECTED_STATUS, extensionEnabled: false },
          });
        if (scenario === "project")
          useDocumentStore.setState({ projectRoot: "/other" });
        finish([DETAIL_A, DETAIL_B]);
      });
      const latest = useAgentChatStore.getState();
      expect(latest.pendingAttachments).toEqual([]);
      expect(latest.tabs[0].draft.pinnedContexts).toHaveLength(
        scenario === "switched" ? 2 : 0,
      );
      expect(latest.tabs[1].draft.pinnedContexts).toHaveLength(
        scenario === "explicit" ? 2 : 0,
      );
      expect(latest.tabs[1].draft.input).toBe("keep");
    } finally {
      useAgentChatStore.setState(chat, true);
      vi.useRealTimers();
    }
  });

  it("separates Cite previews from selection, selects only visible papers and resets on scope changes", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const flushSearch = () =>
      act(async () => {
        await vi.runOnlyPendingTimersAsync();
      });
    const mergeItemsIntoBib = vi.fn(async () => null);
    useZoteroStore.setState({
      mergeItemsIntoBib,
      refreshBrowse: vi.fn(async () => {}),
      searchItems: async ({ query } = {}) => {
        const scoped =
          useZoteroStore.getState().projectConfig?.scope.mode === "custom";
        const items = (scoped ? [ITEM_B] : [ITEM_A, ITEM_B]).filter(
          (item) => !query || item.title.includes(query),
        );
        return { items, totalResults: items.length, effectiveScope: "project" };
      },
      getItemDetails: async (refs) =>
        refs.map((ref) => (ref.key === "ITEM_A" ? DETAIL_A : DETAIL_B)),
    });
    await act(async () => {
      root.render(<ControlledZoteroDialog />);
    });
    const papers = document.querySelector('[data-zotero-card="papers"]')!;
    const details = document.querySelector('[data-zotero-card="details"]')!;
    const selectAll = papers.querySelector<HTMLButtonElement>(
      'button[role="checkbox"]',
    )!;
    const list = papers.querySelector<HTMLElement>('[role="listbox"]')!;
    const clearButton = () =>
      selectAll.parentElement!.querySelector<HTMLButtonElement>(
        ":scope > button:not([role])",
      );
    const expectSelection = (state: string, count: string) => {
      expect(selectAll.getAttribute("aria-checked")).toBe(state);
      expect(selectAll.lastElementChild?.textContent).toBe(count);
    };
    expect(selectAll.textContent).toContain("Select All");
    await flushSearch();
    expectSelection("false", "0 / 2 selected");
    await act(async () => selectAll.click());
    expectSelection("true", "2 / 2 selected");
    expect(clearButton()).toBeNull();
    await act(async () => selectAll.click());
    expectSelection("false", "0 / 2 selected");

    const [rowA, rowB] = list.querySelectorAll<HTMLElement>('[role="option"]');
    const checkA = rowA.querySelector("input")!;
    const checkB = rowB.querySelector("input")!;
    const previewB = rowB.querySelector<HTMLElement>(
      "[data-zotero-preview-zone]",
    )!;
    const selectA = rowA.querySelector<HTMLElement>(
      "[data-zotero-select-zone]",
    )!;
    expect(selectA.className).not.toContain("hover:bg-foreground");
    const expectPreview = (row: HTMLElement, title: string) => {
      expect(row.getAttribute("aria-selected")).toBe("true");
      expect(details.querySelector("h3")?.textContent).toBe(title);
    };

    await act(async () => previewB.click());
    expectPreview(rowB, ITEM_B.title);
    expect(checkB.checked).toBe(false);
    expectSelection("false", "0 / 2 selected");

    await act(async () => selectA.click());
    expectPreview(rowA, ITEM_A.title);
    expect(checkA.checked).toBe(true);
    expectSelection("mixed", "1 / 2 selected");

    await act(async () => previewB.click());
    expectPreview(rowB, ITEM_B.title);
    expect(checkA.checked).toBe(true);
    expect(checkB.checked).toBe(false);
    expectSelection("mixed", "1 / 2 selected");

    await act(async () => selectA.click());
    expect(checkA.checked).toBe(false);
    expectSelection("false", "0 / 2 selected");
    await act(async () => previewB.click());
    await act(async () => checkA.click());
    expectPreview(rowA, ITEM_A.title);
    expect(checkA.checked).toBe(true);
    expectSelection("mixed", "1 / 2 selected");
    await act(async () => selectAll.click());
    expectSelection("true", "2 / 2 selected");

    const press = (key: string) =>
      act(async () => {
        list.focus();
        list.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      });
    await press("ArrowDown");
    expect(details.querySelector("h3")?.textContent).toBe(ITEM_B.title);
    expectSelection("true", "2 / 2 selected");
    await press("ArrowUp");
    expect(details.querySelector("h3")?.textContent).toBe(ITEM_A.title);
    expectSelection("true", "2 / 2 selected");
    await press(" ");
    expectSelection("mixed", "1 / 2 selected");

    // Filtering hides B. Bulk changes to A must leave B selected.
    const search = papers.querySelector(
      'input[aria-label="Search Zotero references"]',
    )!;
    const filterPapers = async (query: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(search, query);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await flushSearch();
    };
    const expectTargets = async (...items: ZoteroItemSummary[]) => {
      mergeItemsIntoBib.mockClear();
      await press("Enter");
      if (!items.length) {
        expect(mergeItemsIntoBib).not.toHaveBeenCalled();
        return;
      }
      expect(mergeItemsIntoBib).toHaveBeenCalledWith(
        items.map(({ libraryId, key }) => ({ libraryId, key })),
        { originFileId: "main.tex" },
      );
    };
    await filterPapers("Attention");
    expectSelection("false", "1 selected · 0 / 1 shown");
    expect(clearButton()?.textContent).toBe("Clear");
    await expectTargets(ITEM_B);
    await act(async () => selectAll.click());
    expectSelection("true", "2 selected · 1 / 1 shown");
    expect(clearButton()?.textContent).toBe("Clear");
    await expectTargets(ITEM_B, ITEM_A);
    await act(async () => selectAll.click());
    expectSelection("false", "1 selected · 0 / 1 shown");
    await expectTargets(ITEM_B);

    await act(async () => checkA.click());
    expectSelection("true", "2 selected · 1 / 1 shown");
    await act(async () => clearButton()!.click());
    expectSelection("false", "0 / 1 selected");
    expect(clearButton()).toBeNull();
    expect(checkA.checked).toBe(false);
    await expectTargets();

    await act(async () => checkA.click());
    await filterPapers("Missing");
    expectSelection("false", "1 selected · 0 / 0 shown");
    expect(selectAll.disabled).toBe(true);
    expect(clearButton()?.disabled).toBe(false);
    await act(async () => clearButton()!.click());
    expectSelection("false", "0 / 0 selected");
    expect(clearButton()).toBeNull();
    await expectTargets();
    await act(async () =>
      papers
        .querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!
        .click(),
    );
    await flushSearch();
    expect(document.activeElement).toBe(search);
    expectSelection("false", "0 / 2 selected");
    await act(async () => selectAll.click());

    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({
          scope: {
            mode: "custom",
            libraries: ["group:9"],
            collections: [],
            tags: [],
          },
        }),
      });
    });
    await flushSearch();
    expectSelection("false", "0 / 1 selected");
    await expectTargets();
  });

  async function clickUndo() {
    const options = vi.mocked(toast.success).mock.lastCall?.[1];
    expect(options?.classNames?.actionButton).toBe("pointer-events-auto");
    const action = options?.action;
    if (!action || typeof action !== "object" || !("onClick" in action)) {
      throw new Error("Expected a Sonner action");
    }
    const host = document.createElement("div");
    const toastRoot = createRoot(host);
    act(() =>
      toastRoot.render(
        <button type="button" onClick={action.onClick}>
          {action.label}
        </button>,
      ),
    );
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("Undo");
    await act(async () => button.click());
    act(() => toastRoot.unmount());
  }

  const footerButton = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-slot="dialog-footer"] button',
      ),
    ).find((btn) => btn.textContent?.trim() === label)!;

  const bibPopover = () =>
    document.querySelector<HTMLElement>(
      '[data-slot="popover-content"][aria-label="Bibliography options"]',
    );

  async function openBibPopover() {
    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Bibliography options ("]',
    )!;
    expect(trigger.disabled).toBe(false);
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.dataset.hintContent).toBeUndefined();
    const popover = bibPopover()!;
    expect(popover.querySelector("h2")?.textContent).toBe("Bibliography");
    expect(popover.textContent).toContain("Target .bib");
    return popover;
  }

  async function pressEscape() {
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  it("marks mapped and direct matches in Scope and Cite, including the source line in details", async () => {
    const direct = makeFile(
      "references.bib",
      "@article{VASWANI2017, title={Direct}}\n@book{SU2021ROFORMER, title={Book}}",
    );
    useDocumentStore.setState({
      files: [
        direct,
        makeFile(
          "bib/custom.bib",
          "% Header\n@book{ManualKey, title={Edited}}",
        ),
      ],
    });
    useZoteroStore.setState({
      projectConfig: makeConfig({
        itemKeyMap: { "user:ITEM_A": "manualkey", "group:9:ITEM_B": "stale" },
      }),
      refreshBrowse: vi.fn(async () => {}),
      searchItems: async () => ({
        items: [ITEM_A, { ...ITEM_B, hasPdf: false, numChildren: 0 }],
        totalResults: 2,
        effectiveScope: "project",
      }),
      getItemDetails: async () => [DETAIL_A],
    });
    await act(async () =>
      root.render(<ControlledZoteroDialog initialTab="scope" />),
    );
    const badges = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-zotero-item-id] [title^="Already in "]',
        ),
      );
    await vi.waitFor(() => expect(badges()).toHaveLength(2));
    expect(badges().map((node) => node.title)).toEqual([
      "Already in bib/custom.bib",
      "Already in references.bib",
    ]);
    expect(badges()[0].textContent).toBe("In .bib");
    expect(badges()[0].classList).toContain("bg-emerald-500/15");
    expect(badges()[0].nextElementSibling?.getAttribute("title")).toBe(
      "PDF attached",
    );

    await act(async () => {
      document
        .querySelectorAll<HTMLButtonElement>(
          '[aria-label="Zotero views"] button',
        )[1]
        .click();
    });
    expect(badges()).toHaveLength(2);
    expect(
      document.querySelector('[title="Present in bib/custom.bib:2"]')
        ?.textContent,
    ).toBe("In custom.bib");
    await act(async () =>
      useDocumentStore.setState({ files: [makeFile("references.bib")] }),
    );
    expect(badges()).toHaveLength(0);
    expect(document.querySelector('[title^="Present in "]')).toBeNull();
  });

  it("requires checked papers for Cite actions but allows changing the target and duplicate mode", async () => {
    const mergeItemsIntoBib = vi.fn(async () => null);
    const setDuplicateBehavior = vi.fn(
      async (duplicateBehavior: ZoteroDuplicateBehavior) => {
        useZoteroStore.setState({
          projectConfig: makeConfig({ duplicateBehavior }),
        });
      },
    );
    useZoteroStore.setState({
      setDuplicateBehavior,
      mergeItemsIntoBib,
      refreshBrowse: vi.fn(async () => {}),
      searchItems: async () => ({
        items: [ITEM_A, ITEM_B],
        totalResults: 2,
        effectiveScope: "project",
      }),
      getItemDetails: async (refs) =>
        refs.map((ref) => (ref.key === "ITEM_A" ? DETAIL_A : DETAIL_B)),
    });
    await act(async () => root.render(<ControlledZoteroDialog />));
    const expectActions = (label: string, state: "enabled" | "disabled") => {
      const button = footerButton(label);
      expect(button.dataset.variant).toBe("default");
      expect(button.disabled).toBe(state === "disabled");
      expect(button.nextElementSibling?.getAttribute("aria-label")).toBe(
        "Bibliography options (references.bib)",
      );
      expect(footerButton("Attach to chat").disabled).toBe(
        state === "disabled",
      );
    };
    const [checkA, checkB] = document.querySelectorAll<HTMLInputElement>(
      '[data-zotero-card="papers"] [role="option"] input',
    );
    expect(checkA.checked).toBe(false);
    expect(checkB.checked).toBe(false);
    expectActions("Add to references.bib", "disabled");
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search Zotero references"]',
    )!;
    await act(async () => {
      search.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(mergeItemsIntoBib).not.toHaveBeenCalled();
    await act(async () => checkA.click());
    await act(async () =>
      useDocumentStore.setState({ agentWorkspaceRoot: "/draft" }),
    );
    const blocked = footerButton("Add to references.bib");
    expect(blocked.disabled).toBe(true);
    expect(blocked.dataset.hintContent).toMatch(/draft workspace/);
    expect(footerButton("Attach to chat").disabled).toBe(false);
    await act(async () =>
      useDocumentStore.setState({ agentWorkspaceRoot: null }),
    );
    vi.mocked(invoke).mockResolvedValueOnce({
      files: [
        { path: "paper/references.bib", document_path: "references.bib" },
      ],
    });
    await act(async () => {
      window.dispatchEvent(new CustomEvent("catalex:git-stats-refresh"));
    });
    expect(blocked.disabled).toBe(true);
    expect(blocked.dataset.hintContent).toMatch(/Git conflict/);
    vi.mocked(invoke).mockResolvedValueOnce({ files: [] });
    await act(async () => {
      window.dispatchEvent(new CustomEvent("catalex:git-stats-refresh"));
    });
    expectActions("Add to references.bib", "enabled");
    await act(async () => checkA.click());
    expectActions("Add to references.bib", "disabled");
    const choices = async () =>
      Array.from(
        (await openBibPopover()).querySelectorAll<HTMLButtonElement>(
          '[data-slot="button-group"][aria-label="If already in .bib"] button',
        ),
      );
    const options = await choices();
    expect(options.map((row) => row.textContent)).toEqual(["Skip", "Update"]);
    const [skip, update] = options;
    for (const row of options) expect(row.hasAttribute("title")).toBe(false);
    expect(skip.getAttribute("aria-pressed")).toBe("true");
    expect(skip.querySelector(".lucide-corner-up-right")).not.toBeNull();
    expect(skip.dataset.hintContent).toBe(
      "Keep existing .bib entries untouched.",
    );
    expect(update.getAttribute("aria-pressed")).toBe("false");
    expect(update.classList).toContain("hover:text-destructive");
    expect(
      update.querySelector(".lucide-replace[aria-hidden=true]"),
    ).not.toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        update.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(TOOLTIP_HOVER_DELAY_MS);
      });
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
        "Overwrites matching entries in this .bib — manual edits or renamed citekeys may be replaced (undoable).",
      );
    } finally {
      vi.useRealTimers();
    }
    await act(async () => update.click());
    expect(setDuplicateBehavior).toHaveBeenCalledWith("update");
    expectActions("Update references.bib", "disabled");
    expect(skip.getAttribute("aria-pressed")).toBe("false");
    expect(update.getAttribute("aria-pressed")).toBe("true");
    expect(update.classList).toContain("text-destructive");
    await pressEscape();
    expect(bibPopover()).toBeNull();
    await act(async () => checkA.click());
    expectActions("Update references.bib", "enabled");
    const [nextSkip, nextUpdate] = await choices();
    expect(nextUpdate.getAttribute("aria-pressed")).toBe("true");
    await act(async () => nextSkip.click());
    expect(setDuplicateBehavior).toHaveBeenLastCalledWith("skip");
    expect(nextSkip.getAttribute("aria-pressed")).toBe("true");
    expect(nextUpdate.getAttribute("aria-pressed")).toBe("false");
    expectActions("Add to references.bib", "enabled");
    await pressEscape();
    await act(async () => checkB.click());
    expectActions("Add 2 to references.bib", "enabled");
    const [, updateBoth] = await choices();
    await act(async () => updateBoth.click());
    expectActions("Update 2 in references.bib", "enabled");
  });

  it("opens the target picker for a citation and resets on plain quick cite", async () => {
    useZoteroStore.setState({
      refreshBrowse: vi.fn(async () => {}),
      searchItems: async () => ({
        items: [],
        totalResults: 0,
        effectiveScope: "project",
      }),
    });
    const resolve = vi.spyOn(bibliography, "resolveTargetBibPath");
    const sources = vi.spyOn(bibliography, "findReferencedBibSources");
    try {
      await act(async () =>
        root.render(
          <ControlledZoteroDialog initialOpen={false} initialTab="scope" />,
        ),
      );
      act(() =>
        useDocumentStore.setState({
          files: [makeFile("main.tex", "edited"), makeFile("references.bib")],
        }),
      );
      expect(resolve).not.toHaveBeenCalled();
      expect(sources).not.toHaveBeenCalled();
    } finally {
      resolve.mockRestore();
      sources.mockRestore();
    }
    const query = () =>
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Search Zotero references"]',
      )!.value;
    const close = () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
        .click();
    const onClose = vi.fn();
    await act(async () => {
      expect(
        runExtensionAction("zotero-quick-cite", {
          initialQuery: "attention",
          openTargetBibPicker: true,
          onClose,
        }),
      ).toBe(true);
    });
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(query()).toBe("attention");
    expect(bibPopover()?.querySelector("h2")?.textContent).toBe("Bibliography");
    expect(
      bibPopover()?.querySelector('[role="radio"][aria-checked="true"]')
        ?.textContent,
    ).toBe("references.bib");
    expect(bibPopover()?.textContent).toContain(
      "Not linked in any .tex file yet",
    );
    await pressEscape();
    expect(bibPopover()).toBeNull();
    expect(query()).toBe("attention");
    expect(onClose).not.toHaveBeenCalled();
    await pressEscape();
    expect(onClose).toHaveBeenCalledOnce();

    await act(async () => {
      expect(runExtensionAction("zotero-quick-cite")).toBe(true);
    });
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(query()).toBe("");
    expect(bibPopover()).toBeNull();
    await act(async () => close());
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => {
      runExtensionAction("zotero-quick-cite", { onClose });
    });
    await act(async () =>
      useZoteroStore.setState({
        status: { ...CONNECTED_STATUS, extensionEnabled: false },
      }),
    );
    await act(async () => close());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("allows target selection without results and flags only mismatched TeX links", async () => {
    const longName = "a-very-long-name-for-a-project-bibliography.bib";
    const longPath = `bib/${longName}`;
    useDocumentStore.setState({
      files: [
        makeFile("main.tex", "\\bibliography{REFERENCES, bib/new}"),
        makeFile("nested/other.tex", "\\addbibresource{bib/New.bib}"),
        makeFile("z/Z.bib"),
        makeFile("references.bib"),
        makeFile(longPath),
        makeFile("Other.bib"),
      ],
    });
    const setTargetBibPath = vi.fn(async (targetBibPath: string | null) => {
      useZoteroStore.setState({ projectConfig: makeConfig({ targetBibPath }) });
    });
    useZoteroStore.setState({
      setTargetBibPath,
      refreshBrowse: vi.fn(async () => {}),
      searchItems: async () => ({
        items: [],
        totalResults: 0,
        effectiveScope: "project",
      }),
    });
    await act(async () => root.render(<ControlledZoteroDialog />));
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "No papers match this scope.",
      ),
    );
    const add = footerButton("Add to references.bib");
    expect(add.disabled).toBe(true);
    const menu = await openBibPopover();
    expect(menu.classList).toContain("w-64");
    expect(menu.classList).toContain("max-w-[calc(100vw-1rem)]");
    expect(menu.querySelector("input, form")).toBeNull();
    expect(menu.textContent).not.toContain("Reset to automatic target");
    expect(menu.textContent).not.toContain("Not included");
    expect(menu.textContent).not.toContain("Not linked in any .tex file yet");
    const rows = Array.from(
      menu.querySelectorAll<HTMLElement>(
        '[role="radiogroup"][aria-label="Target .bib"] [role="radio"]',
      ),
    );
    expect(
      rows.map((row) => row.querySelector(".font-mono")?.textContent),
    ).toEqual(["Other.bib", "references.bib", longPath, "z/Z.bib"]);
    for (const row of rows) {
      expect(row.querySelector(".lucide-file-text")).not.toBeNull();
    }
    expect(rows[1].getAttribute("aria-checked")).toBe("true");
    expect(rows[1].querySelector('[title="main.tex"]')?.textContent).toBe(
      "in main.tex",
    );
    await act(async () => rows[2].click());
    expect(setTargetBibPath).toHaveBeenCalledWith(longPath);
    expect(add.textContent).toBe(`Add to ${longName}`);
    const label = add.querySelector(":scope > span.inline-flex")!;
    const prefix = label.firstElementChild!;
    const filename = label.lastElementChild!;
    expect(prefix.textContent).toBe("Add to ");
    expect(prefix.classList).toContain("whitespace-pre");
    expect(prefix.classList).toContain("shrink-0");
    expect(filename.classList).toContain("truncate");
    expect(filename.classList).toContain("max-w-[160px]");
    expect(filename.getAttribute("title")).toBe(longPath);
    expect(rows[1].getAttribute("aria-checked")).toBe("false");
    expect(rows[1].querySelector(".lucide-check")).toBeNull();
    expect(rows[2].getAttribute("aria-checked")).toBe("true");
    expect(rows[2].querySelector(".lucide-check")).not.toBeNull();
    expect(menu.textContent).toContain("Not linked in any .tex file yet");
    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({ targetBibPath: "bib/new.bib" }),
      });
    });
    const newRow = menu.querySelector('[aria-checked="true"]')!;
    expect(newRow.querySelector(".font-mono")?.textContent).toBe("bib/new.bib");
    expect(
      newRow.querySelector(".font-mono")?.nextElementSibling?.textContent,
    ).toBe("new");
    const sources = newRow.querySelector<HTMLElement>(
      '[title*="nested/other.tex"]',
    );
    expect(sources?.title).toBe("main.tex\nnested/other.tex");
    expect(sources?.textContent).toBe("in main.tex +1");
    expect(menu.textContent).not.toContain("Not linked in any .tex file yet");
  });

  it("marks an automatic target as new without a warning, then creates and removes it via Undo", async ({
    onTestFinished,
  }) => {
    const path = "/proj/references.bib";
    const create = vi
      .spyOn(projectFiles, "createFileOnDisk")
      .mockResolvedValue(path);
    const read = vi
      .spyOn(projectFiles, "readTexFileContent")
      .mockResolvedValue(DETAIL_A.bibtex);
    const remove = vi
      .spyOn(projectFiles, "deleteFileFromDisk")
      .mockResolvedValue();
    onTestFinished(() => {
      create.mockRestore();
      read.mockRestore();
      remove.mockRestore();
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "zotero_prepare_bib_merge")
        return {
          mergedBibtex: DETAIL_A.bibtex,
          addedCount: 1,
          updatedCount: 0,
          unchangedCount: 0,
          totalItems: 1,
          citekeys: [ITEM_A.citekey],
          itemKeyMap: {},
        };
      if (
        command === "zotero_get_project_config" ||
        command === "zotero_record_sync" ||
        command === "zotero_set_project_config"
      )
        return makeConfig();
      return null;
    });
    useDocumentStore.setState({ files: [makeFile("main.tex")] });
    useZoteroStore.setState({
      refreshBrowse: async () => {},
      searchItems: async () => ({
        items: [ITEM_A],
        totalResults: 1,
        effectiveScope: "project",
      }),
      getItemDetails: async () => [DETAIL_A],
    });
    await act(async () => root.render(<ControlledZoteroDialog />));
    const add = footerButton("Add to references.bib");
    const checkA = document.querySelector<HTMLInputElement>(
      'input[aria-label="Select Attention Is All You Need"]',
    )!;
    await act(async () => checkA.click());
    expect(add.disabled).toBe(false);
    const menu = await openBibPopover();
    const row = menu.querySelector<HTMLElement>('[role="radio"]')!;
    expect(row.querySelector(".font-mono")?.textContent).toBe("references.bib");
    expect(
      row.querySelector(".font-mono")?.nextElementSibling?.textContent,
    ).toBe("new");
    expect(menu.textContent).not.toContain("Not linked in any .tex file yet");
    await act(async () => row.click());
    await pressEscape();
    await act(async () => add.click());
    expect(create).toHaveBeenCalledWith(
      "/proj",
      "references.bib",
      DETAIL_A.bibtex,
    );
    expect(useDocumentStore.getState().files).toHaveLength(2);
    expect(toast.success).toHaveBeenCalledWith(
      "Created references.bib · 1 added",
      expect.anything(),
    );
    await clickUndo();
    expect(remove).toHaveBeenCalledWith(path);
    expect(
      useDocumentStore.getState().files.map((file) => file.relativePath),
    ).toEqual(["main.tex"]);
    expect(toast.success).toHaveBeenCalledWith("Removed references.bib");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("switches tabs, refreshes, changes the target, adds papers with Undo and attaches them to chat", async () => {
    const searchItems = vi.fn(async () => ({
      items: [ITEM_A, ITEM_B],
      totalResults: 2,
      effectiveScope: "project" as const,
    }));
    const getItemDetails = vi.fn(async (refs: { key: string }[]) =>
      refs.map((ref) => (ref.key === "ITEM_A" ? DETAIL_A : DETAIL_B)),
    );
    const undo = vi.fn(async () => true);
    const mergeItemsIntoBib = vi.fn(
      async (): Promise<ZoteroBibMergeOutcome> => ({
        targetBibPath: "bib/custom.bib",
        created: false,
        changed: true,
        undo,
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
    const setTargetBibPath = vi.fn(async (targetBibPath: string | null) => {
      useZoteroStore.setState((state) => ({
        projectConfig: state.projectConfig
          ? { ...state.projectConfig, targetBibPath }
          : null,
      }));
    });
    const refreshStatus = vi.fn(async () => CONNECTED_STATUS);
    const refreshBrowse = vi.fn(async () => {});

    const addPendingAttachment = vi.fn();
    const requestDrawerOpen = vi.fn();
    const oldRoot = useAgentChatStore.getState().chatProjectRoot;
    const prevAddPending = useAgentChatStore.getState().addPendingAttachment;
    const prevRequestDrawer = useAgentChatStore.getState().requestDrawerOpen;
    useAgentChatStore.setState({
      chatProjectRoot: "/proj",
      addPendingAttachment,
      requestDrawerOpen,
    });

    useZoteroStore.setState({
      searchItems,
      getItemDetails,
      mergeItemsIntoBib,
      setTargetBibPath,
      refreshStatus,
      refreshBrowse,
    });

    const onOpenChangeSpy = vi.fn();
    useDocumentStore.setState({
      files: [
        makeFile("main.tex"),
        makeFile("references.bib"),
        makeFile("bib/custom.bib"),
      ],
    });
    const onInsert = vi.fn();
    window.addEventListener("catalex-insert-editor-text", onInsert);

    try {
      await act(async () => {
        root.render(
          <ControlledZoteroDialog
            initialTab="cite"
            onOpenChangeSpy={onOpenChangeSpy}
          />,
        );
      });

      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(
          "Attention Is All You Need",
        );
        expect(document.body.textContent).toContain("Cite in introduction");
      });

      expect(searchItems).toHaveBeenCalledWith(
        expect.objectContaining({ scopeMode: "project" }),
      );

      // Zero duplicate FilterIcon scope button on Cite; switch to Scope and back via header ButtonGroup
      expect(
        document.body.querySelector('button[aria-label^="Edit Zotero scope:"]'),
      ).toBeNull();
      expect(
        document.body
          .querySelector('[data-slot="dialog-title"]')
          ?.textContent?.trim(),
      ).toBe("Cite references");
      const scopeTab = Array.from(
        document.body.querySelectorAll(
          '[data-slot="button-group"][aria-label="Zotero views"] button',
        ),
      ).find((btn) => btn.textContent?.trim() === "Scope") as
        | HTMLButtonElement
        | undefined;
      expect(scopeTab).toBeDefined();
      await act(async () => {
        scopeTab?.click();
      });
      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(
        document.body
          .querySelector('[data-slot="dialog-title"]')
          ?.textContent?.trim(),
      ).toBe("Project scope");
      expect(
        (
          document.body.querySelector(
            "[data-zotero-stage-track]",
          ) as HTMLElement | null
        )?.dataset.activeTab,
      ).toBe("scope");

      // Switch back to Cite via header ButtonGroup
      const citeTab = Array.from(
        document.body.querySelectorAll(
          '[data-slot="button-group"][aria-label="Zotero views"] button',
        ),
      ).find((btn) => btn.textContent?.trim() === "Cite") as
        | HTMLButtonElement
        | undefined;
      expect(citeTab).toBeDefined();
      await act(async () => {
        citeTab?.click();
      });
      expect(
        document.body
          .querySelector('[data-slot="dialog-title"]')
          ?.textContent?.trim(),
      ).toBe("Cite references");
      expect(
        (
          document.body.querySelector(
            "[data-zotero-stage-track]",
          ) as HTMLElement | null
        )?.dataset.activeTab,
      ).toBe("cite");
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(
          "Attention Is All You Need",
        );
      });

      // Shared footer Refresh button clears detail cache, refreshes status + browse, and re-runs search + detail fetch
      const initialSearchCalls = searchItems.mock.calls.length;
      const initialDetailCalls = getItemDetails.mock.calls.length;
      const refreshBtn = document.body.querySelector(
        'button[aria-label="Refresh from Zotero"]',
      ) as HTMLButtonElement | null;
      expect(refreshBtn).not.toBeNull();
      await act(async () => {
        refreshBtn?.click();
      });
      await vi.waitFor(() => {
        expect(refreshStatus).toHaveBeenCalledTimes(1);
        expect(refreshBrowse).toHaveBeenCalled();
        expect(searchItems.mock.calls.length).toBeGreaterThan(
          initialSearchCalls,
        );
        expect(getItemDetails.mock.calls.length).toBeGreaterThan(
          initialDetailCalls,
        );
      });

      const menu = await openBibPopover();
      const custom = Array.from(
        menu.querySelectorAll<HTMLElement>('[role="radio"]'),
      ).find((row) => row.textContent === "bib/custom.bib")!;
      await act(async () => custom.click());
      await pressEscape();
      expect(setTargetBibPath).toHaveBeenCalledWith("bib/custom.bib");

      const zoteroPill = () =>
        document.querySelector<HTMLButtonElement>(
          '[data-zotero-card="details"] [data-hint-content^="Open in Zotero"]',
        )!;
      expect(zoteroPill().textContent).toBe("Zotero");
      expect(zoteroPill().dataset.hintContent).toBe("Open in Zotero Desktop");
      await act(async () => zoteroPill().click());
      expect(openExternal).toHaveBeenCalledWith(
        "zotero://select/library/items/ITEM_A",
      );
      await act(async () =>
        useZoteroStore.setState({
          status: {
            ...CONNECTED_STATUS,
            localAvailable: false,
            activeTransport: "web",
            webUsername: "alice",
          },
        }),
      );
      expect(zoteroPill().dataset.hintContent).toBe("Open in Zotero Web");
      await act(async () => zoteroPill().click());
      expect(openExternal).toHaveBeenCalledWith(
        "https://www.zotero.org/alice/items/ITEM_A",
      );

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

      const addButton = footerButton("Add 2 to custom.bib");
      expect(addButton.dataset.variant).toBe("default");
      const trigger = document.querySelector<HTMLButtonElement>(
        '[aria-label="Bibliography options (bib/custom.bib)"]',
      )!;
      await act(async () => useZoteroStore.setState({ isSyncing: true }));
      expect(addButton.disabled).toBe(true);
      expect(addButton.querySelector(".animate-spin")).not.toBeNull();
      expect(trigger.disabled).toBe(true);
      await act(async () => useZoteroStore.setState({ isSyncing: false }));
      await act(async () => addButton.click());
      expect(mergeItemsIntoBib).toHaveBeenCalledWith(
        [
          { libraryId: "user", key: "ITEM_A" },
          { libraryId: "group:9", key: "ITEM_B" },
        ],
        { originFileId: "main.tex" },
      );
      expect(onInsert).not.toHaveBeenCalled();
      expect(onOpenChangeSpy).not.toHaveBeenCalled();
      undo.mockResolvedValueOnce(false);
      await clickUndo();
      expect(toast.info).toHaveBeenCalledWith(
        "bib/custom.bib was modified — use Rewind to restore",
      );
      expect(
        document.body.querySelector('[data-slot="dialog-title"]')
          ?.nextElementSibling?.textContent,
      ).toBe("All Zotero");
      expect(
        document.body.querySelector('[data-slot="dialog-footer"]')?.textContent,
      ).not.toContain("Clear");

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
      expect(onOpenChangeSpy).toHaveBeenCalledWith(false);

      // Reopen via Cmd+Shift+K and use Enter in the search field.
      onOpenChangeSpy.mockClear();
      await act(async () => {
        expect(runExtensionAction("zotero-quick-cite")).toBe(true);
      });
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(
          "Attention Is All You Need",
        );
      });

      const checkA2 = document.body.querySelector(
        'input[aria-label="Select Attention Is All You Need"]',
      ) as HTMLInputElement | null;
      const checkB2 = document.body.querySelector(
        'input[aria-label="Select RoFormer: Enhanced Transformer with Rotary Position Embedding"]',
      ) as HTMLInputElement | null;
      await act(async () => {
        checkA2?.click();
        checkB2?.click();
      });

      const search = document.querySelector<HTMLInputElement>(
        'input[aria-label="Search Zotero references"]',
      )!;
      await act(async () => {
        search.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });
      expect(mergeItemsIntoBib).toHaveBeenCalledTimes(2);
      expect(mergeItemsIntoBib).toHaveBeenLastCalledWith(
        [
          { libraryId: "user", key: "ITEM_A" },
          { libraryId: "group:9", key: "ITEM_B" },
        ],
        { originFileId: "main.tex" },
      );
      expect(toast.success).toHaveBeenCalledWith(
        "Synced bib/custom.bib · 2 added",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Undo" }),
        }),
      );
      await clickUndo();
      expect(undo).toHaveBeenCalledTimes(2);
      expect(toast.success).toHaveBeenCalledWith("Restored bib/custom.bib");
      expect(onInsert).not.toHaveBeenCalled();
      expect(onOpenChangeSpy).not.toHaveBeenCalledWith(false);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      window.removeEventListener("catalex-insert-editor-text", onInsert);
      useAgentChatStore.setState({
        chatProjectRoot: oldRoot,
        addPendingAttachment: prevAddPending,
        requestDrawerOpen: prevRequestDrawer,
      });
    }
  });

  it("keeps ZoteroDialog open on merge error and shows 1-click Enable prompt when Zotero is OFF", async () => {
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
        effectiveScope: "project" as const,
      })),
      getItemDetails: vi.fn(async () => [DETAIL_A]),
      mergeItemsIntoBib,
      refreshBrowse: vi.fn(async () => {}),
    });

    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(
        <ZoteroDialog
          open={true}
          activeTab="cite"
          onTabChange={vi.fn()}
          onOpenChange={onOpenChange}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Attention Is All You Need");
    });

    const checkA = document.querySelector<HTMLInputElement>(
      'input[aria-label="Select Attention Is All You Need"]',
    )!;
    await act(async () => checkA.click());
    const addBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Add to references.bib",
    );
    await act(async () => {
      addBtn?.click();
    });

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.body.textContent).toContain(
      "Cannot update .bib while a Git operation is running.",
    );

    // OFF state inside ZoteroDialog keeps native DialogHeader/DialogTitle/Close and shows 1-click enable button
    const setProjectEnabled = vi.fn(async () => {});
    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({ enabled: false }),
        setProjectEnabled,
      });
    });

    const offTitle = document.body.querySelector('[data-slot="dialog-title"]');
    expect(offTitle?.textContent?.trim()).toBe("Zotero");
    expect(offTitle?.className).not.toContain("sr-only");
    expect(
      document.body.querySelector('button[aria-label="Close"]'),
    ).not.toBeNull();
    expect(
      document.body.querySelector(
        '[data-slot="button-group"][aria-label="Zotero views"]',
      ),
    ).toBeNull();
    expect(
      document.body.querySelector('button[aria-label="Refresh from Zotero"]'),
    ).toBeNull();

    const enableBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Enable Zotero for this project",
    );
    expect(enableBtn).toBeDefined();
    expect(enableBtn?.getAttribute("data-size")).toBe("sm");
    await act(async () => {
      enableBtn?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(true);
  });

  it("shows empty scoped state cleanly, re-searches immediately when scope changes, and guards against stale detail responses", async () => {
    let resolveFirst: ((value: ZoteroItemDetail[]) => void) | null = null;
    const searchItems = vi.fn(async () => {
      const scope = useZoteroStore.getState().projectConfig?.scope;
      return scope?.mode === "custom"
        ? { items: [], totalResults: 0, effectiveScope: "project" as const }
        : {
            items: [ITEM_A, ITEM_B],
            totalResults: 2,
            effectiveScope: "project" as const,
          };
    });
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
      refreshBrowse: vi.fn(async () => {}),
    });

    const onTabChange = vi.fn();
    await act(async () => {
      root.render(
        <ZoteroDialog
          open={true}
          activeTab="cite"
          onTabChange={onTabChange}
          onOpenChange={vi.fn()}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "No papers match this scope.",
      );
    });

    const selectAll = document.querySelector<HTMLButtonElement>(
      '[data-zotero-card="papers"] button[role="checkbox"]',
    );
    expect(selectAll?.disabled).toBe(true);
    expect(selectAll?.textContent).toContain("0 / 0 selected");

    // Updating project scope immediately triggers a fresh search
    await act(async () => {
      useZoteroStore.setState({
        projectConfig: makeConfig({
          enabled: true,
          scope: { mode: "all", libraries: [], collections: [], tags: [] },
        }),
      });
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Attention Is All You Need");
    });

    // Preview Item B before Item A's slow detail request resolves.
    const previewB = document.body.querySelector<HTMLElement>(
      '[data-zotero-item-id="group:9:ITEM_B"] [data-zotero-preview-zone]',
    );
    expect(previewB).not.toBeNull();
    await act(async () => {
      previewB?.click();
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

  it.each([
    "disabled",
    "sessions",
  ])("releases the Zotero resize handle on %s", async (reason) => {
    vi.mocked(invoke).mockResolvedValue([]);
    await act(async () =>
      root.render(<Sidebar disableInteractiveIntegrations />),
    );
    const section = container.querySelector<HTMLElement>(
      '[data-sidebar-section="zotero"]',
    )!;
    await act(async () =>
      section
        .querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!
        .click(),
    );
    const handle = section.querySelector<HTMLElement>(".cursor-row-resize")!;
    handle.setPointerCapture = vi.fn();
    handle.hasPointerCapture = () => true;
    handle.releasePointerCapture = vi.fn();
    const remove = vi.spyOn(window, "removeEventListener");
    const { cursor, userSelect } = document.body.style;
    try {
      act(() => {
        handle.dispatchEvent(
          Object.assign(
            new MouseEvent("pointerdown", { bubbles: true, clientY: 200 }),
            { pointerId: 7 },
          ),
        );
      });
      expect(handle.setPointerCapture).toHaveBeenCalledWith(7);
      expect(document.body.style.cursor).toBe("row-resize");
      expect(section.style.transitionDuration).toBe("0ms");
      act(() => {
        window.dispatchEvent(
          Object.assign(new MouseEvent("pointermove", { clientY: 180 }), {
            pointerId: 7,
          }),
        );
      });
      expect(section.style.height).toBe("192px");
      if (reason === "disabled") {
        await act(async () =>
          useZoteroStore.setState({
            status: { ...CONNECTED_STATUS, extensionEnabled: false },
          }),
        );
        expect(section.isConnected).toBe(false);
      } else {
        await act(async () =>
          root.render(
            <Sidebar
              sessionPanel={<div />}
              contentMode="sessions"
              disableInteractiveIntegrations
            />,
          ),
        );
        expect(section.hasAttribute("inert")).toBe(true);
        expect(section.style.height).toBe("0px");
      }
      expect(handle.releasePointerCapture).toHaveBeenCalledWith(7);
      for (const name of ["pointermove", "pointerup", "pointercancel"]) {
        expect(remove).toHaveBeenCalledWith(name, expect.any(Function));
      }
      expect(document.body.style.cursor).toBe(cursor);
      expect(document.body.style.userSelect).toBe(userSelect);
      expect(
        container.querySelector<HTMLElement>('[data-sidebar-section="files"]')
          ?.style.transitionDuration,
      ).toBe("180ms");
    } finally {
      remove.mockRestore();
    }
  });

  it("closes Zotero, hides its section and ignores quick cite while the extension is off", async () => {
    useZoteroStore.setState({
      status: CONNECTED_STATUS,
      projectConfig: makeConfig({ enabled: true }),
      refreshBrowse: vi.fn(async () => {}),
      searchItems: vi.fn(async () => ({
        items: [],
        totalResults: 0,
        effectiveScope: "project" as const,
      })),
    });
    await act(async () => {
      root.render(<Sidebar disableInteractiveIntegrations />);
    });
    const toggle = (name: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-sidebar-toggle="${name}"]`,
      );
    for (const name of ["zotero", "outline", "files"]) {
      await act(async () => toggle(name)?.click());
    }
    expect(toggle("files")?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle("outline")?.getAttribute("aria-expanded")).toBe("false");
    const quickCite = async () => {
      expect(runExtensionAction("zotero-quick-cite")).toBe(true);
    };
    const section = () =>
      container.querySelector('[data-sidebar-section="zotero"]');
    const dialog = () => document.body.querySelector('[role="dialog"]');
    await act(quickCite);
    expect(dialog()).not.toBeNull();
    await act(async () => {
      useZoteroStore.setState({
        status: {
          ...CONNECTED_STATUS,
          extensionEnabled: false,
          connected: false,
          activeTransport: "none",
          localStatus: "not_running",
          localAvailable: false,
          bbtAvailable: false,
        },
      });
    });
    expect(section()).toBeNull();
    expect(toggle("files")?.getAttribute("aria-expanded")).toBe("true");
    expect(dialog()).toBeNull();
    expect(runExtensionAction("zotero-quick-cite")).toBe(false);
    expect(dialog()).toBeNull();
    await act(async () => {
      useZoteroStore.setState({ status: CONNECTED_STATUS });
    });
    expect(section()).not.toBeNull();
    await act(quickCite);
    expect(dialog()).not.toBeNull();
  });

  it("clears the sidebar API key dialog when the extension is removed", async () => {
    const offline: ZoteroStatus = {
      ...CONNECTED_STATUS,
      connected: false,
      activeTransport: "none",
      localAvailable: false,
      localStatus: "not_running",
      bbtAvailable: false,
    };
    useZoteroStore.setState({
      status: offline,
      projectConfig: makeConfig({ enabled: true }),
    });
    await act(async () =>
      root.render(<Sidebar disableInteractiveIntegrations />),
    );
    await act(async () => {
      expect(runExtensionAction("zotero-quick-cite")).toBe(true);
    });
    const keyButton = Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Web API key",
    );
    await act(async () => keyButton!.click());
    expect(
      document.body.querySelector('input[aria-label="Zotero API Key"]'),
    ).not.toBeNull();
    await act(async () =>
      useZoteroStore.setState({
        status: { ...offline, extensionEnabled: false },
      }),
    );
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => useZoteroStore.setState({ status: offline }));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the file tree stable during dirty edits and uses the latest text when the baseline arrives", async () => {
    let finish!: (text: string) => void;
    const read = vi
      .spyOn(projectFiles, "readTexFileContent")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue("saved");
    const build = vi.spyOn(sidebarFiles, "buildFileTree");
    const renders = vi.fn();
    const edit = (content: string, isDirty = true) =>
      useDocumentStore.setState({
        files: [{ ...makeFile("main.tex", content), isDirty }],
      });
    try {
      edit("initial");
      await act(async () =>
        root.render(
          <Profiler id="tree" onRender={renders}>
            <EditableSidebarFiles disableInteractiveIntegrations />
          </Profiler>,
        ),
      );
      act(() => edit("saved\nsecond"));
      await act(async () => finish("saved"));
      expect(container.textContent).toContain("+1");
      build.mockClear();
      renders.mockClear();
      act(() => edit("saved\nedited"));
      expect(renders).not.toHaveBeenCalled();
      act(() => edit("saved\nedited\nthird"));
      expect(container.textContent).toContain("+2");
      expect(read).toHaveBeenCalledTimes(1);
      expect(build).not.toHaveBeenCalled();
      act(() => edit("saved", false));
      expect(container.textContent).not.toContain("+2");
      await act(async () => edit("changed"));
      expect(read).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain("+1−1");
    } finally {
      build.mockRestore();
      read.mockRestore();
    }
  });

  it("wires Sidebar 4-row Zotero section, Manage button, and Cmd+Shift+K to Settings and the unified 2-tab ZoteroDialog", async () => {
    const setProjectEnabled = vi.fn(async (enabled: boolean) => {
      useZoteroStore.setState((state) => ({
        projectConfig: state.projectConfig
          ? { ...state.projectConfig, enabled }
          : makeConfig({ enabled }),
      }));
    });
    useSettingsStore.setState({ displayComments: true });
    useZoteroStore.setState({
      projectConfig: makeConfig({ enabled: false }),
      setProjectEnabled,
      refreshBrowse: vi.fn(async () => {}),
      searchItems: vi.fn(async () => ({
        items: [ITEM_A],
        totalResults: 1,
        effectiveScope: "project" as const,
      })),
      getItemDetails: vi.fn(async () => [DETAIL_A]),
    });

    await act(async () => {
      root.render(<Sidebar disableInteractiveIntegrations />);
    });

    const zoteroSection = container.querySelector(
      '[data-sidebar-section="zotero"]',
    );
    const commentsSection = container.querySelector(
      '[data-sidebar-section="comment-visibility"]',
    );
    expect(zoteroSection).not.toBeNull();
    expect(commentsSection).not.toBeNull();
    expect(commentsSection?.nextElementSibling).toBe(zoteroSection);
    expect(
      commentsSection?.previousElementSibling?.getAttribute(
        "data-sidebar-section",
      ),
    ).toBe("system-prompts");

    const zoteroHeader = zoteroSection?.querySelector("[data-sidebar-header]");
    const commentsHeader = commentsSection?.querySelector(
      "[data-sidebar-header]",
    );
    expect(
      zoteroHeader
        ?.querySelector("[data-sidebar-indicator]")
        ?.getAttribute("data-sidebar-indicator"),
    ).toBe("inactive");
    expect(
      commentsHeader
        ?.querySelector("[data-sidebar-indicator]")
        ?.getAttribute("data-sidebar-indicator"),
    ).toBe("active");

    // Zotero header must NOT contain a switch OR a gear settings menu button
    expect(zoteroHeader?.querySelector('button[role="switch"]')).toBeNull();
    expect(
      zoteroHeader?.querySelector('button[aria-label="Zotero settings"]'),
    ).toBeNull();

    // Expand Zotero while OFF -> keeps all 4 rows visible with Scope & Cite disabled
    const headerToggle = zoteroSection?.querySelector(
      '[data-sidebar-toggle="zotero"]',
    ) as HTMLButtonElement | null;
    expect(headerToggle?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      headerToggle?.click();
    });
    expect(headerToggle?.getAttribute("aria-expanded")).toBe("true");

    const enableSwitch = zoteroSection?.querySelector(
      '[data-sidebar-body] button[role="switch"]',
    ) as HTMLButtonElement | null;
    expect(enableSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(
      zoteroSection?.querySelectorAll("[data-sidebar-body] [data-sidebar-row]")
        .length,
    ).toBe(4);
    expect(
      (
        zoteroSection?.querySelector(
          'button[aria-label^="Zotero scope:"]',
        ) as HTMLButtonElement | null
      )?.disabled,
    ).toBe(true);

    // Clicking Manage in Row 4 opens Settings -> Zotero directly
    const manageBtn = Array.from(
      zoteroSection?.querySelectorAll("button") ?? [],
    ).find((btn) => btn.textContent?.trim() === "Manage");
    expect(manageBtn).toBeDefined();
    await act(async () => {
      manageBtn?.click();
    });
    expect(invoke).toHaveBeenCalledWith("open_settings_window", {
      section: "zotero",
    });

    // Toggle Zotero ON inside body -> indicator turns active, all 4 rows stay visible and enabled
    await act(async () => {
      enableSwitch?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(true);
    expect(
      zoteroHeader
        ?.querySelector("[data-sidebar-indicator]")
        ?.getAttribute("data-sidebar-indicator"),
    ).toBe("active");
    expect(
      zoteroSection?.querySelectorAll("[data-sidebar-body] [data-sidebar-row]")
        .length,
    ).toBe(4);

    // Clicking Scope row opens ZoteroDialog focused on Scope tab with live Matching papers
    const scopeRow = zoteroSection?.querySelector(
      'button[aria-label^="Zotero scope:"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      scopeRow?.click();
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(
      document.body
        .querySelector('[role="dialog"] [data-slot="dialog-title"]')
        ?.textContent?.trim(),
    ).toBe("Project scope");
    const openScopeButtons = Array.from(
      document.body.querySelectorAll(
        '[role="dialog"] [data-slot="button-group"][aria-label="Zotero views"] button',
      ),
    );
    expect(openScopeButtons.map((b) => b.textContent?.trim())).toEqual([
      "Scope",
      "Cite",
    ]);
    expect(openScopeButtons[0]?.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => {
      expect(
        document.body.querySelector('[data-zotero-card="papers"]')?.textContent,
      ).toContain("Attention Is All You Need");
    });

    // Inspect the closing render before Radix removes the dialog from the DOM.
    const scopeTrack = document.body.querySelector<HTMLElement>(
      "[data-zotero-stage-track]",
    );
    const scopeDialog = scopeTrack?.closest('[role="dialog"]');
    expect(scopeDialog?.getAttribute("data-state")).toBe("open");
    // Close dialog via native DialogIconHeader Close button
    const closeBtn = document.body.querySelector(
      'button[aria-label="Close"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      closeBtn?.click();
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    expect(scopeDialog?.getAttribute("data-state")).toBe("closed");
    expect(scopeTrack?.dataset.activeTab).toBe("scope");

    // Clicking Cite & browse opens the SAME ZoteroDialog focused on Cite tab
    const citeRow = zoteroSection?.querySelector(
      'button[aria-label="Cite and browse Zotero"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      citeRow?.click();
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(
      document.body
        .querySelector('[role="dialog"] [data-slot="dialog-title"]')
        ?.textContent?.trim(),
    ).toBe("Cite references");
    const openCiteButtons = Array.from(
      document.body.querySelectorAll(
        '[role="dialog"] [data-slot="button-group"][aria-label="Zotero views"] button',
      ),
    );
    expect(openCiteButtons[1]?.getAttribute("aria-pressed")).toBe("true");

    // Close and trigger Cmd+Shift+K -> opens Cite tab
    await act(async () => {
      (
        document.body.querySelector(
          'button[aria-label="Close"]',
        ) as HTMLButtonElement | null
      )?.click();
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    await act(async () => {
      expect(runExtensionAction("zotero-quick-cite")).toBe(true);
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const openShortcutButtons = Array.from(
      document.body.querySelectorAll(
        '[role="dialog"] [data-slot="button-group"][aria-label="Zotero views"] button',
      ),
    );
    expect(openShortcutButtons[1]?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      (
        document.body.querySelector(
          'button[aria-label="Close"]',
        ) as HTMLButtonElement | null
      )?.click();
    });

    // Disconnected while ON -> indicator turns warning
    await act(async () => {
      useZoteroStore.setState({
        status: {
          ...CONNECTED_STATUS,
          connected: false,
          activeTransport: "none",
          localAvailable: false,
          localStatus: "not_running",
        },
      });
    });
    expect(
      zoteroHeader
        ?.querySelector("[data-sidebar-indicator]")
        ?.getAttribute("data-sidebar-indicator"),
    ).toBe("warning");

    // Toggle Zotero OFF inside body -> stays expanded, keeps all 4 rows visible (grays out Scope & Cite), indicator turns inactive
    await act(async () => {
      enableSwitch?.click();
    });
    expect(setProjectEnabled).toHaveBeenCalledWith(false);
    expect(
      zoteroHeader
        ?.querySelector("[data-sidebar-indicator]")
        ?.getAttribute("data-sidebar-indicator"),
    ).toBe("inactive");
    expect(
      zoteroSection?.querySelectorAll("[data-sidebar-body] [data-sidebar-row]")
        .length,
    ).toBe(4);
    expect(
      (
        zoteroSection?.querySelector(
          'button[aria-label="Cite and browse Zotero"]',
        ) as HTMLButtonElement | null
      )?.disabled,
    ).toBe(true);
  });

  it("refreshes browse metadata after Retry reconnects in ZoteroPanel and ZoteroDialog", async () => {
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
        <ZoteroPanel onOpenDialog={vi.fn()} onOpenSettings={vi.fn()} />,
      );
    });

    const panelRetry = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Retry Zotero connection"]',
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

    // Verify ZoteroDialog Retry also calls refreshBrowse after reconnecting
    refreshStatus.mockClear();
    refreshBrowse.mockClear();
    await act(async () => {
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

      root.render(
        <ZoteroDialog
          open={true}
          activeTab="cite"
          onTabChange={vi.fn()}
          onOpenChange={vi.fn()}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });

    // Disconnected dialog renders standard "Zotero" title without ButtonGroup/Refresh, with size="sm" recovery buttons
    expect(
      document.body
        .querySelector('[data-slot="dialog-title"]')
        ?.textContent?.trim(),
    ).toBe("Zotero");
    expect(
      document.body.querySelector(
        '[data-slot="button-group"][aria-label="Zotero views"]',
      ),
    ).toBeNull();
    expect(
      document.body.querySelector('button[aria-label="Refresh from Zotero"]'),
    ).toBeNull();

    const dialogRetry = Array.from(
      document.body.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Retry");
    expect(dialogRetry).toBeDefined();
    expect(dialogRetry?.getAttribute("data-size")).toBe("sm");

    const dialogWebKey = Array.from(
      document.body.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.trim() === "Web API key");
    expect(dialogWebKey).toBeDefined();
    expect(dialogWebKey?.getAttribute("data-size")).toBe("sm");

    expect(document.body.textContent).toContain("Is Zotero open?");
    for (const [patch, title] of [
      [{ localPort: 1234 }, "Is Zotero open?"],
      [{ localStatus: "local_api_disabled" }, "Local API disabled"],
      [{ localEnabled: false }, "Zotero connectors disabled"],
      [{ localStatus: "available" }, "Could not reach Zotero"],
    ] as const) {
      act(() =>
        useZoteroStore.setState({
          status: { ...disconnectedStatus, webEnabled: false, ...patch },
        }),
      );
      expect(document.body.textContent).toContain(title);
      expect(document.body.textContent).not.toContain("Web API");
      if ("localPort" in patch)
        expect(document.body.textContent).toContain("port 1234");
    }
    act(() =>
      useZoteroStore.setState({
        status: { ...disconnectedStatus, localEnabled: false },
      }),
    );
    expect(document.body.textContent).toContain("Web API key required");
    act(() => {
      useZoteroStore.setState({ status: null });
      useZoteroStore.setState({ isLoadingStatus: true });
    });
    expect(document.body.textContent).toContain("Checking…");
    expect(document.body.textContent).not.toContain("Web API key");
    act(() =>
      useZoteroStore.setState({
        status: disconnectedStatus,
        isLoadingStatus: false,
      }),
    );

    await act(async () => {
      dialogRetry?.click();
    });
    expect(refreshStatus).toHaveBeenCalledTimes(1);
    expect(refreshBrowse).toHaveBeenCalledTimes(1);
    expect(
      document.body
        .querySelector('[data-slot="dialog-title"]')
        ?.textContent?.trim(),
    ).toBe("Cite references");
  });

  it("retains the target .bib filename during the closing fade without scanning edits", async () => {
    const searchItems = vi.fn(async () => ({
      items: [ITEM_A],
      totalResults: 1,
      hasMore: false,
      effectiveScope: "project" as const,
    }));
    useZoteroStore.setState({ searchItems });
    await act(async () => {
      root.render(
        <ZoteroDialog
          open={true}
          activeTab="cite"
          onTabChange={vi.fn()}
          onOpenChange={vi.fn()}
          onOpenApiKeyDialog={vi.fn()}
        />,
      );
    });
    const dialog = document.body.querySelector<HTMLElement>(
      '[data-slot="dialog-content"]',
    )!;
    const origGetComputedStyle = window.getComputedStyle;
    const styleSpy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((el, pseudo) => {
        const computed = origGetComputedStyle(el, pseudo);
        if (el === dialog) {
          return new Proxy(computed, {
            get(target, prop) {
              if (prop === "animationName") return "dialog-fade-out";
              return Reflect.get(target, prop, target);
            },
          });
        }
        return computed;
      });
    const resolveSpy = vi.spyOn(bibliography, "resolveTargetBibPath");
    try {
      await act(async () => {
        root.render(
          <ZoteroDialog
            open={false}
            activeTab="cite"
            onTabChange={vi.fn()}
            onOpenChange={vi.fn()}
            onOpenApiKeyDialog={vi.fn()}
          />,
        );
      });
      expect(
        document.body.querySelector(
          'button[aria-label="Bibliography options (references.bib)"]',
        ),
      ).not.toBeNull();
      act(() =>
        useDocumentStore.setState({
          files: [
            makeFile("main.tex", "edited while closing"),
            makeFile("references.bib"),
          ],
        }),
      );
      expect(resolveSpy).not.toHaveBeenCalled();
    } finally {
      styleSpy.mockRestore();
      resolveSpy.mockRestore();
    }
  });
});
