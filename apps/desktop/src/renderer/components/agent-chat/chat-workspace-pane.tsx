import { useLibraryPromptsExpanded } from "@/hooks/use-library-prompts-expanded";
import {
  WorkspacePanel,
  WorkspacePanelHeader,
  type WorkspacePanelExpansion,
} from "../workspace/workspace-panel";
import {
  type ReactNode,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { usePreviewSearch } from "../workspace/preview/preview-search-panel";
import { AgentDraftNotice } from "./agent-question-prompt";
import type { ChatDrawerController } from "./agent-chat-drawer";
import { ChatComposer } from "./chat-composer";
import { ChatMessages } from "./chat-messages";
import { PromptSuggestions } from "./prompt-suggestions";
import { useSettingsStore } from "@/stores/settings-store";
import { useShallow } from "zustand/react/shallow";
import {
  useAgentChatStore,
  lastCommunicationDetails,
} from "@/stores/agent-chat-store";
import { formatClaudeModelName } from "@/lib/claude-models";
import {
  antigravityHistoryModelLabel,
  groupAntigravityModels,
} from "@/lib/antigravity-models";
import { formatCodexModelName, codexEffortLabel } from "@/lib/codex-models";
import { piModelLabel } from "@/lib/pi-models";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
import { usePiSetupStore } from "@/stores/pi-setup-store";

export type ChatReadinessTitle = {
  label: string;
  tone: "ready" | "pending" | "error";
};

type ChatWorkspacePaneProps = {
  controller?: ChatDrawerController;
  controlledTitle?: ChatReadinessTitle;
  expansion?: WorkspacePanelExpansion;
  displayControl?: ReactNode;
  header?: ReactNode;
  messages?: ReactNode;
  composer?: ReactNode;
  showTabBar?: boolean;
  composerTransferPhase?:
    | "idle"
    | "panel_exit"
    | "panel_tv_exit"
    | "panel_enter_prep"
    | "panel_enter";
  forceHideComposer?: boolean;
  acceptPendingAttachments?: boolean;
  /** Saved author chat history only; controlled reviewer messages are not searched. */
  searchAvailable?: boolean;
};

export function ChatWorkspacePane({
  expansion,
  displayControl,
  header,
  messages,
  composer,
  showTabBar = true,
  composerTransferPhase = "idle",
  forceHideComposer = false,
  acceptPendingAttachments = true,
  searchAvailable = true,
  controller,
  controlledTitle,
}: ChatWorkspacePaneProps) {
  const activeTab = useAgentChatStore((s) =>
    s.tabs.find((tab) => tab.id === s.activeTabId),
  );
  const projectRoot = useAgentChatStore((s) => s.chatProjectRoot);
  const panelRef = useRef<HTMLDivElement>(null);
  const [searchHost, setSearchHost] = useState<HTMLDivElement | null>(null);
  const search = usePreviewSearch(
    panelRef,
    JSON.stringify([projectRoot, activeTab?.id]),
    {
      active: searchAvailable && !controller && !messages,
      panelTestId: "chat-search-panel",
    },
  );
  const promptsPinned = useSettingsStore((s) => s.keepMiniPromptsOpen);
  const promptsFolded = !useLibraryPromptsExpanded(activeTab, promptsPinned);
  const lastExchange = useAgentChatStore(
    useShallow((s) =>
      lastCommunicationDetails(s.tabs.find((tab) => tab.id === s.activeTabId)),
    ),
  );
  const provider = lastExchange?.provider;
  const selectedProvider = useAgentChatStore((s) => s.selectedProvider);
  // Read existing setup state only. Rendering this label never starts a check.
  const claudeStatus = useClaudeSetupStore((s) =>
    !provider && selectedProvider === "claude" ? s.status : undefined,
  );
  const codexStatus = useCodexSetupStore((s) =>
    !provider && selectedProvider === "codex" ? s.status : undefined,
  );
  const piStatus = usePiSetupStore((s) =>
    !provider && selectedProvider === "pi" ? s.status : undefined,
  );
  const antigravityStatus = useAntigravitySetupStore((s) =>
    !provider && selectedProvider === "antigravity" ? s.status : undefined,
  );
  const antigravityModels = useAntigravitySetupStore((s) =>
    provider === "antigravity" ? s.models : undefined,
  );
  const authorStatus =
    claudeStatus ?? codexStatus ?? piStatus ?? antigravityStatus;
  const authorReadinessLabel =
    authorStatus === "checking"
      ? "Checking agent…"
      : authorStatus === "not-authenticated"
        ? "Sign-in required"
        : authorStatus === "disabled" ||
            authorStatus === "not-installed" ||
            authorStatus === "missing-git"
          ? "Setup required"
          : authorStatus === "error"
            ? "Agent unavailable"
            : "Ready";
  const readiness: ChatReadinessTitle = controlledTitle ?? {
    label: authorReadinessLabel,
    tone:
      authorReadinessLabel === "Ready"
        ? "ready"
        : authorStatus === "error"
          ? "error"
          : "pending",
  };
  const model = lastExchange?.model
    ? provider === "claude"
      ? formatClaudeModelName(lastExchange.model)
      : provider === "pi"
        ? piModelLabel(lastExchange.model)
        : provider === "antigravity"
          ? antigravityHistoryModelLabel(
              groupAntigravityModels(antigravityModels ?? []),
              lastExchange.model,
            )
          : formatCodexModelName(lastExchange.model)
    : undefined;
  const details = [
    model,
    provider !== "antigravity" && lastExchange?.effort
      ? codexEffortLabel(lastExchange.effort)
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const showAuthorExchange = !controlledTitle && !!provider;
  const titleTransitionKey = JSON.stringify(
    showAuthorExchange
      ? [provider, model, lastExchange?.effort]
      : [readiness.label, readiness.tone],
  );
  const title = showAuthorExchange ? (
    <span className="flex min-w-0 items-baseline gap-2">
      <span data-chat-last-provider="" className="shrink-0">
        {provider === "claude"
          ? "Claude"
          : provider === "codex"
            ? "Codex"
            : provider === "antigravity"
              ? "Antigravity"
              : "Pi"}
      </span>
      {details && (
        <span
          data-chat-last-model=""
          className="truncate font-normal text-muted-foreground text-xs"
          title={[lastExchange?.model, lastExchange?.effort]
            .filter(Boolean)
            .join(" · ")}
        >
          {details}
        </span>
      )}
    </span>
  ) : (
    <span data-chat-readiness="" className="flex min-w-0 items-center gap-2">
      <span className="truncate">{readiness.label}</span>
      <span
        data-chat-readiness-dot=""
        aria-hidden="true"
        className={
          readiness.tone === "ready"
            ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
            : readiness.tone === "error"
              ? "size-1.5 shrink-0 rounded-full bg-red-500"
              : "size-1.5 shrink-0 rounded-full bg-amber-500"
        }
      />
    </span>
  );
  const previousTitle = useRef({ key: titleTransitionKey, title });
  const [outgoingTitle, setOutgoingTitle] = useState<{
    title: ReactNode;
  } | null>(null);
  const currentTitleRef = useRef<HTMLSpanElement>(null);
  const outgoingTitleRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const previous = previousTitle.current;
    previousTitle.current = { key: titleTransitionKey, title };
    if (previous.key === titleTransitionKey) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setOutgoingTitle(null);
      return;
    }
    setOutgoingTitle({ title: previous.title });
  }, [title, titleTransitionKey]);

  useLayoutEffect(() => {
    if (!outgoingTitle || !currentTitleRef.current || !outgoingTitleRef.current)
      return;
    const timing = {
      duration: 170,
      easing: "cubic-bezier(0.18, 0.9, 0.24, 1)",
      fill: "both" as const,
    };
    const incoming = currentTitleRef.current.animate(
      [{ opacity: 0 }, { opacity: 1 }],
      timing,
    );
    const outgoing = outgoingTitleRef.current.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      timing,
    );
    let active = true;
    void Promise.all([incoming.finished, outgoing.finished])
      .then(() => {
        if (active) setOutgoingTitle(null);
      })
      .catch(() => {});
    return () => {
      active = false;
      incoming.cancel();
      outgoing.cancel();
    };
  }, [outgoingTitle]);

  const chatSearchAvailable = searchAvailable && !controller && !messages;
  return ChatWorkspacePaneSurface({
    panelRef,
    searchSlot: chatSearchAvailable ? (
      <div ref={setSearchHost} className="shrink-0" />
    ) : undefined,
    expansion,
    displayControl,
    header:
      header ??
      (showTabBar && (
        <WorkspacePanelHeader
          actionsLabel="Chat"
          findAction={chatSearchAvailable ? search.show : undefined}
          findOpen={search.open}
        >
          <div
            data-chat-panel-title
            className="flex min-w-0 flex-1 items-center px-1 font-medium text-sm"
          >
            <div className="relative flex h-5 min-w-0 flex-1 items-center">
              <span
                ref={currentTitleRef}
                data-chat-title-current=""
                className="flex min-w-0 items-center"
              >
                {title}
              </span>
              {outgoingTitle && (
                <span
                  ref={outgoingTitleRef}
                  data-chat-title-outgoing=""
                  aria-hidden="true"
                  inert
                  className="pointer-events-none absolute inset-0 flex min-w-0 items-center overflow-hidden"
                >
                  {outgoingTitle.title}
                </span>
              )}
            </div>
          </div>
        </WorkspacePanelHeader>
      )),
    messages: controller
      ? controller.messages
      : (messages ?? (
          <ChatMessages
            reservePromptSpace
            search={search}
            searchHost={searchHost}
          />
        )),
    composer: controller
      ? controller.composer({
          open: true,
          showMessages: true,
          sessionsInHeader: false,
        })
      : (composer ?? (
          <ChatComposer
            isOpen
            isExpanded
            acceptPendingAttachments={acceptPendingAttachments}
          />
        )),
    notice: controller ? controller.notice : <AgentDraftNotice />,
    foldedPromptToggle:
      !controller && promptsFolded ? <PromptSuggestions /> : undefined,
    composerTransferPhase,
    forceHideComposer,
  });
}

