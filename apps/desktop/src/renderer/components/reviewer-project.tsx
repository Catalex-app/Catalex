import {
  useSidebarExtensions,
  type SidebarExtension,
} from "@/lib/extensions/sidebar-sections";
import { SidebarMotion } from "./workspace/sidebar-motion";
import {
  REVIEWER_REFERENCE_EVENT,
  type ReviewerReferenceRequest,
} from "@/lib/reviewer-references";
import { isTextStage, reviewStageStatus } from "@/lib/reviewer-workflow";
import { ReferenceLinks } from "./agent-chat/markdown-renderer";
import {
  afterDrawerMotion,
  workspaceMotionEnabled,
} from "./agent-chat/drawer-motion";
import { findCurrentPdfOutlineLine } from "@/lib/mupdf/pdf-outline";
import { SidebarOutline } from "./workspace/sidebar-outline";
import { ExternalAppSelector } from "./workspace/external-app-selector";
import { GitActionsControl } from "./workspace/git-actions-control";
import { GitFileConflictView } from "./workspace/editor/git-file-conflict-view";
import { GitReviewFileNavigation } from "./workspace/git-review-file-navigation";
import {
  useReviewFileNavigation,
  useWorkspaceGitConflicts,
} from "./workspace/use-workspace-git-conflicts";
import { GIT_STATS_REFRESH_EVENT } from "./workspace/use-sidebar-git-status";
import { getOrOpenDocument } from "@/lib/mupdf/pdf-doc-cache";
import { getMupdfClient } from "@/lib/mupdf/mupdf-client";
import type { PdfOutlineItem } from "@/lib/mupdf/types";
import {
  WorkspaceContentSwitch,
  WorkspaceFileSwitcher,
  WorkspacePanelGroup,
  WorkspaceComparisonColumn,
  WorkspaceTitlebar,
} from "./workspace/workspace-shell";
import {
  layoutWorkspaceColumns,
  getSplitMinSize,
  WORKSPACE_EVEN_SPLIT,
  WORKSPACE_SPLIT_HANDLE_WIDTH,
} from "./workspace/workspace-layout-state";
import { AssistantModeSwitch } from "./workspace/assistant-mode-switch";
import type { ChatDisplayMode } from "./agent-chat/agent-chat-drawer";
import { LatexEditor } from "./workspace/editor/latex-editor";
import {
  getCommentDraft,
  setCommentDraft,
} from "@/components/workspace/editor/comment-draft-history";
import { createStore, useStore } from "zustand";
import { createPortal } from "react-dom";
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
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  GlassesIcon,
  ListChecksIcon,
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
import { switchReviewerAgentRound } from "@/lib/reviewer-agent-runtime";
import { ReviewerRounds } from "./reviewer-rounds";
import { listen } from "@/lib/desktop/event";
import { openPdfSource, type PdfSource } from "@/lib/mupdf/pdf-source";
import {
  setReviewFiles,
  type ReviewerProject,
  type ReviewRoundSwitch,
} from "@/lib/reviewer-project";
import {
  ReviewFilesDialog,
  ReviewFilesForm,
} from "@/components/review-files-dialog";
import { useDocumentStore } from "@/stores/document-store";
import { useSettingsStore } from "@/stores/settings-store";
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
import {
  COMMENT_PATHS_CHANGED_EVENT,
  remapCommentPath,
  type CommentPathChange,
} from "@/components/workspace/editor/comment-paths";
import {
  ReviewerStageProposalContext,
  useReviewerStageProposalInput,
  useReviewerWorkflow,
  type ReviewerWorkflowController,
} from "@/hooks/use-reviewer-workflow";
import {
  ReviewerWorkflowNavigation,
  ReviewerWorkflowPanel,
  reviewerArrow,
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
  CORE_SIDEBAR_SECTIONS,
  SidebarSectionFrame,
  allocateSidebarSectionHeights,
  sidebarSectionBaseHeight,
  sidebarStackClassName,
  useSidebarStackHeight,
  SidebarSectionBody,
  SidebarSectionHeader,
} from "@/components/workspace/sidebar-layout";
import { ProjectHomeButton } from "@/components/window-titlebar";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";

type ReviewerWorkspaceMode = "guided" | "freeform";
type ModeMotion = "idle" | "exit" | "panels" | "reveal" | "composer";

