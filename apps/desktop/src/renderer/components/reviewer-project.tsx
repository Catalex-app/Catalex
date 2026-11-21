import { findCurrentPdfOutlineLine } from "@/lib/mupdf/pdf-outline";
import { SidebarOutline } from "./workspace/sidebar-outline";
import { getOrOpenDocument } from "@/lib/mupdf/pdf-doc-cache";
import { getMupdfClient } from "@/lib/mupdf/mupdf-client";
import type { PdfOutlineItem } from "@/lib/mupdf/types";
import {
  COMPOSER_TRANSFER_TARGET_ENTER_MS,
  runWorkspaceChatTransfer,
  type ComposerTransferPhase,
} from "./workspace/workspace-chat-transfer";
import {
  getWorkspaceViewOptions,
  WorkspaceChatTitle,
  WorkspaceContentSwitch,
  WorkspaceFileSwitcher,
  useWorkspaceFileGroups,
  WorkspaceHeaderColumns,
  WorkspacePanelGroup,
  WorkspaceTitlebar,
} from "./workspace/workspace-shell";
import {
  layoutWorkspaceColumns,
  getSplitMinSize,
  WORKSPACE_SPLIT_HANDLE_WIDTH,
  resolveFileWorkspacePanes,
  resolveWorkspacePanes,
  type WorkspaceContentMode,
  type WorkspaceViewMode,
} from "./workspace/workspace-layout-state";
import {
  lastCommunicationProvider,
  useAgentChatStore,
} from "@/stores/agent-chat-store";
import { ChatWorkspacePane } from "./agent-chat/chat-workspace-pane";
import { AssistantModeSwitch } from "./workspace/assistant-mode-switch";
import { useAgentEvents } from "@/hooks/use-agent-events";
import { SessionListPanel } from "./agent-chat/session-list-panel";
import {
  AgentChatDrawer,
  ChatDisplayControl,
  type ChatDisplayMode,
  type ChatDrawerController,
} from "./agent-chat/agent-chat-drawer";
import { LatexEditor } from "./workspace/editor/latex-editor";
import { EditorToolbar } from "./workspace/editor/editor-toolbar";
import { MarkdownPreview } from "./workspace/preview/markdown-preview";
import { CsvTable } from "./workspace/preview/csv-table";
import { isMarkdownPath } from "@/lib/markdown";
import {
  getCommentDraft,
  setCommentDraft,
} from "@/components/workspace/editor/comment-draft-history";
import { createStore } from "zustand";
import { browserHarness } from "@/lib/desktop/bridge";
import { openReviewerPanelWindow } from "@/lib/panel-windows";
import type {
  ReviewerPanelKind,
  ReviewerPanelSnapshot,
} from "@/lib/panel-window-runtime";
import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ListIcon, PanelRightIcon } from "lucide-react";
import { Panel, type ImperativePanelGroupHandle } from "react-resizable-panels";
import {
  useWorkspaceLayoutAnimation,
  useWorkspacePdfLayoutTargets,
} from "@/components/workspace/use-workspace-layout-animation";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import { openPdfSource, type PdfSource } from "@/lib/mupdf/pdf-source";
import {
  selectReviewMainPdf,
  type ReviewerProject,
} from "@/lib/reviewer-project";
import { useDocumentStore } from "@/stores/document-store";
import { createFileListSelector } from "@/lib/file-selectors";
import { useTrafficLightInset } from "@/hooks/use-traffic-light-inset";
import { useWorkspaceTheme } from "@/hooks/use-workspace-theme";
import { flushReviewerWorkflowWrites } from "@/lib/reviewer-workflow";
import { useReviewerWorkflow } from "@/hooks/use-reviewer-workflow";
import { useReviewerAnnotations } from "@/components/reviewer-annotations";
import {
  ReviewerWorkflowNavigation,
  ReviewerWorkflowPanel,
} from "@/components/reviewer-workflow";
import { PdfPreview } from "@/components/workspace/preview/pdf-preview";
import { ProjectSidebarPanel } from "@/components/workspace/project-sidebar-panel";
import {
  WorkspacePanel,
  WorkspacePanelResizeHandle,
} from "@/components/workspace/workspace-panel";
import {
  SidebarUtilityControls,
  useBottomSectionResize,
} from "@/components/workspace/sidebar";
import { SidebarFiles } from "@/components/workspace/sidebar-files";
import {
  SidebarSectionFrame,
  allocateSidebarSectionHeights,
  sidebarSectionBaseHeight,
  useSidebarStackHeight,
  SidebarSectionBody,
  SidebarSectionHeader,
} from "@/components/workspace/sidebar-layout";
import {
  ProjectHomeButton,
  TrafficLightSafeHeader,
} from "@/components/window-titlebar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Hint } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const reviewerWorkspaceModes = [
  { id: "guided", label: "Guided" },
  { id: "freeform", label: "Freeform" },
] as const;

type ReviewerWorkspaceMode = (typeof reviewerWorkspaceModes)[number]["id"];
type ReviewerPane = WorkspaceContentMode | "review" | "chat";
type ReviewerHeaderLayout = [reviewWidth: number, chatWidth: number];

function reviewerHeaderLayout(layout: number[]): ReviewerHeaderLayout {
  return [layout[2], layout[3]];
}

interface ReviewerContext {
  projectRoot: string;
  project: ReviewerProject;
}

