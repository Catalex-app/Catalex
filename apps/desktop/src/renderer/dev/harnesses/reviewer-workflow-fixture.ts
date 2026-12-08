import { REVIEW_GUIDANCE_STAGES } from "../../../reviewer-guidance";
import type { SharedSessionPayload } from "@/stores/agent-chat-store";
import {
  REVIEW_EXPORT_HINT,
  REVIEW_STEPS,
  assessmentHasScores,
  isTextStage,
  reviewStageStatus,
  scaleValueAt,
  scaleValueCount,
  type ReviewAction,
  type ReviewStageProposal,
  type ReviewStep,
  type ReviewWorkflow,
  type TraceDisclosure,
} from "@/lib/reviewer-workflow";

const STORAGE_KEY = "catalex-reviewer-workflow-harness-summary-progress";

const proposedWording: Partial<Record<ReviewStep, [string, string]>> = {
  summary: [
    "The authors evaluate a document analysis method on several datasets.",
    "The evaluation also reports the cost of running the method.",
  ],
  strongPoints: [
    "The paper describes the method clearly enough to follow each step.",
    "The comparisons help put the reported gains in context.",
  ],
  weakPoints: [
    "The evaluation covers too few datasets to establish broad applicability.",
    "An additional dataset from a different domain would make the results more informative.",
  ],
  questions: [
    "How well does the method transfer to documents from unseen domains?",
    "Does the reported improvement hold across document lengths?",
  ],
  feedback: [
    "Please explain the main limitations and describe how the evaluation was configured.",
    "Include the dataset selection criteria so readers can assess coverage.",
  ],
};

const stageGuidance = (id: ReviewStep) =>
  REVIEW_GUIDANCE_STAGES.find((stage) => stage.id === id)!;
const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

const emptyTextSteps = (state: ReviewWorkflow) =>
  state.steps
    .filter((stage) => !stageGuidance(stage.id).optional && !stage.text.trim())
    .map(({ id }) => id);

export const fixtureMissing = (state: ReviewWorkflow) =>
  reviewStageStatus(
    { ...state, emptyTextSteps: emptyTextSteps(state) },
    "review",
  ) === "complete"
    ? null
    : REVIEW_EXPORT_HINT;

function renderFixtureOutputs(
  state: ReviewWorkflow,
  chats: SharedSessionPayload[],
) {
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
  const stages = state.steps;
  const review = [
    ...stages.flatMap((stage) => {
      const { optional, reviewHeading } = stageGuidance(stage.id);
      const text = stage.text.trim() ? stage.text : "";
      return optional && !text
        ? []
        : [`## ${reviewHeading}\n\n${text || "None provided."}`];
    }),
    assessment,
  ].join("\n\n");
  return { review, trace: fixtureTrace(state, chats) };
}

// Browser-only IPC substitute. Native tests verify the production projection and export.
function fixtureTrace(
  state: ReviewWorkflow,
  sessions: SharedSessionPayload[],
): TraceDisclosure {
  const record: string[][] = [];
  const models = new Set<string>();
  const summarize = (stage: ReviewStep) => {
    const label = stageGuidance(stage).label;
    const chats = sessions.filter((chat) => chat.reviewStage === stage);
    const stageModels = new Set<string>();
    let consultations = 0;
    for (const chat of chats) {
      let prompt: string | undefined;
      let at: number | undefined;
      let replies: string[] = [];
      const finish = () => {
        if (!prompt) return;
        record.push([
          `${label} · ${chat.title}${at === undefined ? "" : ` · ${new Date(at).toISOString()}`}`,
          `Reviewer\n${prompt}`,
          ...(replies.length ? [`Assistant\n${replies.join("\n\n")}`] : []),
        ]);
        if (replies.length) {
          consultations++;
          const model =
            chat.last_codex_model ??
            chat.last_claude_model ??
            chat.last_pi_model ??
            (chat.last_provider === "codex" ? "Codex" : chat.last_provider);
          if (model) {
            stageModels.add(model);
            models.add(model);
          }
        }
      };
      for (const message of chat.messages) {
        const text = message.message?.content
          ?.flatMap((block) =>
            block.type === "text" && block.text ? [block.text] : [],
          )
          .join("\n\n");
        if (!text) continue;
        if (message.type === "user") {
          finish();
          prompt = text;
          at = message.sentAt;
          replies = [];
        } else if (message.type === "assistant") {
          replies.push(text);
          at = message.roundCompletedAt ?? at;
        }
      }
      finish();
    }
    return {
      label,
      chats: chats.length,
      consultations,
      models: [...stageModels],
    };
  };
  const discussion = summarize("freeDiscussion");
  const stages = state.steps.flatMap((stage) => {
    const use = summarize(stage.id);
    const text = stage.text.trim() ? stage.text : "";
    if (stageGuidance(stage.id).optional && !text && !use.chats) return [];
    const first = state.events.find(
      ({ step, kind }) => step === stage.id && kind === "stageFirstDraft",
    );
    return [
      {
        ...use,
        first:
          first?.actor === "human"
            ? "Reviewer"
            : first?.actor === "assistant"
              ? "Assistant"
              : text
                ? "Unknown"
                : "Not started",
      },
    ];
  });
  const first = stages.filter((stage) => stage.first === "Reviewer").length;
  const consultations = stages.reduce(
    (total, stage) => total + stage.consultations,
    discussion.consultations,
  );
  const use = consultations
    ? `I consulted an AI assistant (${[...models].join(", ")}) ${consultations} ${consultations === 1 ? "time" : "times"}.`
    : "I had no recorded assistant consultations in this review.";
  const scored = state.assessment.some(({ value }) => value !== null);
  return {
    free_discussion: `Free Discussion: ${chatCounts(discussion)}`,
    statement: `I wrote the first draft of ${first === stages.length ? "every section" : `${first} of ${stages.length} sections`}. ${use} ${scored ? "I set the scores entered in Assessment." : "I have not entered scores yet."}`,
    overview: [`${first} of ${stages.length}`, String(consultations)],
    models: [...models],
    stages,
    record,
    scores: `${scored ? "Set by the reviewer." : "No scores entered yet."} The assistant is unavailable in Assessment.`,
  };
}

