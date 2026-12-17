import { expect, test } from "@playwright/test";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import { saveEvidence } from "./evidence";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(4096));
});

test("Claude permissions show the action and send only the selected scope @core", async ({
  page,
}) => {
  await page.goto("/?debug=agent-pause&provider=claude");
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  const fixture = await page.evaluateHandle(async () => {
    const load = async (name: string) => {
      const url = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find(
          (entry) =>
            new URL(entry).pathname === `/src/renderer/stores/${name}.ts`,
        );
      if (!url) throw new Error(`Missing module ${name}`);
      return import(url);
    };
    const { useAgentChatStore } = await load("agent-chat-store");
    const { useAgentQuestionStore } = await load("agent-question-store");
    const state = useAgentChatStore.getState();
    const tab = state.tabs.find((item: any) => item.id === state.activeTabId);
    const bridgePath = "/src/renderer/lib/desktop/bridge.ts";
    const bridge: BrowserHarness = (await import(bridgePath)).browserHarness();
    const invoke = bridge.invoke.bind(bridge);
    const answers: unknown[] = [];
    bridge.invoke = async (command, args, options) => {
      if (command !== "answer_agent_question")
        return invoke(command, args, options);
      answers.push(args);
      return null;
    };
    const owner = { tabId: tab.id, sessionId: tab.runtimeSessionKey };
    const ask = (requestId: string) =>
      useAgentQuestionStore.getState().receive({
        ...owner,
        requestId,
        permission: true,
        projectRoot: "/pause-project",
        question: "Allow Claude to use this tool?",
        details: 'Tool: ExampleTool\n\n{"path":"main.tex"}',
        options: [
          { label: "Deny", description: "Do not run this action." },
          { label: "Approve once", description: "Only this call." },
          {
            label: "Approve suggested rule",
            description:
              "Apply Claude's suggested permissions to this session.",
          },
        ],
      });
    return { owner, ask, answers };
  });
  const question = page.getByRole("region", { name: "Agent question" });
  const choices = ["Deny", "Approve once", "Approve suggested rule"];
  const owner = await fixture.evaluate(({ owner }) => owner);
  const expected = [];
  for (const [index, choice] of choices.entries()) {
    const requestId = `permission-${index}`;
    await fixture.evaluate(({ ask }, id) => ask(id), requestId);
    await expect(question).toBeVisible();
    if (index === 0) {
      await question.getByText("Action details", { exact: true }).click();
      await expect(question.locator("pre")).toContainText('"path":"main.tex"');
      for (const name of choices)
        await expect(
          question.getByRole("button", { name, exact: true }),
        ).toBeVisible();
      await expect(
        question.getByRole("button", { name: "Skip", exact: true }),
      ).toHaveCount(0);
      await expect(
        question.getByPlaceholder("Or type your own answer"),
      ).toHaveCount(0);
      await saveEvidence(
        page,
        test.info().outputPath("claude-permission-prompt.png"),
      );
    }
    await question.getByRole("button", { name: choice, exact: true }).click();
    await expect(question).toHaveCount(0);
    expected.push({ ...owner, requestId, answer: choice });
    expect(await fixture.evaluate(({ answers }) => answers)).toEqual(expected);
  }
  await fixture.dispose();
});
