import { expect, test, type Locator } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function capture(editor: Locator, name: string) {
  await editor.page().evaluate(() => document.fonts.ready.then(() => true));
  await saveEvidence(editor.locator(".cm-editor"), {
    path: `test-results/math-${name}.png`,
    animations: "disabled",
  });
}

test("Author previews the current formula without moving source", async ({
  page,
}) => {
  await page.goto("/?debug=markdown-preview");
  const editor = page.locator(".cm-content");
  const box = page.getByTestId("markdown-math-preview");
  await editor.fill("The energy is $E=mc^2$");
  await editor.press("End");
  await editor.press("ArrowLeft");
  await expect(box.locator(".katex")).toBeVisible();
  await capture(page.locator("body"), "inline");
  await page.keyboard.type("+1");
  await expect(box.locator("annotation")).toHaveText("E=mc^2+1");
  await expect(editor).toHaveText("The energy is $E=mc^2+1$");
  await editor.press("ArrowRight");
  await expect(box).toBeHidden();

  await editor.fill(
    "The Gaussian integral\n\n$$\n\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}\n$$",
  );
  await editor.press("Control+End");
  await editor.press("ArrowUp");
  await expect(box.locator(".katex-display .katex")).toBeVisible();
  await capture(page.locator("body"), "display");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(box).toBeHidden();
  await editor.focus();
  await expect(box.locator(".katex-display")).toBeVisible();
  await capture(page.locator("body"), "dark");

  await editor.fill(`${"A line of text.\n".repeat(60)}Result: $a+b$`);
  await editor.press("Control+End");
  await editor.press("ArrowLeft");
  await expect(box).toBeVisible();
  const scroll = page.locator(".cm-scroller");
  await scroll.evaluate((el) => {
    const line = el.querySelector(".cm-line:last-child")!;
    el.scrollTop +=
      line.getBoundingClientRect().bottom -
      el.getBoundingClientRect().bottom +
      8;
  });
  await expect
    .poll(async () => {
      const bounds = (await scroll.boundingBox())!;
      const line = (await editor.locator(".cm-line").last().boundingBox())!;
      const rect = await box.boundingBox();
      return (
        rect &&
        rect.y >= bounds.y &&
        rect.y + rect.height <= line.y &&
        rect.x >= bounds.x &&
        rect.x + rect.width <= bounds.x + bounds.width
      );
    })
    .toBe(true);
  await scroll.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(box).toBeHidden();
});

test("Guided review stages preview Markdown math", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all&draft=weakPoints");
  const card = page.locator('[data-review-card="editor"]');
  const editor = card.getByRole("textbox", { name: "Review point" });
  await editor.fill("Explain the estimate $\\hat{y}=mx+b$");
  await editor.press("End");
  await editor.press("ArrowLeft");
  await expect(
    card.getByTestId("markdown-math-preview").locator(".katex"),
  ).toBeVisible();
  await capture(card, "guided");
});

test("Freeform previews math in Markdown notes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const project = page.getByTestId("reviewer-project");
  await project.getByRole("tab", { name: "Artisan", exact: true }).click();
  await project.locator('[data-sidebar-file-id="notes.md"]').click();
  const editor = project.locator(
    '[data-reviewer-workspace="writing"] .cm-content',
  );
  await expect(editor).toContainText("Supporting notes");
  await editor.fill("Compare $x+y$");
  await editor.press("End");
  await editor.press("ArrowLeft");
  await expect(
    project.getByTestId("markdown-math-preview").locator(".katex"),
  ).toBeVisible();
});
