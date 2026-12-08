import { expect, it } from "vitest";
import { formatChatPrompt } from "./chat-prompt";
import { reviewerStageSelectionContext } from "./reviewer-agent-runtime";

it("sends the current Duet buffer's selected range as Author file context", () => {
  const buffer = "Intro\nFirst point\nSecond point";
  const selection = reviewerStageSelectionContext(
    { id: "weakPoints", label: "Weak Points" },
    buffer,
    { from: 12, to: 23, text: "point\nSecon" },
  );
  expect(selection).toEqual({
    filePath: "weak-points.md",
    label: "@Weak Points:2:7-3:6",
    selectedText: "point\nSecon",
  });
  expect(formatChatPrompt("Can you clarify this?", undefined, selection!)).toBe(
    "[Selected text]\nFile: weak-points.md\nRange: line 2, column 7 to line 3, column 6\nText:\npoint\nSecon\n\n[User request]\nCan you clarify this?",
  );
});
