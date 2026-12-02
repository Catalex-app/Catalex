import type {
  ReviewerProject,
  ReviewRoundAction,
} from "@/lib/reviewer-project";
import { REVIEW_STEPS, reviewStageStatus } from "@/lib/reviewer-workflow";
import {
  createReviewerWorkflowFixture,
  fixtureMissing,
} from "./reviewer-workflow-fixture";

export function createReviewerRoundsFixture(
  project: ReviewerProject,
  fixture: ReturnType<typeof createReviewerWorkflowFixture>,
) {
  const initial = createReviewerWorkflowFixture().load();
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
  const run = (action: ReviewRoundAction) => {
    const current = records.get(project.review.id)!;
    current.review = project.review;
    current.workflow = fixture.load();
    switch (action.type) {
      case "list":
        return Array.from(records, ([id, record]) => ({
          id,
          name: record.name,
          createdAt: record.createdAt,
          current: id === project.review.id,
          missing: record.review.mainPdf
            ? fixtureMissing(record.workflow)
            : "Missing: main paper",
          done: REVIEW_STEPS.filter(
            ({ id }) => reviewStageStatus(record.workflow, id) === "done",
          ).length,
        }));
      case "create": {
        const id = crypto.randomUUID();
        const files = action.carryFiles ? current.review.files : [];
        const workflow = {
          ...structuredClone(initial),
          reviewId: id,
          mainPdf: files[0] ?? "",
          dimensions: action.carryScales
            ? current.workflow.dimensions
            : initial.dimensions,
        };
        const review = {
          ...current.review,
          id,
          revision: 0,
          files,
          mainPdf: files[0] ?? null,
        };
        records.set(id, {
          name: action.name,
          createdAt: new Date().toISOString(),
          review,
          workflow,
        });
        project.review = review;
        fixture.replace(workflow);
        return;
      }
      case "open": {
        const record = records.get(action.id)!;
        project.review = record.review;
        fixture.replace(record.workflow);
        return;
      }
      case "rename":
        records.get(action.id)!.name = action.name;
        return;
      case "delete":
        for (const id of action.ids) records.delete(id);
        return;
    }
  };
  return {
    run,
    export: (id: string, kind: "review" | "trace") => {
      const record = records.get(id);
      if (!record?.review.mainPdf) throw new Error("Missing: main paper");
      fixture.export(kind, record.workflow);
    },
  };
}
