import { AgentFileReview } from "./workspace/editor/agent-file-review";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import {
  REVIEWER_REFERENCE_EVENT,
  type ReviewerReferenceRequest,
} from "@/lib/reviewer-references";
import { REVIEW_STEPS, reviewStageStatus } from "@/lib/reviewer-workflow";
import { ReferenceLinks } from "./agent-chat/markdown-renderer";
import {
  afterDrawerMotion,
  workspaceMotionEnabled,
} from "./agent-chat/drawer-motion";
import { findCurrentPdfOutlineLine } from "@/lib/mupdf/pdf-outline";
import { SidebarOutline } from "./workspace/sidebar-outline";
import { ExternalAppSelector } from "./workspace/external-app-selector";
import { getOrOpenDocument } from "@/lib/mupdf/pdf-doc-cache";
import { getMupdfClient } from "@/lib/mupdf/mupdf-client";
import type { PdfOutlineItem } from "@/lib/mupdf/types";
import {
  COMPOSER_TRANSFER_TARGET_ENTER_MS,
  runWorkspaceChatTransfer,
  type ComposerTransferPhase,
} from "./workspace/workspace-chat-transfer";
import {
  WorkspaceChatTitle,
  WorkspaceContentSwitch,
  WorkspaceFileSwitcher,
  WorkspacePanelGroup,
  WorkspaceTitlebar,
} from "./workspace/workspace-shell";
import {
  layoutWorkspaceColumns,
  getSplitMinSize,
  WORKSPACE_EVEN_SPLIT,
  WORKSPACE_SPLIT_HANDLE_WIDTH,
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
} from "./agent-chat/agent-chat-drawer";
import { LatexEditor } from "./workspace/editor/latex-editor";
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
  memo,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  GlassesIcon,
  ListIcon,
  PanelRightIcon,
  Settings2Icon,
  SplitSquareHorizontalIcon,
} from "lucide-react";
import { Panel, type ImperativePanelGroupHandle } from "react-resizable-panels";
import {
  useWorkspaceLayoutAnimation,
  useWorkspacePdfLayoutTargets,
} from "@/components/workspace/use-workspace-layout-animation";
import { invoke } from "@/lib/desktop/core";
import { ReviewerRounds } from "./reviewer-rounds";
import { listen } from "@/lib/desktop/event";
import { openPdfSource, type PdfSource } from "@/lib/mupdf/pdf-source";
import { setReviewFiles, type ReviewerProject } from "@/lib/reviewer-project";
import { ReviewFilesDialog } from "@/components/review-files-dialog";
import { useDocumentStore } from "@/stores/document-store";
import { createFileListSelector } from "@/lib/file-selectors";
import { useTrafficLightInset } from "@/hooks/use-traffic-light-inset";
import { useWorkspaceTheme } from "@/hooks/use-workspace-theme";
import {
  flushReviewerWorkflowWrites,
  registerReviewerWorkflowFlush,
} from "@/lib/reviewer-workflow";
import {
  COMMENTS_RESTORED_EVENT,
  flushReviewCommentDrafts,
  reviewerProjectCommentScope,
} from "@/components/workspace/editor/inline-comment-storage";
import { HistoryWorkspace } from "@/components/workspace/history-workspace";
import { WorkspaceHistoryControl } from "@/components/workspace/workspace-history-control";
import {
  COMMENT_PATHS_CHANGED_EVENT,
  remapCommentPath,
  type CommentPathChange,
} from "@/components/workspace/editor/comment-paths";
import { useReviewerWorkflow } from "@/hooks/use-reviewer-workflow";
import {
  ReviewerWorkflowNavigation,
  ReviewerWorkflowPanel,
} from "@/components/reviewer-workflow";
import {
  PdfPreview,
  type ReviewerPdfControls,
} from "@/components/workspace/preview/pdf-preview";
import {
  ProjectSidebarPanel,
  SIDEBAR_TOGGLE_ANIMATION_MS,
} from "@/components/workspace/project-sidebar-panel";
import {
  WorkspacePanel,
  WorkspacePanelResizeHandle,
} from "@/components/workspace/workspace-panel";
import {
  CommentVisibilitySection,
  EditableSidebarFiles,
  SidebarUtilityControls,
  useBottomSectionResize,
  useSidebarFileRefresh,
} from "@/components/workspace/sidebar";
import {
  SidebarSectionFrame,
  allocateSidebarSectionHeights,
  sidebarSectionBaseHeight,
  useSidebarStackHeight,
  SidebarSectionBody,
  SidebarSectionHeader,
} from "@/components/workspace/sidebar-layout";
import { ProjectHomeButton } from "@/components/window-titlebar";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";

const reviewerWorkspaceModes = [
  { id: "guided", label: "Guided" },
  { id: "freeform", label: "Freeform" },
] as const;

type ReviewerWorkspaceMode = (typeof reviewerWorkspaceModes)[number]["id"];
type ModeMotion = "idle" | "exit" | "panels" | "reveal" | "composer";

