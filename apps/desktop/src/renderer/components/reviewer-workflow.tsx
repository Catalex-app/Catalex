import { ChatScope } from "./agent-chat/chat-scope";
import { SessionListPanel } from "./agent-chat/session-list-panel";
import { usePromptLibrary } from "@/stores/prompt-library-store";
import { consumeKey, isComposingKey } from "@/lib/keyboard-events";
import { reviewerNoteClass } from "./reviewer-note-style";
import { ReviewerTrace } from "./reviewer-trace";
import { ChatWorkspacePane } from "./agent-chat/chat-workspace-pane";
import { resolveSelectionContextTarget } from "./agent-chat/chat-composer";
import { normalizeDocumentText } from "@/lib/document-text";
import {
  isSelectionRangeContextLabel,
  zoteroItemSelectUrl,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { open as openExternal } from "@/lib/desktop/shell";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { invoke } from "@/lib/desktop/core";
import {
  reviewerComposerContext,
  reviewerStageSelectionContext,
  selectReviewerStageChat,
} from "@/lib/reviewer-agent-runtime";
import {
  AgentChatDrawer,
  ChatDisplayControl,
  type ChatDisplayMode,
} from "@/components/agent-chat/agent-chat-drawer";
import {
  afterDrawerMotion,
  workspaceMotionEnabled,
} from "@/components/agent-chat/drawer-motion";
import { AUTO_COMPILE_IDLE_MS } from "@/lib/workspace-compile";
import {
  MarkdownEditor,
  type MarkdownSelection,
} from "@/components/workspace/editor/markdown-editor";
import {
  AGENT_REVIEW_NAVIGATION_COLORS,
  PENDING_AI_REVIEW_SELECTED_CLASS,
  PENDING_AI_REVIEW_TEXT_CLASS,
} from "@/components/workspace/agent-review-file-navigation";
import { ReviewFileNavigation } from "@/components/workspace/review-file-navigation";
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
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { REVIEW_GUIDANCE_STAGES } from "../../reviewer-guidance";
import {
  createSelectionChipPreviewHighlight,
  oceanKeywordColors,
} from "@/components/workspace/editor/editor-appearance";
import { ProblemsMotion } from "@/components/workspace/editor/problems-motion";
import { ReviewBarLayout, reviewActions } from "./workspace/review-bar-layout";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
  PrinterIcon,
  PlusIcon,
  PencilIcon,
  Trash2Icon,
  TextIcon,
  XIcon,
} from "lucide-react";
import type { ReviewerWorkflowController } from "@/hooks/use-reviewer-workflow";
import {
  REVIEW_PAGES,
  hasReviewText,
  reviewExportHint,
  reviewRecordGaps,
  assessmentHasScores,
  isTextStage,
  reviewStageStatus,
  reviewerStageFileName,
  scaleIndex,
  scaleValueAt,
  scaleValueCount,
  type ReviewDimension,
  type ReviewStep,
} from "@/lib/reviewer-workflow";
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
  panelControlSeparatorClassName,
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
  className?: string,
) {
  const Icon = direction === "previous" ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <Hint content={label}>
      <Button
        variant="ghost"
        size="icon"
        className={cn(documentStepButtonClassName, className)}
        aria-label={label}
        disabled={!onClick}
        onClick={onClick}
      >
        <Icon className="size-3.5" />
      </Button>
    </Hint>
  );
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
  const hasSessions = useAgentChatStore((state) =>
    state.tabs.some(
      (tab) =>
        tab.reviewStage === "freeDiscussion" &&
        !tab.archived &&
        !!tab.sharedSessionId,
    ),
  );
  const sessionsExpanded = hasSessions && expanded;
  const Chevron = sessionsExpanded ? ChevronDownIcon : ChevronRightIcon;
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
        const showSessions = discussion && sessionsExpanded;
        const status = reviewStageStatus(workflow, step.id, controller.draft);
        const label = discussion ? undefined : recordStatuses[status].label;
        const StageIcon = stageIcons[step.id];
        const waiting = controller.stageProposals.some(
          (proposal) => proposal.step === step.id,
        );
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
                  waiting && PENDING_AI_REVIEW_TEXT_CLASS,
                  selected &&
                    !discussion &&
                    (waiting
                      ? PENDING_AI_REVIEW_SELECTED_CLASS
                      : "bg-sidebar-accent text-sidebar-accent-foreground"),
                )}
                aria-current={selected ? "step" : undefined}
                aria-label={
                  waiting ? `${step.label}. Proposal waiting` : undefined
                }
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
                  aria-expanded={sessionsExpanded}
                  className="absolute top-2 left-[var(--sidebar-inset)] flex size-4 items-center justify-center rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                  onClick={() => {
                    if (controller.acting || !hasSessions) return;
                    setExpanded((previous) => !previous);
                  }}
                >
                  <Chevron className="size-4" aria-hidden="true" />
                </button>
                <SidebarSectionAction
                  icon={PlusIcon}
                  aria-label="New tab"
                  className="sidebar-overlay-action absolute top-1.5"
                  onClick={() => {
                    // Keep the action enabled and drop clicks while busy.
                    if (controller.acting) return;
                    setExpanded(true);
                    fail(controller, () =>
                      controller.navigate("freeDiscussion", null),
                    );
                  }}
                />
              </>
            )}
            {showSessions && (
              <ChatScope value="freeDiscussion">
                <SessionListPanel variant="indented" showHeader={false} />
              </ChatScope>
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
  const { workflow, draft, error } = controller;
  const library = usePromptLibrary("reviewer");
  const step = REVIEW_PAGES.find((item) => item.id === workflow?.viewingStep);
  const status =
    step && workflow ? reviewStageStatus(workflow, step.id, draft) : null;
  const locked = status === "locked";
  const record = workflow?.viewingStep;
  const exportButton =
    workflow &&
    (record === "review" || record === "trace") &&
    reviewExportButton(controller, record, workflow);
  const isTextStep = !!step && isTextStage(step.id);
  const freeDiscussion = step?.id === "freeDiscussion";
  const hasChat = !locked && (isTextStep || freeDiscussion);
  const chatRoot = useAgentChatStore((state) => state.chatProjectRoot);
  const activeChatId = useAgentChatStore((state) => state.activeTabId);
  const activeChatStage = useAgentChatStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.reviewStage,
  );
  const activeWorkspaceSessionId = useAgentChatStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.agentWorkspace
        ?.sessionId,
  );
  const hasStageHistory = useAgentChatStore((state) =>
    state.tabs.some(
      (tab) =>
        tab.reviewStage === step?.id &&
        (tab.messages.length > 0 ||
          !!tab.history?.total ||
          tab.isStreaming ||
          tab.isSettling ||
          !!tab.turnPhase ||
          !!tab.queuedPrompts?.length),
    ),
  );
  const stage =
    hasChat && !switching && !chatHidden && !setup ? step?.id : undefined;
  useLayoutEffect(() => {
    if (chatRoot && stage && !controller.acting) selectReviewerStageChat(stage);
  }, [chatRoot, stage, controller.acting]);
  const observedChat = useRef({ root: chatRoot, id: activeChatId });
  useEffect(() => {
    const previous = observedChat.current;
    observedChat.current = { root: chatRoot, id: activeChatId };
    if (
      chatRoot &&
      previous.root === chatRoot &&
      previous.id !== activeChatId &&
      activeChatId &&
      activeChatStage &&
      step &&
      activeChatStage !== step.id &&
      !switching &&
      !setup &&
      useAgentChatStore.getState().activeTabId === activeChatId
    )
      fail(controller, () =>
        controller.navigate(activeChatStage, activeChatId),
      );
  });
  const [localDrawerMode, setDrawerMode] = useState<"mini" | "half">("mini");
  const drawerMode: "mini" | "half" =
    (chatDisplay?.mode ?? localDrawerMode) === "mini" ? "mini" : "half";
  // A drag that opens the chat reports its height through an earlier render.
  const drawerModeRef = useRef(drawerMode);
  drawerModeRef.current = drawerMode;
  const assessmentOnly = workflow?.viewingStep === "assessment";
  const drawerOpen = drawerMode === "half";
  const [drawerInset, setDrawerInset] = useState(0);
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
  const busy = controller.acting;
  const documentText =
    draft.isDirty && draft.step === step?.id
      ? draft.content
      : (workflow?.steps.find(({ id }) => id === step?.id)?.text ?? "");
  const proposal = controller.stageProposals.find(
    ({ step: id }) => id === step?.id,
  );
  const [previewStages, setPreviewStages] = useState<
    Partial<Record<ReviewStep, boolean>>
  >({});
  const externalChange =
    !proposal && draft.step === step?.id ? draft.externalChange : undefined;
  const showStagePreview = !!(
    step &&
    isTextStep &&
    !proposal &&
    !externalChange &&
    previewStages[step.id]
  );
  const saveStage = externalChange
    ? undefined
    : () => fail(controller, controller.flush);
  const proposalSteps = REVIEW_PAGES.filter(({ id }) =>
    controller.stageProposals.some(({ step }) => step === id),
  );
  const hasProposals = proposalSteps.length > 0;
  const proposalIndex = proposalSteps.findIndex(({ id }) => id === step?.id);
  const navigateProposal = (direction: -1 | 1) => {
    const count = proposalSteps.length;
    const index =
      proposalIndex < 0
        ? direction === 1
          ? 0
          : count - 1
        : (proposalIndex + direction + count) % count;
    fail(controller, () => controller.navigate(proposalSteps[index].id));
  };
  const drawerAvailable = isTextStep && !!stage && activeChatStage === stage;
  const promptOnly = isTextStep && !hasStageHistory;
  const nanoAvailable = drawerAvailable && promptOnly && !proposal;
  const hasText = Boolean(documentText.trim());
  const documentKey = controller.documentKey;
  const proposalSessionId = proposal?.workspaceSessionId;
  const proposedText = proposal?.proposed;
  const proposalRevision = proposal
    ? JSON.stringify([
        proposalSessionId,
        proposal.change?.proposalRevision,
        proposal.sourceRevision,
      ])
    : undefined;
  const canSelectStageText =
    !showStagePreview &&
    !externalChange &&
    (!proposal ||
      (drawerAvailable &&
        !!proposalSessionId &&
        proposalSessionId === activeWorkspaceSessionId));
  const selectionSurface = useMemo(
    () => ({ documentKey, proposalSessionId, proposedText, proposalRevision }),
    [documentKey, proposalSessionId, proposedText, proposalRevision],
  );
  const [selection, setSelection] = useState<{
    surface: typeof selectionSurface;
    range: MarkdownSelection;
  } | null>(null);
  const [preview, setPreview] = useState<{
    surface: typeof selectionSurface;
    context: ChatContextBadge;
  }>();
  const [reveal, setReveal] = useState<{
    surface: typeof selectionSurface;
    from: number;
    to: number;
  }>();
  const editorText = (
    proposal?.change?.reviewedContent ??
    proposedText ??
    documentText
  ).replace(/\r\n?/g, "\n");
  const stageContext = useMemo(
    () =>
      canSelectStageText &&
      stage &&
      step &&
      selection?.surface === selectionSurface
        ? reviewerStageSelectionContext(step, editorText, selection.range)
        : null,
    [canSelectStageText, stage, step, selection, selectionSurface, editorText],
  );
  const paper = controller.paperComposer;
  const liveContexts = useMemo(
    () =>
      stageContext ? [stageContext, ...paper.liveContexts] : paper.liveContexts,
    [stageContext, paper.liveContexts],
  );
  const stageRange = useCallback(
    (context: ChatContextBadge) => {
      if (
        !canSelectStageText ||
        !stage ||
        context.filePath !== reviewerStageFileName(stage)
      )
        return null;
      const target = resolveSelectionContextTarget(context, [
        {
          id: stage,
          relativePath: context.filePath,
          content: editorText,
        },
      ]);
      return target &&
        editorText.slice(target.start, target.end) === context.selectedText
        ? target
        : null;
    },
    [canSelectStageText, stage, editorText],
  );
  const selectionPreview = useMemo(
    () =>
      createSelectionChipPreviewHighlight(
        preview?.surface === selectionSurface
          ? stageRange(preview.context)
          : null,
        editorText.length,
      ),
    [preview, selectionSurface, stageRange, editorText.length],
  );
  const restingPhase = hasText ? "visible" : "hidden";
  const [nano, setNano] = useState<{
    key: string;
    phase: "hidden" | "revealing" | "visible" | "exiting";
  }>({ key: documentKey, phase: restingPhase });
  const editorCard = useRef<HTMLDivElement>(null);
  if (nano.key !== documentKey || !nanoAvailable) {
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
    if (!nanoAvailable) return;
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
  }, [nanoAvailable, nano, hasText, documentText, restingPhase]);
  const showDrawer =
    drawerAvailable &&
    (!promptOnly || (nanoAvailable && nano.phase !== "hidden"));
  const drawerHidden = expansion?.expanded ?? false;
  const stageComposerContext =
    stage &&
    reviewerComposerContext(
      stage,
      library,
      freeDiscussion
        ? paper
        : {
            liveContexts,
            prepareContexts: (contexts) =>
              contexts.map((context) =>
                proposal &&
                !context.pdf &&
                context.filePath === reviewerStageFileName(stage) &&
                isSelectionRangeContextLabel(context.label) &&
                !stageRange(context)
                  ? { ...context, label: `@${step?.label}` }
                  : context,
              ),
            onRemoveLiveContext: (context) => {
              if (context.pdf) paper.onRemoveLiveContext();
              else selection?.range.clear?.();
            },
            onActivateContext: (context) => {
              if (context.zotero) {
                const url = zoteroItemSelectUrl(
                  context.zotero.libraryId,
                  context.zotero.itemKey,
                );
                if (url) void openExternal(url);
                return;
              }
              if (context.pdf) paper.onActivateContext(context);
              else {
                const range = stageRange(context);
                if (range)
                  setReveal({
                    surface: selectionSurface,
                    from: range.start,
                    to: range.end,
                  });
              }
            },
            onPreviewContext: (context) => {
              setPreview(
                context && !context.pdf
                  ? { surface: selectionSurface, context }
                  : undefined,
              );
              paper.onPreviewContext(context?.pdf ? context : undefined);
            },
          },
      hasText || !!proposal,
    );
  const composerContext = stageComposerContext && {
    ...stageComposerContext,
    onReviewStage: (step: ReviewStep) =>
      fail(controller, () => controller.navigate(step)),
  };
  const drawerComposerContext =
    promptOnly && composerContext
      ? {
          ...composerContext,
          resolvePrompt: (prompt: (typeof library)[number]) =>
            composerContext.resolvePrompt(prompt, []),
          onAccepted: () => {
            const panel = editorCard.current?.querySelector<HTMLElement>(
              "[data-chat-drawer-mode=nano]",
            );
            if (panel) {
              panel.style.height = `${panel.offsetHeight}px`;
              panel.getBoundingClientRect();
            }
            saveDrawer("half");
          },
        }
      : composerContext;
  const gaps = status === "partial" && reviewRecordGaps(workflow!, draft);
  const statusHint = gaps
    ? `Still empty: ${gaps.slice(0, 4).join(", ")}${gaps.length > 4 ? `, +${gaps.length - 4} more` : ""}.`
    : status === "complete"
      ? "Every section has content."
      : undefined;
  const stageBadge =
    !hasProposals && !freeDiscussion && status && recordStatuses[status];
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
  // Beside the Review navigator the section arrows give way before the title.
  const sectionArrowClassName = hasProposals
    ? "@max-[154px]/review-stage:hidden"
    : undefined;
  const sectionNavigation = (
    <>
      {step &&
        reviewerArrow(
          "previous",
          "Previous section",
          navigateToSection(previousSection),
          sectionArrowClassName,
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
        reviewerArrow(
          "next",
          "Next section",
          navigateToSection(nextSection),
          sectionArrowClassName,
        )}
    </>
  );
  const header = (
    <>
      {hasProposals ? (
        <>
          <ReviewFileNavigation
            currentIndex={proposalIndex}
            totalFiles={proposalSteps.length}
            onPrevious={() => navigateProposal(-1)}
            onNext={() => navigateProposal(1)}
            labels={{
              title: "Review",
              group: "Review proposals",
              pending: "sections awaiting review",
              previous: "Previous proposal",
              previousHint: "Previous section awaiting review",
              next: "Next proposal",
              nextHint: "Next section awaiting review",
              openFirst: "Open the first section awaiting review",
            }}
            colors={AGENT_REVIEW_NAVIGATION_COLORS}
          />
          <div className="@container/review-stage flex min-w-0 flex-1 items-center">
            {sectionNavigation}
          </div>
        </>
      ) : (
        sectionNavigation
      )}
      {chip &&
        ((status === "inProgress" || status === "done") &&
        (assessmentOnly && workflow
          ? assessmentHasScores(workflow)
          : isTextStep) ? (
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
    activeChatStage === "freeDiscussion" &&
    composerContext && (
      <ChatWorkspacePane
        expansion={expansion}
        composerContext={composerContext}
      />
    )
  ) : locked && step && !proposal ? (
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
        {exportButton}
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
        placeholder={step?.prompt}
        value={documentText}
        markdownView={
          step && {
            preview: showStagePreview,
            toggle: () =>
              setPreviewStages((previous) => ({
                ...previous,
                [step.id]: !previous[step.id],
              })),
          }
        }
        onSelectionChange={(range) =>
          setSelection(
            range && canSelectStageText && stage
              ? { surface: selectionSurface, range }
              : null,
          )
        }
        revealRange={
          canSelectStageText && reveal?.surface === selectionSurface
            ? reveal
            : undefined
        }
        extraExtensions={selectionPreview}
        onChange={controller.setStageText}
        disabled={busy}
        review={
          proposal
            ? {
                id:
                  proposal.change?.id ??
                  `${workflow.reviewId}:${proposal.step}`,
                filename: reviewerStageFileName(proposal.step),
                revision: proposalRevision,
                original: proposal.original,
                proposed: proposal.proposed,
                reviewedContent: proposal.change?.reviewedContent,
                segments: proposal.change?.conflictContents,
                missingVersions: proposal.change?.conflictMissingVersions,
                settlementError: controller.stageProposalError,
                disabled: busy || controller.stageProposalApplying,
                onEdit: (content) => {
                  if (proposal.change)
                    useProposedChangesStore
                      .getState()
                      .setReviewedContent(proposal.change.id, content);
                },
                onAccept: (content, deleteFile) =>
                  controller
                    .settleStageProposal(
                      proposal.step,
                      "accept",
                      content,
                      deleteFile,
                    )
                    .catch((error) => controller.setError(String(error))),
                onReject: () =>
                  controller
                    .settleStageProposal(proposal.step, "reject")
                    .catch((error) => controller.setError(String(error))),
              }
            : externalChange
              ? {
                  id: externalChange.id,
                  original: draft.content,
                  proposed: normalizeDocumentText(externalChange.disk ?? ""),
                  reviewedContent: externalChange.reviewContent,
                  settlementError: error,
                  filename: reviewerStageFileName(draft.step),
                  onEdit: (text) =>
                    controller.editExternalStage(externalChange.id, text),
                  external: {
                    change: externalChange,
                    onSettle: (text) =>
                      controller.settleExternalStage(externalChange.id, text),
                  },
                }
              : undefined
        }
        onSave={saveStage}
        onBlur={saveStage}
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
            nano={promptOnly}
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
            composerContext={drawerComposerContext}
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
      <ReviewerOutputs controller={controller} exportButton={exportButton} />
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
      {error && !switching && !externalChange && (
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
  const scopedCards = <ChatScope value={stage}>{cards}</ChatScope>;
  return renderWorkspace
    ? renderWorkspace(scopedCards, switching ? null : header)
    : scopedCards;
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
  const busy = controller.acting;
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

function reviewExportButton(
  controller: ReviewerWorkflowController,
  kind: "review" | "trace",
  workflow: NonNullable<ReviewerWorkflowController["workflow"]>,
) {
  const label = kind === "trace" ? "Trace" : "Full Review";
  const hasText = hasReviewText(workflow);
  const disabled = kind === "review" && !hasText;
  return (
    <Hint content={reviewExportHint(kind, { ...workflow, hasText })}>
      <div tabIndex={disabled ? 0 : undefined}>
        <Button
          size="header"
          variant="ghost"
          aria-label={`Export ${label}`}
          disabled={disabled || controller.saving || !!controller.acting}
          onClick={() => fail(controller, () => controller.exportOutput(kind))}
        >
          <DownloadIcon className="size-3.5" />
          <span data-header-label>Export</span>
        </Button>
      </div>
    </Hint>
  );
}

function ReviewerOutputs({
  controller,
  exportButton,
}: {
  controller: ReviewerWorkflowController;
  exportButton: ReactNode;
}) {
  const kind = controller.workflow?.viewingStep;
  const output = controller.workflow?.outputs;
  const current = useRef(controller);
  current.current = controller;
  const reviewGutter = useMemo(() => reviewSectionGutter(current), []);
  const [printing, setPrinting] = useState(false);
  if (!output || (kind !== "review" && kind !== "trace")) return null;
  const printLabel = "Print Trace";
  const print = async () => {
    const root = document.documentElement;
    if (root.hasAttribute("data-review-output-print")) return;
    root.setAttribute("data-review-output-print", "");
    try {
      flushSync(() => setPrinting(true));
      await invoke("print_review_output_native", {
        expectedReviewId: controller.workflow?.reviewId,
      });
    } finally {
      root.removeAttribute("data-review-output-print");
      setPrinting(false);
    }
  };
  // Print is for the Trace only: Full Review is text for a form, which Export covers.
  const headerCommands =
    kind === "review" ? (
      exportButton
    ) : (
      <div data-header-command className="flex shrink-0 items-center">
        {exportButton}
        <div aria-hidden="true" className={panelControlSeparatorClassName} />
        <Hint content={printLabel}>
          <div>
            <Button
              type="button"
              size="header"
              variant="ghost"
              aria-label={printLabel}
              disabled={printing || controller.saving || !!controller.acting}
              onClick={() => fail(controller, print)}
            >
              <PrinterIcon className="size-3.5" />
              <span data-header-label>Print</span>
            </Button>
          </div>
        </Hint>
      </div>
    );
  if (kind === "trace")
    return (
      <ReviewerTrace
        trace={output.trace}
        headerCommands={headerCommands}
        printing={printing}
      />
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <MarkdownEditor
        key={kind}
        disabled
        hideMinimap
        leadingContent={headerCommands}
        ariaLabel="Full Review output"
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
