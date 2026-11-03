import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BookOpenIcon } from "lucide-react";
import { Panel, PanelGroup } from "react-resizable-panels";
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
import { useReviewerWorkflow } from "@/hooks/use-reviewer-workflow";
import { useReviewerAnnotations } from "@/components/reviewer-annotations";
import {
  ReviewerWorkflowNavigation,
  ReviewerWorkflowPanel,
} from "@/components/reviewer-workflow";
import { PdfPreview } from "@/components/workspace/preview/pdf-preview";
import { ProjectSidebarPanel } from "@/components/workspace/project-sidebar-panel";
import { WorkspaceFileTabs } from "@/components/workspace/editor/editor-toolbar";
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
  const [openFileIds, setOpenFileIds] = useState<string[]>([]);
  const [pdf, setPdf] = useState<PdfSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pdfRefresh, setPdfRefresh] = useState(0);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const sidebarStack = useSidebarStackHeight();
  const [resizing, setResizing] = useState(false);
  const filesSize = useBottomSectionResize(160, undefined, setResizing);
  const sectionHeights = allocateSidebarSectionHeights(
    sidebarStack.height,
    "review",
    {
      review: 0,
      files: filesCollapsed ? 32 : filesSize.height + 32,
    },
  );
  const files = useDocumentStore(useMemo(createFileListSelector, []));
  const trafficLightInset = useTrafficLightInset();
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
  const discussionContent =
    discussion ??
    (context?.project.review.mainPdf ? (
      <ReviewerWorkflowPanel
        controller={workflow}
        evidence={(ids, pointId) => (
          <div className="flex flex-wrap gap-1">
            {ids.map((id) => {
              const evidence = annotations.evidence.find(
                (item) => item.id === id,
              );
              return evidence ? (
                <Hint key={id} content={evidence.quote}>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 text-xs"
                    onClick={() =>
                      void annotations.showEvidence({ ...evidence, pointId })
                    }
                  >
                    p.{evidence.page}
                  </Button>
                </Hint>
              ) : null;
            })}
          </div>
        )}
      />
    ) : null);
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
  useEffect(() => {
    if (!activeFile) return;
    setOpenFileIds((current) =>
      current.includes(activeFile.id) ? current : [...current, activeFile.id],
    );
  }, [activeFile?.id]);

  const pdfs = files.filter((file) => file.type === "pdf");
  const selectFile = (id: string) => {
    const file = files.find((file) => file.id === id);
    if (file?.type === "pdf") setViewing(file.relativePath);
  };
  const closeFile = (id: string) => {
    if (openFileIds.length <= 1) return;
    const next = openFileIds.filter((fileId) => fileId !== id);
    if (activeFile?.id === id) selectFile(next[next.length - 1]);
    setOpenFileIds(next);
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
      className="h-full bg-background pt-0 pr-2 pl-3"
      data-testid="reviewer-project"
    >
      <div className="flex h-full">
        <div className="flex min-w-0 flex-1 flex-col pb-2">
          <TrafficLightSafeHeader trafficLightInset={trafficLightInset}>
            <div className="mr-2 -ml-1 flex shrink-0 items-center gap-0.5">
              <ProjectHomeButton
                onClick={() => void closeProject()}
                disabled={busy}
              />
            </div>
            <div className="h-full min-w-0 flex-1" data-workspace-header="true">
              <WorkspaceFileTabs
                files={files}
                activeFileId={activeFile?.id ?? ""}
                openFileIds={openFileIds}
                onSelectFile={selectFile}
                onCloseFile={closeFile}
              />
            </div>
          </TrafficLightSafeHeader>
          <div className="min-h-0 flex-1">
            {discussionContent ? (
              <PanelGroup
                direction="horizontal"
                autoSaveId="reviewer-workspace"
              >
                <Panel
                  id="reviewer-paper"
                  order={0}
                  minSize={30}
                  defaultSize={55}
                >
                  {paper}
                </Panel>
                <WorkspacePanelResizeHandle />
                <Panel
                  id="reviewer-discussion"
                  order={1}
                  minSize={30}
                  defaultSize={45}
                >
                  <WorkspacePanel
                    className="flex h-full flex-col"
                    data-reviewer-workspace="discussion"
                  >
                    {discussionContent}
                  </WorkspacePanel>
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
          collapsed={false}
          transitioning={false}
        >
          <aside
            className="flex h-full min-h-0 flex-col bg-background px-2 text-sidebar-foreground"
            aria-label="Review sidebar"
          >
            <div className="flex h-10 shrink-0 items-center gap-2 px-2">
              <span className="min-w-0 flex-1 truncate font-medium text-sm">
                {context?.projectRoot.split(/[\\/]/).pop() ?? "Project"}
              </span>
              <Badge variant="outline">Reviewer</Badge>
            </div>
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
                  icon={<BookOpenIcon className="size-3.5" />}
                />
                <SidebarSectionBody className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
                  {reviewNavigation ?? (
                    <ReviewerWorkflowNavigation controller={workflow} />
                  )}
                </SidebarSectionBody>
              </SidebarSectionFrame>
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
    </main>
  );
}
