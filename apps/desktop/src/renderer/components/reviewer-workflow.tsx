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
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  CheckIcon,
  ChevronRightIcon,
  ChevronLeftIcon,
  ChevronDownIcon,
  ListIcon,
  DownloadIcon,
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
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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

export function ReviewerWorkflowNavigation({
  controller,
}: {
  controller: ReviewerWorkflowController;
}) {
  const { workflow, point, running } = controller;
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
        const hasChildren =
          step.id === "summary" ||
          (multiStep(step.id) && data.points.length > 0);
        const isExpanded = expanded[step.id] ?? selected;
        const disabled = index > current || busy;
        const started = workflow.summary.phase !== "writing";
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
                  ) : index < current &&
                    (resolved || step.id === "assessment") ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <span className="text-[11px] tabular-nums">
                      {index + 1}
                    </span>
                  )}
                </SidebarRowIcon>
                <span className="min-w-0 flex-1 truncate">{step.label}</span>
                {(step.id === "summary" || data.points.length > 0) && (
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {step.id === "summary"
                      ? resolved
                        ? "2/2"
                        : started
                          ? "1/2"
                          : "0/2"
                      : `${data.points.filter(isResolvedPoint).length}/${data.points.length}`}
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
                {step.id === "summary"
                  ? (
                      [
                        { id: "writing", label: "Writing" },
                        { id: "discussion", label: "Discussion & refinement" },
                      ] as const
                    ).map((view, viewIndex) => (
                      <SidebarRow
                        key={view.id}
                        depth={1}
                        aria-label={view.label}
                        className={cn(
                          "py-1.5 text-xs",
                          selected &&
                            controller.summaryView === view.id &&
                            "bg-sidebar-accent/50",
                        )}
                        aria-current={
                          selected && controller.summaryView === view.id
                            ? "true"
                            : undefined
                        }
                        disabled={
                          disabled || (view.id === "discussion" && !started)
                        }
                        onClick={() =>
                          fail(controller, () =>
                            controller.navigateSummary(view.id),
                          )
                        }
                      >
                        <SidebarRowIcon>
                          {(view.id === "writing" ? started : resolved) ? (
                            <CheckIcon className="size-3" />
                          ) : (
                            <span className="text-[10px]">{viewIndex + 1}</span>
                          )}
                        </SidebarRowIcon>
                        <span className="min-w-0 truncate">{view.label}</span>
                      </SidebarRow>
                    ))
                  : data.points.map((item, pointIndex) => (
                      <SidebarRow
                        key={item.id}
                        depth={1}
                        aria-label={
                          item.originalText ||
                          item.proposedText ||
                          `Point ${pointIndex + 1}`
                        }
                        className={cn(
                          "py-1.5 text-xs",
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
                            <span className="text-[10px]">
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
  evidence: renderEvidence,
  reviewEvidence,
  onShowEvidence,
  headerHost,
}: {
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState<number>();
  const [drawerInset, setDrawerInset] = useState(180);
  const preferenceKey = workflow
    ? `catalex-reviewer-drawer:${workflow.reviewId}`
    : null;
  useEffect(() => {
    if (!preferenceKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
      setDrawerOpen(saved?.mode === "half");
      setDrawerHeight(
        typeof saved?.height === "number" ? saved.height : undefined,
      );
    } catch {
      setDrawerOpen(false);
    }
  }, [preferenceKey]);
  const saveDrawer = (open: boolean, height = drawerHeight) => {
    setDrawerOpen(open);
    setDrawerHeight(height);
    if (preferenceKey)
      localStorage.setItem(
        preferenceKey,
        JSON.stringify({ mode: open ? "half" : "mini", height }),
      );
  };
  const busy = !!running || controller.acting;
  const step = REVIEW_STEPS.find((item) => item.id === workflow?.viewingStep);
  const data = workflow?.steps.find((item) => item.id === workflow.viewingStep);
  const isTextStep = !!step && step.id !== "assessment" && step.id !== "review";
  const isSummary = step?.id === "summary";
  const summaryStarted = isSummary && workflow?.summary.phase !== "writing";
  const summaryDiscussion =
    isSummary && controller.summaryView === "discussion";
  const showDrawer = !!workflow;
  const resolved = !!point && isResolvedPoint(point);
  const proposal = point?.proposedBy === "assistant";
  const documentText = resolved
    ? (point.finalText ?? draft.text)
    : proposal
      ? (point.proposedText ?? draft.text)
      : draft.text;
  const ask = (operation: "critique" | "discuss" | "suggest" | "split") => {
    if (operation !== "discuss") saveDrawer(true);
    fail(controller, () => controller.startAgent(operation, agent.selection));
  };
  const discuss = () => {
    saveDrawer(true);
    setFocusKey(crypto.randomUUID());
  };
  const resolvePoint = (
    resolution: Parameters<ReviewerWorkflowController["resolve"]>[0],
  ) => fail(controller, () => controller.resolve(resolution));
  const editPoint = () => {
    if (resolved || proposal) fail(controller, controller.reopenPoint);
    else
      document
        .querySelector<HTMLElement>('[aria-label="Review point"]')
        ?.focus();
  };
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
      event.kind === "agentExchange" && event.step === workflow?.viewingStep,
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
  if (isTextStep && point && !exchanges.length) {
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
    !resolved &&
    !!submittedPointText(point) &&
    (point.discussion[point.discussion.length - 1]?.role === "human" ||
      (!isSummary && !point.aiResponse));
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
              (score) => score.dimensionId === dimension.id,
            ),
          ));
  const nextStage = async () => {
    if (!workflow) return;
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
    if (prompt.action === "check-summary")
      return summaryDiscussion && !needsRetry
        ? "Summary already checked"
        : undefined;
    if (resolved || proposal) return "Edit this point first";
    return undefined;
  };
  const sendPrompt = (prompt: LibraryPrompt) => {
    if (promptUnavailable(prompt)) return;
    if (!promptsPinned) setPromptsExpanded(false);
    if (
      prompt.action === "retry" ||
      (prompt.action === "check-summary" && summaryDiscussion && needsRetry)
    ) {
      saveDrawer(true);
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
        {step?.label ?? "Review"}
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
            stageIndex > 0
              ? `Previous: ${REVIEW_STEPS[stageIndex - 1].label}`
              : "Previous stage"
          }
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Previous stage"
            disabled={busy || stageIndex <= 0}
            onClick={() =>
              fail(controller, () =>
                controller.navigate(REVIEW_STEPS[stageIndex - 1].id),
              )
            }
          >
            <ChevronLeftIcon className="size-3.5" />
          </Button>
        </Hint>
        <Hint
          content={
            stageIndex >= 0 && stageIndex < REVIEW_STEPS.length - 1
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
              (isCurrentStage && !canAdvance)
            }
            onClick={() => fail(controller, nextStage)}
          >
            <ChevronRightIcon className="size-3.5" />
          </Button>
        </Hint>
      </div>
    </>
  );
  const documentTitle = step?.label ?? "Review";
  const hasEditorToolbar =
    isTextStep || (step?.id === "review" && !!controller.outputs);
  return (
    <>
      <div
        className="flex h-full min-h-0 flex-col"
        data-review-step={workflow?.viewingStep}
        data-reviewer-editor-workspace="true"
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
            hasEditorToolbar ? (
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
          <div
            className="flex h-full min-h-0 flex-col"
            style={{ paddingBottom: isSummary ? 0 : drawerInset }}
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
              <>
                {!isSummary && (
                  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                    {workflow && multiStep(workflow.viewingStep) && (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label="New point"
                        disabled={busy}
                        onClick={() => fail(controller, controller.newPoint)}
                      >
                        <PlusIcon />
                      </Button>
                    )}
                    {!resolved &&
                      !proposal &&
                      !point?.aiResponse &&
                      !point?.proposedText && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy || !draft.text.trim()}
                          onClick={() => resolvePoint("keptOriginal")}
                        >
                          Keep original
                        </Button>
                      )}
                    {point && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={editPoint}
                      >
                        Edit point
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy || !draft.dirty}
                      onClick={() => fail(controller, controller.flush)}
                    >
                      Save changes
                    </Button>
                  </div>
                )}
                <MarkdownEditor
                  key={controller.documentKey}
                  workspace
                  ariaLabel="Review point"
                  placeholder={step?.prompt}
                  value={documentText}
                  onChange={controller.setPointText}
                  disabled={busy || (!isSummary && (resolved || proposal))}
                  overlayInset={isSummary && showDrawer ? drawerInset : 0}
                  review={
                    summaryDiscussion && point?.proposedText && !resolved
                      ? {
                          id: `${point.id}:${point.revision}`,
                          filename: "summary.md",
                          original: point.originalText,
                          proposed: point.proposedText,
                          disabled: busy,
                          onAccept: () => resolvePoint("accepted"),
                          onReject: () => resolvePoint("keptOriginal"),
                        }
                      : undefined
                  }
                  onSave={() => fail(controller, controller.flush)}
                  onBlur={() => fail(controller, controller.flush)}
                />
              </>
            ) : workflow.viewingStep === "assessment" ? (
              <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
                <ReviewerAssessment controller={controller} />
              </div>
            ) : (
              <ReviewerOutputs
                controller={controller}
                onRegenerate={() =>
                  workflow.outputs?.edited || controller.outputDirty
                    ? setReplaceDialog(true)
                    : fail(controller, () => controller.generate())
                }
              />
            )}
          </div>
          {showDrawer && workflow && (
            <AgentChatDrawer
              open={drawerOpen}
              onOpenChange={(open) => saveDrawer(open)}
              preferredHeight={drawerHeight}
              onHeightChange={(height) => saveDrawer(drawerOpen, height)}
              onOccupiedHeightChange={setDrawerInset}
              displayControl={
                <ChatDisplayControl
                  mode={drawerOpen ? "half" : "mini"}
                  modes={["mini", "half"]}
                  onChange={(mode) => saveDrawer(mode === "half")}
                />
              }
              controller={{
                contentKey: `${workflow.reviewId}:${draft.pointId ?? draft.step}`,
                header: ({ open }) =>
                  open ? (
                    <div className="truncate border-b px-3 pb-2 text-muted-foreground text-xs">
                      {documentTitle} · Discussion
                    </div>
                  ) : null,
                messages: (
                  <ChatMessages
                    items={items}
                    sessionKey={`${workflow.reviewId}:${draft.step}`}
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
                            <p className="font-medium text-sm">
                              Review the split
                            </p>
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
                composer: ({ open }) => (
                  <ChatComposer
                    controller={{
                      promptBar: prompts.length ? (
                        <div
                          className={cn("relative mb-2", !open && "h-[30px]")}
                        >
                          <PromptSuggestions
                            compact={!open}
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
                          (!isSummary &&
                            draft.text !== submittedPointText(point))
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
              }}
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
  const [dimensions, setDimensions] = useState<ReviewDimension[] | null>(null);
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-muted-foreground text-sm">
          Your assessment and confidence.
        </p>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Configure assessment"
          onClick={() => setDimensions(structuredClone(workflow.dimensions))}
        >
          <Settings2Icon className="size-3.5" />
        </Button>
      </div>
      {workflow.dimensions.map((dimension) => {
        const score = controller.scores.find(
          (score) => score.dimensionId === dimension.id,
        );
        return (
          <div key={dimension.id} className="space-y-2">
            <div className="flex items-center gap-3">
              <label
                htmlFor={`score-${dimension.id}`}
                className="flex-1 font-medium text-sm"
              >
                {dimension.label}
              </label>
              <Select
                value={score ? String(score.value) : ""}
                onValueChange={(value) =>
                  controller.setScores(
                    value === "clear"
                      ? controller.scores.filter(
                          (item) => item.dimensionId !== dimension.id,
                        )
                      : [
                          ...controller.scores.filter(
                            (item) => item.dimensionId !== dimension.id,
                          ),
                          {
                            dimensionId: dimension.id,
                            value: Number(value),
                            rationale: score?.rationale ?? "",
                          },
                        ],
                  )
                }
              >
                <SelectTrigger
                  id={`score-${dimension.id}`}
                  aria-label={`${dimension.label} score`}
                  className="h-8 w-28"
                >
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {score && <SelectItem value="clear">Clear score</SelectItem>}
                  {Array.from(
                    { length: dimension.max - dimension.min + 1 },
                    (_, index) => index + dimension.min,
                  ).map((value) => (
                    <SelectItem key={value} value={String(value)}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {dimension.description && (
              <p className="text-muted-foreground text-xs">
                {dimension.description}
              </p>
            )}
            <Textarea
              aria-label={`${dimension.label} rationale`}
              placeholder="Your rationale…"
              disabled={!score}
              value={score?.rationale ?? ""}
              onChange={(event) =>
                controller.setScores(
                  controller.scores.map((item) =>
                    item.dimensionId === dimension.id
                      ? { ...item, rationale: event.target.value }
                      : item,
                  ),
                )
              }
              onBlur={() => fail(controller, controller.flush)}
            />
          </div>
        );
      })}
      {!workflow.dimensions.every((dimension) =>
        controller.scores.some((score) => score.dimensionId === dimension.id),
      ) && (
        <p className="text-muted-foreground text-xs">
          Choose a score for each dimension to continue.
        </p>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => fail(controller, controller.flush)}
      >
        Save assessment
      </Button>
      <Dialog
        open={!!dimensions}
        onOpenChange={(open) => {
          if (!open) setDimensions(null);
        }}
      >
        <DialogContent size="wide">
          <DialogHeader>
            <DialogTitle>Assessment dimensions</DialogTitle>
            <DialogDescription>
              Choose the dimensions and score ranges for your review.
            </DialogDescription>
          </DialogHeader>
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
          <DialogFooter>
            <Button variant="outline" onClick={() => setDimensions(null)}>
              Cancel
            </Button>
            <Button
              onClick={() =>
                fail(controller, async () => {
                  await controller.configure(dimensions!);
                  setDimensions(null);
                })
              }
            >
              Save dimensions
            </Button>
          </DialogFooter>
          {controller.error && (
            <p role="alert" className="text-destructive text-xs">
              {controller.error}
            </p>
          )}
        </DialogContent>
      </Dialog>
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
  const [kind, setKind] = useState<"review" | "trace">("review");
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
        <p
          role="status"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
        >
          Your decisions changed. Regenerate to include them before exporting.
        </p>
      )}
      <Tabs
        value={kind}
        onValueChange={(value) => setKind(value as "review" | "trace")}
      >
        <TabsList className="w-full">
          <TabsTrigger value="review" className="flex-1">
            Review
          </TabsTrigger>
          <TabsTrigger value="trace" className="flex-1">
            Deliberation trace
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <MarkdownEditor
        key={kind}
        workspace
        ariaLabel={
          kind === "review" ? "Review output" : "Deliberation trace output"
        }
        value={output[kind]}
        onChange={(text) => controller.setOutputs({ ...output, [kind]: text })}
        onBlur={() => fail(controller, controller.flush)}
        onSave={() => fail(controller, controller.flush)}
      />
      <div className="flex shrink-0 flex-wrap gap-2 border-t p-2">
        <Button
          size="sm"
          disabled={stale || controller.saving || controller.acting}
          onClick={() => fail(controller, () => controller.exportOutput(kind))}
        >
          <DownloadIcon className="size-3.5" />
          Export {kind === "review" ? "review" : "trace"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => fail(controller, controller.flush)}
        >
          Save changes
        </Button>
        <Button size="sm" variant="ghost" onClick={onRegenerate}>
          Regenerate
        </Button>
      </div>
    </div>
  );
}
