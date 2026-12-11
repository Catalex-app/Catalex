import {
  ReviewFileNavigation,
  type ReviewFileNavigationProps,
} from "./review-file-navigation";

export const AGENT_REVIEW_NAVIGATION_COLORS = {
  light: "var(--color-emerald-700)",
  dark: "#36ad5e",
  hoverForeground: "white",
};

export const PENDING_AI_REVIEW_TEXT_CLASS =
  "text-emerald-700 dark:text-emerald-400";
export const PENDING_AI_REVIEW_SELECTED_CLASS =
  "bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-600/20 dark:hover:bg-emerald-600/30";

export function AgentReviewFileNavigation(props: ReviewFileNavigationProps) {
  return (
    <ReviewFileNavigation
      {...props}
      labels={{
        title: "Review",
        group: "Review files",
        pending: "files awaiting review",
        previous: "Previous review file",
        previousHint: "Previous file awaiting review",
        next: "Next review file",
        nextHint: "Next file awaiting review",
        openFirst: "Open the first file awaiting review",
      }}
      colors={AGENT_REVIEW_NAVIGATION_COLORS}
    />
  );
}
