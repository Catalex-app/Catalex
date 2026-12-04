import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useReviewerWorkflow,
  type ReviewerWorkflowController,
} from "./use-reviewer-workflow";
import {
  REVIEW_STEPS,
  isTextStage,
  loadReviewWorkflow,
  reviewRecordGaps,
  reviewStageStatus,
  updateReviewWorkflow,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";
import { prepareReviewFiles } from "@/lib/reviewer-evidence";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import { useSettingsStore } from "@/stores/settings-store";

vi.mock("@/lib/desktop/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/reviewer-evidence", () => ({ prepareReviewFiles: vi.fn() }));
vi.mock("@/lib/reviewer-workflow", async (original) => ({
  ...(await original<typeof import("@/lib/reviewer-workflow")>()),
  loadReviewWorkflow: vi.fn(),
  updateReviewWorkflow: vi.fn(),
}));

let root: Root;
let controller: ReviewerWorkflowController;
let saved: ReviewWorkflow;

function Harness() {
  controller = useReviewerWorkflow(
    "review",
    "/paper",
    "paper.pdf",
    ["paper.pdf", "appendix.pdf"],
    true,
    undefined,
  );
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  saved = {
    version: 1,
    reviewId: "review",
    reviewerProjectId: "project",
    mainPdf: "paper.pdf",
    revision: 0,
    emptyTextSteps: REVIEW_STEPS.filter(({ id }) => isTextStage(id)).map(
      ({ id }) => id,
    ),
    viewingStep: "summary",
    viewingPointId: null,
    summary: { phase: "writing", view: "writing" },
    steps: REVIEW_STEPS.map(({ id }) => ({ id, points: [] })),
    dimensions: [],
    assessment: [],
    assessmentDone: false,
    events: [],
  };
  vi.mocked(loadReviewWorkflow).mockImplementation(async () =>
    structuredClone(saved),
  );
  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) => {
    const targetStage = "step" in action ? action.step : saved.viewingStep;
    const step = saved.steps.find((item) => item.id === targetStage)!;
    if (action.type === "newConversation") {
      const conversations = (step.conversations ??= []);
      const id = `chat-${conversations.length + 1}`;
      conversations.push({
        id,
        title: `Chat ${conversations.length + 1}`,
        createdAt: new Date().toISOString(),
        draft: "",
      });
      step.selectedConversationId = id;
    } else if (action.type === "selectConversation") {
      step.selectedConversationId = action.conversationId;
    } else if (action.type === "setConversationDraft") {
      step.conversations!.find(
        (chat) => chat.id === action.conversationId,
      )!.draft = action.text;
    }
    if (
      action.type === "view" ||
      ((action.type === "newConversation" ||
        action.type === "selectConversation") &&
        action.openStage)
    ) {
      saved.viewingStep = action.step;
      saved.viewingPointId = null;
    }
    saved.revision++;
    return structuredClone(saved);
  });
  vi.mocked(invoke).mockResolvedValue(null);
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("saves typing that continues during the first write into the same new point", async () => {
  const documentKey = controller.documentKey;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(updateReviewWorkflow).mockImplementation(
    async (revision, action) => {
      expect(revision).toBe(saved.revision);
      if (action.type === "addPoint") {
        await gate;
        saved.steps
          .find((step) => step.id === "summary")!
          .points.push({
            id: "point-1",
            revision: 0,
            done: false,
            originalText: action.text,
            submittedText: null,
            proposedBy: "human",
            status: "drafting",
            aiResponse: "",
            proposedText: null,
            finalText: null,
            discussion: [],
            discussionDraft: "",
          });
        saved.viewingPointId = "point-1";
      } else if (action.type === "editPoint") {
        expect(action.pointId).toBe("point-1");
        saved.steps.find(
          (step) => step.id === "summary",
        )!.points[0].originalText = action.text;
      }
      saved.revision++;
      return structuredClone(saved);
    },
  );
  act(() => controller.setPointText("First words"));
  let saving!: Promise<void>;
  await act(async () => {
    saving = controller.flush();
    await Promise.resolve();
  });
  act(() => controller.setPointText("First words, completed while saving."));
  await act(async () => {
    release();
    await saving;
  });
  expect(
    saved.steps.find((step) => step.id === "summary")!.points,
  ).toHaveLength(1);
  expect(
    saved.steps.find((step) => step.id === "summary")!.points[0].originalText,
  ).toBe("First words, completed while saving.");
  expect(controller.draft.dirty).toBe(false);
  expect(controller.draft.pointId).toBe("point-1");
  expect(controller.documentKey).toBe(documentKey);
  expect(updateReviewWorkflow).toHaveBeenCalledTimes(2);
});

