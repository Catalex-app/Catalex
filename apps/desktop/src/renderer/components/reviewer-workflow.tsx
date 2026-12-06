import type { ChatContextBadge } from "@/lib/chat-context";
import { ChatPromptShelf } from "./agent-chat/chat-composer-input";
import { ChatTabBar, ChatMiniBar } from "./agent-chat/chat-tab-bar";
import { collapsedStatus } from "./agent-chat/collapsed-status";
import {
  SessionSelector,
  type SessionNavigationController,
} from "./agent-chat/session-selector";
import { SessionListPanel } from "./agent-chat/session-list-panel";
import { PromptSuggestions } from "./agent-chat/prompt-suggestions";
import { usePromptLibrary } from "@/stores/prompt-library-store";
import { useSettingsStore } from "@/stores/settings-store";
import { areLibraryPromptsExpanded } from "@/lib/prompt-library";
import { consumeKey, isComposingKey } from "@/lib/keyboard-events";
import { reviewerNoteClass } from "./reviewer-note-style";
import { ReviewerTrace } from "./reviewer-trace";
import type { LibraryPrompt } from "../../prompt-library";
import { PRODUCT_NAME } from "../../branding";
import type { ReviewSource } from "@/lib/reviewer-workflow";
import { useReviewerAgentSelection } from "@/hooks/use-reviewer-agent-selection";
import {
  ChatWorkspacePane,
  type ChatReadinessTitle,
} from "./agent-chat/chat-workspace-pane";
import { ChatComposer } from "@/components/agent-chat/chat-composer";
import { ChatModelPicker } from "@/components/agent-chat/chat-model-picker";
import {
  afterDrawerMotion,
  workspaceMotionEnabled,
} from "./agent-chat/drawer-motion";
import { AUTO_COMPILE_IDLE_MS } from "@/lib/workspace-compile";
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
import { createSelectionChipPreviewHighlight } from "@/components/workspace/editor/editor-appearance";
import {
  diagnosticTooltipPosition,
  type DiagnosticTooltipView,
} from "@/components/workspace/editor/diagnostic-tooltip-position";
import {
  HIDE_DELAY,
  setTooltip,
  tooltipState,
} from "@/components/workspace/editor/diagnostic-gutter";
import {
  GutterMarker,
  ViewPlugin,
  getTooltip,
  gutter,
  type EditorView,
  type Tooltip,
} from "@codemirror/view";
import { createRoot, type Root } from "react-dom/client";
import { REVIEW_GUIDANCE_STAGES } from "../../reviewer-guidance";
import { oceanKeywordColors } from "@/components/workspace/editor/editor-appearance";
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
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  CircleMinusIcon,
  MessageCircleIcon,
  CirclePlusIcon,
  ContrastIcon,
  LockIcon,
  FileCheckIcon,
  ListTreeIcon,
  GaugeIcon,
  GripVerticalIcon,
  MessageSquareTextIcon,
  CircleEllipsisIcon,
  DownloadIcon,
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
  REVIEW_EXPORT_HINT,
  REVIEW_PAGES,
  reviewRecordGaps,
  assessmentHasScores,
  isListedPoint,
  isResolvedPoint,
  isTextStage,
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
  WorkspacePanel,
  WorkspacePanelHeader,
  WORKSPACE_TITLE_CLASS_NAME,
  type WorkspacePanelExpansion,
} from "@/components/workspace/workspace-panel";
import { Hint } from "@/components/ui/tooltip";
import { documentStepButtonClassName } from "./workspace/document-navigation-styles";
import {
  SidebarRow,
  SidebarRowIcon,
  SidebarSectionAction,
  SidebarTreeGuide,
  SIDEBAR_OVERLAY_ACTION_SPACE,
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
const recordStatuses = {
  ...stageStatuses,
  partial: { ...stageStatuses.inProgress, label: "Partial" },
  complete: { ...stageStatuses.done, label: "Complete" },
};
const stageIcons = {
  freeDiscussion: MessageCircleIcon,
  summary: TextIcon,
  strongPoints: CirclePlusIcon,
  weakPoints: CircleMinusIcon,
  questions: CircleHelpIcon,
  feedback: MessageSquareTextIcon,
  otherComments: CircleEllipsisIcon,
  assessment: GaugeIcon,
  review: FileCheckIcon,
  trace: ListTreeIcon,
};
const stageIconProps = (color: string) => ({
  "aria-hidden": true,
  className: `size-3.5 shrink-0 ${color} [&.lucide-contrast>path]:origin-center [&.lucide-contrast>path]:scale-[1.55] [&.lucide-contrast>path]:fill-current [&.lucide-circle-check]:fill-current [&.lucide-circle-check>path]:stroke-background`,
});

// biome-ignore format: Keep the shared file-status wrapper and glyph together.
function ReviewStageMotion({ status }: { status: keyof typeof recordStatuses }) {
  const [displayed, setDisplayed] = useState({ status, entering: false });
  const slot = useRef<HTMLSpanElement>(null);
  const exiting = displayed.status !== status;
  useEffect(() => {
    if (!exiting) return;
    const element = slot.current!;
    const { top, bottom } = element.getBoundingClientRect();
    const viewport = element.closest("nav")!.parentElement!.getBoundingClientRect();
    const animations = top < viewport.bottom && bottom > viewport.top && !element.closest("[inert]") ? element.getAnimations({ subtree: true }) : [];
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => { if (!cancelled) setDisplayed({ status, entering: animations.length > 0 }); });
    return () => { cancelled = true; };
  }, [exiting, status]);
  const { Icon, color } = recordStatuses[displayed.status];
  return <span ref={slot} aria-hidden="true" className="relative size-3.5 shrink-0"><span key={displayed.status} className={`file-status-indicator ${color}`} data-exiting={exiting}><span className={exiting || displayed.entering ? "file-status-glyph" : "inline-flex"}><Icon {...stageIconProps(color)} /></span></span></span>;
}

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

