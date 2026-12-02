import { invoke } from "@/lib/desktop/core";

export interface ReviewRound {
  id: string;
  name: string;
  createdAt: string;
  done: number;
  missing: string | null;
  current: boolean;
}

export type ReviewRoundAction =
  | { type: "list" }
  | { type: "create"; name: string; carryFiles: boolean; carryScales: boolean }
  | { type: "open"; id: string }
  | { type: "rename"; id: string; name: string }
  | { type: "delete"; ids: string[] };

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
