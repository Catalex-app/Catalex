import { ProviderIcon } from "@/components/ui/provider-icon";
import { SolarModeEffect } from "@/components/settings/solar-mode-effect";
import { ZoteroDialog, type ZoteroDialogTab } from "./zotero-dialog";
import { ZoteroApiKeyDialog } from "./zotero-panel";
import { useZoteroStore } from "@/stores/zotero-store";
import { ErrorBoundary } from "react-error-boundary";
import { ErrorFallback } from "@/components/error-fallback";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ReviewerWorkflowPanel } from "../reviewer-workflow";
import { ReferenceLinks } from "../agent-chat/markdown-renderer";
import { REVIEW_PAGES } from "@/lib/reviewer-workflow";
import { ArrowUpRightIcon, MessagesSquareIcon } from "lucide-react";
import {
  useAgentChatStore,
  lastCommunicationProvider,
} from "@/stores/agent-chat-store";
import { ThemeProvider } from "next-themes";
import { DEFAULT_APP_THEME } from "@/lib/app-theme";
import { toast } from "sonner";
import { clearDocCache } from "@/lib/mupdf/pdf-doc-cache";
import { getPanelWindowSession } from "@/lib/panel-window-runtime";
import { useDocumentStore } from "@/stores/document-store";
import { isMarkdownFile } from "@/lib/markdown";
import { useWorkspaceTheme } from "@/hooks/use-workspace-theme";
import { getCurrentWindow } from "@/lib/desktop/window";
import { hostInvoke } from "@/lib/desktop/bridge";
import { TrafficLightSafeHeader } from "@/components/window-titlebar";
import { Hint, TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { LatexEditor } from "./editor/latex-editor";
import { AgentFileReview } from "./editor/agent-file-review";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { PdfPreview } from "./preview/pdf-preview";
import { MarkdownPreview } from "./preview/markdown-preview";
import { CsvTable } from "./preview/csv-table";
import { ChatWorkspacePane } from "../agent-chat/chat-workspace-pane";
import { WorkspacePanel } from "./workspace-panel";
import { flushProjectCommentWrites } from "./editor/inline-comment-storage";

const emptyReviewerSnapshot = () => null;
const subscribeEmptyReviewer = () => () => {};

function PanelContent() {
  const session = getPanelWindowSession();
  if (!session) throw new Error("The owning workspace is no longer available.");
  const reviewer = useSyncExternalStore(
    session.reviewer?.subscribe ?? subscribeEmptyReviewer,
    session.reviewer?.getState ?? emptyReviewerSnapshot,
  );
  useWorkspaceTheme(session.mode);
  useKeyboardShortcuts(!session.reviewer);
  const author = useDocumentStore((state) => state.projectRole === "author");
  const extensionEnabled = useZoteroStore(
    (state) => state.status?.extensionEnabled,
  );
  const [citeOpen, setCiteOpen] = useState(false);
  const [citeTab, setCiteTab] = useState<ZoteroDialogTab>("cite");
  const [apiOpen, setApiOpen] = useState(false);
  const hostCite =
    author &&
    !session.reviewer &&
    (session.kind === "editor" || session.kind === "chat") &&
    extensionEnabled;
  useEffect(() => {
    if (!hostCite) {
      setCiteOpen(false);
      setApiOpen(false);
    }
  }, [hostCite]);
  const file = useDocumentStore((state) =>
    state.files.find((file) => file.id === session.fileId),
  );
  const workspaceSessionId = useDocumentStore(
    (state) => state.agentWorkspaceSessionId,
  );
  const wholeFileChange = useProposedChangesStore(
    (state) =>
      state.changes.find(
        (change) =>
          change.filePath === file?.relativePath &&
          change.workspaceSessionId === workspaceSessionId &&
          (change.binary || file?.type === "image" || file?.type === "pdf"),
      ) ?? null,
  );
  const chatTitle = useAgentChatStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.title ??
      "New Chat",
  );
  const provider = useAgentChatStore((state) =>
    lastCommunicationProvider(
      state.tabs.find((tab) => tab.id === state.activeTabId),
    ),
  );
  const expansion = {
    label:
      session.kind === "chat"
        ? "Chat"
        : session.kind === "editor"
          ? file?.type === "csv"
            ? "Raw"
            : "Editor"
          : file?.type === "csv"
            ? "Table"
            : isMarkdownFile(file)
              ? "Preview"
              : "PDF",
    expanded: false,
  };
  const windowTitle =
    session.kind === "reviewer-review"
      ? (REVIEW_PAGES.find(
          (step) => step.id === reviewer?.workflow.workflow?.viewingStep,
        )?.label ?? "Review")
      : session.kind === "reviewer-paper"
        ? (reviewer?.paper?.filePath ?? "PDF")
        : session.kind === "chat"
          ? chatTitle
          : (file?.name ?? "Panel");
  const projectName =
    session.projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? "Project";
  const showProject = async () => {
    try {
      if (window.catalex) {
        if (!(await hostInvoke<boolean>("desktop:window:focusOwner")))
          throw new Error("The project window is no longer available.");
      } else if (window.opener && !window.opener.closed) {
        window.opener.focus();
      } else {
        throw new Error("The project window is no longer available.");
      }
    } catch (error) {
      toast.error(`Could not show project window: ${String(error)}`);
    }
  };
  useEffect(() => {
    const flush = async () => {
      if (session.reviewer) {
        const snapshot = session.reviewer.getState();
        const scope = snapshot?.paper?.controls.commentScope;
        if (scope) await flushProjectCommentWrites(scope);
        await snapshot?.flush();
        return;
      }
      const state = session.document.getState();
      if (session.kind === "chat" && state.projectRole === "reviewer") return;
      if (
        state.projectRoot === session.projectRoot &&
        !state.agentWorkspaceRoot
      )
        await state.saveAllFiles({ requireClean: true });
      await flushProjectCommentWrites(session.projectRoot);
    };
    session.flush = flush;
    const host = getCurrentWindow();
    let closing = false;
    const close = async () => {
      if (closing) return;
      closing = true;
      try {
        await flush();
        await clearDocCache();
        if (window.catalex) await host.close();
        else window.close();
      } catch (error) {
        closing = false;
        void window.catalex?.invoke("desktop:window:cancelClose");
        toast.error(`Could not save: ${String(error)}`);
      }
    };
    session.close = close;
    const stop = window.catalex
      ? host.onCloseRequested(async (event) => {
          event.preventDefault();
          await close();
        })
      : Promise.resolve(() => {});
    return () => {
      if (session.flush === flush) session.flush = undefined;
      if (session.close === close) session.close = undefined;
      void stop.then((unlisten) => unlisten());
    };
  }, [session]);
  useEffect(() => {
    document.title = windowTitle;
    if (window.catalex) void getCurrentWindow().setTitle(windowTitle);
  }, [windowTitle]);
  return (
    <div
      className="flex h-screen min-w-0 flex-col overflow-clip bg-background text-foreground"
      data-panel-window={session.kind}
    >
      <TrafficLightSafeHeader
        trailing={
          <Hint content="Show project window">
            <Button
              variant="ghost"
              size="sm"
              className="ml-3 h-7 max-w-[40%] gap-1.5 border border-border/60 bg-muted/60 text-muted-foreground text-xs"
              aria-label={`Show project window: ${projectName}`}
              onClick={() => void showProject()}
            >
              <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
              <span className="truncate">{projectName}</span>
            </Button>
          </Hint>
        }
      >
        <span
          data-panel-window-title=""
          className="ml-3 flex min-w-0 items-center gap-2 font-medium text-sm"
          title={windowTitle}
        >
          {session.kind === "chat" &&
            (provider ? (
              <ProviderIcon provider={provider} />
            ) : (
              <MessagesSquareIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            ))}
          <span className="truncate">{windowTitle}</span>
        </span>
      </TrafficLightSafeHeader>
      <div className="min-h-0 flex-1 px-2 pb-2">
        {session.reviewer ? (
          session.kind === "reviewer-review" && reviewer ? (
            <ReferenceLinks reviewId={session.fileId}>
              <ReviewerWorkflowPanel controller={reviewer.workflow} />
            </ReferenceLinks>
          ) : (
            <WorkspacePanel
              className="h-full"
              data-workspace-panel-screen="true"
            >
              {reviewer?.paper ? (
                <PdfPreview
                  key={reviewer.paper.filePath}
                  standalonePdfData={reviewer.paper.source}
                  standaloneRootFileId={reviewer.paper.filePath}
                  reviewer={reviewer.paper.controls}
                  pageNavigation={reviewer.paper.navigation}
                />
              ) : null}
            </WorkspacePanel>
          )
        ) : session.kind === "editor" ? (
          <AgentFileReview file={file ?? null} change={wholeFileChange}>
            {({ current }) => (
              <LatexEditor
                suppressToolbar
                expansion={expansion}
                assistantMode={session.mode}
                chatLayout="workspace"
                selectionAiEnabled={false}
                agentFileReviewContent={current}
              />
            )}
          </AgentFileReview>
        ) : session.kind === "chat" ? (
          <ChatWorkspacePane expansion={expansion} />
        ) : (
          <WorkspacePanel expansion={expansion} className="h-full">
            {file?.type === "csv" ? (
              <CsvTable />
            ) : isMarkdownFile(file) ? (
              <MarkdownPreview editorVisible={false} />
            ) : (
              <PdfPreview editorVisible={false} />
            )}
          </WorkspacePanel>
        )}
      </div>
      {hostCite && (
        <>
          <ZoteroDialog
            open={citeOpen}
            activeTab={citeTab}
            onOpenChange={setCiteOpen}
            onTabChange={setCiteTab}
            originFileId={
              session.kind === "editor" ? session.fileId : undefined
            }
            targetChatId={session.kind === "chat" ? session.chatId : undefined}
            onOpenApiKeyDialog={() => setApiOpen(true)}
          />
          <ZoteroApiKeyDialog open={apiOpen} onOpenChange={setApiOpen} />
        </>
      )}
    </div>
  );
}

export function PanelWindow() {
  return (
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <ThemeProvider
        attribute="class"
        defaultTheme={DEFAULT_APP_THEME}
        enableSystem
      >
        <TooltipProvider>
          <SolarModeEffect />
          <PanelContent />
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