it("reopens an accepted point when the reviewer edits its wording", async () => {
  const point = {
    id: "point-1",
    revision: 1,
    done: true,
    originalText: "Human original",
    submittedText: "Human original",
    proposedBy: "human" as const,
    status: "accepted" as const,
    aiResponse: "Suggestion",
    proposedText: "Pending proposal",
    finalText: "Accepted wording",
    discussion: [],
    discussionDraft: "",
  };
  saved.steps.find((step) => step.id === "summary")!.points.push(point);
  saved.viewingPointId = point.id;
  await act(async () => {
    await controller.reload();
  });
  expect(reviewStageStatus(saved, "summary")).toBe("done");
  expect(reviewStageStatus(saved, "strongPoints")).toBe("empty");
  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) => {
    if (action.type === "editPoint")
      Object.assign(point, {
        done: false,
        originalText: action.text,
        finalText: null,
        proposedText: null,
        status: "drafting",
      });
    saved.revision++;
    return structuredClone(saved);
  });
  await act(async () => {
    controller.setPointText("Accepted wording with my addition");
    await controller.flush();
  });
  expect(controller.draft.text).toBe("Accepted wording with my addition");
  expect(controller.point?.status).toBe("drafting");
  expect(reviewStageStatus(saved, "summary")).toBe("inProgress");
  expect(controller.point).toMatchObject({
    originalText: "Accepted wording with my addition",
    proposedText: null,
    finalText: null,
  });
});

const summaryDraft = {
  id: "summary-1",
  revision: 0,
  done: false,
  originalText: "A draft.",
  submittedText: null,
  proposedBy: "human" as const,
  status: "drafting" as const,
  aiResponse: "",
  proposedText: null,
  finalText: null,
  discussion: [],
  discussionDraft: "",
};

it("derives record status from text and scores without requiring Done", () => {
  saved.dimensions = [
    { id: "overall", label: "Overall", min: 0, max: 5, step: 1 },
  ];
  const laterStages = REVIEW_STEPS.map(({ id }) => id).filter(
    (id) => id !== "summary" && id !== "freeDiscussion",
  );
  const records = ["review", "trace"] as const;
  const statuses = () => records.map((id) => reviewStageStatus(saved, id));
  expect(statuses()).toEqual(["locked", "locked"]);
  expect(reviewStageStatus(saved, "freeDiscussion")).toBe("empty");
  expect(
    laterStages.every((id) => reviewStageStatus(saved, id) === "locked"),
  ).toBe(true);
  const draft = { step: "summary", dirty: true, text: "A" } as const;
  expect(reviewStageStatus(saved, "review", draft)).toBe("partial");
  saved.steps
    .find((step) => step.id === "summary")!
    .points.push({ ...summaryDraft });
  saved.emptyTextSteps = saved.emptyTextSteps.filter((id) => id !== "summary");
  expect(reviewStageStatus(saved, "summary")).toBe("inProgress");
  expect(
    laterStages.every((id) => reviewStageStatus(saved, id) === "empty"),
  ).toBe(true);
  expect(statuses()).toEqual(["partial", "partial"]);
  expect(reviewRecordGaps(saved)).toEqual([
    "Strong Points",
    "Weak Points",
    "Questions",
    "Feedback",
    "Overall score",
  ]);
  saved.steps.find((step) => step.id === "summary")!.points[0].done = true;
  expect(reviewStageStatus(saved, "summary")).toBe("done");
  expect(statuses()).toEqual(["partial", "partial"]);
  saved.steps.find((step) => step.id === "summary")!.points[0].done = false;
  for (const step of saved.steps.filter(
    ({ id }) => isTextStage(id) && id !== "summary",
  ))
    step.points.push({
      ...summaryDraft,
      id: step.id,
      proposedText: "Suggestion",
    });
  saved.steps.find((step) => step.id === "feedback")!.points[0].proposedText =
    null;
  saved.steps.find((step) => step.id === "feedback")!.points[0].originalText =
    "  \n";
  saved.emptyTextSteps = ["feedback"];
  saved.assessment = [
    { dimensionId: "overall", value: null, rationale: "Note" },
  ];
  expect(reviewRecordGaps(saved)).toEqual(["Feedback", "Overall score"]);
  saved.assessment[0].value = 0;
  expect(reviewRecordGaps(saved)).toEqual(["Feedback"]);
  saved.steps.find((step) => step.id === "feedback")!.points[0].originalText =
    "Feedback text.";
  saved.emptyTextSteps = [];
  expect(statuses()).toEqual(["complete", "complete"]);
  expect(reviewRecordGaps(saved)).toEqual([]);
  expect(reviewStageStatus(saved, "trace", { ...draft, text: "" })).toBe(
    "locked",
  );
  saved.steps.find((step) => step.id === "summary")!.points[0].status =
    "discarded";
  expect(statuses()).toEqual(["locked", "locked"]);
  expect(reviewStageStatus(saved, "freeDiscussion")).toBe("empty");
  expect(
    laterStages.every((id) => reviewStageStatus(saved, id) === "locked"),
  ).toBe(true);
});

