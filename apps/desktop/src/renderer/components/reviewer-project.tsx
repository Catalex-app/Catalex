import { AgentFileReview } from "./workspace/editor/agent-file-review";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import {
  REVIEWER_REFERENCE_EVENT,
  type ReviewerReferenceRequest,
} from "@/lib/reviewer-references";
import { REVIEW_STEPS } from "@/lib/reviewer-workflow";
import { ReferenceLinks } from "./agent-chat/markdown-renderer";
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
import { WorkspaceFileTabs } from "./workspace/editor/editor-toolbar";
import { FilePreview } from "./workspace/editor/file-preview";
import { ImagePreview } from "./workspace/editor/image-preview";
import { MarkdownEditor } from "./workspace/editor/markdown-editor";
import { PdfFileIcon } from "@/components/ui/pdf-file-icon";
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
import {
  FileTextIcon,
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
  flushReviewCommentDrafts,
  reviewerProjectCommentScope,
} from "@/components/workspace/editor/inline-comment-storage";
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
import { ProjectSidebarPanel } from "@/components/workspace/project-sidebar-panel";
import {
  WorkspacePanel,
  WorkspacePanelResizeHandle,
} from "@/components/workspace/workspace-panel";
import {
  CommentVisibilitySection,
  EditableSidebarFiles,
  SidebarUtilityControls,
  useBottomSectionResize,
} from "@/components/workspace/sidebar";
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
import { Hint } from "@/components/ui/tooltip";

const reviewerWorkspaceModes = [
  { id: "guided", label: "Guided" },
  { id: "freeform", label: "Freeform" },
] as const;

type ReviewerWorkspaceMode = (typeof reviewerWorkspaceModes)[number]["id"];
const reviewerContentViews = [
  { value: "paper", label: "Paper", icon: PdfFileIcon },
  { value: "split", label: "Split", icon: SplitSquareHorizontalIcon },
  { value: "review", label: "Review", icon: FileTextIcon },
] as const;
type ReviewerContentView = (typeof reviewerContentViews)[number]["value"];
const noReviewPaths: string[] = [];
type ReviewerHeaderLayout = [reviewWidth: number, chatWidth: number];

