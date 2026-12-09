import { invoke } from "@/lib/desktop/core";
import type { ProposedChange } from "@/stores/proposed-changes-store";
import { toast } from "sonner";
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

export const reviewerStageFileName = (id: ReviewStep) =>
  `${id.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}.md`;

const stageFiles = new Map(
  REVIEW_STEPS.filter(({ id }) => isTextStage(id)).map(({ id }) => [
    reviewerStageFileName(id),
    id,
  ]),
);

export function reviewerStagePaths(change: {
  filePath: string;
  oldFilePath?: string | null;
  newFilePath?: string | null;
  binary?: boolean;
}) {
  const paths = [
    ...new Set([change.filePath, change.oldFilePath, change.newFilePath]),
  ].filter((path): path is string => path != null);
  if (change.binary || paths.some((path) => !stageFiles.has(path))) return [];
  return paths.map((path) => ({ path, step: stageFiles.get(path)! }));
}

export function reviewIdForAgentProject(root: string) {
  return /(?:^|\/)reviews\/([^/]+)\/project\/?$/.exec(
    root.replace(/\\/g, "/"),
  )?.[1];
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
export interface TraceDisclosure {
  statement: string;
  overview: [string, string, string, string];
  word_count: string;
  models: string[];
  stages: {
    label: string;
    first: string;
    chats: number;
    consultations: number;
    models: string[];
    wording: string;
    word_count: string;
    pending?: boolean;
    accepted: TraceChange[];
    declined: TraceChange[];
  }[];
  scores: string;
  record: string[][];
  free_discussion: string;
}

export interface TraceChange {
  before: string;
  after: [string, boolean][];
  rewritten: boolean;
  from_free_discussion?: boolean;
}

export interface ReviewWorkflow {
  version: 1;
  reviewId: string;
  reviewerProjectId: string;
  mainPdf: string;
  revision: number;
  emptyTextSteps: ReviewStep[];
  viewingStep: ReviewStep;
  steps: {
    id: ReviewStep;
    text: string;
    done: boolean;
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
    detail: unknown;
  }[];
  outputs?: { review: string; trace: TraceDisclosure };
}
export interface StageProposalSettlement {
  type: "stageProposalSettled";
  step: ReviewStep;
  outcome: "accepted" | "declined";
  before: string;
  proposed: string;
  textChanged: boolean;
  previouslyEmpty: boolean;
  fromFreeDiscussion?: boolean;
}

export type ReviewAction =
  | { type: "view"; step: ReviewStep }
  | { type: "setStageText"; step: ReviewStep; text: string; expected: string }
  | { type: "setStageDone"; step: ReviewStep; done: boolean }
  | StageProposalSettlement
  | { type: "configureAssessment"; dimensions: ReviewDimension[] }
  | { type: "setAssessment"; scores: ReviewScore[] }
  | { type: "setAssessmentDone"; done: boolean };

export interface ReviewStageProposal {
  step: ReviewStep;
  original: string;
  proposed: string;
}

export function reviewerStageVersions(change: ProposedChange) {
  return reviewerStagePaths(change).map(({ path, step }) => ({
    path,
    step,
    original:
      change.oldFilePath && path !== change.oldFilePath
        ? ""
        : change.oldContent,
    proposed:
      change.newFilePath && path !== change.newFilePath
        ? ""
        : change.newContent,
  }));
}

export interface ReviewStageProposalInput {
  reviewId: string;
  proposals: readonly ReviewStageProposal[];
  settle: (
    step: ReviewStep,
    decision: "accept" | "reject",
    content?: string,
    deleteFile?: boolean,
  ) => void | Promise<void>;
}

type ReviewRecordKind = "review" | "trace";

export type ReviewRecordProgress = Pick<
  ReviewWorkflow,
  "emptyTextSteps" | "dimensions" | "assessment"
> & { hasText: boolean };

export function hasReviewText(workflow: ReviewWorkflow) {
  return workflow.steps.some(({ text }) => text.trim());
}

function unscoredDimensions(
  workflow: Pick<ReviewWorkflow, "dimensions" | "assessment">,
) {
  return workflow.dimensions.filter(
    (dimension) =>
      !workflow.assessment.some(
        (score) => score.dimensionId === dimension.id && score.value !== null,
      ),
  );
}

export const assessmentHasScores = (workflow: ReviewWorkflow) =>
  unscoredDimensions(workflow).length === 0;

export const EMPTY_REVIEW_EXPORT_HINT =
  "Write something in a review section to export.";

export function reviewRecordGaps(
  workflow: Omit<ReviewRecordProgress, "hasText">,
  draft?: Parameters<typeof reviewStageStatus>[2],
) {
  return [
    ...REVIEW_GUIDANCE_STAGES.filter(
      ({ id, kind, optional }) =>
        kind === "single" &&
        !optional &&
        (draft?.isDirty && draft.step === id
          ? !draft.content.trim()
          : workflow.emptyTextSteps.includes(id)),
    ).map(({ label }) => label),
    ...unscoredDimensions(workflow).map(({ label }) => `${label} score`),
  ];
}

function reviewExportGaps(progress: Omit<ReviewRecordProgress, "hasText">) {
  const gaps = reviewRecordGaps(progress);
  return gaps.length ? `Still empty: ${gaps.join(", ")}` : "";
}

export function reviewExportHint(
  kind: ReviewRecordKind,
  progress: ReviewRecordProgress,
) {
  if (kind === "trace") return "Export Trace";
  if (!progress.hasText) return EMPTY_REVIEW_EXPORT_HINT;
  const gaps = reviewExportGaps(progress);
  return gaps ? `Export Full Review. ${gaps}` : "Export Full Review";
}

export async function exportReviewRecord(
  kind: ReviewRecordKind,
  expectedReviewId: string,
  roundId?: string,
) {
  const result = await invoke<boolean | ReviewRecordProgress>(
    "desktop:reviewer:export",
    { kind, expectedReviewId, roundId },
  );
  if (kind === "review" && result && typeof result === "object") {
    const gaps = reviewExportGaps(result);
    if (gaps) toast.info(gaps);
  }
}

export function reviewStageStatus(
  workflow: ReviewWorkflow,
  step: ReviewStep,
  draft?: { step: ReviewStep; isDirty: boolean; content: string },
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
  if (draft?.step === step && draft.isDirty)
    return draft.content.trim() ? "inProgress" : "empty";
  const stage = workflow.steps.find((data) => data.id === step);
  if (!stage?.text.trim()) return "empty";
  return stage.done ? "done" : "inProgress";
}

export const loadReviewWorkflow = (expectedReviewId: string) =>
  invoke<ReviewWorkflow>("reviewer_workflow_load", { expectedReviewId });
export const STAGE_TEXT_CHANGED = "reviewer_stage_text_changed";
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

const settlementWriters = new Map<
  string,
  (action: StageProposalSettlement) => Promise<unknown>
>();

export function registerStageProposalWriter(
  reviewId: string,
  write: (action: StageProposalSettlement) => Promise<unknown>,
) {
  settlementWriters.set(reviewId, write);
  return () => {
    if (settlementWriters.get(reviewId) === write)
      settlementWriters.delete(reviewId);
  };
}

export async function recordStageProposalSettlements(
  root: string,
  outcomes: StageProposalSettlement[],
) {
  if (!outcomes.length) return;
  const reviewId = reviewIdForAgentProject(root);
  if (!reviewId) throw new Error("Missing review round for the settled draft.");
  for (const outcome of outcomes) {
    const write = settlementWriters.get(reviewId);
    if (write) await write(outcome);
    else {
      const { revision } = await loadReviewWorkflow(reviewId);
      await updateReviewWorkflow(revision, outcome, reviewId);
    }
  }
}

// The normal project exit gate waits for the mounted review controller too.
// A failed save rejects exit, keeping the review and its local edits on screen.
type ReviewerFlushReason = "preview" | "apply";
const exitHandlers = new Set<(reason?: ReviewerFlushReason) => Promise<void>>();
export function registerReviewerWorkflowFlush(
  flush: (reason?: ReviewerFlushReason) => Promise<void>,
) {
  exitHandlers.add(flush);
  return () => {
    exitHandlers.delete(flush);
  };
}
export async function flushReviewerWorkflowWrites(
  ...args: [reason?: ReviewerFlushReason]
) {
  for (const flush of exitHandlers) await flush(...args);
}