it("shows assessment edits immediately and saves them before marking it done", async () => {
  saved.steps.find((step) => step.id === "summary")!.points.push(summaryDraft);
  saved.viewingStep = "assessment";
  saved.dimensions = [
    { id: "overall", label: "Overall", min: 1, max: 10, step: 1 },
  ];
  await act(async () => {
    await controller.reload();
  });
  const status = () => reviewStageStatus(controller.workflow!, "assessment");
  expect(status()).toBe("empty");

  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) => {
    if (action.type === "setAssessment") {
      saved.assessment = action.scores;
      saved.assessmentDone = false;
    } else if (action.type === "setAssessmentDone") {
      saved.assessmentDone = action.done;
    }
    saved.revision++;
    return structuredClone(saved);
  });
  act(() => controller.setScore("overall", { rationale: "My first note" }));
  expect(status()).toBe("inProgress");
  act(() => {
    controller.setScore("overall", { value: 7 });
    controller.setScore("overall", { rationale: "My updated note" });
  });
  expect(status()).toBe("inProgress");
  await act(async () => {
    await controller.setStageDone(true);
  });
  expect(
    vi.mocked(updateReviewWorkflow).mock.calls.map(([, action]) => action),
  ).toEqual([
    {
      type: "setAssessment",
      scores: [
        { dimensionId: "overall", value: 7, rationale: "My updated note" },
      ],
    },
    { type: "setAssessmentDone", done: true },
  ]);
  expect(status()).toBe("done");

  act(() => controller.setScore("overall", { value: null }));
  expect(status()).toBe("inProgress");
  await act(async () => {
    await controller.flush();
  });
  expect(saved.assessment).toEqual([
    { dimensionId: "overall", value: null, rationale: "My updated note" },
  ]);
  expect(saved.assessmentDone).toBe(false);
  act(() => controller.setScore("overall", { rationale: "" }));
  expect(status()).toBe("empty");
});

it("preserves unsaved text when a stale write refreshes the authoritative workflow", async () => {
  act(() => controller.setPointText("My pending summary"));
  vi.mocked(updateReviewWorkflow).mockRejectedValue(
    new Error("The review changed; reload it before saving your changes"),
  );
  saved.revision = 4;
  await act(async () => {
    await expect(controller.flush()).rejects.toThrow("review changed");
  });
  expect(controller.workflow?.revision).toBe(4);
  expect(controller.draft.text).toBe("My pending summary");
  expect(controller.draft.dirty).toBe(true);
});

