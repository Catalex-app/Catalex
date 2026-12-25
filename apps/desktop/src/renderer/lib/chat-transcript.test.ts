import { expect, it } from "vitest";
import { buildTranscriptEntries } from "../../chat-transcript";

it("attributes Antigravity replies and results without relabeling users or unknown providers", () => {
  const message = { content: [{ type: "text", text: "Draft" }] };
  expect(
    buildTranscriptEntries([
      { type: "user", provider: "antigravity", message },
      { type: "assistant", provider: "antigravity", message },
      { type: "result", provider: "antigravity", result: "Done" },
      { type: "assistant", provider: "unknown", message },
      { type: "result", result: "Done" },
    ]),
  ).toEqual([
    "User: Draft",
    "Antigravity: Draft",
    "Antigravity: Done",
    "Assistant: Draft",
    "Assistant: Done",
  ]);
});
