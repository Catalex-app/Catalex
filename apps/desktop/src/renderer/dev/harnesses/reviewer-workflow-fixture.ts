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
export function createReviewerWorkflowFixture({
  demo = false,
}: {
  demo?: boolean;
} = {}) {
  const storageKey = demo ? `${STORAGE_KEY}-demo-all-v1` : STORAGE_KEY;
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
    steps: REVIEW_STEPS.map(({ id }) => ({
      id,
      points: [],
      skipped: false,
      conversations: [],
      selectedConversationId: null,
    })),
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
  if (demo) {
    const samples: Partial<Record<ReviewStep, string[]>> = {
      summary: [
        "This paper presents a method for improving document analysis and evaluates it across several datasets. The results suggest better accuracy with modest computational cost.",
      ],
      strongPoints: [
        "The writing is clear and the method is easy to follow.",
        "The evaluation includes useful comparisons with established baselines.",
      ],
      weakPoints: [
        "The experimental scope is limited to a small number of datasets.",
        "The paper does not fully discuss computational cost at larger scales.",
      ],
      questions: [
        "How does the method generalize to documents from other domains?",
        "Which component contributes most to the reported improvement?",
      ],
      feedback: [
        "Please expand the discussion of limitations and provide more detail about the evaluation setup.",
      ],
    };
    const createdAt = new Date().toISOString();
    for (const data of initial.steps) {
      const label = REVIEW_STEPS.find((step) => step.id === data.id)!.label;
      const conversationId = `demo-chat-${data.id}`;
      data.conversations = [
        {
          id: conversationId,
          title: `${label} discussion`,
          createdAt,
          draft: "",
        },
      ];
      data.selectedConversationId = conversationId;
      data.points = (samples[data.id] ?? []).map((text, index) => ({
        id: `demo-${data.id}-${index}`,
        revision: 0,
        originalText: text,
        submittedText: text,
        proposedBy: "human",
        status: "keptOriginal",
        aiResponse: "This is a useful point to include in your review.",
        proposedText: null,
        finalText: text,
        discussion: [],
        discussionDraft: "",
        evidenceIds: [],
      }));
      if (data.points.length)
        initial.events.push({
          id: `demo-exchange-${data.id}`,
          at: createdAt,
          actor: "assistant",
          kind: "agentExchange",
          step: data.id,
          pointId: data.points[0].id,
          detail: {
            conversationId,
            requestId: `demo-turn-${data.id}`,
            task: `Check my ${label.toLowerCase()} against the paper.`,
            response: data.points[0].aiResponse,
            error: null,
            evidenceIds: [],
            pointIds: [],
          },
        });
    }
    const revision = initial.steps[2].points[1];
    revision.status = "aiResponded";
    revision.finalText = null;
    revision.proposedText =
      "The paper would benefit from an analysis of runtime and memory usage as document size increases.";
    initial.currentStep = "review";
    initial.summary = { phase: "completed", view: "discussion" };
    initial.viewingPointId = initial.steps[0].points[0].id;
    initial.assessment = [
      {
        dimensionId: "overall",
        value: 7,
        rationale:
          "A promising contribution with room for a broader evaluation.",
      },
      {
        dimensionId: "confidence",
        value: 4,
        rationale: "The methods and experiments are clearly presented.",
      },
    ];
    initial.outputs = {
      review: Object.entries(samples)
        .map(
          ([id, points]) =>
            `## ${REVIEW_STEPS.find((step) => step.id === id)!.label}\n\n${points.join("\n\n")}`,
        )
        .join("\n\n"),
      trace:
        "# Demo review history\n\nThe reviewer accepted the summary and identified strengths, weaknesses, and questions. One proposed revision remains to be considered.",
      sourceRevision: 0,
      stale: true,
      edited: false,
    };
  }
  const saved = localStorage.getItem(storageKey);
  const state: ReviewWorkflow = saved ? JSON.parse(saved) : initial;
  let requestCount = 0;
  let delay = 200;
  let failNext = false;
  const canceled = new Set<string>();
  const exports: { kind: string; content: string }[] = [];
  const clone = () => structuredClone(state);
  const save = () => {
    localStorage.setItem(storageKey, JSON.stringify(state));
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
      return state.dimensions.every((dim) =>
        state.assessment.some(
          (score) => score.dimensionId === dim.id && score.value !== null,
        ),
      );
    const data = state.steps.find((item) => item.id === step)!;
    return (
      data.skipped ||
      (data.points.length > 0 && data.points.every(isResolvedPoint))
    );
  };
  const newConversation = (step: ReviewStep) => {
    const data = state.steps.find((item) => item.id === step)!;
    const conversations = (data.conversations ??= []);
    const id = crypto.randomUUID();
    conversations.push({
      id,
      title: `${REVIEW_STEPS.find((item) => item.id === step)!.label} chat ${conversations.length + 1}`,
      createdAt: new Date().toISOString(),
      draft: "",
    });
    data.selectedConversationId = id;
  };
  const ensureConversation = (step: ReviewStep) => {
    if (!state.steps.find((item) => item.id === step)?.conversations?.length)
      newConversation(step);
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
      ensureConversation("strongPoints");
      state.viewingPointId = state.steps[1].points[0]?.id ?? null;
    };
    switch (action.type) {
      case "deletePoint": {
        const data = state.steps.find((step) =>
          step.points.some((point) => point.id === action.pointId),
        );
        if (
          !data ||
          !["strongPoints", "weakPoints", "questions"].includes(data.id)
        )
          throw new Error("Point cannot be deleted");
        const index = data.points.findIndex(
          (point) => point.id === action.pointId,
        );
        if (index < 0) throw new Error("Point not found");
        data.points.splice(index, 1);
        if (state.viewingPointId === action.pointId)
          state.viewingPointId =
            (data.points[index] ?? data.points[data.points.length - 1])?.id ??
            null;
        break;
      }
      case "newConversation":
        newConversation(action.step);
        break;
      case "selectConversation":
        state.steps.find(
          (item) => item.id === action.step,
        )!.selectedConversationId = action.conversationId;
        break;
      case "setConversationDraft":
        state.steps
          .find((item) => item.id === action.step)!
          .conversations!.find(
            (chat) => chat.id === action.conversationId,
          )!.draft = action.text;
        break;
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
        if (action.step !== "summary") ensureConversation(action.step);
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
        ensureConversation(state.currentStep);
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
        state.assessment = state.assessment
          .filter((score) =>
            state.dimensions.some((dim) => dim.id === score.dimensionId),
          )
          .map((score) => {
            const dim = state.dimensions.find(
              (item) => item.id === score.dimensionId,
            )!;
            return {
              ...score,
              value:
                score.value !== null &&
                score.value >= dim.min &&
                score.value <= dim.max
                  ? score.value
                  : null,
            };
          });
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
          conversationId: args.conversationId,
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