it("tracks only a matching acknowledgement and retains it after the reply", async () => {
  const event = "reviewer-agent-request";
  const onRequest = vi
    .mocked(listen)
    .mock.calls.find(([name]) => name === event)![1];
  let complete!: () => void;
  vi.mocked(prepareReviewFiles).mockResolvedValue([]);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command !== "reviewer_agent_start") return null;
    await new Promise<void>((resolve) => {
      complete = resolve;
    });
    return { workflow: null };
  });
  let starting!: Promise<void>;
  await act(async () => {
    controller.setDiscussionText("What did the authors evaluate?");
    starting = controller.startAgent("discuss", { provider: "codex" });
  });
  const requestId = controller.running!.requestId;
  expect(controller.acting).toBe(true);
  const acknowledge = (requestId: string) =>
    onRequest({
      event,
      id: 1,
      payload: { requestId, task: "What did the authors evaluate?" },
    });
  act(() => acknowledge("other-request"));
  expect(controller.acceptedRequestId).toBeUndefined();
  act(() => acknowledge(requestId));
  expect(controller.acceptedRequestId).toBe(requestId);
  await act(async () => {
    complete();
    await starting;
  });
  expect(controller.running).toBeNull();
  expect(controller.acting).toBe(false);
  expect(controller.acceptedRequestId).toBe(requestId);
});

it("reloads the old revision after a failed switch cancels a turn", async () => {
  let cancelTurn!: (error: Error) => void;
  vi.mocked(prepareReviewFiles).mockResolvedValue([]);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "reviewer_agent_start")
      return new Promise((_, reject) => {
        cancelTurn = reject;
      });
    if (command === "reviewer_agent_cancel") {
      saved.revision++;
      cancelTurn(new Error("Review assistance cancelled"));
    }
    return null;
  });
  await act(async () => {
    controller.setDiscussionText("What did the authors evaluate?");
    void controller.startAgent("discuss", { provider: "codex" });
  });
  await act(async () => {
    await controller.flushForSwitch();
    await controller.resumeAfterFailedSwitch();
  });
  expect(controller.running).toBeNull();
  expect(controller.workflow?.revision).toBe(saved.revision);
  const revision = saved.revision;
  await act(async () => controller.navigate("summary"));
  expect(updateReviewWorkflow).toHaveBeenLastCalledWith(
    revision,
    { type: "view", step: "summary" },
    "review",
  );
});

it("cancels during paper preparation without starting a provider request afterward", async () => {
  let release!: (paper: Awaited<ReturnType<typeof prepareReviewFiles>>) => void;
  vi.mocked(prepareReviewFiles).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let starting!: Promise<void>;
  await act(async () => {
    controller.setDiscussionText("What did the authors evaluate?");
    starting = controller.startAgent("discuss", { provider: "codex" });
    for (let index = 0; index < 5; index++) await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(prepareReviewFiles).toHaveBeenCalledExactlyOnceWith("/paper", [
      "paper.pdf",
      "appendix.pdf",
    ]),
  );
  let stopping!: Promise<void>;
  await act(async () => {
    stopping = controller.cancel();
    await Promise.resolve();
  });
  await act(async () => {
    release([
      {
        file: "paper.pdf",
        documentRevision: "a".repeat(40),
        pages: [{ page: 1, text: "Paper text" }],
      },
    ]);
    await Promise.all([starting, stopping]);
  });
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([command]) => command === "reviewer_agent_start"),
  ).toBe(false);
  expect(controller.running).toBeNull();
});

