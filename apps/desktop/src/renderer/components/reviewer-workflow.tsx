import { useReviewerAgentSelection } from "@/hooks/use-reviewer-agent-selection";
import { ChatComposer } from "@/components/agent-chat/chat-composer";
import { ChatModelPicker } from "@/components/agent-chat/chat-model-picker";
import {
  ChatMessages,
  type ControlledChatMessage,
} from "@/components/agent-chat/chat-messages";
import { ChatWorkspacePane } from "@/components/agent-chat/chat-workspace-pane";
import { useEffect, useState, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronRightIcon,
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
import { WorkspacePanelHeader } from "@/components/workspace/workspace-panel";
import {
  SidebarRow,
  SidebarRowIcon,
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
  return (
    <nav aria-label="Review steps" className="min-h-0">
      {REVIEW_STEPS.map((step, index) => {
        const selected = workflow.viewingStep === step.id;
        const data = workflow.steps.find((item) => item.id === step.id)!;
        const resolved =
          data.skipped ||
          (data.points.length > 0 && data.points.every(isResolvedPoint));
        return (
          <div key={step.id}>
            <SidebarRow
              aria-current={selected ? "step" : undefined}
              disabled={index > current || !!running || controller.acting}
              className={cn(
                selected && "bg-sidebar-accent text-sidebar-accent-foreground",
              )}
              onClick={() =>
                fail(controller, () => controller.navigate(step.id))
              }
            >
              <SidebarRowIcon>
                {index < current && (resolved || step.id === "assessment") ? (
                  <CheckIcon className="size-3.5" />
                ) : (
                  <span className="text-[11px] tabular-nums">{index + 1}</span>
                )}
              </SidebarRowIcon>
              <span className="min-w-0 flex-1 truncate">{step.label}</span>
              {data.points.length > 0 && (
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {data.points.filter(isResolvedPoint).length}/
                  {data.points.length}
                </span>
              )}
            </SidebarRow>
            {selected &&
              multiStep(step.id) &&
              data.points.map((item, index) => (
                <SidebarRow
                  key={item.id}
                  depth={1}
                  disabled={!!running || controller.acting}
                  aria-current={point?.id === item.id ? "true" : undefined}
                  className={cn(
                    "text-xs",
                    point?.id === item.id && "bg-sidebar-accent/50",
                  )}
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
                      <span className="text-[10px]">{index + 1}</span>
                    )}
                  </SidebarRowIcon>
                  <span className="truncate">
                    {item.originalText ||
                      item.proposedText ||
                      `Point ${index + 1}`}
                  </span>
                </SidebarRow>
              ))}
          </div>
        );
      })}
    </nav>
  );
}

