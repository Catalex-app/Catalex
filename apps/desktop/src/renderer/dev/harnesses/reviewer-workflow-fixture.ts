import {
  REVIEW_STEPS,
  isResolvedPoint,
  type ReviewAction,
  type ReviewPoint,
  type ReviewStep,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";

const STORAGE_KEY = "catalex-reviewer-workflow-harness-summary-progress";

/** In-memory IPC fixture; native transition/persistence rules have separate Rust tests. */
export function createReviewerWorkflowFixture() {
  const initial: ReviewWorkflow = {
    version: 1,
    reviewId: "review-fixture",
    reviewerProjectId: "reviewer-project-fixture",
    mainPdf: "paper.pdf",
    revision: 0,
    currentStep: "summary",
    viewingStep: "summary",
    viewingPointId: null,
    summary: { phase: "writing", view: "writing" },
    steps: REVIEW_STEPS.map(({ id }) => ({ id, points: [], skipped: false })),
    dimensions: [
      {
        id: "overall",
        label: "Overall Assessment",
        min: 1,
        max: 10,
        description: "",
      },
      {
        id: "confidence",
        label: "Confidence",
        min: 1,
        max: 5,
        description: "",
      },
    ],
    assessment: [],
    events: [],
    outputs: null,
  };
  const saved = localStorage.getItem(STORAGE_KEY);
  const state: ReviewWorkflow = saved ? JSON.parse(saved) : initial;
  let requestCount = 0;
  let delay = 200;
  let failNext = false;
  const canceled = new Set<string>();
  const exports: { kind: string; content: string }[] = [];
  const clone = () => structuredClone(state);
  const save = () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return clone();
  };
  const event = (
    kind: string,
    detail: unknown,
    pointId: string | null = null,
  ) => {
    state.events.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      actor: "human",
      kind,
      step: state.viewingStep,
      pointId,
      detail,
    });
  };
  const find = (id: string) => {
    const point = state.steps
      .flatMap((step) => step.points)
      .find((point) => point.id === id);
    if (!point) throw new Error("Point not found");
    return point;
  };
  const add = (step: ReviewStep, text: string, assistant = false) => {
    const point: ReviewPoint = {
      id: crypto.randomUUID(),
      revision: 0,
      originalText: assistant ? "" : text,
      submittedText: null,
      proposedBy: assistant ? "assistant" : "human",
      status: assistant ? "aiProposed" : "drafting",
      aiResponse: "",
      proposedText: assistant ? text : null,
      finalText: null,
      discussion: [],
      discussionDraft: "",
      evidenceIds: [],
    };
    const data = state.steps.find((item) => item.id === step)!;
    if ((step === "summary" || step === "feedback") && data.points.length)
      throw new Error("This step accepts one point");
    data.points.push(point);
    data.skipped = false;
    state.viewingStep = step;
    state.viewingPointId = point.id;
    return point;
  };
  const complete = (step: ReviewStep) => {
    if (step === "summary" && state.summary.phase !== "completed") return false;
    if (step === "assessment")
      return state.assessment.length === state.dimensions.length;
    const data = state.steps.find((item) => item.id === step)!;
    return (
      data.skipped ||
      (data.points.length > 0 && data.points.every(isResolvedPoint))
    );
  };
  const update = (expectedRevision: number, action: ReviewAction) => {
    if (state.revision !== expectedRevision)
      throw new Error(
        "The review changed; reload it before saving your changes",
      );
    const finishSummary = () => {
      const point = state.steps[0].points[0];
      if (
        state.viewingStep !== "summary" ||
        state.summary.phase === "writing" ||
        !point ||
        !isResolvedPoint(point)
      )
        throw new Error("Check and resolve Summary before continuing");
      state.summary = { phase: "completed", view: "discussion" };
      if (state.currentStep === "summary") state.currentStep = "strongPoints";
      state.viewingStep = "strongPoints";
      state.viewingPointId = state.steps[1].points[0]?.id ?? null;
    };
    switch (action.type) {
      case "viewSummary":
        if (action.view === "discussion" && state.summary.phase === "writing")
          throw new Error("Check your summary before opening its discussion");
        state.summary.view = action.view;
        state.viewingStep = "summary";
        state.viewingPointId = state.steps[0].points[0]?.id ?? null;
        break;
      case "completeSummary":
        finishSummary();
        break;
      case "submitPoint": {
        const point = find(action.pointId);
        if (state.steps[0].points.includes(point))
          state.summary = { phase: "discussion", view: "discussion" };
        if (point.submittedText !== point.originalText) {
          point.submittedText = point.originalText;
          point.discussion.push({
            id: crypto.randomUUID(),
            at: new Date().toISOString(),
            role: "human",
            text: point.originalText,
            evidenceIds: [],
          });
          point.revision++;
        }
        break;
      }
      case "setDiscussionDraft":
        find(action.pointId).discussionDraft = action.text;
        break;
      case "attachEvidence":
        find(action.pointId).evidenceIds.push(...action.evidenceIds);
        break;
      case "view": {
        if (
          REVIEW_STEPS.findIndex((step) => step.id === action.step) >
          REVIEW_STEPS.findIndex((step) => step.id === state.currentStep)
        )
          throw new Error("Complete the current step first");
        state.viewingStep = action.step;
        state.viewingPointId =
          action.pointId ??
          state.steps.find((step) => step.id === action.step)?.points[0]?.id ??
          null;
        break;
      }
      case "addPoint":
        add(action.step, action.text);
        break;
      case "addPoints":
        for (const text of action.texts) add(action.step, text);
        break;
      case "editPoint": {
        const point = find(action.pointId);
        if (
          state.steps[0].points.includes(point) &&
          state.summary.phase === "completed"
        )
          state.summary.phase = "discussion";
        if (!action.text.trim()) throw new Error("Enter some text first");
        Object.assign(point, {
          originalText: action.text,
          proposedBy: "human",
          status: "drafting",
          aiResponse: "",
          proposedText: null,
          finalText: null,
          revision: point.revision + 1,
        });
        break;
      }
      case "discuss": {
        const point = find(action.pointId);
        point.discussionDraft = "";
        point.discussion.push({
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          role: "human",
          text: action.text,
          evidenceIds: [],
        });
        point.revision++;
        point.status = "discussing";
        break;
      }
      case "resolvePoint": {
        const point = find(action.pointId);
        if (
          action.resolution === "keptOriginal" &&
          point.proposedBy !== "human"
        )
          throw new Error("This suggestion has no human original");
        point.status = action.resolution;
        point.finalText =
          action.resolution === "accepted"
            ? (action.finalText ?? point.proposedText)
            : action.resolution === "keptOriginal"
              ? point.originalText
              : null;
        point.revision++;
        break;
      }
      case "advance": {
        if (state.viewingStep === "summary") {
          finishSummary();
          break;
        }
        const index = REVIEW_STEPS.findIndex(
          (step) => step.id === state.currentStep,
        );
        if (
          state.viewingStep !== state.currentStep ||
          !REVIEW_STEPS.slice(0, index + 1).every((step) => complete(step.id))
        )
          throw new Error("Resolve the current points before continuing");
        state.currentStep = REVIEW_STEPS[index + 1].id;
        state.viewingStep = state.currentStep;
        state.viewingPointId =
          state.steps.find((step) => step.id === state.currentStep)?.points[0]
            ?.id ?? null;
        break;
      }
      case "skipStep": {
        const step = state.steps.find((step) => step.id === action.step)!;
        if (step.id === "summary" || step.points.length)
          throw new Error("Only an empty optional step can be skipped");
        step.skipped = true;
        break;
      }
      case "configureAssessment":
        state.dimensions = action.dimensions;
        break;
      case "setAssessment":
        state.assessment = action.scores;
        break;
      case "generateOutputs": {
        if (
          !REVIEW_STEPS.filter((step) => step.id !== "review").every((step) =>
            complete(step.id),
          )
        )
          throw new Error("Resolve every point before generating outputs");
        if (state.outputs?.edited && !action.replaceEdited)
          throw new Error("Your review has manual edits");
        const review = state.steps
          .filter((step) => step.points.length)
          .map(
            (step) =>
              `## ${REVIEW_STEPS.find((item) => item.id === step.id)!.label}\n\n${step.points
                .filter((point) => point.finalText)
                .map((point) => point.finalText)
                .join("\n\n")}`,
          )
          .join("\n\n");
        const scores = state.assessment
          .map(
            (score) =>
              `${state.dimensions.find((dim) => dim.id === score.dimensionId)?.label}: ${score.value}\n${score.rationale}`,
          )
          .join("\n\n");
        state.outputs = {
          review: `${review}\n\n## Assessment\n\n${scores}`,
          trace: state.events
            .map((entry) => `${entry.kind}: ${JSON.stringify(entry.detail)}`)
            .join("\n"),
          sourceRevision: state.revision + 1,
          stale: false,
          edited: false,
        };
        break;
      }
      case "editOutputs":
        if (state.outputs)
          Object.assign(state.outputs, {
            review: action.review,
            trace: action.trace,
            edited: true,
          });
        break;
    }
    if (
      state.outputs &&
      ![
        "view",
        "viewSummary",
        "completeSummary",
        "advance",
        "generateOutputs",
        "editOutputs",
        "setDiscussionDraft",
      ].includes(action.type)
    )
      state.outputs.stale = true;
    event(action.type, action);
    state.revision++;
    return save();
  };
  const agent = async (args: Record<string, any>) => {
    requestCount++;
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (canceled.delete(args.requestId))
      throw new Error("Review assistant stopped");
    if (failNext) {
      failNext = false;
      throw new Error("Fixture provider unavailable. Your draft is saved.");
    }
    const result = {
      response:
        "The point is clear. Consider making the reasoning more specific.",
      verdict: "changesSuggested",
      proposedText: "",
      points: [] as string[],
      evidence: [],
    };
    const record = () =>
      event(
        "agentExchange",
        {
          requestId: args.requestId,
          task:
            args.operation === "suggest"
              ? "Find gaps in my review against the paper."
              : args.operation === "split"
                ? `Split this into separate review points:\n\n${args.text}`
                : args.operation === "discuss"
                  ? find(args.pointId)
                      .discussion.filter((message) => message.role === "human")
                      .slice(-1)[0]?.text
                  : `Check my summary against the paper:\n\n${find(args.pointId).originalText}`,
          response: result.response,
          proposedText: result.proposedText,
          points: result.points,
          evidenceIds: [],
          pointIds:
            args.operation === "suggest"
              ? state.steps
                  .find((data) => data.id === args.step)
                  ?.points.slice(-1)
                  .map((point) => point.id)
              : [],
          error: null,
          system: args.reviewerPrompt,
          context: JSON.stringify({ paperPages: args.paper.pages }),
        },
        args.pointId,
      );
    if (args.operation === "split") {
      result.points = String(args.text)
        .split(/\n+|(?<=\.)\s+/)
        .map((text) => text.trim())
        .filter(Boolean);
      record();
      state.revision++;
      return { requestId: args.requestId, workflow: save(), result };
    }
    if (args.operation === "suggest") {
      result.points = [
        "Consider whether the evaluation supports the central claim.",
      ];
      add(args.step, result.points[0], true);
    } else {
      const point = find(args.pointId);
      if (point.revision !== args.pointRevision)
        throw new Error("This point changed during the turn");
      result.proposedText = `${point.originalText} The reasoning should be explicit.`;
      point.aiResponse = result.response;
      point.proposedText = result.proposedText;
      point.status = "aiResponded";
      point.revision++;
      point.discussion.push({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        role: "assistant",
        text: result.response,
        evidenceIds: [],
      });
    }
    record();
    event("agentResult", result, args.pointId);
    state.revision++;
    return { requestId: args.requestId, workflow: save(), result };
  };
  return {
    load: clone,
    update,
    agent,
    cancel: (id: string) => {
      canceled.add(id);
    },
    export: (kind: "review" | "trace") => {
      if (state.outputs) exports.push({ kind, content: state.outputs[kind] });
    },
    inspect: () => ({
      workflow: clone(),
      requestCount,
      exports: structuredClone(exports),
    }),
    setAgentDelay: (ms: number) => {
      delay = ms;
    },
    failNextAgent: () => {
      failNext = true;
    },
  };
}