function reviewerHeaderLayout(layout: number[]): ReviewerHeaderLayout {
  return [layout[1], layout[2]];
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
  const [context, setContext] = useState<ReviewerContext | null>(null);
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const viewing = readingFile ?? context?.project.review.mainPdf ?? "";
  const [contentView, setContentView] = useState<ReviewerContentView>("split");
  const [imageScale, setImageScale] = useState(1);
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
  const panels = useRef<ImperativePanelGroupHandle>(null);
  const splitRatio = useRef(55);
  const fileSurface = useRef<HTMLDivElement>(null);
  const reviewSurface = useRef<HTMLDivElement>(null);
  const chatSurface = useRef<HTMLDivElement>(null);
  const appliedLayout = useRef<number[] | null>(null);
  const closingChat = useRef(false);
  const animatedPanels = useMemo(
    () => [
      { index: 0, ref: fileSurface },
      { index: 1, ref: reviewSurface },
      { index: 2, ref: chatSurface },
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
      closingChat.current = from[2] > 0 && to[2] === 0;
      const fromHeader = headerLayoutRef.current;
      const toHeader = reviewerHeaderLayout(to);
      if (fromHeader[0] !== toHeader[0] || fromHeader[1] !== toHeader[1])
        headerMotion.current = { from: fromHeader, to: toHeader };
      const fromDrawer = drawerBoundsRef.current;
      const nextAnchor = to.map((size) => size > 0.01).lastIndexOf(true);
      // A different rightmost pane inherits the drawer's rendered position.
      if (
        fromDrawer &&
        from[2] <= 0.01 &&
        to[2] === 0 &&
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
  const openFileIds = useDocumentStore((state) => state.openFileIds);
  const closeOpenFile = useDocumentStore((state) => state.closeOpenFile);
  const reviewPaths = context?.project.review.files ?? noReviewPaths;
  const opensForWriting = useCallback(
    (file: NonNullable<typeof writeEntry>) =>
      freeform &&
      file.type !== "pdf" &&
      file.type !== "image" &&
      !file.isBinary &&
      !reviewPaths.includes(file.relativePath),
    [freeform, reviewPaths],
  );
  const writeFile =
    writeEntry && opensForWriting(writeEntry) ? writeEntry : null;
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
      const documents = useDocumentStore.getState();
      const file = documents.files.find((item) => item.relativePath === path);
      if (!file) return;
      if (opensForWriting(file)) {
        if (documents.activeFileId !== file.id)
          documents.setActiveFile(file.id);
        setContentView((view) => (view === "paper" ? "split" : view));
      } else {
        if (viewing !== file.relativePath) {
          documents.setCommentSelectionContext(null);
          setImageScale(1);
          setReadingFile(file.relativePath);
        }
        documents.openFileInBackground(file.id);
        setContentView((view) => (view === "review" ? "split" : view));
      }
    },
    [opensForWriting, viewing],
  );

  const projectId = context?.project.id;
  const reviewId = context?.project.review.id;
  const sourceRoot = context?.projectRoot;
  const mainPdf = context?.project.review.mainPdf;
  const commentScope =
    projectId && sourceRoot
      ? reviewerProjectCommentScope(sourceRoot, projectId)
      : null;
  useEffect(() => {
    if (commentScope)
      return registerReviewerWorkflowFlush(() =>
        flushReviewCommentDrafts(commentScope),
      );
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
      viewFile(file);
      setOutlineNavigation(undefined);
      setSourceNavigation({
        file,
        page,
        y,
        reference,
        id: ++navigationId.current,
      });
    },
    [files, viewFile],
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
      (step) => step.id === workflow.workflow?.viewingStep && step.hasPrompts,
    );
  const reviewerPdf: ReviewerPdfControls = {
    projectId,
    commentScope,
    guided: !freeform,
    onSendSelection: guidedHasChat
      ? (selection) => workflow.addPaperContext(viewing, selection)
      : undefined,
    onSendComment: guidedHasChat
      ? (comment) => {
          const region = comment.pdf?.regions[0];
          if (region)
            workflow.addPaperContext(viewing, {
              pageNumber: region.page,
              pdfX: region.x,
              pdfY: region.y,
              text: comment.text || comment.pdf!.text,
            });
        }
      : undefined,
  };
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
    fullChat || closingChat.current || !!appliedLayout.current?.[2];
  const showFileTabs = freeform && !fullChat;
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
      const savedFile = localStorage.getItem(
        `catalex-reviewer-file:${next.project.id}`,
      );
      const savedEntry = documents.files.find(
        (file) => file.relativePath === savedFile || file.id === savedFile,
      );
      const readId = savedEntry?.id ?? next.project.review.mainPdf;
      if (readId) documents.openFileInBackground(readId);
      setReadingFile(savedEntry?.relativePath ?? null);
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
  }, [projectId, viewing, contentView]);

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
  // Guided lists the main file, then the other files under review in their
  // order, then the viewed file when it is supporting material opened from
  // the sidebar.
  const reviewFiles = reviewPaths.flatMap((path) => {
    const file = files.find((item) => item.relativePath === path);
    return file ? [file] : [];
  });
  // A missing main paper leaves its group out instead of promoting another file.
  const mainPath = context?.project.review.mainPdf;
  const guidedFileGroups = [
    {
      label: "Main file",
      files: reviewFiles.filter((file) => file.relativePath === mainPath),
    },
    {
      label: "Other files",
      files: reviewFiles.filter((file) => file.relativePath !== mainPath),
    },
    {
      label: "Viewed file",
      files: readEntry && !reviewPaths.includes(viewing) ? [readEntry] : [],
    },
  ].filter((group) => group.files.length > 0);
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
      const main = files.find((file) => file.relativePath === review.mainPdf);
      if (main) viewFile(main.relativePath);
    }
  };
  const reviewFilesBusy = busy || !!workflow.running || !!workflow.acting;
  const standalonePdf = viewing.toLowerCase().endsWith(".pdf");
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
  const visibleColumns = [showRead, showReview, fullChat];
  const layoutTarget = useMemo(
    () =>
      layoutWorkspaceColumns(
        [showRead, showReview, fullChat],
        splitRatio.current,
        25,
      ),
    [showRead, showReview, fullChat],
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
    const parent = workspaceBody.current;
    const anchor = reviewSurface.current;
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
  }, []);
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
  const rightHeaderShare = (freeform ? 0 : reviewHeaderWidth) + chatHeaderWidth;
  const rightHeaderWidth = Math.min(
    Math.max(0, headerSize.row - trafficLightInset - 245),
    Math.max(0, ((headerSize.body - 8) * rightHeaderShare) / 100),
  );
  const readSelection = showRead ? readEntry?.id : undefined;
  const writeSelection = showReview ? writeFile?.id : undefined;
  const selectFile = (id: string) => {
    const file = files.find((file) => file.id === id);
    if (file) {
      setError(null);
      viewFile(file.relativePath);
    }
  };
  useLayoutEffect(() => {
    if (!freeform) return;
    useDocumentStore.setState({
      openFileInSlot: (id) => {
        const file = useDocumentStore
          .getState()
          .files.find((file) => file.id === id);
        if (!file) return;
        if (fullChat && opensForWriting(file)) selectChatDisplay("half");
        setError(null);
        viewFile(file.relativePath);
      },
    });
    return () => useDocumentStore.setState({ openFileInSlot: undefined });
  });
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
              layoutTarget={pdfLayoutTargets?.pdf}
              standalonePdfData={pdf}
              standaloneRootFileId={viewing}
              reviewer={reviewerPdf}
              aiEnabled={freeform}
              pageNavigation={pdfNavigation}
              onReadingPositionChange={handleOutlinePosition}
            />
          ) : readEntry?.type === "image" ? (
            <ImagePreview
              key={readEntry.id}
              file={readEntry}
              scale={imageScale}
              onScaleChange={setImageScale}
            />
          ) : readEntry?.isBinary ? (
            <FilePreview file={readEntry} />
          ) : readEntry?.content !== undefined && !standalonePdf ? (
            <MarkdownEditor
              key={readEntry.id}
              ariaLabel={readEntry.relativePath}
              value={readEntry.content}
              onChange={() => {}}
              plainText
              disabled
            />
          ) : (
            !error && (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                {standalonePdf ? (
                  "Opening PDF…"
                ) : readEntry ? (
                  <Button
                    variant="outline"
                    onClick={() =>
                      void useDocumentStore
                        .getState()
                        .loadFileContent(readEntry.id)
                    }
                  >
                    Open Anyway
                  </Button>
                ) : (
                  "Open a file to read."
                )}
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
        className="flex h-full flex-col pr-3 pl-2"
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
                  {!freeform && (
                    <div
                      className="absolute inset-0 flex min-w-0 items-center px-2"
                      inert={!showReview}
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
                  trailing={
                    <WorkspaceContentSwitch
                      options={reviewerContentViews}
                      selected={contentView}
                      onChange={setContentView}
                      workspaceView={{
                        assistantMode: workspaceMode,
                        chatLayout: "drawer",
                      }}
                    />
                  }
                >
                  <div className="mr-2 flex shrink-0 items-center gap-0.5">
                    <ProjectHomeButton
                      onClick={() => void closeProject()}
                      disabled={busy}
                    />
                  </div>
                  <div className="flex h-full min-w-0 flex-auto items-center gap-2">
                    {showFileTabs ? (
                      <div className="h-full min-w-0 flex-1">
                        <WorkspaceFileTabs
                          files={files}
                          activeFileId={writeSelection ?? readSelection ?? ""}
                          secondaryActiveFileId={readSelection}
                          openFileIds={openFileIds}
                          onSelectFile={selectFile}
                          onCloseFile={closeOpenFile}
                        />
                      </div>
                    ) : (
                      <div className="@container/file-switcher w-[280px] min-w-0 shrink overflow-hidden">
                        <WorkspaceFileSwitcher
                          fileId={readEntry?.id}
                          files={
                            freeform
                              ? files
                              : guidedFileGroups.flatMap((group) => group.files)
                          }
                          groups={freeform ? fileGroups : guidedFileGroups}
                          label="Viewed file"
                          action={
                            freeform
                              ? undefined
                              : {
                                  label: "Configure files",
                                  icon: Settings2Icon,
                                  disabled: !context || reviewFilesBusy,
                                  onSelect: () => setFilesDialogOpen(true),
                                }
                          }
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
                    data-workspace-column={standalonePdf ? "preview" : "editor"}
                  >
                    <div className="flex h-full min-h-0 flex-col">
                      <AgentFileReview
                        file={readEntry ?? null}
                        change={showRead ? readProposal : null}
                        viewer={paper}
                      />
                    </div>
                  </div>
                </Panel>
                <WorkspacePanelResizeHandle
                  {...resizeHandleEvents}
                  aria-label="Resize review writing pane"
                  collapsed={!(showRead && (showReview || fullChat))}
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-discussion"
                  order={1}
                  minSize={minimumPanelSize(1)}
                  defaultSize={layoutTarget[1]}
                >
                  <div
                    ref={reviewSurface}
                    className="relative h-full min-h-0"
                    hidden={!showReview && !layoutMotion.isAnimating}
                    inert={!showReview}
                    data-reviewer-workspace={
                      freeform ? "writing" : "discussion"
                    }
                    data-workspace-column={freeform ? "editor" : undefined}
                  >
                    {!freeform ? (
                      cards
                    ) : writeFile ? (
                      <LatexEditor
                        expansion={expandPanel("editor", "Editor")}
                        assistantMode="duet"
                        chatLayout="drawer"
                        suppressToolbar
                        layoutAnimating={layoutMotion.isAnimating}
                        selectionAiEnabled
                      />
                    ) : (
                      <WorkspacePanel className="grid h-full place-items-center text-muted-foreground text-sm">
                        Open a file to write your review.
                      </WorkspacePanel>
                    )}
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
                  order={2}
                  minSize={minimumPanelSize(2)}
                  defaultSize={layoutTarget[2]}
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
                    if (mode === "guided") {
                      const document = useDocumentStore.getState();
                      document.setPdfSelectionContext(null);
                      document.setCommentSelectionContext(null);
                    }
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
                  <EditableSidebarFiles
                    collapsible
                    className="h-full"
                    showTopBorder={!freeform || sidebarSessionsActive}
                    reviewPaths={reviewPaths}
                    readFileId={readSelection}
                    writeFileId={writeSelection}
                    onSelectFile={(id) =>
                      (
                        useDocumentStore.getState().openFileInSlot ?? selectFile
                      )(id)
                    }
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
                      !standalonePdf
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
  return (
    <ReferenceLinks reviewId={reviewId}>
      <ReviewFilesDialog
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
        expansion={panelExpansion("reviewer-review", "Review")}
        setup={discussion ?? (choosePaper || undefined)}
        renderWorkspace={renderWorkspace}
      />
    </ReferenceLinks>
  );
}
