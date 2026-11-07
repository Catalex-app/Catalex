import {
  SidebarRowConfirmation,
  SIDEBAR_CONFIRM_SHIFT,
} from "./workspace/sidebar-row-confirmation";
import { ChatPromptShelf } from "./agent-chat/chat-composer-input";
import { ChatTabBar, ChatMiniBar } from "./agent-chat/chat-tab-bar";
import {
  SessionSelector,
  type SessionNavigationController,
} from "./agent-chat/session-selector";
import {
  runWorkspaceChatTransfer,
  type ComposerTransferPhase,
  COMPOSER_TRANSFER_TARGET_ENTER_MS,
} from "./workspace/workspace-chat-transfer";
import { ChatWorkspacePaneSurface } from "./agent-chat/chat-workspace-pane";
import type {
  ChatDisplayMode,
  ChatDrawerController,
} from "./agent-chat/agent-chat-drawer";
import { PromptSuggestions } from "./agent-chat/prompt-suggestions";
import { usePromptLibrary } from "@/stores/prompt-library-store";
import type { LibraryPrompt } from "../../prompt-library";
import type { ReviewEvidence } from "./reviewer-annotations";
import { useReviewerAgentSelection } from "@/hooks/use-reviewer-agent-selection";
import { ChatComposer } from "@/components/agent-chat/chat-composer";
import { ChatModelPicker } from "@/components/agent-chat/chat-model-picker";
import {
  ChatMessages,
  type ControlledChatMessage,
} from "@/components/agent-chat/chat-messages";
import {
  AgentChatDrawer,
  ChatDisplayControl,
} from "@/components/agent-chat/agent-chat-drawer";
import { MarkdownEditor } from "@/components/workspace/editor/markdown-editor";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Trash2Icon,
  CheckIcon,
  ChevronRightIcon,
  ChevronLeftIcon,
  ChevronDownIcon,
  ListIcon,
  DownloadIcon,
  RefreshCwIcon,
  LoaderCircleIcon,
  PlusIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import type { ReviewerWorkflowController } from "@/hooks/use-reviewer-workflow";
import {
  REVIEW_STEPS,
  REVIEW_STATUS_LABELS,
  isResolvedPoint,
  type ReviewDimension,
  type ReviewStep,
  type ReviewPoint,
} from "@/lib/reviewer-workflow";
import { invoke } from "@/lib/desktop/core";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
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
  WorkspacePanelHeader,
  WORKSPACE_TITLE_CLASS_NAME,
} from "@/components/workspace/workspace-panel";
import { Hint } from "@/components/ui/tooltip";
import {
  SidebarRow,
  SidebarRowIcon,
  SidebarTreeGuide,
} from "@/components/workspace/sidebar-layout";

const submittedPointText = (point: ReviewPoint) =>
  point.submittedText ??
  (point.aiResponse ||
  point.discussion.some((message) => message.role === "assistant") ||
  isResolvedPoint(point)
    ? point.originalText || null
    : null);
const multiStep = (step: ReviewStep) =>
  ["strongPoints", "weakPoints", "questions"].includes(step);
const fail = (
  controller: ReviewerWorkflowController,
  action: () => Promise<unknown>,
) => {
  void action().catch((error) => controller.setError(String(error)));
};

