import { invoke } from "@/lib/desktop/core";
import {
  REVIEW_GUIDANCE_STAGES,
  type ReviewStep,
} from "../../reviewer-guidance";

export type { ReviewStep } from "../../reviewer-guidance";

export const REVIEW_STEPS: readonly {
  readonly id: ReviewStep;
  readonly label: string;
  readonly prompt: string;
  readonly description?: string;
}[] = REVIEW_GUIDANCE_STAGES.map(({ id, label, placeholder, description }) => ({
  id,
  label,
  prompt: placeholder,
  description,
}));
export const REVIEW_PAGES = [
  ...REVIEW_STEPS,
  {
    id: "review",
    label: "Full Review",
    prompt: "",
    description: "Your whole review on one read-only page, ready to export.",
  },
  {
    id: "trace",
    label: "Trace",
    prompt: "",
    description: "A record of how the assistant was used in this review.",
  },
] as const;
export const isTextStage = (id: ReviewStep) =>
  REVIEW_GUIDANCE_STAGES.some(
    (stage) => stage.id === id && stage.kind === "single",
  );
export type ReviewResolution = "accepted" | "keptOriginal" | "skipped";
export type ReviewPointStatus =
  | ReviewResolution
  | "discarded"
  | "drafting"
  | "aiResponded"
  | "discussing"
  | "autoApproved"
  | "aiProposed";
export interface ReviewPoint {
  id: string;
  revision: number;
  done: boolean;
  originalText: string;
  submittedText: string | null;
  proposedBy: "human" | "assistant";
  status: ReviewPointStatus;
  aiResponse: string;
  proposedText: string | null;
  finalText: string | null;
  discussion: {
    id: string;
    at: string;
    role: "human" | "assistant" | "system";
    text: string;
  }[];
  discussionDraft: string;
}
export interface ReviewDimension {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
}
const gridTolerance = 1e-9;

export function scaleValueCount({ min, max, step }: ReviewDimension) {
  if (max <= min || step <= 0 || ![min, max, step].every(Number.isFinite))
    return 0;
  const count = Math.floor((max - min) / step + gridTolerance) + 1;
  return count <= 2001 ? count : 0;
}

export function scaleValueAt({ min, step }: ReviewDimension, index: number) {
  const places = (value: number) => {
    const [digits, exponent = "0"] = String(value).split("e");
    return (digits.split(".")[1]?.length ?? 0) - Number(exponent);
  };
  const precision = Math.max(0, places(min), places(step));
  const value = min + index * step;
  return precision <= 100 ? Number(value.toFixed(precision)) : value;
}

export function scaleIndex(dimension: ReviewDimension, value: number) {
  const index = (value - dimension.min) / dimension.step;
  const nearest = Math.round(index);
  if (nearest < 0 || nearest >= scaleValueCount(dimension)) return -1;
  return Math.abs(index - nearest) <= gridTolerance ? nearest : -1;
}

export interface ReviewScore {
  dimensionId: string;
  value: number | null;
  rationale: string;
}
export interface ReviewConversation {
  id: string;
  title: string;
  createdAt: string;
  draft: string;
}
export interface ReviewSource {
  id: string;
  file: string;
  page: number;
  quote: string;
  documentRevision: string;
}

export interface TraceDisclosure {
  statement: string;
  overview: string[];
  word_count: string;
  models: string[];
  stages: {
    label: string;
    first: string;
    consultations: number;
    wording: string;
    word_count: string;
    pending: number;
    requests: [string, number][];
    accepted: TraceChange[];
    declined: TraceChange[];
  }[];
  requests: [string, number][];
  scores: string;
  earlier: string | null;
  record: string[][];
  free_discussion: string;
}
export interface TraceChange {
  before: string;
  after: [string, boolean][];
  rewritten: boolean;
}

