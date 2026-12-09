import { expect, test } from "@playwright/test";

test("Guided stage finds and replaces only its own document and restores focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all&draft=weakPoints");
  const card = page.locator('[data-review-card="editor"]');
  const editor = card.getByRole("textbox", { name: "Review point" });
  const bar = card.getByTestId("editor-search-panel");
  const input = bar.getByRole("textbox", { name: "Search", exact: true });
  const match = bar.getByRole("status");
  const text = "Outcome one.\nOutcome two.\nOutcome three.";
  await editor.fill(text);
  await card.getByRole("button", { name: "Find", exact: true }).click();
  await expect(input).toBeFocused();
  await expect(bar.getByRole("group", { name: "Search scope" })).toHaveCount(0);
  await input.fill("Outcome");
  await expect(match).toHaveText("1/3");
  await bar.getByRole("button", { name: "Find Next" }).click();
  await expect(match).toHaveText("2/3");
  await bar.getByRole("button", { name: "Find Previous" }).click();
  await expect(match).toHaveText("1/3");
  await input.press("Shift+Enter");
  await expect(match).toHaveText("3/3");

  await bar.getByRole("button", { name: "Toggle Replace" }).click();
  const replacement = bar.getByPlaceholder("Replace...");
  await expect(replacement).toBeFocused();
  await replacement.fill("Result");
  await bar.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(editor).toContainText("Result three.");
  await expect(match).toContainText("/2");
  await bar.getByRole("button", { name: "Replace All" }).click();
  await expect(editor).toHaveText("Result one.Result two.Result three.");
  await expect(match).toHaveText("0/0");
  await bar.getByRole("button", { name: "Close", exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(bar).toHaveCount(0);
  await editor.press("ControlOrMeta+f");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Outcome");

  const weakPoints = page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: /^Weak Points.*Proposal waiting$/ });
  await weakPoints.click();
  const proposal = card.locator("[data-proposed-changes-panel]");
  await expect(proposal).toBeVisible();
  await expect(bar).toHaveCount(0);
  await editor.focus();
  await editor.press("ControlOrMeta+f");
  await expect(input).toBeFocused();
  await input.fill("experimental scope");
  await expect(match).toHaveText("0/0");
  await input.fill("broad applicability");
  await expect(match).toHaveText("1/1");
  await expect(
    bar.getByRole("button", { name: "Toggle Replace" }),
  ).toBeEnabled();
  await input.press("ControlOrMeta+h");
  await replacement.fill("generalizability");
  await bar.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(editor).toContainText(
    "too few datasets to establish generalizability.",
  );
  await expect(match).toHaveText("0/0");
  await expect(
    proposal.getByRole("button", { name: "Accept All" }),
  ).toBeEnabled();
  await bar.getByRole("button", { name: "Close", exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(bar).toHaveCount(0);

  await page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: /^Summary/ })
    .click();
  await expect(editor).toHaveText("Result one.Result two.Result three.");
});
