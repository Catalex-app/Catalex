import { invoke } from "@/lib/desktop/core";

/** Review identity is independent of its source folder and selected files. */
export interface ReviewRecord {
  version: 1;
  id: string;
  reviewerProjectId: string;
  revision: number;
  /** The first of `files`; null until the reviewer chooses them. */
  mainPdf: string | null;
  /** Ordered project-relative PDFs under review. */
  files: string[];
}

export interface ReviewerProject {
  id: string;
  role: "reviewer";
  review: ReviewRecord;
}

export function openReviewerProject(projectRoot: string) {
  return invoke<ReviewerProject>("open_reviewer_project", { projectRoot });
}

/** Replaces the files under review; the first becomes the main paper. */
export function setReviewFiles(
  projectRoot: string,
  review: ReviewRecord,
  files: string[],
) {
  return invoke<ReviewRecord>("set_review_files", {
    projectRoot,
    reviewId: review.id,
    expectedRevision: review.revision,
    files,
  });
}
