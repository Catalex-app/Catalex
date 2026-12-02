import type { ChatContextBadge } from "@/lib/chat-context";
import { ChatPromptShelf } from "./agent-chat/chat-composer-input";
import { ChatTabBar, ChatMiniBar } from "./agent-chat/chat-tab-bar";
import { collapsedStatus } from "./agent-chat/collapsed-status";
import {
  SessionSelector,
  type SessionNavigationController,
} from "./agent-chat/session-selector";
import { PromptSuggestions } from "./agent-chat/prompt-suggestions";
import { usePromptLibrary } from "@/stores/prompt-library-store";
import { useSettingsStore } from "@/stores/settings-store";
import { areLibraryPromptsExpanded } from "@/lib/prompt-library";
import { consumeKey, isComposingKey } from "@/lib/keyboard-events";
import type { LibraryPrompt } from "../../prompt-library";
import type { ReviewSource } from "@/lib/reviewer-workflow";
import { useReviewerAgentSelection } from "@/hooks/use-reviewer-agent-selection";
import { ChatComposer } from "@/components/agent-chat/chat-composer";
import { ChatModelPicker } from "@/components/agent-chat/chat-model-picker";
import {
  ChatMessages,
  toChatStreamMessage,
  type ControlledChatMessage,
} from "@/components/agent-chat/chat-messages";
import {
  AgentChatDrawer,
  ChatDisplayControl,
  type ChatDisplayMode,
  type ChatDrawerController,
} from "@/components/agent-chat/agent-chat-drawer";
import { MarkdownEditor } from "@/components/workspace/editor/markdown-editor";
import { ProblemsMotion } from "@/components/workspace/editor/problems-motion";
import { ReviewBarLayout, reviewActions } from "./workspace/review-bar-layout";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { scaleTrackColor } from "./assessment-track-colors";
import * as Dnd from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import * as Sortable from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  CheckIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  CircleMinusIcon,
  CirclePlusIcon,
  ContrastIcon,
  ChevronRightIcon,
  LockIcon,
  ChevronDownIcon,
  FileCheckIcon,
  GaugeIcon,
  GripVerticalIcon,
  ListIcon,
  MessageSquareTextIcon,
  DownloadIcon,
  RefreshCwIcon,
  LoaderCircleIcon,
  PlusIcon,
  PencilIcon,
  Trash2Icon,
  TextIcon,
  XIcon,
} from "lucide-react";
import {
  reviewContextBadge,
  type ReviewerContext,
  type ReviewerWorkflowController,
} from "@/hooks/use-reviewer-workflow";
import {
  REVIEW_STEPS,
  assessmentHasScores,
  isListedPoint,
  isResolvedPoint,
  reviewStageStatus,
  scaleIndex,
  scaleValueAt,
  scaleValueCount,
  type ReviewDimension,
  type ReviewStep,
  type ReviewPoint,
} from "@/lib/reviewer-workflow";
import { invoke } from "@/lib/desktop/core";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { badgeVariants } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  WorkspacePanel,
  WorkspacePanelHeader,
  WORKSPACE_TITLE_CLASS_NAME,
  type WorkspacePanelExpansion,
} from "@/components/workspace/workspace-panel";
import { Hint } from "@/components/ui/tooltip";
import {
  SidebarRow,
  SidebarRowIcon,
  SidebarTreeGuide,
} from "@/components/workspace/sidebar-layout";

const mutedStageColor = "text-muted-foreground";
const stageStatuses = {
  locked: { label: "Locked", Icon: LockIcon, color: mutedStageColor },
  empty: {
    label: "Not started",
    Icon: CircleDashedIcon,
    color: mutedStageColor,
  },
  inProgress: {
    label: "In progress",
    Icon: ContrastIcon,
    color: "text-yellow-500 dark:text-yellow-400",
  },
  done: {
    label: "Done",
    Icon: CircleCheckIcon,
    color: "text-green-600 dark:text-green-500",
  },
};
const stageIcons = {
  summary: TextIcon,
  strongPoints: CirclePlusIcon,
  weakPoints: CircleMinusIcon,
  questions: CircleHelpIcon,
  feedback: MessageSquareTextIcon,
  assessment: GaugeIcon,
  review: FileCheckIcon,
};
const stageIconProps = (color: string) => ({
  "aria-hidden": true,
  className: `size-3.5 shrink-0 ${color} [&.lucide-contrast>path]:origin-center [&.lucide-contrast>path]:scale-[1.55] [&.lucide-contrast>path]:fill-current [&.lucide-circle-check]:fill-current [&.lucide-circle-check>path]:stroke-background`,
});

const submittedPointText = (point: ReviewPoint) =>
  point.submittedText ??
  (point.aiResponse ||
  point.discussion.some((message) => message.role === "assistant") ||
  isResolvedPoint(point)
    ? point.originalText || null
    : null);
const fail = (
  controller: ReviewerWorkflowController,
  action: () => Promise<unknown>,
) => {
  void action().catch((error) => controller.setError(String(error)));
};

function reviewerSessionNavigation(
  controller: ReviewerWorkflowController,
): SessionNavigationController {
  return {
    sessions: controller.conversations.map((conversation) => ({
      shared_session_id: conversation.id,
      title: conversation.title,
      last_modified: Date.parse(conversation.createdAt) / 1000 || 0,
      archived: false,
      last_provider: "",
    })),
    selectedId: controller.activeConversation?.id ?? null,
    busy: !!controller.running || controller.acting,
    onSelect: (id) => fail(controller, () => controller.selectConversation(id)),
    onNew: () => fail(controller, controller.newConversation),
  };
}