it("finishes a resolution before a rapidly requested navigation changes the selected point", async () => {
  saved.viewingPointId = "point-1";
  saved.steps
    .find((step) => step.id === "summary")!
    .points.push({
      id: "point-1",
      revision: 0,
      done: false,
      originalText: "Original",
      submittedText: "Original",
      proposedBy: "human",
      status: "keptOriginal",
      aiResponse: "",
      proposedText: null,
      finalText: "Original",
      discussion: [],
      discussionDraft: "",
    });
  await act(async () => {
    await controller.reload();
  });
  const ordered: string[] = [];
  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) => {
    ordered.push(action.type);
    const point = saved.steps.find((step) => step.id === "summary")!.points[0];
    if (action.type === "editPoint") {
      point.originalText = action.text;
      point.finalText = null;
      point.status = "drafting";
    }
    if (action.type === "resolvePoint") {
      point.status = action.resolution;
      point.finalText = point.originalText;
    }
    if (action.type === "view") {
      saved.viewingStep = action.step;
      saved.viewingPointId = null;
    }
    saved.revision++;
    return structuredClone(saved);
  });
  act(() => controller.setPointText("Revised original"));
  await act(async () => {
    const resolving = controller.resolve("keptOriginal");
    const navigating = controller.navigate("strongPoints");
    await Promise.all([resolving, navigating]);
  });
  expect(ordered).toEqual(["editPoint", "submitPoint", "resolvePoint", "view"]);
  expect(
    saved.steps.find((step) => step.id === "summary")!.points[0].finalText,
  ).toBe("Revised original");
  expect(controller.workflow?.viewingStep).toBe("strongPoints");
});

it("uses saved workflow progress for summary navigation instead of old browser preferences", async () => {
  saved.summary = { phase: "discussion", view: "writing" };
  localStorage.setItem("catalex-reviewer-summary-view:review", "discussion");
  await act(async () => {
    await controller.reload();
  });
  expect(controller.summaryView).toBe("writing");
  vi.mocked(updateReviewWorkflow).mockImplementation(
    async (revision, action) => {
      expect(revision).toBe(saved.revision);
      if (action.type !== "viewSummary") throw new Error("Unexpected action");
      saved.summary.view = action.view;
      saved.revision++;
      return structuredClone(saved);
    },
  );
  await act(async () => {
    await controller.navigateSummary("discussion");
  });
  expect(controller.summaryView).toBe("discussion");
  expect(saved.summary.phase).toBe("discussion");
  await act(async () => {
    await controller.navigateSummary("writing");
  });
  expect(saved.summary.phase).toBe("discussion");
  await act(async () => {
    await controller.reload();
  });
  expect(controller.summaryView).toBe("writing");
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([command]) => command === "reviewer_agent_start"),
  ).toBe(false);
  localStorage.removeItem("catalex-reviewer-summary-view:review");
});

it("reads the saved reviewer instructions for every turn without sending author instructions", async () => {
  const initial = useSettingsStore.getState();
  const author = initial.globalAgentPrompt;
  const reviewer = initial.reviewerAgentPrompt;
  try {
    initial.setGlobalAgentPrompt("AUTHOR-ONLY INSTRUCTIONS");
    initial.setReviewerAgentPrompt("Review instructions A");
    vi.mocked(prepareReviewFiles).mockResolvedValue([
      {
        file: "paper.pdf",
        documentRevision: "a".repeat(40),
        pages: [{ page: 1, text: "Paper text" }],
      },
      {
        file: "appendix.pdf",
        documentRevision: "b".repeat(40),
        pages: [{ page: 1, text: "Appendix text" }],
      },
    ]);
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "reviewer_agent_start" ? { workflow: null } : null,
    );
    await act(async () => {
      controller.setDiscussionText("What did the authors evaluate?");
      await controller.startAgent("discuss", { provider: "codex" });
    });
    useSettingsStore.getState().setReviewerAgentPrompt("Review instructions B");
    await act(async () => {
      controller.setDiscussionText("What did the authors evaluate?");
      await controller.startAgent("discuss", { provider: "codex" });
    });
    const requests = vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === "reviewer_agent_start");
    expect(requests).toHaveLength(2);
    expect(requests[0][1]).toMatchObject({
      reviewerPrompt: "Review instructions A",
      paperFiles: [{ file: "paper.pdf" }, { file: "appendix.pdf" }],
    });
    expect(requests[1][1]).toMatchObject({
      reviewerPrompt: "Review instructions B",
    });
    expect(JSON.stringify(requests)).not.toContain("AUTHOR-ONLY");
    expect(useSettingsStore.getState().globalAgentPrompt).toBe(
      "AUTHOR-ONLY INSTRUCTIONS",
    );
  } finally {
    useSettingsStore.setState({
      globalAgentPrompt: author,
      reviewerAgentPrompt: reviewer,
    });
  }
});

