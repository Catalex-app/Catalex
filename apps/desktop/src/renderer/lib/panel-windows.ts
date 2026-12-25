import { useZoteroStore } from "@/stores/zotero-store";
import { LARGE_FILE_THRESHOLD } from "./project-files";
import { agentProjectRoot } from "./agent-runtime-project";
import { browserHarness, hostInvoke } from "./desktop/bridge";
import { compileWorkspace, stopCompilation } from "./workspace-compile";
import { getPublishedCompilation } from "./latex-compiler";
import { useProjectStore } from "@/stores/project-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useHistoryWorkspaceStore } from "@/stores/history-workspace-store";
import { useHistoryStore } from "@/stores/history-store";
import { useAgentQuestionStore } from "@/stores/agent-question-store";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { usePausedReviewStore } from "@/stores/paused-review-store";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
import { usePiSetupStore } from "@/stores/pi-setup-store";
import {
  useDocumentStore,
  getPdfBytes,
  resolveTexRoot,
} from "@/stores/document-store";
import {
  useAgentChatStore,
  createChatPanelStore,
} from "@/stores/agent-chat-store";
import { toast } from "sonner";
import type {
  PanelWindowKind,
  PanelWindowSession,
  ReviewerPanelKind,
  ReviewerPanelSnapshot,
} from "./panel-window-runtime";
import { notifyPanelSessionsChanged } from "./panel-window-runtime";
import type { WorkspaceMode } from "./ui-theme";

export function openPanelWindow(
  kind: PanelWindowKind,
  mode: WorkspaceMode,
  target: {
    fileId?: string;
    chatId?: string;
    initialScroll?: PanelWindowSession["initialScroll"];
  } = {},
) {
  const state = useDocumentStore.getState();
  if (!state.projectRoot) return;
  const projectRoot =
    kind === "chat" ? agentProjectRoot(state) : state.projectRoot;
  if (!projectRoot) return;
  const requestedFileId = target.fileId ?? state.activeFileId;
  const requestedFile = state.files.find((file) => file.id === requestedFileId);
  // Only a LaTeX preview belongs to a compilation root.
  const fileId =
    kind === "preview" && requestedFile?.type === "tex"
      ? resolveTexRoot(requestedFileId, state.files)
      : requestedFileId;
  const chatId =
    kind === "chat"
      ? (target.chatId ?? useAgentChatStore.getState().activeTabId)
      : undefined;
  if (kind === "chat") {
    const chat = useAgentChatStore.getState();
    if (
      chat.chatProjectRoot !== projectRoot ||
      chat.isLeavingProject ||
      !chat.tabs.some((tab) => tab.id === chatId && !tab.archived)
    )
      return;
  } else if (!state.files.some((file) => file.id === fileId)) return;
  if (
    focusPanelWindow(kind, state.projectRoot, kind === "chat" ? chatId : fileId)
  )
    return;
  const chatView = chatId ? createChatPanelStore(chatId) : undefined;
  const session: PanelWindowSession = {
    kind,
    mode,
    fileId,
    chatId,
    initialScroll: target.initialScroll,
    projectRoot: state.projectRoot,
    document: useDocumentStore,
    stores: {
      ...(state.projectRole === "author" ? { zotero: useZoteroStore } : {}),
      chat: chatView?.store ?? useAgentChatStore,
      settings: useSettingsStore,
      projects: useProjectStore,
      history: useHistoryStore,
      historyWorkspace: useHistoryWorkspaceStore,
      questions: useAgentQuestionStore,
      reviews: useAgentReviewQueueStore,
      proposals: useProposedChangesStore,
      paused: usePausedReviewStore,
      claude: useClaudeSetupStore,
      codex: useCodexSetupStore,
      antigravity: useAntigravitySetupStore,
      pi: usePiSetupStore,
    },
    pdf: getPdfBytes,
    compilation: getPublishedCompilation,
    compile: compileWorkspace,
    stopCompilation,
    window: null,
    browserHarness: import.meta.env.DEV ? browserHarness() : undefined,
  };
  const child = launchPanelWindow(session, () => {
    stop();
    stopChat?.();
    chatView?.dispose();
  });
  if (!child) {
    chatView?.dispose();
    return;
  }
  const file = state.files.find((item) => item.id === fileId);
  if (
    kind === "editor" &&
    file &&
    file.content === undefined &&
    file.type !== "image" &&
    file.type !== "pdf" &&
    !file.isBinary &&
    (file.fileSize ?? 0) <= LARGE_FILE_THRESHOLD
  )
    void state.loadFileContent(file.id);
  notifyPanelSessionsChanged();
  const stop = useDocumentStore.subscribe((next) => {
    if (
      (kind === "chat" ? agentProjectRoot(next) : next.projectRoot) !==
        projectRoot ||
      (kind !== "chat" &&
        !next.files.some((file) => file.id === session.fileId) &&
        !next.isAgentWorkspaceReadOnly &&
        !next.isApplyingAgentDraft &&
        !(
          next.agentWorkspaceRoot &&
          next.sourceViewSnapshot?.files.some(
            (file) => file.id === session.fileId,
          )
        ))
    ) {
      if (session.close) void session.close();
      else child.close();
    }
  });
  const stopChat = chatId
    ? useAgentChatStore.subscribe((next) => {
        const chat = next.tabs.find((tab) => tab.id === chatId);
        if (!chat || chat.archived) {
          if (session.close) void session.close();
          else child.close();
        }
      })
    : undefined;
}