const reviewerContentViews = [
  { value: "paper", label: "Paper", icon: GlassesIcon },
  { value: "split", label: "Split", icon: SplitSquareHorizontalIcon },
  { value: "review", label: "Review", icon: ListChecksIcon },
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
}: {
  reviewNavigation?: ReactNode;
  discussion?: ReactNode;
} = {}) {
  const [preferredMode, setWorkspaceMode] =
    useState<ReviewerWorkspaceMode>("guided");
  const [modeMotion, setModeMotion] = useState<ModeMotion>("idle");
  const pendingModeCommit = useRef<(() => void) | null>(null);
  const pendingWriteFile = useRef<string | null>(null);
  const [gitOperation, setGitOperation] = useState<string | null>(null);
  const [previewPaths, setPreviewPaths] = useState(() => new Set<string>());
  const workspaceMode = gitOperation ? "freeform" : preferredMode;
  const freeform = workspaceMode === "freeform";
  const appearanceMode = freeform ? "artisan" : "duet";
  const leavingWriting = !freeform && modeMotion === "panels";
  const beforeMerge = useRef<{ file: string; selectedConflict: boolean }>(null);
  const [drawerMode, setDrawerMode] = useState<"mini" | "half">("mini");
  const [drawerHeight, setDrawerHeight] = useState<number>();
  const [context, setContext] = useState<ReviewerContext | null>(null);
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const reviewPaths = context?.project.reviewFiles.paths ?? noReviewPaths;
  const viewing =
    readingFile === "" || (readingFile && reviewPaths.includes(readingFile))
      ? readingFile
      : (reviewPaths[0] ?? "");
  const [contentView, setContentView] = useState<ReviewerContentView>("split");
  const [filesDialogOpen, setFilesDialogOpen] = useState(false);
  const [needsReviewFiles, setNeedsReviewFiles] = useState(false);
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
  const sidebar = useRef<HTMLElement>(null);
  const sidebarTimer = useRef(0);
  useEffect(() => () => clearTimeout(sidebarTimer.current), []);
  const toggleSidebar = () => {
    if (workspaceMotionEnabled()) {
      clearTimeout(sidebarTimer.current);
      setSidebarTransitioning(true);
      sidebarTimer.current = window.setTimeout(
        () => setSidebarTransitioning(false),
        SIDEBAR_TOGGLE_ANIMATION_MS * 2,
      );
    }
    setSidebarCollapsed((value) => !value);
  };
  const panels = useRef<ImperativePanelGroupHandle>(null);
  const splitRatio = useRef(55);
  const fileSurface = useRef<HTMLDivElement>(null);
  const editorSurface = useRef<HTMLDivElement>(null);
  const incomingSurface = useRef<HTMLDivElement>(null);
  const reviewSurface = useRef<HTMLDivElement>(null);
  const appliedLayout = useRef<number[] | null>(null);
  const animatedPanels = useMemo(
    () => [
      { index: 0, ref: fileSurface },
      { index: 1, ref: editorSurface },
      { index: 2, ref: incomingSurface },
      { index: 3, ref: reviewSurface },
    ],
    [],
  );
  const {
    targets: pdfLayoutTargets,
    start: startPdfMotion,
    clear: clearPdfMotion,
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
  const trafficLightInset = useTrafficLightInset();
  const [resizing, setResizing] = useState(false);
  const filesSize = useBottomSectionResize(220, undefined, setResizing);
  const outlineSize = useBottomSectionResize(180, undefined, setResizing);
  const files = useDocumentStore(useMemo(createFileListSelector, []));
  const noOpenableReviewFiles = !reviewPaths.some((path) =>
    files.some((file) => file.relativePath === path && file.type === "pdf"),
  );
  const choosingFiles = Boolean(
    context && !gitOperation && (needsReviewFiles || noOpenableReviewFiles),
  );
  useEffect(() => {
    if (choosingFiles) setNeedsReviewFiles(true);
    if (choosingFiles || gitOperation) setFilesDialogOpen(false);
  }, [choosingFiles, gitOperation]);
  const readEntry = useDocumentStore((state) =>
    state.files.find((file) => file.relativePath === viewing),
  );
  const writeEntry = useDocumentStore((state) =>
    state.files.find((file) => file.id === state.activeFileId),
  );
  const writeFile =
    writeEntry && !reviewPaths.includes(writeEntry.relativePath)
      ? writeEntry
      : null;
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
  const stageProposals = useReviewerStageProposalInput(reviewId);
  const sourceRoot = context?.projectRoot;
  const reviewerExtensions = useSidebarExtensions(
    sourceRoot ?? null,
    true,
    "reviewer",
  );
  const [extensionHeights, setExtensionHeights] = useState<
    Record<string, number>
  >({});
  const sizeExtension = useCallback((key: string, height: number) => {
    setExtensionHeights((previous) =>
      previous[key] === height ? previous : { ...previous, [key]: height },
    );
  }, []);
  const {
    conflictPaths,
    fileConflict,
    conflictSplit,
    conflictEditorStyle,
    conflictView,
    closeIncoming,
  } = useWorkspaceGitConflicts(
    gitOperation ? (sourceRoot ?? null) : null,
    writeEntry?.relativePath ?? null,
  );
  const finishLayoutMotion = useCallback(
    (layout: number[]) => {
      closeIncoming(layout[2]);
      setModeMotion((phase) => (phase === "panels" ? "reveal" : phase));
    },
    [closeIncoming],
  );
  const layoutMotion = useWorkspaceLayoutAnimation({
    groupRef: panels,
    panels: animatedPanels,
    onStart: startPdfMotion,
    onStop: clearPdfMotion,
    onComplete: finishLayoutMotion,
  });
  const { pendingReviewFiles, reviewFileIndex, navigateReviewFile } =
    useReviewFileNavigation(
      conflictPaths,
      files,
      writeEntry?.id ?? "",
      useDocumentStore.getState().setActiveFile,
    );
  const activeReviewId = useRef<string>(undefined);
  const pendingRoundSwitch = useRef(false);
  const [switchingRound, setSwitchingRound] = useState(false);
  const [cardsTarget, setCardsTarget] = useState<HTMLDivElement | null>(null);
  const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null);
  const [navigationTarget, setNavigationTarget] =
    useState<HTMLDivElement | null>(null);
  const commentScope =
    projectId && sourceRoot
      ? reviewerProjectCommentScope(sourceRoot, projectId)
      : null;
  const sidebarStack = useSidebarStackHeight(Boolean(commentScope));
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
    if (gitOperation) {
      documents.setActiveFile(file.id);
    } else if (reviewPaths.includes(file.relativePath)) {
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
      if (pendingRoundSwitch.current || activeReviewId.current !== reviewId)
        return;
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
    [files, reviewId, reviewPaths],
  );
  useEffect(() => {
    const showReference = (event: Event) => {
      const reference = (event as CustomEvent<ReviewerReferenceRequest>).detail;
      if (reference.reviewId && reference.reviewId === activeReviewId.current)
        revealPaper(reference.file, reference.page, undefined, reference);
    };
    window.addEventListener(REVIEWER_REFERENCE_EVENT, showReference);
    return () =>
      window.removeEventListener(REVIEWER_REFERENCE_EVENT, showReference);
  }, [revealPaper]);
  const [panelState] = useState(() =>
    createStore<ReviewerPanelSnapshot | null>(() => null),
  );
  const paperPanel = useRef<ReviewerPanelSnapshot["paper"]>(null);
  const publishController = useCallback(
    (workflow: ReviewerWorkflowController | null) => {
      panelState.setState(
        workflow
          ? {
              paper: paperPanel.current,
              workflow,
              flush: flushReviewerWorkflowWrites,
              commentDrafts: { getCommentDraft, setCommentDraft },
            }
          : null,
        true,
      );
    },
    [panelState],
  );
  const guidedHasChat = useStore(panelState, (state) => {
    const workflow = state?.workflow.workflow;
    if (!workflow || freeform || switchingRound) return false;
    const stage = workflow.viewingStep;
    return stage === "freeDiscussion"
      ? reviewPaths.includes(viewing)
      : isTextStage(stage) && reviewStageStatus(workflow, stage) !== "locked";
  });
  const addPaperContext = useCallback<
    ReviewerWorkflowController["addPaperContext"]
  >(
    (file, selection, pinned) => {
      if (!pendingRoundSwitch.current && activeReviewId.current === reviewId)
        panelState
          .getState()
          ?.workflow.addPaperContext(file, selection, pinned);
    },
    [panelState, reviewId],
  );
  const livePaperSelection =
    guidedHasChat && contentView !== "paper" && !discussion;
  const paperPreview = useStore(panelState, (state) => {
    const context = state?.workflow.previewContext;
    return context?.badge.filePath === viewing && context.paper?.source === pdf
      ? context.paper?.regions
      : undefined;
  });
  useLayoutEffect(() => {
    addPaperContext(viewing, null, false);
  }, [addPaperContext, viewing, livePaperSelection]);
  const writingPath = writeEntry?.relativePath;
  const {
    embedded: reviewerPdf,
    detached: detachedReviewerPdf,
    editor: reviewerEditor,
    markdownView,
  } = useMemo(() => {
    const detached: ReviewerPdfControls = {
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
                regions: comment.pdf?.regions,
                source: pdf ?? undefined,
              });
          }
        : undefined,
    };
    const embedded: ReviewerPdfControls = livePaperSelection
      ? {
          ...detached,
          onPaperSelectionChange: (selection) =>
            addPaperContext(viewing, selection, false),
          onSendSelection: undefined,
        }
      : detached;
    return {
      detached,
      embedded,
      editor: { projectId, commentScope, guided: false },
      markdownView:
        !gitOperation && writingPath
          ? {
              preview: previewPaths.has(writingPath),
              toggle: () =>
                setPreviewPaths((previous) => {
                  const next = new Set(previous);
                  if (!next.delete(writingPath)) next.add(writingPath);
                  return next;
                }),
            }
          : null,
    };
  }, [
    projectId,
    commentScope,
    freeform,
    guidedHasChat,
    livePaperSelection,
    addPaperContext,
    viewing,
    pdf,
    gitOperation,
    writingPath,
    previewPaths,
  ]);
  const pdfNavigation =
    outlineNavigation?.source === pdf
      ? outlineNavigation
      : sourceNavigation?.file === viewing
        ? sourceNavigation
        : undefined;
  const [expandedPanel, setExpandedPanel] = useState<
    ReviewerPanelKind | "editor" | "incoming" | "starting" | null
  >(null);
  useLayoutEffect(() => {
    const paper = pdf
      ? {
          source: pdf,
          filePath: viewing,
          controls: detachedReviewerPdf,
          navigation: pdfNavigation,
        }
      : null;
    paperPanel.current = paper;
    panelState.setState((current) => current && { ...current, paper }, true);
  }, [panelState, pdf, viewing, detachedReviewerPdf, pdfNavigation]);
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
      !switchingRound &&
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
    if (mode !== "full") setDrawerMode(mode);
    if (height !== undefined) setDrawerHeight(height);
  };
  useEffect(() => {
    if (!projectId) return;
    localStorage.setItem(
      `catalex-reviewer-chat-layout:${projectId}`,
      JSON.stringify({
        mode: drawerMode,
        height: drawerHeight,
      }),
    );
  }, [projectId, drawerHeight, drawerMode]);
  const sidebarFilesCollapsed =
    filesCollapsed && (!freeform || !outlineCollapsed);
  // Like Author, the first open section fills the stack and the last open
  // section cannot collapse. Guided always keeps Review open.
  const primarySidebarSection = !freeform
    ? "review"
    : !sidebarFilesCollapsed
      ? "files"
      : "outline";
  const openSidebarSections =
    (freeform ? 0 : 1) +
    (freeform && !sidebarFilesCollapsed ? 1 : 0) +
    (outlineCollapsed ? 0 : 1);
  const canCollapseSidebarSection = (collapsed: boolean) =>
    collapsed || openSidebarSections > 1;
  const sectionHeights = allocateSidebarSectionHeights(
    sidebarStack.height,
    primarySidebarSection,
    {
      review: freeform ? 0 : 220,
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
      ...Object.fromEntries(
        reviewerExtensions.map(({ key }) => [
          key,
          extensionHeights[key] ?? sidebarSectionBaseHeight(true, false),
        ]),
      ),
    },
    reviewerExtensions.length > 0,
  );
  useLayoutEffect(() => {
    if (choosingFiles) return;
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
      for (const element of titlebar.children) observer.observe(element);
      const bounds = body.getBoundingClientRect();
      const positions = tracks.map((panel) => {
        const rect = panel?.getBoundingClientRect();
        return {
          left: (rect?.left ?? bounds.left) - bounds.left,
          width: rect?.width ?? 0,
        };
      });
      const homeEnd = home.getBoundingClientRect().right - bounds.left;
      positionSwitch(bounds);
      if (sidebarTransitioning) {
        // Follow the panel tracks without updating the entire review screen.
        for (const title of titlebar.querySelectorAll<HTMLElement>(
          "[data-reviewer-track]",
        )) {
          const { left, width } =
            positions[Number(title.dataset.reviewerTrack)];
          const start = Math.max(gitOperation ? 0 : left, homeEnd + 8);
          title.style.left = `${start}px`;
          if (!gitOperation)
            title.style.maxWidth = `${Math.max(0, left + width - start)}px`;
        }
        return;
      }
      setHeaderLayout({
        body: bounds.width,
        homeEnd,
        tracks: positions,
      });
      const git = controls.querySelector<HTMLElement>(".git-actions-control");
      if (!git) return;
      const openIn = controls.querySelector(".external-app-selector");
      const openInWidth = openIn ? openIn.getBoundingClientRect().width + 8 : 0;
      const sidebarWidth = sidebar.current?.parentElement?.inert
        ? Infinity
        : (sidebar.current?.getBoundingClientRect().width ?? 0) - openInWidth;
      const fits = () => {
        positionSwitch(bounds);
        return Array.from(
          titlebar.querySelectorAll(
            ":scope > :not([inert]), :scope > :not([inert]) .truncate",
          ),
        ).every((title) => title.scrollWidth <= title.clientWidth);
      };
      git.dataset.gitActionsCompact = "false";
      git.dataset.gitActionsCompact = String(sidebarWidth < 230 || !fits());
      positionSwitch(bounds);
    };
    const observer = new ResizeObserver(measure);
    const titles = new MutationObserver(measure);
    titles.observe(titlebar, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    for (const element of [
      body,
      home,
      control,
      controls,
      sidebar.current,
      ...tracks,
    ]) {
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
      titles.disconnect();
    };
  }, [
    animatedPanels,
    choosingFiles,
    sidebarTransitioning,
    trafficLightInset,
    gitOperation,
  ]);
  useWorkspaceTheme(appearanceMode);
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
        path && next.project.reviewFiles.paths.includes(path) ? path : null,
      );
      const savedView = localStorage.getItem(
        `catalex-reviewer-content-view:${next.project.id}`,
      );
      setContentView(
        savedView === "paper" || savedView === "review" ? savedView : "split",
      );
      activeReviewId.current = next.project.review.id;
      const preferences = useSettingsStore
        .getState()
        .getWorkspacePreferences(next.project.id);
      setContext(next);
      setWorkspaceMode(preferences.mode === "artisan" ? "freeform" : "guided");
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
    if (context && !choosingFiles && viewing.toLowerCase().endsWith(".pdf")) {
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
  }, [context?.projectRoot, choosingFiles, viewing, attempt, pdfRefresh]);

  useEffect(() => {
    if (!sourceRoot) return;
    const refreshPdf = () => setPdfRefresh((value) => value + 1);
    window.addEventListener(GIT_STATS_REFRESH_EVENT, refreshPdf);
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<{ projectRoot: string; paths: string[]; rescan: boolean }>(
      "project-files-changed",
      ({ payload }) => {
        if (payload.projectRoot !== sourceRoot) return;
        if (payload.rescan && !payload.paths.length)
          window.dispatchEvent(new Event(GIT_STATS_REFRESH_EVENT));
        else if (
          payload.paths.includes(viewing) ||
          (payload.rescan && payload.paths.includes(""))
        )
          refreshPdf();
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
      window.removeEventListener(GIT_STATS_REFRESH_EVENT, refreshPdf);
    };
  }, [sourceRoot, viewing]);

  const pdfs = files.filter((file) => file.type === "pdf");
  const openableReviewFiles = reviewPaths.map((path) =>
    files.find((file) => file.relativePath === path),
  );
  const reviewFiles = reviewPaths.map(
    (path, index) =>
      openableReviewFiles[index] ?? {
        id: path,
        name: path,
        relativePath: path,
        type: "pdf" as const,
        isDirty: false,
      },
  );
  const fileIndex = reviewPaths.indexOf(viewing);
  const hasCurrentFile = fileIndex >= 0;
  const previousFile = hasCurrentFile
    ? openableReviewFiles.slice(0, fileIndex).reverse().find(Boolean)
    : undefined;
  const nextFiles = hasCurrentFile
    ? openableReviewFiles.slice(fileIndex + 1)
    : openableReviewFiles;
  const nextFile = nextFiles.find(Boolean);
  const writeFiles = gitOperation
    ? files
    : files.filter((file) => !reviewPaths.includes(file.relativePath));
  const writingFile = gitOperation ? writeEntry : freeform ? writeFile : null;
  useLayoutEffect(() => {
    const documents = useDocumentStore.getState();
    if (gitOperation) {
      const previous = (beforeMerge.current ??= {
        file: documents.activeFileId,
        selectedConflict: false,
      });
      if (!previous.selectedConflict && pendingReviewFiles.length) {
        previous.selectedConflict = true;
        if (reviewFileIndex < 0) navigateReviewFile(1);
      }
    } else if (beforeMerge.current) {
      const previous = beforeMerge.current.file;
      beforeMerge.current = null;
      const writing =
        files.find((file) => file.id === previous) ?? writeFiles[0];
      if (documents.activeFileId !== (writing?.id ?? ""))
        documents.setActiveFile(writing?.id ?? "");
      const paper = readEntry ?? openableReviewFiles.find(Boolean);
      setReadingFile(paper?.relativePath ?? "");
      setError(null);
    }
  });
  const saveReviewFiles = async (paths: string[]) => {
    if (!context) return;
    const reviewFiles = await setReviewFiles(
      context.projectRoot,
      context.project,
      paths,
    );
    setContext(
      (current) =>
        current && { ...current, project: { ...current.project, reviewFiles } },
    );
    // Show the main paper after the first choice, or when the viewed file
    // left the review.
    if (choosingFiles || !reviewFiles.paths.includes(viewing)) {
      setReadingFile(
        choosingFiles
          ? (reviewFiles.paths[0] ?? null)
          : (paths.find((path) => pdfs.some((file) => file.id === path)) ??
              null),
      );
      setContentView((view) => (view === "review" ? "split" : view));
    }
    setNeedsReviewFiles(false);
  };
  const workflowBusy = useStore(panelState, (state) => state?.workflow.acting);
  const reviewFilesBusy = busy || switchingRound || workflowBusy;
  const switchRound = async (action: ReviewRoundSwitch) => {
    if (!context || pendingRoundSwitch.current) return;
    pendingRoundSwitch.current = true;
    setSwitchingRound(true);
    const outgoing = panelState.getState()?.workflow;
    try {
      await outgoing?.flushForSwitch();
      const project = await switchReviewerAgentRound(() =>
        invoke<ReviewerProject>("desktop:reviewer:switch-round", {
          action,
          expectedReviewId: context.project.review.id,
        }),
      );
      activeReviewId.current = project.review.id;
      setSourceNavigation(undefined);
      setContext({ projectRoot: context.projectRoot, project });
    } catch (error) {
      await outgoing?.resumeAfterFailedSwitch();
      throw error;
    } finally {
      pendingRoundSwitch.current = false;
      setSwitchingRound(false);
    }
  };
  const hasIncoming = Boolean(fileConflict);
  const conflictVersion = fileConflict?.file.version;
  useEffect(
    () => setExpandedPanel(null),
    [gitOperation, hasIncoming, conflictVersion, choosingFiles],
  );
  const showRead = !gitOperation && contentView !== "review";
  const showReview = Boolean(gitOperation) || contentView !== "paper";
  const showEditor = freeform && showReview;
  const showGuided = showReview && !freeform;
  const visibleColumns = [showRead, showEditor, hasIncoming, showGuided];
  const layoutTarget = useMemo(
    () =>
      layoutWorkspaceColumns(
        visibleColumns,
        conflictSplit ?? splitRatio.current,
        hasIncoming ? 0 : 25,
      ),
    [showRead, showEditor, hasIncoming, showGuided, conflictSplit],
  );
  useLayoutEffect(() => {
    if (choosingFiles) return;
    const group = panels.current;
    if (!group) return;
    if (!appliedLayout.current || !workspaceMotionEnabled()) {
      if (layoutMotion.isAnimatingRef.current) layoutMotion.stop();
      group.setLayout(layoutTarget);
      layoutMotion.applyOpacity(layoutTarget);
      finishLayoutMotion(layoutTarget);
    } else if (modeMotion === "panels" && showRead && showReview) {
      const from = group.getLayout();
      const [paperWidth, freeformWidth, , guidedWidth] = from;
      // Keep the Paper width fixed while the two writing panels trade space.
      const to = [paperWidth, guidedWidth, 0, freeformWidth];
      layoutMotion.animate(from, to);
    } else {
      layoutMotion.animate(group.getLayout(), layoutTarget);
    }
    appliedLayout.current = layoutTarget;
  }, [
    choosingFiles,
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
    const animate = showReview && workspaceMotionEnabled();
    const commit = () => {
      if (expandedPanel === "reviewer-review") setExpandedPanel(null);
      if (mode === "guided") {
        const focused = document.activeElement;
        if (
          animate &&
          focused instanceof HTMLElement &&
          editorSurface.current?.contains(focused)
        )
          focused.blur();
        const documents = useDocumentStore.getState();
        documents.setPdfSelectionContext(null);
        documents.setCommentSelectionContext(null);
      }
      setWorkspaceMode(mode);
      if (projectId) {
        const settings = useSettingsStore.getState();
        settings.setWorkspacePreferences(projectId, {
          ...settings.getWorkspacePreferences(projectId),
          mode: mode === "freeform" ? "artisan" : "duet",
        });
      }
      onCommit?.();
    };
    if (!animate) {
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
    if (hasIncoming || layoutMotion.isAnimatingRef.current) return;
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
      visibleColumns.filter(Boolean).length !== 2 ||
      modeMotion !== "idle" ||
      layoutMotion.isAnimatingRef.current
    )
      return;
    splitRatio.current = WORKSPACE_EVEN_SPLIT;
    const even = layoutWorkspaceColumns(
      visibleColumns,
      WORKSPACE_EVEN_SPLIT,
      25,
    );
    if (workspaceMotionEnabled()) layoutMotion.animate(group.getLayout(), even);
    else group.setLayout(even);
  };
  const layoutSettled =
    !layoutMotion.isAnimating && appliedLayout.current === layoutTarget;
  const maximumPanelSize = (index: number) =>
    layoutSettled && !visibleColumns[index] ? 0 : 100;
  const minimumPanelSize = (index: number) =>
    !hasIncoming &&
    layoutSettled &&
    visibleColumns[index] &&
    visibleColumns.filter(Boolean).length > 1
      ? headerLayout.body
        ? getSplitMinSize(headerLayout.body - WORKSPACE_SPLIT_HANDLE_WIDTH)
        : 25
      : 0;
  const readSelection = showRead ? readEntry?.id : undefined;
  const writeSelection = showEditor ? writingFile?.id : undefined;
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
              selectionPreview={paperPreview}
              pageNavigation={pdfNavigation}
              onReadingPositionChange={handleOutlinePosition}
            />
          ) : (
            !error &&
            !filesDialogOpen && (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                {viewing ? "Opening PDF…" : "Open a file to read."}
              </div>
            )
          )}
        </div>
      )}
    </WorkspacePanel>
  );

  const renderWriting = (currentConflictContent?: ReactNode) =>
    (leavingWriting ? writeFile : writingFile) ? (
      <LatexEditor
        expansion={expandPanel("editor", "Editor")}
        assistantMode="artisan"
        suppressToolbar
        outlineTrackingEnabled={!leavingWriting}
        layoutAnimating={layoutMotion.isAnimating}
        layoutTarget={pdfLayoutTargets?.editor}
        reviewer={reviewerEditor}
        markdownView={markdownView}
        fileConflict={fileConflict?.file}
        currentConflictContent={currentConflictContent}
      />
    ) : (
      <WorkspacePanel className="grid h-full place-items-center text-muted-foreground text-sm">
        Open a file to write your review.
      </WorkspacePanel>
    );
  const conflictNavigation = pendingReviewFiles.length > 0 && (
    <GitReviewFileNavigation
      currentIndex={reviewFileIndex}
      totalFiles={pendingReviewFiles.length}
      onPrevious={() => navigateReviewFile(-1)}
      onNext={() => navigateReviewFile(1)}
    />
  );
  const renderWorkspace = () => {
    const tracks = choosingFiles ? [] : headerLayout.tracks;
    return (
      <main
        className="flex h-full flex-col pr-3 pl-2"
        data-testid="reviewer-project"
        data-reviewer-mode-transition={modeMotion}
      >
        <WorkspaceTitlebar
          dragRegion
          data-reviewer-layout-controls
          data-git-actions-compact-root
        >
          <div
            ref={homeControl}
            className="flex shrink-0"
            style={{ marginLeft: trafficLightInset + 8 }}
          >
            <ProjectHomeButton
              onClick={() => void closeProject()}
              disabled={busy || switchingRound}
            />
          </div>
          {tracks.map(({ left, width }, index) => {
            if (index === 2 || (gitOperation && index !== 1)) return null;
            const visible = visibleColumns[index];
            if (
              !gitOperation &&
              (!width || (!visible && !layoutMotion.isAnimating))
            )
              return null;
            const start = Math.max(
              gitOperation ? 0 : left,
              headerLayout.homeEnd + 8,
            );
            const read = index === 0;
            const stepFiles = read && reviewFiles.length > 1;
            return (
              <div
                key={index}
                data-reviewer-track={index}
                ref={index === 3 ? setHeaderTarget : undefined}
                className="@container/file-switcher absolute inset-y-0 flex min-w-0 items-center overflow-hidden has-[[data-review-file-navigation]]:gap-2"
                style={{
                  left: start,
                  right: "calc(100% - var(--reviewer-title-end, 0px))",
                  maxWidth: gitOperation
                    ? undefined
                    : Math.max(0, left + width - start),
                }}
                inert={!visible}
              >
                {stepFiles &&
                  reviewerArrow(
                    "previous",
                    "Previous file",
                    previousFile && (() => openFile(previousFile.id)),
                  )}
                {gitOperation && conflictNavigation}
                {index !== 3 && (
                  <WorkspaceFileSwitcher
                    fileId={read ? (readEntry?.id ?? viewing) : writingFile?.id}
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
                          }
                        : undefined
                    }
                    onSelect={openFile}
                  />
                )}
                {stepFiles &&
                  reviewerArrow(
                    "next",
                    "Next file",
                    nextFile && (() => openFile(nextFile.id)),
                  )}
              </div>
            );
          })}
          <div
            ref={viewSwitch}
            hidden={!!gitOperation || choosingFiles}
            className="absolute z-10 w-max"
          >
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
            <div
              data-workspace-header-git={freeform ? "" : undefined}
              className="flex shrink-0 items-center gap-2 empty:hidden"
            >
              <GitActionsControl
                projectPath={sourceRoot ?? null}
                compact="measured"
                operationOnly={!freeform}
                onManagedOperationChange={setGitOperation}
                announceOperationSuccess={() =>
                  useDocumentStore
                    .getState()
                    .files.some((file) =>
                      reviewPaths.includes(file.relativePath),
                    )
                }
              />
            </div>
            {!choosingFiles && (
              <>
                <ExternalAppSelector
                  size="compact"
                  filePath={
                    freeform ? writingFile?.relativePath : viewing || undefined
                  }
                />
                <Hint
                  content={
                    sidebarCollapsed
                      ? "Show right sidebar"
                      : "Hide right sidebar"
                  }
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6"
                    aria-label={
                      sidebarCollapsed
                        ? "Show right sidebar"
                        : "Hide right sidebar"
                    }
                    aria-expanded={!sidebarCollapsed}
                    aria-controls="project-sidebar"
                    onClick={toggleSidebar}
                  >
                    <PanelRightIcon className="size-3.5" />
                  </Button>
                </Hint>
              </>
            )}
          </div>
        </WorkspaceTitlebar>
        {choosingFiles && (
          <WorkspacePanel
            data-ui-surface="popover"
            className="relative mb-2 grid flex-1 place-items-center border-[color:var(--popup-surface-border,var(--border))] px-4 [--classic-panel-shadow:none] [--workspace-panel-backing:var(--muted)] dark:[--workspace-panel-backing:var(--background)]"
          >
            <div className="grid max-h-full w-full max-w-[388px] grid-rows-[auto_minmax(0,1fr)_auto] gap-4 py-4">
              <ReviewFilesForm
                fileRefresh={fileRefresh}
                pdfs={pdfs.map((file) => file.relativePath)}
                selected={noReviewPaths}
                onSave={saveReviewFiles}
              />
            </div>
          </WorkspacePanel>
        )}
        <div
          hidden={choosingFiles}
          className={`flex min-h-0 flex-1 ${sidebarCollapsed ? "-mr-1" : ""}`}
        >
          <div className="flex min-w-0 flex-1 flex-col pb-2">
            <div ref={workspaceBody} className="relative min-h-0 flex-1">
              <GitFileConflictView
                {...conflictView}
                startingExpansion={expandPanel("starting", "Starting")}
                currentExpansion={expandPanel("editor", "Current")}
              >
                {({ current, incoming }) => (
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
                      if (adjusted !== sizes)
                        panels.current?.setLayout(adjusted);
                    }}
                  >
                    <Panel
                      id="reviewer-file"
                      order={0}
                      minSize={minimumPanelSize(0)}
                      maxSize={maximumPanelSize(0)}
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
                          {paper}
                        </div>
                      </div>
                    </Panel>
                    <WorkspacePanelResizeHandle
                      {...resizeHandleEvents}
                      onDoubleClick={resetWritingSplit}
                      aria-label="Resize review writing pane"
                      collapsed={!(showRead && (showEditor || showGuided))}
                      disabled={layoutMotion.isAnimating}
                    />
                    <Panel
                      id="reviewer-editor"
                      order={1}
                      minSize={minimumPanelSize(1)}
                      maxSize={maximumPanelSize(1)}
                      defaultSize={layoutTarget[1]}
                      style={conflictEditorStyle}
                    >
                      <div
                        ref={editorSurface}
                        className="relative h-full min-h-0 overflow-hidden"
                        hidden={!showEditor && !layoutMotion.isAnimating}
                        inert={!showEditor}
                        data-reviewer-workspace={
                          freeform ? "writing" : undefined
                        }
                        data-workspace-column={freeform ? "editor" : undefined}
                      >
                        {(freeform || leavingWriting) && renderWriting(current)}
                      </div>
                    </Panel>
                    <WorkspaceComparisonColumn
                      showSeam={hasIncoming}
                      fixedGap={hasIncoming}
                      resize={resizeHandleEvents}
                      panel={{
                        id: "reviewer-incoming",
                        order: 2,
                        minSize: minimumPanelSize(2),
                        maxSize: maximumPanelSize(2),
                        defaultSize: layoutTarget[2],
                      }}
                      surface={{
                        ref: incomingSurface,
                        expansion: expandPanel("incoming", "Incoming"),
                        inert: !hasIncoming,
                      }}
                    >
                      {incoming}
                    </WorkspaceComparisonColumn>
                    <WorkspacePanelResizeHandle collapsed />
                    <Panel
                      id="reviewer-discussion"
                      order={3}
                      minSize={minimumPanelSize(3)}
                      maxSize={maximumPanelSize(3)}
                      defaultSize={layoutTarget[3]}
                    >
                      <div
                        ref={reviewSurface}
                        className="relative flex h-full min-h-0 flex-col overflow-hidden"
                        hidden={!showGuided && !layoutMotion.isAnimating}
                        inert={!showGuided}
                        data-reviewer-workspace={
                          freeform ? undefined : "discussion"
                        }
                      >
                        {(!freeform || modeMotion === "panels") && (
                          <div
                            className="min-h-0 flex-1"
                            ref={setCardsTarget}
                          />
                        )}
                      </div>
                    </Panel>
                  </WorkspacePanelGroup>
                )}
              </GitFileConflictView>
            </div>
          </div>
          <ProjectSidebarPanel
            projectRoot={context?.projectRoot ?? null}
            side="right"
            collapsed={sidebarCollapsed}
            transitioning={sidebarTransitioning}
            onToggle={toggleSidebar}
            onSettled={() => {
              clearTimeout(sidebarTimer.current);
              setSidebarTransitioning(false);
            }}
          >
            <aside
              ref={sidebar}
              className="flex h-full min-h-0 flex-col bg-background text-sidebar-foreground"
              aria-label="Review sidebar"
            >
              <div className="shrink-0 py-1.5">
                <AssistantModeSwitch
                  assistantMode={workspaceMode}
                  onAssistantModeChange={selectWorkspaceMode}
                  disabled={
                    modeMotion !== "idle" || (gitOperation ? "guided" : false)
                  }
                  options={[
                    {
                      id: "guided",
                      label: "Duet",
                      description: gitOperation
                        ? `Finish or abort the ${gitOperation} first`
                        : undefined,
                    },
                    {
                      id: "freeform",
                      label: "Artisan",
                      description:
                        "Read any file, write notes and comments. No assistant.",
                    },
                  ]}
                />
              </div>
              <div
                ref={sidebarStack.ref}
                data-sidebar-content-stack={freeform ? "files" : undefined}
                data-sidebar-content-active={freeform ? "true" : undefined}
                className={sidebarStackClassName(
                  sidebarStack.height,
                  sectionHeights,
                )}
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
                    title={CORE_SIDEBAR_SECTIONS.review.title}
                    icon={
                      <CORE_SIDEBAR_SECTIONS.review.Icon className="size-3.5" />
                    }
                    actions={
                      sourceRoot &&
                      reviewId && (
                        <ReviewerRounds
                          root={sourceRoot}
                          reviewId={reviewId}
                          switchRound={switchRound}
                        />
                      )
                    }
                  />
                  <SidebarSectionBody
                    ref={
                      reviewNavigation == null ? setNavigationTarget : undefined
                    }
                    className="app-scrollbar min-h-0 flex-1 overflow-y-auto"
                  >
                    {reviewNavigation}
                  </SidebarSectionBody>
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
                    showTopBorder={!freeform}
                    reviewPaths={reviewPaths}
                    showReviewAppearance={!gitOperation}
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
                        !gitOperation &&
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
                {commentScope && (
                  <CommentVisibilitySection
                    layout={sidebarStack.comments}
                    commentScope={commentScope}
                    hidePreviewToggle
                  />
                )}
                {reviewerExtensions.map((extension) => (
                  <ReviewerExtensionSection
                    key={extension.key}
                    extension={extension}
                    height={sectionHeights[extension.key]}
                    resizing={resizing}
                    setResizing={setResizing}
                    onSize={sizeExtension}
                  />
                ))}
              </div>
              <SidebarUtilityControls mode={appearanceMode} />
            </aside>
          </ProjectSidebarPanel>
        </div>
      </main>
    );
  };
  return (
    <ReferenceLinks reviewId={reviewId}>
      <ReviewFilesDialog
        fileRefresh={fileRefresh}
        open={filesDialogOpen && !!context && !gitOperation && !choosingFiles}
        pdfs={pdfs.map((file) => file.relativePath)}
        selected={reviewPaths}
        onSave={saveReviewFiles}
        onClose={() => setFilesDialogOpen(false)}
      />
      <SidebarMotion value={sidebarTransitioning}>
        {renderWorkspace()}
      </SidebarMotion>
      <ReviewerStageProposalContext.Provider value={stageProposals}>
        <ReviewerRound
          key={reviewId}
          reviewId={reviewId ?? ""}
          mainPdf={reviewPaths[0]}
          revealPaper={revealPaper}
          publishController={publishController}
          cardsTarget={cardsTarget}
          headerTarget={headerTarget}
          navigationTarget={navigationTarget}
          switching={switchingRound}
          chatDisplay={{
            mode: drawerMode,
            height: drawerHeight,
            onChange: changeChatDisplay,
          }}
          chatHidden={freeform}
          drawerMotion={drawerPhase}
          expansion={panelExpansion("reviewer-review", "Review")}
          setup={discussion}
        />
      </ReviewerStageProposalContext.Provider>
    </ReferenceLinks>
  );
}