it("sends a first Free Discussion question with only the attached paper passage", async () => {
  saved.viewingStep = "freeDiscussion";
  vi.mocked(prepareReviewFiles).mockResolvedValue([
    {
      file: "paper.pdf",
      documentRevision: "a".repeat(40),
      pages: [{ page: 1, text: "Paper text" }],
    },
    {
      file: "appendix.pdf",
      documentRevision: "b".repeat(40),
      pages: [{ page: 1, text: "Appendix text" }],
    },
  ]);
  vi.mocked(invoke).mockResolvedValue({ workflow: null });
  await act(async () => {
    await controller.reload();
  });
  act(() => {
    controller.setDiscussionText("What did the authors evaluate?");
    controller.addPaperContext("paper.pdf", {
      pageNumber: 1,
      text: "Paper text",
      pdfX: 0,
      pdfY: 0,
    });
  });
  await act(async () => {
    await controller.startAgent(
      "discuss",
      { provider: "codex" },
      { requestKind: "typed" },
    );
  });
  const request = vi
    .mocked(invoke)
    .mock.calls.find(([command]) => command === "reviewer_agent_start")?.[1];
  expect(request).toMatchObject({
    step: "freeDiscussion",
    operation: "discuss",
    requestKind: "typed",
    conversationId: "chat-1",
    text: "What did the authors evaluate?",
    contexts: [
      {
        kind: "paperSelection",
        file: "paper.pdf",
        page: 1,
        text: "Paper text",
      },
    ],
  });
  expect(request).not.toHaveProperty("pointId");
  expect(saved.steps.find(({ id }) => id === "freeDiscussion")?.points).toEqual(
    [],
  );
  expect(reviewStageStatus(saved, "trace")).toBe("locked");
});

it("restores each conversation draft without replacing the editor document", async () => {
  await act(async () => {
    await controller.newConversation();
  });
  const first = controller.activeConversation!.id;
  const documentKey = controller.documentKey;
  act(() => controller.setDiscussionText("First chat draft"));
  await act(async () => {
    await controller.newConversation();
  });
  const second = controller.activeConversation!.id;
  expect(second).not.toBe(first);
  expect(controller.discussionText).toBe("");
  act(() => controller.setDiscussionText("Second chat draft"));
  await act(async () => {
    await controller.selectConversation(first);
  });
  expect(controller.discussionText).toBe("First chat draft");
  expect(controller.documentKey).toBe(documentKey);
  await act(async () => {
    await controller.reload();
  });
  expect(controller.activeConversation?.id).toBe(first);
  await act(async () => {
    await controller.selectConversation(second);
  });
  expect(controller.discussionText).toBe("Second chat draft");
  expect(
    saved.steps.find((step) => step.id === "summary")!.points,
  ).toHaveLength(0);
});

it("opens a sidebar conversation with one workflow write", async () => {
  const initialDocument = controller.documentKey;
  await act(async () => {
    await controller.newConversation("freeDiscussion");
  });
  expect(updateReviewWorkflow).toHaveBeenCalledExactlyOnceWith(
    0,
    {
      type: "newConversation",
      step: "freeDiscussion",
      openStage: true,
    },
    "review",
  );
  expect(controller.workflow?.viewingStep).toBe("freeDiscussion");
  expect(controller.documentKey).not.toBe(initialDocument);
  const firstConversation = controller.activeConversation!.id;

  await act(async () => {
    await controller.newConversation();
    await controller.navigate("summary");
  });
  vi.mocked(updateReviewWorkflow).mockClear();
  const previousRevision = saved.revision;
  await act(async () => {
    await controller.selectConversation(firstConversation, "freeDiscussion");
  });
  expect(updateReviewWorkflow).toHaveBeenCalledExactlyOnceWith(
    previousRevision,
    {
      type: "selectConversation",
      step: "freeDiscussion",
      conversationId: firstConversation,
      openStage: true,
    },
    "review",
  );
  expect(controller.workflow?.viewingStep).toBe("freeDiscussion");
  expect(controller.activeConversation?.id).toBe(firstConversation);
});
