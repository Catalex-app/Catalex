import { expect, type Locator, type Page } from "@playwright/test";
import type { AgentWorkspaceMode } from "../src/renderer/lib/agent-workspace";

export const stageDrawer = (page: Page) =>
  page.locator("[data-chat-drawer-panel]");

export const stageComposer = (page: Page) =>
  stageDrawer(page).locator("textarea[data-chat-composer-input]");

export const stageReply =
  "The point is clear. Consider making the reasoning more specific.";

export const summaryDraft =
  "The paper evaluates a document analysis method across several datasets.";

export const stagePrompt =
  "Check my draft against the paper and explain any issues.";

export async function showStagePrompts(drawer: Locator) {
  await expect(drawer).toBeVisible();
  const show = drawer.getByRole("button", { name: /^Show prompt(s| cards)$/ });
  if (await show.isVisible()) await show.click();
}

export const freeDiscussion = (page: Page) =>
  page.locator('[data-review-step="freeDiscussion"]');

export const freeDiscussionInput = (page: Page) =>
  freeDiscussion(page).locator("textarea[data-chat-composer-input]");

export async function addReviewedPdf(page: Page, file: string) {
  await page.getByRole("combobox", { name: "Viewed file" }).click();
  await page.getByRole("option", { name: "Configure files" }).click();
  const dialog = page.getByRole("dialog", { name: "Files to Review" });
  await dialog.getByRole("combobox", { name: "Add file" }).click();
  await page.getByRole("option", { name: file, exact: true }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function viewReviewedPdf(page: Page, file: string) {
  const viewed = page.getByRole("combobox", { name: "Viewed file" });
  await viewed.click();
  await page.getByRole("option").filter({ hasText: file }).click();
  await expect(viewed).toContainText(file);
}

export async function selectDrawerSize(drawer: Locator, size: "Mini" | "Half") {
  await drawer
    .getByRole("button", { name: "Toggle drawer" })
    .locator("..")
    .hover();
  await drawer.getByRole("button", { name: size, exact: true }).click();
  await expect(drawer).toHaveAttribute(
    "data-chat-drawer-mode",
    size.toLowerCase(),
  );
}

export async function selectReviewRange(
  editor: Locator,
  from: number,
  to: number,
) {
  await editor.evaluate(
    async (element, { from, to }) => {
      const modulePath = "/node_modules/.vite/deps/@codemirror_view.js";
      const { EditorView } = await import(modulePath);
      const view = EditorView.findFromDOM(element);
      view.dispatch({ selection: { anchor: from, head: to } });
      view.focus();
    },
    { from, to },
  );
}

export const stageStatus = (page: Page) =>
  page.locator("[data-review-stage-status]");

export async function setStageStatus(
  page: Page,
  status: "In progress" | "Done",
) {
  await stageStatus(page).click();
  await page.getByRole("menuitemradio", { name: status, exact: true }).click();
  await expect(stageStatus(page)).toHaveText(status);
}

export async function enqueueStageDraft(
  page: Page,
  mode: AgentWorkspaceMode,
  owner?: "summary" | "freeDiscussion",
) {
  await page.evaluate(
    (options) => window.__reviewerRoundHarness!.enqueueStageDraft(options),
    { mode, owner },
  );
}
