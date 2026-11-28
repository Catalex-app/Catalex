import type { ReviewEvidence } from "@/components/reviewer-annotations";
import type { ReviewPaper } from "@/lib/reviewer-evidence";
import {
  REVIEW_STEPS,
  hasAssistantCheck,
  isListedPoint,
  isResolvedPoint,
  reviewStageStatus,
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
    unlockedSteps: ["summary"],
    viewingStep: "summary",
    viewingPointId: null,
    summary: { phase: "writing", view: "writing" },
    steps: REVIEW_STEPS.map(({ id }) => ({
      id,
      points: [],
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
    initial.unlockedSteps = REVIEW_STEPS.map(({ id }) => id);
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
  const state: ReviewWorkflow & { currentStep?: ReviewStep } = saved
    ? JSON.parse(saved)
    : initial;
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
  const requireUnlocked = (id: ReviewStep) => {
    if (!state.unlockedSteps.includes(id)) {
      const stage = REVIEW_STEPS.find((step) => step.id === id)!;
      const labels = stage.requires.map(
        (required) => REVIEW_STEPS.find((step) => step.id === required)!.label,
      );
      throw new Error(`Finish ${labels.join(" and ")} first`);
    }
  };
  const find = (id: string) => {
    for (const stage of state.steps) {
      const point = stage.points.find((item) => item.id === id);
      if (point) {
        requireUnlocked(stage.id);
        return point;
      }
    }
    throw new Error("Point not found");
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
    if (
      (step === "summary" || step === "feedback") &&
      data.points.some(isListedPoint)
    )
      throw new Error("This step accepts one point");
    data.points.push(point);
    state.viewingStep = step;
    state.viewingPointId = point.id;
    return point;
  };
  const finishSummary = () => {
    const point = state.steps[0].points[0];
    if (
      state.summary.phase === "discussion" &&
      point &&
      hasAssistantCheck(point) &&
      isListedPoint(point) &&
      isResolvedPoint(point)
    )
      state.summary.phase = "completed";
  };
  const unlockSteps = () => {
    for (const step of REVIEW_STEPS) {
      if (
        !state.unlockedSteps.includes(step.id) &&
        step.requires.every((id) => reviewStageStatus(state, id) === "done")
      )
        state.unlockedSteps.push(step.id);
    }
  };
  if (state.currentStep) {
    const index = REVIEW_STEPS.findIndex(
      (step) => step.id === state.currentStep,
    );
    state.unlockedSteps = REVIEW_STEPS.slice(0, index + 1).map(({ id }) => id);
    delete state.currentStep;
    for (const step of state.steps as (ReviewWorkflow["steps"][number] & {
      skipped?: boolean;
    })[])
      delete step.skipped;
    finishSummary();
    unlockSteps();
    save();
  }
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
    if ("step" in action) requireUnlocked(action.step);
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
        requireUnlocked(data.id);
        data.points.splice(index, 1);
        if (state.viewingPointId === action.pointId)
          state.viewingPointId =
            data.points.slice(index).find(isListedPoint)?.id ??
            data.points.slice(0, index).reverse().find(isListedPoint)?.id ??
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
      case "submitPoint": {
        const point = find(action.pointId);
        if (state.steps[0].points.includes(point)) {
          if (state.summary.phase === "writing")
            state.summary.phase = "discussion";
          state.summary.view = "discussion";
        }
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
        state.viewingStep = action.step;
        if (action.step !== "summary") ensureConversation(action.step);
        state.viewingPointId =
          action.pointId ??
          state.steps
            .find((step) => step.id === action.step)
            ?.points.find(isListedPoint)?.id ??
          null;
        break;
      }
      case "addPoint":
        add(action.step, action.text);
        break;
      case "addPoints": {
        const [first, ...rest] = action.texts;
        const point = add(action.step, first);
        for (const text of rest) add(action.step, text);
        state.viewingPointId = point.id;
        break;
      }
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
        if (state.steps[0].points.includes(point)) {
          if (state.summary.phase === "writing")
            throw new Error("Check your summary before discussing it");
          state.summary = { phase: "discussion", view: "discussion" };
        }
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
        point.finalText = null;
        break;
      }
      case "resolvePoint": {
        const point = find(action.pointId);
        if (state.steps[0].points.includes(point)) {
          if (state.summary.phase === "writing" || !hasAssistantCheck(point))
            throw new Error("Check your summary before choosing its wording");
          if (
            action.resolution === "skipped" ||
            action.resolution === "discarded"
          )
            throw new Error("The summary cannot be skipped or discarded");
        }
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
      case "configureAssessment":
        requireUnlocked("assessment");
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
        requireUnlocked("assessment");
        state.assessment = action.scores;
        break;
      case "generateOutputs": {
        requireUnlocked("review");
        if (reviewStageStatus(state, "summary") !== "done")
          throw new Error("Resolve Summary before generating the review");
        for (const stage of state.steps) {
          if (stage.points.some((point) => !isResolvedPoint(point)))
            throw new Error(
              `Resolve ${REVIEW_STEPS.find((step) => step.id === stage.id)!.label} before generating the review`,
            );
        }
        if (reviewStageStatus(state, "assessment") !== "done")
          throw new Error(
            "Enter a human score for every configured assessment dimension before continuing",
          );
        if (state.outputs?.edited && !action.replaceEdited)
          throw new Error("Your review has manual edits");
        const review = state.steps
          .filter((step) => step.id !== "assessment" && step.id !== "review")
          .map((step) => {
            const text = step.points
              .filter(isListedPoint)
              .map((point) => point.finalText)
              .join("\n\n");
            return `## ${REVIEW_STEPS.find((item) => item.id === step.id)!.label}\n\n${text || "None provided."}`;
          })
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
        requireUnlocked("review");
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
        "newConversation",
        "selectConversation",
        "setConversationDraft",
        "generateOutputs",
        "editOutputs",
        "setDiscussionDraft",
      ].includes(action.type)
    )
      state.outputs.stale = true;
    finishSummary();
    unlockSteps();
    event(action.type, action);
    state.revision++;
    return save();
  };
  const agent = async (
    args: Record<string, any> & { paperFiles: ReviewPaper[] },
    addEvidence: (
      anchor: Omit<ReviewEvidence, "id" | "createdAt" | "updatedAt">,
    ) => string,
  ) => {
    const point = args.pointId ? find(args.pointId) : undefined;
    const step = args.step ?? state.viewingStep;
    requireUnlocked(step);
    const stage = REVIEW_STEPS.find((item) => item.id === step)!;
    if (!stage.hasPrompts)
      throw new Error(
        "Assessment and final judgments belong to the human reviewer",
      );
    const stageDiscussion = args.operation === "discuss" && !point;
    if (stageDiscussion) {
      if (!args.text?.trim()) throw new Error("Enter some text first");
      if (
        !state.events.some(
          (event) =>
            event.kind === "agentExchange" &&
            event.step === step &&
            (event.detail as { conversationId?: string }).conversationId ===
              args.conversationId,
        ) &&
        !args.conversationId?.startsWith("legacy-")
      )
        throw new Error("Use a preset prompt before sending a message");
    }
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
      proposedText: null as string | null,
      points: [] as string[],
      evidence: [] as { file: string; page: number; quote: string }[],
    };
    const evidenceIds: string[] = [];
    const cite = (paper: ReviewPaper) => {
      const quote = "Your abstract here.";
      const page = paper.pages.find(({ text }) => text.includes(quote));
      if (!page) throw new Error("The fixture source must be in the PDF");
      result.evidence.push({ file: paper.file, page: page.page, quote });
      evidenceIds.push(
        addEvidence({
          documentRevision: paper.documentRevision,
          filePath: paper.file,
          page: page.page,
          quote,
          rects: [],
          kind: "assistant",
          text: "",
          pointId: point?.id ?? null,
        }),
      );
    };
    const suggestedPointIds: string[] = [];
    const record = () =>
      event(
        "agentExchange",
        {
          requestId: args.requestId,
          conversationId: args.conversationId,
          task:
            args.operation === "suggest"
              ? `Find gaps in my ${stage.label.toLowerCase()} against the paper.`
              : args.operation === "split"
                ? `Split this into separate review points:\n\n${args.text}`
                : args.operation === "discuss"
                  ? (point?.discussion
                      .filter((message) => message.role === "human")
                      .pop()?.text ?? args.text)
                  : `Check my ${stage.label.toLowerCase()} against the paper:\n\n${point?.originalText}`,
          response: result.response,
          proposedText: result.proposedText,
          points: result.points,
          evidenceIds,
          pointIds: suggestedPointIds,
          error: null,
        },
        args.pointId,
      );
    if (args.operation === "split") {
      result.points = String(args.text)
        .split(/\n+|(?<=\.)\s+/)
        .map((text) => text.trim())
        .filter(Boolean);
    } else if (args.operation === "suggest") {
      result.response = "Two additional points may be worth considering.";
      result.points = [
        "Consider whether the evaluation supports the central claim.",
        "Consider whether the results hold across all datasets.",
      ];
      for (const text of result.points)
        suggestedPointIds.push(add(step, text, true).id);
      state.viewingPointId = suggestedPointIds[0];
    } else if (stageDiscussion) {
      result.response =
        "The paper compares the method across several datasets.";
      result.verdict = "answer";
      cite(args.paperFiles[1] ?? args.paperFiles[0]);
    } else if (point) {
      if (point.revision !== args.pointRevision)
        throw new Error("This point changed during the turn");
      const wording =
        point.proposedBy === "human" ? point.originalText : point.proposedText;
      if (
        args.operation === "critique" &&
        step === "summary" &&
        wording ===
          "The paper presents a method for evaluating document analysis."
      ) {
        result.response =
          "The paper describes a method for evaluating document analysis. Your summary captures that contribution.";
        result.verdict = "noChanges";
      } else if (args.operation === "critique") {
        cite(args.paperFiles[0]);
      } else if (
        /^(?:Suggest improved wording|(?:Please )?(?:reword|rewrite))\b/i.test(
          point.discussion[point.discussion.length - 1]?.text ?? "",
        )
      ) {
        result.response = "Here is a wording suggestion that keeps your point.";
        result.verdict = "answer";
        result.proposedText =
          wording
            ?.replace("presents and evaluates", "introduces and evaluates")
            .replace("uses several datasets", "covers multiple datasets")
            .replace(
              "expand the description of the evaluation",
              "describe the evaluation in more detail",
            ) ?? null;
      }
      point.aiResponse = result.response;
      if (
        result.proposedText !== null ||
        args.operation !== "discuss" ||
        point.proposedBy !== "assistant"
      )
        point.proposedText = result.proposedText;
      point.status = "aiResponded";
      point.finalText = null;
      point.revision++;
      point.evidenceIds = [...new Set([...point.evidenceIds, ...evidenceIds])];
      point.discussion.push({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        role: "assistant",
        text: result.response,
        evidenceIds,
      });
    }
    record();
    if (point) event("agentResult", result, point.id);
    if (state.outputs) state.outputs.stale = true;
    finishSummary();
    unlockSteps();
    state.revision++;
    return { requestId: args.requestId, workflow: save(), result, evidenceIds };
  };
  return {
    load: clone,
    update,
    agent,
    setMainPdf: (file: string) => {
      state.mainPdf = file;
    },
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
