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
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  ListIcon,
  MessageSquareTextIcon,
  DownloadIcon,
  RefreshCwIcon,
  LoaderCircleIcon,
  PlusIcon,
  Settings2Icon,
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
  isListedPoint,
  isResolvedPoint,
  reviewStageStatus,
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
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
        const hasChildren =
          !locked && (step.id === "assessment" || step.id === "review");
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
                {step.id === "assessment" &&
                  [
                    { id: "scales", label: "Set scales" },
                    ...workflow.dimensions,
                  ].map((section, sectionIndex) => (
                    <SidebarRow
                      key={section.id}
                      aria-label={section.label}
                      depth={1}
                      disabled={disabled}
                      aria-current={
                        selected && controller.assessmentSection === section.id
                          ? "true"
                          : undefined
                      }
                      className={cn(
                        "py-1.5",
                        selected &&
                          controller.assessmentSection === section.id &&
                          "bg-sidebar-accent text-sidebar-accent-foreground",
                      )}
                      onClick={() =>
                        fail(controller, () =>
                          controller.selectAssessmentSection(section.id),
                        )
                      }
                    >
                      <SidebarRowIcon>
                        {section.id !== "scales" &&
                        controller.scores.some(
                          (score) =>
                            score.dimensionId === section.id &&
                            score.value !== null,
                        ) ? (
                          <CheckIcon className="size-4" />
                        ) : (
                          <span className="text-[11px] tabular-nums">
                            {sectionIndex + 1}
                          </span>
                        )}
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
    className: cn(badgeVariants({ variant: "outline" }), "ml-2 min-w-0 gap-1"),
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
        className={cn(WORKSPACE_TITLE_CLASS_NAME, "min-w-0 flex-1")}
        data-review-stage-title
      >
        {step?.id === "review" && controller.outputKind === "trace"
          ? "Deliberation trace"
          : (step?.label ?? "Review")}
      </span>
      {chip &&
        (isTextStep &&
        !busy &&
        !(point?.proposedText && !resolved) &&
        (status === "inProgress" || status === "done") ? (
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
    <ReviewerAssessment controller={controller} expansion={expansion} />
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
  const workflow = controller.workflow!;
  const [dimensions, setDimensions] = useState<ReviewDimension[]>(() =>
    structuredClone(workflow.dimensions),
  );
  useEffect(
    () => setDimensions(structuredClone(workflow.dimensions)),
    [workflow.dimensions],
  );
  const setup =
    controller.assessmentSection === "scales" ||
    !workflow.dimensions.some(
      (item) => item.id === controller.assessmentSection,
    );
  const configure = (
    <DropdownMenuItem
      onSelect={() =>
        fail(controller, () => controller.selectAssessmentSection("scales"))
      }
    >
      <Settings2Icon className="size-4" />
      Configure assessment
    </DropdownMenuItem>
  );
  const dimension = setup
    ? undefined
    : workflow.dimensions.find(
        (item) => item.id === controller.assessmentSection,
      );
  if (dimension) {
    const score = controller.scores.find(
      (item) => item.dimensionId === dimension.id,
    );
    const values = Array.from(
      { length: dimension.max - dimension.min + 1 },
      (_, index) => index + dimension.min,
    );
    const setScore = (value: number | null, rationale: string) =>
      controller.setScores([
        ...controller.scores.filter(
          (item) => item.dimensionId !== dimension.id,
        ),
        { dimensionId: dimension.id, value, rationale },
      ]);
    const selectScore = (value: string) =>
      setScore(
        value === "clear" ? null : Number(value),
        score?.rationale ?? "",
      );
    return (
      <>
        <WorkspacePanel
          className="flex shrink-0 flex-col"
          data-review-assessment
          data-review-card="rating"
          aria-label={dimension.label}
        >
          <WorkspacePanelHeader
            actionsLabel="Assessment"
            overflowContent={configure}
          >
            <span className={WORKSPACE_TITLE_CLASS_NAME}>
              {dimension.label}
            </span>
          </WorkspacePanelHeader>
          <div className="space-y-3 p-4">
            <p className="text-muted-foreground text-sm">
              {dimension.description ||
                `Score: ${dimension.min}–${dimension.max}`}
            </p>
            <div className="flex items-center gap-2">
              {values.length <= 11 ? (
                <div
                  role="group"
                  aria-label={`${dimension.label} score`}
                  className="flex min-w-0 flex-1 flex-wrap overflow-hidden rounded-md border"
                >
                  {values.map((value) => (
                    <Button
                      key={value}
                      variant="ghost"
                      size="sm"
                      aria-pressed={score?.value === value}
                      className={cn(
                        "h-9 min-w-8 flex-1 rounded-none border-r px-2 last:border-r-0",
                        score?.value === value &&
                          "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground",
                      )}
                      onClick={() => selectScore(String(value))}
                    >
                      {value}
                    </Button>
                  ))}
                </div>
              ) : (
                <Select
                  value={score?.value != null ? String(score.value) : ""}
                  onValueChange={selectScore}
                >
                  <SelectTrigger
                    aria-label={`${dimension.label} score`}
                    className="h-9 w-28"
                  >
                    <SelectValue placeholder="Choose" />
                  </SelectTrigger>
                  <SelectContent>
                    {values.map((value) => (
                      <SelectItem key={value} value={String(value)}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {score?.value != null && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Clear ${dimension.label} score`}
                  onClick={() => selectScore("clear")}
                >
                  <XIcon className="size-3.5" />
                </Button>
              )}
            </div>
          </div>
        </WorkspacePanel>
        <WorkspacePanel
          expansion={expansion}
          className="flex min-h-0 flex-1 flex-col"
          data-review-card="rationale"
        >
          <MarkdownEditor
            key={dimension.id}
            ariaLabel={`${dimension.label} rationale`}
            placeholder="Your rationale…"
            value={score?.rationale ?? ""}
            onChange={(rationale) => setScore(score?.value ?? null, rationale)}
            onBlur={() => fail(controller, controller.flush)}
            onSave={() => fail(controller, controller.flush)}
          />
        </WorkspacePanel>
      </>
    );
  }
  return (
    <WorkspacePanel
      expansion={expansion}
      className="flex min-h-0 flex-1 flex-col"
      data-review-assessment
    >
      <WorkspacePanelHeader
        actionsLabel="Assessment"
        overflowContent={configure}
      >
        <span className={WORKSPACE_TITLE_CLASS_NAME}>Set scales</span>
      </WorkspacePanelHeader>
      <div className="app-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        <p className="text-muted-foreground text-sm">
          Set the score ranges and meanings for this review.
        </p>
        <div className="app-scrollbar max-h-[55vh] space-y-4 overflow-y-auto">
          {dimensions?.map((dimension, index) => (
            <div className="space-y-2" key={dimension.id}>
              <div className="flex items-center gap-2">
                <Input
                  aria-label={`Dimension ${index + 1} name`}
                  value={dimension.label}
                  onChange={(event) =>
                    setDimensions(
                      dimensions.map((item) =>
                        item.id === dimension.id
                          ? { ...item, label: event.target.value }
                          : item,
                      ),
                    )
                  }
                />
                <Input
                  type="number"
                  aria-label={`${dimension.label} minimum`}
                  className="w-20"
                  value={dimension.min}
                  onChange={(event) =>
                    setDimensions(
                      dimensions.map((item) =>
                        item.id === dimension.id
                          ? { ...item, min: Number(event.target.value) }
                          : item,
                      ),
                    )
                  }
                />
                <span>–</span>
                <Input
                  type="number"
                  aria-label={`${dimension.label} maximum`}
                  className="w-20"
                  value={dimension.max}
                  onChange={(event) =>
                    setDimensions(
                      dimensions.map((item) =>
                        item.id === dimension.id
                          ? { ...item, max: Number(event.target.value) }
                          : item,
                      ),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${dimension.label}`}
                  onClick={() =>
                    setDimensions(
                      dimensions.filter((item) => item.id !== dimension.id),
                    )
                  }
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
              <Input
                aria-label={`${dimension.label} description`}
                placeholder="Description (optional)"
                value={dimension.description}
                onChange={(event) =>
                  setDimensions(
                    dimensions.map((item) =>
                      item.id === dimension.id
                        ? { ...item, description: event.target.value }
                        : item,
                    ),
                  )
                }
              />
            </div>
          ))}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            setDimensions([
              ...(dimensions ?? []),
              {
                id: `dimension-${crypto.randomUUID()}`,
                label: "New dimension",
                min: 1,
                max: 5,
                description: "",
              },
            ])
          }
        >
          <PlusIcon className="size-3.5" />
          Add dimension
        </Button>
        <div className="flex justify-end">
          <Button
            onClick={() =>
              fail(controller, async () => {
                await controller.configure(dimensions);
                if (dimensions[0])
                  await controller.selectAssessmentSection(dimensions[0].id);
              })
            }
          >
            Apply scales
          </Button>
        </div>
        {controller.error && (
          <p role="alert" className="text-destructive text-xs">
            {controller.error}
          </p>
        )}
      </div>
    </WorkspacePanel>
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