function chatCounts({
  chats,
  consultations,
}: {
  chats: number;
  consultations: number;
}) {
  return `${chats} ${chats === 1 ? "chat" : "chats"} · ${consultations} ${consultations === 1 ? "exchange" : "exchanges"}`;
}

function fixtureTraceMarkdown(trace: TraceDisclosure) {
  const [first, consultations] = trace.overview;
  return `${[
    "# Trace",
    [
      `- Sections drafted by the reviewer: ${first}`,
      `- Consultations: ${consultations}`,
      ...(trace.models.length ? [`- Models: ${trace.models.join(", ")}`] : []),
      `- ${trace.free_discussion}`,
    ].join("\n"),
    "## Statement",
    trace.statement,
    ...trace.stages.flatMap((row) => [
      `## ${row.label}`,
      [
        `- First draft: ${row.first}`,
        `- ${chatCounts(row)}`,
        ...(row.models.length ? [`- Models: ${row.models.join(", ")}`] : []),
      ].join("\n"),
    ]),
    "## Scores",
    trace.scores,
    "## Full record",
    trace.record
      .map(([heading, ...parts]) =>
        [`### ${heading}`, ...parts.map(quote)].join("\n\n"),
      )
      .join("\n\n") || "No exchanges recorded.",
  ].join("\n\n")}\n`;
}

/** In-memory IPC fixture; native transition/persistence rules have separate Rust tests. */
export function createReviewerWorkflowFixture({
  demo = false,
  savedChats = () => [],
}: {
  demo?: boolean;
  savedChats?: (roundId: string) => SharedSessionPayload[];
} = {}) {
  const storageKey = demo ? `${STORAGE_KEY}-demo-all-v6` : STORAGE_KEY;
  const initial: ReviewWorkflow = {
    version: 1,
    reviewId: "review-fixture",
    reviewerProjectId: "reviewer-project-fixture",
    mainPdf: "paper.pdf",
    revision: 0,
    emptyTextSteps: [],
    viewingStep: "summary",
    steps: REVIEW_STEPS.filter(({ id }) => isTextStage(id)).map(({ id }) => ({
      id,
      text: "",
      done: false,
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
  };
  const demoChats: SharedSessionPayload[] = [];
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
      const lines = samples[data.id];
      if (!lines) continue;
      data.text =
        lines.length === 1
          ? lines[0]
          : lines.map((line) => `- ${line}`).join("\n");
      data.done = data.id !== "weakPoints";
      initial.events.push({
        id: `first-draft-${data.id}`,
        at: createdAt,
        actor: "human",
        kind: "stageFirstDraft",
        step: data.id,
        detail: null,
      });
      demoChats.push({
        shared_session_id: `demo-chat-${data.id}`,
        title: "Chat 1",
        reviewStage: data.id,
        last_modified: Math.floor(new Date(createdAt).getTime() / 1000),
        last_provider: "codex",
        messages: [
          {
            type: "user",
            sentAt: new Date(createdAt).getTime(),
            message: {
              content: [
                {
                  type: "text",
                  text: `Check my ${label.toLowerCase()} against the paper.`,
                },
              ],
            },
          },
          {
            type: "assistant",
            provider: "codex",
            message: {
              content: [
                {
                  type: "text",
                  text: "This is a useful point to include in your review.",
                },
              ],
            },
          },
        ],
      });
    }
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
  let state: ReviewWorkflow = saved ? JSON.parse(saved) : initial;
  const exports: { kind: string; content: string }[] = [];
  const clone = () => {
    const workflow = structuredClone(state);
    delete workflow.outputs;
    workflow.emptyTextSteps = emptyTextSteps(workflow);
    if (
      (workflow.viewingStep === "review" || workflow.viewingStep === "trace") &&
      reviewStageStatus(workflow, workflow.viewingStep) !== "locked"
    )
      workflow.outputs = renderFixtureOutputs(
        workflow,
        savedChats(workflow.reviewId),
      );
    return workflow;
  };
  const save = () => {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return clone();
  };
  const event = (
    kind: string,
    detail: unknown,
    step = state.viewingStep,
    actor = "human",
  ) => {
    state.events.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      actor,
      kind,
      step,
      detail,
    });
  };
  const requireUnlocked = (id: ReviewStep) => {
    if (reviewStageStatus(state, id) === "locked")
      throw new Error("Start Summary first");
  };
  const findStage = (step: ReviewStep) => {
    requireUnlocked(step);
    const stage = state.steps.find(({ id }) => id === step);
    if (!stage) throw new Error("This step does not accept text");
    return stage;
  };
  const update = (expectedRevision: number, action: ReviewAction) => {
    if (state.revision !== expectedRevision)
      throw new Error(
        "The review changed; reload it before saving your changes",
      );
    switch (action.type) {
      case "view":
        state.viewingStep = action.step;
        break;
      case "setStageText": {
        const stage = findStage(action.step);
        if (
          !stage.text.trim() &&
          action.text.trim() &&
          !state.events.some(
            ({ kind, step }) => kind === "stageFirstDraft" && step === stage.id,
          )
        )
          event("stageFirstDraft", null, stage.id);
        if (stage.text !== action.text) stage.done = false;
        stage.text = action.text;
        break;
      }
      case "setStageDone": {
        const stage = findStage(action.step);
        if (!stage.text.trim()) throw new Error("Enter some text first");
        stage.done = action.done;
        event("stageDoneChanged", { done: action.done }, stage.id);
        break;
      }
      case "stageProposalSettled": {
        const stage = state.steps.find(({ id }) => id === action.step);
        if (!stage) throw new Error("This step does not accept text");
        if (action.outcome === "accepted" && action.textChanged) {
          stage.done = false;
          if (
            action.previouslyEmpty &&
            stage.text.trim() &&
            !state.events.some(
              ({ kind, step }) =>
                kind === "stageFirstDraft" && step === stage.id,
            )
          )
            event("stageFirstDraft", null, stage.id, "assistant");
        }
        event(
          "stageProposalSettled",
          { outcome: action.outcome },
          stage.id,
          "assistant",
        );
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
        event("assessmentConfigured", action, "assessment");
        break;
      }
      case "setAssessment":
        requireUnlocked("assessment");
        state.assessmentDone = false;
        state.assessment = action.scores;
        event("assessmentEntered", action, "assessment");
        break;
      case "setAssessmentDone":
        requireUnlocked("assessment");
        if (!assessmentHasScores(state))
          throw new Error(
            "Score every dimension before setting the assessment status",
          );
        state.assessmentDone = action.done;
        event("stageDoneChanged", { done: action.done }, "assessment");
        break;
    }
    state.revision++;
    return save();
  };
  return {
    initial: () => structuredClone(initial),
    load: clone,
    replace: (workflow: ReviewWorkflow) => {
      const { outputs: _, ...source } = workflow;
      state = source;
    },
    update,
    stageProposals: (steps: readonly string[]): ReviewStageProposal[] =>
      state.steps.flatMap(({ id: step, text: original }) => {
        const wording = proposedWording[step];
        if (!steps.includes(step) || !wording || !original.trim()) return [];
        const [reworded, added] = wording;
        const proposed = original.replace(
          /^(- )?[^.!?\n]+[.!?]/,
          (_, bullet = "") => `${bullet}${reworded}`,
        );
        const separator = original.startsWith("- ") ? "\n- " : "\n\n";
        return [{ step, original, proposed: proposed + separator + added }];
      }),
    acceptStageProposal: ({ step, proposed }: ReviewStageProposal) =>
      update(state.revision, { type: "setStageText", step, text: proposed }),
    demoChats,
    setMainPdf: (file: string) => {
      state.mainPdf = file;
    },
    export: (kind: "review" | "trace", workflow = state) => {
      const output = renderFixtureOutputs(
        workflow,
        savedChats(workflow.reviewId),
      );
      const missing = fixtureMissing(workflow);
      if (missing) throw new Error(missing);
      exports.push({
        kind,
        content:
          kind === "trace" ? fixtureTraceMarkdown(output.trace) : output.review,
      });
    },
    inspect: () => ({
      workflow: clone(),
      exports: structuredClone(exports),
    }),
  };
}
