import type { PromptIconName } from "./prompt-library";
import guidance from "./reviewer-guidance.json";

export type ReviewStep =
  | "summary"
  | "strongPoints"
  | "weakPoints"
  | "questions"
  | "feedback"
  | "assessment"
  | "review";

export type ReviewerPromptAction =
  | "check-summary"
  | "feedback"
  | "rewrite"
  | "split"
  | "suggest"
  | "retry";

interface ReviewStageGuidance {
  id: ReviewStep;
  label: string;
  reviewHeading: string;
  kind: "single" | "multi" | "assessment" | "output";
  placeholder: string;
  optional: boolean;
  requires: ReviewStep[];
  instructions: string;
  prompts: {
    id: string;
    title: string;
    prompt: string;
    action: ReviewerPromptAction;
    icon: PromptIconName;
  }[];
}

// The native guidance test validates the same bundled JSON against the built-in stages.
export const REVIEW_GUIDANCE_STAGES =
  guidance.stages as readonly ReviewStageGuidance[];