export function reviewerArrow(
  direction: "previous" | "next",
  label: string,
  onClick: (() => void) | undefined,
) {
  const Icon = direction === "previous" ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <Hint content={label}>
      <Button
        variant="ghost"
        size="icon"
        className={documentStepButtonClassName}
        aria-label={label}
        disabled={!onClick}
        onClick={onClick}
      >
        <Icon className="size-3.5" />
      </Button>
    </Hint>
  );
}

function reviewerSessionNavigation(
  review: ReviewerWorkflowController,
  sidebarStage?: ReviewStep,
): SessionNavigationController {
  const { workflow } = review;
  const viewingStage = workflow?.viewingStep;
  const targetStage = sidebarStage ?? viewingStage;
  const stage = workflow?.steps.find(({ id }) => id === targetStage);
  const selectedConversationId =
    targetStage === viewingStage
      ? (stage?.selectedConversationId ?? null)
      : null;
  return {
    sessions: (stage?.conversations ?? []).map((conversation) => ({
      shared_session_id: conversation.id,
      title:
        targetStage === "freeDiscussion"
          ? conversation.title.replace(/^Free [Dd]iscussion chat /, "Chat ")
          : conversation.title,
      last_modified: Date.parse(conversation.createdAt) / 1000 || 0,
      archived: false,
      last_provider: "",
    })),
    selectedId: selectedConversationId,
    busy: !!review.running || review.acting,
    onSelect: (id) =>
      fail(review, () => review.selectConversation(id, sidebarStage)),
    onNew: () => fail(review, () => review.newConversation(sidebarStage)),
  };
}