export function ReviewerWorkflowPanel({
  controller,
  evidence,
}: {
  controller: ReviewerWorkflowController;
  evidence?: (ids: string[], pointId: string) => ReactNode;
}) {
  const { workflow, point, draft, error, running } = controller;
  const agent = useReviewerAgentSelection();
  const [editing, setEditing] = useState(false);
  const [discussing, setDiscussing] = useState(false);
  const [focusKey, setFocusKey] = useState("");
  const [replaceDialog, setReplaceDialog] = useState(false);
  useEffect(() => {
    setEditing(false);
    setDiscussing(false);
  }, [draft.pointId]);
  const busy = !!running || controller.acting;
  const step = REVIEW_STEPS.find((s) => s.id === workflow?.viewingStep);
  const data = workflow?.steps.find((s) => s.id === workflow.viewingStep);
  const isTextStep = !!step && step.id !== "assessment" && step.id !== "review";
  const writingPoint =
    !discussing &&
    point?.proposedBy !== "assistant" &&
    (editing ||
      !point ||
      !submittedPointText(point) ||
      draft.text !== submittedPointText(point));
  const text = writingPoint ? draft.text : controller.discussionText;
  const ask = (operation: "critique" | "discuss" | "suggest" | "split") =>
    fail(controller, async () => {
      await controller.startAgent(operation, agent.selection);
      setEditing(false);
    });
  const discuss = () => {
    setEditing(false);
    setDiscussing(true);
    setFocusKey(crypto.randomUUID());
  };
  const resolvePoint = (
    resolution: Parameters<ReviewerWorkflowController["resolve"]>[0],
  ) =>
    fail(controller, async () => {
      await controller.resolve(resolution);
      setEditing(false);
      setDiscussing(false);
    });
  const actions = (item: ReviewPoint) => (
    <div className="space-y-2 pt-2 pb-3">
      {point?.id === item.id ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {isResolvedPoint(item) && (
              <Badge variant="secondary" className="text-[10px]">
                {REVIEW_STATUS_LABELS[item.status]}
              </Badge>
            )}
            {!writingPoint &&
              !isResolvedPoint(item) &&
              submittedPointText(item) &&
              (item.discussion[item.discussion.length - 1]?.role === "human" ||
                !item.aiResponse) && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !agent.ready}
                  onClick={() =>
                    fail(controller, () =>
                      controller.retryResponse(agent.selection),
                    )
                  }
                >
                  Retry response
                </Button>
              )}
            {!writingPoint && !isResolvedPoint(item) && item.proposedText && (
              <Button
                size="xs"
                disabled={busy}
                onClick={() => resolvePoint("accepted")}
              >
                <CheckIcon />
                Accept revision
              </Button>
            )}
            {!writingPoint &&
              !isResolvedPoint(item) &&
              item.proposedBy !== "assistant" && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => resolvePoint("keptOriginal")}
                >
                  Keep original
                </Button>
              )}
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !agent.ready}
              onClick={discuss}
            >
              Discuss
            </Button>
            {item.proposedBy !== "assistant" && (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setEditing(true);
                  setDiscussing(false);
                  setFocusKey(crypto.randomUUID());
                }}
              >
                Edit point
              </Button>
            )}
            {workflow?.viewingStep !== "summary" && !isResolvedPoint(item) && (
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
                {item.proposedBy === "assistant"
                  ? "Skip suggestion"
                  : "Discard"}
              </Button>
            )}
          </div>
          {isResolvedPoint(item) && item.finalText && (
            <p className="text-muted-foreground text-xs">
              Included in your review
            </p>
          )}
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            fail(controller, () =>
              controller.navigate(workflow!.viewingStep, item.id),
            )
          }
          className="text-muted-foreground text-xs hover:text-foreground"
        >
          {REVIEW_STATUS_LABELS[item.status]} · Review point
        </button>
      )}
    </div>
  );
  const items: ControlledChatMessage[] = step
    ? [{ id: `instruction-${step.id}`, role: "assistant", text: step.prompt }]
    : [];
  if (isTextStep)
    for (const item of data?.points ?? []) {
      const groupStart = items.length;
      const submittedText = submittedPointText(item);
      const messages = item.discussion;
      // Original drafts are deliberately absent until the explicit submission is persisted.
      if (
        submittedText &&
        !messages.some((m) => m.role === "human" && m.text === submittedText)
      )
        items.push({
          id: `original-${item.id}`,
          role: "human",
          text: submittedText,
        });
      let lastAssistant = -1;
      for (let i = 0; i < messages.length; i++)
        if (messages[i].role === "assistant") lastAssistant = i;
      for (const [index, message] of messages.entries()) {
        const latest = index === lastAssistant;
        items.push({
          id: message.id,
          role: message.role === "human" ? "human" : "assistant",
          text:
            message.text +
            (latest && item.proposedText
              ? `\n\n**Suggested revision**\n\n${item.proposedText}`
              : ""),
          after: (
            <>
              {!!message.evidenceIds.length &&
                evidence?.(message.evidenceIds, item.id)}
              {index === messages.length - 1 && actions(item)}
            </>
          ),
        });
      }
      if (lastAssistant < 0 && (item.aiResponse || item.proposedText))
        items.push({
          id: `proposal-${item.id}`,
          role: "assistant",
          text: [item.aiResponse, item.proposedText]
            .filter(Boolean)
            .join("\n\n"),
          after: actions(item),
        });
      else if (
        lastAssistant < 0 &&
        submittedText &&
        items.length > groupStart
      ) {
        items[items.length - 1].after = actions(item);
      }
      for (let index = groupStart; index < items.length; index++)
        items[index].groupId = item.id;
      const remaining = item.evidenceIds.filter(
        (id) => !messages.some((m) => m.evidenceIds.includes(id)),
      );
      if (remaining.length && items.length)
        items[items.length - 1].after = (
          <>
            {items[items.length - 1].after}
            {evidence?.(remaining, item.id)}
          </>
        );
    }
  if (running && controller.stream)
    items.push({
      id: `stream-${running.requestId}`,
      role: "assistant",
      text: controller.stream,
    });
  const progress =
    workflow && workflow.viewingStep !== "review" ? (
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 pt-2">
        {workflow.viewingStep !== workflow.currentStep ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() =>
              fail(controller, () => controller.navigate(workflow.currentStep))
            }
          >
            Return to current step
          </Button>
        ) : (
          <>
            {isTextStep &&
              workflow.viewingStep !== "summary" &&
              !data?.points.length &&
              !draft.text.trim() && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => fail(controller, controller.skip)}
                >
                  Skip step
                </Button>
              )}
            <Button
              size="xs"
              variant="outline"
              disabled={
                busy ||
                (isTextStep &&
                  (!data?.points.length ||
                    !data.points.every(isResolvedPoint) ||
                    draft.dirty)) ||
                (workflow.viewingStep === "assessment" &&
                  !workflow.dimensions.every((d) =>
                    controller.scores.some((s) => s.dimensionId === d.id),
                  ))
              }
              onClick={() => fail(controller, controller.advance)}
            >
              Continue
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </>
        )}
      </div>
    ) : null;
  const header = (
    <>
      <WorkspacePanelHeader className="gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-sm">
          {step?.label ?? "Review"}
        </span>
        {controller.saving && (
          <span className="text-muted-foreground text-xs" role="status">
            Saving…
          </span>
        )}
        {isTextStep && workflow && multiStep(workflow.viewingStep) && (
          <>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="New point"
              disabled={busy}
              onClick={() => fail(controller, controller.newPoint)}
            >
              <PlusIcon />
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || !agent.ready}
              onClick={() => ask("suggest")}
            >
              Find gaps
            </Button>
          </>
        )}
      </WorkspacePanelHeader>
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
    </>
  );
  return (
    <>
      <ChatWorkspacePane
        embedded
        showTabBar={false}
        header={header}
        messages={
          !workflow ? (
            <div className="m-auto space-y-3 p-5 text-center text-muted-foreground text-sm">
              <p>
                {controller.loading
                  ? "Loading review…"
                  : "Review could not be loaded."}
              </p>
              {!controller.loading && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => fail(controller, controller.reload)}
                >
                  Retry
                </Button>
              )}
            </div>
          ) : isTextStep ? (
            <div className="h-full" data-review-step={workflow.viewingStep}>
              <ChatMessages
                items={items}
                sessionKey={`${workflow.reviewId}:${workflow.viewingStep}`}
                activeGroupId={point?.id}
                footer={
                  <>
                    {running && !controller.stream && (
                      <div
                        role="status"
                        className="flex items-center gap-2 py-2 text-muted-foreground text-sm"
                      >
                        <LoaderCircleIcon className="size-3.5 animate-spin" />{" "}
                        {running.operation === "split"
                          ? "Separating points…"
                          : "Reading and discussing…"}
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
            </div>
          ) : (
            <div
              className="app-scrollbar h-full space-y-5 overflow-y-auto p-4"
              data-review-step={workflow.viewingStep}
            >
              {workflow.viewingStep === "assessment" && (
                <ReviewerAssessment controller={controller} />
              )}
              {workflow.viewingStep === "review" && (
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
          )
        }
        composer={
          <>
            {progress}
            {isTextStep && (
              <ChatComposer
                controller={{
                  value: text,
                  onChange: writingPoint
                    ? controller.setPointText
                    : controller.setDiscussionText,
                  onSubmit: () => ask(writingPoint ? "critique" : "discuss"),
                  onStop: () => fail(controller, controller.cancel),
                  onBlur: () => fail(controller, controller.flush),
                  label: "Review message",
                  placeholder: writingPoint
                    ? step?.prompt
                    : "Discuss this point…",
                  busy: !!running,
                  disabled:
                    busy ||
                    !agent.ready ||
                    (writingPoint &&
                      !!point &&
                      isResolvedPoint(point) &&
                      draft.text === submittedPointText(point)),
                  focusKey,
                  controls: <ChatModelPicker {...agent.picker} />,
                  leading:
                    writingPoint && draft.text.trim() ? (
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => resolvePoint("keptOriginal")}
                        >
                          Keep original
                        </Button>
                        {workflow && multiStep(workflow.viewingStep) && (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy || !agent.ready}
                            onClick={() => ask("split")}
                          >
                            Split
                          </Button>
                        )}
                      </div>
                    ) : undefined,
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
            )}
          </>
        }
      />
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
    <div className="space-y-3">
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
      <Textarea
        aria-label={
          kind === "review" ? "Review output" : "Deliberation trace output"
        }
        className="min-h-80 resize-y font-mono text-xs"
        value={output[kind]}
        onChange={(event) =>
          controller.setOutputs({ ...output, [kind]: event.target.value })
        }
        onBlur={() => fail(controller, controller.flush)}
      />
      <div className="flex flex-wrap gap-2">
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
