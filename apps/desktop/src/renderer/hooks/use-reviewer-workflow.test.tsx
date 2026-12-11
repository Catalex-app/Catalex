import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ReviewerStageProposalContext,
  useReviewerWorkflow,
  type ReviewerWorkflowController,
} from "./use-reviewer-workflow";
import {
  REVIEW_STEPS,
  STAGE_TEXT_CHANGED,
  flushReviewerWorkflowWrites,
  isTextStage,
  loadReviewWorkflow,
  reviewRecordGaps,
  reviewStageStatus,
  updateReviewWorkflow,
  type ReviewAction,
  type ReviewStep,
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

const savedStage = (step: ReviewStep) =>
  saved.steps.find(({ id }) => id === step)!;

function applyStageAction(action: ReviewAction) {
  if (action.type === "view") saved.viewingStep = action.step;
  if (action.type === "setStageText") {
    const stage = savedStage(action.step);
    if (action.expected !== stage.text) throw STAGE_TEXT_CHANGED;
    if (action.text !== stage.text)
      Object.assign(stage, { text: action.text, done: false });
  }
  if (action.type === "setStageDone")
    savedStage(action.step).done = action.done;
  saved.revision++;
  return structuredClone(saved);
}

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
    steps: REVIEW_STEPS.filter(({ id }) => isTextStage(id)).map(({ id }) => ({
      id,
      text: "",
      done: false,
    })),
    dimensions: [],
    assessment: [],
    assessmentDone: false,
    events: [],
  };
  vi.mocked(loadReviewWorkflow).mockImplementation(async () =>
    structuredClone(saved),
  );
  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) =>
    applyStageAction(action),
  );
  vi.mocked(invoke).mockResolvedValue(null);
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <ReviewerStageProposalContext.Provider value={null}>
        <Harness />
      </ReviewerStageProposalContext.Provider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("saves typing that continues during the first write into the same stage", async () => {
  const documentKey = controller.documentKey;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(updateReviewWorkflow).mockImplementation(
    async (revision, action) => {
      expect(revision).toBe(saved.revision);
      expect(action).toMatchObject({ type: "setStageText", step: "summary" });
      await gate;
      return applyStageAction(action);
    },
  );
  act(() => controller.setStageText("First words"));
  let saving!: Promise<void>;
  await act(async () => {
    saving = controller.flush();
    await Promise.resolve();
  });
  act(() => controller.setStageText("First words, completed while saving."));
  await act(async () => {
    release();
    await saving;
  });
  expect(savedStage("summary").text).toBe(
    "First words, completed while saving.",
  );
  expect(controller.draft.isDirty).toBe(false);
  expect(controller.documentKey).toBe(documentKey);
  expect(updateReviewWorkflow).toHaveBeenCalledTimes(2);
});

it("returns a completed stage to in progress when its text changes", async () => {
  Object.assign(savedStage("summary"), {
    text: "Original wording",
    done: true,
  });
  await act(async () => {
    await controller.reload();
  });
  expect(reviewStageStatus(saved, "summary")).toBe("done");
  expect(reviewStageStatus(saved, "strongPoints")).toBe("empty");
  await act(async () => {
    controller.setStageText("Revised wording");
    await controller.flush();
  });
  expect(savedStage("summary").text).toBe("Revised wording");
  expect(reviewStageStatus(saved, "summary")).toBe("inProgress");
});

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
  const draft = { step: "summary", isDirty: true, content: "A" } as const;
  expect(reviewStageStatus(saved, "review", draft)).toBe("partial");
  savedStage("summary").text = "A draft.";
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
  savedStage("summary").done = true;
  expect(reviewStageStatus(saved, "summary")).toBe("done");
  expect(statuses()).toEqual(["partial", "partial"]);
  savedStage("summary").done = false;
  for (const stage of saved.steps) stage.text = "A draft.";
  savedStage("feedback").text = "  \n";
  saved.emptyTextSteps = ["feedback"];
  saved.assessment = [
    { dimensionId: "overall", value: null, rationale: "Note" },
  ];
  expect(reviewRecordGaps(saved)).toEqual(["Feedback", "Overall score"]);
  saved.assessment[0].value = 0;
  expect(reviewRecordGaps(saved)).toEqual(["Feedback"]);
  savedStage("feedback").text = "Feedback text.";
  saved.emptyTextSteps = [];
  expect(statuses()).toEqual(["complete", "complete"]);
  expect(reviewRecordGaps(saved)).toEqual([]);
  expect(reviewStageStatus(saved, "trace", { ...draft, content: "" })).toBe(
    "locked",
  );
  savedStage("summary").text = "";
  expect(statuses()).toEqual(["locked", "locked"]);
  expect(reviewStageStatus(saved, "freeDiscussion")).toBe("empty");
  expect(
    laterStages.every((id) => reviewStageStatus(saved, id) === "locked"),
  ).toBe(true);
});

