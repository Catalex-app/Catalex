import { emit } from "@/lib/desktop/event";
import type { ReviewerContext } from "@/hooks/use-reviewer-workflow";
import { REVIEW_GUIDANCE_STAGES } from "../../../reviewer-guidance";
import type { ReviewPaper } from "@/lib/reviewer-evidence";
import type { SharedSessionPayload } from "@/stores/agent-chat-store";
import {
  REVIEW_EXPORT_HINT,
  REVIEW_STEPS,
  assessmentHasScores,
  hasAssistantCheck,
  isListedPoint,
  isResolvedPoint,
  isTextStage,
  reviewStageStatus,
  scaleValueAt,
  scaleValueCount,
  type ReviewAction,
  type ReviewPoint,
  type ReviewStep,
  type ReviewSource,
  type ReviewWorkflow,
  type TraceDisclosure,
} from "@/lib/reviewer-workflow";

const STORAGE_KEY = "catalex-reviewer-workflow-harness-summary-progress";

const stageGuidance = (id: ReviewStep) =>
  REVIEW_GUIDANCE_STAGES.find((stage) => stage.id === id)!;
const stageDocuments = (state: ReviewWorkflow) =>
  state.steps.filter(({ id }) => isTextStage(id));
const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

const reviewerStageText = ({ points }: ReviewWorkflow["steps"][number]) =>
  points
    .filter(isListedPoint)
    .map(
      (point) =>
        point.finalText ??
        (point.proposedBy === "human" ? point.originalText : ""),
    )
    .filter((text) => text.trim())
    .join("\n\n");

