import { invoke } from "@/lib/desktop/core";

/** Review identity is independent of its source folder and selected PDF. */
export interface ReviewRecord {
  version: 1;
  id: string;
  reviewerProjectId: string;
  revision: number;
  /** Project-relative path; null until the reviewer chooses the paper. */
  mainPdf: string | null;
}

export interface ReviewerProject {
  id: string;
  sourceProjectId: string;
  review: ReviewRecord;
}

export function openReviewerProject(projectRoot: string) {
  return invoke<ReviewerProject>("open_reviewer_project", { projectRoot });
}

/** Binding is explicit and permanent for this initial single-review workflow. */
export function selectReviewMainPdf(
  projectRoot: string,
  review: ReviewRecord,
  mainPdf: string,
) {
  return invoke<ReviewRecord>("select_review_main_pdf", {
    projectRoot,
    reviewId: review.id,
    expectedRevision: review.revision,
    mainPdf,
  });
}
