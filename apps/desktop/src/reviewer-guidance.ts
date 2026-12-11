import type { LibraryPrompt, PromptIconName } from "./prompt-library";
import guidance from "./reviewer-guidance.json";

export type ReviewStep =
  | "freeDiscussion"
  | "summary"
  | "strongPoints"
  | "weakPoints"
  | "questions"
  | "feedback"
  | "otherComments"
  | "assessment"
  | "review"
  | "trace";

export type ReviewerPromptAction = "feedback" | "rewrite" | "ask";

interface ReviewStageGuidance {
  id: ReviewStep;
  label: string;
  reviewHeading: string;
  kind: "single" | "assessment" | "discussion";
  placeholder: string;
  description?: string;
  optional: boolean;
  instructions: string;
  prompts: {
    id: string;
    title?: string;
    description?: string;
    prompt: string;
    action: ReviewerPromptAction;
    icon: PromptIconName;
    availability?: LibraryPrompt["availability"];
  }[];
}

// The native guidance test validates the same bundled JSON against the built-in stages.
export const REVIEW_GUIDANCE_STAGES =
  guidance.stages as readonly ReviewStageGuidance[];
