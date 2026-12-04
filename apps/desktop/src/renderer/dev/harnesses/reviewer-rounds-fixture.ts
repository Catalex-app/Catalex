import type {
  ReviewerProject,
  ReviewRoundAction,
  ReviewRoundSwitch,
} from "@/lib/reviewer-project";
import { REVIEW_STEPS, reviewStageStatus } from "@/lib/reviewer-workflow";
import {
  createReviewerWorkflowFixture,
  fixtureMissing,
} from "./reviewer-workflow-fixture";

export function createReviewerRoundsFixture(
  project: ReviewerProject,
  fixture: ReturnType<typeof createReviewerWorkflowFixture>,
  demo: boolean,
) {
  const initial = createReviewerWorkflowFixture().initial();
  const records = new Map([
    [
      project.review.id,
      {
        name: "Initial review",
        createdAt: "2026-12-02T02:30:00Z",
        review: project.review,
        workflow: fixture.load(),
      },
    ],
  ]);
  if (demo) {
    const id =
      project.review.id === "review-fixture-earlier"
        ? "review-fixture-alternate"
        : "review-fixture-earlier";
    const other = structuredClone(initial);
    other.reviewId = id;
    other.viewingStep = "freeDiscussion";
    const discussion = other.steps.find(({ id }) => id === "freeDiscussion")!;
    discussion.selectedConversationId = "earlier-discussion";
    discussion.conversations = [
      {
        id: "earlier-discussion",
        title: "Earlier discussion",
        createdAt: "2026-12-01T02:30:00Z",
        draft: "An earlier question about the evaluation.",
      },
    ];
    records.set(id, {
      name: "Earlier round",
      createdAt: "2026-12-01T02:30:00Z",
      review: { ...project.review, id },
      workflow: other,
    });
  }
  const mainPdf = () => project.reviewFiles.paths[0] ?? "";
  const snapshot = () => {
    const current = records.get(project.review.id)!;
    current.workflow = fixture.load();
    return current;
  };
  const run = (action: ReviewRoundAction) => {
    snapshot();
    switch (action.type) {
      case "list":
        return Array.from(records, ([id, record]) => ({
          id,
          name: record.name,
          createdAt: record.createdAt,
          current: id === project.review.id,
          missing: mainPdf()
            ? fixtureMissing(record.workflow)
            : "Missing: main paper",
          done: REVIEW_STEPS.filter(
            ({ id }) => reviewStageStatus(record.workflow, id) === "done",
          ).length,
        }));
      case "rename":
        records.get(action.id)!.name = action.name;
        return;
      case "delete":
        for (const id of action.ids) records.delete(id);
        return;
    }
  };
  const switchRound = (action: ReviewRoundSwitch, expectedReviewId: string) => {
    if (expectedReviewId !== project.review.id)
      throw new Error("The active review round has changed");
    const current = snapshot();
    const id = action.type === "open" ? action.id : crypto.randomUUID();
    if (id === project.review.id)
      throw new Error("This review round is already open");
    if (action.type === "create") {
      records.set(id, {
        name: action.name,
        createdAt: new Date().toISOString(),
        review: { ...project.review, id },
        workflow: {
          ...structuredClone(initial),
          reviewId: id,
          dimensions: action.carryScales
            ? current.workflow.dimensions
            : initial.dimensions,
        },
      });
    }
    const target = records.get(id);
    if (!target) throw new Error("Review does not belong to this project");
    project.review = target.review;
    fixture.replace({
      ...structuredClone(target.workflow),
      mainPdf: mainPdf(),
    });
    return structuredClone(project);
  };
  return {
    run,
    switchRound,
    export: (id: string, kind: "review" | "trace") => {
      snapshot();
      const record = records.get(id);
      if (!record || !mainPdf()) throw new Error("Missing: main paper");
      fixture.export(kind, record.workflow);
    },
  };
}