export function ReviewerWorkflowNavigation({
  controller,
  switching,
}: {
  controller: ReviewerWorkflowController;
  switching?: boolean;
}) {
  const { workflow } = controller;
  const [expanded, setExpanded] = useState(true);
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const sessions = reviewerSessionNavigation(controller, "freeDiscussion");
  if (!workflow || switching)
    return (
      <p className="px-2 text-muted-foreground text-xs">
        {controller.loading || switching
          ? "Loading review…"
          : "Choose the files to review to begin"}
      </p>
    );
  return (
    <nav key={workflow.reviewId} aria-label="Review steps" className="min-h-0">
      {REVIEW_PAGES.map((step) => {
        const selected = workflow.viewingStep === step.id;
        const discussion = step.id === "freeDiscussion";
        const showSessions =
          discussion && expanded && sessions.sessions.length > 0;
        const status = reviewStageStatus(workflow, step.id, controller.draft);
        const label = discussion ? undefined : recordStatuses[status].label;
        const StageIcon = stageIcons[step.id];
        return (
          <div
            key={step.id}
            className="relative"
            data-review-discussion-row={discussion || undefined}
          >
            {showSessions && <SidebarTreeGuide depth={0} />}
            <Hint content={label ?? ""} side="left">
              <SidebarRow
                className={cn(
                  "py-1.5",
                  discussion && SIDEBAR_OVERLAY_ACTION_SPACE,
                  selected &&
                    !discussion &&
                    "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
                aria-current={selected ? "step" : undefined}
                aria-description={label}
                onKeyDown={(event) => {
                  if (!discussion || event.key !== "ArrowLeft") return;
                  consumeKey(event);
                  if (!controller.acting) setExpanded(false);
                }}
                onClick={() => {
                  // Keep review-list controls enabled while a short action settles.
                  if (controller.acting) return;
                  if (discussion) setExpanded(true);
                  fail(controller, () => controller.navigate(step.id));
                }}
              >
                {discussion ? (
                  <SidebarRowIcon aria-hidden="true" />
                ) : (
                  <SidebarRowIcon>
                    <StageIcon className="size-4 shrink-0" aria-hidden="true" />
                  </SidebarRowIcon>
                )}
                <span className="min-w-0 flex-1 truncate">{step.label}</span>
                {label && <ReviewStageMotion status={status} />}
              </SidebarRow>
            </Hint>
            {discussion && (
              <>
                <button
                  type="button"
                  data-review-discussion-toggle=""
                  aria-label="Toggle Free Discussion chats"
                  aria-expanded={expanded}
                  className="absolute top-2 left-[var(--sidebar-inset)] flex size-4 items-center justify-center rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                  onClick={() => {
                    if (controller.acting) return;
                    setExpanded((previous) => !previous);
                  }}
                >
                  <Chevron className="size-4" aria-hidden="true" />
                </button>
                <SidebarSectionAction
                  icon={PlusIcon}
                  aria-label="New chat"
                  className="sidebar-overlay-action absolute top-1.5"
                  onClick={() => {
                    // Keep the action enabled and drop clicks while busy.
                    if (sessions.busy) return;
                    setExpanded(true);
                    sessions.onNew();
                  }}
                />
              </>
            )}
            {showSessions && (
              <SessionListPanel controller={sessions} showHeader={false} />
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function ReviewerWorkflowPanel({
  controller,
  switching = false,
  chatDisplay,
  chatHidden,
  drawerMotion,
  expansion,
  setup,
  renderWorkspace,
}: {
  switching?: boolean;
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
  const { workflow, point, draft, error } = controller;
  const agent = useReviewerAgentSelection();
  const library = usePromptLibrary("reviewer");
  const [promptsExpanded, setPromptsExpanded] = useState<boolean>();
  const promptsPinned = useSettingsStore((s) => s.keepMiniPromptsOpen);
  const setPromptsPinned = useSettingsStore((s) => s.setKeepMiniPromptsOpen);
  const step = REVIEW_PAGES.find((item) => item.id === workflow?.viewingStep);
  const status =
    step && workflow ? reviewStageStatus(workflow, step.id, draft) : null;
  const locked = status === "locked";
  const isTextStep = !!step && isTextStage(step.id);
  const freeDiscussion = step?.id === "freeDiscussion";
  const hasChat = !locked && isTextStep;
  const turnStage = controller.running?.step;
  const switchingBetweenDiscussionAndReview =
    turnStage !== step?.id &&
    (turnStage === "freeDiscussion" || freeDiscussion);
  const running = switchingBetweenDiscussionAndReview
    ? null
    : controller.running;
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
  const promptOnly = hasChat && !running && !hasHistory;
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
  const drawerAvailable = hasChat && !chatHidden && !setup;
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
  const busy = !!controller.running || controller.acting;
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
  const hasText = Boolean(documentText.trim());
  const documentKey = controller.documentKey;
  const restingPhase = hasText ? "visible" : "hidden";
  const [nano, setNano] = useState<{
    key: string;
    phase: "hidden" | "revealing" | "visible" | "exiting";
  }>({ key: documentKey, phase: restingPhase });
  const editorCard = useRef<HTMLDivElement>(null);
  if (nano.key !== documentKey || !promptOnly || !drawerAvailable) {
    if (nano.key !== documentKey || nano.phase !== restingPhase)
      setNano({ key: documentKey, phase: restingPhase });
  } else if (
    !hasText &&
    (nano.phase === "visible" || nano.phase === "revealing")
  ) {
    setNano({
      ...nano,
      phase: workspaceMotionEnabled() ? "exiting" : "hidden",
    });
  } else if (hasText && nano.phase === "exiting") {
    setNano({ ...nano, phase: "hidden" });
  }
  useEffect(() => {
    if (!drawerAvailable || !promptOnly) return;
    if (nano.phase === "exiting" || nano.phase === "revealing")
      return afterDrawerMotion(
        editorCard.current?.querySelector("[data-chat-drawer-panel]"),
        () => setNano({ ...nano, phase: restingPhase }),
      );
    if (nano.phase !== "hidden" || !hasText) return;
    const timer = setTimeout(
      () => setNano({ ...nano, phase: "revealing" }),
      AUTO_COMPILE_IDLE_MS,
    );
    return () => clearTimeout(timer);
  }, [drawerAvailable, promptOnly, nano, hasText, documentText, restingPhase]);
  const showDrawer =
    drawerAvailable && (!promptOnly || nano.phase !== "hidden");
  const drawerHidden = expansion?.expanded ?? false;
  const ask = (operation: "critique" | "discuss", prompt?: LibraryPrompt) => {
    fail(controller, () =>
      controller.startAgent(operation, agent.selection, {
        promptText:
          prompt?.action === "rewrite" || prompt?.action === "ask"
            ? prompt.prompt
            : undefined,
        requestKind: prompt?.action ?? "typed",
        presetId: prompt?.id,
        omitSelections: promptOnly,
      }),
    );
  };
  const resolvePoint = (
    resolution: Parameters<ReviewerWorkflowController["resolve"]>[0],
  ) => fail(controller, () => controller.resolve(resolution));
  const gaps = status === "partial" && reviewRecordGaps(workflow!, draft);
  const statusHint = gaps
    ? `Still empty: ${gaps.slice(0, 4).join(", ")}${gaps.length > 4 ? `, +${gaps.length - 4} more` : ""}.`
    : status === "complete"
      ? "Every section has content."
      : undefined;
  const stageBadge = !freeDiscussion && status && recordStatuses[status];
  const chip = stageBadge && (
    <>
      <stageBadge.Icon {...stageIconProps(stageBadge.color)} />
      <span className="truncate">{stageBadge.label}</span>
      {statusHint && <CircleHelpIcon {...stageIconProps(stageBadge.color)} />}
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
  const preview = controller.previewContext?.request;
  const reviewPreview = useMemo(
    () =>
      createSelectionChipPreviewHighlight(
        preview?.kind === "reviewSelection" && preview.file === step?.id
          ? { start: preview.from, end: preview.to }
          : null,
        documentText.length,
      ),
    [preview, step?.id, documentText.length],
  );
  const isLiveContext = (badge: ChatContextBadge) =>
    !badge.selectionPinned &&
    (!!badge.pdf || badge.selectionKey?.startsWith("review:") === true);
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
    };
    exchangeError = exchange.error;
    items.push({
      id: `task-${exchange.requestId}`,
      role: "human",
      text: exchange.task,
      ...sentContextProps(exchange.contexts, exchange.requestId),
    });
    items.push({
      id: `stream-${exchange.requestId}`,
      role: "assistant",
      text: exchange.response,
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
    if (!agent.ready && (!promptOnly || documentText.trim()))
      return "Choose an available assistant";
    if (freeDiscussion)
      return prompt.availability === "selection" &&
        !controller.composerContexts.some(
          ({ request }) => request.kind === "paperSelection",
        )
        ? "Select text first"
        : undefined;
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
    if (!freeDiscussion) {
      const nano = document.querySelector<HTMLElement>(
        "[data-chat-drawer-mode=nano]",
      );
      if (nano) nano.style.height = `${nano.offsetHeight}px`;
      nano?.getBoundingClientRect();
      saveDrawer("half");
    }
    if (prompt.action === "feedback") ask("critique", prompt);
    else if (prompt.action === "rewrite" || prompt.action === "ask")
      ask("discuss", prompt);
  };
  const StageIcon = stageIcons[step?.id ?? "review"];
  const sectionIndex = step ? REVIEW_PAGES.indexOf(step) : -1;
  const previousSection = REVIEW_PAGES[sectionIndex - 1];
  const nextSection = REVIEW_PAGES[sectionIndex + 1];
  const navigateToSection = (
    target: (typeof REVIEW_PAGES)[number] | undefined,
  ) => {
    if (
      !workflow ||
      !target ||
      reviewStageStatus(workflow, target.id, draft) === "locked"
    )
      return;
    return () => fail(controller, () => controller.navigate(target.id));
  };
  const header = (
    <>
      {step &&
        reviewerArrow(
          "previous",
          "Previous section",
          navigateToSection(previousSection),
        )}
      <StageIcon className="mr-2 size-3.5 shrink-0" aria-hidden="true" />
      <span
        className={cn(
          WORKSPACE_TITLE_CLASS_NAME,
          "min-w-0",
          assessmentOnly && "@max-[12rem]/file-switcher:text-xs",
        )}
        data-review-stage-title
      >
        {step?.label ?? "Review"}
      </span>
      {step &&
        reviewerArrow("next", "Next section", navigateToSection(nextSection))}
      {chip &&
        ((status === "inProgress" || status === "done") &&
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
          <Hint content={statusHint} tabIndex={statusHint ? 0 : undefined}>
            <span {...chipProps}>{chip}</span>
          </Hint>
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
  const chatController = {
    nano: promptOnly,
    contentKey:
      controller.activeConversation?.id ??
      `${workflow?.reviewId}:${draft.step}`,
    headerLeading: <SessionSelector controller={sessions} />,
    headerTrailing: newChatButton,
    header: ({ open, sessionsInHeader }, promptOnly = false) =>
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
            hideSessions={promptOnly}
            showNew={!promptOnly}
            controller={sessions}
            title={controller.activeConversation?.title ?? "New chat"}
            onNew={sessions.onNew}
            showPromptSuggestions={showPrompts}
            statusMeta={
              !promptOnly && (hasConversation || running)
                ? collapsedStatus({
                    messages: items.slice(turnStart).map(toChatStreamMessage),
                    isStreaming: !!running,
                    error: running ? null : exchangeError,
                  })
                : undefined
            }
            presentationKey={JSON.stringify([
              promptOnly ? null : controller.activeConversation?.id,
              promptsPinned,
              promptOnly || showPrompts,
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
              compactExpanded={promptOnly || showPrompts}
              collapsible={!promptOnly}
              controller={{
                prompts: promptOnly
                  ? library.filter(({ action }) => action === "feedback")
                  : prompts,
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
        reservePromptSpace={
          (!freeDiscussion || prompts.length > 0) && !showPrompts
        }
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
    composer: ({ open, ...presentation }): ReactNode => [
      !freeDiscussion && (
        <div
          key="nano"
          inert={!promptOnly}
          // Match only this element's own inert state: an inert ancestor (a hidden or
          // leaving drawer) must not collapse the card mid-animation.
          className="z-20 bg-background transition-[opacity,display] transition-discrete duration-150 ease-out motion-reduce:transition-none [&[inert]]:pointer-events-none [&[inert]]:absolute [&[inert]]:inset-x-0 [&[inert]]:bottom-0 [&[inert]]:hidden [&[inert]]:opacity-0"
        >
          {chatController.header({ ...presentation, open: false }, true)}
        </div>
      ),
      <ChatComposer
        key="chat"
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
          contexts: promptOnly ? undefined : contextBadges,
          isLiveContext,
          onRemoveContext: controller.removeContext,
          onActivateContext: activateComposerContext,
          onPinContext: controller.pinContext,
          onPreviewContext: controller.previewSelection,
          value: controller.discussionText,
          onChange: controller.setDiscussionText,
          onSubmit: () => ask("discuss"),
          onStop: () => fail(controller, controller.cancel),
          onBlur: () => fail(controller, controller.flush),
          label: "Review message",
          mini: !open,
          expanded: freeDiscussion,
          inputDisabled: busy || !agent.ready,
          hideInput: promptOnly,
          placeholder: freeDiscussion
            ? `Write with ${PRODUCT_NAME}…`
            : "Message the assistant…",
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
      />,
    ],
  } satisfies ChatDrawerController;
  const chatTitle: ChatReadinessTitle = agent.ready
    ? { label: "Ready", tone: "ready" }
    : agent.checking
      ? { label: "Checking agent…", tone: "pending" }
      : { label: agent.error ?? agent.picker.label, tone: "error" };
  const card = "flex min-h-0 flex-1 flex-col";
  const showStage = workflow && !switching;
  const stageCards = !showStage ? (
    <WorkspacePanel className={card} expansion={expansion}>
      <div className="m-auto p-5 text-muted-foreground text-sm">
        {controller.loading || switching ? (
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
  ) : freeDiscussion ? (
    <ChatWorkspacePane
      key={chatController.contentKey}
      controller={chatController}
      expansion={expansion}
      controlledTitle={chatTitle}
    />
  ) : locked && step ? (
    <WorkspacePanel
      expansion={expansion}
      className={card}
      data-review-card="locked"
    >
      <div className="m-auto flex flex-col items-center gap-2 p-5 text-center text-muted-foreground text-sm">
        <LockIcon className="size-4" aria-hidden="true" />
        <p className="font-medium">{step.label}</p>
        <p>{step.description ?? step.prompt}</p>
        <p>Write your summary to unlock this section.</p>
      </div>
    </WorkspacePanel>
  ) : isTextStep ? (
    <WorkspacePanel
      ref={editorCard}
      expansion={expansion}
      className={cn(card, "relative")}
      data-review-card="editor"
    >
      <MarkdownEditor
        key={controller.documentKey}
        hideMinimap
        ariaLabel="Review point"
        overlayInset={showDrawer && !drawerHidden ? drawerInset : 0}
        onSelectionChange={
          hasChat && !chatHidden ? controller.setReviewSelection : undefined
        }
        revealRange={reveal?.stage === step?.id ? reveal : undefined}
        extraExtensions={reviewPreview}
        placeholder={step?.prompt}
        value={documentText}
        onChange={controller.setPointText}
        disabled={busy}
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
        <div
          data-chat-drawer-overlay="true"
          data-panel-drawer-hidden={drawerHidden ? "" : undefined}
          inert={drawerHidden}
          className="pointer-events-none absolute inset-0 z-10"
        >
          <AgentChatDrawer
            {...drawerMotion}
            isExiting={drawerMotion?.isExiting || nano.phase === "exiting"}
            introRevealActive={
              drawerMotion?.introRevealActive || nano.phase === "revealing"
            }
            displayControl={
              <ChatDisplayControl
                mode={drawerMode}
                modes={["mini", "half"]}
                onChange={(mode) =>
                  saveDrawer(mode === "mini" ? "mini" : "half")
                }
              />
            }
            open={drawerOpen}
            onOpenChange={(open) => saveDrawer(open ? "half" : "mini")}
            preferredHeight={drawerHeight}
            onHeightChange={(height) =>
              saveDrawer(drawerModeRef.current, height)
            }
            onOccupiedHeightChange={setDrawerInset}
            controller={chatController}
          />
        </div>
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
      <ReviewerOutputs controller={controller} />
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
      {error && !switching && (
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
      {switching ? stageCards : (setup ?? stageCards)}
    </div>
  );
  return renderWorkspace
    ? renderWorkspace(cards, switching ? null : header)
    : cards;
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
              className={cn(reviewerNoteClass, "min-h-0 resize-none overflow-hidden border-0 bg-transparent starting:bg-muted shadow-none transition-colors duration-150 [box-shadow:none]! md:text-xs dark:bg-transparent dark:starting:bg-muted")}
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
            className={cn(reviewerNoteClass, "cursor-text bg-muted starting:bg-transparent transition-colors duration-150", !hasNote && "text-muted-foreground")}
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
}: {
  controller: ReviewerWorkflowController;
}) {
  const kind = controller.workflow?.viewingStep;
  const output = controller.workflow?.outputs;
  const current = useRef(controller);
  current.current = controller;
  const reviewGutter = useMemo(() => reviewSectionGutter(current), []);
  if (!output || (kind !== "review" && kind !== "trace")) return null;
  const label = kind === "trace" ? "Trace" : "Full Review";
  const complete = reviewStageStatus(controller.workflow!, kind) === "complete";
  const busy = controller.saving || controller.acting;
  const exportButton = (
    <Hint content={complete ? `Export ${label}` : REVIEW_EXPORT_HINT}>
      <div data-header-command tabIndex={complete ? undefined : 0}>
        <Button
          size="header"
          variant="ghost"
          aria-label={`Export ${label}`}
          disabled={!complete || !!busy}
          onClick={() => fail(controller, () => controller.exportOutput(kind))}
        >
          <DownloadIcon className="size-3.5" />
          <span data-header-label>Export</span>
        </Button>
      </div>
    </Hint>
  );
  if (kind === "trace")
    return <ReviewerTrace trace={output.trace} exportButton={exportButton} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <MarkdownEditor
        key={kind}
        disabled
        hideMinimap
        leadingContent={exportButton}
        ariaLabel={`${label} output`}
        value={output.review}
        extraExtensions={reviewGutter}
      />
    </div>
  );
}

type ReviewSectionStage = (typeof REVIEW_GUIDANCE_STAGES)[number];
const reviewSectionHeadings = new Map<string, ReviewSectionStage>(
  REVIEW_GUIDANCE_STAGES.filter(({ kind }) => kind !== "discussion").map(
    (stage) => [`## ${stage.reviewHeading}`, stage],
  ),
);

// Reviewed files and their stages share the Files list's review color.
function reviewAccent(element: HTMLElement) {
  element.style.setProperty("--review-light", oceanKeywordColors.light);
  element.style.setProperty("--review-dark", oceanKeywordColors.dark);
}

function reviewSectionGutter(current: { current: ReviewerWorkflowController }) {
  class SectionMarker extends GutterMarker {
    private roots = new WeakMap<HTMLElement, Root>();

    constructor(
      private position: number,
      private stage: ReviewSectionStage,
    ) {
      super();
    }

    eq(other: SectionMarker) {
      return this.position === other.position && this.stage === other.stage;
    }

    toDOM(view: EditorView) {
      const { id, label } = this.stage;
      const Icon = stageIcons[id];
      const action = `Edit ${label}`;
      const navigate = () => {
        const controller = current.current;
        if (!controller.acting) fail(controller, () => controller.navigate(id));
      };
      const marker = view.dom.ownerDocument.createElement("button");
      marker.type = "button";
      marker.className =
        "flex size-3.5 cursor-pointer items-center justify-center rounded-xs text-(--review-light) focus-visible:outline-2 focus-visible:outline-ring dark:text-(--review-dark)";
      reviewAccent(marker);
      marker.setAttribute("aria-label", action);
      marker.onclick = navigate;
      const root = createRoot(marker);
      this.roots.set(marker, root);
      root.render(<Icon {...stageIconProps("text-current")} />);

      let timer: ReturnType<typeof setTimeout>;
      const close = () => {
        if (view.state.field(tooltipState, false) === tooltip)
          view.dispatch({ effects: setTooltip.of(null) });
      };
      const leave = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const active = ":hover, :focus-within";
          if (
            !marker.matches(active) &&
            !getTooltip(view, tooltip)?.dom.matches(active)
          )
            close();
        }, HIDE_DELAY);
      };
      const tooltip: Tooltip = {
        pos: this.position,
        above: false,
        strictSide: true,
        clip: false,
        create: (): DiagnosticTooltipView => {
          const dom = view.dom.ownerDocument.createElement("div");
          dom.className = "cm-tooltip-lint";
          reviewAccent(dom);
          dom.onmouseleave = leave;
          dom.addEventListener("focusout", leave);
          const root = createRoot(dom);
          root.render(
            <div className="cm-diagnostic border-l-(--review-light)! dark:border-l-(--review-dark)!">
              <strong>{label}</strong>
              <p>This page is read-only. Edit this section in its stage.</p>
              <Button
                type="button"
                size="xs"
                className="mt-2 bg-(--review-light) text-white hover:bg-(--review-light)/90"
                onClick={navigate}
              >
                <Icon {...stageIconProps("text-current")} />
                {action}
              </Button>
            </div>,
          );
          return {
            dom,
            positionReady: false,
            resize: false,
            getCoords: () => marker.getBoundingClientRect(),
            setAnchorVisible(visible) {
              if (!visible) queueMicrotask(close);
              return false;
            },
            destroy() {
              clearTimeout(timer);
              queueMicrotask(() => root.unmount());
            },
          };
        },
      };
      marker.onmouseenter = marker.onfocus = () => {
        clearTimeout(timer);
        if (view.state.field(tooltipState) !== tooltip)
          view.dispatch({ effects: setTooltip.of(tooltip) });
      };
      marker.onmouseleave = marker.onblur = leave;
      return marker;
    }

    destroy(dom: HTMLElement) {
      const root = this.roots.get(dom);
      if (root) queueMicrotask(() => root.unmount());
    }
  }

  return [
    tooltipState,
    gutter({
      // CodeMirror's lint gutter keeps its dimensions in a private theme.
      class: "cm-gutter-lint w-[1.4em] [&>.cm-gutterElement]:p-[.2em]",
      lineMarker: (view, { from }) => {
        const stage = reviewSectionHeadings.get(
          view.state.doc.lineAt(from).text,
        );
        return stage ? new SectionMarker(from, stage) : null;
      },
      lineMarkerChange: (update) => update.docChanged,
    }),
    ViewPlugin.define((view) => {
      const numbers = view.scrollDOM.querySelector(".cm-lineNumbers");
      numbers?.parentElement?.removeAttribute("aria-hidden");
      numbers?.setAttribute("aria-hidden", "true");
      return {};
    }),
    diagnosticTooltipPosition,
  ];
}