export function reviewerSessionNavigation(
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
  const { workflow, point, running } = controller;
  const [deleteChoice, setDeleteChoice] = useState<string | null>(null);
  useEffect(() => setDeleteChoice(null), [workflow?.viewingStep, point?.id]);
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
          : "Choose the main paper to begin"}
      </p>
    );
  const current = REVIEW_STEPS.findIndex(
    (step) => step.id === workflow.currentStep,
  );
  const busy = !!running || controller.acting;
  return (
    <nav aria-label="Review steps" className="min-h-0">
      {REVIEW_STEPS.map((step, index) => {
        const selected = workflow.viewingStep === step.id;
        const data = workflow.steps.find((item) => item.id === step.id)!;
        const resolved =
          step.id === "summary"
            ? workflow.summary.phase === "completed"
            : data.skipped ||
              (data.points.length > 0 && data.points.every(isResolvedPoint));
        const canAddPoint = multiStep(step.id) && index <= current;
        const pointLabel =
          step.id === "strongPoints"
            ? "Strong point"
            : step.id === "weakPoints"
              ? "Weak point"
              : "Question";
        const newPointSelected =
          selected &&
          canAddPoint &&
          controller.draft.step === step.id &&
          !controller.draft.pointId;
        const hasChildren =
          step.id === "assessment" ||
          step.id === "review" ||
          (multiStep(step.id) && data.points.length > 0) ||
          canAddPoint;
        const isExpanded = expanded[step.id] ?? selected;
        const disabled = index > current || busy;
        const childrenId = `review-children-${step.id}`;
        return (
          <div key={step.id} className="relative">
            {hasChildren && isExpanded && (
              <SidebarTreeGuide depth={0} data-review-tree-guide />
            )}
            <div className="relative">
              <SidebarRow
                className={cn(
                  "py-1.5",
                  selected &&
                    !newPointSelected &&
                    step.id !== "assessment" &&
                    step.id !== "review" &&
                    "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
                aria-current={selected ? "step" : undefined}
                disabled={disabled}
                onClick={() => {
                  setExpanded((previous) => ({ ...previous, [step.id]: true }));
                  fail(controller, () => controller.navigate(step.id));
                }}
              >
                <SidebarRowIcon>
                  {hasChildren ? (
                    isExpanded ? (
                      <ChevronDownIcon className="size-4" />
                    ) : (
                      <ChevronRightIcon className="size-4" />
                    )
                  ) : index < current && resolved ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <span className="text-[11px] tabular-nums">
                      {index + 1}
                    </span>
                  )}
                </SidebarRowIcon>
                <span className="min-w-0 flex-1 truncate">{step.label}</span>
                {step.id !== "summary" && data.points.length > 0 && (
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {data.points.filter(isResolvedPoint).length}/
                    {data.points.length}
                  </span>
                )}
              </SidebarRow>
              {hasChildren && (
                <button
                  type="button"
                  aria-label={`${isExpanded ? "Collapse" : "Expand"} ${step.label}`}
                  aria-expanded={isExpanded}
                  aria-controls={childrenId}
                  disabled={disabled}
                  className="absolute top-2 left-2 flex size-4 items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-not-allowed"
                  onClick={() =>
                    setExpanded((previous) => ({
                      ...previous,
                      [step.id]: !isExpanded,
                    }))
                  }
                />
              )}
            </div>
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
                        <ListIcon className="size-3.5" />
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
                          <CheckIcon className="size-3.5" />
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
                {data.points.map((item, pointIndex) => (
                  <div
                    key={item.id}
                    className="relative overflow-hidden rounded-lg"
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setDeleteChoice(null);
                    }}
                  >
                    <SidebarRow
                      depth={1}
                      style={{
                        transform:
                          deleteChoice === item.id
                            ? `translateX(-${SIDEBAR_CONFIRM_SHIFT}px)`
                            : undefined,
                      }}
                      aria-label={
                        item.originalText ||
                        item.proposedText ||
                        `Point ${pointIndex + 1}`
                      }
                      className={cn(
                        "py-1.5 transition-transform duration-200",
                        canAddPoint && "pr-10",
                        selected &&
                          point?.id === item.id &&
                          "bg-sidebar-accent/50",
                      )}
                      aria-current={
                        selected && point?.id === item.id ? "true" : undefined
                      }
                      disabled={disabled}
                      onClick={() =>
                        fail(controller, () =>
                          controller.navigate(step.id, item.id),
                        )
                      }
                    >
                      <SidebarRowIcon>
                        {isResolvedPoint(item) ? (
                          <CheckIcon className="size-3" />
                        ) : (
                          <span className="text-[11px] tabular-nums">
                            {pointIndex + 1}
                          </span>
                        )}
                      </SidebarRowIcon>
                      <span className="min-w-0 truncate">
                        {item.originalText ||
                          item.proposedText ||
                          `Point ${pointIndex + 1}`}
                      </span>
                    </SidebarRow>
                    {canAddPoint && (
                      <SidebarRowConfirmation
                        open={deleteChoice === item.id}
                        disabled={disabled}
                        label={`Delete ${pointLabel.toLowerCase()}`}
                        question="Delete?"
                        destructive
                        confirmTooltip="Confirm"
                        cancelTooltip="Cancel"
                        confirmLabel="Confirm delete"
                        cancelLabel="Cancel delete"
                        icon={<Trash2Icon className="size-3.5" />}
                        onReveal={() => setDeleteChoice(item.id)}
                        onCancel={() => setDeleteChoice(null)}
                        onConfirm={() =>
                          fail(controller, async () => {
                            await controller.deletePoint(item.id);
                            setDeleteChoice(null);
                          })
                        }
                      />
                    )}
                  </div>
                ))}
                {canAddPoint && (
                  <SidebarRow
                    depth={1}
                    className={cn(
                      "py-1.5",
                      newPointSelected
                        ? "bg-sidebar-accent text-sidebar-accent-foreground"
                        : "text-muted-foreground",
                    )}
                    aria-current={newPointSelected ? "true" : undefined}
                    disabled={disabled}
                    onClick={() =>
                      fail(controller, async () => {
                        if (!selected) await controller.navigate(step.id);
                        await controller.newPoint();
                        requestAnimationFrame(() =>
                          document
                            .querySelector<HTMLElement>(
                              '[aria-label="Review point"]',
                            )
                            ?.focus(),
                        );
                      })
                    }
                  >
                    <SidebarRowIcon>
                      <PlusIcon className="size-3" />
                    </SidebarRowIcon>
                    <span>New {pointLabel}</span>
                  </SidebarRow>
                )}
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
  evidence: renderEvidence,
  reviewEvidence,
  onShowEvidence,
  headerHost,
  fullChatHost,
  onChatModeChange,
}: {
  fullChatHost?: HTMLElement | null;
  onChatModeChange?: (mode: ChatDisplayMode) => void;
  headerHost?: HTMLElement | null;
  controller: ReviewerWorkflowController;
  evidence?: (ids: string[], pointId: string) => ReactNode;
  reviewEvidence?: ReviewEvidence[];
  onShowEvidence?: (item: ReviewEvidence) => void;
}) {
  const { workflow, point, draft, error, running } = controller;
  const evidence =
    renderEvidence ??
    (reviewEvidence && onShowEvidence
      ? (ids: string[], pointId: string) => (
          <div className="flex flex-wrap gap-1">
            {ids.map((id) => {
              const item = reviewEvidence.find((entry) => entry.id === id);
              return item ? (
                <Hint key={id} content={item.quote}>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 text-xs"
                    onClick={() => onShowEvidence({ ...item, pointId })}
                  >
                    p.{item.page}
                  </Button>
                </Hint>
              ) : null;
            })}
          </div>
        )
      : undefined);
  const agent = useReviewerAgentSelection();
  const [focusKey, setFocusKey] = useState("");
  const library = usePromptLibrary("reviewer");
  const [promptsExpanded, setPromptsExpanded] = useState(true);
  const [promptsPinned, setPromptsPinned] = useState(false);
  useEffect(() => {
    setPromptsExpanded(true);
  }, [workflow?.viewingStep]);
  const [replaceDialog, setReplaceDialog] = useState(false);
  const nano =
    workflow?.viewingStep === "summary" &&
    controller.conversations.length === 0;
  const [drawerMode, setDrawerMode] = useState<ChatDisplayMode>("mini");
  const assessmentOnly = workflow?.viewingStep === "assessment";
  const fullChat =
    !assessmentOnly && !nano && drawerMode === "full" && !!onChatModeChange;
  const drawerOpen = !nano && drawerMode !== "mini" && !fullChat;
  useLayoutEffect(
    () => onChatModeChange?.(nano || assessmentOnly ? "mini" : drawerMode),
    [nano, assessmentOnly, drawerMode, onChatModeChange],
  );
  const [drawerHeight, setDrawerHeight] = useState<number>();
  const [drawerInset, setDrawerInset] = useState(180);
  const preferenceKey = workflow
    ? `catalex-reviewer-drawer:${workflow.reviewId}`
    : null;
  useEffect(() => {
    if (!preferenceKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
      setDrawerMode(
        saved?.mode === "full"
          ? "full"
          : saved?.mode === "half"
            ? "half"
            : "mini",
      );
      setDrawerHeight(
        typeof saved?.height === "number" ? saved.height : undefined,
      );
    } catch {
      setDrawerMode("mini");
    }
  }, [preferenceKey]);
  const wasNano = useRef(false);
  useEffect(() => {
    if (nano || wasNano.current) {
      setDrawerMode("mini");
      if (preferenceKey) {
        const saved = { mode: "mini", height: drawerHeight };
        localStorage.setItem(preferenceKey, JSON.stringify(saved));
      }
    }
    wasNano.current = nano;
  }, [nano, preferenceKey, drawerHeight]);
  const saveDrawer = (mode: ChatDisplayMode, height = drawerHeight) => {
    if (nano) return;
    setDrawerMode(mode);
    setDrawerHeight(height);
    if (preferenceKey)
      localStorage.setItem(preferenceKey, JSON.stringify({ mode, height }));
  };
  const [transferPhase, setTransferPhase] =
    useState<ComposerTransferPhase>("idle");
  const [hidePanelComposer, setHidePanelComposer] = useState(false);
  const transferToken = useRef(0);
  const transferTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    setTransferPhase("idle");
    setHidePanelComposer(false);
    return () => {
      transferToken.current++;
      for (const timer of transferTimers.current) clearTimeout(timer);
      transferTimers.current = [];
    };
  }, [preferenceKey, nano]);
  const changeChatMode = (mode: ChatDisplayMode) => {
    if (nano || transferPhase !== "idle") return;
    if (!onChatModeChange || (mode === "full") === fullChat) {
      saveDrawer(mode);
      return;
    }
    const token = ++transferToken.current;
    for (const timer of transferTimers.current) clearTimeout(timer);
    transferTimers.current = [];
    const delay = (callback: () => void, milliseconds: number) => {
      transferTimers.current.push(setTimeout(callback, milliseconds));
    };
    runWorkspaceChatTransfer({
      toWorkspace: mode === "full",
      current: () => token === transferToken.current,
      delay,
      phase: setTransferPhase,
      hidePanel: setHidePanelComposer,
      commit: () => saveDrawer(mode),
      // The reviewer drawer is anchored inside its panel, so it needs no
      // floating-host geometry stabilization as the author drawer does.
      enterDrawer: () => {
        setTransferPhase("drawer_enter");
        delay(() => {
          if (token !== transferToken.current) return;
          setTransferPhase("idle");
          setHidePanelComposer(false);
        }, COMPOSER_TRANSFER_TARGET_ENTER_MS + 140);
      },
    });
  };
  const drawerTransferPhase =
    transferPhase === "drawer_exit" ||
    transferPhase === "drawer_enter_prep" ||
    transferPhase === "drawer_enter"
      ? transferPhase
      : "idle";
  const panelTransferPhase =
    transferPhase === "panel_exit" ||
    transferPhase === "panel_enter_prep" ||
    transferPhase === "panel_enter"
      ? transferPhase
      : "idle";
  const busy = !!running || controller.acting;
  const step = REVIEW_STEPS.find((item) => item.id === workflow?.viewingStep);
  const data = workflow?.steps.find((item) => item.id === workflow.viewingStep);
  const isTextStep = !!step && step.id !== "assessment" && step.id !== "review";
  const isSummary = step?.id === "summary";
  const summaryStarted = isSummary && workflow?.summary.phase !== "writing";
  const summaryDiscussion = isSummary;
  const showDrawer = !!workflow && !assessmentOnly;
  const resolved = !!point && isResolvedPoint(point);
  const proposal = point?.proposedBy === "assistant";
  const documentText = draft.dirty
    ? draft.text
    : resolved
      ? (point.finalText ?? draft.text)
      : proposal
        ? (point.proposedText ?? draft.text)
        : draft.text;
  const ask = (operation: "critique" | "discuss" | "suggest" | "split") => {
    if (operation !== "discuss") saveDrawer(fullChat ? "full" : "half");
    fail(controller, () => controller.startAgent(operation, agent.selection));
  };
  const discuss = () => {
    saveDrawer(fullChat ? "full" : "half");
    setFocusKey(crypto.randomUUID());
  };
  const resolvePoint = (
    resolution: Parameters<ReviewerWorkflowController["resolve"]>[0],
  ) => fail(controller, () => controller.resolve(resolution));
  const actions = (item: ReviewPoint) => (
    <div className="flex flex-wrap items-center gap-2 pt-2 pb-3">
      {isResolvedPoint(item) ? (
        <Badge variant="secondary">{REVIEW_STATUS_LABELS[item.status]}</Badge>
      ) : (
        <>
          {item.proposedText && (
            <Button
              size="xs"
              disabled={busy || draft.dirty}
              onClick={() => resolvePoint("accepted")}
            >
              <CheckIcon />
              Accept revision
            </Button>
          )}
          {item.proposedBy !== "assistant" && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || draft.dirty}
              onClick={() => resolvePoint("keptOriginal")}
            >
              Keep original
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            disabled={
              busy ||
              !agent.ready ||
              !submittedPointText(item) ||
              draft.text !== submittedPointText(item)
            }
            onClick={discuss}
          >
            Discuss
          </Button>
          {workflow?.viewingStep !== "summary" && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                resolvePoint(
                  item.proposedBy === "assistant" ? "skipped" : "discarded",
                )
              }
            >
              {item.proposedBy === "assistant" ? "Skip suggestion" : "Discard"}
            </Button>
          )}
        </>
      )}
    </div>
  );
  const exchanges = (workflow?.events ?? []).filter(
    (event) =>
      event.kind === "agentExchange" &&
      event.step === workflow?.viewingStep &&
      (event.detail as { conversationId?: string }).conversationId ===
        controller.activeConversation?.id,
  );
  const items: ControlledChatMessage[] = [];
  for (const event of exchanges) {
    const exchange = event.detail as {
      requestId: string;
      task: string;
      response: string;
      error: string | null;
      system: string;
      context: string;
      evidenceIds: string[];
      proposedText?: string | null;
      points?: string[];
      pointIds?: string[];
    };
    const exchangePoint = data?.points.find(
      (item) => item.id === event.pointId,
    );
    items.push({
      id: `task-${exchange.requestId}`,
      role: "human",
      text: exchange.task,
      after: (
        <details className="text-muted-foreground text-xs">
          <summary>Sent context</summary>
          <pre className="whitespace-pre-wrap">
            {exchange.system}
            {"\n\n"}
            {exchange.context}
          </pre>
        </details>
      ),
    });
    items.push({
      id: `stream-${exchange.requestId}`,
      role: "assistant",
      text: exchange.response,
      after: (
        <>
          {exchange.error && (
            <p className="text-destructive text-xs">Failed: {exchange.error}</p>
          )}
          {!!exchange.evidenceIds.length &&
            evidence?.(exchange.evidenceIds, event.pointId ?? "")}
          {exchange.proposedText && (
            <p className="whitespace-pre-wrap">{exchange.proposedText}</p>
          )}
          {exchange.points?.map((text, index) => (
            <p key={`${event.id}-${index}`} className="whitespace-pre-wrap">
              {text}
            </p>
          ))}
          {exchange.pointIds?.map((id) => {
            const item = data?.points.find((point) => point.id === id);
            return item && item.id === point?.id && !running ? (
              <div key={id}>{actions(item)}</div>
            ) : null;
          })}
          {exchangePoint &&
            exchangePoint.id === point?.id &&
            !exchange.error &&
            !running &&
            !isSummary &&
            event ===
              exchanges
                .filter((item) => item.pointId === event.pointId)
                .slice(-1)[0] &&
            actions(exchangePoint)}
        </>
      ),
    });
  }
  if (
    isTextStep &&
    point &&
    !exchanges.length &&
    controller.activeConversation?.id.startsWith("legacy-")
  ) {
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
        text:
          message.text +
          (index === lastAssistant && point.proposedText
            ? `\n\n**Suggested revision**\n\n${point.proposedText}`
            : ""),
        after: (
          <>
            {!!message.evidenceIds.length &&
              evidence?.(message.evidenceIds, point.id)}
            {!isSummary &&
              index === point.discussion.length - 1 &&
              actions(point)}
          </>
        ),
      });
    }
    if (lastAssistant < 0 && (point.aiResponse || point.proposedText))
      items.push({
        id: `proposal-${point.id}`,
        role: "assistant",
        text: [point.aiResponse, point.proposedText]
          .filter(Boolean)
          .join("\n\n"),
        after: isSummary ? undefined : actions(point),
      });
    if (!isSummary && !point.discussion.length && submitted && items.length > 1)
      items[items.length - 1].after = actions(point);
    const remaining = point.evidenceIds.filter(
      (id) =>
        !point.discussion.some((message) => message.evidenceIds.includes(id)),
    );
    if (remaining.length)
      items[items.length - 1].after = (
        <>
          {items[items.length - 1].after}
          {evidence?.(remaining, point.id)}
        </>
      );
  }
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
      after: (
        <details className="text-muted-foreground text-xs">
          <summary>Sent context</summary>
          <pre className="whitespace-pre-wrap">
            {running.system}
            {"\n\n"}
            {running.context}
          </pre>
        </details>
      ),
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
    });
  const needsRetry =
    !!point &&
    exchanges[exchanges.length - 1]?.pointId === point.id &&
    !!(
      exchanges[exchanges.length - 1]?.detail as { error?: string } | undefined
    )?.error;
  const stageIndex = REVIEW_STEPS.findIndex(
    (item) => item.id === workflow?.viewingStep,
  );
  const isCurrentStage = workflow?.viewingStep === workflow?.currentStep;
  const canSkip =
    isCurrentStage &&
    isTextStep &&
    !isSummary &&
    !data?.points.length &&
    !draft.text.trim();
  const canAdvance =
    !!workflow &&
    (isSummary
      ? summaryStarted &&
        !needsRetry &&
        (!point?.proposedText || resolved) &&
        !!documentText.trim()
      : isTextStep
        ? !!data?.points.length &&
          data.points.every(isResolvedPoint) &&
          !draft.dirty
        : workflow.viewingStep === "assessment" &&
          workflow.dimensions.every((dimension) =>
            controller.scores.some(
              (score) =>
                score.dimensionId === dimension.id && score.value !== null,
            ),
          ));
  const assessmentIndex = assessmentOnly
    ? (workflow?.dimensions.findIndex(
        (dimension) => dimension.id === controller.assessmentSection,
      ) ?? -1)
    : -1;
  const nextDimension =
    assessmentIndex >= 0
      ? workflow?.dimensions[assessmentIndex + 1]
      : undefined;
  const canAdvanceAssessment =
    assessmentIndex >= 0 &&
    (nextDimension
      ? controller.scores.some(
          (score) =>
            score.dimensionId === controller.assessmentSection &&
            score.value !== null,
        )
      : canAdvance);
  const previousStage = () =>
    assessmentOnly && assessmentIndex >= 0
      ? controller.selectAssessmentSection(
          workflow!.dimensions[assessmentIndex - 1]?.id ?? "scales",
        )
      : controller.navigate(REVIEW_STEPS[stageIndex - 1].id);
  const nextStage = async () => {
    if (!workflow) return;
    if (assessmentOnly && nextDimension)
      return controller.selectAssessmentSection(nextDimension.id);
    if (isSummary) {
      if (!resolved || draft.dirty) await controller.resolve("keptOriginal");
      await controller.completeSummary();
      return;
    }
    if (!isCurrentStage)
      return controller.navigate(REVIEW_STEPS[stageIndex + 1].id);
    await controller.advance();
  };
  const prompts = library
    .filter(
      (prompt) => prompt.enabled && step && prompt.stages?.includes(step.id),
    )
    .filter((prompt) => prompt.action !== "retry" || needsRetry)
    .map((prompt) =>
      prompt.action === "check-summary" && summaryDiscussion && needsRetry
        ? { ...prompt, title: "Retry check" }
        : prompt,
    );
  const promptUnavailable = (prompt: LibraryPrompt): string | undefined => {
    if (busy) return "Wait for the current action";
    if (!agent.ready) return "Choose an available assistant";
    if (prompt.action === "suggest") return undefined;
    if (prompt.action === "retry")
      return needsRetry ? undefined : "No response to retry";
    if (!draft.text.trim())
      return isSummary ? "Write your summary first" : "Write a point first";
    if (prompt.action === "check-summary") return undefined;
    if (resolved || proposal) return "Edit this point first";
    return undefined;
  };
  const sendPrompt = (prompt: LibraryPrompt) => {
    if (promptUnavailable(prompt)) return;
    if (!nano && !promptsPinned) setPromptsExpanded(false);
    if (
      prompt.action === "retry" ||
      (prompt.action === "check-summary" && summaryDiscussion && needsRetry)
    ) {
      saveDrawer(fullChat ? "full" : "half");
      fail(controller, () => controller.retryResponse(agent.selection));
    } else if (
      prompt.action === "check-summary" ||
      prompt.action === "feedback"
    )
      ask("critique");
    else if (prompt.action === "split") ask("split");
    else if (prompt.action === "suggest") ask("suggest");
  };
  const header = (
    <>
      <ListIcon
        className="mr-2 size-3.5 shrink-0 text-[#277DA1]"
        aria-hidden="true"
      />
      <span
        className={cn(WORKSPACE_TITLE_CLASS_NAME, "min-w-0 flex-1")}
        data-review-stage-title
      >
        {step?.id === "review" && controller.outputKind === "trace"
          ? "Deliberation trace"
          : (step?.label ?? "Review")}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        {canSkip && (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => fail(controller, controller.skip)}
          >
            Skip
          </Button>
        )}
        <Hint
          content={
            assessmentOnly && assessmentIndex >= 0
              ? `Previous: ${workflow!.dimensions[assessmentIndex - 1]?.label ?? "Set scales"}`
              : stageIndex > 0
                ? `Previous: ${REVIEW_STEPS[stageIndex - 1].label}`
                : "Previous stage"
          }
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Previous stage"
            disabled={busy || stageIndex <= 0}
            onClick={() => fail(controller, previousStage)}
          >
            <ChevronLeftIcon className="size-3.5" />
          </Button>
        </Hint>
        <Hint
          content={
            assessmentOnly && nextDimension
              ? `Next: ${nextDimension.label}`
              : stageIndex >= 0 && stageIndex < REVIEW_STEPS.length - 1
                ? `Next: ${REVIEW_STEPS[stageIndex + 1].label}`
                : "Next stage"
          }
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Next stage"
            disabled={
              busy ||
              stageIndex < 0 ||
              stageIndex >= REVIEW_STEPS.length - 1 ||
              (assessmentOnly
                ? !canAdvanceAssessment
                : isCurrentStage && !canAdvance)
            }
            onClick={() => fail(controller, nextStage)}
          >
            <ChevronRightIcon className="size-3.5" />
          </Button>
        </Hint>
      </div>
    </>
  );
  const documentTitle =
    step?.id === "review" && controller.outputKind === "trace"
      ? "Deliberation trace"
      : (step?.label ?? "Review");
  const hasEditorToolbar =
    isTextStep ||
    step?.id === "assessment" ||
    (step?.id === "review" && !!controller.outputs);
  const displayControl = nano ? undefined : (
    <ChatDisplayControl
      mode={fullChat ? "full" : drawerOpen ? "half" : "mini"}
      modes={onChatModeChange ? undefined : ["mini", "half"]}
      onChange={changeChatMode}
    />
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
  const chatController: ChatDrawerController | undefined = workflow
    ? {
        contentKey:
          controller.activeConversation?.id ??
          `${workflow.reviewId}:${draft.step}`,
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
            <ChatMiniBar
              controller={sessions}
              title={controller.activeConversation?.title ?? "New chat"}
              onNew={sessions.onNew}
              presentationKey={JSON.stringify([
                controller.activeConversation?.id,
                promptsPinned,
                promptsExpanded,
              ])}
            >
              {running && (
                <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-primary" />
              )}
              <div className="relative h-full min-w-0 flex-1">
                <PromptSuggestions
                  compact
                  compactExpanded={promptsPinned || promptsExpanded}
                  controller={{
                    prompts,
                    folded: !promptsPinned && !promptsExpanded,
                    pinned: promptsPinned,
                    setExpanded: setPromptsExpanded,
                    setPinned: setPromptsPinned,
                    unavailable: promptUnavailable,
                    send: sendPrompt,
                  }}
                />
              </div>
            </ChatMiniBar>
          ),
        messages: (
          <ChatMessages
            reservePromptSpace={!fullChat && !promptsPinned && !promptsExpanded}
            items={items}
            sessionKey={
              controller.activeConversation?.id ??
              `${workflow.reviewId}:${draft.step}`
            }
            footer={
              <>
                {running && !controller.stream && (
                  <div
                    role="status"
                    className="flex items-center gap-2 py-2 text-muted-foreground text-sm"
                  >
                    <LoaderCircleIcon className="size-3.5 animate-spin" />
                    Reading and discussing…
                  </div>
                )}
                {controller.splitPoints && (
                  <div className="space-y-3 py-3">
                    <p className="font-medium text-sm">Review the split</p>
                    <ol className="list-decimal space-y-2 pl-5 text-sm">
                      {controller.splitPoints.map((text, index) => (
                        <li key={`${index}-${text}`}>{text}</li>
                      ))}
                    </ol>
                    <div className="flex gap-2">
                      <Button
                        size="xs"
                        onClick={() =>
                          fail(controller, controller.useSplitPoints)
                        }
                      >
                        Use these points
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={controller.dismissSplit}
                      >
                        Keep as one
                      </Button>
                    </div>
                  </div>
                )}
              </>
            }
          />
        ),
        composer: ({ open }) =>
          nano ? (
            <div data-chat-nano className="flex min-w-0 items-center gap-2 p-2">
              <div className="relative h-[30px] min-w-0 flex-1">
                <PromptSuggestions
                  compact
                  compactExpanded
                  collapsible={false}
                  controller={{
                    prompts,
                    folded: false,
                    pinned: false,
                    setExpanded: setPromptsExpanded,
                    setPinned: setPromptsPinned,
                    unavailable: promptUnavailable,
                    send: sendPrompt,
                  }}
                />
              </div>
              <ChatModelPicker {...agent.picker} className="shrink-0" />
            </div>
          ) : (
            <ChatComposer
              controller={{
                promptBar:
                  open && prompts.length ? (
                    <ChatPromptShelf
                      expanded={promptsPinned || promptsExpanded}
                      full={fullChat}
                    >
                      <PromptSuggestions
                        foldedPlacement={fullChat ? undefined : "half"}
                        compactExpanded={promptsPinned || promptsExpanded}
                        controller={{
                          prompts,
                          folded: !promptsPinned && !promptsExpanded,
                          pinned: promptsPinned,
                          setExpanded: setPromptsExpanded,
                          setPinned: setPromptsPinned,
                          unavailable: promptUnavailable,
                          send: sendPrompt,
                        }}
                      />
                    </ChatPromptShelf>
                  ) : undefined,
                value: controller.discussionText,
                onChange: controller.setDiscussionText,
                onSubmit: () => ask("discuss"),
                onStop: () => fail(controller, controller.cancel),
                onBlur: () => fail(controller, controller.flush),
                label: "Review message",
                mini: !open,
                inputDisabled: !isTextStep || !point,
                placeholder: isTextStep
                  ? !point ||
                    (!isSummary && draft.text !== submittedPointText(point))
                    ? isSummary
                      ? "Check your summary first…"
                      : "Get feedback on your draft first…"
                    : "Discuss this point…"
                  : "Select a point to discuss…",
                busy: !!running,
                disabled:
                  busy ||
                  !agent.ready ||
                  !isTextStep ||
                  !point ||
                  !submittedPointText(point) ||
                  (!isSummary &&
                    (draft.text !== submittedPointText(point) ||
                      resolved ||
                      draft.dirty)),
                focusKey,
                controls: <ChatModelPicker {...agent.picker} />,
                notice: !agent.ready ? (
                  <div className="mb-2 text-muted-foreground text-xs">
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
      }
    : undefined;
  const editorContent = (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{
        paddingBottom:
          isTextStep || step?.id === "review" || fullChat || !showDrawer
            ? 0
            : drawerInset,
      }}
    >
      {!workflow ? (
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
      ) : isTextStep ? (
        <MarkdownEditor
          key={controller.documentKey}
          workspace
          ariaLabel="Review point"
          placeholder={step?.prompt}
          value={documentText}
          onChange={controller.setPointText}
          disabled={busy}
          overlayInset={showDrawer && !fullChat ? drawerInset : 0}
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
      ) : workflow.viewingStep === "assessment" ? (
        <ReviewerAssessment controller={controller} />
      ) : (
        <ReviewerOutputs
          controller={controller}
          overlayInset={showDrawer && !fullChat ? drawerInset : 0}
          onRegenerate={() =>
            workflow.outputs?.edited || controller.outputDirty
              ? setReplaceDialog(true)
              : fail(controller, () => controller.generate())
          }
        />
      )}
    </div>
  );
  return (
    <>
      <div
        className="flex h-full min-h-0 flex-col"
        data-review-step={workflow?.viewingStep}
        data-reviewer-editor-workspace="true"
        data-reviewer-chat-mode={nano ? "nano" : drawerMode}
      >
        {headerHost === undefined ? (
          hasEditorToolbar ? (
            <div className="flex h-12 shrink-0 items-center px-2">{header}</div>
          ) : (
            <WorkspacePanelHeader actionsLabel="Review">
              {header}
            </WorkspacePanelHeader>
          )
        ) : headerHost ? (
          createPortal(
            hasEditorToolbar || fullChat ? (
              header
            ) : (
              <WorkspacePanelHeader
                actionsLabel="Review"
                className="h-full w-full border-b-0 bg-transparent px-0"
              >
                {header}
              </WorkspacePanelHeader>
            ),
            headerHost,
          )
        ) : null}
        {fullChat && !hasEditorToolbar && (
          <WorkspacePanelHeader actionsLabel="Review">
            {documentTitle}
          </WorkspacePanelHeader>
        )}
        {error && (
          <div
            role="alert"
            className="flex shrink-0 items-start gap-2 border-b p-3 text-destructive text-xs"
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
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {editorContent}
          {fullChat &&
            fullChatHost &&
            chatController &&
            createPortal(
              <ChatWorkspacePaneSurface
                embedded
                composerTransferPhase={panelTransferPhase}
                forceHideComposer={hidePanelComposer}
                header={null}
                messages={chatController.messages}
                composer={chatController.composer({
                  open: true,
                  showMessages: true,
                  sessionsInHeader: false,
                })}
                displayControl={displayControl}
              />,
              fullChatHost,
            )}
          {showDrawer && workflow && !fullChat && (
            <AgentChatDrawer
              nano={nano}
              composerTransferPhase={drawerTransferPhase}
              open={drawerOpen}
              onOpenChange={(open) => saveDrawer(open ? "half" : "mini")}
              preferredHeight={drawerHeight}
              onHeightChange={(height) => saveDrawer(drawerMode, height)}
              onOccupiedHeightChange={setDrawerInset}
              displayControl={displayControl}
              controller={chatController!}
            />
          )}
        </div>
      </div>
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
}: {
  controller: ReviewerWorkflowController;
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
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-review-assessment>
      <WorkspacePanelHeader
        actionsLabel="Assessment"
        overflowContent={
          <DropdownMenuItem
            onSelect={() =>
              fail(controller, () =>
                controller.selectAssessmentSection("scales"),
              )
            }
          >
            <Settings2Icon className="size-4" />
            Configure assessment
          </DropdownMenuItem>
        }
      >
        <span className={WORKSPACE_TITLE_CLASS_NAME}>
          {setup
            ? "Set scales"
            : workflow.dimensions.find(
                (item) => item.id === controller.assessmentSection,
              )?.label}
        </span>
      </WorkspacePanelHeader>
      {!setup && (
        <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto px-5 py-6">
          <div className="mx-auto h-full max-w-3xl">
            {workflow.dimensions
              .filter((item) => item.id === controller.assessmentSection)
              .map((dimension) => {
                const score = controller.scores.find(
                  (item) => item.dimensionId === dimension.id,
                );
                const values = Array.from(
                  { length: dimension.max - dimension.min + 1 },
                  (_, index) => index + dimension.min,
                );
                const selectScore = (value: string) =>
                  controller.setScores([
                    ...controller.scores.filter(
                      (item) => item.dimensionId !== dimension.id,
                    ),
                    {
                      dimensionId: dimension.id,
                      value: value === "clear" ? null : Number(value),
                      rationale: score?.rationale ?? "",
                    },
                  ]);
                return (
                  <section
                    key={dimension.id}
                    className="flex h-full min-h-[360px] flex-col gap-4"
                    aria-label={dimension.label}
                  >
                    <div className="space-y-1">
                      <h3 className="font-semibold text-base">
                        {dimension.label}
                      </h3>
                      <p className="text-muted-foreground text-sm">
                        {dimension.description ||
                          `Score: ${dimension.min}–${dimension.max}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {values.length <= 11 ? (
                        <div
                          role="group"
                          aria-label={`${dimension.label} score`}
                          className="flex min-w-0 flex-wrap overflow-hidden rounded-md border"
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
                          value={
                            score?.value != null ? String(score.value) : ""
                          }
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
                    <div className="flex min-h-0 flex-1 flex-col gap-2">
                      <p className="font-medium text-sm">Rationale</p>
                      <div className="min-h-[220px] flex-1 overflow-hidden rounded-lg border">
                        <MarkdownEditor
                          workspace
                          ariaLabel={`${dimension.label} rationale`}
                          placeholder="Your rationale…"
                          value={score?.rationale ?? ""}
                          onChange={(rationale) =>
                            controller.setScores([
                              ...controller.scores.filter(
                                (item) => item.dimensionId !== dimension.id,
                              ),
                              {
                                dimensionId: dimension.id,
                                value: score?.value ?? null,
                                rationale,
                              },
                            ])
                          }
                          onBlur={() => fail(controller, controller.flush)}
                          onSave={() => fail(controller, controller.flush)}
                        />
                      </div>
                    </div>
                  </section>
                );
              })}
          </div>
        </div>
      )}
      {setup && (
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
      )}
    </div>
  );
}

function ReviewerOutputs({
  controller,
  onRegenerate,
  overlayInset,
}: {
  controller: ReviewerWorkflowController;
  onRegenerate: () => void;
  overlayInset: number;
}) {
  const kind = controller.outputKind;
  const output = controller.outputs;
  const stale = controller.workflow?.outputs?.stale;
  if (!output)
    return (
      <div className="space-y-4">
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
        workspace
        overlayInset={overlayInset}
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
