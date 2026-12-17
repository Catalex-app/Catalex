import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

// These tests cover returning-user creation flows, not first-run onboarding.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    );
  });
});

async function enableProjectActions(page: Page) {
  await page.evaluate(async () => {
    const [{ useClaudeSetupStore }, { useCodexSetupStore }] = await Promise.all(
      [
        import("/src/renderer/stores/claude-setup-store.ts"),
        import("/src/renderer/stores/codex-setup-store.ts"),
      ],
    );
    useClaudeSetupStore.setState({
      status: "ready",
      version: "test",
      accountEmail: "test@example.com",
    });
    useCodexSetupStore.setState({
      status: "ready",
      version: "test",
      accountLabel: "test",
    });
  });
}

async function elementWidth(page: Page, testId: string) {
  const bounds = await page.getByTestId(testId).boundingBox();
  expect(bounds).not.toBeNull();
  return bounds!.width;
}

test.describe("guided setup layout", () => {
  test("keeps the real welcome sidebar at a fixed width", async ({ page }) => {
    await page.setViewportSize({ width: 1120, height: 780 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.locator("#loading-screen").waitFor({ state: "detached" });
    await expect(page.getByTestId("welcome-layout")).toBeVisible();
    await enableProjectActions(page);

    const newProjectButton = page.getByRole("button", { name: "New Project" });
    await expect(newProjectButton).toBeEnabled();

    const initialWidth = await elementWidth(page, "welcome-sidebar-panel");
    expect(initialWidth).toBe(240);
    await expect(page.getByTestId("welcome-sidebar-resize-handle")).toHaveCount(
      0,
    );

    // The popup opens over Welcome and must not change the sidebar width.
    await newProjectButton.click();
    await page.setViewportSize({ width: 1600, height: 900 });
    const newProjectDialog = page.getByRole("dialog", { name: "New Project" });
    await expect(newProjectDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(newProjectDialog).toBeHidden();
    await expect(page.getByTestId("welcome-layout")).toBeVisible();

    await expect
      .poll(async () => {
        const width = await elementWidth(page, "welcome-sidebar-panel");
        return Math.abs(width - 240);
      })
      .toBeLessThanOrEqual(2);

    await page.setViewportSize({ width: 1400, height: 820 });
    await expect
      .poll(async () => {
        const width = await elementWidth(page, "welcome-sidebar-panel");
        return Math.abs(width - 240);
      })
      .toBeLessThanOrEqual(2);

    await saveEvidence(page, {
      path: "test-results/guided-setup-returned-welcome.png",
      fullPage: true,
    });
  });
});
