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
  | { type: "rename"; id: string; name: string }
  | { type: "delete"; ids: string[] };

export type ReviewRoundSwitch =
  | { type: "create"; name: string; carryScales: boolean }
  | { type: "open"; id: string };

/** Review identity is independent of its source folder and selected files. */
export interface ReviewRecord {
  version: 1;
  id: string;
  reviewerProjectId: string;
}

interface ReviewFiles {
  revision: number;
  /** Ordered project-relative PDFs. The first is the main paper. */
  paths: string[];
}

export interface ReviewerProject {
  id: string;
  role: "reviewer";
  review: ReviewRecord;
  reviewFiles: ReviewFiles;
}

export function openReviewerProject(projectRoot: string) {
  return invoke<ReviewerProject>("open_reviewer_project", { projectRoot });
}

/** Replaces the files under review; the first becomes the main paper. */
export function setReviewFiles(
  projectRoot: string,
  project: ReviewerProject,
  files: string[],
) {
  return invoke<ReviewFiles>("set_review_files", {
    projectRoot,
    projectId: project.id,
    expectedRevision: project.reviewFiles.revision,
    files,
  });
}
