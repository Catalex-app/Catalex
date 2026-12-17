import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

test("welcome screen exposes draggable header region", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.stack || error.message);
  });

  await page.addInitScript(() =>
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    ),
  );
  await page.goto("/", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByText("Projects", { exact: true })).toBeVisible();
  const dragRegion = page.locator('[data-welcome-header-drag-region="true"]');
  await expect(dragRegion).toBeVisible();
  await expect(dragRegion).toHaveAttribute("data-window-drag-region", "true");

  await saveEvidence(page, {
    path: "/tmp/catalex-welcome-header-drag-region.png",
    fullPage: true,
  });

  expect(
    pageErrors,
    `page errors: ${JSON.stringify(pageErrors, null, 2)}`,
  ).toEqual([]);
});