// The review has three slots in the stable project layout. Only their content
// and the controller remount when the round key changes.
function ReviewerRound({
  reviewId,
  mainPdf,
  revealPaper,
  publishController,
  cardsTarget,
  headerTarget,
  navigationTarget,
  ...panel
}: Omit<
  ComponentProps<typeof ReviewerWorkflowPanel>,
  "controller" | "renderWorkspace"
> & {
  reviewId: string;
  mainPdf?: string;
  revealPaper: (file: string, page: number, y?: number) => void;
  publishController: (controller: ReviewerWorkflowController | null) => void;
  cardsTarget: HTMLDivElement | null;
  headerTarget: HTMLDivElement | null;
  navigationTarget: HTMLDivElement | null;
}) {
  const controller = useReviewerWorkflow(reviewId, mainPdf, revealPaper);
  useLayoutEffect(() => {
    if (reviewId) publishController(controller);
  });
  useLayoutEffect(() => () => publishController(null), [publishController]);

  return (
    <>
      {navigationTarget &&
        createPortal(
          <ReviewerWorkflowNavigation
            controller={controller}
            switching={panel.switching}
          />,
          navigationTarget,
        )}
      <ReviewerWorkflowPanel
        {...panel}
        controller={controller}
        renderWorkspace={(cards, header) => (
          <>
            {cardsTarget && createPortal(cards, cardsTarget)}
            {headerTarget && createPortal(header, headerTarget)}
          </>
        )}
      />
    </>
  );
}