export interface ReviewWorkflow {
  version: 1;
  reviewId: string;
  reviewerProjectId: string;
  mainPdf: string;
  revision: number;
  emptyTextSteps: ReviewStep[];
  viewingStep: ReviewStep;
  viewingPointId: string | null;
  summary: {
    phase: "writing" | "discussion" | "completed";
    view: "writing" | "discussion";
  };
  steps: {
    id: ReviewStep;
    points: ReviewPoint[];
    conversations?: ReviewConversation[];
    selectedConversationId?: string | null;
  }[];
  dimensions: ReviewDimension[];
  assessment: ReviewScore[];
  assessmentDone: boolean;
  events: {
    id: string;
    at: string;
    actor: string;
    kind: string;
    step: ReviewStep | null;
    pointId: string | null;
    detail: unknown;
  }[];
  outputs?: { review: string; trace: TraceDisclosure };
}
export type ReviewAction =
  | { type: "newConversation"; step: ReviewStep; openStage?: boolean }
  | {
      type: "selectConversation";
      step: ReviewStep;
      conversationId: string;
      openStage?: boolean;
    }
  | {
      type: "setConversationDraft";
      step: ReviewStep;
      conversationId: string;
      text: string;
    }
  | { type: "viewSummary"; view: "writing" | "discussion" }
  | { type: "submitPoint"; pointId: string }
  | { type: "setDiscussionDraft"; pointId: string; text: string }
  | { type: "view"; step: ReviewStep }
  | { type: "addPoint"; step: ReviewStep; text: string }
  | { type: "editPoint"; pointId: string; text: string }
  | { type: "setStageDone"; pointId: string; done: boolean }
  | { type: "discuss"; pointId: string; text: string }
  | {
      type: "resolvePoint";
      pointId: string;
      resolution: ReviewResolution;
      finalText?: string;
    }
  | { type: "configureAssessment"; dimensions: ReviewDimension[] }
  | { type: "setAssessment"; scores: ReviewScore[] }
  | { type: "setAssessmentDone"; done: boolean };

export const isResolvedPoint = (point: ReviewPoint) =>
  ["accepted", "keptOriginal", "autoApproved", "skipped", "discarded"].includes(
    point.status,
  );

export const isListedPoint = (point: ReviewPoint) =>
  point.status !== "skipped" && point.status !== "discarded";

export const hasAssistantCheck = (point: ReviewPoint) =>
  !!point.aiResponse ||
  point.discussion.some((message) => message.role === "assistant");

function unscoredDimensions(workflow: ReviewWorkflow) {
  return workflow.dimensions.filter(
    (dimension) =>
      !workflow.assessment.some(
        (score) => score.dimensionId === dimension.id && score.value !== null,
      ),
  );
}

export const assessmentHasScores = (workflow: ReviewWorkflow) =>
  unscoredDimensions(workflow).length === 0;

export const REVIEW_EXPORT_HINT = "Available when every section has content.";

export function reviewRecordGaps(
  workflow: ReviewWorkflow,
  draft?: Parameters<typeof reviewStageStatus>[2],
) {
  return [
    ...REVIEW_GUIDANCE_STAGES.filter(
      ({ id, kind, optional }) =>
        kind === "single" &&
        !optional &&
        (draft?.dirty && draft.step === id
          ? !draft.text.trim()
          : workflow.emptyTextSteps.includes(id)),
    ).map(({ label }) => label),
    ...unscoredDimensions(workflow).map(({ label }) => `${label} score`),
  ];
}

export function reviewStageStatus(
  workflow: ReviewWorkflow,
  step: ReviewStep,
  draft?: { step: ReviewStep; dirty: boolean; text: string },
): "locked" | "empty" | "inProgress" | "done" | "partial" | "complete" {
  if (step === "freeDiscussion") return "empty";
  if (
    step !== "summary" &&
    reviewStageStatus(workflow, "summary", draft) === "empty"
  )
    return "locked";
  if (step === "review" || step === "trace")
    return reviewRecordGaps(workflow, draft).length ? "partial" : "complete";
  if (step === "assessment") {
    if (workflow.assessmentDone) return "done";
    return workflow.assessment.some(
      ({ value, rationale }) => value !== null || rationale.trim(),
    )
      ? "inProgress"
      : "empty";
  }
  if (draft?.step === step && draft.dirty)
    return draft.text.trim() ? "inProgress" : "empty";
  const point = workflow.steps
    .find((data) => data.id === step)
    ?.points.find(
      (point) =>
        isListedPoint(point) &&
        [point.originalText, point.proposedText, point.finalText].some((text) =>
          text?.trim(),
        ),
    );
  if (!point) return "empty";
  return point.done ? "done" : "inProgress";
}

export const loadReviewWorkflow = (expectedReviewId: string) =>
  invoke<ReviewWorkflow>("reviewer_workflow_load", { expectedReviewId });
export const updateReviewWorkflow = (
  expectedRevision: number,
  action: ReviewAction,
  expectedReviewId: string,
) =>
  invoke<ReviewWorkflow>("reviewer_workflow_update", {
    expectedRevision,
    action,
    expectedReviewId,
  });

// The normal project exit gate waits for the mounted review controller too.
// A failed save rejects exit, keeping the review and its local edits on screen.
const exitHandlers = new Set<() => Promise<void>>();
export function registerReviewerWorkflowFlush(flush: () => Promise<void>) {
  exitHandlers.add(flush);
  return () => {
    exitHandlers.delete(flush);
  };
}
export async function flushReviewerWorkflowWrites() {
  for (const flush of exitHandlers) await flush();
}
