import { expect, type Locator, type Page, test } from "@playwright/test";

test("Guided stage finds and replaces only its own document and restores focus @core", async ({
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
  await expect(editor).toContainText("This paper presents");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(editor).not.toContainText("This paper presents");
  await editor.fill(text);
  await expect(editor).toHaveText("Outcome one.Outcome two.Outcome three.");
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

async function editorSurface(scope: Locator, showMinimap = true) {
  const editor = scope.locator(".cm-editor");
  await expect(editor.locator(".cm-lineNumbers")).toBeVisible();
  await expect(
    editor
      .locator(".cm-lineNumbers .cm-gutterElement")
      .filter({ hasText: /^1$/ }),
  ).toBeVisible();
  const minimap = scope.locator("[data-editor-minimap]");
  if (showMinimap) await expect(minimap).toBeVisible();
  else await expect(minimap).toHaveCount(0);
  return editor;
}

async function expectEditorFocus(editor: Locator) {
  const content = editor.locator(".cm-content");
  await content.focus();
  await expect(content).toBeFocused();
  await expect(editor).toHaveClass(/cm-focused/);
  await content.blur();
  await expect(content).not.toBeFocused();
  await expect(editor).not.toHaveClass(/cm-focused/);
}

function formattingControl(scope: Locator) {
  return scope.getByTestId("markdown-editor-toolbar").getByRole("button", {
    name: /^(Heading style|Formatting options)$/,
  });
}

async function openEditorFind(scope: Locator, query: string) {
  await scope
    .getByTestId("markdown-editor-toolbar")
    .getByRole("button", { name: "Find", exact: true })
    .click();
  const bar = scope.getByTestId("editor-search-panel");
  const input = bar.getByRole("textbox", { name: "Search", exact: true });
  await expect(input).toBeFocused();
  await input.fill(query);
  await expect(bar.getByRole("button", { name: "Find Next" })).toBeEnabled();
  return bar;
}

async function setScheme(page: Page, scheme: "default" | "ocean") {
  await page.evaluate(async (scheme) => {
    const settingsModule = "/src/renderer/stores/settings-store.ts";
    const { useSettingsStore } = await import(settingsModule);
    useSettingsStore.getState().setEditorColorScheme(scheme);
  }, scheme);
}

function linkColor(editor: Locator) {
  return editor
    .locator(".cm-content span")
    .filter({ hasText: /^notes\.md$/ })
    .evaluate((link) => getComputedStyle(link).color);
}

async function expectDraftActions(scope: Locator) {
  const bar = scope.locator("[data-proposed-changes-panel]");
  await expect(bar.getByText("Review draft", { exact: true })).toBeVisible();
  for (const name of ["Reject All", "Accept All"]) {
    await expect(bar.getByRole("button", { name, exact: true })).toBeEnabled();
  }
  await expect(formattingControl(scope)).toBeEnabled();
}

test("editor preferences apply to Author and Guided while read-only review disables formatting", async ({
  context,
  page,
}) => {
  await context.addInitScript(() => {
    if (!localStorage.getItem("catalex-settings")) {
      localStorage.setItem(
        "catalex-settings",
        JSON.stringify({
          state: { editorFontSize: 16, showEditorMinimap: true },
        }),
      );
    }
  });
  const author = await context.newPage();
  await author.setViewportSize({ width: 1440, height: 900 });
  await author.goto("/?debug=markdown-workspace");
  const authorScope = author.locator("[data-workspace-panel-screen]").filter({
    has: author.locator(".cm-editor"),
  });
  const authorEditor = await editorSurface(authorScope);
  await expectEditorFocus(authorEditor);
  await expect(authorEditor.locator(".cm-gutter-lint")).toBeVisible();
  const defaultAuthorColor = await linkColor(authorEditor);
  await setScheme(author, "ocean");
  await expect.poll(() => linkColor(authorEditor)).not.toBe(defaultAuthorColor);
  const authorColor = await linkColor(authorEditor);

  await expect(authorEditor.locator(".cm-content")).toHaveCSS(
    "font-size",
    "16px",
  );
  await openEditorFind(authorScope, "Markdown");
  await author.goto("/?debug=agent-file-review&textReview");
  const authorReview = author.locator("[data-workspace-panel-screen]").filter({
    has: author.getByTestId("markdown-editor-toolbar"),
  });
  await expectDraftActions(authorReview);
  await author.evaluate(async () => {
    const documents = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(documents);
    useDocumentStore.getState().setAgentWorkspaceReadOnly(true);
  });
  await expect(formattingControl(authorReview)).toBeDisabled();
  await author.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const editorCard = page.locator('[data-review-card="editor"]');
  const stage = editorCard.getByRole("textbox", { name: "Review point" });
  await expect(stage).toContainText("This paper presents");
  await stage.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await stage.fill(
    [
      "# Summary",
      "",
      "The paper evaluates a document analysis method across several datasets.",
      "The results suggest better accuracy with modest computational cost.",
      "See the [supporting notes](notes.md) for the experimental details.",
    ].join("\n"),
  );
  const guidedEditor = await editorSurface(editorCard, false);
  await expectEditorFocus(guidedEditor);
  await expect(guidedEditor.locator(".cm-gutter-lint")).toBeHidden();
  await expect(guidedEditor.locator(".cm-content")).toHaveCSS(
    "font-size",
    "16px",
  );
  await setScheme(page, "default");
  await expect.poll(() => linkColor(guidedEditor)).toBe(defaultAuthorColor);
  await setScheme(page, "ocean");
  await expect.poll(() => linkColor(guidedEditor)).toBe(authorColor);
  await expect(
    page
      .getByTestId("pdf-scroll-container")
      .locator("canvas[data-pdf-rendered-scale]")
      .first(),
  ).toBeVisible();
});

test("Find stays accessible above the drawer and follows the active review editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const step = page.getByRole("navigation", { name: "Review steps" });
  const editorCard = page.locator('[data-review-card="editor"]');
  const guidedEditor = await editorSurface(editorCard, false);
  const reviewEditor = editorCard.getByRole("textbox", {
    name: "Review point",
  });
  await expect(reviewEditor).toContainText("This paper presents");
  await reviewEditor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await reviewEditor.fill("Review the method and the results.");
  const drawer = editorCard.locator("[data-chat-drawer-panel]");
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
  await drawer.getByRole("button", { name: "Toggle drawer" }).click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(async () => {
    const [chat, card, scroll] = await Promise.all([
      drawer.boundingBox(),
      editorCard.boundingBox(),
      guidedEditor.locator(".cm-scroller").boundingBox(),
    ]);
    expect(chat!.y + chat!.height).toBeLessThan(card!.y + card!.height);
    expect(chat!.x + chat!.width).toBeLessThan(card!.x + card!.width);
    expect(chat!.y + chat!.height).toBeLessThan(scroll!.y + scroll!.height);
  }).toPass();
  const guidedFind = await openEditorFind(editorCard, "the");

  const findBox = (await guidedFind.boundingBox())!;
  expect(findBox.y + findBox.height).toBeLessThan(
    (await drawer.boundingBox())!.y,
  );
  await step.getByRole("button", { name: /^Assessment/ }).click();
  const assessment = page.locator("[data-review-assessment]");
  await assessment
    .getByRole("group", { name: "Overall Assessment", exact: true })
    .getByRole("button", {
      name: "A promising contribution with room for a broader evaluation.",
      exact: true,
    })
    .click();
  const note = assessment.getByRole("textbox", {
    name: "Overall Assessment justification",
  });
  await expect(note).toBeVisible();
  await expect(note).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(assessment.locator(".cm-editor")).toHaveCount(0);
  await step.getByRole("button", { name: /^Full Review$/ }).click();
  const output = page.locator('[data-review-card="output"]');
  const outputEditor = await editorSurface(output, false);
  await expectEditorFocus(outputEditor);
  await openEditorFind(output, "evaluation");
});

test("a pending draft supports editing and search without offering completion, and Freeform notes remain editable @release", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "catalex-settings",
      JSON.stringify({ state: { showEditorMinimap: true } }),
    ),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const editorCard = page.locator('[data-review-card="editor"]');
  await page.goto("/?debug=reviewer-workspace&demo=all&draft=summary");
  await expect(page.locator("[data-review-stage-title]")).toHaveText("Summary");
  const diff = await editorSurface(editorCard, false);
  await expectDraftActions(editorCard);
  await expect(
    editorCard.getByRole("button", { name: "Mark done" }),
  ).toHaveCount(0);
  await expect(page.locator("[data-review-stage-status]")).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Review proposals" }).getByRole("status"),
  ).toHaveAccessibleName("1 of 1 sections awaiting review");
  await expect(diff.locator(".cm-content")).toBeEditable();
  await expect(diff.locator(".cm-content")).toContainText(
    "The evaluation cost is unclear.",
  );
  await expect(diff.locator(".cm-changeGutter")).toBeVisible();
  await expect(diff.locator(".cm-selectionLayer").first()).toBeAttached();
  const proposalFind = await openEditorFind(editorCard, "evaluation");
  const proposalBar = editorCard.locator("[data-proposed-changes-panel]");
  await expect
    .poll(async () => {
      const actions = (await proposalBar.boundingBox())!;
      return (
        (await proposalFind.boundingBox())!.y - (actions.y + actions.height)
      );
    })
    .toBeGreaterThanOrEqual(-1);
  await expect(
    proposalFind.getByRole("button", { name: "Toggle Replace" }),
  ).toBeEnabled();

  await page.getByRole("tab", { name: "Artisan", exact: true }).click();
  await page.locator('[data-sidebar-file-id="notes.md"]').click();
  for (const mode of ["Review", "Split"]) {
    await page
      .getByRole("tablist", { name: "Workspace view mode" })
      .getByRole("tab", { name: mode, exact: true })
      .click();
    const freeformScope = page.locator('[data-reviewer-workspace="writing"]');
    const freeformEditor = await editorSurface(freeformScope);
    await expect(freeformEditor.locator(".cm-content")).toHaveAttribute(
      "contenteditable",
      "true",
    );
  }
});
