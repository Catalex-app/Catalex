import { expect, test } from "bun:test";
import { reviewerOptions } from "./reviewer-turn.js";

const turn = {
  claudeCliPath: "/claude",
  cwd: "/review/runtime",
  prompt: "Check this human review point.",
  systemPrompt: "Review assistance only.",
};

test("reviewer policy retains user connection settings while removing execution capabilities", async () => {
  const options = reviewerOptions(turn);
  expect(options).toMatchObject({
    tools: [],
    allowedTools: [],
    mcpServers: {},
    plugins: [],
    strictMcpConfig: true,
    settingSources: ["user"],
    settings: { disableAllHooks: true },
    permissionMode: "dontAsk",
    persistSession: false,
    maxTurns: 1,
  });
  expect(options.resume).toBeUndefined();
  expect(options.continue).toBeUndefined();
  expect(
    await options.canUseTool?.(
      "Bash",
      { command: "touch /source/paper" },
      {
        signal: new AbortController().signal,
        toolUseID: "attempt",
      },
    ),
  ).toMatchObject({ behavior: "deny" });
});

test("reviewer model and effort use the author model picker contract", () => {
  expect(reviewerOptions({ ...turn, model: "default" }).model).toBeUndefined();
  expect(
    reviewerOptions({ ...turn, model: "custom-model", effort: "high" }),
  ).toMatchObject({
    model: "custom-model",
    effort: "high",
    thinking: { type: "adaptive" },
  });
});

test("native null model and effort become absent SDK options", () => {
  const options = reviewerOptions({ ...turn, model: null, effort: null });
  expect(options.model).toBeUndefined();
  expect(options.effort).toBeUndefined();
  expect(reviewerOptions({ ...turn, model: " " }).model).toBeUndefined();
});
