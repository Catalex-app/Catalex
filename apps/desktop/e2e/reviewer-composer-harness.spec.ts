import { expect, test, type Locator, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { ReviewWorkflow } from "../src/renderer/lib/reviewer-workflow";

async function captureWordingCheck(page: Page, theme: string, state: string) {
  await page.mouse.move(5, 5);
  await page.screenshot({
    path: test.info().outputPath(`${theme}-${state}.png`),
    animations: "disabled",
  });
}

async function captureSingleStage(page: Page, theme: string, state: string) {
  await page.mouse.move(5, 5);
  await page.screenshot({
    path: fileURLToPath(
      new URL(
        `../../../output/playwright/476/${theme}-${state}.png`,
        import.meta.url,
      ),
    ),
    animations: "disabled",
  });
}

async function captureGuidedContext(page: Page, theme: string, state: string) {
  await page.mouse.move(5, 5);
  await page.screenshot({
    path: fileURLToPath(
      new URL(
        `../../../output/playwright/478/${theme}-${state}.png`,
        import.meta.url,
      ),
    ),
    animations: "disabled",
  });
}

async function enlargeChat(page: Page) {
  const half = page.getByRole("button", { name: "Half", exact: true });
  await expect(half).toHaveAttribute("aria-pressed", "true");
  const box = (await half.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 170, { steps: 8 });
  await page.mouse.up();
}

async function selectDrawerSize(drawer: Locator, size: "Mini" | "Half") {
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

async function selectReviewRange(editor: Locator, from: number, to: number) {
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

for (const theme of ["light", "dark"]) {
  test(`Guided shares stage, review range and PDF badges in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const editor = page.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    const input = page.getByRole("textbox", { name: "Review message" });
    const drawer = page.locator("[data-chat-drawer-panel]");
    const composer = drawer.locator("[data-chat-composer-surface]");
    const messages = drawer.locator("[data-chat-messages]");
    const lastExchange = () =>
      page.evaluate(() =>
        window
          .__reviewerHarness!.inspect()
          .workflow.events.findLast((event) => event.kind === "agentExchange"),
      );
    const summary =
      "The paper presents and evaluates a document analysis method.";
    await editor.fill(summary);
    await expect(
      drawer.getByRole("button", { name: "Show file @Summary" }),
    ).toHaveCount(0);
    await page.evaluate(() => window.__reviewerHarness!.setAgentDelay(2000));
    await drawer.getByRole("button", { name: "Check summary" }).click();
    const summaryMessage = messages
      .locator('[data-review-message="human"]')
      .filter({
        hasText: "Check my summary against the paper.",
      });
    await expect(
      summaryMessage.getByText("Check my summary against the paper.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      summaryMessage.getByRole("button", { name: "Show file @Summary" }),
    ).toHaveCount(0);
    await expect(summaryMessage).not.toContainText(summary);
    expect(await lastExchange()).toBeUndefined();
    await expect(
      page.getByRole("button", { name: "Mark done", exact: true }),
    ).toBeEnabled();
    expect(await lastExchange()).toMatchObject({
      detail: {
        task: "Check my summary against the paper.",
        contexts: [{ kind: "reviewText", label: "@Summary", file: "summary" }],
      },
    });
    await expect(
      composer.getByRole("button", { name: "Show file @Summary" }),
    ).toHaveCount(0);
    await captureGuidedContext(page, theme, "stage-text");
    await page.getByRole("button", { name: "Mark done", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name: "Weak Points", exact: true })
      .click();

    const firstTwoLines = "Small sample.\nLimited baselines.";
    await editor.fill(`${firstTwoLines}\nNo error bars.`);
    await expect(
      drawer.getByRole("button", { name: "Show file @Weak Points" }),
    ).toHaveCount(0);
    await selectReviewRange(editor, 0, firstTwoLines.length);
    const selectionName = "Show selection @Weak Points:1:1-2:19";
    const live = drawer.getByRole("button", { name: selectionName });
    await expect(live).toHaveAttribute("data-selection-pinned", "false");
    await live.getByRole("button", { name: "Pin selection" }).click();
    await selectReviewRange(editor, firstTwoLines.length, firstTwoLines.length);
    await expect(live).toHaveAttribute("data-selection-pinned", "true");
    await captureGuidedContext(page, theme, "nano");
    await page.evaluate(() => window.__reviewerHarness!.setAgentDelay(200));
    await drawer
      .getByRole("button", { name: "Get feedback", exact: true })
      .click();
    const sent = messages.getByRole("button", { name: selectionName });
    await expect(sent).toBeVisible();
    await expect(
      sent.getByRole("button", { name: "Pin selection" }),
    ).toHaveCount(0);
    await expect(
      sent.getByRole("button", { name: "Remove context" }),
    ).toHaveCount(0);
    await expect(input).toBeEnabled();
    await enlargeChat(page);
    await expect(sent).toBeInViewport({ ratio: 1 });
    await captureGuidedContext(page, theme, "sent-badges");
    await sent.click();
    await expect(editor).toBeFocused();
    await expect
      .poll(() => editor.evaluate(() => window.getSelection()?.toString()))
      .toBe(firstTwoLines);
    await expect(
      composer.getByRole("button", { name: selectionName }),
    ).toBeVisible();
    await captureGuidedContext(page, theme, "review-selection");
    await selectReviewRange(editor, 0, 0);

    await expect(
      composer.getByRole("button", { name: "Show file @Weak Points" }),
    ).toHaveCount(0);
    const discussion = "How is the evaluation described overall?";
    await input.fill(discussion);
    await input.press("Enter");
    const discussionMessage = messages
      .locator('[data-review-message="human"]')
      .filter({ hasText: discussion });
    await expect(discussionMessage).toBeVisible();
    await expect(
      discussionMessage.getByRole("button", { name: "Show file @Weak Points" }),
    ).toHaveCount(0);
    await expect(input).toBeEnabled();
    expect(await lastExchange()).toMatchObject({
      detail: {
        task: discussion,
        contexts: [{ kind: "reviewText", file: "weakPoints" }],
      },
    });

    const viewedFile = page.getByRole("combobox", { name: "Viewed file" });
    await page.locator('[data-sidebar-file-id="supplement.pdf"]').click();
    await expect(viewedFile).toContainText("supplement.pdf");
    const excerpt = page
      .locator(".mupdf-text-layer text")
      .filter({ hasText: "Your abstract here." })
      .first();
    await expect(excerpt).toBeVisible();
    await excerpt.evaluate((element) => {
      const node = element.firstChild!;
      const offset = node.textContent!.indexOf("Your");
      window
        .getSelection()!
        .setBaseAndExtent(
          node,
          offset,
          node,
          offset + "Your abstract here.".length,
        );
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    const toolbar = page.locator("[data-selection-toolbar]");
    await expect(
      toolbar.getByRole("button", { name: "Comment", exact: true }),
    ).toBeVisible();
    await toolbar.getByRole("button", { name: "Send to chat" }).click();
    await expect(toolbar).toBeHidden();
    const materialName =
      "Show selection PDF p.1 · @supplement.pdf · “Your abstract here.”";
    await expect(
      composer.getByRole("button", { name: materialName }),
    ).toHaveAttribute("data-selection-pinned", "true");
    await captureGuidedContext(page, theme, "pdf-selection");
    await input.fill("Does this passage address the concern?");
    await input.press("Enter");
    const materialMessage = messages
      .locator('[data-review-message="human"]')
      .filter({ hasText: "Does this passage address the concern?" });
    await expect(
      materialMessage.getByRole("button", { name: materialName }),
    ).toBeVisible();
    await expect(input).toBeEnabled();
    expect(await lastExchange()).toMatchObject({
      detail: {
        contexts: [
          { kind: "reviewText", file: "weakPoints" },
          {
            kind: "paperSelection",
            file: "supplement.pdf",
            page: 1,
            text: "Your abstract here.",
          },
        ],
      },
    });
    await page.locator('[data-sidebar-file-id="paper.pdf"]').click();
    await expect(viewedFile).toContainText("paper.pdf");
    await materialMessage.getByRole("button", { name: materialName }).click();
    await expect(viewedFile).toContainText("supplement.pdf");
    await expect(excerpt).toBeInViewport();
  });
}

const referenceAppearance =
  process.env.CATALEX_REFERENCE_APPEARANCE === "classic" ? "classic" : "modern";

async function openReferenceHarness(page: Page, theme: string, url: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(
    ({ appearance, scheme }) => {
      localStorage.setItem("theme", scheme);
      localStorage.setItem(
        "catalex-settings",
        JSON.stringify({
          state: { modeThemes: { duet: appearance, artisan: appearance } },
          version: 0,
        }),
      );
    },
    { appearance: referenceAppearance, scheme: theme },
  );
  await page.goto(url);
  const html = page.locator("html");
  await expect(html).toHaveClass(new RegExp(theme), { timeout: 30_000 });
  await expect(html).toHaveAttribute("data-ui-theme", referenceAppearance);
}

function referenceScreenshot(
  page: Page,
  mode: string,
  theme: string,
  state: string,
) {
  const file =
    state === "hover-link" || state === "panel-folded"
      ? `${state}-${theme}.png`
      : `${mode}-${theme}-${state}.png`;
  return page.screenshot({
    path:
      referenceAppearance === "classic"
        ? test.info().outputPath(file)
        : fileURLToPath(
            new URL(
              `../../../output/worker-reports/477/${file}`,
              import.meta.url,
            ),
          ),
    animations: "disabled",
  });
}

async function verifyInlineReferences(
  page: Page,
  reply: Locator,
  mode: string,
  theme: string,
) {
  const markers = reply.locator(".chat-markdown p").getByRole("button", {
    name: /^Show reference \d+$/,
  });
  const first = markers.first();
  const second = markers.nth(1);
  const panel = reply.getByRole("group", { name: "References", exact: true });
  const disclosure = panel.getByRole("button", {
    name: "References",
    exact: true,
  });
  const chips = panel.getByRole("button", { name: /^Show selection PDF p\./ });
  const firstEntry = panel.locator('[data-reference-entry="1"]');
  const secondEntry = panel.locator('[data-reference-entry="2"]');
  const repeated = markers.last();
  const secondChip = chips.nth(1);
  const highlight = page.locator("[data-pdf-reference-highlight]");
  const pdf = page.getByTestId("pdf-scroll-container");
  const count = () =>
    page.evaluate(() => {
      const saved = JSON.parse(
        localStorage.getItem(
          "catalex-harness-comments:/tmp/reviewer-workspace-harness",
        ) ?? "{}",
      ) as Record<string, unknown[]>;
      return Object.values(saved).flat().length;
    });
  const initialComments = await count();
  await expect(markers).toHaveText(["1", "2", "1"]);
  await expect(panel).toBeInViewport();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(
    panel.locator("[data-reference-entry] > span:first-child"),
  ).toHaveText(["1", "2"]);
  await expect(chips).toHaveCount(2);
  const header = await disclosure.boundingBox();
  const [firstRow, secondRow] = await panel
    .locator("[data-reference-entry]")
    .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().y));
  expect(firstRow).toBeGreaterThan(header!.y);
  expect(secondRow).toBeGreaterThan(firstRow);
  for (const [index, file] of ["paper.pdf", "supplement.pdf"].entries()) {
    const chip = chips.nth(index);
    await expect(chip).toHaveAccessibleName(
      `Show selection PDF p.1 · @${file} · “Your abstract here.”`,
    );
    await expect(chip).toHaveAttribute("data-selection-chip", "true");
    await expect(chip).toHaveClass(/bg-\[#7252b5\]\/15/);
  }
  for (const marker of await markers.all())
    await expect(marker).toBeInViewport();
  await expect(
    pdf.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible({ timeout: 20_000 });
  await referenceScreenshot(page, mode, theme, "chips");

  await disclosure.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(chips).toHaveCount(0);
  const foldedPills = panel.getByRole("button", {
    name: /^Show reference \d+$/,
  });
  await expect(foldedPills).toHaveText(["1", "2"]);
  if (mode === "freeform")
    await referenceScreenshot(page, mode, theme, "panel-folded");
  const firstFolded = foldedPills.first();
  await firstFolded.hover();
  await expect(first).toHaveAttribute("data-reference-marked", "true");
  await expect(repeated).toHaveAttribute("data-reference-marked", "true");
  await expect(page.getByRole("tooltip")).toHaveText(
    /^PDF p\.1 · @paper\.pdf\s*Your abstract here\.$/,
  );
  await firstFolded.click();
  await expect(highlight).toBeInViewport();
  await page.mouse.move(5, 5);
  await expect(firstFolded).toHaveAttribute("data-reference-marked", "true");
  await pdf.click({ position: { x: 8, y: 12 } });
  await expect(highlight).toHaveCount(0);
  await disclosure.press("Space");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(chips).toHaveCount(2);

  await first.hover();
  const tooltip = page
    .getByRole("tooltip")
    .filter({ hasText: "Your abstract here." });
  await expect(tooltip).toHaveText(
    /^PDF p\.1 · @paper\.pdf\s*Your abstract here\.$/,
  );
  await expect(firstEntry).toHaveAttribute("data-reference-marked", "true");
  if (mode === "freeform")
    await referenceScreenshot(page, mode, theme, "hover-link");
  await first.click();
  await expect(highlight).toBeInViewport();
  await expect(highlight).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(highlight).toHaveCSS("border-bottom-color", "rgb(114, 82, 181)");
  await expect(highlight).toHaveCSS("border-bottom-width", "2px");
  await expect(highlight).toHaveCSS("border-top-width", "0px");
  await expect(highlight.locator("..").locator("..")).toHaveAttribute(
    "data-pdf-comment-page",
    "1",
  );
  await page.mouse.move(5, 5);
  await expect(firstEntry).toHaveAttribute("data-reference-marked", "true");
  await expect(repeated).toHaveAttribute("data-reference-marked", "true");
  await referenceScreenshot(page, mode, theme, "highlight");

  await secondChip.hover();
  await expect(second).toHaveAttribute("data-reference-marked", "true");
  await expect(page.getByRole("tooltip")).toHaveText("Your abstract here.");
  await secondChip.click();
  await expect(
    page.locator('[data-sidebar-file-id="supplement.pdf"]'),
  ).toHaveAttribute("aria-current", "true");
  await expect(highlight).toHaveCount(1);
  await expect(highlight).toBeInViewport();
  await expect(firstEntry).not.toHaveAttribute("data-reference-marked", "true");
  await expect(page.locator("[data-pdf-comment-highlight]")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "PDF comment" })).toHaveCount(
    0,
  );
  expect(await count()).toBe(initialComments);

  await pdf.click({ position: { x: 8, y: 12 } });
  await expect(highlight).toHaveCount(0);
  await expect(secondEntry).not.toHaveAttribute(
    "data-reference-marked",
    "true",
  );
  expect(await count()).toBe(initialComments);
  await second.click();
  await expect(highlight).toBeVisible();
  await page.locator('[data-sidebar-file-id="paper.pdf"]').click();
  await expect(highlight).toHaveCount(0);
  await page.locator('[data-sidebar-file-id="supplement.pdf"]').click();
  await expect(highlight).toHaveCount(0);
}

for (const theme of ["light", "dark"]) {
  test(`Guided reply references open temporary PDF highlights in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openReferenceHarness(
      page,
      theme,
      "/?debug=reviewer-workspace&repeatedReference",
    );
    await page.getByRole("combobox", { name: "Viewed file" }).click();
    await page.getByRole("option", { name: "Configure files" }).click();
    const files = page.getByRole("dialog", { name: "Files to Review" });
    await files.getByRole("combobox", { name: "Add file" }).click();
    await page.getByRole("option", { name: "supplement.pdf" }).click();
    await files.getByRole("button", { name: "Save", exact: true }).click();
    await expect(files).toBeHidden();

    await page
      .getByRole("textbox", { name: "Review point", exact: true })
      .fill("The paper presents and evaluates a document analysis method.");
    await page.getByRole("button", { name: "Check summary" }).click();
    const reply = page.locator('[data-review-message="assistant"]');
    await expect(
      reply.getByRole("button", { name: "Show reference 2", exact: true }),
    ).toBeVisible();
    await enlargeChat(page);
    const hidePrompts = page.getByRole("button", {
      name: "Hide prompt cards",
      exact: true,
    });
    if (await hidePrompts.isVisible()) await hidePrompts.click();
    await page.mouse.move(5, 5);
    await verifyInlineReferences(page, reply, "guided", theme);
  });

  test(`Freeform reply references open temporary PDF highlights in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openReferenceHarness(
      page,
      theme,
      "/?debug=reviewer-workspace&freeformReferences",
    );
    await page.getByRole("tab", { name: "Freeform", exact: true }).click();
    await page
      .getByRole("button", { name: "Toggle drawer", exact: true })
      .locator("..")
      .hover();
    await page.getByRole("button", { name: "Full", exact: true }).click();
    const messages = page.locator("[data-message-index]");
    const first = messages.filter({
      hasText: "The paper leaves the abstract as a placeholder.",
    });
    const last = messages.filter({
      hasText: "The supplement has the same placeholder.",
    });
    await expect(
      first.getByRole("button", { name: "Show reference 1" }),
    ).toHaveCount(1);
    await expect(first.getByRole("group", { name: "References" })).toHaveCount(
      0,
    );
    await expect(last.getByRole("group", { name: "References" })).toBeVisible();
    const reply = first.or(last);
    await verifyInlineReferences(page, reply, "freeform", theme);
  });
}

for (const theme of ["light", "dark"]) {
  test(`Guided stages unlock and keep one document per text stage in ${theme}`, async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (value) => localStorage.setItem("theme", value),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));

    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = (name: string) =>
      nav.getByRole("button", { name, exact: true });
    const title = page.locator("[data-review-stage-title]");
    const editor = page.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    const toolbar = page.getByTestId("markdown-editor-toolbar");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const markDone = toolbar.getByRole("button", { name: "Mark done" });
    const edit = toolbar.getByRole("button", { name: "Edit", exact: true });
    const originalKept = toolbar.getByText("Original kept", { exact: true });
    const stages = [
      "Summary",
      "Strong Points",
      "Weak Points",
      "Questions",
      "Feedback",
      "Assessment",
      "Review",
    ];
    const snapshot = async (state: string) => {
      await page.mouse.move(5, 5);
      await page.screenshot({
        path: testInfo.outputPath(`${state}.png`),
        animations: "disabled",
      });
    };

    for (const name of stages.slice(1)) {
      await expect(row(name)).toBeDisabled();
      await expect(row(name)).toHaveAccessibleDescription(
        "Finish Summary first",
      );
    }
    await row("Weak Points").locator("..").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Finish Summary first");
    await snapshot("locked-start");

    await editor.fill(
      "The paper presents a method for evaluating document analysis.",
    );
    await expect(markDone).toBeDisabled();
    await button("Check summary").click();
    await expect(markDone).toBeEnabled();
    await expect(row("Summary")).toHaveAccessibleDescription("");
    await expect(button("Discard text")).toHaveCount(0);
    await expect(row("Weak Points")).toBeDisabled();
    await expect(button("Accept All")).toHaveCount(0);
    await snapshot("summary-awaiting-decision");
    await markDone.click();
    await expect(originalKept).toBeVisible();
    await expect(title).toHaveText("Summary");
    await expect(row("Summary")).toHaveAccessibleDescription("Done");
    for (const name of stages.slice(1)) {
      await expect(row(name)).toBeEnabled();
      await expect(row(name)).toHaveAccessibleDescription(
        ["Assessment", "Review"].includes(name) ? "Empty" : "",
      );
    }
    for (const name of stages.slice(0, 5)) {
      await expect(
        nav.getByRole("button", { name: `Expand ${name}` }),
      ).toHaveCount(0);
      await expect(
        nav.getByRole("button", { name: `Collapse ${name}` }),
      ).toHaveCount(0);
    }
    await captureSingleStage(page, theme, "after-summary");

    await row("Weak Points").click();
    await expect(title).toHaveText("Weak Points");
    const points = [
      "The evaluation uses few datasets.",
      "The baselines need more detail.",
      "The compute costs are unclear.",
    ];
    const weakPointsRow = row("Weak Points");
    const editorLines = editor.locator(".cm-line");
    await expect(editor).toHaveCount(1);
    await expect(button("Find gaps")).toBeEnabled();
    await expect(button("Split")).toHaveCount(0);
    await expect(editor.locator(".cm-placeholder")).toHaveText(
      "What should be improved or clarified? One point per line or paragraph.",
    );
    if (theme === "light") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.evaluate(
        (text) => navigator.clipboard.writeText(text),
        points.join("\n"),
      );
      await editor.press("ControlOrMeta+v");
    } else {
      await editor.fill(points[0]);
      for (const line of points.slice(1)) {
        await editor.press("Enter");
        await page.keyboard.insertText(line);
      }
    }
    await expect(markDone).toBeEnabled();
    await expect(button("Discard text")).toBeVisible();
    await expect(editorLines).toHaveText(points);
    await expect(weakPointsRow).toHaveAccessibleDescription("");
    await expect(weakPointsRow.locator("svg")).toHaveCount(0);
    await expect(nav.locator("#review-children-weakPoints")).toHaveCount(0);
    for (const name of stages)
      await expect(row(name)).toBeInViewport({ ratio: 1 });
    await captureSingleStage(page, theme, "weak-points");

    await markDone.click();
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");
    await expect(weakPointsRow.locator("svg.lucide-check")).toBeVisible();
    await expect(originalKept).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(editorLines).toHaveText(points);
    await captureSingleStage(page, theme, "weak-points-done");
    await captureWordingCheck(page, theme, "finished-point");

    await button("Find gaps").click();
    const drawer = page.locator("[data-chat-drawer-panel]");
    const gapItems = drawer.locator("ol li");
    await expect(gapItems).toHaveText([
      "Consider whether the evaluation supports the central claim.",
      "Consider whether the results hold across all datasets.",
    ]);
    await expect(editorLines).toHaveText(points);
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");
    await expect(button("Split")).toHaveCount(0);
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    await expect(
      page.locator('[data-workspace-layout-animating="true"]'),
    ).toHaveCount(0);
    const hidePrompts = button("Hide prompt cards");
    if (await hidePrompts.isVisible()) await hidePrompts.click();
    await expect(gapItems.first()).toBeInViewport({ ratio: 1 });
    await expect(gapItems.last()).toBeInViewport({ ratio: 1 });
    await captureSingleStage(page, theme, "find-gaps-reply");

    const showPrompts = button("Show prompt cards");
    if (await showPrompts.isVisible()) await showPrompts.click();
    const feedback = button("Get feedback");
    await expect(feedback).toBeEnabled();
    await feedback.click();
    await expect(
      drawer.getByText(
        "The point is clear. Consider making the reasoning more specific.",
      ),
    ).toBeVisible();
    await expect(weakPointsRow).toHaveAccessibleDescription("");
    await expect(weakPointsRow.locator("svg.lucide-check")).toHaveCount(0);
    await expect(originalKept).toHaveCount(0);
    await expect(markDone).toBeEnabled();
    await expect(editorLines).toHaveText(points);
    await markDone.click();
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");

    if (await showPrompts.isVisible()) await showPrompts.click();
    await button("Suggest wording").click();
    await expect(
      drawer.getByText("Here is a wording suggestion that keeps your point.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(weakPointsRow).toHaveAccessibleDescription("");
    await expect(originalKept).toHaveCount(0);
    await expect(markDone).toBeDisabled();
    await expect(button("Reject All")).toBeVisible();
    await button("Reject All").click();
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");
    await expect(editorLines).toHaveText(points);

    await editor.press("End");
    await page.keyboard.insertText(" Needs more detail.");
    await expect(originalKept).toHaveCount(0);
    await expect(markDone).toBeEnabled();
    await expect(weakPointsRow).toHaveAccessibleDescription("");
    await markDone.click();
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");

    await row("Summary").click();
    await editor.press("End");
    await page.keyboard.insertText(" It also reports evaluation results.");
    await expect(row("Summary")).toHaveAccessibleDescription("");
    await expect(button("Discard text")).toHaveCount(0);
    await row("Weak Points").click();
    await expect(title).toHaveText("Weak Points");
  });
}

for (const theme of ["light", "dark"]) {
  test(`Guided chat starts with prompts and continues freely in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (value) => localStorage.setItem("theme", value),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));

    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = (name: string) =>
      nav.getByRole("button", { name, exact: true });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const editor = page.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    const input = page.getByRole("textbox", {
      name: "Review message",
      exact: true,
    });
    const drawer = page.locator("[data-chat-drawer-panel]");
    const messages = drawer.locator("[data-chat-messages]");
    const diff = page.locator('[data-proposed-changes-panel="true"]');
    const rewrite = button("Suggest wording");
    const snapshot = async (state: string) => {
      await page.mouse.move(5, 5);
      await page.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/playwright/471/${theme}-${state}.png`,
            import.meta.url,
          ),
        ),
        animations: "disabled",
      });
    };
    const inspect = () =>
      page.evaluate(() => window.__reviewerHarness!.inspect());

    const summary =
      "The paper presents and evaluates a document analysis method.";
    await expect(rewrite).toBeDisabled();
    await rewrite.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Write your summary first",
    );
    await editor.fill(summary);
    await button("Check summary").click();
    const checkReply =
      "The point is clear. Consider making the reasoning more specific.";
    await expect(messages.getByText(checkReply)).toBeVisible();
    await expect(diff).toHaveCount(0);
    await expect(editor).toHaveText(summary);
    await captureWordingCheck(page, theme, "summary-check");
    await button("Mark done").click();
    await expect(rewrite).toBeEnabled();
    await row("Strong Points").click();
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
    for (const prompt of ["Get feedback", "Suggest wording", "Find gaps"])
      await expect(
        drawer.getByRole("button", { name: prompt, exact: true }),
      ).toBeVisible();
    await expect(input).toHaveCount(0);
    await expect(rewrite).toBeDisabled();
    await rewrite.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Write your text first");
    await snapshot("strong-points-nano");

    const strength = "The evaluation uses several datasets.";
    await editor.fill(strength);
    await expect(rewrite).toBeEnabled();
    await captureWordingCheck(page, theme, "suggest-wording-prompt");
    await button("Get feedback").click();
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute(
      "placeholder",
      "Message the assistant…",
    );
    const revisionNotice = messages.getByText(
      "Suggested a revision. Review it in the editor.",
      { exact: true },
    );
    await expect(messages.getByText(checkReply)).toBeVisible();
    await expect(diff).toHaveCount(0);
    await expect(editor).toHaveText(strength);
    await captureWordingCheck(page, theme, "feedback-check");

    const discussion = "Why does dataset diversity matter?";
    await input.fill(discussion);
    await input.press("Enter");
    await expect(messages.getByText(discussion, { exact: true })).toBeVisible();
    await expect(input).toBeEnabled();
    await expect(diff).toHaveCount(0);

    const unsent = "An unsent draft stays here.";
    await input.fill(unsent);
    await rewrite.click();
    await expect(
      messages.getByText(
        "Suggest improved wording for this point. Keep my position and my voice.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(revisionNotice).toBeVisible();
    await expect(input).toHaveValue(unsent);
    const improved = "The evaluation covers multiple datasets.";
    await expect(messages.getByText(improved, { exact: true })).toHaveCount(0);
    await expect(diff).toBeVisible();
    await expect(button("Accept All")).toBeVisible();
    await captureWordingCheck(page, theme, "suggest-wording-diff");

    await button("Accept All").click();
    await expect(diff).toHaveCount(0);
    await expect(editor).toHaveText(improved);
    const message = "Which datasets does the paper use?";
    await input.fill(message);
    await input.press("Enter");
    await expect(messages.getByText(message, { exact: true })).toBeVisible();
    await expect(
      messages.getByText(
        "The paper compares the method across several datasets.",
      ),
    ).toBeVisible();
    await expect(button("Accept All")).toHaveCount(0);
    await expect(revisionNotice).toHaveCount(1);
    const afterDiscussion = (await inspect()).workflow;
    const reply = afterDiscussion.events.findLast(
      (event) => event.kind === "agentExchange",
    );
    expect(reply?.pointId).toBeNull();
    expect(reply?.detail).toMatchObject({
      task: message,
      proposedText: null,
      points: [],
    });
    expect(
      afterDiscussion.steps.find(({ id }) => id === "strongPoints")?.points,
    ).toHaveLength(1);
    await snapshot("stage-reply");

    const decisions = afterDiscussion.steps.find(
      ({ id }) => id === "strongPoints",
    )?.points;
    expect(decisions?.map(({ status }) => status)).toEqual(["accepted"]);

    await drawer.getByRole("button", { name: "New chat", exact: true }).click();
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
    await expect(input).toHaveCount(0);

    await row("Feedback").click();
    const discard = page
      .getByTestId("markdown-editor-toolbar")
      .getByRole("button", { name: "Discard text" });
    await editor.fill("Please expand the description of the evaluation.");
    await expect(button("Mark done")).toBeEnabled();
    await expect(discard).toBeVisible();
    await button("Get feedback").click();
    await expect(messages.getByText(checkReply)).toBeVisible();
    await expect(diff).toHaveCount(0);
    await input.fill("Please reword this feedback in my voice.");
    await input.press("Enter");
    await expect(button("Accept All")).toBeVisible();
    await discard.click();
    await expect(discard).toHaveCount(0);
    expect(
      (await inspect()).workflow.steps.find(({ id }) => id === "feedback")
        ?.points[0].status,
    ).toBe("discarded");

    const beforeAssessment = (await inspect()).requestCount;
    await row("Assessment").click();
    await expect(drawer).toHaveCount(0);
    await expect(input).toHaveCount(0);
    await expect(button("Apply scales")).toBeVisible();
    await snapshot("assessment");
    await row("Review").click();
    await expect(drawer).toHaveCount(0);
    expect((await inspect()).requestCount).toBe(beforeAssessment);
  });
}

test("Guided composer sizes content after drawer and width changes", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/?debug=reviewer-workspace");
  await page.waitForFunction(() => !!window.__reviewerHarness);
  await page.evaluate(() => {
    const state: ReviewWorkflow = window.__reviewerHarness!.load();
    state.unlockedSteps = state.steps.map(({ id }) => id);
    state.viewingStep = "strongPoints";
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
  await page.getByRole("button", { name: "Get feedback", exact: true }).click();
  await expect(input).toBeEnabled();
  const drawer = page.locator("[data-chat-drawer-panel]");
  await selectDrawerSize(drawer, "Mini");
  const height = () =>
    input.evaluate((element) => element.getBoundingClientRect().height);
  const change = async (mode: "mini" | "half") => {
    await selectDrawerSize(drawer, mode === "mini" ? "Mini" : "Half");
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
    for (const mode of ["half", "mini"] as const) {
      await change(mode);
      await expect(input).toHaveValue("");
      await expect.poll(height).toBe(mode === "mini" ? 28 : 40);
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
  await change("half");
  await expect(input).toHaveValue(message);
  await expect.poll(sizingError).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(sizingError).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect.poll(sizingError).toBeLessThanOrEqual(1);
  await input.fill("");
  await expect.poll(height).toBe(40);
});

test("Reviewer mode switches remount the drawer and preserve the document and chat size", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const layout = page.locator("[data-workspace-layout-animating]");
  const titlebar = page.locator("[data-workspace-titlebar]");
  const writing = page.locator('[data-reviewer-workspace="discussion"]');
  const reviewSection = page.locator('[data-sidebar-section="review"]');
  const sessions = page.locator('[data-sidebar-section="sessions"]');
  const drawer = page.locator("[data-chat-drawer-panel]");
  const preview = page
    .locator('[data-workspace-column="preview"]')
    .locator("iframe");

  await button("notes.md").click();
  await expect(preview).toBeVisible();
  const retained = await Promise.all([
    titlebar.elementHandle(),
    preview.elementHandle(),
    reviewSection.elementHandle(),
    sessions.elementHandle(),
  ]);
  const guidedDrawer = await drawer.elementHandle();
  await tab("Freeform").click();
  await expect(writing).toHaveCount(0);
  await expect(reviewSection).toBeHidden();
  await expect(reviewSection).toHaveAttribute("inert", "");
  await expect(sessions).toBeHidden();
  await expect(preview).toBeVisible();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
  expect(await guidedDrawer!.evaluate((element) => element.isConnected)).toBe(
    false,
  );
  for (const node of retained)
    expect(await node!.evaluate((element) => element.isConnected)).toBe(true);

  await button("Toggle drawer").locator("..").hover();
  await button("Half").click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  const freeformDrawer = await drawer.elementHandle();
  await tab("Guided").click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  expect(await freeformDrawer!.evaluate((element) => element.isConnected)).toBe(
    false,
  );
  await expect(writing).toBeVisible();
  await expect(sessions).toBeHidden();
  await expect(sessions).toHaveAttribute("inert", "");
  await tab("Freeform").click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");

  await button("Toggle drawer").locator("..").hover();
  await button("Full").click();
  await expect(button("Full")).toHaveAttribute("aria-pressed", "true");
  await expect(sessions).toBeVisible();
  await tab("Editor").click();
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  const editor = page.locator('[data-workspace-column="editor"]');
  const editorNode = await editor.locator(".cm-content").elementHandle();
  const picker = titlebar.getByRole("combobox", { name: "Viewed file" });
  await expect(picker).toHaveText("notes.md");

  await tab("Guided").click();
  await expect(button("Full")).toHaveCount(0);
  await expect(page.locator('[data-chat-drawer-mode="half"]')).toBeVisible();
  await expect(writing).toBeVisible();
  await expect(picker).toHaveText("notes.md");
  await expect(tab("Editor")).toHaveAttribute("aria-selected", "true");
  await expect(titlebar.locator("[data-editor-toolbar]")).toHaveCount(0);
  expect(await editorNode!.evaluate((element) => element.isConnected)).toBe(
    true,
  );

  await tab("Preview").click();
  await expect(preview).toBeVisible();
  await tab("Freeform").click();
  await expect(button("Full")).toHaveAttribute("aria-pressed", "true");
  await expect(tab("Preview")).toHaveAttribute("aria-selected", "true");
  await expect(preview).toBeVisible();
});

test("Freeform uses the same file tabs for PDF and split views and shows Sessions in Full", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page.getByRole("tab", { name: "Freeform", exact: true }).click();
  const titlebar = page.locator("[data-workspace-titlebar]");
  const toolbar = titlebar.locator("[data-editor-toolbar]");
  const sidebar = page.locator("[data-sidebar-content-stack]");
  const files = sidebar.locator('[data-sidebar-section="files"]');
  const sessions = sidebar.locator('[data-sidebar-section="sessions"]');
  const pdf = page.getByTestId("pdf-scroll-container");
  await expect(pdf).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: "paper.pdf", exact: true }),
  ).toBeVisible();
  const fileTabs = await toolbar.elementHandle();
  await expect(sidebar).toHaveAttribute("data-sidebar-content-stack", "files");
  await expect(sessions).toBeHidden();

  await files.getByRole("button", { name: "notes.md", exact: true }).click();
  await expect(
    toolbar.getByRole("button", { name: "notes.md", exact: true }),
  ).toBeVisible();
  await expect(
    titlebar.getByRole("tab", { name: "Split", selected: true }),
  ).toBeVisible();
  await toolbar.getByRole("button", { name: "paper.pdf", exact: true }).click();
  await expect(pdf).toBeVisible();
  expect(await fileTabs!.evaluate((element) => element.isConnected)).toBe(true);

  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await expect(sidebar).toHaveAttribute(
    "data-sidebar-content-stack",
    "sessions",
  );
  await expect(sessions).toBeVisible();
  await expect(
    files.getByRole("button", { name: "notes.md", exact: true }),
  ).toBeVisible();
  const sessionsToggle = sessions.getByRole("button", {
    name: "Sessions",
    exact: true,
  });
  await sessionsToggle.click();
  await expect(sessionsToggle).toHaveAttribute("aria-expanded", "false");
  await expect(sessions).toHaveCSS("height", "32px");
  await expect(
    files.getByRole("button", { name: "notes.md", exact: true }),
  ).toBeVisible();
  await sessionsToggle.click();
  await expect(sessionsToggle).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Half", exact: true }).click();
  await expect(page.locator('[data-chat-drawer-mode="half"]')).toBeVisible();
  await expect(sidebar).toHaveAttribute("data-sidebar-content-stack", "files");
  await expect(sessions).toBeHidden();
  await expect(
    files.getByRole("button", { name: "notes.md", exact: true }),
  ).toBeVisible();
});

type PaneFrame = {
  moving: boolean;
  pdfWidth: number;
  viewport: number;
  chatWidth: number;
  reviewWidth: number;
  headerWidth: number;
  openPanes: number;
  chatMounted: boolean;
  reviewSectionHeight: number;
  sessionsSectionHeight: number;
  filesSectionTop: number;
};

function recordPaneMotion(group: Locator) {
  return group.evaluate(
    (group) =>
      new Promise<PaneFrame[]>((resolve) => {
        const samples: PaneFrame[] = [];
        const header = document.querySelector("[data-workspace-header]")!;
        const reviewSection = document.querySelector(
          '[data-sidebar-section="review"]',
        )!;
        const sessionsSection = document.querySelector(
          '[data-sidebar-section="sessions"]',
        )!;
        const filesSection = document.querySelector(
          '[data-sidebar-section="files"]',
        )!;
        const start = performance.now();
        const sample = () => {
          const pdf = group.querySelector(
            '[data-testid="pdf-scroll-container"]',
          );
          const chat = group.querySelector('[data-panel-id="reviewer-chat"]')!;
          samples.push({
            moving:
              group.getAttribute("data-workspace-layout-animating") === "true",
            pdfWidth:
              pdf?.querySelector(".mupdf-page")?.getBoundingClientRect()
                .width ?? 0,
            viewport: pdf?.clientWidth ?? 0,
            chatWidth: chat.clientWidth,
            chatMounted: !!chat.querySelector("[data-workspace-panel-screen]"),
            reviewWidth: group.querySelector(
              '[data-panel-id="reviewer-discussion"]',
            )!.clientWidth,
            headerWidth: header.lastElementChild!.clientWidth,
            reviewSectionHeight: reviewSection.clientHeight,
            sessionsSectionHeight: sessionsSection.clientHeight,
            filesSectionTop: Math.round(
              filesSection.getBoundingClientRect().top,
            ),
            openPanes: [
              ...group.querySelectorAll(":scope > [data-panel]"),
            ].filter((pane) => pane.clientWidth > 1).length,
          });
          if (performance.now() - start < 950) requestAnimationFrame(sample);
          else resolve(samples);
        };
        sample();
      }),
  );
}

test("Guided transitions animate the sidebar, title bar, and workspace panes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const layout = page.locator("[data-workspace-layout-animating]");
  const switchMode = async (name: "Guided" | "Freeform") => {
    await expect(layout).toHaveAttribute(
      "data-workspace-layout-animating",
      "false",
    );
    const motion = recordPaneMotion(layout);
    await page.getByRole("tab", { name, exact: true }).click();
    const frames = await motion;
    expect(frames.some((frame) => frame.moving)).toBe(true);
    expect(frames.at(-1)!.openPanes).toBeLessThanOrEqual(2);
    expect(
      new Set(frames.map((frame) => frame.reviewSectionHeight)).size,
    ).toBeGreaterThan(2);
    expect(
      new Set(frames.map((frame) => frame.filesSectionTop)).size,
    ).toBeGreaterThan(2);
    return frames;
  };
  await expect(page.getByTestId("pdf-scroll-container")).toBeVisible();
  for (const mode of ["Freeform", "Guided"] as const) {
    const frames = await switchMode(mode);
    expect(frames.every((frame) => frame.openPanes <= 2)).toBe(true);
    expect(
      new Set(frames.map((frame) => frame.reviewWidth)).size,
    ).toBeGreaterThan(4);
    expect(
      new Set(frames.map((frame) => frame.headerWidth)).size,
    ).toBeGreaterThan(2);
    for (const frame of frames)
      expect(Math.abs(frame.headerWidth - frame.reviewWidth)).toBeLessThan(8);
  }

  await page.getByRole("button", { name: "notes.md", exact: true }).click();
  for (const mode of ["Freeform", "Guided"] as const) {
    const frames = await switchMode(mode);
    expect(frames.at(-1)!.openPanes).toBe(2);
    expect(
      new Set(frames.map((frame) => frame.reviewWidth)).size,
    ).toBeGreaterThan(4);
    expect(
      new Set(frames.map((frame) => frame.headerWidth)).size,
    ).toBeGreaterThan(2);
  }

  await switchMode("Freeform");
  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  const full = page.getByRole("button", { name: "Full", exact: true });
  await full.click();
  await expect(full).toHaveAttribute("aria-pressed", "true");
  for (const mode of ["Guided", "Freeform"] as const) {
    const frames = await switchMode(mode);
    expect(
      new Set(frames.map((frame) => frame.sessionsSectionHeight)).size,
    ).toBeGreaterThan(2);
    expect(frames.at(-1)!.openPanes).toBe(2);
    expect(
      new Set(frames.map((frame) => frame.reviewWidth)).size,
    ).toBeGreaterThan(4);
    expect(
      new Set(frames.map((frame) => frame.chatWidth)).size,
    ).toBeGreaterThan(4);
    expect(
      frames
        .filter((frame) => frame.chatWidth > 1)
        .every((frame) => frame.chatMounted),
    ).toBe(true);
    expect(new Set(frames.map((frame) => frame.headerWidth)).size).toBe(1);
  }
  await expect(full).toHaveAttribute("aria-pressed", "true");
});

test("Freeform Full animates pane geometry and keeps PDF fit during file switches", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace");
  await page.getByRole("tab", { name: "Freeform", exact: true }).click();
  const pdfPage = page
    .getByTestId("pdf-scroll-container")
    .locator(".mupdf-page")
    .first();
  await expect(pdfPage).toBeVisible();

  const layout = page.locator("[data-workspace-layout-animating]");
  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  const handoff = recordPaneMotion(layout);
  await page.getByRole("button", { name: "Full", exact: true }).click();
  const frames = await handoff;
  const settled = frames.at(-1)!;
  const largestStep = Math.max(
    ...frames
      .slice(1)
      .map((frame, index) =>
        Math.abs(frame.chatWidth - frames[index].chatWidth),
      ),
  );
  expect(largestStep).toBeLessThan(settled.chatWidth * 0.45);
  const moving = frames.filter((frame) => frame.moving && frame.pdfWidth > 0);
  expect(
    new Set(moving.map((frame) => Math.round(frame.pdfWidth))).size,
  ).toBeGreaterThan(3);
  for (const frame of moving) {
    expect(
      Math.abs(
        frame.viewport - frame.pdfWidth - (settled.viewport - settled.pdfWidth),
      ),
    ).toBeLessThan(4);
  }

  const files = page.locator('[data-sidebar-section="files"]');
  await files.getByRole("button", { name: "notes.md", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Preview", selected: true }),
  ).toBeVisible();
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  const replacement = recordPaneMotion(layout);
  await files.getByRole("button", { name: "paper.pdf", exact: true }).click();
  const replaced = await replacement;
  expect(replaced.some((frame) => frame.moving)).toBe(true);
  expect(new Set(replaced.map((frame) => frame.chatWidth)).size).toBe(1);
  expect(replaced.at(-1)!.pdfWidth).toBeCloseTo(settled.pdfWidth, 0);
  const visiblePdf = replaced.filter((frame) => frame.pdfWidth > 0);
  expect(visiblePdf.length).toBeGreaterThan(0);
  for (const frame of visiblePdf)
    expect(Math.abs(frame.pdfWidth - settled.pdfWidth)).toBeLessThan(4);

  await page.getByRole("button", { name: "Half", exact: true }).click();
  await expect(page.locator('[data-chat-drawer-mode="half"]')).toBeVisible();
  await files.getByRole("button", { name: "notes.md", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Split", selected: true }),
  ).toBeVisible();
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  const splitHandoff = recordPaneMotion(layout);
  await page.getByRole("button", { name: "Full", exact: true }).click();
  const splitFrames = await splitHandoff;
  expect(
    new Set(
      splitFrames
        .filter((frame) => frame.moving)
        .map((frame) => frame.chatWidth),
    ).size,
  ).toBeGreaterThan(3);
});

test("Guided keeps review writing and its drawer together on the right", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const titlebar = page.locator("[data-workspace-titlebar]");
  const title = titlebar.locator("[data-review-stage-title]");
  const writing = page.locator('[data-reviewer-workspace="discussion"]');
  const nav = page.getByRole("navigation", { name: "Review steps" });
  const files = page.locator('[data-sidebar-section="files"]');
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });

  await expect(title).toHaveText("Summary");
  await expect(writing.locator("[data-review-stage-title]")).toHaveCount(0);
  await expect(
    titlebar.getByRole("tablist", { name: "Workspace view mode" }),
  ).toHaveCount(0);
  await expect(page.locator('[data-sidebar-section="sessions"]')).toBeHidden();
  await expect(page.locator('[data-chat-display="Workspace"]')).toHaveCount(0);

  await nav.getByRole("button", { name: /^Strong Points/ }).click();
  await expect(title).toHaveText("Strong Points");
  await files.getByRole("button", { name: "notes.md", exact: true }).click();
  const fileView = titlebar.getByRole("tablist", { name: "File view" });
  await fileView.getByRole("tab", { name: "Editor", exact: true }).click();
  const editor = page.locator('[data-workspace-column="editor"]');
  await expect(editor.locator(".cm-content")).toContainText("Supporting notes");
  await expect(writing).toBeVisible();
  const [fileBounds, reviewBounds, titleBounds] = await Promise.all([
    editor.boundingBox(),
    writing.boundingBox(),
    title.boundingBox(),
  ]);
  expect(fileBounds!.x + fileBounds!.width).toBeLessThanOrEqual(
    reviewBounds!.x,
  );
  expect(titleBounds!.x).toBeGreaterThanOrEqual(reviewBounds!.x);

  const drawer = page.locator('[data-chat-drawer-panel="true"]');
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
  await selectDrawerSize(drawer, "Half");

  await expect(button("Session history")).toBeVisible();
  const input = page.getByRole("textbox", { name: "Review message" });
  expect((await input.boundingBox())!.x).toBeGreaterThan(reviewBounds!.x);
  await page.reload();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
});

for (const theme of ["light", "dark"]) {
  test(`Guided floats the shared drawer inside its editor in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&freeformReferences");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const pane = page.locator('[data-reviewer-workspace="discussion"]');
    const card = pane.locator('[data-review-card="editor"]');
    const drawer = page.locator("[data-chat-drawer-panel]");
    const editor = card.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    const input = drawer.getByRole("textbox", { name: "Review message" });
    const capture = async (state: string) => {
      await expect(
        page
          .getByTestId("pdf-scroll-container")
          .locator("canvas[data-pdf-rendered-scale]")
          .first(),
      ).toBeVisible({ timeout: 20_000 });
      await page.mouse.move(5, 5);
      await page.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/worker-reports/487/${theme}-${state}.png`,
            import.meta.url,
          ),
        ),
        animations: "disabled",
      });
    };

    const checkPlacement = async () => {
      await expect(card.locator("[data-chat-drawer-panel]")).toBeVisible();
      return expect(async () => {
        const [editorBox, drawerBox, paneBox] = await Promise.all([
          card.boundingBox(),
          drawer.boundingBox(),
          pane.boundingBox(),
        ]);
        expect(editorBox).toEqual(paneBox);
        expect(drawerBox!.x).toBeGreaterThan(editorBox!.x);
        expect(drawerBox!.y).toBeGreaterThan(editorBox!.y);
        expect(drawerBox!.x + drawerBox!.width).toBeLessThan(
          editorBox!.x + editorBox!.width,
        );
        expect(drawerBox!.y + drawerBox!.height).toBeLessThan(
          editorBox!.y + editorBox!.height,
        );
      }).toPass();
    };

    const prompt = drawer.getByRole("button", { name: "Check summary" });
    const model = drawer.getByRole("button", {
      name: "Model settings",
      exact: true,
    });
    const modelLabel = model.locator("span.truncate");
    const bottomGap = () =>
      drawer.evaluate((panel) => {
        const card = panel.closest('[data-review-card="editor"]')!;
        return Math.round(
          card.getBoundingClientRect().bottom -
            panel.getBoundingClientRect().bottom,
        );
      });
    const checkNano = async () => {
      await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
      await expect(input).toHaveCount(0);
      await expect(
        drawer.getByRole("button", { name: "Toggle drawer" }),
      ).toHaveCount(0);
      await expect(drawer.locator("[data-chat-display]")).toHaveCount(0);
      await expect(model).toBeVisible();
      await expect(prompt).toBeVisible();
      await expect(
        drawer.getByRole("button", { name: "New chat" }),
      ).toBeVisible();
      const [promptsBox, modelBox] = await Promise.all([
        drawer.locator('[data-prompt-suggestions="compact"]').boundingBox(),
        model.boundingBox(),
      ]);
      expect(modelBox!.x).toBeGreaterThanOrEqual(
        promptsBox!.x + promptsBox!.width,
      );
      expect(modelBox!.y).toBeGreaterThanOrEqual(promptsBox!.y);
      expect(modelBox!.y + modelBox!.height).toBeLessThanOrEqual(
        promptsBox!.y + promptsBox!.height,
      );
      await checkPlacement();
      const spacing = await model.evaluate((button) => {
        const bar = button.closest("[data-mini-chat-bar]")!;
        const style = getComputedStyle(bar);
        return {
          top: style.paddingTop,
          right: style.paddingRight,
          bottom: style.paddingBottom,
          left: style.paddingLeft,
          rowHeight: button.parentElement!.getBoundingClientRect().height,
        };
      });
      expect(spacing).toEqual({
        top: "12px",
        right: "12px",
        bottom: "12px",
        left: "12px",
        rowHeight: 30,
      });
      const gap = await bottomGap();
      console.log(
        `Nano ${theme} ${page.viewportSize()!.width}px ${JSON.stringify({ ...spacing, editorBottomGap: gap })}`,
      );
      return gap;
    };

    const wideGap = await checkNano();
    await editor.fill(
      "The paper presents and evaluates a document analysis method.",
    );
    await expect(
      drawer.getByRole("button", { name: "Suggest wording" }),
    ).toBeEnabled();
    await expect(modelLabel).toBeVisible();
    await capture("guided-nano");

    await page.setViewportSize({ width: 920, height: 660 });
    const narrowGap = await checkNano();
    await expect(modelLabel).toBeHidden();
    await expect(model.locator("svg.lucide-bot-message-square")).toBeVisible();
    await capture("guided-narrow-nano");
    await model.click();
    const modelSettings = page.getByRole("dialog", { name: "Model settings" });
    await expect(modelSettings).toBeVisible();
    await modelSettings.press("Escape");
    await expect(modelSettings).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });

    await editor.fill(
      [
        ...Array.from(
          { length: 69 },
          (_, index) => `Summary line ${index + 1}.`,
        ),
        "Last line of the summary.",
      ].join("\n"),
    );
    const checkLastLine = () =>
      expect(async () => {
        const scroller = editor.locator("..");
        const lastLine = editor.getByText("Last line of the summary.", {
          exact: true,
        });
        await scroller.evaluate((scroller) => {
          scroller.scrollTop = scroller.scrollHeight;
        });
        // Scroll-past-end aligns the last visual row at the very end of the
        // scroll range. Bring the whole line into view when it wraps.
        await lastLine.evaluate((line) =>
          line.scrollIntoView({ block: "start" }),
        );
        const [line, chat, viewport] = await Promise.all([
          lastLine.boundingBox(),
          drawer.boundingBox(),
          scroller.boundingBox(),
        ]);
        expect(line!.y).toBeGreaterThanOrEqual(viewport!.y - 1);
        expect(line!.y + line!.height).toBeLessThan(chat!.y);
      }).toPass();
    await checkLastLine();
    const nanoCard = await card.boundingBox();
    await prompt.click();
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    await expect(
      drawer.getByRole("button", { name: "Half", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(drawer.locator('[data-chat-display="Workspace"]')).toHaveCount(
      0,
    );
    await checkPlacement();
    expect(await card.boundingBox()).toEqual(nanoCard);
    const reply = drawer.locator('[data-review-message="assistant"]');
    await expect(reply).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "Session history" }),
    ).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "New chat" }),
    ).toBeVisible();
    await expect(drawer.locator("[data-chat-composer-surface]")).toHaveCSS(
      "border-top-width",
      "1px",
    );
    await selectDrawerSize(drawer, "Mini");
    await expect(input).toBeEnabled();
    expect(await bottomGap()).toBe(wideGap);
    await expect(
      drawer.getByRole("button", { name: "Show file @Summary" }),
    ).toHaveCount(0);
    await checkLastLine();
    await capture("guided-conversation-mini");
    await selectDrawerSize(drawer, "Half");
    await checkLastLine();
    await expect
      .poll(() => drawer.evaluate((panel) => panel.getAnimations().length))
      .toBe(0);
    await expect(reply).toBeInViewport();
    await capture("guided-half");

    await page.setViewportSize({ width: 920, height: 660 });
    await checkPlacement();
    await checkLastLine();
    await selectDrawerSize(drawer, "Mini");
    expect(await bottomGap()).toBe(narrowGap);
    const narrowMini = await card.boundingBox();
    await checkPlacement();
    await selectDrawerSize(drawer, "Half");
    await checkPlacement();
    expect(await card.boundingBox()).toEqual(narrowMini);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("tab", { name: "Freeform", exact: true }).click();
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    await expect(
      page.locator("[data-workspace-layout-animating]"),
    ).toHaveAttribute("data-workspace-layout-animating", "false");
    await expect(drawer.locator('[data-chat-display="Workspace"]')).toHaveCount(
      1,
    );
  });
}

test("Guided assessment keeps the rating and rationale cards", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const nav = page.getByRole("navigation", { name: "Review steps" });
  await nav.getByRole("button", { name: /^Assessment/ }).click();
  await page.getByRole("button", { name: "Apply scales" }).click();
  const pane = page.locator('[data-reviewer-workspace="discussion"]');
  const rating = pane.locator('[data-review-card="rating"]');
  const rationale = pane.locator('[data-review-card="rationale"]');
  const drawer = page.locator("[data-chat-drawer-panel]");
  await expect(
    rating.getByRole("group", { name: "Overall Assessment score" }),
  ).toBeVisible();
  await expect(
    rationale.getByRole("textbox", { name: "Overall Assessment rationale" }),
  ).toBeVisible();
  await expect(drawer).toHaveCount(0);
  await expect(async () => {
    const [above, below, bounds] = await Promise.all([
      rating.boundingBox(),
      rationale.boundingBox(),
      pane.boundingBox(),
    ]);
    expect(below!.y - (above!.y + above!.height)).toBeCloseTo(8, 0);
    for (const card of [above!, below!]) {
      expect(card.x).toBeCloseTo(bounds!.x, 0);
      expect(card.width).toBeCloseTo(bounds!.width, 0);
    }
    expect(below!.y + below!.height).toBeCloseTo(bounds!.y + bounds!.height, 0);
  }).toPass();

  await page.getByRole("tab", { name: "Freeform", exact: true }).click();
  await expect(drawer).toHaveCount(1);
  await expect(pane).toHaveCount(0);
});
