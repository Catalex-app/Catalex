import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

const root = "/browser-demo/Comment Review";
async function openManager(page: Page) {
  await page.goto("/?debug=comment-workspace&disconnected=1");
  const sidebar = page.locator('[data-sidebar-section="comment-visibility"]');
  await sidebar.locator("button").first().click();
  await sidebar.getByRole("button", { name: "Manage", exact: true }).click();
  return page.getByRole("dialog");
}

test("file rows start collapsed and expose read-only comments separately from selection", async ({
  page,
}) => {
  const dialog = await openManager(page);
  await expect(dialog.locator("[data-comment-link-group]")).toHaveCount(4);
  await expect(
    dialog.getByRole("button", { name: /Mark selected|Delete selected/ }),
  ).toHaveCount(0);
  const group = dialog.locator('[data-comment-link-group="old-manuscript.md"]');
  await expect(group.getByText("Disconnected", { exact: true })).toBeVisible();
  const expand = group.getByRole("button", {
    name: "Expand disconnected comments in old-manuscript.md",
  });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(group.getByText("Please clarify the baseline.")).toBeHidden();
  await expand.click();
  await expect(group.getByText("Please clarify the baseline.")).toBeVisible();
  await expect(group.getByRole("checkbox")).toHaveCount(1);
  await expect(group.getByRole("checkbox")).not.toBeChecked();
  await group.getByRole("checkbox").check();
  await expect(group.getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(
    dialog.getByRole("button", {
      name: "Reconnect comments to file",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(dialog).toHaveCSS("opacity", "1");
  await saveEvidence(page, {
    path: "test-results/unified-comment-manager.png",
    animations: "disabled",
  });
});

test("author-specific clear applies to mixed connected and disconnected selections", async ({
  page,
}) => {
  const dialog = await openManager(page);
  await dialog
    .getByLabel("Select file review-notes.md", { exact: true })
    .check();
  await dialog
    .getByLabel("Select disconnected file old-manuscript.md", { exact: true })
    .check();
  await expect(
    dialog.getByRole("button", {
      name: "Reconnect comments to file",
      exact: true,
    }),
  ).toBeDisabled();
  const author = dialog.getByRole("tablist", { name: "Comments to clear" });
  await author.getByRole("tab", { name: /^Agent \(\d+\)$/ }).click();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "agent comments cleared",
  );
  const state = await page.evaluate(
    (root) => ({
      connected: JSON.parse(
        localStorage.getItem(`catalex-harness-comments:${root}`)!,
      ),
      disconnected: JSON.parse(
        localStorage.getItem(`catalex-harness-disconnected:${root}`)!,
      ),
    }),
    root,
  );
  expect(state.connected["review-notes.md"].length).toBeGreaterThan(0);
  expect(
    state.connected["review-notes.md"].every(
      (comment: { origin?: unknown }) => !comment.origin,
    ),
  ).toBe(true);
  expect(state.disconnected["old-manuscript.md"].length).toBe(4);
  expect(
    state.disconnected["old-manuscript.md"].every(
      (comment: { origin?: unknown }) => !comment.origin,
    ),
  ).toBe(true);
  expect(state.connected["sample.tex"].length).toBe(2);
  await dialog
    .getByLabel("Select disconnected file old-manuscript.md", { exact: true })
    .check();
  await expect(
    dialog.getByRole("button", { name: "Continue", exact: true }),
  ).toBeDisabled();
  await author.getByRole("tab", { name: /^Human \(\d+\)$/ }).click();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(
    dialog.locator('[data-comment-link-group="old-manuscript.md"]'),
  ).toHaveCount(0);
  await expect(
    dialog.locator('[data-comment-link-group="review-notes.md"]'),
  ).toBeVisible();
});

test("filter changes reset selection and select-all is limited to visible file groups", async ({
  page,
}) => {
  const dialog = await openManager(page);
  const filters = dialog.getByRole("tablist", {
    name: "File connection status",
  });
  await filters.getByRole("tab", { name: /^Connected \(\d+\)$/ }).click();
  await dialog.getByLabel("Select all files", { exact: true }).check();
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(4);
  await filters.getByRole("tab", { name: /^Disconnected \(\d+\)$/ }).click();
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await dialog.getByLabel("Select all files", { exact: true }).check();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(
    dialog.getByText("No disconnected comments.", { exact: true }),
  ).toBeVisible();
  await filters.getByRole("tab", { name: /^All \(\d+\)$/ }).click();
  await expect(dialog.locator("[data-comment-link-group]")).toHaveCount(3);
});

test("reduced motion applies nested comment filters and expansion immediately", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dialog = await openManager(page);
  await dialog.getByRole("tab", { name: /^Disconnected/ }).click();
  const row = dialog.locator('[data-comment-link-group="old-manuscript.md"]');
  const expand = row.getByRole("button", {
    name: /Expand disconnected comments/,
  });
  await expand.click();
  await expect(row.getByText("Please clarify the baseline.")).toBeVisible();
  await row.getByRole("button", { name: /Collapse/ }).click();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect(
    await dialog.evaluate((el) =>
      el
        .getAnimations()
        .some((animation) =>
          animation.effect?.getKeyframes().some((frame) => frame.height),
        ),
    ),
  ).toBe(false);
});

test("file groups preview conflicts, relink, and stay open with updated results @release", async ({
  page,
}) => {
  const dialog = await openManager(page);
  await dialog.getByRole("tab", { name: /^Disconnected \(\d+\)$/ }).click();
  await dialog
    .getByLabel("Select disconnected file old-manuscript.md", { exact: true })
    .check();
  await expect(dialog.getByRole("checkbox")).toHaveCount(2);
  await dialog
    .getByRole("button", { name: "Reconnect comments to file", exact: true })
    .click();
  const target = dialog.getByRole("combobox", {
    name: "Target file",
    exact: true,
  });
  const submit = dialog.getByRole("button", { name: "Continue", exact: true });
  await target.fill("sample.tex");
  await page.getByRole("option", { name: "sample.tex", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("already has comments");
  await expect(submit).toBeDisabled();
  await target.fill("manuscript.md");
  await page
    .getByRole("option", { name: "manuscript.md", exact: true })
    .click();
  await expect(submit).toBeEnabled();
  await expect(dialog).toHaveCSS("opacity", "1");
  await saveEvidence(page, {
    path: "test-results/comment-file-relink.png",
    animations: "disabled",
  });
  await submit.click();
  await expect(
    dialog.getByRole("tab", { name: "Disconnected (0)", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    dialog.getByText("No disconnected comments.", { exact: true }),
  ).toBeVisible();
  await saveEvidence(page, {
    path: "test-results/comment-file-relink-stays-disconnected.png",
    animations: "disabled",
  });
  await expect(dialog.getByRole("status")).toContainText(
    "linked to manuscript.md",
  );
  // Only the user's tab click changes the filter after reconnecting.
  await dialog.getByRole("tab", { name: /^Connected \(\d+\)$/ }).click();
  await expect(
    dialog.locator('[data-comment-link-group="manuscript.md"]'),
  ).toBeVisible();
  // A mistaken link can be corrected from the Connected filter.
  await dialog.getByLabel("Select file manuscript.md", { exact: true }).check();
  await dialog
    .getByRole("button", { name: "Reconnect comments to file", exact: true })
    .click();
  await target.fill("manuscript.md");
  await page
    .getByRole("option", { name: "manuscript.md", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("different file");
  await expect(submit).toBeDisabled();
  // Multiple files permit only Clear, and selection never includes individual comments.
  await dialog.getByLabel("Select file sample.tex", { exact: true }).check();
  await expect(
    dialog.getByRole("button", {
      name: "Reconnect comments to file",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(
    dialog.locator('[data-comment-link-group="manuscript.md"]'),
  ).toHaveCount(0);
  await expect(
    dialog.locator('[data-comment-link-group="sample.tex"]'),
  ).toHaveCount(0);
  await expect(
    dialog.locator('[data-comment-link-group="review-notes.md"]'),
  ).toBeVisible();
  await expect(dialog.getByRole("status")).toContainText("comments cleared");
  await expect(
    dialog.getByRole("tab", { name: /^Connected \(\d+\)$/ }),
  ).toHaveAttribute("aria-selected", "true");
});

test("relink rechecks a target occupied after successful preview @release", async ({
  page,
}) => {
  const dialog = await openManager(page);
  await dialog.getByRole("tab", { name: /^Disconnected \(\d+\)$/ }).click();
  await dialog
    .getByLabel("Select disconnected file old-manuscript.md", { exact: true })
    .check();
  await dialog
    .getByRole("button", { name: "Reconnect comments to file", exact: true })
    .click();
  await dialog
    .getByRole("combobox", { name: "Target file" })
    .fill("manuscript");
  await page
    .getByRole("option", { name: "manuscript.md", exact: true })
    .click();
  const submit = dialog.getByRole("button", { name: "Continue", exact: true });
  await expect(submit).toBeEnabled();
  await page.evaluate(() => {
    const key = "catalex-harness-comments:/browser-demo/Comment Review";
    const files = JSON.parse(localStorage.getItem(key)!);
    files["manuscript.md"] = [
      { id: "concurrent", text: "New comment", from: 0, to: 0, line: 1 },
    ];
    localStorage.setItem(key, JSON.stringify(files));
  });
  await submit.click();
  await expect(dialog.getByRole("alert").first()).toContainText(
    "already has comments",
  );
  await expect(
    dialog.getByRole("tab", { name: /^Disconnected \(\d+\)$/ }),
  ).toBeVisible();
  await expect(
    dialog.locator('[data-comment-link-group="old-manuscript.md"]'),
  ).toBeVisible();
});

test.describe("Comment cards", () => {
  test.use({ viewport: { width: 1280, height: 1000 } });

  test("the comment card and its actions fit beside the minimap at minimum pane width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 950 });
    await page.goto("/?debug=comment-workspace");
    const card = page.locator(
      '.cm-inlineCommentCard[data-inline-comment-id="A-7"]',
    );
    const timestamp = card.locator(".cm-inlineCommentTimestamp");
    const agentName = card.locator(".cm-inlineCommentOrigin");
    const badge = card.locator(".cm-inlineCommentBadge");
    const tooltip = page.getByRole("tooltip");
    const pane = page.locator("[data-panel]").filter({ has: card });
    const minimap = pane.getByRole("complementary", {
      name: "Document minimap",
    });
    await expect(pane).toHaveCSS("width", "280px");
    await expect(minimap).toBeVisible();
    await expect(card).toBeVisible();
    const cardBox = (await card.boundingBox())!;
    const minimapBox = (await minimap.boundingBox())!;
    expect(cardBox.x + cardBox.width).toBeLessThan(minimapBox.x);
    await expect(timestamp).toBeHidden();
    await expect(agentName).toBeHidden();
    await badge.hover();
    await expect(tooltip).toHaveText("Just now · Demo agent");
    await page.mouse.move(10, 10);

    await page.setViewportSize({ width: 950, height: 950 });
    await expect(timestamp).toBeHidden();
    await expect(agentName).toBeVisible();
    await expect(async () => {
      await badge.hover();
      await expect(tooltip).toHaveText("Just now", { timeout: 1200 });
    }).toPass({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await expect(tooltip).toBeHidden();

    await page.setViewportSize({ width: 1280, height: 950 });
    await expect(timestamp).toBeVisible();
    await expect(agentName).toBeVisible();
    await badge.hover();
    await expect(
      badge.locator('[data-slot="tooltip-trigger"]'),
    ).toHaveAttribute("data-state", "delayed-open");
    await expect(tooltip).toBeHidden();

    await page.setViewportSize({ width: 800, height: 950 });
    await expect(pane).toHaveCSS("width", "280px");
    await badge.click();
    await expect(
      card.getByRole("button", { name: "Add comment A-7 to chat" }),
    ).toHaveAttribute("aria-pressed", "true");

    await card
      .getByRole("button", { name: "Edit comment", exact: true })
      .click();
    const editor = card.getByRole("textbox", { name: "Comment text" });
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();

    const humanBadge = page.locator(
      '.cm-inlineCommentCard[data-inline-comment-id="H-1"] .cm-inlineCommentBadge',
    );
    // A key completes the editor's reveal before hovering scrolls to H-1.
    await editor.press("End");
    await humanBadge.hover();
    await expect(tooltip).toHaveText("Just now");
  });

  test("header copy appears on hover or keyboard focus and copies saved, lost and draft text", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/?debug=comment-workspace&saving=edit&unplaced=1");
    const agent = page.locator(
      '.cm-inlineCommentCard[data-inline-comment-id="A-7"]',
    );
    const copy = agent.locator(".cm-inlineCommentCopyButton");
    await expect(agent).toBeVisible();
    await page.mouse.move(10, 10);
    await expect(copy).toHaveCSS("opacity", "0");
    const height = await agent.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    await agent.hover();
    await expect(copy).toHaveCSS("opacity", "1");
    await copy.hover();
    await expect(copy).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(
      await agent.evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(height);
    await copy.click();
    await expect(copy).toHaveAttribute("aria-label", "Copied comment text");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("Explain the evaluation challenge.");
    await expect(agent).not.toHaveClass(/cm-inlineCommentSelected/);
    await expect(page.locator('[data-context-kind="comment"]')).toHaveCount(0);
    const copyBox = (await copy.boundingBox())!;
    const trash = agent.getByRole("button", {
      name: "Delete comment",
      exact: true,
    });
    const trashBox = (await trash.boundingBox())!;
    expect(copyBox.x + copyBox.width).toBeLessThanOrEqual(trashBox.x);
    expect(Math.abs(copyBox.y - trashBox.y)).toBeLessThan(1);
    await trash.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(copy).toBeFocused();
    await expect(copy).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.keyboard.press("Enter");
    await expect(copy).toHaveAttribute("aria-label", "Copied comment text");
    const human = page.locator(
      '.cm-inlineCommentCard[data-inline-comment-id="H-3"]',
    );
    await human.hover();
    await human.locator(".cm-inlineCommentCopyButton").hover();
    await expect(human.locator(".cm-inlineCommentCopyButton")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await human.locator(".cm-inlineCommentCopyButton").click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("Please state the number of random seeds.");
    const editing = page.locator(
      '.cm-inlineCommentCard[data-inline-comment-id="H-1"]',
    );
    const editor = editing.getByRole("textbox", { name: "Comment text" });
    await editor.fill("Unsaved comment draft\nwith a second line");
    await editing.locator(".cm-inlineCommentCopyButton").click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("Unsaved comment draft\nwith a second line");
    await expect(editor).toHaveValue(
      "Unsaved comment draft\nwith a second line",
    );
    await expect(editing).toHaveClass(/cm-inlineCommentCardEditing/);
    await expect(
      editing.getByRole("button", { name: "Save comment", exact: true }),
    ).toBeEnabled();
    await saveEvidence(page, "test-results/comment-copy-edit-and-lost.png");
  });

  test("header copy remains available while saving and recovers from a clipboard failure", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/?debug=comment-workspace&saving=card");
    const card = page.locator(
      '.cm-inlineCommentCard[data-inline-comment-id="H-1"]',
    );
    const copy = card.locator(".cm-inlineCommentCopyButton");
    await expect(card).toHaveAttribute("aria-busy", "true");
    await card.hover();
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(await card.locator(".cm-inlineCommentText").textContent());
    await expect(card).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      let failed = false;
      navigator.clipboard.writeText = (text) => {
        if (!failed) {
          failed = true;
          return Promise.reject(new Error("Test clipboard failure"));
        }
        return write(text);
      };
    });
    await copy.click();
    await expect(copy).toHaveAttribute("aria-label", "Copy failed — try again");
    await expect(
      page.getByText("Could not copy comment. Try again.", { exact: true }),
    ).toBeVisible();
    await copy.click();
    await expect(copy).toHaveAttribute("aria-label", "Copied comment text");
    await expect(card).toHaveAttribute("aria-busy", "true");
    await copy.focus();
    await page
      .getByRole("button", { name: "Finish comment save", exact: true })
      .evaluate((element) => (element as HTMLButtonElement).click());
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(copy).toBeFocused();
    await expect(card.locator(".cm-inlineCommentCopyButton")).toHaveCount(1);
  });
});
