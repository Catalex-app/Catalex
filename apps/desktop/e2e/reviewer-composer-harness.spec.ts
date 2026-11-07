import { expect, test } from "@playwright/test";
import type { ReviewWorkflow } from "../src/renderer/lib/reviewer-workflow";

test("reviewer composer sizes content after mode transfers and width changes", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/?debug=reviewer-workspace");
  await page.waitForFunction(() => !!window.__reviewerHarness);
  await page.evaluate(() => {
    const state: ReviewWorkflow = window.__reviewerHarness!.load();
    state.currentStep = state.viewingStep = "strongPoints";
    state.summary = { phase: "completed", view: "discussion" };
    state.steps[1].points = [
      {
        id: "strength",
        revision: 0,
        originalText: "A clear presentation.",
        submittedText: "A clear presentation.",
        proposedBy: "human",
        status: "drafting",
        aiResponse: "",
        proposedText: null,
        finalText: null,
        discussion: [],
        discussionDraft: "",
        evidenceIds: [],
      },
    ];
    state.viewingPointId = "strength";
    localStorage.setItem(
      "catalex-reviewer-workflow-harness-summary-progress",
      JSON.stringify(state),
    );
  });
  await page.reload();
  const input = page.getByRole("textbox", {
    name: "Review message",
    exact: true,
  });
  await expect(input).toBeVisible();
  const height = () =>
    input.evaluate((element) => element.getBoundingClientRect().height);
  const change = async (mode: "mini" | "half" | "full") => {
    const handle = page.getByRole("button", {
      name: "Toggle drawer",
      exact: true,
    });
    if (await handle.count()) await handle.locator("..").hover();
    const label = { mini: "Collapsed", half: "Expanded", full: "Workspace" }[
      mode
    ];
    await page.locator(`[data-chat-display="${label}"]`).click();
    await page.waitForFunction(
      (mode) =>
        document
          .querySelector("[data-reviewer-chat-mode]")
          ?.getAttribute("data-reviewer-chat-mode") === mode &&
        !document.querySelector('[data-workspace-layout-animating="true"]') &&
        [...document.querySelectorAll("[data-composer-transfer-phase]")].every(
          (element) =>
            element.getAttribute("data-composer-transfer-phase") === "idle",
        ),
      mode,
    );
  };
  for (let round = 0; round < 3; round++) {
    for (const mode of ["half", "full", "mini"] as const) {
      await change(mode);
      await expect(input).toHaveValue("");
      await expect.poll(height).toBe(mode === "mini" ? 32 : 40);
    }
  }
  const sizingError = () =>
    input.evaluate((element) => {
      const actual = element.getBoundingClientRect().height;
      const previous = element.style.height;
      element.style.height = "auto";
      const natural = Math.min(element.scrollHeight, 160);
      element.style.height = previous;
      return Math.abs(actual - natural);
    });
  const message = "Please discuss this strength and its limitations. ".repeat(
    5,
  );
  await input.fill(message);
  for (const mode of ["half", "full"] as const) {
    await change(mode);
    await expect(input).toHaveValue(message);
    await expect.poll(sizingError).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(sizingError).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect.poll(sizingError).toBeLessThanOrEqual(1);
  await input.fill("");
  await expect.poll(height).toBe(40);
});
