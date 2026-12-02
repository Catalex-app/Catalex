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
  readonly requires: readonly ReviewStep[];
  readonly hasPrompts: boolean;
}[] = REVIEW_GUIDANCE_STAGES.map(
  ({ id, label, placeholder, requires, prompts }) => ({
    id,
    label,
    prompt: placeholder,
    requires,
    hasPrompts: prompts.length > 0,
  }),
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

export interface ReviewWorkflow {
  version: 1;
  reviewId: string;
  reviewerProjectId: string;
  mainPdf: string;
  revision: number;
  unlockedSteps: ReviewStep[];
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
  outputs: {
    review: string;
    trace: string;
    sourceRevision: number;
    stale: boolean;
    edited: boolean;
  } | null;
}
export type ReviewAction =
  | { type: "newConversation"; step: ReviewStep }
  | { type: "selectConversation"; step: ReviewStep; conversationId: string }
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
  | { type: "setAssessmentDone"; done: boolean }
  | { type: "generateOutputs"; replaceEdited?: boolean }
  | { type: "editOutputs"; review: string; trace: string };

export const isResolvedPoint = (point: ReviewPoint) =>
  ["accepted", "keptOriginal", "autoApproved", "skipped", "discarded"].includes(
    point.status,
  );

export const isListedPoint = (point: ReviewPoint) =>
  point.status !== "skipped" && point.status !== "discarded";

export const hasAssistantCheck = (point: ReviewPoint) =>
  !!point.aiResponse ||
  point.discussion.some((message) => message.role === "assistant");

export function assessmentHasScores(workflow: ReviewWorkflow) {
  return workflow.dimensions.every((dimension) =>
    workflow.assessment.some(
      (score) => score.dimensionId === dimension.id && score.value !== null,
    ),
  );
}

export function reviewStageStatus(
  workflow: ReviewWorkflow,
  step: ReviewStep,
  draft?: { step: ReviewStep; dirty: boolean; text: string },
): "locked" | "empty" | "inProgress" | "done" {
  if (!workflow.unlockedSteps.includes(step)) return "locked";
  if (step === "review")
    return workflow.outputs
      ? workflow.outputs.stale
        ? "inProgress"
        : "done"
      : "empty";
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
    .find((data) => data.id === step)!
    .points.find(isListedPoint);
  if (!point) return "empty";
  return point.done ? "done" : "inProgress";
}

export const loadReviewWorkflow = () =>
  invoke<ReviewWorkflow>("reviewer_workflow_load");
export const updateReviewWorkflow = (
  expectedRevision: number,
  action: ReviewAction,
) =>
  invoke<ReviewWorkflow>("reviewer_workflow_update", {
    expectedRevision,
    action,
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