function focusPanelWindow(
  kind: PanelWindowSession["kind"],
  projectRoot: string,
  target?: string,
) {
  for (const [token, session] of window.__catalexPanelSessions ?? []) {
    if (
      session.kind !== kind ||
      session.projectRoot !== projectRoot ||
      (kind === "chat" ? session.chatId : session.fileId) !== target ||
      !session.window ||
      session.window.closed
    )
      continue;
    if (window.catalex) {
      void hostInvoke<boolean>("desktop:window:focusPanel", { token })
        .then((focused) => {
          if (!focused)
            throw new Error("The panel window is no longer available.");
        })
        .catch(() => toast.error("Could not show the panel window."));
    } else {
      session.window.focus();
    }
    return true;
  }
  return false;
}

function launchPanelWindow(session: PanelWindowSession, dispose: () => void) {
  const sessions = (window.__catalexPanelSessions ??= new Map());
  const token = crypto.randomUUID();
  sessions.set(token, session);
  const url = new URL(window.location.href);
  url.search = new URLSearchParams({ "panel-window": token }).toString();
  url.hash = "";
  const child = window.open(
    url.href,
    `catalex-panel-${token}`,
    "popup,width=960,height=720",
  );
  if (!child) {
    sessions.delete(token);
    toast.error("Could not open the panel window.");
    return;
  }
  session.window = child;
  const interval = window.setInterval(() => {
    if (!child.closed) return;
    clearInterval(interval);
    dispose();
    sessions.delete(token);
    notifyPanelSessionsChanged();
  }, 1000);
  return child;
}

export function openReviewerPanelWindow(
  kind: ReviewerPanelKind,
  projectRoot: string,
  reviewId: string,
  reviewer: NonNullable<PanelWindowSession["reviewer"]>,
) {
  if (focusPanelWindow(kind, projectRoot, reviewId)) return;
  let stop: (() => void) | undefined;
  const child = launchPanelWindow(
    {
      kind,
      mode: "duet",
      fileId: reviewId,
      projectRoot,
      reviewer,
      document: useDocumentStore,
      stores: {
        settings: useSettingsStore,
        claude: useClaudeSetupStore,
        codex: useCodexSetupStore,
        antigravity: useAntigravitySetupStore,
        pi: usePiSetupStore,
      },
      pdf: getPdfBytes,
      compilation: getPublishedCompilation,
      compile: compileWorkspace,
      stopCompilation,
      window: null,
      browserHarness: import.meta.env.DEV ? browserHarness() : undefined,
    },
    () => stop?.(),
  );
  if (child)
    stop = reviewer.subscribe((state: ReviewerPanelSnapshot | null) => {
      if (!state) child.close();
    });
}
