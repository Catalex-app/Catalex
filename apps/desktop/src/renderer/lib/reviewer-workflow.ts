import { invoke } from "@/lib/desktop/core";

export const REVIEW_STEPS = [
  {
    id: "summary",
    label: "Summary",
    prompt: "Summarize the paper in your own words.",
  },
  {
    id: "strongPoints",
    label: "Strong Points",
    prompt: "What does this paper do well?",
  },
  {
    id: "weakPoints",
    label: "Weak Points",
    prompt: "What should be improved or clarified?",
  },
  {
    id: "questions",
    label: "Questions",
    prompt: "What would you ask the authors?",
  },
  {
    id: "feedback",
    label: "Feedback",
    prompt: "Add any further feedback for the authors.",
  },
  {
    id: "assessment",
    label: "Assessment",
    prompt: "Enter your assessment and confidence.",
  },
  { id: "review", label: "Review", prompt: "Edit and export your review." },
] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number]["id"];
export type ReviewResolution =
  | "accepted"
  | "keptOriginal"
  | "skipped"
  | "discarded";
export type ReviewPointStatus =
  | ReviewResolution
  | "drafting"
  | "aiResponded"
  | "discussing"
  | "autoApproved"
  | "aiProposed";
export interface ReviewPoint {
  id: string;
  revision: number;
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
    evidenceIds: string[];
  }[];
  discussionDraft: string;
  evidenceIds: string[];
}
export interface ReviewDimension {
  id: string;
  label: string;
  min: number;
  max: number;
  description: string;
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
export interface ReviewWorkflow {
  version: 1;
  reviewId: string;
  reviewerProjectId: string;
  mainPdf: string;
  revision: number;
  currentStep: ReviewStep;
  viewingStep: ReviewStep;
  viewingPointId: string | null;
  summary: {
    phase: "writing" | "discussion" | "completed";
    view: "writing" | "discussion";
  };
  steps: {
    id: ReviewStep;
    points: ReviewPoint[];
    skipped: boolean;
    conversations?: ReviewConversation[];
    selectedConversationId?: string | null;
  }[];
  dimensions: ReviewDimension[];
  assessment: ReviewScore[];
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
  | { type: "deletePoint"; pointId: string }
  | { type: "newConversation"; step: ReviewStep }
  | { type: "selectConversation"; step: ReviewStep; conversationId: string }
  | {
      type: "setConversationDraft";
      step: ReviewStep;
      conversationId: string;
      text: string;
    }
  | { type: "viewSummary"; view: "writing" | "discussion" }
  | { type: "completeSummary" }
  | { type: "submitPoint"; pointId: string }
  | { type: "setDiscussionDraft"; pointId: string; text: string }
  | { type: "attachEvidence"; pointId: string; evidenceIds: string[] }
  | { type: "view"; step: ReviewStep; pointId?: string }
  | { type: "addPoint"; step: ReviewStep; text: string }
  | { type: "addPoints"; step: ReviewStep; texts: string[] }
  | { type: "editPoint"; pointId: string; text: string }
  | { type: "discuss"; pointId: string; text: string }
  | {
      type: "resolvePoint";
      pointId: string;
      resolution: ReviewResolution;
      finalText?: string;
    }
  | { type: "skipStep"; step: ReviewStep }
  | { type: "advance" }
  | { type: "configureAssessment"; dimensions: ReviewDimension[] }
  | { type: "setAssessment"; scores: ReviewScore[] }
  | { type: "generateOutputs"; replaceEdited?: boolean }
  | { type: "editOutputs"; review: string; trace: string };

export const isResolvedPoint = (point: ReviewPoint) =>
  ["accepted", "keptOriginal", "autoApproved", "skipped", "discarded"].includes(
    point.status,
  );

export const REVIEW_STATUS_LABELS: Record<ReviewPointStatus, string> = {
  drafting: "Draft",
  aiResponded: "Awaiting decision",
  discussing: "In discussion",
  accepted: "Accepted",
  keptOriginal: "Original kept",
  autoApproved: "No changes needed",
  aiProposed: "AI suggestion",
  skipped: "Skipped",
  discarded: "Discarded",
};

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
