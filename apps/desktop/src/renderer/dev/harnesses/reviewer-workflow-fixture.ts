import { emit } from "@/lib/desktop/event";
import type { ReviewerContext } from "@/hooks/use-reviewer-workflow";
import { REVIEW_GUIDANCE_STAGES } from "../../../reviewer-guidance";
import type { ReviewPaper } from "@/lib/reviewer-evidence";
import {
  REVIEW_STEPS,
  assessmentHasScores,
  hasAssistantCheck,
  isListedPoint,
  isResolvedPoint,
  reviewStageStatus,
  scaleValueAt,
  scaleValueCount,
  type ReviewAction,
  type ReviewPoint,
  type ReviewStep,
  type ReviewSource,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";

const STORAGE_KEY = "catalex-reviewer-workflow-harness-summary-progress";

const stageHeading = (id: ReviewStep) =>
  REVIEW_GUIDANCE_STAGES.find((stage) => stage.id === id)!.reviewHeading;
const stageDocuments = (state: ReviewWorkflow) =>
  state.steps.filter(({ id }) => id !== "assessment" && id !== "review");
const capitalize = (word: string) => word[0].toUpperCase() + word.slice(1);
const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

export function fixtureMissing(state: ReviewWorkflow) {
  const missing = [
    ...(state.summary.phase === "completed" ? [] : ["completed Summary"]),
    ...stageDocuments(state).flatMap(({ id, points }) => {
      const count = points.filter((point) => !isResolvedPoint(point)).length;
      return count
        ? [
            `${count} unresolved point${count === 1 ? "" : "s"} in ${stageHeading(id)}`,
          ]
        : [];
    }),
    ...state.dimensions
      .filter(
        ({ id }) =>
          !state.assessment.some(
            (score) => score.dimensionId === id && score.value !== null,
          ),
      )
      .map(({ label }) => `${label} score`),
  ];
  return missing.length ? `Missing: ${missing.join(", ")}` : null;
}

function renderFixtureOutputs(state: ReviewWorkflow) {
  const allScores = [
    ...state.assessment,
    ...state.dimensions
      .filter(
        ({ id }) => !state.assessment.some((score) => score.dimensionId === id),
      )
      .map(({ id }) => ({ dimensionId: id, value: null, rationale: "" })),
  ];
  const scores = allScores
    .map(({ dimensionId, value, rationale }) => {
      const scale = state.dimensions.find(({ id }) => id === dimensionId)!;
      const rating =
        value === null
          ? "Not scored"
          : `${value} / ${scaleValueAt(scale, scaleValueCount(scale) - 1)}`;
      return `- ${scale.label}: ${rating}${rationale ? ` — ${rationale.replace(/\n/g, "\n  ")}` : ""}`;
    })
    .join("\n");
  const assessment = `## Assessment\n\n${scores}`;
  const stages = stageDocuments(state);
  const review = [
    ...stages.map(
      ({ id, points }) =>
        `## ${stageHeading(id)}\n\n${points.find((point) => isListedPoint(point) && isResolvedPoint(point))?.finalText ?? "None provided."}`,
    ),
    assessment,
  ].join("\n\n");
  let trace = `# Deliberation trace\n\nReview: ${state.reviewId}\n\nPaper: ${state.mainPdf}\n`;
  for (const { id, points } of stages) {
    trace += `\n## ${stageHeading(id)}\n`;
    for (const [index, point] of points.entries()) {
      trace += `\n### Point ${index + 1}\n\nOrigin: ${capitalize(point.proposedBy)}\n\nResolution: ${capitalize(point.status)}\n`;
      if (point.originalText)
        trace += `\nHuman original:\n\n${quote(point.originalText)}\n`;
      if (point.proposedText !== null)
        trace += `\nProposed text:\n\n${quote(point.proposedText)}\n`;
      for (const message of point.discussion)
        trace += `\n${capitalize(message.role)} (${message.at}):\n\n${quote(message.text)}\n`;
      if (point.finalText !== null)
        trace += `\nFinal text:\n\n${quote(point.finalText)}\n`;
    }
  }
  trace += `\n${assessment}\n\n## Recorded events\n`;
  for (const { at, actor, kind, pointId, detail } of state.events) {
    const fields = Object.entries(detail as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
      .filter(
        ([key]) =>
          !["system", "context", "sources", "sourceOrigin"].includes(key),
      );
    trace += `\n- ${at} · ${capitalize(actor)} · ${kind}${pointId ? ` · ${pointId}` : ""}\n\n${quote(JSON.stringify(Object.fromEntries(fields)))}\n`;
  }
  return { review, trace, missing: fixtureMissing(state) };
}

/** In-memory IPC fixture; native transition/persistence rules have separate Rust tests. */
export function createReviewerWorkflowFixture({
  demo = false,
}: {
  demo?: boolean;
} = {}) {
  const storageKey = demo ? `${STORAGE_KEY}-demo-all-v3` : STORAGE_KEY;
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
        step: 1,
      },
      {
        id: "confidence",
        label: "Confidence",
        min: 1,
        max: 5,
        step: 1,
      },
    ],
    assessment: [],
    assessmentDone: false,
    events: [],
    reviewDone: false,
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
      const lines = samples[data.id];
      if (!lines) continue;
      const text =
        lines.length === 1
          ? lines[0]
          : lines.map((line) => `- ${line}`).join("\n");
      data.points = [
        {
          id: `demo-${data.id}`,
          revision: 0,
          done: true,
          originalText: text,
          submittedText: text,
          proposedBy: "human",
          status: "keptOriginal",
          aiResponse: "This is a useful point to include in your review.",
          proposedText: null,
          finalText: text,
          discussion: [],
          discussionDraft: "",
        },
      ];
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
        },
      });
    }
    const revision = initial.steps[2].points[0];
    revision.done = false;
    revision.status = "aiResponded";
    revision.finalText = null;
    revision.proposedText = revision.originalText.replace(
      "The paper does not fully discuss computational cost at larger scales.",
      "The paper would benefit from an analysis of runtime and memory usage as document size increases.",
    );
    initial.unlockedSteps = REVIEW_STEPS.map(({ id }) => id);
    initial.summary = { phase: "completed", view: "discussion" };
    initial.viewingPointId = initial.steps[0].points[0].id;
    initial.assessmentDone = true;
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
  }
  const saved = localStorage.getItem(storageKey);
  let state: ReviewWorkflow & { currentStep?: ReviewStep } = saved
    ? JSON.parse(saved)
    : initial;
  let requestCount = 0;
  let delay = 200;
  let failNext = false;
  const canceled = new Set<string>();
  const exports: { kind: string; content: string }[] = [];
  const clone = () => {
    const workflow = structuredClone(state);
    delete workflow.outputs;
    if (
      workflow.viewingStep === "review" &&
      workflow.unlockedSteps.includes("review")
    )
      workflow.outputs = renderFixtureOutputs(workflow);
    return workflow;
  };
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
  const add = (step: ReviewStep, text: string) => {
    const point: ReviewPoint = {
      id: crypto.randomUUID(),
      revision: 0,
      done: false,
      originalText: text,
      submittedText: null,
      proposedBy: "human",
      status: "drafting",
      aiResponse: "",
      proposedText: null,
      finalText: null,
      discussion: [],
      discussionDraft: "",
    };
    const data = state.steps.find((item) => item.id === step)!;
    if (data.points.some(isListedPoint))
      throw new Error("This step accepts one point");
    data.points.push(point);
    state.viewingStep = step;
    state.viewingPointId = point.id;
    return point;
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
    if (!state.unlockedSteps.includes(step)) return;
    if (!state.steps.find((item) => item.id === step)?.conversations?.length)
      newConversation(step);
  };
  const update = (expectedRevision: number, action: ReviewAction) => {
    if (state.revision !== expectedRevision)
      throw new Error(
        "The review changed; reload it before saving your changes",
      );
    if ("step" in action && action.type !== "view")
      requireUnlocked(action.step);

    switch (action.type) {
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
        state.viewingPointId =
          state.steps[0].points.find(isListedPoint)?.id ?? null;
        break;
      case "setStageDone":
      case "submitPoint": {
        const point = find(action.pointId);
        const summary = state.steps[0].points.includes(point);
        if (action.type === "setStageDone") {
          const resolved = isResolvedPoint(point);
          if (!isListedPoint(point) || (!resolved && point.proposedText))
            throw new Error("Settle the suggested wording first");
          point.done = action.done;
          if (summary)
            state.summary.phase = action.done ? "completed" : "discussion";
          if (!action.done || resolved) break;
          point.status = "keptOriginal";
          point.finalText = point.originalText;
          point.revision++;
        }
        if (summary) {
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
          });
          point.revision++;
        }
        break;
      }
      case "setDiscussionDraft":
        find(action.pointId).discussionDraft = action.text;
        break;
      case "view": {
        state.viewingStep = action.step;
        if (action.step !== "summary") ensureConversation(action.step);
        state.viewingPointId =
          state.steps
            .find((step) => step.id === action.step)
            ?.points.find(isListedPoint)?.id ?? null;
        break;
      }
      case "addPoint":
        add(action.step, action.text);
        break;
      case "editPoint": {
        const point = find(action.pointId);
        const clear = !action.text.trim();
        if (state.steps[0].points.includes(point)) {
          if (clear) state.summary = { phase: "writing", view: "writing" };
          else if (state.summary.phase === "completed")
            state.summary.phase = "discussion";
        }
        if (clear && state.viewingPointId === point.id)
          state.viewingPointId = null;
        Object.assign(point, {
          ...(clear ? {} : { originalText: action.text, proposedBy: "human" }),
          done: false,
          status: clear ? "discarded" : "drafting",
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
        });
        point.revision++;
        point.status = "discussing";
        point.done = false;
        point.finalText = null;
        break;
      }
      case "resolvePoint": {
        const point = find(action.pointId);
        if (state.steps[0].points.includes(point)) {
          if (state.summary.phase === "writing" || !hasAssistantCheck(point))
            throw new Error("Check your summary before choosing its wording");
          if (action.resolution === "skipped")
            throw new Error("The summary cannot be skipped");
        }
        if (
          action.resolution === "keptOriginal" &&
          point.proposedBy !== "human"
        )
          throw new Error("This suggestion has no human original");
        point.status = action.resolution;
        point.done = false;
        point.finalText =
          action.resolution === "accepted"
            ? (action.finalText ?? point.proposedText)
            : action.resolution === "keptOriginal"
              ? point.originalText
              : null;
        point.revision++;
        if (
          action.resolution === "skipped" &&
          state.viewingPointId === point.id
        )
          state.viewingPointId = null;
        break;
      }
      case "configureAssessment": {
        requireUnlocked("assessment");
        const previous = state.dimensions;
        if (
          JSON.stringify(state.dimensions) !== JSON.stringify(action.dimensions)
        )
          state.assessmentDone = false;
        state.dimensions = action.dimensions;
        state.assessment = state.assessment
          .filter((score) =>
            state.dimensions.some((dim) => dim.id === score.dimensionId),
          )
          .map((score) => {
            const dim = state.dimensions.find(
              (item) => item.id === score.dimensionId,
            )!;
            const old = previous.find(({ id }) => id === dim.id);
            const sameGrid =
              old?.min === dim.min &&
              old.max === dim.max &&
              old.step === dim.step;
            return { ...score, value: sameGrid ? score.value : null };
          });
        break;
      }
      case "setAssessment":
        requireUnlocked("assessment");
        state.assessmentDone = false;
        state.assessment = action.scores;
        break;
      case "setAssessmentDone":
        requireUnlocked("assessment");
        if (!assessmentHasScores(state))
          throw new Error(
            "Score every dimension before setting the assessment status",
          );
        state.assessmentDone = action.done;
        break;
      case "setReviewDone": {
        requireUnlocked("review");
        const missing = fixtureMissing(state);
        if (action.done && missing) throw new Error(missing);
        state.reviewDone = action.done;
        break;
      }
    }
    if (
      ![
        "view",
        "viewSummary",
        "newConversation",
        "selectConversation",
        "setConversationDraft",
        "setDiscussionDraft",
        "setReviewDone",
      ].includes(action.type)
    )
      state.reviewDone = false;
    unlockSteps();
    if (action.type !== "setReviewDone") event(action.type, action);
    state.revision++;
    return save();
  };
  const agent = async (
    args: Record<string, any> & {
      paperFiles: ReviewPaper[];
      contexts?: ReviewerContext[];
    },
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
    const contexts = (args.contexts ?? []).map((context) =>
      context.kind === "reviewText"
        ? { kind: context.kind, label: context.label, file: context.file }
        : context,
    );
    if (contexts.length > 20)
      throw new Error("Too many reviewer contexts (maximum 20)");
    if (
      contexts.some(
        (context) =>
          "text" in context &&
          new TextEncoder().encode(context.text).length > 20_000,
      )
    )
      throw new Error("Reviewer context text exceeds 20,000 bytes");
    const heading = REVIEW_GUIDANCE_STAGES.find(
      (item) => item.id === step,
    )!.reviewHeading;
    const task =
      args.operation === "suggest"
        ? `Find gaps in my ${heading} against the paper.`
        : args.operation === "discuss"
          ? (point?.discussion
              .filter((message) => message.role === "human")
              .pop()?.text ?? args.text)
          : `Check my ${heading.toLowerCase()} against the paper.`;
    await emit("reviewer-agent-request", {
      requestId: args.requestId,
      task,
      contexts,
    });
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
    };
    const sources: ReviewSource[] = [];
    const cite = (paper: ReviewPaper) => {
      const quote = "Your abstract here.";
      const page = paper.pages.find(({ text }) => text.includes(quote));
      if (!page) throw new Error("The fixture source must be in the PDF");
      const reference = `<ref file="${paper.file}" page="${page.page}">${quote}</ref>`;
      result.response += ` ${reference}`;
      sources.push({
        id: crypto.randomUUID(),
        documentRevision: paper.documentRevision,
        file: paper.file,
        page: page.page,
        quote,
      });
      if (new URLSearchParams(window.location.search).has("unlocatedSource")) {
        const missing = "A passage without matching glyphs.";
        result.response += ` <ref file="${paper.file}" page="${page.page}">${missing}</ref>`;
        sources.push({
          id: crypto.randomUUID(),
          documentRevision: paper.documentRevision,
          file: paper.file,
          page: page.page,
          quote: missing,
        });
      }
      return reference;
    };
    const record = () =>
      event(
        "agentExchange",
        {
          requestId: args.requestId,
          conversationId: args.conversationId,
          task,
          contexts,
          response: result.response,
          proposedText: result.proposedText,
          points: result.points,
          sources,
          error: null,
        },
        args.pointId,
      );
    if (args.operation === "suggest") {
      result.response = "Two additional points may be worth considering.";
      result.points = [
        "Consider whether the evaluation supports the central claim.",
        "Consider whether the results hold across all datasets.",
      ];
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
        const firstReference = cite(args.paperFiles[0]);
        if (args.paperFiles[1]) {
          result.response +=
            " The supplement also leaves the abstract as a placeholder.";
          cite(args.paperFiles[1]);
        }
        if (
          new URLSearchParams(window.location.search).has("repeatedReference")
        )
          result.response += ` The main paper still needs an abstract. ${firstReference}`;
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
              "The compute costs are unclear.",
              "The paper leaves compute costs unclear.",
            )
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
      point.done = false;
      point.finalText = null;
      point.revision++;
      point.discussion.push({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        role: "assistant",
        text: result.response,
      });
    }
    record();
    if (point) event("agentResult", result, point.id);
    state.reviewDone = false;
    unlockSteps();
    state.revision++;
    return { requestId: args.requestId, workflow: save(), result, sources };
  };
  return {
    load: clone,
    replace: (workflow: ReviewWorkflow) => {
      const { outputs: _, ...source } = workflow;
      state = source;
    },
    update,
    agent,
    setMainPdf: (file: string) => {
      state.mainPdf = file;
    },
    cancel: (id: string) => {
      canceled.add(id);
    },
    export: (kind: "review" | "trace", workflow = state) => {
      const output = renderFixtureOutputs(workflow);
      if (output.missing) throw new Error(output.missing);
      exports.push({ kind, content: output[kind] });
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