export function ReviewerProjectScreen({
  reviewNavigation,
  discussion,
}: {
  reviewNavigation?: ReactNode;
  discussion?: ReactNode;
} = {}) {
  useAgentEvents();
  const [workspaceMode, setWorkspaceMode] =
    useState<ReviewerWorkspaceMode>("guided");
  const freeform = workspaceMode === "freeform";
  const [chatPreference, setChatPreference] = useState<ChatDisplayMode>("mini");
  const [drawerMode, setDrawerMode] = useState<"mini" | "half">("mini");
  const chatDisplayMode = freeform ? chatPreference : drawerMode;
  const [drawerHeight, setDrawerHeight] = useState<number>();
  const [drawerView, setDrawerView] = useState<WorkspaceViewMode>("split");
  const [workspaceFileViews, setWorkspaceFileViews] = useState<
    Record<string, WorkspaceContentMode>
  >({});
  const [context, setContext] = useState<ReviewerContext | null>(null);
  const [selection, setSelection] = useState("");
  const [loadedPdf, setLoadedPdf] = useState<{
    file: string;
    source: PdfSource;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pdfRefresh, setPdfRefresh] = useState(0);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [outlineCollapsed, setOutlineCollapsed] = useState(false);
  const [outlineState, setOutlineState] = useState<{
    source: PdfSource;
    items: PdfOutlineItem[];
    error?: string;
  } | null>(null);
  const outlinePosition = useRef({ page: 1, pdfY: 0 });
  const [currentOutlineLine, setCurrentOutlineLine] = useState<number | null>(
    null,
  );
  const [outlineNavigation, setOutlineNavigation] = useState<{
    source: PdfSource;
    id: number;
    page: number;
    y?: number;
  }>();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const panels = useRef<ImperativePanelGroupHandle>(null);
  const splitRatio = useRef(55);
  const paperSurface = useRef<HTMLDivElement>(null);
  const editorSurface = useRef<HTMLDivElement>(null);
  const reviewSurface = useRef<HTMLDivElement>(null);
  const chatSurface = useRef<HTMLDivElement>(null);
  const appliedLayout = useRef<number[] | null>(null);
  const closingChat = useRef(false);
  const animatedPanels = useMemo(
    () => [
      { index: 0, ref: paperSurface },
      { index: 1, ref: editorSurface },
      { index: 2, ref: reviewSurface },
      { index: 3, ref: chatSurface },
    ],
    [],
  );
  const {
    targets: pdfLayoutTargets,
    measureWidth: panelWidth,
    start: startPdfMotion,
    frame: updatePdfMotion,
  } = useWorkspacePdfLayoutTargets({
    editor: { index: 1, ref: editorSurface },
    pdf: { index: 0, ref: paperSurface },
  });
  const workspaceBody = useRef<HTMLDivElement>(null);
  const headerColumns = useRef<HTMLDivElement>(null);
  const [headerSize, setHeaderSize] = useState({ body: 0, row: 0 });
  const [headerLayout, setHeaderLayout] = useState<ReviewerHeaderLayout>([
    0, 0,
  ]);
  const headerLayoutRef = useRef(headerLayout);
  headerLayoutRef.current = headerLayout;
  const headerMotion = useRef<{
    from: ReviewerHeaderLayout;
    to: ReviewerHeaderLayout;
  } | null>(null);
  const [drawerBounds, setDrawerBounds] = useState<{
    left: number;
    width: number;
  }>();
  const drawerBoundsRef = useRef(drawerBounds);
  drawerBoundsRef.current = drawerBounds;
  const drawerMotion = useRef<{
    from: NonNullable<typeof drawerBounds>;
    targetPercent: number;
  } | null>(null);
  const onAnimationStart = useCallback(
    (from: number[], to: number[]) => {
      startPdfMotion(from, to);
      closingChat.current = from[3] > 0 && to[3] === 0;
      const fromHeader = headerLayoutRef.current;
      const toHeader = reviewerHeaderLayout(to);
      if (fromHeader[0] !== toHeader[0] || fromHeader[1] !== toHeader[1])
        headerMotion.current = { from: fromHeader, to: toHeader };
      const fromDrawer = drawerBoundsRef.current;
      const nextAnchor = to.map((size) => size > 0.01).lastIndexOf(true);
      // A different rightmost pane inherits the drawer's rendered position.
      if (
        fromDrawer &&
        from[3] <= 0.01 &&
        to[3] === 0 &&
        nextAnchor !== from.map((size) => size > 0.01).lastIndexOf(true)
      ) {
        drawerMotion.current = {
          from: fromDrawer,
          targetPercent: to[nextAnchor],
        };
      }
    },
    [startPdfMotion],
  );
  const onAnimationFrame = useCallback(
    (layout: number[], progress: number) => {
      const width = panelWidth();
      const eased = 1 - (1 - progress) ** 3;
      const header = headerMotion.current;
      if (header) {
        const [review, chat] = header.from;
        setHeaderLayout([
          review + (header.to[0] - review) * eased,
          chat + (header.to[1] - chat) * eased,
        ]);
      }
      const motion = drawerMotion.current;
      if (motion && workspaceBody.current) {
        const targetWidth = (width * motion.targetPercent) / 100;
        const targetLeft = workspaceBody.current.clientWidth - targetWidth;
        setDrawerBounds({
          width: motion.from.width + (targetWidth - motion.from.width) * eased,
          left: motion.from.left + (targetLeft - motion.from.left) * eased,
        });
      }
      updatePdfMotion(layout, width);
    },
    [panelWidth, updatePdfMotion],
  );
  const stopLayoutMotion = useCallback(() => {
    drawerMotion.current = null;
    headerMotion.current = null;
    closingChat.current = false;
  }, []);
  const completeLayoutMotion = useCallback((layout: number[]) => {
    setHeaderLayout(reviewerHeaderLayout(layout));
  }, []);
  const layoutMotion = useWorkspaceLayoutAnimation({
    groupRef: panels,
    panels: animatedPanels,
    onStart: onAnimationStart,
    onFrame: onAnimationFrame,
    onStop: stopLayoutMotion,
    onComplete: completeLayoutMotion,
  });
  const trafficLightInset = useTrafficLightInset();
  const sidebarStack = useSidebarStackHeight();
  const [resizing, setResizing] = useState(false);
  const guidedFilesSize = useBottomSectionResize(160, undefined, setResizing);
  const freeformFilesSize = useBottomSectionResize(220, undefined, setResizing);
  const outlineSize = useBottomSectionResize(180, undefined, setResizing);
  const [sessionsCollapsed, setSessionsCollapsed] = useState(false);
  const files = useDocumentStore(useMemo(createFileListSelector, []));
  const fileGroups = useWorkspaceFileGroups(files);
  const documentFileId = useDocumentStore((state) => state.activeFileId);
  const viewing =
    files.find((file) => file.id === documentFileId)?.relativePath ?? "";
  const pdf = loadedPdf?.file === viewing ? loadedPdf.source : null;
  const pdfOutline = useMemo(
    () => (outlineState?.source === pdf ? outlineState.items : []),
    [outlineState, pdf],
  );
  const outlineItems = useMemo(
    () =>
      pdfOutline.map((item, index) => ({
        title: item.title,
        level: item.level,
        line: index + 1,
        number: item.page === null ? "" : String(item.page),
        disabled: item.page === null,
      })),
    [pdfOutline],
  );
  // Source identity prevents a late bookmark load or navigation from crossing files/revisions.
  useEffect(() => {
    let cancelled = false;
    outlinePosition.current = { page: 1, pdfY: 0 };
    setCurrentOutlineLine(null);
    setOutlineState(null);
    if (pdf)
      void getOrOpenDocument(pdf)
        .then(({ docId }) => getMupdfClient().getOutline(docId))
        .then((items) => {
          if (!cancelled) setOutlineState({ source: pdf, items });
        })
        .catch(() => {
          if (!cancelled)
            setOutlineState({
              source: pdf,
              items: [],
              error: "Could not load outline",
            });
        });
    return () => {
      cancelled = true;
    };
  }, [pdf]);
  const handleOutlinePosition = useCallback(
    (position: { page: number; pdfY: number }) => {
      outlinePosition.current = position;
      // Only crossing a bookmark rerenders the workspace, rather than every scroll frame.
      setCurrentOutlineLine(findCurrentPdfOutlineLine(pdfOutline, position));
    },
    [pdfOutline],
  );
  useEffect(() => {
    handleOutlinePosition(outlinePosition.current);
  }, [handleOutlinePosition]);
  const viewFile = useCallback(
    (path: string) => {
      const file = files.find((item) => item.relativePath === path);
      if (file) useDocumentStore.getState().setActiveFile(file.id);
    },
    [files],
  );

  const workflow = useReviewerWorkflow(
    context?.projectRoot,
    context?.project.review.mainPdf,
  );
  const annotations = useReviewerAnnotations({
    reviewId: context?.project.review.id,
    projectRoot: context?.projectRoot,
    mainPdf: context?.project.review.mainPdf,
    filePath: viewing,
    source: pdf,
    workflowRevision: workflow.workflow?.revision,
    onViewFile: viewFile,
    onAttach:
      workflow.point && !workflow.running && !workflow.acting
        ? (id) => workflow.attachEvidence(workflow.point!.id, [id])
        : undefined,
  });
  const [panelState] = useState(() =>
    createStore<ReviewerPanelSnapshot | null>(() => null),
  );
  const [expandedPanel, setExpandedPanel] = useState<
    ReviewerPanelKind | "editor" | "preview" | null
  >(null);
  const reviewId = context?.project.review.id;
  useLayoutEffect(() => {
    if (reviewId)
      panelState.setState(
        {
          paper: pdf
            ? {
                source: pdf,
                filePath: viewing,
                annotations: annotations.pdfAnnotations,
              }
            : null,
          workflow,
          flush: flushReviewerWorkflowWrites,
          commentDrafts: { getCommentDraft, setCommentDraft },
          evidence: annotations.evidence,
          showEvidence: annotations.showEvidence,
        },
        true,
      );
  });
  useLayoutEffect(
    () => () => panelState.setState(null, true),
    [panelState, reviewId],
  );
  const expandPanel = (
    kind: NonNullable<typeof expandedPanel>,
    label: string,
  ) => ({
    label,
    expanded: expandedPanel === kind,
    onExpandedChange: (expanded: boolean) =>
      setExpandedPanel(expanded ? kind : null),
    disabled: layoutMotion.isAnimating,
  });
  const panelExpansion = (kind: ReviewerPanelKind, label: string) => ({
    ...expandPanel(kind, label),
    onPopOut:
      context &&
      reviewId &&
      (window.catalex || (import.meta.env.DEV && browserHarness()))
        ? () => {
            openReviewerPanelWindow(
              kind,
              context.projectRoot,
              reviewId,
              panelState,
            );
            setExpandedPanel(null);
          }
        : undefined,
  });
  const changeChatDisplay = (mode: ChatDisplayMode, height?: number) => {
    const preference = !freeform && chatPreference === "full" ? "full" : mode;
    setChatPreference(preference);
    if (mode !== "full") setDrawerMode(mode);
    if (height !== undefined) setDrawerHeight(height);
  };
  const projectId = context?.project.id;
  useEffect(() => {
    if (!projectId) return;
    localStorage.setItem(
      `catalex-reviewer-chat-layout:${projectId}`,
      JSON.stringify({
        mode: chatPreference,
        height: drawerHeight,
        drawerMode,
      }),
    );
  }, [projectId, chatPreference, drawerHeight, drawerMode]);
  const [transferPhase, setTransferPhase] =
    useState<ComposerTransferPhase>("idle");
  const [hidePanelComposer, setHidePanelComposer] = useState(false);
  const transferTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const transferId = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const timer of transferTimers.current) clearTimeout(timer);
    };
  }, []);
  const fullChat = chatDisplayMode === "full";
  const renderWorkspaceChat =
    fullChat || closingChat.current || !!appliedLayout.current?.[3];
  const singleFileWorkspace = !freeform || fullChat;
  // Like Author, update the sidebar when the composer starts its handoff.
  const sidebarSessionsActive =
    freeform &&
    (transferPhase === "drawer_exit" ||
      (fullChat && transferPhase !== "panel_exit"));
  const sessionsOpen = sidebarSessionsActive && !sessionsCollapsed;
  // Files reopens if leaving Full chat would otherwise close every section.
  const sidebarFilesCollapsed =
    filesCollapsed && (!freeform || sessionsOpen || !outlineCollapsed);
  // Like Author, the first open section fills the stack and the last open
  // section cannot collapse. Guided always keeps Review open.
  const primarySidebarSection = !freeform
    ? "review"
    : sessionsOpen
      ? "sessions"
      : !sidebarFilesCollapsed
        ? "files"
        : "outline";
  const openSidebarSections =
    (freeform ? 0 : 1) +
    (sessionsOpen ? 1 : 0) +
    (sidebarFilesCollapsed ? 0 : 1) +
    (outlineCollapsed ? 0 : 1);
  const canCollapseSidebarSection = (collapsed: boolean) =>
    collapsed || openSidebarSections > 1;
  const filesSize = freeform ? freeformFilesSize : guidedFilesSize;
  const activeChatTitle = useAgentChatStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.title ||
      "New Chat",
  );
  const activeChatProvider = useAgentChatStore((state) =>
    lastCommunicationProvider(
      state.tabs.find((tab) => tab.id === state.activeTabId),
    ),
  );
  const sectionHeights = allocateSidebarSectionHeights(
    sidebarStack.height,
    primarySidebarSection,
    {
      review: freeform ? 0 : 220,
      sessions: sidebarSessionsActive
        ? sidebarSectionBaseHeight(sessionsCollapsed, true)
        : 0,
      outline: sidebarSectionBaseHeight(
        outlineCollapsed,
        primarySidebarSection === "outline",
        outlineSize.height,
      ),
      files: sidebarSectionBaseHeight(
        sidebarFilesCollapsed,
        primarySidebarSection === "files",
        filesSize.height,
      ),
    },
  );
  useLayoutEffect(() => {
    const body = workspaceBody.current;
    const row = headerColumns.current;
    if (!body || !row) return;
    const measure = () => {
      const size = { body: body.clientWidth, row: row.clientWidth };
      setHeaderSize((previous) =>
        previous.body === size.body && previous.row === size.row
          ? previous
          : size,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  useWorkspaceTheme("duet");
  useEffect(() => {
    let cancelled = false;
    setError(null);
    void (async () => {
      const next = await invoke<ReviewerContext>("desktop:reviewer:context");
      if (cancelled) return;
      if (useDocumentStore.getState().projectRoot !== next.projectRoot)
        await useDocumentStore
          .getState()
          .openProject(next.projectRoot, "reviewer");
      if (cancelled) return;
      const documents = useDocumentStore.getState();
      const savedFileId =
        localStorage.getItem(`catalex-reviewer-file:${next.project.id}`) ??
        documents.files.find(
          (file) => file.relativePath === next.project.review.mainPdf,
        )?.id;
      if (
        savedFileId &&
        documents.activeFileId !== savedFileId &&
        documents.files.some((file) => file.id === savedFileId)
      ) {
        documents.setActiveFile(savedFileId);
      }
      setContext(next);
      setWorkspaceMode(
        localStorage.getItem(
          `catalex-reviewer-workspace:${next.project.id}`,
        ) === "freeform"
          ? "freeform"
          : "guided",
      );
      const saved = localStorage.getItem(
        `catalex-reviewer-chat-layout:${next.project.id}`,
      );
      let mode: unknown = saved;
      let height: unknown;
      let savedDrawerMode: unknown;
      if (saved !== "mini" && saved !== "half" && saved !== "full") {
        try {
          const display = JSON.parse(
            saved ??
              localStorage.getItem(
                `catalex-reviewer-drawer:${next.project.review.id}`,
              ) ??
              "null",
          );
          mode = display?.mode;
          height = display?.height;
          savedDrawerMode = display?.drawerMode;
        } catch {
          // A missing or invalid layout preference uses the Mini default.
        }
      }
      setChatPreference(mode === "half" || mode === "full" ? mode : "mini");
      setDrawerMode(
        (mode === "full" ? savedDrawerMode : mode) === "half" ? "half" : "mini",
      );
      setDrawerHeight(
        typeof height === "number" && Number.isFinite(height)
          ? height
          : undefined,
      );
    })().catch((error) => {
      if (!cancelled) setError(String(error));
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  useEffect(() => {
    if (context && documentFileId) {
      localStorage.setItem(
        `catalex-reviewer-file:${context.project.id}`,
        documentFileId,
      );
    }
  }, [context, documentFileId]);

  useEffect(() => {
    let cancelled = false;
    setLoadedPdf(null);
    if (context && viewing.toLowerCase().endsWith(".pdf")) {
      setError(null);
      void openPdfSource(`${context.projectRoot}/${viewing}`)
        .then((source) => {
          if (!cancelled) setLoadedPdf({ file: viewing, source });
        })
        .catch((error) => {
          if (!cancelled)
            setError(`Could not open ${viewing}: ${String(error)}`);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [context?.projectRoot, viewing, attempt, pdfRefresh]);

  useEffect(() => {
    if (!context || !viewing) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<{ projectRoot: string; paths: string[]; rescan: boolean }>(
      "project-files-changed",
      ({ payload }) => {
        if (
          payload.projectRoot === context.projectRoot &&
          (payload.paths.includes(viewing) ||
            (payload.rescan &&
              (!payload.paths.length || payload.paths.includes(""))))
        )
          setPdfRefresh((value) => value + 1);
      },
    )
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [context?.projectRoot, viewing]);

  const activeFile = files.find((file) => file.relativePath === viewing);
  const pdfs = files.filter((file) => file.type === "pdf");
  const markdownDocument = isMarkdownPath(activeFile?.relativePath ?? "");
  const csvDocument = activeFile?.type === "csv";
  const splitDocument =
    markdownDocument || csvDocument || activeFile?.type === "tex";
  const standalonePdf = activeFile?.type === "pdf";
  // Like Author, the file pane owns single-view files, including standalone PDFs.
  const documentPane = activeFile && !splitDocument ? "editor" : "pdf";
  const fileView = (view: WorkspaceContentMode) =>
    splitDocument && view === "editor" ? "editor" : documentPane;
  const workspaceFileView = documentFileId
    ? workspaceFileViews[documentFileId]
    : undefined;
  const selectedFileView = fileView(workspaceFileView ?? "pdf");
  const drawerPanes = freeform
    ? resolveFileWorkspacePanes({
        view: drawerView,
        editorSide: "right",
        singlePane: splitDocument ? undefined : documentPane,
      })
    : ([selectedFileView, "review"] as const);
  const openPanes: readonly ReviewerPane[] = fullChat
    ? resolveWorkspacePanes<ReviewerPane>({
        content: selectedFileView,
        chat: { pane: "chat", side: "right" },
      })
    : drawerPanes;
  const selectWorkspaceFileView = (view: WorkspaceContentMode) => {
    if (splitDocument && documentFileId) {
      setWorkspaceFileViews((current) =>
        current[documentFileId] === view
          ? current
          : { ...current, [documentFileId]: view },
      );
    }
  };
  const selectView = (view: WorkspaceViewMode) => {
    if (singleFileWorkspace) {
      if (view !== "split") selectWorkspaceFileView(view);
    } else {
      setDrawerView(view);
    }
  };
  const selectChatDisplay = (mode: ChatDisplayMode) => {
    if (
      transferPhase !== "idle" ||
      mode === chatDisplayMode ||
      (!freeform && mode === "full")
    )
      return;
    if ((mode === "full") === (chatDisplayMode === "full")) {
      changeChatDisplay(mode);
      return;
    }
    for (const timer of transferTimers.current) clearTimeout(timer);
    transferTimers.current = [];
    const delay = (callback: () => void, milliseconds: number) => {
      transferTimers.current.push(setTimeout(callback, milliseconds));
    };
    const id = ++transferId.current;
    runWorkspaceChatTransfer({
      toWorkspace: mode === "full",
      current: () => mounted.current && transferId.current === id,
      delay,
      phase: setTransferPhase,
      hidePanel: setHidePanelComposer,
      commit: () => {
        if (mode === "full" && drawerPanes.length === 1)
          selectWorkspaceFileView(drawerPanes[0]);
        changeChatDisplay(mode);
      },
      enterDrawer: () => {
        setTransferPhase("drawer_enter");
        delay(() => {
          setTransferPhase("idle");
          setHidePanelComposer(false);
        }, COMPOSER_TRANSFER_TARGET_ENTER_MS);
      },
    });
  };
  const showPreview = openPanes.includes("pdf");
  const showEditor = openPanes.includes("editor");
  const showReview = openPanes.includes("review");
  const visibleColumns = [showPreview, showEditor, showReview, fullChat];
  const [editorView, splitView, previewView] = getWorkspaceViewOptions({
    isMarkdownDocument: markdownDocument,
    isCsvDocument: csvDocument,
  });
  const fileViewOptions = [editorView, previewView];
  const contentOptions = singleFileWorkspace
    ? fileViewOptions
    : [editorView, splitView, previewView];
  const layoutTarget = useMemo(
    () =>
      layoutWorkspaceColumns(
        [showPreview, showEditor, showReview, fullChat],
        splitRatio.current,
        25,
      ),
    [showPreview, showEditor, showReview, fullChat],
  );
  useLayoutEffect(() => {
    const group = panels.current;
    if (!group) return;
    if (!appliedLayout.current) {
      group.setLayout(layoutTarget);
      layoutMotion.applyOpacity(layoutTarget);
      setHeaderLayout(reviewerHeaderLayout(layoutTarget));
    } else {
      layoutMotion.animate(group.getLayout(), layoutTarget);
    }
    appliedLayout.current = layoutTarget;
  }, [layoutTarget, layoutMotion.animate, layoutMotion.applyOpacity]);
  useLayoutEffect(() => {
    if (fullChat) return;
    const parent = workspaceBody.current;
    const anchor = showReview
      ? reviewSurface.current
      : showEditor
        ? editorSurface.current
        : paperSurface.current;
    if (!parent || !anchor) return;
    const measure = () => {
      if (drawerMotion.current) return;
      const pane = anchor.getBoundingClientRect();
      const left = pane.left - parent.getBoundingClientRect().left;
      setDrawerBounds((current) =>
        current?.left === left && current.width === pane.width
          ? current
          : { left, width: pane.width },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [fullChat, showEditor, showReview]);
  const rememberSplitRatio = () => {
    const occupied = panels.current?.getLayout().filter((size) => size > 0.01);
    if (occupied?.length === 2) splitRatio.current = occupied[0];
  };
  const resizeHandleEvents = {
    onDragging: (dragging: boolean) => {
      if (!dragging) rememberSplitRatio();
    },
    onKeyUp: rememberSplitRatio,
  };
  const minimumPanelSize = (index: number) =>
    !layoutMotion.isAnimating &&
    appliedLayout.current === layoutTarget &&
    visibleColumns[index] &&
    visibleColumns.filter(Boolean).length > 1
      ? headerSize.body
        ? getSplitMinSize(headerSize.body - WORKSPACE_SPLIT_HANDLE_WIDTH)
        : 25
      : 0;
  const [reviewHeaderWidth, chatHeaderWidth] = headerLayout;
  const rightHeaderShare = reviewHeaderWidth + chatHeaderWidth;
  const rightHeaderWidth = Math.max(
    0,
    headerSize.row -
      headerSize.body +
      ((headerSize.body - 8) * rightHeaderShare) / 100,
  );
  const selectFile = (id: string) => {
    const file = files.find((file) => file.id === id);
    if (file) {
      setError(null);
      viewFile(file.relativePath);
    }
  };
  const closeProject = async () => {
    setBusy(true);
    setError(null);
    try {
      await useDocumentStore.getState().closeProject();
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const paper = (
    <WorkspacePanel
      expansion={pdf ? panelExpansion("reviewer-paper", "PDF") : undefined}
      className="flex h-full flex-col"
      data-reviewer-workspace="paper"
    >
      {error && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b p-3 text-destructive text-sm"
        >
          <span>{error}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Retry
          </Button>
        </div>
      )}
      {!context ? (
        <div className="m-auto text-muted-foreground text-sm">
          Opening reviewer project…
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          {pdf ? (
            <PdfPreview
              layoutAnimating={layoutMotion.isAnimating}
              key={viewing}
              layoutTarget={pdfLayoutTargets?.editor}
              standalonePdfData={pdf}
              standaloneRootFileId={viewing}
              isolatedSnapshot
              pdfAnnotations={annotations.pdfAnnotations}
              pageNavigation={
                outlineNavigation?.source === pdf
                  ? outlineNavigation
                  : undefined
              }
              onReadingPositionChange={handleOutlinePosition}
            />
          ) : (
            !error && (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                Opening PDF…
              </div>
            )
          )}
        </div>
      )}
    </WorkspacePanel>
  );

  const chatDisplayControls = (
    <ChatDisplayControl
      mode={chatDisplayMode}
      modes={freeform ? undefined : ["mini", "half"]}
      disabled={transferPhase !== "idle"}
      onChange={selectChatDisplay}
    />
  );
  const waitingForReview: ChatDrawerController = {
    header: () => null,
    composer: () => (
      <p className="px-3 py-2 text-muted-foreground text-sm">
        Choose the main paper to start a review chat.
      </p>
    ),
    messages: null,
  };
  const renderWorkspace = (
    writing: ReactNode,
    guidedChat: ChatDrawerController | undefined,
    onOccupiedHeightChange: (height: number) => void,
    reviewHeader: ReactNode,
  ) => {
    const chatController = freeform
      ? undefined
      : (guidedChat ?? waitingForReview);
    const drawer = !fullChat && (
      <AgentChatDrawer
        key={workspaceMode}
        controller={chatController}
        onOccupiedHeightChange={showReview ? onOccupiedHeightChange : undefined}
        displayControl={chatDisplayControls}
        composerTransferPhase={
          transferPhase === "drawer_exit" ||
          transferPhase === "drawer_enter_prep" ||
          transferPhase === "drawer_enter"
            ? transferPhase
            : "idle"
        }
        open={chatDisplayMode === "half"}
        onOpenChange={(open) => changeChatDisplay(open ? "half" : "mini")}
        preferredHeight={drawerHeight}
        onHeightChange={setDrawerHeight}
      />
    );

    return (
      <main
        className="flex h-full flex-col bg-background pr-3 pl-2"
        data-testid="reviewer-project"
      >
        <WorkspaceTitlebar workspaceChat={fullChat}>
          <div
            ref={headerColumns}
            className="flex h-full min-w-0 shrink"
            style={{ width: headerSize.body || "100%" }}
          >
            <WorkspaceHeaderColumns
              chatSide="right"
              chatWidth={rightHeaderWidth > 0 ? rightHeaderWidth : undefined}
              documentWidth={Math.max(0, headerSize.row - rightHeaderWidth - 8)}
              chat={
                <div className="relative h-full w-full min-w-0">
                  {(!freeform || reviewHeaderWidth > 0) && (
                    <div
                      className="absolute inset-0 flex min-w-0 items-center px-2"
                      inert={freeform}
                      style={{
                        opacity: reviewHeaderWidth / (rightHeaderShare || 1),
                      }}
                    >
                      {reviewHeader}
                    </div>
                  )}
                  {(fullChat || chatHeaderWidth > 0) && (
                    <div
                      className="absolute inset-0 flex min-w-0 items-center"
                      inert={!fullChat}
                      style={{
                        opacity: chatHeaderWidth / (rightHeaderShare || 1),
                      }}
                    >
                      <WorkspaceChatTitle
                        title={activeChatTitle}
                        provider={activeChatProvider}
                      />
                    </div>
                  )}
                </div>
              }
              document={
                <TrafficLightSafeHeader
                  className="min-w-0"
                  trafficLightInset={trafficLightInset}
                >
                  <div className="mr-2 flex shrink-0 items-center gap-0.5">
                    <ProjectHomeButton
                      onClick={() => void closeProject()}
                      disabled={busy}
                    />
                  </div>
                  <div className="flex h-full min-w-0 flex-auto items-center gap-2">
                    {!singleFileWorkspace ? (
                      <div className="h-full min-w-0 flex-1">
                        <EditorToolbar />
                      </div>
                    ) : (
                      <div className="@container/file-switcher w-[280px] min-w-0 shrink overflow-hidden">
                        <WorkspaceFileSwitcher
                          fileId={activeFile?.id}
                          files={files}
                          groups={fileGroups}
                          label="Viewed file"
                          onSelect={selectFile}
                        />
                      </div>
                    )}
                  </div>
                </TrafficLightSafeHeader>
              }
            />
          </div>
          <div
            className="ml-auto flex h-full shrink-0 items-center gap-2"
            data-reviewer-layout-controls
          >
            {splitDocument && (
              <WorkspaceContentSwitch
                label={freeform ? undefined : "File view"}
                selected={singleFileWorkspace ? selectedFileView : drawerView}
                onChange={selectView}
                options={contentOptions}
                workspaceView={
                  singleFileWorkspace
                    ? undefined
                    : { assistantMode: workspaceMode, chatLayout: "drawer" }
                }
              />
            )}
            <Hint
              content={
                sidebarCollapsed ? "Show right sidebar" : "Hide right sidebar"
              }
            >
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
                aria-label={
                  sidebarCollapsed ? "Show right sidebar" : "Hide right sidebar"
                }
                aria-expanded={!sidebarCollapsed}
                aria-controls="project-sidebar"
                onClick={() => setSidebarCollapsed((value) => !value)}
              >
                <PanelRightIcon className="size-3.5" />
              </Button>
            </Hint>
          </div>
        </WorkspaceTitlebar>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col pb-2">
            <div ref={workspaceBody} className="relative min-h-0 flex-1">
              <WorkspacePanelGroup
                ref={panels}
                autoSaveId="reviewer-workspace"
                animating={layoutMotion.isAnimating}
                onLayout={(sizes) => {
                  if (
                    layoutMotion.isAnimatingRef.current ||
                    appliedLayout.current !== layoutTarget
                  )
                    return;
                  let adjusted = sizes;
                  for (const [index, size] of sizes.entries()) {
                    if (visibleColumns[index] || size <= 0.01) continue;
                    const next = visibleColumns.findIndex(
                      (visible, column) => visible && column > index,
                    );
                    const neighbor =
                      next === -1 ? visibleColumns.lastIndexOf(true) : next;
                    if (adjusted === sizes) adjusted = [...sizes];
                    adjusted[index] = 0;
                    adjusted[neighbor] += size;
                  }
                  if (adjusted !== sizes) {
                    panels.current?.setLayout(adjusted);
                    return;
                  }
                  const [review, chat] = reviewerHeaderLayout(sizes);
                  setHeaderLayout((previous) =>
                    previous[0] === review && previous[1] === chat
                      ? previous
                      : [review, chat],
                  );
                }}
              >
                <Panel
                  id="reviewer-paper"
                  order={0}
                  minSize={minimumPanelSize(0)}
                  defaultSize={layoutTarget[0]}
                >
                  <div
                    ref={paperSurface}
                    className="relative h-full min-h-0"
                    inert={!visibleColumns[0]}
                  >
                    {splitDocument ? (
                      <WorkspacePanel
                        expansion={
                          !singleFileWorkspace
                            ? expandPanel("preview", previewView.label)
                            : undefined
                        }
                        className="h-full"
                        data-workspace-column={
                          showPreview ? "preview" : undefined
                        }
                      >
                        {csvDocument ? (
                          <CsvTable />
                        ) : markdownDocument ? (
                          <MarkdownPreview
                            editorVisible={showEditor}
                            layoutAnimating={layoutMotion.isAnimating}
                          />
                        ) : (
                          <PdfPreview
                            editorVisible={showEditor}
                            layoutAnimating={layoutMotion.isAnimating}
                            layoutTarget={pdfLayoutTargets?.pdf}
                          />
                        )}
                      </WorkspacePanel>
                    ) : (
                      <div
                        className="h-full"
                        data-workspace-column={
                          showPreview ? "preview" : undefined
                        }
                      >
                        {!activeFile && paper}
                      </div>
                    )}
                  </div>
                </Panel>
                <WorkspacePanelResizeHandle
                  {...resizeHandleEvents}
                  aria-label="Resize document panes"
                  collapsed={
                    !showPreview || !(showEditor || showReview || fullChat)
                  }
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-editor"
                  order={1}
                  minSize={minimumPanelSize(1)}
                  defaultSize={layoutTarget[1]}
                >
                  <div
                    ref={editorSurface}
                    className="relative h-full min-h-0"
                    inert={!showEditor}
                    data-workspace-column={
                      showEditor
                        ? standalonePdf
                          ? "preview"
                          : "editor"
                        : undefined
                    }
                  >
                    {standalonePdf
                      ? paper
                      : activeFile && (
                          <LatexEditor
                            expansion={
                              !singleFileWorkspace
                                ? expandPanel("editor", editorView.label)
                                : undefined
                            }
                            assistantMode="duet"
                            chatLayout={
                              singleFileWorkspace ? "workspace" : "drawer"
                            }
                            suppressToolbar
                            layoutAnimating={layoutMotion.isAnimating}
                            selectionAiEnabled={freeform}
                          />
                        )}
                  </div>
                </Panel>
                <WorkspacePanelResizeHandle
                  {...resizeHandleEvents}
                  aria-label="Resize review writing pane"
                  collapsed={!showEditor || !(showReview || fullChat)}
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-discussion"
                  order={2}
                  minSize={minimumPanelSize(2)}
                  defaultSize={layoutTarget[2]}
                >
                  <div
                    ref={reviewSurface}
                    className="relative h-full min-h-0"
                    hidden={!showReview && !layoutMotion.isAnimating}
                    inert={!showReview}
                  >
                    <WorkspacePanel
                      expansion={panelExpansion("reviewer-review", "Review")}
                      className="flex h-full flex-col"
                      data-reviewer-workspace={
                        showReview ? "discussion" : undefined
                      }
                    >
                      {discussion ??
                        (context && !context.project.review.mainPdf ? (
                          <section className="m-auto flex max-w-sm flex-col items-start gap-4 p-6">
                            <h1 className="font-medium">
                              Choose the main paper
                            </h1>
                            <p className="text-muted-foreground text-sm">
                              Other files remain supporting material.
                            </p>
                            {pdfs.length ? (
                              <Select
                                value={selection}
                                onValueChange={setSelection}
                                disabled={busy}
                              >
                                <SelectTrigger
                                  aria-label="Main PDF"
                                  className="w-64"
                                >
                                  <SelectValue placeholder="Main PDF" />
                                </SelectTrigger>
                                <SelectContent>
                                  {pdfs.map((file) => (
                                    <SelectItem
                                      key={file.id}
                                      value={file.relativePath}
                                    >
                                      {file.relativePath}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <p className="text-muted-foreground text-sm">
                                No PDF files in this project.
                              </p>
                            )}
                            <Button
                              disabled={!selection || busy}
                              onClick={async () => {
                                setBusy(true);
                                setError(null);
                                try {
                                  const review = await selectReviewMainPdf(
                                    context.projectRoot,
                                    context.project.review,
                                    selection,
                                  );
                                  setContext({
                                    ...context,
                                    project: { ...context.project, review },
                                  });
                                  const mainFile = pdfs.find(
                                    (file) =>
                                      file.relativePath === review.mainPdf,
                                  );
                                  if (mainFile)
                                    useDocumentStore
                                      .getState()
                                      .setActiveFile(mainFile.id);
                                } catch (error) {
                                  setError(String(error));
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              {busy ? "Opening…" : "Open paper"}
                            </Button>
                          </section>
                        ) : (
                          writing
                        ))}
                    </WorkspacePanel>
                  </div>
                </Panel>
                <WorkspacePanelResizeHandle
                  {...resizeHandleEvents}
                  aria-label="Resize chat pane"
                  collapsed={!showReview || !fullChat}
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-chat"
                  order={3}
                  minSize={minimumPanelSize(3)}
                  defaultSize={layoutTarget[3]}
                >
                  <div
                    ref={chatSurface}
                    data-reviewer-full-chat
                    className="h-full min-h-0"
                    inert={!fullChat}
                    aria-hidden={!fullChat}
                  >
                    {renderWorkspaceChat && (
                      <ChatWorkspacePane
                        displayControl={
                          fullChat ? chatDisplayControls : undefined
                        }
                        acceptPendingAttachments={fullChat}
                        forceHideComposer={hidePanelComposer}
                        composerTransferPhase={
                          transferPhase === "panel_exit" ||
                          transferPhase === "panel_enter_prep" ||
                          transferPhase === "panel_enter"
                            ? transferPhase
                            : "idle"
                        }
                      />
                    )}
                  </div>
                </Panel>
              </WorkspacePanelGroup>
              {!fullChat && (
                <div
                  className="pointer-events-none absolute inset-y-0 z-20"
                  style={drawerBounds ?? { left: 0, width: "100%" }}
                >
                  {drawer}
                </div>
              )}
            </div>
          </div>
          <ProjectSidebarPanel
            projectRoot={context?.projectRoot ?? null}
            side="right"
            collapsed={sidebarCollapsed}
            transitioning={false}
            onToggle={() => setSidebarCollapsed((value) => !value)}
          >
            <aside
              className="flex h-full min-h-0 flex-col bg-background text-sidebar-foreground"
              aria-label="Review sidebar"
            >
              <div className="shrink-0 py-1.5">
                <AssistantModeSwitch
                  assistantMode={workspaceMode}
                  onAssistantModeChange={(mode) => {
                    if (mode === workspaceMode) return;
                    transferId.current++;
                    for (const timer of transferTimers.current)
                      clearTimeout(timer);
                    transferTimers.current = [];
                    setTransferPhase("idle");
                    setHidePanelComposer(false);
                    if (expandedPanel === "reviewer-review")
                      setExpandedPanel(null);
                    if (freeform && !fullChat && drawerPanes.length === 1)
                      selectWorkspaceFileView(drawerPanes[0]);
                    setWorkspaceMode(mode);
                    if (context)
                      localStorage.setItem(
                        `catalex-reviewer-workspace:${context.project.id}`,
                        mode,
                      );
                  }}
                  options={reviewerWorkspaceModes}
                />
              </div>
              <div
                ref={sidebarStack.ref}
                data-sidebar-content-stack={
                  freeform
                    ? sidebarSessionsActive
                      ? "sessions"
                      : "files"
                    : undefined
                }
                data-sidebar-content-active={freeform ? "true" : undefined}
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <SidebarSectionFrame
                  section="review"
                  inert={freeform}
                  height={sectionHeights.review}
                  transitionDuration={resizing ? "0ms" : undefined}
                  className="overflow-hidden"
                >
                  <SidebarSectionHeader
                    section="review"
                    title="Review"
                    icon={<ListIcon className="size-3.5" />}
                  />
                  <SidebarSectionBody className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
                    {reviewNavigation ?? (
                      <ReviewerWorkflowNavigation controller={workflow} />
                    )}
                  </SidebarSectionBody>
                </SidebarSectionFrame>
                <SidebarSectionFrame
                  section="sessions"
                  inert={!sidebarSessionsActive}
                  className="overflow-hidden border-sidebar-border"
                  height={sectionHeights.sessions}
                  transitionDuration={resizing ? "0ms" : undefined}
                >
                  <SessionListPanel
                    className="h-full min-h-0 overflow-hidden"
                    collapsible
                    collapsed={sessionsCollapsed}
                    active={sidebarSessionsActive}
                    onToggleCollapse={() =>
                      setSessionsCollapsed((value) =>
                        canCollapseSidebarSection(value) ? !value : value,
                      )
                    }
                  />
                </SidebarSectionFrame>
                <SidebarSectionFrame
                  section="files"
                  height={sectionHeights.files}
                  transitionDuration={resizing ? "0ms" : undefined}
                  onResize={
                    !sidebarFilesCollapsed && primarySidebarSection !== "files"
                      ? filesSize.startResize
                      : undefined
                  }
                >
                  <SidebarFiles
                    files={files}
                    activeFileId={activeFile?.id ?? ""}
                    onSelectFile={selectFile}
                    emptyState="No project files"
                    className={
                      !freeform || sidebarSessionsActive
                        ? "border-sidebar-border border-t bg-background"
                        : "bg-background"
                    }
                    collapsed={sidebarFilesCollapsed}
                    onToggle={() =>
                      setFilesCollapsed((value) =>
                        canCollapseSidebarSection(value) ? !value : value,
                      )
                    }
                    renderFileBadge={(file) =>
                      file.relativePath === context?.project.review.mainPdf ? (
                        <Badge
                          variant="secondary"
                          className="px-1 py-0 text-[10px]"
                        >
                          Main
                        </Badge>
                      ) : null
                    }
                  />
                </SidebarSectionFrame>
                <SidebarSectionFrame
                  section="outline"
                  height={sectionHeights.outline}
                  transitionDuration={resizing ? "0ms" : undefined}
                  className="overflow-hidden border-sidebar-border border-t"
                  onResize={
                    !outlineCollapsed && primarySidebarSection !== "outline"
                      ? outlineSize.startResize
                      : undefined
                  }
                >
                  <SidebarOutline
                    items={outlineItems}
                    documentKey={pdf}
                    currentLine={currentOutlineLine}
                    collapsed={outlineCollapsed}
                    onToggle={() =>
                      setOutlineCollapsed((value) =>
                        canCollapseSidebarSection(value) ? !value : value,
                      )
                    }
                    emptyState={
                      !viewing.toLowerCase().endsWith(".pdf")
                        ? "Open a PDF to view its outline"
                        : outlineState?.source === pdf
                          ? (outlineState?.error ?? "No bookmarks found")
                          : error
                            ? "Could not load outline"
                            : "Loading outline…"
                    }
                    onNavigate={(line) => {
                      const item = pdfOutline[line - 1];
                      if (
                        pdf &&
                        item?.page !== null &&
                        item?.page !== undefined
                      )
                        setOutlineNavigation({
                          source: pdf,
                          id: Date.now(),
                          page: item.page,
                          y: item.y,
                        });
                    }}
                  />
                </SidebarSectionFrame>
              </div>
              <SidebarUtilityControls />
            </aside>
          </ProjectSidebarPanel>
        </div>
      </main>
    );
  };
  return (
    <ReviewerWorkflowPanel
      controller={workflow}
      chatDisplay={{
        mode: chatDisplayMode,
        height: drawerHeight,
        onChange: changeChatDisplay,
      }}
      reviewEvidence={annotations.evidence}
      onShowEvidence={annotations.showEvidence}
      renderWorkspace={renderWorkspace}
    />
  );
}