const emptyTextSteps = (state: ReviewWorkflow) =>
  stageDocuments(state)
    .filter(
      (stage) => !stageGuidance(stage.id).optional && !reviewerStageText(stage),
    )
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
  const stages = stageDocuments(state);
  const review = [
    ...stages.flatMap((stage) => {
      const { optional, reviewHeading } = stageGuidance(stage.id);
      const text = reviewerStageText(stage);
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
  const requests: TraceDisclosure["requests"] = [
    ["Check my draft", 0],
    ["Suggest wording", 0],
    ["Typed question", 0],
  ];
  const kinds = ["feedback", "rewrite", "typed"];
  const record: string[][] = [];
  const turns = new Map<string, ReviewWorkflow["events"][number]>();
  const models = new Set<string>();
  const words = (text: string): string[] =>
    text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  let earlier: string | null = null;
  let total = 0;
  let retained = 0;
  let offered = 0;
  for (const event of state.events.filter(
    ({ kind }) => kind === "agentExchange",
  )) {
    const detail = event.detail as {
      task: string;
      response: string;
      error: string | null;
      proposedText?: string;
      requestId: string;
      requestKind: string;
      presetId?: string;
      provider?: string;
      selectedModel?: string | null;
      selectedModelLabel?: string | null;
      sources?: ReviewSource[];
    };
    const label =
      REVIEW_STEPS.find(({ id }) => id === event.step)?.label ?? "Review";
    record.push([
      `${label} · ${event.at}`,
      ...[
        ["Reviewer", detail.task],
        ["Assistant", detail.response],
        ["Offered wording", detail.proposedText],
        ["Failed", detail.error],
      ].flatMap(([speaker, text]) => (text ? [`${speaker}\n${text}`] : [])),
      ...(detail.sources ?? []).map(
        ({ file, page, quote }) => `${file} · p. ${page}\n${quote}`,
      ),
    ]);
    const kind = kinds.indexOf(detail.requestKind);
    if (
      kind < 0 ||
      !detail.provider ||
      detail.selectedModel === undefined ||
      (!detail.presetId && detail.requestKind !== "typed")
    ) {
      earlier =
        "Some earlier exchanges were recorded without these details and are not counted.";
    } else if (
      !detail.error &&
      detail.response &&
      !turns.has(detail.requestId)
    ) {
      turns.set(detail.requestId, event);
      requests[kind][1]++;
      models.add(
        (detail.selectedModel
          ? detail.selectedModelLabel || detail.selectedModel
          : null) ??
          { claude: "Claude", codex: "Codex", pi: "Pi" }[detail.provider] ??
          detail.provider,
      );
    }
  }
  const stages = stageDocuments(state).flatMap((stage) => {
    const { label, optional } = stageGuidance(stage.id);
    const events = state.events.filter(({ step }) => step === stage.id);
    const currentText = reviewerStageText(stage);
    if (
      optional &&
      !currentText &&
      !events.some(
        ({ kind }) => kind === "agentExchange" || kind === "agentResult",
      )
    )
      return [];
    const stageWords = words(currentText);
    const stageTurns = [...turns.values()].filter(
      ({ step }) => step === stage.id,
    );
    const stageRequests: TraceDisclosure["requests"] = requests.map(
      ([request], i) => [
        request,
        stageTurns.filter(
          ({ detail }) =>
            (detail as { requestKind: string }).requestKind === kinds[i],
        ).length,
      ],
    );
    const accepted: TraceDisclosure["stages"][number]["accepted"] = [];
    const declined: typeof accepted = [];
    const credited: string[] = [];
    const offers = new Map<string, string>();
    for (const event of events.filter(({ kind }) => kind === "agentResult")) {
      const { offerId, proposedText } = event.detail as {
        offerId: string;
        proposedText: string;
      };
      if (turns.has(offerId)) offers.set(offerId, proposedText);
    }
    const count = offers.size;
    offered += count;
    for (const event of events.filter(({ kind }) => kind === "pointResolved")) {
      const { offerId, beforeText, finalText, resolution } = event.detail as {
        offerId: string;
        beforeText: string;
        finalText: string | null;
        resolution: string;
      };
      const proposal = offers.get(offerId);
      if (!proposal || beforeText === undefined) continue;
      offers.delete(offerId);
      if (resolution === "accepted" && finalText) {
        const beforeWords = words(beforeText);
        const proposalWords = words(proposal);
        const added = finalText
          .split(/([\p{L}\p{N}]+)/u)
          .map((text): [string, boolean] => {
            const word = text.toLowerCase();
            const prior = beforeWords.indexOf(word);
            const offered = proposalWords.indexOf(word);
            if (prior !== -1) beforeWords.splice(prior, 1);
            if (offered !== -1) proposalWords.splice(offered, 1);
            if (prior !== -1 || offered === -1) return [text, false];
            credited.push(word);
            return [text, true];
          });
        const additions = added.filter(([, marked]) => marked);
        accepted.push({
          before: beforeText,
          after: added,
          rewritten:
            additions.length > 0 &&
            additions.every(
              ([text]) => !stageWords.includes(text.toLowerCase()),
            ),
        });
      } else if (resolution === "keptOriginal" || resolution === "skipped") {
        declined.push({
          before: proposal,
          after: [[finalText ?? "", false]],
          rewritten: false,
        });
      }
    }
    let stageRetained = 0;
    for (const word of stageWords) {
      const index = credited.indexOf(word);
      if (index !== -1) {
        credited.splice(index, 1);
        stageRetained++;
      }
    }
    total += stageWords.length;
    retained += stageRetained;
    const first = events.some(({ kind }) => kind === "pointAdded")
      ? "Reviewer"
      : stageWords.length
        ? "Unknown"
        : "Not started";
    return [
      {
        label,
        first,
        consultations: stageTurns.length,
        wording: `${accepted.length} of ${count}`,
        requests: stageRequests,
        accepted,
        declined,
        word_count: `${stageRetained} of ${stageWords.length} words`,
        pending: offers.size,
      },
    ];
  });
  const accepted = stages.reduce(
    (count, stage) => count + stage.accepted.length,
    0,
  );
  const first = stages.filter(({ first }) => first === "Reviewer").length;
  const percentage = total ? `${Math.round((100 * retained) / total)}%` : "—";
  const scored = state.assessment.some(({ value }) => value !== null);
  const wording = !offered
    ? ""
    : accepted
      ? ` I accepted ${accepted} of ${offered} recorded wording suggestions.`
      : ` I accepted none of the ${offered} recorded wording suggestions.`;
  const chats = sessions.filter(
    (chat) => chat.reviewStage === "freeDiscussion",
  );
  let exchanges = 0;
  for (const chat of chats) {
    let prompt: string | undefined;
    let at: number | undefined;
    let replies: string[] = [];
    const finish = () => {
      if (!prompt) return;
      record.push([
        `Free Discussion · ${chat.title}${at === undefined ? "" : ` · ${new Date(at).toISOString()}`}`,
        `Reviewer\n${prompt}`,
        ...(replies.length ? [`Assistant\n${replies.join("\n\n")}`] : []),
      ]);
      if (replies.length) {
        exchanges++;
        models.add(chat.last_codex_model || chat.last_provider);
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
  const consultations = turns.size + exchanges;
  const use = consultations
    ? `I consulted an AI assistant (${[...models].join(", ")}) ${consultations} ${consultations === 1 ? "time" : "times"}.`
    : "I had no recorded assistant consultations in this review.";
  const wordCount = `${retained} of ${total} words`;
  return {
    free_discussion: `Free Discussion: ${chats.length} ${chats.length === 1 ? "chat" : "chats"} · ${exchanges} ${exchanges === 1 ? "exchange" : "exchanges"}`,
    statement: `I wrote the first draft of ${first === stages.length ? "every section" : `${first} of ${stages.length} sections`}. ${use}${wording} ${fixtureCurrentWording(wordCount, percentage)} ${scored ? "I set the scores entered in Assessment." : "I have not entered scores yet."}`,
    overview: [
      `${first} of ${stages.length}`,
      String(consultations),
      `${accepted} of ${offered}`,
      percentage,
    ],
    word_count: wordCount,
    models: [...models],
    stages,
    requests,
    earlier,
    record,
    scores: `${scored ? "Set by the reviewer." : "No scores entered yet."} The assistant is unavailable in Assessment.`,
  };
}

function fixtureCurrentWording(wordCount: string, percentage: string) {
  return `${wordCount} in the current text come from accepted suggestions${percentage === "—" ? "" : ` (about ${percentage})`}.`;
}

function fixtureTraceMarkdown(trace: TraceDisclosure) {
  const requests = (values: TraceDisclosure["requests"]) =>
    values.map(([label, count]) => `${label} (${count})`).join(", ");
  const [first, consultations, accepted] = trace.overview;
  return `${[
    "# Trace",
    `**${trace.word_count}** from accepted suggestions, still in the review.`,
    [
      `- Sections drafted by the reviewer: ${first}`,
      `- Consultations: ${consultations}`,
      `- Suggestions accepted: ${accepted}`,
      ...(trace.models.length ? [`- Models: ${trace.models.join(", ")}`] : []),
    ].join("\n"),
    trace.free_discussion,
    "## Statement",
    trace.statement,
    ...(trace.earlier ? [trace.earlier] : []),
    `Requests across the review: ${requests(trace.requests)}`,
    ...trace.stages.flatMap((row) => [
      `## ${row.label}`,
      [
        `- From accepted suggestions: ${row.word_count}`,
        `- First draft: ${row.first}`,
        `- Consultations: ${row.consultations}`,
        `- Suggestions accepted: ${row.wording}`,
      ].join("\n"),
      row.consultations
        ? `Requests: ${requests(row.requests)}`
        : "No assistant use.",
      ...row.accepted.flatMap(({ before, after, rewritten }) => [
        rewritten
          ? "### Suggest wording · accepted, later rewritten"
          : "### Suggest wording · accepted",
        "Reviewer's wording",
        quote(before),
        rewritten
          ? "Accepted wording no longer in the text"
          : "Accepted wording",
        quote(after.map(([text]) => text).join("") || "No wording kept."),
      ]),
      ...row.declined.flatMap(({ before, after }) => [
        "### Suggest wording · declined",
        "Reviewer kept",
        quote(after.map(([text]) => text).join("") || "No wording kept."),
        "Assistant offered",
        quote(before),
      ]),
      ...(row.pending
        ? ["### Suggest wording · pending", "No decision recorded."]
        : []),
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
  const storageKey = demo ? `${STORAGE_KEY}-demo-all-v5` : STORAGE_KEY;
  const initial: ReviewWorkflow = {
    version: 1,
    reviewId: "review-fixture",
    reviewerProjectId: "reviewer-project-fixture",
    mainPdf: "paper.pdf",
    revision: 0,
    emptyTextSteps: [],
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
      const point = data.points[0];
      const requestId = `demo-turn-${data.id}`;
      const sample = (kind: string, detail: unknown) =>
        initial.events.push({
          id: `${kind}-${data.id}-${initial.events.length}`,
          at: createdAt,
          actor:
            kind === "agentExchange" || kind === "agentResult"
              ? "assistant"
              : "human",
          kind,
          step: data.id,
          pointId: point.id,
          detail,
        });
      const accepted = data.id === "summary";
      const declined = data.id === "strongPoints";
      const pending = data.id === "weakPoints";
      const proposedText = accepted
        ? `${text} The authors also provide an ablation study.`
        : declined
          ? text.replace("easy to follow", "particularly accessible")
          : pending
            ? text.replace(
                "The paper does not fully discuss computational cost at larger scales.",
                "The paper would benefit from an analysis of runtime and memory usage as document size increases.",
              )
            : null;
      sample("pointAdded", { text });
      sample("agentExchange", {
        conversationId,
        requestId,
        provider: "claude",
        selectedModel: "claude-sonnet-4-5",
        selectedModelLabel: "Claude Sonnet 4.5",
        requestKind: proposedText
          ? "rewrite"
          : data.id === "questions"
            ? "typed"
            : "feedback",
        presetId: proposedText
          ? "reviewer.rewrite"
          : data.id === "questions"
            ? null
            : "reviewer.feedback",
        task: proposedText
          ? "Suggest improved wording for this point."
          : `Check my ${label.toLowerCase()} against the paper.`,
        response: point.aiResponse,
        error: null,
        proposedText,
        sources:
          data.id === "summary"
            ? [
                {
                  id: "demo-summary-reference",
                  file: "paper.pdf",
                  page: 1,
                  quote: "Your abstract here.",
                  documentRevision: "demo-paper",
                },
              ]
            : [],
      });
      if (proposedText)
        sample("agentResult", { offerId: requestId, proposedText });
      if (accepted || declined) {
        point.status = accepted ? "accepted" : "keptOriginal";
        point.finalText = accepted ? proposedText : text;
        sample("pointResolved", {
          offerId: requestId,
          resolution: point.status,
          beforeText: text,
          finalText: point.finalText,
        });
      }
      if (pending) point.proposedText = proposedText;
      if (declined) {
        const offerId = `${requestId}-rewritten`;
        const acceptedText = text.replace(
          "useful comparisons",
          "helpful contrasts",
        );
        sample("agentExchange", {
          conversationId,
          requestId: offerId,
          provider: "claude",
          selectedModel: "claude-sonnet-4-5",
          selectedModelLabel: "Claude Sonnet 4.5",
          requestKind: "rewrite",
          presetId: "reviewer.rewrite",
          task: "Suggest another wording for the evaluation.",
          response: point.aiResponse,
          error: null,
          proposedText: acceptedText,
        });
        sample("agentResult", { offerId, proposedText: acceptedText });
        sample("pointResolved", {
          offerId,
          resolution: "accepted",
          beforeText: text,
          finalText: acceptedText,
        });
        sample("pointEdited", { before: acceptedText, after: text });
      }
    }
    const revision = initial.steps.find(({ id }) => id === "weakPoints")!
      .points[0];
    revision.done = false;
    revision.status = "aiResponded";
    revision.finalText = null;
    initial.summary = { phase: "completed", view: "discussion" };
    initial.viewingPointId = initial.steps.find(
      ({ id }) => id === "summary",
    )!.points[0].id;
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
  let requestCount = 0;
  let delay = 200;
  let failNext = false;
  const canceled = new Set<string>();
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
    pointId: string | null = null,
    step = state.viewingStep,
  ) => {
    state.events.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      actor: "human",
      kind,
      step,
      pointId,
      detail,
    });
  };
  const requireUnlocked = (id: ReviewStep) => {
    if (reviewStageStatus(state, id) === "locked")
      throw new Error("Start Summary first");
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
    event("pointAdded", { text }, point.id);
    return point;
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
    if (reviewStageStatus(state, step) === "locked") return;
    if (!state.steps.find((item) => item.id === step)?.conversations?.length)
      newConversation(step);
  };
  const viewStage = (step: ReviewStep) => {
    state.viewingStep = step;
    if (isTextStage(step) && step !== "summary") ensureConversation(step);
    state.viewingPointId =
      state.steps.find(({ id }) => id === step)?.points.find(isListedPoint)
        ?.id ?? null;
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
        if (action.openStage && state.viewingStep !== action.step)
          viewStage(action.step);
        break;
      case "selectConversation":
        state.steps.find(
          (item) => item.id === action.step,
        )!.selectedConversationId = action.conversationId;
        if (action.openStage && state.viewingStep !== action.step)
          viewStage(action.step);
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
          state.steps
            .find(({ id }) => id === "summary")!
            .points.find(isListedPoint)?.id ?? null;
        break;
      case "setStageDone":
      case "submitPoint": {
        const point = find(action.pointId);
        const summary = state.steps
          .find(({ id }) => id === "summary")!
          .points.includes(point);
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
      case "view":
        viewStage(action.step);
        break;
      case "addPoint":
        add(action.step, action.text);
        break;
      case "editPoint": {
        const point = find(action.pointId);
        const clear = !action.text.trim();
        if (
          state.steps.find(({ id }) => id === "summary")!.points.includes(point)
        ) {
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
        if (
          state.steps.find(({ id }) => id === "summary")!.points.includes(point)
        ) {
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
        if (
          state.steps.find(({ id }) => id === "summary")!.points.includes(point)
        ) {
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
        const result = [...state.events]
          .reverse()
          .find(
            (event) =>
              event.pointId === point.id &&
              ["agentResult", "editPoint", "pointResolved"].includes(
                event.kind,
              ),
          );
        const offerId =
          result?.kind === "agentResult"
            ? (result.detail as { offerId: string }).offerId
            : null;
        event(
          "pointResolved",
          {
            offerId,
            beforeText: point.originalText,
            finalText: point.finalText,
            resolution: action.resolution,
          },
          point.id,
        );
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
    }
    event(action.type, action);
    state.revision++;
    return save();
  };
  const agent = async (
    args: Record<string, any> & {
      paperFiles: ReviewPaper[];
      contexts?: ReviewerContext[];
    },
  ) => {
    const reviewId = state.reviewId;
    const point = args.pointId ? find(args.pointId) : undefined;
    const step = args.step ?? state.viewingStep;
    requireUnlocked(step);
    if (!isTextStage(step))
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
      args.operation === "discuss"
        ? (point?.discussion.filter((message) => message.role === "human").pop()
            ?.text ?? args.text)
        : `Check my ${heading.toLowerCase()} against the paper.`;
    await emit("reviewer-agent-request", {
      requestId: args.requestId,
      task,
      contexts,
    });
    requestCount++;
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (canceled.delete(args.requestId) || state.reviewId !== reviewId)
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
          requestKind: args.requestKind,
          presetId: args.presetId,
          provider: args.provider,
          selectedModel: args.model ?? null,
          selectedModelLabel: args.modelLabel ?? null,
          task,
          contexts,
          response: result.response,
          proposedText: result.proposedText,
          sources,
          error: null,
        },
        args.pointId,
        step,
      );
    if (stageDiscussion) {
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
    if (args.pointId && result.proposedText)
      event(
        "agentResult",
        { offerId: args.requestId, proposedText: result.proposedText },
        args.pointId,
      );
    record();
    if (point) event("agentResult", result, point.id);
    state.revision++;
    return { requestId: args.requestId, workflow: save(), result, sources };
  };
  return {
    initial: () => structuredClone(initial),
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