export function ReviewerWorkflowNavigation({
  controller,
}: {
  controller: ReviewerWorkflowController;
}) {
  const { workflow, running } = controller;
  const [expanded, setExpanded] = useState<
    Partial<Record<ReviewStep, boolean>>
  >({});
  useEffect(() => {
    if (workflow)
      setExpanded((previous) => ({
        ...previous,
        [workflow.viewingStep]: true,
      }));
  }, [workflow?.reviewId, workflow?.viewingStep]);
  if (!workflow)
    return (
      <p className="px-2 text-muted-foreground text-xs">
        {controller.loading
          ? "Loading review…"
          : "Choose the files to review to begin"}
      </p>
    );
  const busy = !!running || controller.acting;
  return (
    <nav aria-label="Review steps" className="min-h-0">
      {REVIEW_STEPS.map((step) => {
        const selected = workflow.viewingStep === step.id;
        const status = reviewStageStatus(workflow, step.id, controller.draft);
        const { label, Icon, color } = stageStatuses[status];
        const StageIcon = stageIcons[step.id];
        const locked = status === "locked";
        const hasChildren = !locked && step.id === "review";
        const isExpanded = expanded[step.id] ?? selected;
        const disabled = busy;
        const childrenId = `review-children-${step.id}`;
        return (
          <div key={step.id} className="relative">
            {hasChildren && isExpanded && (
              <SidebarTreeGuide depth={0} data-review-tree-guide />
            )}
            <Hint content={label} side="left">
              <div className="relative">
                <SidebarRow
                  className={cn(
                    "py-1.5",
                    selected &&
                      !hasChildren &&
                      "bg-sidebar-accent text-sidebar-accent-foreground",
                  )}
                  aria-current={selected ? "step" : undefined}
                  aria-description={label}
                  disabled={disabled}
                  onClick={() => {
                    setExpanded((previous) => ({
                      ...previous,
                      [step.id]: true,
                    }));
                    fail(controller, () => controller.navigate(step.id));
                  }}
                >
                  <SidebarRowIcon
                    className={hasChildren ? mutedStageColor : undefined}
                  >
                    {hasChildren ? (
                      isExpanded ? (
                        <ChevronDownIcon className="size-4" />
                      ) : (
                        <ChevronRightIcon className="size-4" />
                      )
                    ) : (
                      <StageIcon
                        className="size-4 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </SidebarRowIcon>
                  <span className="min-w-0 flex-1 truncate">{step.label}</span>
                  <Icon {...stageIconProps(color)} />
                </SidebarRow>
                {hasChildren && (
                  <button
                    type="button"
                    aria-label={`${isExpanded ? "Collapse" : "Expand"} ${step.label}`}
                    aria-expanded={isExpanded}
                    aria-controls={childrenId}
                    disabled={disabled}
                    className="absolute top-1/2 left-2 flex size-4 -translate-y-1/2 items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-not-allowed"
                    onClick={() =>
                      setExpanded((previous) => ({
                        ...previous,
                        [step.id]: !isExpanded,
                      }))
                    }
                  />
                )}
              </div>
            </Hint>
            {hasChildren && isExpanded && (
              <div id={childrenId}>
                {step.id === "review" &&
                  (
                    [
                      { id: "review", label: "Review" },
                      { id: "trace", label: "Deliberation trace" },
                    ] as const
                  ).map((section) => (
                    <SidebarRow
                      key={section.id}
                      depth={1}
                      aria-label={section.label}
                      disabled={disabled}
                      aria-current={
                        selected && controller.outputKind === section.id
                          ? "true"
                          : undefined
                      }
                      className={cn(
                        "py-1.5",
                        selected &&
                          controller.outputKind === section.id &&
                          "bg-sidebar-accent text-sidebar-accent-foreground",
                      )}
                      onClick={() =>
                        fail(controller, () =>
                          controller.selectOutput(section.id),
                        )
                      }
                    >
                      <SidebarRowIcon>
                        <ListIcon className="size-4" />
                      </SidebarRowIcon>
                      <span className="min-w-0 flex-1 truncate">
                        {section.label}
                      </span>
                    </SidebarRow>
                  ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function ReviewerWorkflowPanel({
  controller,
  chatDisplay,
  chatHidden,
  drawerMotion,
  expansion,
  setup,
  renderWorkspace,
}: {
  /** Places the card stack and the stage header inside the project workspace. */
  renderWorkspace?: (cards: ReactNode, header: ReactNode) => ReactNode;
  /** Unmounts the drawer while another workspace mode owns the chat. */
  chatHidden?: boolean;
  drawerMotion?: Pick<
    React.ComponentProps<typeof AgentChatDrawer>,
    | "isExiting"
    | "introPreparing"
    | "introRevealActive"
    | "composerTransferPhase"
  >;
  /** Expand and pop-out controls for the main card of the current stage. */
  expansion?: WorkspacePanelExpansion;
  /** Replaces the stage cards until the review can start. */
  setup?: ReactNode;
  chatDisplay?: {
    mode: ChatDisplayMode;
    height?: number;
    onChange: (mode: ChatDisplayMode, height?: number) => void;
  };
  controller: ReviewerWorkflowController;
}) {
  const { workflow, point, draft, error, running } = controller;
  const agent = useReviewerAgentSelection();
  const library = usePromptLibrary("reviewer");
  const [promptsExpanded, setPromptsExpanded] = useState<boolean>();
  const promptsPinned = useSettingsStore((s) => s.keepMiniPromptsOpen);
  const setPromptsPinned = useSettingsStore((s) => s.setKeepMiniPromptsOpen);
  const [replaceDialog, setReplaceDialog] = useState(false);
  const step = REVIEW_STEPS.find((item) => item.id === workflow?.viewingStep);
  const status =
    step && workflow ? reviewStageStatus(workflow, step.id, draft) : null;
  const locked = status === "locked";
  const hasChat = !locked && !!step?.hasPrompts;
  const conversationId = controller.activeConversation?.id;
  useEffect(() => {
    setPromptsExpanded(undefined);
  }, [workflow?.viewingStep, conversationId]);
  useEffect(() => {
    if (controller.acceptedRequestId) setPromptsExpanded(false);
  }, [controller.acceptedRequestId]);
  const stageExchanges = (workflow?.events ?? []).filter(
    (event) => event.kind === "agentExchange" && event.step === step?.id,
  );
  const exchanges = stageExchanges.filter(
    (event) =>
      (event.detail as { conversationId?: string }).conversationId ===
      conversationId,
  );
  const legacyPoint =
    hasChat && !exchanges.length && conversationId?.startsWith("legacy-")
      ? point
      : undefined;
  const hasHistory =
    stageExchanges.length > 0 ||
    controller.conversations.some(({ id }) => id.startsWith("legacy-"));
  // A stage's first turn needs a predefined prompt. Later chats can start with a message.
  const promptOnly = !running && !hasHistory;
  const hasConversation = exchanges.length > 0 || !!legacyPoint;
  const showPrompts =
    promptOnly ||
    areLibraryPromptsExpanded(hasConversation, promptsPinned, promptsExpanded);
  const [localDrawerMode, setDrawerMode] = useState<"mini" | "half">("mini");
  const drawerMode: "mini" | "half" =
    (chatDisplay?.mode ?? localDrawerMode) === "mini" ? "mini" : "half";
  // A drag that opens the chat reports its height through an earlier render.
  const drawerModeRef = useRef(drawerMode);
  drawerModeRef.current = drawerMode;
  const assessmentOnly = workflow?.viewingStep === "assessment";
  const drawerOpen = !promptOnly && drawerMode === "half";
  const [drawerInset, setDrawerInset] = useState(0);
  const showDrawer = hasChat && !chatHidden && !setup;
  const [localDrawerHeight, setDrawerHeight] = useState<number>();
  const drawerHeight = chatDisplay ? chatDisplay.height : localDrawerHeight;
  const preferenceKey =
    !chatDisplay && workflow
      ? `catalex-reviewer-drawer:${workflow.reviewId}`
      : null;
  useEffect(() => {
    if (!preferenceKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
      setDrawerMode(
        saved?.mode === "full" || saved?.mode === "half" ? "half" : "mini",
      );
      setDrawerHeight(
        typeof saved?.height === "number" ? saved.height : undefined,
      );
    } catch {
      setDrawerMode("mini");
    }
  }, [preferenceKey]);
  const saveDrawer = (mode: "mini" | "half", height = drawerHeight) => {
    if (chatDisplay) {
      chatDisplay.onChange(mode, height);
      return;
    }
    setDrawerMode(mode);
    setDrawerHeight(height);
    if (preferenceKey)
      localStorage.setItem(preferenceKey, JSON.stringify({ mode, height }));
  };
  const busy = !!running || controller.acting;
  const isTextStep = !!step && step.id !== "assessment" && step.id !== "review";
  const isSummary = step?.id === "summary";
  const resolved = !!point && isResolvedPoint(point);
  const proposal = point?.proposedBy === "assistant";
  const documentText = draft.dirty
    ? draft.text
    : resolved
      ? (point.finalText ?? draft.text)
      : proposal
        ? (point.proposedText ?? draft.text)
        : draft.text;
  const ask = (
    operation: "critique" | "discuss" | "suggest",
    promptText?: string,
  ) => {
    fail(controller, () =>
      controller.startAgent(operation, agent.selection, { promptText }),
    );
  };
  const resolvePoint = (
    resolution: Parameters<ReviewerWorkflowController["resolve"]>[0],
  ) => fail(controller, () => controller.resolve(resolution));
  const stageBadge = status && stageStatuses[status];
  const chip = stageBadge && (
    <>
      <stageBadge.Icon {...stageIconProps(stageBadge.color)} />
      <span className="truncate">{stageBadge.label}</span>
    </>
  );
  const chipProps = {
    "data-review-stage-status": status,
    className: cn(
      badgeVariants({ variant: "outline" }),
      "ml-2 min-w-0 gap-1",
      assessmentOnly &&
        "@max-[12rem]/file-switcher:ml-1 @max-[12rem]/file-switcher:px-1 @max-[12rem]/file-switcher:text-[10px]",
    ),
  };
  const setStageStatus = (value: string) =>
    fail(controller, () => controller.setStageDone(value === "done"));
  const proposalNotice = (
    <p className="text-muted-foreground text-xs">
      Suggested a revision. Review it in the editor.
    </p>
  );
  const [reveal, setReveal] = useState<{
    stage: ReviewStep;
    from: number;
    to: number;
  }>();
  useEffect(() => {
    setReveal(undefined);
  }, [step?.id]);
  const activate = (
    context: ReviewerContext,
    requestId?: string,
    index?: number,
  ) => {
    if (context.kind === "paperSelection") {
      controller.revealPaperContext(context, requestId, index);
    } else {
      fail(controller, async () => {
        const stage = context.file ?? step?.id;
        if (!stage) return;
        if (stage !== step?.id) await controller.navigate(stage);
        if (context.kind === "reviewSelection")
          setReveal({
            stage,
            from: context.from,
            to: context.to,
          });
      });
    }
  };
  const sentContextProps = (
    contexts: ReviewerContext[] | undefined,
    requestId: string,
  ) => {
    if (!contexts?.length) return {};
    const visibleContexts = contexts.flatMap((context, index) =>
      context.kind === "reviewText" && (context.file ?? step?.id) === step?.id
        ? []
        : [{ badge: reviewContextBadge(context, step?.id), context, index }],
    );
    return {
      contexts: visibleContexts.map(({ badge }) => badge),
      onActivateContext: (badge: ChatContextBadge) => {
        const entry = visibleContexts.find((entry) => entry.badge === badge);
        if (entry) activate(entry.context, requestId, entry.index);
      },
    };
  };
  const contextBadges = useMemo(
    () =>
      controller.composerContexts
        .filter(
          ({ request }) =>
            request.kind !== "reviewText" ||
            (request.file ?? step?.id) !== step?.id,
        )
        .map(({ badge }) => badge),
    [controller.composerContexts, step?.id],
  );
  const activateComposerContext = (badge: ChatContextBadge) => {
    const context = controller.composerContexts.find(
      (item) => item.badge === badge,
    );
    if (context) activate(context.request);
  };
  const isLiveContext = (badge: ChatContextBadge) =>
    !badge.selectionPinned &&
    badge.selectionKey?.startsWith("review:") === true;
  const items: ControlledChatMessage[] = [];
  let exchangeError: string | null = null;
  for (const event of exchanges) {
    const exchange = event.detail as {
      requestId: string;
      task: string;
      response: string;
      error: string | null;
      sources?: ReviewSource[];
      contexts?: ReviewerContext[];
      droppedEvidence?: number;
      proposedText?: string | null;
      points?: string[];
      pointIds?: string[];
    };
    exchangeError = exchange.error;
    // Earlier exchanges recorded the IDs of added suggestions. Split replies
    // could also contain points, but only displayed them in the split preview.
    const suggestedPoints =
      exchange.pointIds?.length === 0 ? [] : (exchange.points ?? []);
    const text = suggestedPoints.length
      ? `${exchange.response}\n\n${suggestedPoints
          .map(
            (point, index) =>
              `${index + 1}. ${point.trim().replace(/\n/g, "\n    ")}`,
          )
          .join("\n")}`
      : exchange.response;
    items.push({
      id: `task-${exchange.requestId}`,
      role: "human",
      text: exchange.task,
      ...sentContextProps(exchange.contexts, exchange.requestId),
    });
    items.push({
      id: `stream-${exchange.requestId}`,
      role: "assistant",
      text,
      referenceSources: exchange.error ? [] : (exchange.sources ?? []),
      after: (
        <>
          {exchange.error && (
            <p className="text-destructive text-xs">Failed: {exchange.error}</p>
          )}
          {!!exchange.droppedEvidence && (
            <p className="text-muted-foreground text-xs">
              {exchange.droppedEvidence === 1
                ? "1 source could not be found in the paper and was removed."
                : `${exchange.droppedEvidence} sources could not be found in the paper and were removed.`}
            </p>
          )}
          {exchange.proposedText && proposalNotice}
        </>
      ),
    });
  }
  if (legacyPoint) {
    const point = legacyPoint;
    const submitted = submittedPointText(point);
    if (
      submitted &&
      !point.discussion.some(
        (message) => message.role === "human" && message.text === submitted,
      )
    )
      items.push({
        id: `original-${point.id}`,
        role: "human",
        text: submitted,
      });
    let lastAssistant = -1;
    point.discussion.forEach((message, index) => {
      if (message.role === "assistant") lastAssistant = index;
    });
    for (const [index, message] of point.discussion.entries()) {
      items.push({
        id: message.id,
        role: message.role === "human" ? "human" : "assistant",
        text: message.text,
        after: (
          <>{index === lastAssistant && point.proposedText && proposalNotice}</>
        ),
      });
    }
    if (lastAssistant < 0 && (point.aiResponse || point.proposedText))
      items.push({
        id: `proposal-${point.id}`,
        role: "assistant",
        text: point.aiResponse,
        after: point.proposedText ? proposalNotice : undefined,
      });
  }
  const turnStart = running ? items.length : 0;
  if (
    running?.task &&
    !exchanges.some(
      (event) =>
        (event.detail as { requestId: string }).requestId === running.requestId,
    )
  )
    items.push({
      id: `task-${running.requestId}`,
      role: "human",
      text: running.task,
      ...sentContextProps(running.contexts, running.requestId),
    });
  if (
    running &&
    controller.stream &&
    !exchanges.some(
      (event) =>
        (event.detail as { requestId: string }).requestId === running.requestId,
    )
  )
    items.push({
      id: `stream-${running.requestId}`,
      role: "assistant",
      text: controller.stream,
      streaming: true,
    });
  const prompts = library.filter(
    (prompt) => prompt.enabled && step && prompt.stages?.includes(step.id),
  );
  const promptUnavailable = (prompt: LibraryPrompt): string | undefined => {
    if (busy) return "Wait for the current action";
    if (!agent.ready) return "Choose an available assistant";
    if (prompt.action === "suggest") return undefined;
    if (
      !documentText.trim() ||
      (point && !isListedPoint(point) && !draft.dirty) ||
      (proposal && !resolved) ||
      (prompt.action === "rewrite" &&
        !(point?.finalText ?? point?.originalText)?.trim())
    )
      return isSummary ? "Write your summary first" : "Write your text first";
    return undefined;
  };
  const sendPrompt = (prompt: LibraryPrompt) => {
    if (promptUnavailable(prompt)) return;
    saveDrawer("half");
    if (prompt.action === "feedback") ask("critique");
    else if (prompt.action === "rewrite") ask("discuss", prompt.prompt);
    else if (prompt.action === "suggest") ask("suggest");
  };
  const StageIcon = stageIcons[step?.id ?? "review"];
  const header = (
    <>
      <StageIcon className="mr-2 size-3.5 shrink-0" aria-hidden="true" />
      <span
        className={cn(
          WORKSPACE_TITLE_CLASS_NAME,
          "min-w-0 flex-1",
          assessmentOnly && "@max-[12rem]/file-switcher:text-xs",
        )}
        data-review-stage-title
      >
        {step?.id === "review" && controller.outputKind === "trace"
          ? "Deliberation trace"
          : (step?.label ?? "Review")}
      </span>
      {chip &&
        (!busy &&
        (status === "inProgress" || status === "done") &&
        (assessmentOnly && workflow
          ? assessmentHasScores(workflow)
          : isTextStep && !(point?.proposedText && !resolved)) ? (
          <DropdownMenu>
            <DropdownMenuTrigger {...chipProps}>{chip}</DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={status}
                onValueChange={setStageStatus}
              >
                {(["inProgress", "done"] as const).map((value) => {
                  const { label, Icon, color } = stageStatuses[value];
                  return (
                    <DropdownMenuRadioItem
                      key={value}
                      value={value}
                      indicator={<CheckIcon />}
                      indicatorPosition="end"
                    >
                      <Icon {...stageIconProps(color)} />
                      {label}
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span {...chipProps}>{chip}</span>
        ))}
    </>
  );

  const sessions = reviewerSessionNavigation(controller);
  const newChatButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="size-7 text-muted-foreground disabled:hover:bg-transparent disabled:hover:text-muted-foreground dark:disabled:hover:bg-transparent"
      aria-label="New chat"
      disabled={busy}
      onClick={sessions.onNew}
    >
      <PlusIcon className="size-3.5" />
    </Button>
  );
  const chatController: ChatDrawerController = {
    nano: promptOnly,
    contentKey:
      controller.activeConversation?.id ??
      `${workflow?.reviewId}:${draft.step}`,
    headerLeading: <SessionSelector controller={sessions} />,
    headerTrailing: newChatButton,
    header: ({ open, sessionsInHeader }) =>
      open ? (
        <ChatTabBar
          controller={sessions}
          insetDivider
          showSessionSelector={!sessionsInHeader}
          showNewChatButton={!sessionsInHeader}
        />
      ) : (
        <div className={promptOnly ? "@container/mini-composer" : "contents"}>
          <ChatMiniBar
            className={promptOnly ? "py-3" : undefined}
            controller={sessions}
            title={controller.activeConversation?.title ?? "New chat"}
            onNew={sessions.onNew}
            showPromptSuggestions={showPrompts}
            statusMeta={
              hasConversation || running
                ? collapsedStatus({
                    messages: items.slice(turnStart).map(toChatStreamMessage),
                    isStreaming: !!running,
                    error: running ? null : exchangeError,
                  })
                : undefined
            }
            presentationKey={JSON.stringify([
              controller.activeConversation?.id,
              promptsPinned,
              showPrompts,
            ])}
            trailing={
              promptOnly && (
                <ChatModelPicker
                  {...agent.picker}
                  compact
                  className="shrink-0"
                />
              )
            }
          >
            <PromptSuggestions
              compact
              compactExpanded={showPrompts}
              collapsible={!promptOnly}
              controller={{
                prompts,
                folded: !showPrompts,
                pinned: promptsPinned,
                setExpanded: setPromptsExpanded,
                setPinned: setPromptsPinned,
                unavailable: promptUnavailable,
                send: sendPrompt,
              }}
            />
          </ChatMiniBar>
        </div>
      ),
    messages: (
      <ChatMessages
        revealHistory={
          drawerMotion?.composerTransferPhase !== "drawer_enter_prep"
        }
        reservePromptSpace={!showPrompts}
        items={items}
        reviewerReferences
        sessionKey={
          controller.activeConversation?.id ??
          `${workflow?.reviewId}:${draft.step}`
        }
        footer={
          running &&
          !controller.stream && (
            <div
              role="status"
              className="flex items-center gap-2 py-2 text-muted-foreground text-sm"
            >
              <LoaderCircleIcon className="size-3.5 animate-spin" />
              Reading and discussing…
            </div>
          )
        }
      />
    ),
    composer: ({ open }) => (
      <ChatComposer
        controller={{
          promptBar:
            open && prompts.length ? (
              <ChatPromptShelf expanded={showPrompts} full={false}>
                <PromptSuggestions
                  foldedPlacement="half"
                  compactExpanded={showPrompts}
                  controller={{
                    prompts,
                    folded: !showPrompts,
                    pinned: promptsPinned,
                    setExpanded: setPromptsExpanded,
                    setPinned: setPromptsPinned,
                    unavailable: promptUnavailable,
                    send: sendPrompt,
                  }}
                />
              </ChatPromptShelf>
            ) : undefined,
          contexts: contextBadges,
          isLiveContext,
          onRemoveContext: controller.removeContext,
          onActivateContext: activateComposerContext,
          onPinContext: controller.pinContext,
          value: controller.discussionText,
          onChange: controller.setDiscussionText,
          onSubmit: () => ask("discuss"),
          onStop: () => fail(controller, controller.cancel),
          onBlur: () => fail(controller, controller.flush),
          label: "Review message",
          mini: !open,
          inputDisabled: busy || !agent.ready,
          hideInput: promptOnly,
          placeholder: "Message the assistant…",
          busy: !!running,
          disabled: busy || !agent.ready,
          controls: <ChatModelPicker {...agent.picker} compact={!open} />,
          notice: !agent.ready ? (
            <div className="px-2 pt-2 text-muted-foreground text-xs">
              {agent.checking ? (
                "Loading assistant…"
              ) : (
                <>
                  {agent.error ?? "Choose an available assistant."}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() =>
                      fail(controller, () =>
                        invoke("open_settings_window", {
                          section: "agent",
                          provider: agent.selection.provider,
                        }),
                      )
                    }
                  >
                    Settings
                  </button>
                </>
              )}
            </div>
          ) : undefined,
        }}
      />
    ),
  };
  const card = "flex min-h-0 flex-1 flex-col";
  const stageCards = !workflow ? (
    <WorkspacePanel className={card}>
      <div className="m-auto p-5 text-muted-foreground text-sm">
        {controller.loading ? (
          "Loading review…"
        ) : (
          <Button
            variant="outline"
            onClick={() => fail(controller, controller.reload)}
          >
            Retry
          </Button>
        )}
      </div>
    </WorkspacePanel>
  ) : isTextStep || locked ? (
    <WorkspacePanel
      expansion={expansion}
      className={cn(card, "relative")}
      data-review-card="editor"
    >
      <MarkdownEditor
        key={controller.documentKey}
        hideMinimap
        ariaLabel="Review point"
        overlayInset={showDrawer ? drawerInset : 0}
        onSelectionChange={
          hasChat && !chatHidden ? controller.setReviewSelection : undefined
        }
        revealRange={reveal?.stage === step?.id ? reveal : undefined}
        placeholder={step?.prompt}
        value={locked ? "" : documentText}
        onChange={controller.setPointText}
        disabled={busy || locked}
        review={
          point?.proposedText && !resolved
            ? {
                id: `${point.id}:${point.revision}`,
                filename: `${step?.id ?? "review"}.md`,
                original: point.originalText,
                proposed: point.proposedText,
                disabled: busy,
                onAccept: () => resolvePoint("accepted"),
                onReject: () =>
                  resolvePoint(
                    point.proposedBy === "assistant"
                      ? "skipped"
                      : "keptOriginal",
                  ),
              }
            : undefined
        }
        onSave={() => fail(controller, controller.flush)}
        onBlur={() => fail(controller, controller.flush)}
      />
      {showDrawer && (
        <AgentChatDrawer
          {...drawerMotion}
          displayControl={
            <ChatDisplayControl
              mode={drawerMode}
              modes={["mini", "half"]}
              onChange={(mode) => saveDrawer(mode === "mini" ? "mini" : "half")}
            />
          }
          open={drawerOpen}
          onOpenChange={(open) => saveDrawer(open ? "half" : "mini")}
          preferredHeight={drawerHeight}
          onHeightChange={(height) => saveDrawer(drawerModeRef.current, height)}
          onOccupiedHeightChange={setDrawerInset}
          controller={chatController}
        />
      )}
    </WorkspacePanel>
  ) : assessmentOnly ? (
    <ReviewerAssessment
      key={workflow.reviewId}
      controller={controller}
      expansion={expansion}
    />
  ) : (
    <WorkspacePanel
      expansion={expansion}
      className={card}
      data-review-card="output"
    >
      <ReviewerOutputs
        controller={controller}
        onRegenerate={() =>
          workflow.outputs?.edited || controller.outputDirty
            ? setReplaceDialog(true)
            : fail(controller, () => controller.generate())
        }
      />
    </WorkspacePanel>
  );
  const cards = (
    <div
      className="flex h-full min-h-0 flex-col gap-2"
      data-review-step={workflow?.viewingStep}
      data-reviewer-editor-workspace="true"
      data-reviewer-chat-mode={
        showDrawer ? (promptOnly ? "nano" : drawerMode) : undefined
      }
    >
      {error && (
        <WorkspacePanel
          role="alert"
          className="flex shrink-0 items-start gap-2 p-3 text-destructive text-xs"
        >
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss review error"
            onClick={() => controller.setError(null)}
          >
            <XIcon className="size-3.5" />
          </Button>
        </WorkspacePanel>
      )}
      {setup ?? stageCards}
    </div>
  );
  return (
    <>
      {renderWorkspace ? renderWorkspace(cards, header) : cards}
      <Dialog open={replaceDialog} onOpenChange={setReplaceDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Replace your edited outputs?</DialogTitle>
            <DialogDescription>
              Regenerating uses your latest decisions and replaces manual edits
              to the review and trace.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReplaceDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={() =>
                fail(controller, async () => {
                  await controller.generate(true);
                  setReplaceDialog(false);
                })
              }
            >
              Regenerate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReviewerAssessment({
  controller,
  expansion,
}: {
  controller: ReviewerWorkflowController;
  expansion?: WorkspacePanelExpansion;
}) {
  const { dimensions } = controller.workflow!;
  const [draft, setDraft] = useState<ReviewDimension[] | null>(null);
  const [fresh, setFresh] = useState<string>();
  const busy = controller.acting || !!controller.running;
  const editing = draft !== null;
  const scaleForm = useId();
  const scales = draft ?? dimensions;
  const ids = scales.map(({ id }) => id);
  const sensors = Dnd.useSensors(
    Dnd.useSensor(Dnd.PointerSensor, { activationConstraint: { distance: 5 } }),
    Dnd.useSensor(Dnd.KeyboardSensor, {
      coordinateGetter: Sortable.sortableKeyboardCoordinates,
    }),
  );
  useEffect(() => {
    if (!editing || busy) return;
    const discard = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setDraft(null);
    };
    window.addEventListener("keydown", discard);
    return () => window.removeEventListener("keydown", discard);
  }, [editing, busy]);
  const add = () => {
    const id = crypto.randomUUID();
    setFresh(id);
    setDraft([...scales, { id, label: "New scale", min: 1, max: 5, step: 1 }]);
  };
  const save = () => {
    if (!draft || busy || draft.some((scale) => !scaleValueCount(scale)))
      return;
    fail(controller, async () => {
      await controller.configure(
        draft.map((scale) => ({
          ...scale,
          label: scale.label.trim() || "Untitled scale",
        })),
      );
      setDraft(null);
    });
  };
  // biome-ignore format: Group related control properties so each card section is easy to scan.
  return (
    <WorkspacePanel
      expansion={expansion}
      className="flex min-h-0 flex-1 flex-col"
      data-review-assessment
    >
      <WorkspacePanelHeader className="gap-2 px-3 [&>[data-panel-header-space]]:w-8"
        trailingContent={!editing && (
          <Hint content="Edit scales">
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Edit scales"
              autoFocus={fresh !== undefined} className="text-muted-foreground" disabled={busy}
              onClick={() => { setFresh(""); setDraft([...dimensions]); }}
            ><PencilIcon className="size-3.5" /></Button>
          </Hint>
        )}
      >
        <span className={WORKSPACE_TITLE_CLASS_NAME}>Assessment</span>
      </WorkspacePanelHeader>
      <ProblemsMotion kind="bar" open={editing}>
        <ReviewBarLayout
          data-assessment-edit-bar=""
          heading={<span className="font-medium text-foreground text-sm">Editing scales</span>}
          actions={
            <>
              <button ref={editing ? focusAssessmentControl : undefined} type="button" className={reviewActions.reject} disabled={busy}
                onClick={() => setDraft(null)}>Cancel</button>
              <button type="submit" form={scaleForm} className={reviewActions.accept} disabled={busy}>Save</button>
            </>
          }
        />
      </ProblemsMotion>
      <Dnd.DndContext sensors={sensors} collisionDetection={Dnd.closestCenter} modifiers={[restrictToVerticalAxis]}
        onDragEnd={({ active, over }) => {
          if (draft && !busy && over && active.id !== over.id)
            setDraft(Sortable.arrayMove(draft, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
        }}
      >
        <Sortable.SortableContext items={ids} strategy={Sortable.verticalListSortingStrategy}>
          <form id={scaleForm} noValidate onSubmit={(event) => { event.preventDefault(); save(); }} data-review-scale-list className="app-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
            {scales.map((dimension) => (
              <ReviewerScale key={`${editing}-${dimension.id}`} {...{ controller, dimension, busy }}
                fresh={fresh === dimension.id}
                onEdit={draft ? (next) => setDraft(draft.map((item) => item.id === next.id ? next : item)) : undefined}
                onRemove={draft && draft.length > 1 ? () => setDraft(draft.filter(({ id }) => id !== dimension.id)) : undefined}
              />
            ))}
            {editing && (
              <Button type="button" variant="ghost" size="sm"
                className="h-12 rounded-lg border border-border/70 border-dashed text-muted-foreground hover:border-muted-foreground/60 hover:bg-transparent dark:hover:bg-transparent"
                disabled={busy || scales.length >= 20} onClick={add}
              >
                <PlusIcon className="size-3.5" /> Add scale
              </Button>
            )}
          </form>
        </Sortable.SortableContext>
      </Dnd.DndContext>
    </WorkspacePanel>
  );
}

const assessmentPill =
  "flex h-7 min-w-0 items-center rounded-md border border-transparent bg-background px-1.5 text-xs focus-within:border-ring";
const assessmentPillInput =
  "h-full border-0 px-0.5 py-1 font-medium text-xs shadow-none [box-shadow:none] md:text-xs dark:bg-transparent";
const focusAssessmentControl = (button: HTMLButtonElement | null) =>
  button?.focus();

function ReviewerScale({
  controller,
  dimension: scale,
  busy,
  fresh,
  onEdit,
  onRemove,
}: {
  controller: ReviewerWorkflowController;
  dimension: ReviewDimension;
  busy: boolean;
  fresh: boolean;
  onEdit?: (scale: ReviewDimension) => void;
  onRemove?: () => void;
}) {
  const { assessment } = controller.workflow!;
  const draft = !!onEdit;
  const [confirm, setConfirm] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!confirm) return;
    const cancel = (event: MouseEvent) => {
      if (event.target !== deleteButton.current) setConfirm(false);
    };
    document.addEventListener("click", cancel, true);
    return () => document.removeEventListener("click", cancel, true);
  }, [confirm]);
  const sortable = Sortable.useSortable({ id: scale.id, disabled: !draft });
  const [noteMode, setNoteMode] = useState<"idle" | "edit" | "focus">("idle");
  const [hover, setHover] = useState(-1);
  const score = assessment.find(({ dimensionId }) => dimensionId === scale.id);
  const count = scaleValueCount(scale);
  const highest = scaleValueAt(scale, count - 1);
  const chosen =
    draft || score?.value == null ? -1 : scaleIndex(scale, score.value);
  const display = (index: number) =>
    `${index < 0 ? "–" : scaleValueAt(scale, index)} / ${highest}`;
  const pick = (index: number) => {
    setHover(-1);
    controller.setScore(scale.id, {
      value: index < 0 ? null : scaleValueAt(scale, index),
    });
  };
  const point = (event: React.MouseEvent<HTMLInputElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - left) / width) * count);
    return Math.min(count - 1, Math.max(0, index));
  };
  const note = score?.rationale ?? "";
  const hasNote = !!note.trim();
  const noteClass =
    "block w-full whitespace-pre-wrap wrap-anywhere rounded-panel px-2.5 py-2 text-left text-xs leading-snug";
  const fill = (index: number) => `${((index + 1) / count) * 100}%`;
  const trackBackground = draft ? "bg-foreground/15" : "bg-foreground/10";
  const shown = hover >= 0 ? hover : chosen;
  const fillColor = shown < 0 ? undefined : scaleTrackColor(shown, count);
  // biome-ignore format: Group related control properties so each card section is easy to scan.
  return (
    <div role="group" aria-label={scale.label} ref={sortable.setNodeRef}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      className={cn("min-w-0 shrink-0 space-y-1 rounded-lg p-2", draft ? "relative bg-muted" : "inset-ring-1 inset-ring-border/70 bg-background", sortable.isDragging && "z-10 shadow-sm")}
    >
      <div className={cn("flex items-center gap-1.5", draft && (confirm ? "pr-14" : "pr-7.5"))}>
        {draft ? <>
          <Button ref={sortable.setActivatorNodeRef} type="button" variant="ghost" size="icon-xs"
            {...sortable.attributes} {...sortable.listeners} aria-label={`Move ${scale.label}`} disabled={busy}
            className="-ml-2 cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
          ><GripVerticalIcon /></Button>
          <div data-assessment-field className={cn(assessmentPill, "flex-1")}>
            <Input aria-label="Scale name" autoFocus={fresh} value={scale.label} disabled={busy}
              className={assessmentPillInput}
              onFocus={fresh ? ({ currentTarget }) => {
                currentTarget.closest('[role="group"]')?.scrollIntoView({ block: "nearest" });
                currentTarget.select();
              } : undefined}
              onChange={(event) => onEdit({ ...scale, label: event.target.value })}
            />
          </div>
        </> : <div className="min-w-0 flex-1 truncate font-medium text-sm">{scale.label}</div>}
      </div>
      <div className="space-y-1">
        <div className="flex items-start gap-3 text-muted-foreground text-xs tabular-nums">
          <div className="min-w-0 flex-1">
            <div data-scale-track className={cn("relative flex h-6 items-center rounded-md", !draft && "-mx-2 px-2")}>
              {count > 20 ? (
                <div className={cn("relative h-2 w-full overflow-hidden rounded-full", trackBackground)}>
                  <span className="absolute inset-y-0 rounded-full" style={{ width: fill(shown), backgroundColor: fillColor }} />
                </div>
              ) : (
                <div className="flex h-2 w-full gap-0.5">
                  {Array.from({ length: count }, (_, index) => (
                    <span key={index} style={{ backgroundColor: index <= shown ? fillColor : undefined }}
                      className={cn("min-w-0 flex-1 rounded-full", trackBackground)}
                    />
                  ))}
                </div>
              )}
              {!draft && <input type="range" min={0} max={count - 1} value={Math.max(chosen, 0)} disabled={busy}
                className="absolute inset-y-0 left-2 h-full w-[calc(100%-1rem)] cursor-pointer opacity-0"
                aria-label={`${scale.label} score`} aria-valuemin={scale.min} aria-valuemax={highest}
                aria-valuenow={score?.value ?? scale.min} aria-valuetext={chosen < 0 ? "Not scored" : display(chosen)}
                onPointerDown={(event) => { event.preventDefault(); event.currentTarget.focus(); }}
                onPointerMove={(event) => setHover(point(event))} onPointerLeave={() => setHover(-1)}
                onClick={(event) => { const index = point(event); pick(index === chosen ? -1 : index); }}
                onChange={(event) => pick(event.target.valueAsNumber)}
                onKeyDown={(event) => {
                  if (event.key === "Delete" || event.key === "Backspace") pick(-1);
                  else if (chosen < 0 && (/^(Arrow|Home)/.test(event.key) || (count === 1 && event.key === "End"))) pick(0);
                  else return;
                  event.preventDefault();
                }}
              />}
            </div>
          </div>
          <div className={cn("min-w-12 max-w-[45%] truncate text-right leading-6", !draft && hover < 0 && "font-semibold text-foreground")}>
            {draft ? (count ? `${count} values` : "Check the numbers") : display(shown)}
          </div>
        </div>
        {draft ? (
          <div className="grid grid-cols-3 gap-1.5">
            {([["min", "From"], ["max", "To"], ["step", "Step"]] as const).map(([field, label]) => (
              <label data-assessment-field key={field} htmlFor={`${scale.id}-${field}`} className={cn(assessmentPill, "gap-1.5 text-muted-foreground")}>
                {label}
                <Input id={`${scale.id}-${field}`} type="number" step="any" inputMode="decimal"
                  className={cn(assessmentPillInput, "text-right text-foreground [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none")}
                  value={Number.isNaN(scale[field]) ? "" : scale[field]} disabled={busy}
                  onClick={({ currentTarget }) => currentTarget.select()}
                  onChange={(event) => onEdit({ ...scale, [field]: event.target.valueAsNumber })}
                />
              </label>
            ))}
          </div>
        ) : noteMode === "edit" ? (
          <div data-assessment-field className="relative rounded-panel after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border-ring focus-within:after:border">
            <Textarea aria-label={`${scale.label} justification`} rows={1} placeholder="Add justification"
              className={cn(noteClass, "min-h-0 resize-none overflow-hidden border-0 bg-transparent starting:bg-muted shadow-none transition-colors duration-150 [box-shadow:none]! md:text-xs dark:bg-transparent dark:starting:bg-muted")}
              autoFocus value={note}
              onFocus={({ currentTarget }) => currentTarget.setSelectionRange(note.length, note.length)}
              onChange={(event) => controller.setScore(scale.id, { rationale: event.target.value })}
              onBlur={() => { setNoteMode("idle"); fail(controller, controller.flush); }}
              onKeyDownCapture={(event) => {
                if (event.key !== "Escape" || isComposingKey(event)) return;
                consumeKey(event);
                setNoteMode("focus");
                fail(controller, controller.flush);
              }}
            />
          </div>
        ) : (
          <button ref={noteMode === "focus" ? focusAssessmentControl : undefined} type="button" disabled={busy} onClick={() => setNoteMode("edit")}
            className={cn(noteClass, "cursor-text bg-muted starting:bg-transparent transition-colors duration-150", !hasNote && "text-muted-foreground")}
          >
            {hasNote ? note : "Add justification"}
          </button>
        )}
      </div>
      {draft && <Button ref={deleteButton} type="button" variant={confirm ? "destructive" : "ghost"} size={confirm ? "xs" : "icon-xs"}
        aria-label={confirm ? "Confirm delete scale" : "Remove scale"} title={confirm ? undefined : "Remove scale"}
        className={cn("absolute top-2.5 right-2", !confirm && "text-muted-foreground")} disabled={busy || !onRemove}
        onBlur={() => setConfirm(false)}
        onClick={() => confirm ? onRemove?.() : setConfirm(true)}
        onKeyDown={(event) => {
          if (!confirm || event.key !== "Escape") return;
          event.stopPropagation();
          setConfirm(false);
        }}
      >{confirm ? "Delete" : <Trash2Icon />}</Button>}
    </div>
  );
}

function ReviewerOutputs({
  controller,
  onRegenerate,
}: {
  controller: ReviewerWorkflowController;
  onRegenerate: () => void;
}) {
  const kind = controller.outputKind;
  const output = controller.outputs;
  const stale = controller.workflow?.outputs?.stale;
  if (!output)
    return (
      <div className="space-y-4 p-5">
        <p className="text-muted-foreground text-sm">
          Build your review from the points you resolved and your assessment.
        </p>
        <Button
          size="sm"
          onClick={() => fail(controller, () => controller.generate())}
        >
          Generate review
        </Button>
      </div>
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {stale && (
        <p role="status" className="sr-only">
          Your decisions changed. Regenerate to include them before exporting.
        </p>
      )}
      <MarkdownEditor
        key={kind}
        hideMinimap
        trailingContent={
          <div className="ml-2 flex shrink-0 items-center gap-2 border-border border-l pl-2">
            <Hint
              content={
                stale
                  ? "Regenerate before exporting"
                  : `Export ${kind === "review" ? "review" : "trace"}`
              }
            >
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Export ${kind === "review" ? "review" : "trace"}`}
                disabled={stale || !!controller.saving || !!controller.acting}
                onClick={() =>
                  fail(controller, () => controller.exportOutput(kind))
                }
              >
                <DownloadIcon className="size-3.5" />
                Export
              </Button>
            </Hint>
            <Hint
              content={
                stale
                  ? "Decisions changed. Regenerate to update."
                  : "Regenerate"
              }
            >
              <Button
                size="sm"
                variant="secondary"
                aria-label="Regenerate"
                className={cn(
                  stale && "bg-amber-700 text-white hover:bg-amber-800",
                )}
                disabled={!!controller.acting}
                onClick={onRegenerate}
              >
                <RefreshCwIcon className="size-3.5" />
                Regenerate
              </Button>
            </Hint>
          </div>
        }
        ariaLabel={
          kind === "review" ? "Review output" : "Deliberation trace output"
        }
        value={output[kind]}
        onChange={(text) => controller.setOutputs({ ...output, [kind]: text })}
        onBlur={() => fail(controller, controller.flush)}
        onSave={() => fail(controller, controller.flush)}
      />
    </div>
  );
}
