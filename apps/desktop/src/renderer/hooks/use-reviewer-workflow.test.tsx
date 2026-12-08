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
import { invoke } from "@/lib/desktop/core";
import { SHARED_SESSION_SAVED_EVENT } from "@/lib/workspace-events";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";

vi.mock("@/lib/desktop/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/reviewer-workflow", async (original) => ({
  ...(await original<typeof import("@/lib/reviewer-workflow")>()),
  loadReviewWorkflow: vi.fn(),
  updateReviewWorkflow: vi.fn(),
}));

let root: Root;
let controller: ReviewerWorkflowController;
let saved: ReviewWorkflow;

function Harness() {
  controller = useReviewerWorkflow("review", "paper.pdf");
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
    if (action.type === "view") {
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

it("reloads workflow progress after a failed round switch", async () => {
  await act(async () => controller.flushForSwitch());
  await expect(controller.navigate("freeDiscussion")).rejects.toThrow(
    "switching",
  );
  saved.revision++;
  await act(async () => controller.resumeAfterFailedSwitch());
  await act(async () => controller.navigate("freeDiscussion"));
  expect(updateReviewWorkflow).toHaveBeenLastCalledWith(
    1,
    { type: "view", step: "freeDiscussion" },
    "review",
  );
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

it("puts pinned paper passages in a text-stage chat draft", async () => {
  const { getState } = useAgentChatStore;
  getState().restoreProjectTabs("/round/project");
  try {
    await act(async () => controller.navigate("summary"));
    act(() => {
      controller.addPaperContext("paper.pdf", {
        pageNumber: 1,
        text: "Paper text",
        pdfX: 0,
        pdfY: 0,
      });
    });
    const { tabs, activeTabId } = getState();
    const summary = tabs.find(({ id }) => id === activeTabId);
    expect(summary).toMatchObject({
      reviewStage: "summary",
      draft: {
        pinnedContexts: [
          {
            filePath: "paper.pdf",
            selectedText: "Paper text",
            selectionPinned: true,
          },
        ],
      },
    });
    act(() =>
      controller.paperComposer.onPreviewContext?.(
        summary?.draft.pinnedContexts[0],
      ),
    );
    expect(controller.previewContext?.badge).toMatchObject({
      filePath: "paper.pdf",
      selectedText: "Paper text",
    });
  } finally {
    getState().restoreProjectTabs(null);
  }
});

it("keeps stage chat drafts separate without replacing the editor for the same stage", async () => {
  const { getState } = useAgentChatStore;
  saved.steps.find(({ id }) => id === "summary")!.points.push(summaryDraft);
  getState().restoreProjectTabs("/round/project");
  try {
    await act(async () => controller.navigate("summary"));
    const summary = getState().activeTabId;
    const documentKey = controller.documentKey;
    getState().saveDraft(summary, {
      input: "Summary chat draft",
      pinnedContexts: [],
    });
    await act(async () => controller.navigate("summary", null));
    const secondSummary = getState().activeTabId;
    expect(secondSummary).not.toBe(summary);
    expect(controller.documentKey).toBe(documentKey);
    await act(async () => controller.navigate("strongPoints"));
    expect(
      getState().tabs.find(({ id }) => id === getState().activeTabId),
    ).toMatchObject({
      reviewStage: "strongPoints",
      draft: { input: "" },
    });
    await act(async () => controller.navigate("summary"));
    expect(getState().activeTabId).toBe(secondSummary);
    await act(async () => controller.navigate("summary", summary));
    expect(getState().activeTabId).toBe(summary);
    expect(getState().tabs.find(({ id }) => id === summary)).toMatchObject({
      reviewStage: "summary",
      draft: { input: "Summary chat draft" },
    });
  } finally {
    getState().restoreProjectTabs(null);
  }
});

it("refreshes the Trace when the active round saves a shared chat", async () => {
  const { getState } = useAgentChatStore;
  getState().restoreProjectTabs("/round/project");
  try {
    await act(async () => controller.navigate("trace"));
    const savedEvent = (projectRoot: string) =>
      new CustomEvent(SHARED_SESSION_SAVED_EVENT, { detail: { projectRoot } });
    vi.mocked(loadReviewWorkflow).mockClear();
    await act(async () => {
      window.dispatchEvent(savedEvent("/other/project"));
    });
    expect(loadReviewWorkflow).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(savedEvent("/round/project"));
    });
    expect(loadReviewWorkflow).toHaveBeenCalledExactlyOnceWith("review");
  } finally {
    getState().restoreProjectTabs(null);
  }
});

it("opens and switches Free Discussion tabs with their own drafts", async () => {
  const { getState } = useAgentChatStore;
  const original = useDocumentStore.getState();
  useDocumentStore.setState({
    projectRole: "reviewer",
    agentProjectRoot: "/round/project",
  });
  getState().restoreProjectTabs("/round/project");
  try {
    await act(async () => controller.navigate("freeDiscussion"));
    const first = getState().activeTabId;
    getState().saveDraft(first, {
      input: "First chat draft",
      pinnedContexts: [],
    });
    await act(async () => controller.navigate("freeDiscussion", null));
    const second = getState().activeTabId;
    expect(second).not.toBe(first);
    expect(getState().tabs.find(({ id }) => id === second)).toMatchObject({
      title: "Chat 2",
      reviewStage: "freeDiscussion",
      draft: { input: "" },
    });
    await act(async () => controller.navigate("summary"));
    await act(async () => controller.navigate("freeDiscussion", first));
    expect(getState().activeTabId).toBe(first);
    expect(getState().tabs.find(({ id }) => id === first)?.draft.input).toBe(
      "First chat draft",
    );
    expect(
      vi
        .mocked(updateReviewWorkflow)
        .mock.calls.map(([, action]) => action.type),
    ).toEqual(["view", "view", "view"]);
  } finally {
    getState().restoreProjectTabs(null);
    useDocumentStore.setState({
      projectRole: original.projectRole,
      agentProjectRoot: original.agentProjectRoot,
    });
  }
});