it("shows assessment edits immediately and saves them before marking it done", async () => {
  savedStage("summary").text = "A draft.";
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
  act(() => controller.setStageText("My pending summary"));
  vi.mocked(updateReviewWorkflow).mockRejectedValue(
    new Error("The review changed; reload it before saving your changes"),
  );
  saved.revision = 4;
  await act(async () => {
    await expect(controller.flush()).rejects.toThrow("review changed");
  });
  expect(controller.workflow?.revision).toBe(4);
  expect(controller.draft.content).toBe("My pending summary");
  expect(controller.draft.isDirty).toBe(true);
});

it("retries a failed stage save without waiting for another keystroke", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(updateReviewWorkflow).mockRejectedValueOnce(
      new Error("The review changed; reload it before saving your changes"),
    );
    act(() => controller.setStageText("Typed once"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(controller.draft.isDirty).toBe(true);
    expect(controller.error).toContain("review changed");
    // The retry is scheduled by a render, so the two waits are separate.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(controller.draft.isDirty).toBe(false);
    expect(controller.error).toBeNull();
    expect(saved.steps.find(({ id }) => id === "summary")?.text).toBe(
      "Typed once",
    );
    expect(updateReviewWorkflow).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["Keep my version", "Reviewer wording."],
  ["Use disk version", "Applied wording."],
  ["Save reviewed version", "Reviewed wording."],
])("preserves pending edits after apply until choosing %s", async (choice, expected) => {
  vi.useFakeTimers();
  try {
    savedStage("summary").text = "Original wording.";
    await act(() => controller.reload());
    act(() => controller.setStageText("Reviewer wording."));
    savedStage("summary").text = "Applied wording.";

    await act(() => vi.advanceTimersByTimeAsync(700));
    expect(controller.draft).toMatchObject({
      content: "Reviewer wording.",
      isDirty: true,
      externalChange: { base: "Original wording.", disk: "Applied wording." },
    });
    expect(controller.error).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(updateReviewWorkflow).toHaveBeenCalledTimes(1);
    expect(savedStage("summary").text).toBe("Applied wording.");

    const change = controller.draft.externalChange!;
    act(() => controller.editExternalStage(change.id, "Reviewed wording."));
    const chosen =
      choice === "Keep my version"
        ? controller.draft.content
        : choice === "Use disk version"
          ? change.disk
          : controller.draft.externalChange!.reviewContent!;
    await act(() => controller.settleExternalStage(change.id, chosen));

    expect(savedStage("summary").text).toBe(expected);
    expect(controller.draft).toMatchObject({
      content: expected,
      isDirty: false,
    });
    expect(controller.draft.externalChange).toBeUndefined();
    expect(updateReviewWorkflow).toHaveBeenLastCalledWith(
      0,
      {
        type: "setStageText",
        step: "summary",
        expected: "Applied wording.",
        text: expected,
      },
      "review",
    );
  } finally {
    vi.useRealTimers();
  }
});

it("reconciles a disk change observed on reload while typing is pending", async () => {
  await act(() => controller.reload());
  act(() => controller.setStageText("My pending draft."));
  savedStage("summary").text = "Applied wording.";
  await act(() => controller.reload());
  expect(controller.draft).toMatchObject({
    content: "My pending draft.",
    externalChange: { base: "", disk: "Applied wording." },
  });
  expect(updateReviewWorkflow).not.toHaveBeenCalled();
});

it("can inspect or decline a proposal while external changes pause writes", async () => {
  const settle = vi.fn();
  await act(async () => {
    root.render(
      <ReviewerStageProposalContext.Provider
        value={{
          reviewId: "review",
          proposals: [{ step: "summary", original: "", proposed: "Proposal." }],
          settle,
        }}
      >
        <Harness />
      </ReviewerStageProposalContext.Provider>,
    );
  });
  act(() => controller.setStageText("My pending draft."));
  savedStage("summary").text = "Applied wording.";
  await act(() => controller.reload());
  await act(async () => {
    await flushReviewerWorkflowWrites("preview");
    await expect(flushReviewerWorkflowWrites("apply")).rejects.toThrow(
      "Resolve",
    );
    await controller.settleStageProposal("summary", "reject");
  });
  expect(settle).toHaveBeenCalledExactlyOnceWith("summary", "reject");
  expect(controller.draft.content).toBe("My pending draft.");
  expect(controller.draft.externalChange).toBeDefined();
  expect(updateReviewWorkflow).not.toHaveBeenCalled();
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

it("saves the draft and Done before navigating to another stage", async () => {
  const ordered: string[] = [];
  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) => {
    ordered.push(action.type);
    return applyStageAction(action);
  });
  act(() => controller.setStageText("Revised summary"));
  await act(async () => {
    const completing = controller.setStageDone(true);
    const navigating = controller.navigate("strongPoints");
    await Promise.all([completing, navigating]);
  });
  expect(ordered).toEqual(["setStageText", "setStageDone", "view"]);
  expect(savedStage("summary")).toMatchObject({
    text: "Revised summary",
    done: true,
  });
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
  savedStage("summary").text = "A draft.";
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
    expect(getState().activeTabId).toBe(summary);
    useAgentChatStore.setState(({ tabs }) => ({
      tabs: tabs.map((tab) =>
        tab.id === summary ? { ...tab, sharedSessionId: "summary-saved" } : tab,
      ),
    }));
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
    expect(getState().activeTabId).toBe(first);
    useAgentChatStore.setState(({ tabs }) => ({
      tabs: tabs.map((tab) =>
        tab.id === first
          ? { ...tab, sharedSessionId: "discussion-saved" }
          : tab,
      ),
    }));
    await act(async () => controller.navigate("freeDiscussion", null));
    const second = getState().activeTabId;
    expect(second).not.toBe(first);
    expect(getState().tabs.find(({ id }) => id === second)).toMatchObject({
      title: "New Chat",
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

it("flushes unsaved stage typing before settling an arriving proposal", async () => {
  act(() => controller.setStageText("Reviewer typing still in progress."));
  const settle = vi.fn(() => {
    expect(savedStage("summary").text).toBe(
      "Reviewer typing still in progress.",
    );
  });
  await act(async () => {
    root.render(
      <ReviewerStageProposalContext.Provider
        value={{
          reviewId: "review",
          proposals: [
            { step: "summary", original: "", proposed: "Agent wording." },
          ],
          settle,
        }}
      >
        <Harness />
      </ReviewerStageProposalContext.Provider>,
    );
  });
  expect(controller.stageProposals).toHaveLength(1);
  expect(controller.draft.isDirty).toBe(true);
  await act(async () => controller.settleStageProposal("summary", "reject"));
  expect(settle).toHaveBeenCalledExactlyOnceWith("summary", "reject");
  expect(
    controller.workflow?.steps.find(({ id }) => id === "summary")?.text,
  ).toBe("Reviewer typing still in progress.");
});
