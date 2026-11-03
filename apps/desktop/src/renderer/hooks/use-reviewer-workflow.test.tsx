import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useReviewerWorkflow,
  type ReviewerWorkflowController,
} from "./use-reviewer-workflow";
import {
  REVIEW_STEPS,
  loadReviewWorkflow,
  updateReviewWorkflow,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";
import { prepareReviewPaper } from "@/lib/reviewer-evidence";
import { invoke } from "@/lib/desktop/core";

vi.mock("@/lib/desktop/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/reviewer-evidence", () => ({ prepareReviewPaper: vi.fn() }));
vi.mock("@/lib/reviewer-workflow", async (original) => ({
  ...(await original<typeof import("@/lib/reviewer-workflow")>()),
  loadReviewWorkflow: vi.fn(),
  updateReviewWorkflow: vi.fn(),
}));

let root: Root;
let controller: ReviewerWorkflowController;
let saved: ReviewWorkflow;

function Harness() {
  controller = useReviewerWorkflow("/paper", "paper.pdf");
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
    currentStep: "summary",
    viewingStep: "summary",
    viewingPointId: null,
    steps: REVIEW_STEPS.map(({ id }) => ({ id, points: [], skipped: false })),
    dimensions: [],
    assessment: [],
    events: [],
    outputs: null,
  };
  vi.mocked(loadReviewWorkflow).mockImplementation(async () =>
    structuredClone(saved),
  );
  vi.mocked(invoke).mockResolvedValue(null);
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("saves typing that continues during the first write into the same new point", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(updateReviewWorkflow).mockImplementation(
    async (revision, action) => {
      expect(revision).toBe(saved.revision);
      if (action.type === "addPoint") {
        await gate;
        saved.steps[0].points.push({
          id: "point-1",
          revision: 0,
          originalText: action.text,
          submittedText: null,
          proposedBy: "human",
          status: "drafting",
          aiResponse: "",
          proposedText: null,
          finalText: null,
          discussion: [],
          discussionDraft: "",
          evidenceIds: [],
        });
        saved.viewingPointId = "point-1";
      } else if (action.type === "editPoint") {
        expect(action.pointId).toBe("point-1");
        saved.steps[0].points[0].originalText = action.text;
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
  expect(saved.steps[0].points).toHaveLength(1);
  expect(saved.steps[0].points[0].originalText).toBe(
    "First words, completed while saving.",
  );
  expect(controller.draft.dirty).toBe(false);
  expect(controller.draft.pointId).toBe("point-1");
  expect(updateReviewWorkflow).toHaveBeenCalledTimes(2);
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

it("cancels during paper preparation without starting a provider request afterward", async () => {
  let release!: (paper: Awaited<ReturnType<typeof prepareReviewPaper>>) => void;
  vi.mocked(prepareReviewPaper).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let starting!: Promise<void>;
  await act(async () => {
    starting = controller.startAgent("suggest", { provider: "codex" });
    for (let index = 0; index < 5; index++) await Promise.resolve();
  });
  await vi.waitFor(() => expect(prepareReviewPaper).toHaveBeenCalledOnce());
  let stopping!: Promise<void>;
  await act(async () => {
    stopping = controller.cancel();
    await Promise.resolve();
  });
  await act(async () => {
    release({
      mainPdf: "paper.pdf",
      documentRevision: "a".repeat(40),
      pages: [{ page: 1, text: "Paper text" }],
    });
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
  saved.currentStep = "strongPoints";
  saved.viewingPointId = "point-1";
  saved.steps[0].points.push({
    id: "point-1",
    revision: 0,
    originalText: "Original",
    submittedText: "Original",
    proposedBy: "human",
    status: "keptOriginal",
    aiResponse: "",
    proposedText: null,
    finalText: "Original",
    discussion: [],
    discussionDraft: "",
    evidenceIds: [],
  });
  await act(async () => {
    await controller.reload();
  });
  const ordered: string[] = [];
  vi.mocked(updateReviewWorkflow).mockImplementation(async (_, action) => {
    ordered.push(action.type);
    const point = saved.steps[0].points[0];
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
  expect(saved.steps[0].points[0].finalText).toBe("Revised original");
  expect(controller.workflow?.viewingStep).toBe("strongPoints");
});

it("sends only editable output fields to the strict native action schema", async () => {
  saved.currentStep = "review";
  saved.viewingStep = "review";
  saved.outputs = {
    review: "Review",
    trace: "Trace",
    sourceRevision: 0,
    edited: false,
    stale: false,
  };
  await act(async () => {
    await controller.reload();
  });
  vi.mocked(updateReviewWorkflow).mockResolvedValue({ ...saved, revision: 1 });
  act(() =>
    controller.setOutputs({ ...controller.outputs!, review: "Edited review" }),
  );
  await act(async () => {
    await controller.flush();
  });
  expect(updateReviewWorkflow).toHaveBeenCalledWith(0, {
    type: "editOutputs",
    review: "Edited review",
    trace: "Trace",
  });
});
