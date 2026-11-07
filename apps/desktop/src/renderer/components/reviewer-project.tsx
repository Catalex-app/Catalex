import { SessionListPanel } from "./agent-chat/session-list-panel";
import { reviewerSessionNavigation } from "./reviewer-workflow";
import type { ChatDisplayMode } from "./agent-chat/agent-chat-drawer";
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
  FileSpreadsheetIcon,
  ListIcon,
  PanelRightIcon,
  SplitSquareHorizontalIcon,
} from "lucide-react";
import {
  Panel,
  PanelGroup,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { PdfFileIcon } from "@/components/ui/pdf-file-icon";
import { ButtonGroup } from "@/components/ui/button-group";
import { cn } from "@/lib/utils";
import { useWorkspaceLayoutAnimation } from "@/components/workspace/use-workspace-layout-animation";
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
import { WORKSPACE_FILE_SWITCHER_CLASS_NAME } from "@/components/workspace/editor/editor-toolbar";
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
  const [context, setContext] = useState<ReviewerContext | null>(null);
  const [selection, setSelection] = useState("");
  const [viewing, setViewing] = useState("");
  const [pdf, setPdf] = useState<PdfSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pdfRefresh, setPdfRefresh] = useState(0);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [viewMode, setViewMode] = useState<"pdf" | "split" | "review">("split");
  const [fullChat, setFullChat] = useState(false);
  const [fullWorkspace, setFullWorkspace] = useState<"pdf" | "review">("pdf");
  const [fullChatHost, setFullChatHost] = useState<HTMLDivElement | null>(null);
  const panels = useRef<ImperativePanelGroupHandle>(null);
  const splitLayout = useRef([55, 45]);
  const paperSurface = useRef<HTMLDivElement>(null);
  const reviewSurface = useRef<HTMLDivElement>(null);
  const chatSurface = useRef<HTMLDivElement>(null);
  const setChatPane = useCallback((node: HTMLDivElement | null) => {
    chatSurface.current = node;
    setFullChatHost(node);
  }, []);
  const initializedLayout = useRef(false);
  const [pdfLayoutTarget, setPdfLayoutTarget] = useState<{
    from: number;
    to: number;
    width: number;
    currentWidth: number;
  } | null>(null);
  const animatedPanels = useMemo(
    () => [
      { index: 0, ref: paperSurface },
      { index: 1, ref: reviewSurface },
      { index: 2, ref: chatSurface },
    ],
    [],
  );
  const panelWidth = useCallback(() => {
    const group = paperSurface.current?.closest("[data-panel-group]");
    return Array.from(
      group?.querySelectorAll(":scope > [data-panel]") ?? [],
    ).reduce((sum, panel) => sum + panel.getBoundingClientRect().width, 0);
  }, []);
  const onAnimationStart = useCallback(
    (from: number[], to: number[]) => {
      const width = panelWidth();
      setPdfLayoutTarget({
        from: from[0],
        to: to[0],
        width: (width * to[0]) / 100,
        currentWidth: (width * from[0]) / 100,
      });
    },
    [panelWidth],
  );
  const onAnimationFrame = useCallback(
    (layout: number[]) => {
      const width = panelWidth();
      setPdfLayoutTarget((current) =>
        current
          ? {
              ...current,
              width: (width * current.to) / 100,
              currentWidth: (width * layout[0]) / 100,
            }
          : null,
      );
    },
    [panelWidth],
  );
  const onAnimationComplete = useCallback(() => setPdfLayoutTarget(null), []);
  const layoutMotion = useWorkspaceLayoutAnimation({
    groupRef: panels,
    panels: animatedPanels,
    onStart: onAnimationStart,
    onFrame: onAnimationFrame,
    onComplete: onAnimationComplete,
  });
  const targetLayout = useCallback(
    (full: boolean, workspace: "pdf" | "review", view: typeof viewMode) => {
      const [left, right] = splitLayout.current;
      if (full)
        return workspace === "pdf" ? [left, 0, right] : [0, left, right];
      return view === "pdf"
        ? [100, 0, 0]
        : view === "review"
          ? [0, 100, 0]
          : [left, right, 0];
    },
    [],
  );
  const onChatModeChange = useCallback(
    (mode: ChatDisplayMode) => {
      const nextFull = mode === "full";
      if (nextFull === fullChat) return;
      const group = panels.current;
      // Start motion before committing the new column arrangement.
      if (group)
        layoutMotion.animate(
          group.getLayout(),
          targetLayout(nextFull, fullWorkspace, viewMode),
        );
      setFullChat(nextFull);
    },
    [fullChat, fullWorkspace, viewMode, layoutMotion.animate, targetLayout],
  );
  const pdfWidthChanging =
    !!pdfLayoutTarget &&
    Math.abs(pdfLayoutTarget.from - pdfLayoutTarget.to) > 0.25;
  const handoffBesidePdf =
    layoutMotion.isAnimating &&
    !!pdfLayoutTarget &&
    !pdfWidthChanging &&
    pdfLayoutTarget.from > 0.5;
  const trafficLightInset = useTrafficLightInset();
  const titleRow = useRef<HTMLDivElement>(null);
  const [editorPane, setEditorPane] = useState<HTMLDivElement | null>(null);
  const setReviewPane = useCallback((node: HTMLDivElement | null) => {
    reviewSurface.current = node;
    setEditorPane(node);
  }, []);
  const [headerHost, setHeaderHost] = useState<HTMLDivElement | null>(null);
  const [stageHeaderBounds, setStageHeaderBounds] = useState<{
    left: number;
    width: number;
  } | null>(null);
  useLayoutEffect(() => {
    const row = titleRow.current;
    const activePane = fullChat ? fullChatHost : editorPane;
    if (!row || !activePane) return;
    const measure = () => {
      // Review and Chat exchange the right-hand space during a handoff.
      // Follow that space's left edge, not the incoming zero-width column.
      const pane = (
        handoffBesidePdf ? editorPane : activePane
      )?.getBoundingClientRect();
      if (!pane) return;
      const right = handoffBesidePdf
        ? (fullChatHost?.getBoundingClientRect().right ?? pane.right)
        : pane.right;
      const parent = row.getBoundingClientRect();
      const left = Math.max(
        pane.left,
        parent.left + (viewMode === "review" ? trafficLightInset + 48 : 0),
      );
      const bounds = {
        left: left - parent.left,
        width: Math.max(0, Math.min(right, parent.right) - left),
      };
      setStageHeaderBounds((previous) =>
        previous?.left === bounds.left && previous.width === bounds.width
          ? previous
          : bounds,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(activePane);
    return () => observer.disconnect();
  }, [
    editorPane,
    fullChatHost,
    fullChat,
    handoffBesidePdf,
    viewMode,
    sidebarCollapsed,
    trafficLightInset,
  ]);
  const sidebarStack = useSidebarStackHeight();
  const [resizing, setResizing] = useState(false);
  const filesSize = useBottomSectionResize(160, undefined, setResizing);
  const sessionsSize = useBottomSectionResize(180, undefined, setResizing);
  const [sessionsCollapsed, setSessionsCollapsed] = useState(false);
  const sectionHeights = allocateSidebarSectionHeights(
    sidebarStack.height,
    "review",
    {
      review: 0,
      ...(fullChat
        ? { sessions: sessionsCollapsed ? 32 : sessionsSize.height + 32 }
        : {}),
      files: filesCollapsed ? 32 : filesSize.height + 32,
    },
  );
  const files = useDocumentStore(useMemo(createFileListSelector, []));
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
    onViewFile: setViewing,
    onAttach:
      workflow.point && !workflow.running && !workflow.acting
        ? (id) => workflow.attachEvidence(workflow.point!.id, [id])
        : undefined,
  });
  const [panelState] = useState(() =>
    createStore<ReviewerPanelSnapshot | null>(() => null),
  );
  const [expandedPanel, setExpandedPanel] = useState<ReviewerPanelKind | null>(
    null,
  );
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
  const panelExpansion = (kind: ReviewerPanelKind, label: string) => ({
    label,
    expanded: expandedPanel === kind,
    onExpandedChange: (expanded: boolean) =>
      setExpandedPanel(expanded ? kind : null),
    disabled: layoutMotion.isAnimating,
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
  const discussionContent =
    discussion ??
    (context?.project.review.mainPdf ? (
      <ReviewerWorkflowPanel
        controller={workflow}
        fullChatHost={fullChatHost}
        onChatModeChange={onChatModeChange}
        headerHost={expandedPanel === "reviewer-review" ? null : headerHost}
        reviewEvidence={annotations.evidence}
        onShowEvidence={annotations.showEvidence}
      />
    ) : null);
  useWorkspaceTheme("duet");
  const hasDiscussion = !!discussionContent;
  const selectedViewMode = hasDiscussion
    ? fullChat
      ? fullWorkspace
      : viewMode
    : "pdf";
  const minimumPanelSize = (index: number) =>
    !layoutMotion.isAnimating &&
    (fullChat || viewMode === "split") &&
    targetLayout(fullChat, fullWorkspace, viewMode)[index] > 0
      ? 30
      : 0;
  const changeViewMode = (next: typeof viewMode) => {
    if (fullChat) {
      if (next !== "split") {
        const group = panels.current;
        if (group)
          layoutMotion.animate(
            group.getLayout(),
            targetLayout(true, next, viewMode),
          );
        setFullWorkspace(next);
      }
      return;
    }
    if (next === viewMode) return;
    const group = panels.current;
    if (group) {
      // Start motion in the same commit as the mode change, so opening panes
      // keep a zero minimum until the shared animation reaches their split size.
      layoutMotion.animate(
        group.getLayout(),
        targetLayout(false, fullWorkspace, next),
      );
    }
    setExpandedPanel(null);
    setViewMode(next);
  };
  useLayoutEffect(() => {
    if (!hasDiscussion) return;
    const group = panels.current;
    if (!group) return;
    const target = targetLayout(fullChat, fullWorkspace, viewMode);
    if (!initializedLayout.current) {
      initializedLayout.current = true;
      group.setLayout(target);
      layoutMotion.applyOpacity(target);
    } else {
      layoutMotion.animate(group.getLayout(), target);
    }
  }, [
    fullChat,
    fullWorkspace,
    targetLayout,
    viewMode,
    hasDiscussion,
    layoutMotion.animate,
    layoutMotion.applyOpacity,
  ]);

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
      setContext(next);
      setViewing(next.project.review.mainPdf ?? "");
    })().catch((error) => {
      if (!cancelled) setError(String(error));
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  useEffect(() => {
    let cancelled = false;
    setPdf(null);
    if (context && viewing) {
      setError(null);
      void openPdfSource(`${context.projectRoot}/${viewing}`)
        .then((source) => {
          if (!cancelled) setPdf(source);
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
  const selectFile = (id: string) => {
    const file = files.find((file) => file.id === id);
    if (file?.type === "pdf") setViewing(file.relativePath);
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
      ref={paperSurface}
      expansion={pdf ? panelExpansion("reviewer-paper", "PDF") : undefined}
      className="flex h-full flex-col"
      data-reviewer-workspace="paper"
      inert={
        hasDiscussion &&
        (fullChat ? fullWorkspace === "review" : viewMode === "review")
      }
      aria-hidden={
        hasDiscussion &&
        (fullChat ? fullWorkspace === "review" : viewMode === "review")
      }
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
      ) : !context.project.review.mainPdf ? (
        <section className="m-auto flex max-w-sm flex-col items-start gap-4 p-6">
          <h1 className="font-medium">Choose the main paper</h1>
          <p className="text-muted-foreground text-sm">
            Other files remain supporting material.
          </p>
          {pdfs.length ? (
            <Select
              value={selection}
              onValueChange={setSelection}
              disabled={busy}
            >
              <SelectTrigger aria-label="Main PDF" className="w-64">
                <SelectValue placeholder="Main PDF" />
              </SelectTrigger>
              <SelectContent>
                {pdfs.map((file) => (
                  <SelectItem key={file.id} value={file.relativePath}>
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
                setViewing(review.mainPdf ?? "");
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
        <div className="min-h-0 flex-1">
          {pdf ? (
            <PdfPreview
              layoutAnimating={layoutMotion.isAnimating}
              layoutTarget={
                pdfWidthChanging ? (pdfLayoutTarget ?? undefined) : undefined
              }
              standalonePdfData={pdf}
              standaloneRootFileId={viewing}
              isolatedSnapshot
              pdfAnnotations={annotations.pdfAnnotations}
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

  return (
    <main
      className="relative h-full bg-background pt-0 pr-3 pl-2"
      data-testid="reviewer-project"
    >
      <div className="flex h-full">
        <div className="flex min-w-0 flex-1 flex-col pb-2">
          <div
            ref={titleRow}
            className={cn(
              "relative h-10 shrink-0",
              sidebarCollapsed && "mr-32",
            )}
          >
            <div
              className="absolute inset-y-0 left-0"
              style={{
                width:
                  discussionContent &&
                  (fullChat || viewMode !== "pdf") &&
                  stageHeaderBounds
                    ? stageHeaderBounds.left
                    : "100%",
              }}
            >
              <TrafficLightSafeHeader trafficLightInset={trafficLightInset}>
                <div className="mr-2 -ml-1 flex shrink-0 items-center gap-0.5">
                  <ProjectHomeButton
                    onClick={() => void closeProject()}
                    disabled={busy}
                  />
                </div>
                <div
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-center",
                    !fullChat &&
                      viewMode === "review" &&
                      discussionContent &&
                      "hidden",
                  )}
                  data-workspace-header="true"
                >
                  {fullChat && fullWorkspace === "review" ? (
                    <span className="truncate font-medium text-sm">Review</span>
                  ) : (
                    <Select value={activeFile?.id} onValueChange={selectFile}>
                      <SelectTrigger
                        size="sm"
                        aria-label="Viewed paper"
                        disabled={!pdfs.length}
                        className={WORKSPACE_FILE_SWITCHER_CLASS_NAME}
                      >
                        <SelectValue
                          className="truncate"
                          placeholder="Choose file"
                        />
                      </SelectTrigger>
                      <SelectContent
                        position="popper"
                        align="start"
                        sideOffset={1}
                      >
                        {pdfs.map((file) => (
                          <SelectItem key={file.id} value={file.id}>
                            <div className="flex min-w-0 items-center gap-2">
                              <FileSpreadsheetIcon className="size-4 shrink-0" />
                              <span className="truncate">
                                {file.relativePath}
                              </span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </TrafficLightSafeHeader>
            </div>
            {discussionContent && (fullChat || viewMode !== "pdf") && (
              <div
                ref={setHeaderHost}
                data-review-stage-header
                className="absolute inset-y-0 flex min-w-0 items-center px-2"
                style={{
                  left: stageHeaderBounds?.left,
                  width: stageHeaderBounds?.width,
                  visibility: stageHeaderBounds ? "visible" : "hidden",
                }}
              />
            )}
          </div>
          <div className="min-h-0 flex-1">
            {discussionContent ? (
              <PanelGroup
                ref={panels}
                direction="horizontal"
                autoSaveId="reviewer-workspace"
                data-workspace-layout-animating={String(
                  layoutMotion.isAnimating,
                )}
                onLayout={(sizes) => {
                  if (layoutMotion.isAnimatingRef.current) return;
                  const visible = sizes.filter((size) => size > 0);
                  if (
                    (fullChat || viewMode === "split") &&
                    visible.length === 2
                  )
                    splitLayout.current = visible;
                }}
              >
                <Panel
                  id="reviewer-paper"
                  order={0}
                  minSize={minimumPanelSize(0)}
                  defaultSize={55}
                >
                  {paper}
                </Panel>
                <WorkspacePanelResizeHandle
                  collapsed={
                    fullChat ? fullWorkspace !== "pdf" : viewMode !== "split"
                  }
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-discussion"
                  order={1}
                  minSize={minimumPanelSize(1)}
                  defaultSize={45}
                >
                  <WorkspacePanel
                    ref={setReviewPane}
                    expansion={panelExpansion("reviewer-review", "Review")}
                    className="flex h-full flex-col"
                    data-reviewer-workspace="discussion"
                    inert={
                      fullChat ? fullWorkspace !== "review" : viewMode === "pdf"
                    }
                    aria-hidden={
                      fullChat ? fullWorkspace !== "review" : viewMode === "pdf"
                    }
                  >
                    {discussionContent}
                  </WorkspacePanel>
                </Panel>
                <WorkspacePanelResizeHandle
                  collapsed={!fullChat || fullWorkspace !== "review"}
                  disabled={layoutMotion.isAnimating}
                />
                <Panel
                  id="reviewer-chat"
                  order={2}
                  minSize={minimumPanelSize(2)}
                  defaultSize={0}
                >
                  <div
                    ref={setChatPane}
                    data-reviewer-full-chat
                    className="h-full overflow-hidden rounded-panel border border-border/70 bg-card"
                    inert={!fullChat}
                    aria-hidden={!fullChat}
                  />
                </Panel>
              </PanelGroup>
            ) : (
              paper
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
            <div className="h-10 shrink-0" />
            <div
              ref={sidebarStack.ref}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <SidebarSectionFrame
                section="review"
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
              {fullChat && (
                <SidebarSectionFrame
                  section="sessions"
                  height={sectionHeights.sessions}
                  transitionDuration={resizing ? "0ms" : undefined}
                  onResize={
                    !sessionsCollapsed ? sessionsSize.startResize : undefined
                  }
                >
                  <SessionListPanel
                    controller={reviewerSessionNavigation(workflow)}
                    className="h-full border-sidebar-border border-t bg-background"
                    collapsible
                    collapsed={sessionsCollapsed}
                    onToggleCollapse={() =>
                      setSessionsCollapsed((value) => !value)
                    }
                  />
                </SidebarSectionFrame>
              )}
              <SidebarSectionFrame
                section="files"
                height={sectionHeights.files}
                transitionDuration={resizing ? "0ms" : undefined}
                onResize={!filesCollapsed ? filesSize.startResize : undefined}
              >
                <SidebarFiles
                  files={files}
                  activeFileId={activeFile?.id ?? ""}
                  onSelectFile={selectFile}
                  emptyState="No project files"
                  className="border-sidebar-border border-t bg-background"
                  collapsed={filesCollapsed}
                  onToggle={() => setFilesCollapsed((value) => !value)}
                  fileRowProps={(file) => ({ disabled: file.type !== "pdf" })}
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
            </div>
            <SidebarUtilityControls />
          </aside>
        </ProjectSidebarPanel>
      </div>
      <div
        className="absolute top-0 right-3 z-10 flex h-10 w-32 items-center justify-end gap-2"
        data-reviewer-layout-controls
      >
        <ButtonGroup
          role="tablist"
          aria-label="Workspace view mode"
          className="workspace-view-mode-switch flex h-8 shrink-0 items-center"
        >
          {(
            [
              { value: "pdf", label: "PDF only", icon: PdfFileIcon },
              {
                value: "split",
                label: "Split",
                icon: SplitSquareHorizontalIcon,
              },
              { value: "review", label: "Review only", icon: ListIcon },
            ] as const
          )
            .filter((item) => !fullChat || item.value !== "split")
            .map(({ value, label, icon: Icon }) => (
              <Hint
                content={
                  fullChat ? (value === "pdf" ? "PDF" : "Review") : label
                }
                key={value}
              >
                <button
                  type="button"
                  role="tab"
                  aria-label={
                    fullChat ? (value === "pdf" ? "PDF" : "Review") : label
                  }
                  aria-selected={selectedViewMode === value}
                  disabled={!hasDiscussion && value !== "pdf"}
                  onClick={() => changeViewMode(value)}
                  className={cn(
                    "workspace-view-mode-tab flex h-6 w-7 items-center justify-center rounded-md transition-colors disabled:opacity-45",
                    selectedViewMode === value
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                </button>
              </Hint>
            ))}
        </ButtonGroup>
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
    </main>
  );
}