export function ChatWorkspacePaneSurface({
  panelRef,
  searchSlot,
  expansion,
  displayControl,
  header,
  messages,
  composer,
  notice,
  foldedPromptToggle,
  composerTransferPhase = "idle",
  forceHideComposer = false,
}: ChatWorkspacePaneProps & {
  panelRef?: Ref<HTMLDivElement>;
  searchSlot?: ReactNode;
  notice?: ReactNode;
  foldedPromptToggle?: ReactNode;
}) {
  return (
    <WorkspacePanel
      ref={panelRef}
      expansion={expansion}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      {header}
      {searchSlot}
      <div
        data-chat-messages
        className="chat-conversation-fade relative min-h-0 flex-1 overflow-hidden"
      >
        {messages}
      </div>
      {notice}
      {(displayControl || foldedPromptToggle) && (
        <div
          data-chat-mode-row
          className="relative flex min-h-[34px] shrink-0 items-center justify-center px-3 pt-1"
        >
          {displayControl}
          {foldedPromptToggle && (
            <div
              data-folded-prompt-toggle="full"
              className="fade-in absolute right-3 bottom-0 animate-in duration-200 motion-reduce:animate-none"
            >
              {foldedPromptToggle}
            </div>
          )}
        </div>
      )}
      <div
        data-chat-composer-shell="true"
        data-composer-transfer-phase={composerTransferPhase}
        className="flex min-h-0 flex-col"
        style={{
          opacity: forceHideComposer
            ? 0
            : composerTransferPhase === "panel_enter_prep"
              ? 0
              : 1,
          transform: forceHideComposer
            ? "translate3d(0, 105%, 0)"
            : composerTransferPhase === "panel_enter_prep"
              ? "translate3d(0, 105%, 0)"
              : composerTransferPhase === "panel_tv_exit"
                ? "translate3d(0, 0, 0)"
                : composerTransferPhase === "panel_exit"
                  ? "translate3d(0, 105%, 0) scaleX(0.9) scaleY(1.14)"
                  : "translate3d(0, 0, 0)",
          transformOrigin:
            composerTransferPhase === "panel_tv_exit" ? "50% 50%" : "50% 100%",
          transition:
            composerTransferPhase === "panel_enter"
              ? "transform 210ms cubic-bezier(0.18, 1.15, 0.24, 1), opacity 170ms cubic-bezier(0.18, 0.9, 0.24, 1)"
              : composerTransferPhase === "panel_exit"
                ? "none"
                : "none",
          animation:
            composerTransferPhase === "panel_exit"
              ? "composer-rush-exit-panel 190ms both linear"
              : composerTransferPhase === "panel_tv_exit"
                ? "workspace-drawer-tv-off 220ms both cubic-bezier(0.55, 0.06, 0.68, 0.19)"
                : "none",
          pointerEvents: forceHideComposer
            ? "none"
            : composerTransferPhase === "panel_enter_prep" ||
                composerTransferPhase === "panel_exit" ||
                composerTransferPhase === "panel_tv_exit"
              ? "none"
              : undefined,
        }}
      >
        {composer}
      </div>
    </WorkspacePanel>
  );
}