function ReviewerExtensionSection({
  extension,
  height,
  resizing,
  setResizing,
  onSize,
}: {
  extension: SidebarExtension;
  height: number;
  resizing: boolean;
  setResizing: (value: boolean) => void;
  onSize: (key: string, height: number) => void;
}) {
  const { key, title, Icon, Content, defaultBodyHeight } = extension;
  const [collapsed, setCollapsed] = useState(true);
  const size = useBottomSectionResize(
    defaultBodyHeight,
    undefined,
    setResizing,
    !collapsed,
    height,
  );
  useLayoutEffect(() => {
    onSize(key, sidebarSectionBaseHeight(collapsed, false, size.height));
  }, [key, collapsed, size.height, onSize]);
  return (
    <SidebarSectionFrame
      section={key}
      height={height}
      transitionDuration={resizing ? "0ms" : undefined}
      className="overflow-hidden border-sidebar-border border-t"
      resizeLabel={title}
      onResize={collapsed ? undefined : size.startResize}
    >
      <SidebarSectionHeader
        section={key}
        title={title}
        icon={<Icon className="size-3.5" />}
        collapsed={collapsed}
        label={`${collapsed ? "Expand" : "Collapse"} ${title}`}
        onToggle={() => setCollapsed((value) => !value)}
      />
      <SidebarSectionBody
        inert={collapsed}
        className="min-h-0 flex-1 overflow-hidden"
      >
        <Content
          section={key}
          onOpenSettings={() =>
            void invoke("open_settings_window", { section: key })
          }
        />
      </SidebarSectionBody>
    </SidebarSectionFrame>
  );
}