const reviewerContentViews = [
  { value: "paper", label: "Paper", icon: GlassesIcon },
  { value: "split", label: "Split", icon: SplitSquareHorizontalIcon },
  { value: "review", label: "Review", icon: ListIcon },
] as const;
type ReviewerContentView = (typeof reviewerContentViews)[number]["value"];
const noReviewPaths: string[] = [];
type HeaderTrack = { left: number; width: number };
const ReviewerPdfPreview = memo(PdfPreview);

interface ReviewerContext {
  projectRoot: string;
  project: ReviewerProject;
}

export function ReviewerProjectScreen({
  reviewNavigation,
  discussion,
  reopenProject = (root) =>
    useDocumentStore.getState().openProject(root, "reviewer"),
}: {
  reviewNavigation?: ReactNode;
  discussion?: ReactNode;
  reopenProject?: (root: string) => Promise<void>;
} = {}) {
  useAgentEvents();
  const [workspaceMode, setWorkspaceMode] =
    useState<ReviewerWorkspaceMode>("guided");
  const [modeMotion, setModeMotion] = useState<ModeMotion>("idle");
  const pendingModeCommit = useRef<(() => void) | null>(null);
  const pendingWriteFile = useRef<string | null>(null);
  const freeform = workspaceMode === "freeform";
  const [chatPreference, setChatPreference] = useState<ChatDisplayMode>("mini");
  const [drawerMode, setDrawerMode] = useState<"mini" | "half">("mini");
  const chatDisplayMode = freeform ? chatPreference : drawerMode;
  const [drawerHeight, setDrawerHeight] = useState<number>();
  const [context, setContext] = useState<ReviewerContext | null>(null);
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const reviewPaths = context?.project.review.files ?? noReviewPaths;
  const viewing =
    readingFile && reviewPaths.includes(readingFile)
      ? readingFile
      : (context?.project.review.mainPdf ?? "");
  const [contentView, setContentView] = useState<ReviewerContentView>("split");
  const [filesDialogOpen, setFilesDialogOpen] = useState(false);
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
  const [sidebarTransitioning, setSidebarTransitioning] = useState(false);
  const sidebarTimer = useRef(0);
  useEffect(() => () => clearTimeout(sidebarTimer.current), []);
  const toggleSidebar = () => {
    if (workspaceMotionEnabled()) {
      clearTimeout(sidebarTimer.current);
      setSidebarTransitioning(true);
      sidebarTimer.current = window.setTimeout(
        () => setSidebarTransitioning(false),
        SIDEBAR_TOGGLE_ANIMATION_MS + 40,
      );
    }
    setSidebarCollapsed((value) => !value);
  };
  const panels = useRef<ImperativePanelGroupHandle>(null);
  const splitRatio = useRef(55);
  const fileSurface = useRef<HTMLDivElement>(null);
  const editorSurface = useRef<HTMLDivElement>(null);
  const reviewSurface = useRef<HTMLDivElement>(null);
  const chatSurface = useRef<HTMLDivElement>(null);
  const appliedLayout = useRef<number[] | null>(null);
  const closingChat = useRef(false);
  const animatedPanels = useMemo(
    () => [
      { index: 0, ref: fileSurface },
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
    pdf: { index: 0, ref: fileSurface },
    editor: { index: 1, ref: editorSurface },
  });
  const workspaceBody = useRef<HTMLDivElement>(null);
  const homeControl = useRef<HTMLDivElement>(null);
  const viewSwitch = useRef<HTMLDivElement>(null);
  const rightControls = useRef<HTMLDivElement>(null);
  const [headerLayout, setHeaderLayout] = useState({
    body: 0,
    homeEnd: 0,
    tracks: [] as HeaderTrack[],
  });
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
    closingChat.current = false;
  }, []);
  const finishLayoutMotion = useCallback(() => {
    setModeMotion((phase) => (phase === "panels" ? "reveal" : phase));
  }, []);
  const layoutMotion = useWorkspaceLayoutAnimation({
    groupRef: panels,
    panels: animatedPanels,
    onStart: onAnimationStart,
    onFrame: onAnimationFrame,
    onStop: stopLayoutMotion,
    onComplete: finishLayoutMotion,
  });
  const trafficLightInset = useTrafficLightInset();
  const sidebarStack = useSidebarStackHeight();
  const [resizing, setResizing] = useState(false);
  const filesSize = useBottomSectionResize(220, undefined, setResizing);
  const outlineSize = useBottomSectionResize(180, undefined, setResizing);
  const [sessionsCollapsed, setSessionsCollapsed] = useState(false);
  const files = useDocumentStore(useMemo(createFileListSelector, []));
  const readEntry = useDocumentStore((state) =>
    state.files.find((file) => file.relativePath === viewing),
  );
  const readProposal = useProposedChangesStore((state) =>
    freeform
      ? (state.changes.find(
          (change) =>
            change.filePath === viewing &&
            change.workspaceSessionId ===
              state.workspaceReview?.session.sessionId,
        ) ?? null)
      : null,
  );
  const writeEntry = useDocumentStore((state) =>
    state.files.find((file) => file.id === state.activeFileId),
  );
  const writeFile =
    freeform && writeEntry && !reviewPaths.includes(writeEntry.relativePath)
      ? writeEntry
      : null;
  const writeProposal = useProposedChangesStore((state) =>
    state.changes.find(
      (change) =>
        writeFile &&
        change.filePath === writeFile.relativePath &&
        (!change.workspaceSessionId ||
          change.workspaceSessionId ===
            state.workspaceReview?.session.sessionId),
    ),
  );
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
  const projectId = context?.project.id;
  const reviewId = context?.project.review.id;
  const sourceRoot = context?.projectRoot;
  const mainPdf = context?.project.review.mainPdf;
  const commentScope =
    projectId && sourceRoot
      ? reviewerProjectCommentScope(sourceRoot, projectId)
      : null;
  const fileRefresh = useSidebarFileRefresh(commentScope ?? sourceRoot);
  useEffect(() => {
    if (commentScope)
      return registerReviewerWorkflowFlush(() =>
        flushReviewCommentDrafts(commentScope),
      );
  }, [commentScope]);
  useEffect(() => {
    if (!commentScope) return;
    const restored = (event: Event) => {
      if (
        (event as CustomEvent<{ projectRoot: string }>).detail.projectRoot ===
        commentScope
      )
        setPdfRefresh((value) => value + 1);
    };
    window.addEventListener(COMMENTS_RESTORED_EVENT, restored);
    return () => window.removeEventListener(COMMENTS_RESTORED_EVENT, restored);
  }, [commentScope]);
  useEffect(() => {
    if (!sourceRoot) return;
    const pathsChanged = (event: Event) => {
      const { projectRoot, changes } = (
        event as CustomEvent<{
          projectRoot: string;
          changes: CommentPathChange[];
        }>
      ).detail;
      if (projectRoot === sourceRoot)
        setReadingFile((path) => path && remapCommentPath(path, changes));
    };
    window.addEventListener(COMMENT_PATHS_CHANGED_EVENT, pathsChanged);
    const unsubscribe = useDocumentStore.subscribe((state, previous) => {
      if (state.projectRoot !== sourceRoot || state.files === previous.files)
        return;
      setReadingFile((path) =>
        path &&
        previous.files.some((file) => file.relativePath === path) &&
        !state.files.some((file) => file.relativePath === path)
          ? null
          : path,
      );
    });
    return () => {
      unsubscribe();
      window.removeEventListener(COMMENT_PATHS_CHANGED_EVENT, pathsChanged);
    };
  }, [sourceRoot]);
  const [sourceNavigation, setSourceNavigation] = useState<{
    file: string;
    id: number;
    page: number;
    y?: number;
    reference?: ReviewerReferenceRequest;
  }>();
  useEffect(() => {
    setSourceNavigation((navigation) =>
      navigation?.file === viewing ? navigation : undefined,
    );
  }, [viewing]);
  const openFile = (id: string) => {
    const documents = useDocumentStore.getState();
    const file = documents.files.find(
      (item) => item.id === id || item.relativePath === id,
    );
    if (!file) return;
    setError(null);
    if (reviewPaths.includes(file.relativePath)) {
      if (file.relativePath !== viewing) {
        if (documents.pdfSelectionContext?.pdf?.documentPath === viewing)
          documents.setPdfSelectionContext(null);
        if (documents.commentSelectionContext?.filePath === viewing)
          documents.setCommentSelectionContext(null);
        useDocumentStore.setState({
          fileSelectionRevision: documents.fileSelectionRevision + 1,
        });
        setReadingFile(file.relativePath);
      }
      setContentView((view) => (view === "review" ? "split" : view));
    } else if (
      !freeform &&
      (pendingModeCommit.current || modeMotion !== "idle")
    ) {
      pendingWriteFile.current = file.id;
    } else
      selectWorkspaceMode("freeform", () => {
        if (fullChat) selectChatDisplay("half");
        if (documents.activeFileId !== file.id)
          documents.setActiveFile(file.id);
        setContentView((view) => (view === "paper" ? "split" : view));
      });
  };
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  useLayoutEffect(() => {
    useDocumentStore.setState({
      openFileInSlot: (id) => openFileRef.current(id),
    });
    return () => useDocumentStore.setState({ openFileInSlot: undefined });
  }, []);
  const navigationId = useRef(0);
  const revealPaper = useCallback(
    (
      file: string,
      page: number,
      y?: number,
      reference?: ReviewerReferenceRequest,
    ) => {
      if (
        !files.some((item) => item.relativePath === file && item.type === "pdf")
      ) {
        setSourceNavigation(undefined);
        setError(`Could not open ${file}.`);
        return;
      }
      setError(null);
      openFileRef.current(file);
      if (!reviewPaths.includes(file)) return;
      setOutlineNavigation(undefined);
      setSourceNavigation({
        file,
        page,
        y,
        reference,
        id: ++navigationId.current,
      });
    },
    [files, reviewPaths],
  );
  useEffect(() => {
    const showReference = (event: Event) => {
      const reference = (event as CustomEvent<ReviewerReferenceRequest>).detail;
      revealPaper(reference.file, reference.page, undefined, reference);
    };
    window.addEventListener(REVIEWER_REFERENCE_EVENT, showReference);
    return () =>
      window.removeEventListener(REVIEWER_REFERENCE_EVENT, showReference);
  }, [revealPaper]);
  const workflow = useReviewerWorkflow(
    sourceRoot,
    mainPdf,
    context?.project.review.files,
    !freeform,
    revealPaper,
  );
  const guidedHasChat =
    !freeform &&
    REVIEW_STEPS.some(
      (step) =>
        step.id === workflow.workflow?.viewingStep &&
        step.hasPrompts &&
        reviewStageStatus(workflow.workflow, step.id) !== "locked",
    );
  const { addPaperContext } = workflow;
  const reviewerPdf = useMemo<ReviewerPdfControls>(
    () => ({
      projectId,
      commentScope,
      guided: !freeform,
      onSendSelection: guidedHasChat
        ? (selection) => addPaperContext(viewing, selection)
        : undefined,
      onSendComment: guidedHasChat
        ? (comment) => {
            const region = comment.pdf?.regions[0];
            if (region)
              addPaperContext(viewing, {
                pageNumber: region.page,
                pdfX: region.x,
                pdfY: region.y,
                text: comment.text || comment.pdf!.text,
              });
          }
        : undefined,
    }),
    [
      projectId,
      commentScope,
      freeform,
      guidedHasChat,
      addPaperContext,
      viewing,
    ],
  );
  const pdfNavigation =
    outlineNavigation?.source === pdf
      ? outlineNavigation
      : sourceNavigation?.file === viewing
        ? sourceNavigation
        : undefined;
  const [panelState] = useState(() =>
    createStore<ReviewerPanelSnapshot | null>(() => null),
  );
  const [expandedPanel, setExpandedPanel] = useState<
    ReviewerPanelKind | "editor" | null
  >(null);
  useLayoutEffect(() => {
    if (reviewId)
      panelState.setState(
        {
          paper: pdf
            ? {
                source: pdf,
                filePath: viewing,
                controls: reviewerPdf,
                navigation: pdfNavigation,
              }
            : null,
          workflow,
          flush: flushReviewerWorkflowWrites,
          commentDrafts: { getCommentDraft, setCommentDraft },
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
    (freeform && !sidebarFilesCollapsed ? 1 : 0) +
    (outlineCollapsed ? 0 : 1);
  const canCollapseSidebarSection = (collapsed: boolean) =>
    collapsed || openSidebarSections > 1;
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
      ...(!freeform && { files: 0 }),
    },
  );
  useLayoutEffect(() => {
    const body = workspaceBody.current;
    const home = homeControl.current;
    const control = viewSwitch.current;
    const controls = rightControls.current;
    const titlebar = control?.parentElement;
    const tracks = animatedPanels.map(({ ref }) => ref.current?.parentElement);
    if (!body || !home || !control || !controls || !titlebar) return;
    const positionSwitch = (bounds = body.getBoundingClientRect()) => {
      const switchEnd = Math.min(
        bounds.width,
        controls.getBoundingClientRect().left - bounds.left - 8,
      );
      const titleEnd = switchEnd - control.getBoundingClientRect().width - 8;
      control.style.right = `calc(100% - ${switchEnd}px)`;
      titlebar.style.setProperty("--reviewer-title-end", `${titleEnd}px`);
    };
    const measure = () => {
      const bounds = body.getBoundingClientRect();
      const positions = tracks.map((panel) => {
        const rect = panel?.getBoundingClientRect();
        return {
          left: (rect?.left ?? bounds.left) - bounds.left,
          width: rect?.width ?? 0,
        };
      });
      positionSwitch(bounds);
      setHeaderLayout({
        body: bounds.width,
        homeEnd: home.getBoundingClientRect().right - bounds.left,
        tracks: positions,
      });
      const write = positions[1];
      if (!drawerMotion.current)
        setDrawerBounds((previous) =>
          previous?.left === write.left && previous.width === write.width
            ? previous
            : write,
        );
    };
    const observer = new ResizeObserver(measure);
    for (const element of [body, home, control, controls, ...tracks]) {
      if (element) observer.observe(element);
    }
    measure();
    let frame = 0;
    if (sidebarTransitioning) {
      // The sidebar's CSS transition can advance before ResizeObserver runs.
      const followSidebar = () => {
        positionSwitch();
        frame = requestAnimationFrame(followSidebar);
      };
      frame = requestAnimationFrame(followSidebar);
    }
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [animatedPanels, sidebarTransitioning, trafficLightInset]);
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
      const savedFile = localStorage.getItem(
        `catalex-reviewer-file:${next.project.id}`,
      );
      const savedEntry = documents.files.find(
        (file) => file.relativePath === savedFile || file.id === savedFile,
      );
      const path = savedEntry?.relativePath;
      setReadingFile(
        path && next.project.review.files.includes(path) ? path : null,
      );
      const savedView = localStorage.getItem(
        `catalex-reviewer-content-view:${next.project.id}`,
      );
      setContentView(
        savedView === "paper" || savedView === "review" ? savedView : "split",
      );
      setContext(next);
      // A new review starts by choosing what to review.
      setFilesDialogOpen(next.project.review.files.length === 0);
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
        } catch {
          // A missing or invalid layout preference uses the Mini default.
        }
      }
      const drawer = mode === "half" || mode === "full" ? "half" : "mini";
      setChatPreference(drawer);
      setDrawerMode(drawer);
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
    if (!projectId) return;
    localStorage.setItem(`catalex-reviewer-file:${projectId}`, viewing);
    localStorage.setItem(
      `catalex-reviewer-content-view:${projectId}`,
      contentView,
    );
    localStorage.setItem(
      `catalex-reviewer-workspace:${projectId}`,
      workspaceMode,
    );
  }, [projectId, viewing, contentView, workspaceMode]);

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

  const pdfs = files.filter((file) => file.type === "pdf");
  const reviewFiles = reviewPaths.map(
    (path) =>
      files.find((item) => item.relativePath === path) ?? {
        id: path,
        name: path,
        relativePath: path,
        type: "pdf" as const,
        isDirty: false,
      },
  );
  const writeFiles = files.filter(
    (file) => !reviewPaths.includes(file.relativePath),
  );
  const saveReviewFiles = async (paths: string[]) => {
    if (!context) return;
    const review = await setReviewFiles(
      context.projectRoot,
      context.project.review,
      paths,
    );
    setContext({ ...context, project: { ...context.project, review } });
    // Show the main paper after the first choice, or when the viewed file
    // left the review.
    if (
      !reviewPaths.length ||
      (reviewPaths.includes(viewing) && !review.files.includes(viewing))
    ) {
      setReadingFile(null);
      setContentView((view) => (view === "review" ? "split" : view));
    }
  };
  const reviewFilesBusy = busy || !!workflow.running || !!workflow.acting;
  const freeformBusy = useAgentChatStore((state) =>
    state.tabs.some(
      (tab) => tab.isStreaming || tab.isSettling || tab.turnPhase,
    ),
  );
  const fileSaveBusy = useDocumentStore(
    (state) =>
      state.isSaving || state.hasPendingFileSave || state.isApplyingAgentDraft,
  );
  const roundsBusy = busy || !!workflow.running || freeformBusy || fileSaveBusy;
  // Workspace chat and its composer transfer remain available for future use.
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
      commit: () => changeChatDisplay(mode),
      enterDrawer: () => {
        setTransferPhase("drawer_enter");
        delay(() => {
          setTransferPhase("idle");
          setHidePanelComposer(false);
        }, COMPOSER_TRANSFER_TARGET_ENTER_MS);
      },
    });
  };
  const showRead = fullChat || contentView !== "review";
  const showReview = !fullChat && contentView !== "paper";
  const showEditor = showReview && freeform;
  const showGuided = showReview && !freeform;
  const visibleColumns = [showRead, showEditor, showGuided, fullChat];
  const layoutTarget = useMemo(
    () =>
      layoutWorkspaceColumns(
        [showRead, showEditor, showGuided, fullChat],
        splitRatio.current,
        25,
      ),
    [showRead, showEditor, showGuided, fullChat],
  );
  useLayoutEffect(() => {
    const group = panels.current;
    if (!group) return;
    if (!appliedLayout.current || !workspaceMotionEnabled()) {
      if (layoutMotion.isAnimatingRef.current) layoutMotion.stop();
      group.setLayout(layoutTarget);
      layoutMotion.applyOpacity(layoutTarget);
      finishLayoutMotion();
    } else {
      layoutMotion.animate(group.getLayout(), layoutTarget);
    }
    appliedLayout.current = layoutTarget;
  }, [
    layoutTarget,
    layoutMotion.animate,
    layoutMotion.applyOpacity,
    layoutMotion.isAnimatingRef,
    layoutMotion.stop,
    finishLayoutMotion,
  ]);

  const selectWorkspaceMode = (
    mode: ReviewerWorkspaceMode,
    onCommit?: () => void,
  ) => {
    if (mode === workspaceMode) {
      onCommit?.();
      return;
    }
    if (pendingModeCommit.current || modeMotion !== "idle") return;
    const commit = () => {
      transferId.current++;
      for (const timer of transferTimers.current) clearTimeout(timer);
      transferTimers.current = [];
      setTransferPhase("idle");
      setHidePanelComposer(false);
      if (expandedPanel === "reviewer-review") setExpandedPanel(null);
      if (mode === "guided") {
        const document = useDocumentStore.getState();
        document.setPdfSelectionContext(null);
        document.setCommentSelectionContext(null);
      }
      setWorkspaceMode(mode);
      onCommit?.();
    };
    if (!showReview || !workspaceMotionEnabled()) {
      commit();
    } else if (
      workspaceBody.current?.querySelector("[data-chat-drawer-panel]")
    ) {
      pendingModeCommit.current = commit;
      setModeMotion("exit");
    } else {
      commit();
      setModeMotion("panels");
    }
  };

  useEffect(() => {
    if (modeMotion === "idle") {
      const file = pendingWriteFile.current;
      pendingWriteFile.current = null;
      if (file) openFileRef.current(file);
      return;
    }
    if (modeMotion === "panels") return;
    const drawer = workspaceBody.current?.querySelector(
      "[data-chat-drawer-panel]",
    );
    const layer =
      modeMotion === "composer"
        ? drawer?.querySelector("[data-chat-composer-shell]")
        : drawer;
    return afterDrawerMotion(layer, () => {
      if (modeMotion === "exit") {
        pendingModeCommit.current?.();
        pendingModeCommit.current = null;
        setModeMotion("panels");
      } else {
        setModeMotion(modeMotion === "reveal" && drawer ? "composer" : "idle");
      }
    });
  }, [modeMotion]);

  const drawerPhase = {
    isExiting: modeMotion === "exit",
    introPreparing: modeMotion === "panels",
    introRevealActive: modeMotion === "reveal",
    composerTransferPhase:
      modeMotion === "composer"
        ? "drawer_enter"
        : modeMotion === "panels" || modeMotion === "reveal"
          ? "drawer_enter_prep"
          : "idle",
  } as const;
  const rememberSplitRatio = () => {
    if (layoutMotion.isAnimatingRef.current) return;
    const occupied = panels.current?.getLayout().filter((size) => size > 0.01);
    if (occupied?.length === 2) splitRatio.current = occupied[0];
  };
  const resizeHandleEvents = {
    onDragging: (dragging: boolean) => {
      if (!dragging) rememberSplitRatio();
    },
    onKeyUp: rememberSplitRatio,
  };
  const resetWritingSplit = (event: MouseEvent<unknown>) => {
    const group = panels.current;
    if (
      event.target !== event.currentTarget ||
      !group ||
      !showReview ||
      modeMotion !== "idle" ||
      layoutMotion.isAnimatingRef.current
    )
      return;
    splitRatio.current = WORKSPACE_EVEN_SPLIT;
    const even = layoutWorkspaceColumns(visibleColumns, splitRatio.current, 25);
    if (workspaceMotionEnabled()) layoutMotion.animate(group.getLayout(), even);
    else group.setLayout(even);
  };
  const layoutSettled =
    !layoutMotion.isAnimating && appliedLayout.current === layoutTarget;
  const maximumPanelSize = (index: number) =>
    layoutSettled && !visibleColumns[index] ? 0 : 100;
  const minimumPanelSize = (index: number) =>
    layoutSettled &&
    visibleColumns[index] &&
    visibleColumns.filter(Boolean).length > 1
      ? headerLayout.body
        ? getSplitMinSize(headerLayout.body - WORKSPACE_SPLIT_HANDLE_WIDTH)
        : 25
      : 0;
  const readSelection = showRead ? readEntry?.id : undefined;
  const writeSelection = showEditor ? writeFile?.id : undefined;
  const readOwnsShortcut = (target: EventTarget | null) =>
    showRead &&
    (!showReview ||
      !writeProposal ||
      (target instanceof Node && !!fileSurface.current?.contains(target)));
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
            <ReviewerPdfPreview
              layoutAnimating={
                layoutMotion.isAnimating && !!pdfLayoutTargets?.pdf
              }
              key={viewing}
              layoutTarget={pdfLayoutTargets?.pdf}
              standalonePdfData={pdf}
              standaloneRootFileId={viewing}
              reviewer={reviewerPdf}
              aiEnabled={freeform}
              pageNavigation={pdfNavigation}
              onReadingPositionChange={handleOutlinePosition}
            />
          ) : (
            !error && (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                {viewing ? "Opening PDF…" : "Open a file to read."}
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
      modes={["mini", "half"]}
      disabled={transferPhase !== "idle"}
      onChange={selectChatDisplay}
    />
  );
  const renderWorkspace = (cards: ReactNode, reviewHeader: ReactNode) => {
    // Guided mounts its drawer inside the stage editor card.
    const drawer = freeform && !fullChat && (
      <AgentChatDrawer
        {...drawerPhase}
        displayControl={chatDisplayControls}
        composerTransferPhase={
          modeMotion === "idle" &&
          (transferPhase === "drawer_exit" ||
            transferPhase === "drawer_enter_prep" ||
            transferPhase === "drawer_enter")
            ? transferPhase
            : drawerPhase.composerTransferPhase
        }
        open={chatDisplayMode === "half"}
        onOpenChange={(open) => changeChatDisplay(open ? "half" : "mini")}
        preferredHeight={drawerHeight}
        onHeightChange={setDrawerHeight}
      />
    );

    return (
      <main
        className="flex h-full flex-col pr-3 pl-2"
        data-testid="reviewer-project"
        data-reviewer-mode-transition={modeMotion}
      >
        <WorkspaceTitlebar
          workspaceChat={fullChat}
          dragRegion
          data-reviewer-layout-controls
        >
          <div
            ref={homeControl}
            className="flex shrink-0"
            style={{ marginLeft: trafficLightInset + 8 }}
          >
            <ProjectHomeButton
              onClick={() => void closeProject()}
              disabled={busy}
            />
          </div>
          {headerLayout.tracks.map(({ left, width }, index) => {
            const visible = visibleColumns[index];
            if (!width || (!visible && !layoutMotion.isAnimating)) return null;
            const start = Math.max(left, headerLayout.homeEnd + 8);
            const read = index === 0;
            return (
              <div
                key={index}
                className="@container/file-switcher absolute inset-y-0 flex min-w-0 items-center overflow-hidden"
                style={{
                  left: start,
                  right: "calc(100% - var(--reviewer-title-end, 0px))",
                  maxWidth: Math.max(0, left + width - start),
                }}
                inert={!visible}
              >
                {index === 3 ? (
                  <WorkspaceChatTitle
                    title={activeChatTitle}
                    provider={activeChatProvider}
                  />
                ) : index === 2 ? (
                  <div className="flex min-w-0 max-w-full items-center">
                    {reviewHeader}
                  </div>
                ) : (
                  <WorkspaceFileSwitcher
                    fileId={read ? (readEntry?.id ?? viewing) : writeFile?.id}
                    files={read ? reviewFiles : writeFiles}
                    label={read ? "Viewed file" : "Writing file"}
                    marker={
                      read
                        ? (file) => {
                            const index = reviewPaths.indexOf(
                              file.relativePath,
                            );
                            return index === 0 ? "Main" : String(index + 1);
                          }
                        : undefined
                    }
                    action={
                      read
                        ? {
                            label: "Configure files",
                            icon: Settings2Icon,
                            disabled: !context || reviewFilesBusy,
                            onSelect: () => setFilesDialogOpen(true),
                            refresh: freeform ? undefined : fileRefresh.refresh,
                          }
                        : undefined
                    }
                    onSelect={openFile}
                  />
                )}
              </div>
            );
          })}
          <div ref={viewSwitch} className="absolute z-10 w-max">
            <WorkspaceContentSwitch
              options={reviewerContentViews}
              selected={contentView}
              onChange={setContentView}
              workspaceView={{
                assistantMode: workspaceMode,
                chatLayout: "drawer",
              }}
            />
          </div>
          <div
            ref={rightControls}
            className="ml-auto flex h-full shrink-0 items-center gap-2"
          >
            <WorkspaceHistoryControl />
            <ExternalAppSelector
              size="compact"
              filePath={writeFile?.relativePath}
            />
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
                onClick={toggleSidebar}
              >
                <PanelRightIcon className="size-3.5" />
              </Button>
            </Hint>
          </div>
        </WorkspaceTitlebar>
        <div
          className={`flex min-h-0 flex-1 ${sidebarCollapsed ? "-mr-1" : ""}`}
        >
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
                  if (adjusted !== sizes) panels.current?.setLayout(adjusted);
                }}
              >
                <Panel
                  id="reviewer-file"
                  order={0}
                  minSize={minimumPanelSize(0)}
                  defaultSize={layoutTarget[0]}
                >
                  <div
                    ref={fileSurface}
                    className="relative h-full min-h-0"
                    hidden={!showRead && !layoutMotion.isAnimating}
                    inert={!showRead}
                    data-workspace-column="preview"
                  >
                    <div className="flex h-full min-h-0 flex-col">
                      <AgentFileReview
                        file={readEntry ?? null}
                        change={showRead ? readProposal : null}
                        viewer={paper}
                        shouldHandleShortcut={readOwnsShortcut}
                      />
                    </div>
                  </div>
                </Panel>
                <WorkspacePanelResizeHandle
                  {...resizeHandleEvents}
                  onDoubleClick={resetWritingSplit}
                  aria-label="Resize review writing pane"
                  collapsed={!(showRead && (showReview || fullChat))}
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-editor"
                  order={1}
                  minSize={minimumPanelSize(1)}
                  maxSize={maximumPanelSize(1)}
                  defaultSize={layoutTarget[1]}
                >
                  <div
                    ref={editorSurface}
                    className="relative h-full min-h-0 overflow-hidden"
                    hidden={!showEditor && !layoutMotion.isAnimating}
                    inert={!showEditor}
                    data-reviewer-workspace={freeform ? "writing" : undefined}
                    data-workspace-column={freeform ? "editor" : undefined}
                  >
                    {(freeform || modeMotion === "panels") &&
                      (writeFile ? (
                        <AgentFileReview
                          file={writeFile}
                          change={
                            showEditor &&
                            (writeProposal?.binary ||
                              writeFile.isBinary ||
                              writeFile.type === "image" ||
                              writeFile.type === "pdf")
                              ? (writeProposal ?? null)
                              : null
                          }
                          shouldHandleShortcut={(target) =>
                            !readProposal || !readOwnsShortcut(target)
                          }
                        >
                          {({ current, incoming }) => (
                            <LatexEditor
                              expansion={expandPanel("editor", "Editor")}
                              assistantMode="duet"
                              chatLayout="drawer"
                              suppressToolbar
                              layoutAnimating={layoutMotion.isAnimating}
                              layoutTarget={pdfLayoutTargets?.editor}
                              reviewer={{
                                projectId,
                                commentScope,
                                guided: false,
                                textDecisionShortcut:
                                  showRead && showEditor && readProposal
                                    ? (target) => !readOwnsShortcut(target)
                                    : undefined,
                              }}
                              agentFileReviewContent={
                                <div className="grid h-full auto-rows-fr">
                                  {current}
                                  {incoming}
                                </div>
                              }
                              selectionAiEnabled
                            />
                          )}
                        </AgentFileReview>
                      ) : (
                        <WorkspacePanel className="grid h-full place-items-center text-muted-foreground text-sm">
                          Open a file to write your review.
                        </WorkspacePanel>
                      ))}
                  </div>
                </Panel>
                <WorkspacePanelResizeHandle collapsed />
                <Panel
                  id="reviewer-discussion"
                  order={2}
                  minSize={minimumPanelSize(2)}
                  maxSize={maximumPanelSize(2)}
                  defaultSize={layoutTarget[2]}
                >
                  <div
                    ref={reviewSurface}
                    className="relative h-full min-h-0 overflow-hidden"
                    hidden={!showGuided && !layoutMotion.isAnimating}
                    inert={!showGuided}
                    data-reviewer-workspace={
                      freeform ? undefined : "discussion"
                    }
                  >
                    {(!freeform || modeMotion === "panels") && cards}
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
                  maxSize={maximumPanelSize(3)}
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
              {drawer && (
                <div
                  className="pointer-events-none absolute inset-y-0 z-20"
                  hidden={!showReview}
                  inert={!showReview}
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
            transitioning={sidebarTransitioning}
            onToggle={toggleSidebar}
          >
            <aside
              className="flex h-full min-h-0 flex-col bg-background text-sidebar-foreground"
              aria-label="Review sidebar"
            >
              <div className="shrink-0 py-1.5">
                <AssistantModeSwitch
                  assistantMode={workspaceMode}
                  onAssistantModeChange={selectWorkspaceMode}
                  disabled={modeMotion !== "idle"}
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
                    wideActions
                    title="Review"
                    icon={<ListIcon className="size-3.5" />}
                    actions={
                      sourceRoot && (
                        <ReviewerRounds
                          root={sourceRoot}
                          busy={roundsBusy}
                          reopen={() => reopenProject(sourceRoot)}
                        />
                      )
                    }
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
                  className={freeform ? "overflow-hidden" : "invisible"}
                  height={sectionHeights.files}
                  transitionDuration={resizing ? "0ms" : undefined}
                  onResize={
                    !sidebarFilesCollapsed && primarySidebarSection !== "files"
                      ? filesSize.startResize
                      : undefined
                  }
                >
                  <EditableSidebarFiles
                    collapsible
                    className="h-full"
                    showTopBorder={!freeform || sidebarSessionsActive}
                    reviewPaths={reviewPaths}
                    readFileId={readSelection}
                    writeFileId={writeSelection}
                    onSelectFile={openFile}
                    commentScope={commentScope ?? undefined}
                    collapsed={sidebarFilesCollapsed}
                    onToggleCollapse={() =>
                      setFilesCollapsed((value) =>
                        canCollapseSidebarSection(value) ? !value : value,
                      )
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
                      !viewing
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
                      ) {
                        setContentView((view) =>
                          view === "review" ? "split" : view,
                        );
                        setOutlineNavigation({
                          source: pdf,
                          id: ++navigationId.current,
                          page: item.page,
                          y: item.y,
                        });
                      }
                    }}
                  />
                </SidebarSectionFrame>
              </div>
              {commentScope && (
                <CommentVisibilitySection
                  commentScope={commentScope}
                  hidePreviewToggle
                />
              )}
              <SidebarUtilityControls />
            </aside>
          </ProjectSidebarPanel>
        </div>
      </main>
    );
  };
  const choosePaper = context && !context.project.review.mainPdf && (
    <WorkspacePanel className="flex min-h-0 flex-1 flex-col">
      <section className="m-auto flex max-w-sm flex-col items-start gap-4 p-6">
        <h1 className="font-medium">Choose the files to review</h1>
        <Button disabled={busy} onClick={() => setFilesDialogOpen(true)}>
          Choose files
        </Button>
      </section>
    </WorkspacePanel>
  );
  const workspace = (
    <ReferenceLinks reviewId={reviewId}>
      <ReviewFilesDialog
        fileRefresh={fileRefresh}
        open={filesDialogOpen && !!context}
        pdfs={pdfs.map((file) => file.relativePath)}
        selected={reviewPaths}
        onSave={saveReviewFiles}
        onClose={() => setFilesDialogOpen(false)}
      />
      <ReviewerWorkflowPanel
        controller={workflow}
        chatDisplay={{
          mode: chatDisplayMode,
          height: drawerHeight,
          onChange: changeChatDisplay,
        }}
        chatHidden={freeform}
        drawerMotion={drawerPhase}
        expansion={panelExpansion("reviewer-review", "Review")}
        setup={discussion ?? (choosePaper || undefined)}
        renderWorkspace={renderWorkspace}
      />
    </ReferenceLinks>
  );
  return (
    <HistoryWorkspace commentScope={commentScope ?? undefined}>
      {workspace}
    </HistoryWorkspace>
  );
}
