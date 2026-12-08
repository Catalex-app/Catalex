import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import type {
  ReviewAction,
  ReviewWorkflow,
} from "../src/renderer/lib/reviewer-workflow";

const reviewerModeLabels = { Guided: "Duet", Freeform: "Artisan" };
const freeDiscussion = (page: Page) =>
  page.locator('[data-review-step="freeDiscussion"]');
const freeDiscussionInput = (page: Page) =>
  freeDiscussion(page).locator("textarea[data-chat-composer-input]");

for (const theme of ["light", "dark"]) {
  test(`Free Discussion presets use paper selections in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    const shot = async (name: string) => {
      const directory = process.env.CATALEX_523A_ARTIFACTS;
      if (!directory) return;
      await page.mouse.move(4, 4);
      await page.screenshot({
        path: `${directory}/${name}.png`,
        animations: "disabled",
      });
    };
    await page.goto("/?debug=reviewer-workspace&antigravity");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const stage = (name: string) =>
      nav.getByRole("button", { name, exact: true });
    await stage("Free Discussion").click();
    const separator = page.getByRole("separator", {
      name: "Resize review writing pane",
    });
    const { x, y, width, height } = (await separator.boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x - 120, y + height / 2, { steps: 8 });
    await page.mouse.up();
    const pane = freeDiscussion(page);
    const titles = ["Explain passage", "Background", "Find in paper"];
    const prompts = titles.map((name) =>
      pane.getByRole("button", { name, exact: true }),
    );
    for (const prompt of prompts) {
      await expect(prompt).toBeVisible();
      await expect(prompt).toBeDisabled();
    }
    await expect(
      page.locator("canvas[data-pdf-rendered-scale]").first(),
    ).toBeVisible();
    if (theme === "light") await shot("01-light-no-selection");

    await selectReviewerPdfExcerpt(page);
    const badgeName = /Show selection PDF p\.1 · @paper\.pdf/;
    const badge = pane
      .locator("[data-chat-composer-surface]")
      .getByRole("button", { name: badgeName });
    await expect(badge).toHaveAttribute("data-selection-pinned", "false");
    await badge.getByRole("button", { name: "Pin selection" }).click();
    await expect(badge).toHaveAttribute("data-selection-pinned", "true");
    for (const prompt of prompts) await expect(prompt).toBeEnabled();
    await shot(theme === "light" ? "02-light-selection" : "03-dark-selection");
    if (theme === "dark") return;

    await prompts[0].click();
    const explanation =
      "Explain what the attached passage says in plain terms. Define the terms and notation it uses. Do not evaluate it.";
    const sent = pane.locator("[data-chat-messages]").getByText(explanation);
    await expect(sent).toBeVisible();
    await expect(
      pane.getByText(/method across several datasets/),
    ).toBeVisible();
    await expect(sent).toContainText("PDF p.1 · @paper.pdf");
    await expect(sent.getByRole("button", { name: badgeName })).toHaveCount(0);
    await expect(badge).toHaveAttribute("data-selection-pinned", "true");
    await expect
      .poll(() =>
        page.evaluate(() => window.__reviewerRoundHarness!.savedChats()[0]),
      )
      .toMatchObject({
        title: "Chat 1",
        reviewStage: "freeDiscussion",
        messages: expect.arrayContaining([
          expect.objectContaining({ type: "user" }),
          expect.objectContaining({ type: "assistant" }),
        ]),
      });
    const [request] = await page.evaluate(() =>
      window.__reviewerRoundHarness!.runtimeRequests(),
    );
    expect(request.projectPath).toMatch(
      /\/reviews\/[^/]+\/agent-workspaces\/[^/]+\/candidate$/,
    );
    expect(request.prompt).toContain("Use the reviewer’s instructions.");
    expect(request.prompt).toContain("Cite the paper where relevant");
    expect(request.prompt).toContain("PDF page: 1");
    expect(request.prompt).toContain("Your abstract here.");
    expect(request.prompt).toContain(explanation);
    expect(
      await page.evaluate(() =>
        window
          .__reviewerHarness!.load()
          .events.some(
            ({ kind, step }) =>
              kind === "agentExchange" && step === "freeDiscussion",
          ),
      ),
    ).toBe(false);
    const evidencePath = process.env.CATALEX_485_3B_SCREENSHOT;
    await badge.getByRole("button", { name: "Remove context" }).click();
    if (evidencePath) {
      await page.mouse.move(4, 4);
      await page.screenshot({ path: evidencePath, animations: "disabled" });
    }
    await shot("04-explain-passage-turn");
    await pane.getByRole("button", { name: "Show reference 1" }).click();
    await expect(page.locator("[data-pdf-reference-highlight]")).toBeVisible();

    await pane.getByRole("button", { name: /Model settings/ }).click();
    const antigravity = page
      .getByRole("dialog", { name: "Model settings" })
      .getByRole("button", { name: "Antigravity", exact: true });
    await expect(antigravity).toBeEnabled();
    await antigravity.click();
    await expect(antigravity).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");

    await stage("Summary").click();
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill("The paper evaluates a document analysis method.");
    await stage("Trace").click();
    const trace = page.getByRole("article", { name: "Trace disclosure" });
    await expect(
      trace.getByText("Free Discussion: 1 chat · 1 exchange"),
    ).toBeVisible();
    await trace
      .getByRole("button", { name: "1 exchange", exact: true })
      .click();
    const record = trace.getByText(/^Free Discussion · Chat 1/);
    await expect(record).toBeVisible();
    await expect(trace.getByText(explanation)).toBeVisible();
    await expect(
      trace.getByText(/method across several datasets/),
    ).toBeVisible();
    await record.scrollIntoViewIfNeeded();
    await shot("06-trace-record");

    await page.goto("/?debug=markdown-settings&section=agent");
    await page.getByRole("tab", { name: "Reviewer", exact: true }).click();
    const library = page.locator(
      '[data-settings-row-id="agent-prompt-library"]',
    );
    for (const title of titles) {
      await expect(
        library.getByRole("switch", { name: `Enable ${title}` }),
      ).toBeChecked();
    }
    await library.evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    await shot("05-settings-prompt-library");
  });
}

async function captureLivePaperSelection(page: Page, name: string) {
  const directory = process.env.CATALEX_523B_ARTIFACTS;
  if (!directory) return;
  await page.mouse.move(4, 4);
  await page.screenshot({
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

test("Free Discussion keeps live paper selections through chat focus and sends them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace");
  await page
    .getByRole("button", { name: "Free Discussion", exact: true })
    .click();
  const separator = page.getByRole("separator", {
    name: "Resize review writing pane",
  });
  const { x, y, width, height } = (await separator.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x - 120, y + height / 2, { steps: 8 });
  await page.mouse.up();

  const pane = freeDiscussion(page);
  const input = freeDiscussionInput(page);
  const composer = pane.locator("[data-chat-composer-surface]");
  const shell = composer.locator("[data-context-row-shell]");
  const paperBadge = (passage: string) =>
    composer.getByRole("button", {
      name: `Show selection PDF p.1 · @paper.pdf · “${passage}”`,
      exact: true,
    });
  const abstract = "Your abstract here.";
  const first = paperBadge(abstract);
  const prompts = ["Explain passage", "Background", "Find in paper"].map(
    (name) => pane.getByRole("button", { name, exact: true }),
  );
  await selectReviewerPdfExcerpt(page);
  await expect(first).toHaveAttribute("data-selection-pinned", "false");
  await expect(shell.locator('[data-context-enter="true"]')).toHaveCount(1);
  await expect(
    first.getByRole("button", { name: "Pin selection" }),
  ).toBeVisible();
  for (const prompt of prompts) await expect(prompt).toBeEnabled();
  await captureLivePaperSelection(page, "01-free-discussion-live");

  await input.click();
  await input.pressSequentially("What");
  await expect(input).toHaveValue("What");
  await expect(first).toHaveAttribute("data-selection-pinned", "false");
  await captureLivePaperSelection(page, "02-live-after-typing");

  await shell.evaluate((element) => {
    const observer = new MutationObserver(() => {
      if (!element.querySelector('[data-context-presence="exiting"]')) return;
      element.dataset.sawBadgeExit = String(
        element.getBoundingClientRect().height > 0,
      );
      observer.disconnect();
    });
    observer.observe(element, {
      attributes: true,
      childList: true,
      subtree: true,
    });
  });
  await page
    .locator(".mupdf-page")
    .first()
    .click({ position: { x: 45, y: 45 } });
  await expect(shell).toHaveAttribute("data-saw-badge-exit", "true");
  await expect(shell).toHaveCSS("height", "0px");
  await expect(first).toHaveCount(0);
  for (const prompt of prompts) await expect(prompt).toBeDisabled();

  await selectReviewerPdfExcerpt(page);
  await first.getByRole("button", { name: "Pin selection" }).click();
  await expect(first).toHaveCount(1);
  await expect(first).toHaveAttribute("data-selection-pinned", "true");
  const nextPassage = "abstract here.";
  const second = paperBadge(nextPassage);
  await selectReviewerPdfExcerpt(page, nextPassage);
  await expect(first).toHaveAttribute("data-selection-pinned", "true");
  await expect(second).toHaveAttribute("data-selection-pinned", "false");
  await captureLivePaperSelection(page, "04-pinned-and-live");

  await input.press("Enter");
  await expect(pane.getByText(/method across several datasets/)).toBeVisible();
  const [request] = await page.evaluate(() =>
    window.__reviewerRoundHarness!.runtimeRequests(),
  );
  for (const excerpt of [abstract, nextPassage])
    expect(request.prompt).toContain(`Text:\n${excerpt}\n`);
  await expect(first).toHaveCount(0);
  await expect(second).toHaveCount(0);
});

test("Guided Mini shows a live paper selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: /^Strong Points/ })
    .click();
  const drawer = page.locator('[data-chat-drawer-panel="true"]');
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
  await expect(
    drawer.getByRole("textbox", { name: "Review message" }),
  ).toBeEditable();
  await selectReviewerPdfExcerpt(page);
  await expect(
    drawer.getByRole("button", {
      name: "Show selection PDF p.1 · @paper.pdf · “Your abstract here.”",
      exact: true,
    }),
  ).toHaveAttribute("data-selection-pinned", "false");
  await captureLivePaperSelection(page, "03-stage-mini-live");
});

async function captureBadgePreview(page: Page, name: string) {
  const directory = process.env.CATALEX_523D_ARTIFACTS;
  if (!directory) return;
  await page.screenshot({
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

test("Free Discussion previews paper badges and removes only the matching selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace");
  await page
    .getByRole("button", { name: "Free Discussion", exact: true })
    .click();

  const pdf = page.getByTestId("pdf-scroll-container");
  const pane = freeDiscussion(page);
  const input = freeDiscussionInput(page);
  const badge = (text: string) =>
    pane.getByRole("button", {
      name: `Show selection PDF p.1 · @paper.pdf · “${text}”`,
      exact: true,
    });
  const selected = () => page.evaluate(() => window.getSelection()?.toString());
  const scroll = () =>
    pdf.evaluate((node) => [node.scrollLeft, node.scrollTop]);
  const preview = pdf.locator("[data-pdf-reference-highlight]");
  const abstract = "Your abstract here.";
  const pinned = badge(abstract);
  await expect(input).toHaveAttribute("placeholder", /^Write with /);
  await selectReviewerPdfExcerpt(page);
  await expect(input).toHaveAttribute(
    "placeholder",
    "Ask about this selection…",
  );
  await pinned.getByRole("button", { name: "Pin selection" }).click();
  await expect(pinned).toHaveAttribute("data-selection-pinned", "true");
  await pdf.click({ position: { x: 45, y: 45 } });
  await expect.poll(selected).toBe("");
  await expect(preview).toHaveCount(0);
  await expect(input).toHaveAttribute(
    "placeholder",
    "Ask about this selection…",
  );
  await captureBadgePreview(page, "placeholder-with-badge");

  const before = await scroll();
  await pinned.focus();
  await expect(preview).toBeInViewport();
  await input.focus();
  await expect(preview).toHaveCount(0);
  await pinned.hover();
  await expect(preview).toBeInViewport();
  expect(await scroll()).toEqual(before);
  await captureBadgePreview(page, "paper-badge-preview");
  await page.mouse.move(5, 5);
  await expect(preview).toHaveCount(0);

  const next = "abstract here.";
  const live = badge(next);
  await selectReviewerPdfExcerpt(page, next);
  await expect(live).toHaveAttribute("data-selection-pinned", "false");
  await expect.poll(selected).toBe(next);
  await pinned
    .getByRole("button", { name: "Remove context" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(pinned).toHaveCount(0);
  await expect.poll(selected).toBe(next);
  await live
    .getByRole("button", { name: "Remove context" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(live).toHaveCount(0);
  await expect.poll(selected).toBe("");
  await expect(input).toHaveAttribute("placeholder", /^Write with /);
});

test("Guided previews review badges and clears the source selection on removal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: /^Strong Points/ })
    .click();

  const editor = page.getByRole("textbox", {
    name: "Review point",
    exact: true,
  });
  const drawer = page.locator("[data-chat-drawer-panel]");
  const input = drawer.getByRole("textbox", { name: "Review message" });
  const excerpt = "The writing is clear";
  const from = 2;
  const to = from + excerpt.length;
  const badge = drawer.getByRole("button", {
    name: `Show selection @Strong Points:1:${from + 1}-1:${to + 1}`,
    exact: true,
  });
  const preview = editor.locator(".cm-selectionChipPreview");
  await expect(input).toHaveAttribute("placeholder", "Message the assistant…");
  await selectReviewRange(editor, from, to);
  await expect(input).toHaveAttribute(
    "placeholder",
    "Ask about this selection…",
  );
  await badge.getByRole("button", { name: "Pin selection" }).click();
  await expect(badge).toHaveAttribute("data-selection-pinned", "true");
  await selectReviewRange(editor, to, to);
  await expect
    .poll(() => editor.evaluate(() => window.getSelection()?.toString()))
    .toBe("");
  await expect(input).toHaveAttribute(
    "placeholder",
    "Ask about this selection…",
  );
  await badge.hover();
  await expect(preview).toHaveText(excerpt);
  await captureBadgePreview(page, "review-badge-preview");
  await page.mouse.move(5, 5);
  await expect(preview).toHaveCount(0);

  // Reselecting the pinned range makes it the source selection again.
  await selectReviewRange(editor, from, to);
  const selected = () =>
    editor.evaluate(() => window.getSelection()?.toString());
  await expect.poll(selected).toBe(excerpt);
  await badge
    .getByRole("button", { name: "Remove context" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(badge).toHaveCount(0);
  await expect.poll(selected).toBe("");
  await expect(input).toHaveAttribute("placeholder", "Message the assistant…");
});

test("Reviewer paper toolbar sends from the pop-out but auto-attaches from Duet", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const viewport = { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace");
  await page
    .getByRole("button", { name: "Free Discussion", exact: true })
    .click();
  const badge = page
    .locator('[data-review-step="freeDiscussion"] [data-chat-composer-surface]')
    .getByRole("button", { name: /Show selection PDF p\.1 · @paper\.pdf/ });
  const sendSelection = (target: Page) =>
    target
      .locator("[data-selection-toolbar]")
      .getByRole("button", { name: "Send to chat", exact: true });
  const comment = page
    .locator("[data-selection-toolbar]")
    .getByRole("button", { name: "Comment", exact: true });
  await selectReviewerPdfExcerpt(page);
  await expect(badge).toHaveAttribute("data-selection-pinned", "false");
  await expect(comment).toBeVisible();
  await expect(sendSelection(page)).toHaveCount(0);
  await captureLivePaperSelection(page, "05-duet-toolbar");
  await badge.getByRole("button", { name: "Remove context" }).click();
  await expect(badge).toHaveCount(0);

  const opened = page.waitForEvent("popup");
  await page
    .locator('[data-reviewer-workspace="paper"]')
    .getByRole("button", { name: "More PDF view actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Pop out PDF", exact: true })
    .click();
  const paper = await opened;
  await paper.setViewportSize(viewport);
  await expect(
    paper.locator('[data-panel-window="reviewer-paper"]'),
  ).toBeVisible();
  await selectReviewerPdfExcerpt(paper);
  await expect(sendSelection(paper)).toBeVisible();
  await expect(badge).toHaveCount(0);
  await captureLivePaperSelection(paper, "06-paper-popout-toolbar");
  await sendSelection(paper).click();
  await expect(badge).toHaveAttribute("data-selection-pinned", "true");
  await paper.close();

  const views = page.getByRole("tablist", { name: "Workspace view mode" });
  const view = (name: string) => views.getByRole("tab", { name, exact: true });
  const input = freeDiscussionInput(page);
  await view("Paper").click();
  await expect(input).toBeHidden();
  await selectReviewerPdfExcerpt(page);
  await expect(sendSelection(page)).toBeVisible();
  await view("Split").click();

  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: "Assessment", exact: true })
    .click();
  const expectAnnotationsOnly = async () => {
    await expect(input).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "Review message" }),
    ).toHaveCount(0);
    await selectReviewerPdfExcerpt(page);
    await expect(comment).toBeVisible();
    await expect(sendSelection(page)).toHaveCount(0);
  };
  await expectAnnotationsOnly();
  const artisan = page.getByRole("tab", { name: "Artisan", exact: true });
  await artisan.click();
  await expect(artisan).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("reviewer-project")).toHaveAttribute(
    "data-reviewer-mode-transition",
    "idle",
  );
  await expectAnnotationsOnly();
});

test("switching and creating rounds keep the reader mounted without reloading Git status", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all&git=ready&multipage");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const manager = page.getByRole("dialog", { name: "Manage review rounds" });
  const stage = (name: string) =>
    page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name, exact: true });
  const zoom = page.getByRole("textbox", { name: "Zoom percentage" });
  const currentPage = button("Click to jump to page").locator(
    "[data-pdf-page-current]",
  );
  const reader = page.getByTestId("pdf-scroll-container");
  const git = page.locator("[data-workspace-header-git]");
  await expect(reader).toBeVisible();
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await expect(stage("Summary")).toHaveAttribute("aria-current", "step");
  await zoom.fill("125%");
  await zoom.press("Enter");
  await expect(zoom).toHaveValue("125%");
  await button("Page Down").click();
  await expect(currentPage).toHaveText("2");
  await expect
    .poll(() =>
      page.evaluate(() => window.__reviewerRoundHarness!.gitStatusLoads()),
    )
    .toBeGreaterThan(0);
  const originalReader = (await reader.elementHandle())!;
  await expect(git).toHaveCount(0);
  const originalShell = (await page
    .getByTestId("reviewer-project")
    .elementHandle())!;
  const scroll = await reader.evaluate((element) => element.scrollTop);
  const gitLoads = await page.evaluate(() =>
    window.__reviewerRoundHarness!.gitStatusLoads(),
  );
  const assertProject = async () => {
    expect(await originalShell.evaluate((element) => element.isConnected)).toBe(
      true,
    );
    expect(
      await originalReader.evaluate((element) => element.isConnected),
    ).toBe(true);
    await expect(git).toHaveCount(0);
    await expect(page.getByText("Welcome", { exact: true })).toHaveCount(0);
    await expect(currentPage).toHaveText("2");
    await expect(zoom).toHaveValue("125%");
    expect(await reader.evaluate((element) => element.scrollTop)).toBeCloseTo(
      scroll,
      0,
    );
    expect(
      await page.evaluate(() =>
        window.__reviewerRoundHarness!.gitStatusLoads(),
      ),
    ).toBe(gitLoads);
  };
  const selectRound = async (name: string) => {
    await button("Review rounds").click();
    await manager.getByRole("checkbox", { name, exact: true }).check();
    await button("Open").click();
  };

  await page.evaluate(() => {
    window.__reviewerRoundHarness!.failNextSwitch();
    window.__reviewerRoundHarness!.setSwitchDelay(600);
  });
  await selectRound("Earlier round");
  await button("Continue").click();
  await expect(
    page.getByText("Loading review…", { exact: true }).first(),
  ).toBeVisible();
  await expect(button("Running...")).toBeDisabled();
  await expect(page.getByText(/Fixture could not switch rounds/)).toBeVisible();
  await button("Close").click();
  await expect(stage("Summary")).toHaveAttribute("aria-current", "step");
  await assertProject();

  await page.evaluate(() => window.__reviewerRoundHarness!.setSwitchDelay(0));
  await selectRound("Earlier round");
  await button("Continue").click();
  await expect(stage("Free Discussion")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(freeDiscussionInput(page)).toHaveValue(
    "An earlier question about the evaluation.",
  );
  await assertProject();
  await page.screenshot({
    path: "../../output/worker-reports/524-b/round-switched.png",
  });

  const fileSwitcher = page.getByRole("combobox", { name: "Viewed file" });
  await fileSwitcher.click();
  await page.getByRole("option", { name: "Configure files" }).click();
  const files = page.getByRole("dialog", { name: "Files to Review" });
  await files.getByRole("combobox", { name: "Add file" }).click();
  await page.getByRole("option", { name: "supplement.pdf" }).click();
  await files.getByRole("button", { name: "Save", exact: true }).click();
  await expect(files).toBeHidden();
  await selectRound("Initial review");
  await button("Continue").click();
  await expect(stage("Summary")).toHaveAttribute("aria-current", "step");
  await fileSwitcher.click();
  await expect(
    page.getByRole("option", { name: /supplement.pdf/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await stage("Free Discussion").click();
  const question = "What is this round’s evaluation question?";
  await freeDiscussionInput(page).fill(question);
  await freeDiscussionInput(page).press("Enter");
  await expect(
    freeDiscussion(page).getByText(/method across several datasets/),
  ).toBeVisible();
  await stage("Summary").click();
  await button("New review round").click();
  await page
    .getByRole("dialog", { name: "New review round" })
    .getByLabel("Name")
    .fill("New round");
  await button("Create").click();
  await expect(
    page.getByRole("textbox", { name: "Review point" }),
  ).toBeVisible();
  await assertProject();
  await fileSwitcher.click();
  await expect(
    page.getByRole("option", { name: /supplement.pdf/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const chat = page.getByRole("button", { name: /^Chat 1\b/ });
  await expect(chat).toHaveCount(0);
  await stage("Free Discussion").click();
  await expect(freeDiscussionInput(page)).toHaveValue("");
  await expect(freeDiscussion(page).getByText(question)).toHaveCount(0);
  await selectRound("Initial review");
  await button("Continue").click();
  await chat.click();
  await expect(freeDiscussion(page).getByText(question)).toBeVisible();
  await expect(
    freeDiscussion(page).getByText(/method across several datasets/),
  ).toBeVisible();
});

test("an outgoing assistant reply and citation cannot change the new round", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const nav = page.getByRole("navigation", { name: "Review steps" });
  await nav
    .getByRole("button", { name: "Free Discussion", exact: true })
    .click();
  const composer = freeDiscussionInput(page);
  await composer.fill("Late outgoing question");
  await page.evaluate(() => window.__reviewerRoundHarness!.holdNextReply());
  await composer.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__reviewerRoundHarness!.isHoldingReply()),
    )
    .toBe(true);
  const oldRound = await page.evaluate(
    () => window.__reviewerHarness!.load().reviewId,
  );
  await page
    .getByRole("button", { name: "Review rounds", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "Earlier round" }).check();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(composer).toHaveValue(
    "An earlier question about the evaluation.",
  );
  await page.evaluate((reviewId) => {
    window.dispatchEvent(
      new CustomEvent("catalex:reviewer-reference", {
        detail: {
          reviewId,
          file: "paper.pdf",
          page: 1,
          quote: "Your abstract here.",
        },
      }),
    );
  }, oldRound);
  await expect
    .poll(() =>
      page.evaluate(() => window.__reviewerRoundHarness!.isHoldingReply()),
    )
    .toBe(false);
  await expect(composer).toHaveValue(
    "An earlier question about the evaluation.",
  );
  await expect(page.getByText(/method across several datasets/)).toHaveCount(0);
  await expect(page.locator("[data-pdf-reference-highlight]")).toHaveCount(0);
});

for (const theme of ["light", "dark"]) {
  test(`Free Discussion works before Summary in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = (name: string) =>
      nav.getByRole("button", { name, exact: true });
    const free = row("Free Discussion");
    const summary = row("Summary");
    const newChat = row("New chat");
    const firstChat = nav.getByRole("button", {
      name: /^Chat 1\b/,
    });
    const secondChat = nav.getByRole("button", {
      name: /^Chat 2\b/,
    });
    const shot = async (name: string) => {
      if (!process.env.CATALEX_519C_ARTIFACTS) return;
      await page.mouse.move(4, 4);
      await page.screenshot({
        path: `${process.env.CATALEX_519C_ARTIFACTS}/${theme}-${name}.png`,
        animations: "disabled",
      });
    };

    await expect(nav.getByRole("button").first()).toHaveText("Free Discussion");
    await expect(free).not.toHaveAttribute("aria-description");
    await expect(summary).toHaveAttribute("aria-current", "step");
    const disclosure = row("Toggle Free Discussion chats");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(disclosure.locator(".lucide-chevron-down")).toBeVisible();
    await free.focus();
    await page.keyboard.press("Tab");
    await expect(disclosure).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(firstChat).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(summary).toHaveAttribute("aria-current", "step");
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(disclosure.locator(".lucide-chevron-right")).toBeVisible();
    await expect(firstChat).toHaveCount(0);
    await expect(row("Strong Points")).toHaveAttribute(
      "aria-description",
      "Locked",
    );
    await expect(
      page.locator("canvas[data-pdf-rendered-scale]").first(),
    ).toBeVisible();
    await shot("review-list");

    await summary.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(newChat).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(disclosure).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(free).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(free).toHaveAttribute("aria-current", "step");
    const title = page.locator("[data-review-stage-title]");
    await expect(title).toHaveText("Free Discussion");
    await expect(
      title.locator("..").locator(".lucide-message-circle"),
    ).toBeVisible();
    const pane = freeDiscussion(page);
    const composer = freeDiscussionInput(page);
    await expect(composer).toBeEditable();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(newChat).toBeVisible();
    await expect(pane.getByRole("button", { name: "New chat" })).toHaveCount(0);
    await expect(pane.getByText("Check my draft", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      pane.locator(
        "[data-chat-drawer-mode], [data-review-stage-status], .cm-editor",
      ),
    ).toHaveCount(0);
    await shot("empty-panel");

    const question = "How did the authors evaluate their method?";
    await composer.fill(question);
    await composer.press("Enter");
    await expect(pane.getByText(question, { exact: true })).toBeVisible();
    await expect(
      pane.getByText(/method across several datasets/),
    ).toBeVisible();
    await expect(row("Full Review")).toHaveAttribute(
      "aria-description",
      "Locked",
    );
    await expect(row("Trace")).toHaveAttribute("aria-description", "Locked");
    await shot("exchange");

    await expect(firstChat).toHaveAttribute("aria-current", "true");
    const review = page.locator('[data-sidebar-section="review"]');
    await expect
      .poll(() =>
        review.evaluate((section) => {
          const bounds = section.getBoundingClientRect();
          const leading = section.querySelector(
            "nav [data-review-discussion-toggle] svg",
          )!;
          const inset = leading.getBoundingClientRect().left - bounds.left;
          const trailing = [
            section.querySelector('[aria-label="New review round"] svg'),
            section.querySelector('nav [aria-label="New chat"] svg'),
            section.querySelector(
              'nav [aria-current="true"] > span:last-child',
            ),
            ...section.querySelectorAll("nav .file-status-indicator svg"),
          ];
          return Math.max(
            ...trailing.map((edge) => {
              const box = edge?.getBoundingClientRect();
              return box?.width
                ? Math.abs(bounds.right - box.right - inset)
                : Number.POSITIVE_INFINITY;
            }),
          );
        }),
      )
      .toBeLessThanOrEqual(0.5);
    await summary.click();
    await expect(firstChat).not.toHaveAttribute("aria-current", "true");
    await disclosure.press("Enter");
    await expect(firstChat).toHaveCount(0);
    await disclosure.press("Space");
    await expect(firstChat).toBeVisible();
    await expect(summary).toHaveAttribute("aria-current", "step");
    await newChat.click();
    await expect(free).toHaveAttribute("aria-current", "step");
    await expect(secondChat).toHaveAttribute("aria-current", "true");
    await expect(pane.getByText(question, { exact: true })).toHaveCount(0);
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(firstChat).toHaveCount(0);
    await summary.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await free.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(secondChat).toHaveAttribute("aria-current", "true");
    await newChat.focus();
    await page.keyboard.press("Tab");
    await expect(firstChat).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(secondChat).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(summary).toBeFocused();
    await page.keyboard.press("Enter");
    await firstChat.click();
    await expect(firstChat).toHaveAttribute("aria-current", "true");
    await expect(pane.getByText(question, { exact: true })).toBeVisible();

    await summary.click();
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill("The paper evaluates a document analysis method.");
    await row("Trace").click();
    const trace = page.getByRole("article", { name: "Trace disclosure" });
    await expect(
      trace.getByText("Free Discussion: 2 chats · 1 exchange", { exact: true }),
    ).toBeVisible();
    await expect(
      trace.getByRole("region", { name: "By section" }),
    ).not.toContainText("Free Discussion");
    await trace
      .getByRole("button", { name: "1 exchange", exact: true })
      .click();
    await expect(trace.getByText(/^Free Discussion · Chat 1/)).toBeVisible();
    await shot("trace");

    await row("Full Review").click();
    await expect(row("Full Review")).toHaveAttribute(
      "aria-description",
      "Partial",
    );
    await expect(page.locator('[data-review-card="output"]')).not.toContainText(
      question,
    );
    await free.click();
    await expect(pane.getByText(question, { exact: true })).toBeVisible();
  });
}

for (const theme of ["light", "dark"]) {
  test(`manages review rounds in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const dialog = (name: string) => page.getByRole("dialog", { name });
    const shot = (name: string) =>
      page.screenshot({
        path: `../../output/worker-reports/488-b/${theme}-${name}.png`,
        animations: "disabled",
      });
    await expect(button("Review rounds")).toBeVisible();
    await expect(button("Review rounds").locator(".lucide-clock")).toHaveCount(
      1,
    );
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const renderedPage = page
      .locator("canvas[data-pdf-rendered-scale]")
      .first();
    await expect(renderedPage).toBeVisible();
    await page.evaluate(() => {
      const harness = window.__reviewerHarness!;
      const workflow = harness.load();
      const weakness = workflow.steps.find(({ id }) => id === "weakPoints")!
        .points[0];
      weakness.status = "keptOriginal";
      weakness.finalText = weakness.originalText;
      workflow.dimensions[0].step = 0.5;
      harness.replace(workflow);
    });
    await shot("header");
    await button("New review round").click();
    const create = dialog("New review round");
    const scales = create.getByRole("checkbox", { name: "Scales" });
    await expect(create.getByText("Carry over", { exact: true })).toBeVisible();
    await expect(create.getByRole("checkbox")).toHaveCount(1);
    await expect(scales).toBeChecked();
    await shot("new-round");
    await create.getByLabel("Name").fill("Carry over");
    await button("Create").click();
    await expect(create).toBeHidden();
    await expect(
      page
        .getByRole("textbox", { name: "Review point" })
        .locator(".cm-placeholder"),
    ).toBeVisible();
    await expect(stageStatus(page)).toHaveText("Not started");
    await expect(
      page
        .getByRole("navigation", { name: "Review steps" })
        .locator(".file-status-glyph"),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => window.__reviewerHarness!.load().dimensions[0].step,
      ),
    ).toBe(0.5);
    await button("Review rounds").click();
    const manager = dialog("Manage review rounds");
    await expect(manager.locator(".lucide-clock")).toHaveCount(1);
    await expect(manager.getByText(/5 of 6 done/)).toBeVisible();
    await manager.getByRole("checkbox", { name: "Initial review" }).check();
    await expect(renderedPage).toBeVisible();
    await button("Export").click();
    await expect(button("Export")).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(0, 0);
    await shot("manage");
    await button("Continue").click();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__reviewerHarness!.inspect().exports.at(-1)?.content,
        ),
      )
      .toContain("presents a method");
    await button("Close").click();

    await button("New review round").click();
    await create.getByLabel("Name").fill("Empty round");
    await scales.uncheck();
    await button("Create").click();
    await expect(create).toBeHidden();
    await expect(dialog("Files to Review")).toBeHidden();
    await expect(renderedPage).toBeVisible();
    await button("Review rounds").click();
    await manager.getByRole("checkbox", { name: "Initial review" }).check();
    await button("Open").click();
    await button("Continue").click();
    await expect(manager).toBeHidden();
    await expect(
      page.getByRole("textbox", { name: "Review point" }),
    ).toContainText("presents a method");
    await button("Review rounds").click();
    await manager.getByRole("checkbox", { name: "Carry over" }).check();
    await button("Rename").click();
    await manager.getByLabel("Name").fill("Second round");
    await button("Continue").click();
    await expect(
      manager.getByText("Second round", { exact: true }),
    ).toBeVisible();
    await manager.getByRole("checkbox", { name: "Empty round" }).check();
    await button("Delete").click();
    await button("Continue").click();
    await button("Delete rounds").click();
    await expect(manager.getByRole("checkbox")).toHaveCount(2);
    await expect(
      manager.getByText("Initial review", { exact: true }),
    ).toBeVisible();
  });
}

for (const mode of ["light", "dark", "reduced"] as const) {
  test(`Guided stage status reuses the sidebar bubble in ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      mode === "dark" ? "dark" : "light",
    );
    if (mode === "reduced")
      await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?debug=reviewer-workspace");
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const summary = nav.getByRole("button", { name: "Summary", exact: true });
    const input = page.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    await expect(summary).toHaveAccessibleDescription("Not started");
    await expect(nav.locator(".file-status-glyph")).toHaveCount(0);
    const indicator = summary.locator(".file-status-indicator");
    await expect(indicator.locator(".lucide-circle-dashed")).toBeVisible();
    if (mode === "reduced") {
      await input.fill("A draft in progress.");
      await expect(summary).toHaveAccessibleDescription("In progress");
      await expect(indicator.locator(".lucide-contrast")).toBeVisible();
      await expect(nav.locator(".file-status-glyph")).toHaveCount(0);
      expect(
        await indicator.evaluate(
          (element) => element.getAnimations({ subtree: true }).length,
        ),
      ).toBe(0);
      return;
    }

    const artifacts = process.env.CATALEX_481G_ARTIFACTS;
    const shot = async (frame: string) => {
      if (artifacts)
        await nav.screenshot({ path: `${artifacts}/${mode}-${frame}.png` });
    };
    await page.mouse.move(0, 0);
    await shot("01-before");
    await summary.evaluate((row) => {
      const phases = [
        { animation: "file-status-pop", name: "exit", time: 110 },
        { animation: "file-status-appear", name: "enter", time: 150 },
      ];
      const watch = new MutationObserver(() => {
        const phase = phases[0];
        const animations = row
          .querySelector(".file-status-indicator")
          ?.getAnimations({ subtree: true }) as CSSAnimation[] | undefined;
        if (
          !animations?.some(
            (animation) => animation.animationName === phase.animation,
          )
        )
          return;
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = phase.time;
        }
        row.setAttribute("data-capture-phase", phase.name);
        phases.shift();
        if (!phases.length) watch.disconnect();
      });
      watch.observe(row, {
        childList: true,
        subtree: true,
        attributeFilter: ["data-exiting"],
      });
    });
    const finishAnimations = () =>
      indicator.evaluate((element) => {
        for (const animation of element.getAnimations({ subtree: true }))
          animation.finish();
      });
    const before = (await indicator.boundingBox())!;
    await input.fill("A draft in progress.");
    await expect(summary).toHaveAttribute("data-capture-phase", "exit");
    await expect(indicator).toHaveAttribute("data-exiting", "true");
    await expect(indicator.locator(".file-status-glyph")).toHaveCSS(
      "animation-name",
      "file-status-pop",
    );
    expect(
      await indicator.evaluate(
        (element) => getComputedStyle(element, "::before").animationName,
      ),
    ).toBe("file-status-burst");
    await expect(indicator.locator(".lucide-circle-dashed")).toBeVisible();
    await shot("02-exit");
    await finishAnimations();
    await expect(summary).toHaveAttribute("data-capture-phase", "enter");
    await expect(indicator).toHaveAttribute("data-exiting", "false");
    await expect(indicator.locator(".file-status-glyph")).toHaveCSS(
      "animation-name",
      "file-status-appear",
    );
    await expect(indicator.locator(".lucide-contrast")).toBeVisible();
    expect(await indicator.boundingBox()).toEqual(before);
    await shot("03-enter");
    await finishAnimations();
  });
}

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

async function addReviewedPdf(page: Page, file: string) {
  await page.getByRole("combobox", { name: "Viewed file" }).click();
  await page.getByRole("option", { name: "Configure files" }).click();
  const dialog = page.getByRole("dialog", { name: "Files to Review" });
  await dialog.getByRole("combobox", { name: "Add file" }).click();
  await page.getByRole("option", { name: file, exact: true }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function viewReviewedPdf(page: Page, file: string) {
  const viewed = page.getByRole("combobox", { name: "Viewed file" });
  await viewed.click();
  await page.getByRole("option").filter({ hasText: file }).click();
  await expect(viewed).toContainText(file);
}

test("Guided and Freeform file arrows skip an unavailable PDF in both directions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace");
  const viewed = page.getByRole("combobox", { name: "Viewed file" });
  const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
  const next = page.getByRole("button", { name: "Next file", exact: true });
  const previous = page.getByRole("button", {
    name: "Previous file",
    exact: true,
  });
  await expect(viewed).toContainText("paper.pdf");
  await sidebar.getByRole("tab", { name: "Artisan" }).click();
  await expect(next).toHaveCount(0);
  await expect(previous).toHaveCount(0);
  await addReviewedPdf(page, "supplement.pdf");
  await addReviewedPdf(page, "proofs.pdf");
  await next.click();
  await expect(viewed).toContainText("supplement.pdf");
  await previous.click();
  await expect(viewed).toContainText("paper.pdf");
  for (const mode of ["Freeform", "Guided"] as const) {
    const tab = sidebar.getByRole("tab", { name: reviewerModeLabels[mode] });
    await tab.click();
    await expect(tab).toBeEnabled();
    await expect(
      sidebar.getByRole("button", { name: "Next file" }),
    ).toHaveCount(0);
    await page.evaluate(async () => {
      const path = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(path);
      useDocumentStore.setState(
        (state: ReturnType<typeof useDocumentStore.getState>) => ({
          files: state.files.filter(
            (file) => file.relativePath !== "supplement.pdf",
          ),
        }),
      );
    });
    if (mode === "Freeform") {
      await expect(
        sidebar.locator('[data-sidebar-file-id="supplement.pdf"]'),
      ).toHaveCount(0);
    }
    await next.click();
    await expect(viewed).toContainText("proofs.pdf");
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(viewed).toContainText("paper.pdf");
    await expect(previous).toBeDisabled();
  }
});

for (const theme of ["light", "dark"]) {
  test(`Guided header arrows follow saved files and Review stages in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));

    const bar = page.locator("[data-reviewer-layout-controls]");
    const button = (name: string) =>
      bar.getByRole("button", { name, exact: true });
    const previousFile = button("Previous file");
    const nextFile = button("Next file");
    const previousSection = button("Previous section");
    const nextSection = button("Next section");
    const viewed = bar.getByRole("combobox", { name: "Viewed file" });
    const title = bar.locator("[data-review-stage-title]");
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = (name: string) =>
      nav.getByRole("button", { name, exact: true });
    const shot = async (state: string) => {
      await page.mouse.move(5, 5);
      await bar.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/worker-reports/518-e/${theme}-${state}.png`,
            import.meta.url,
          ),
        ),
        animations: "disabled",
      });
    };

    await expect(viewed).toContainText("paper.pdf");
    await expect(previousFile).toHaveCount(0);
    await expect(nextFile).toHaveCount(0);
    await addReviewedPdf(page, "supplement.pdf");
    await addReviewedPdf(page, "proofs.pdf");
    await expect(previousFile).toBeDisabled();
    await expect(row("Strong Points")).toHaveAccessibleDescription("Locked");
    await expect(nextSection).toBeDisabled();
    await shot("disabled");
    for (const [arrow, file] of [
      [nextFile, "supplement.pdf"],
      [nextFile, "proofs.pdf"],
      [previousFile, "supplement.pdf"],
    ] as const) {
      await arrow.click();
      await expect(viewed).toContainText(file);
      if (file === "proofs.pdf") await expect(nextFile).toBeDisabled();
    }

    const stages = [
      "Free Discussion",
      "Summary",
      "Strong Points",
      "Weak Points",
      "Questions",
      "Feedback",
      "Other (Optional)",
      "Assessment",
      "Full Review",
      "Trace",
    ];
    await row("New chat").click();
    await expect(row("Free Discussion")).toHaveAttribute(
      "aria-current",
      "step",
    );
    await row("New chat").click();
    await expect(nav.getByRole("button", { name: /^Chat 2\b/ })).toBeVisible();
    await expect(previousSection).toBeDisabled();
    await nextSection.click();
    await expect(title).toHaveText("Summary");
    await page
      .getByRole("textbox", { name: "Review point", exact: true })
      .fill("The paper compares methods across four datasets.");
    await expect(nextSection).toBeEnabled();
    await shot("normal");
    const titleStart = (await title.boundingBox())!.x;
    for (const stage of stages.slice(2)) {
      await nextSection.click();
      await expect(title).toHaveText(stage);
      await expect(row(stage)).toHaveAttribute("aria-current", "step");
      expect((await title.boundingBox())!.x).toBeCloseTo(titleStart, 0);
    }
    await expect(nextSection).toBeDisabled();
    for (const stage of stages.slice(0, -1).reverse()) {
      await previousSection.click();
      await expect(title).toHaveText(stage);
    }
    await expect(previousSection).toBeDisabled();
    await expect(
      nav.getByRole("button", { name: /^Chat 2\b/ }),
    ).toHaveAttribute("aria-current", "true");

    const mode = (name: string) => page.getByRole("tab", { name, exact: true });
    await mode("Artisan").click();
    await expect(previousFile).toBeEnabled();
    await expect(nextFile).toBeEnabled();
    for (const arrow of [previousSection, nextSection])
      await expect(arrow).toHaveCount(0);
    await mode("Duet").click();
    await page.goto("/?debug=reviewer-workspace&many");
    await expect(nextFile).toBeEnabled();
    await viewed.click();
    await page
      .getByRole("option")
      .filter({ hasText: "extra_ablations_router" })
      .first()
      .click();
    await expect(viewed).toContainText("extra_ablations_router");
    await row("Strong Points").click();
    await expect(title).toHaveText("Strong Points");
    await page.setViewportSize({ width: 800, height: 660 });
    for (const arrow of [previousFile, nextFile, previousSection, nextSection])
      await expect(arrow).toBeInViewport({ ratio: 1 });
    for (const name of [viewed.getByText(/extra_ablations_router/), title]) {
      await expect
        .poll(() =>
          name.evaluate(
            (node) =>
              node.clientWidth > 12 && node.scrollWidth > node.clientWidth,
          ),
        )
        .toBe(true);
    }
    await shot("narrow");
  });
}

function worker518Image(theme: string, name: string) {
  return fileURLToPath(
    new URL(
      `../../../output/worker-reports/518-a/${theme}-${name}.png`,
      import.meta.url,
    ),
  );
}

test("Guided nano waits for a pause in a new draft", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const stages = page.getByRole("navigation", { name: "Review steps" });
  const stage = (name: string) =>
    stages.getByRole("button", { name, exact: true });
  const title = page.locator("[data-review-stage-title]");
  const editor = page.getByRole("textbox", { name: "Review point" });
  const nano = page.locator('[data-chat-drawer-mode="nano"]');
  const prompt = nano.getByRole("button", { name: "Check my draft" });
  const draft = "The appendix clarifies the evaluation.";

  await stage("Other (Optional)").click();
  await expect(title).toHaveText("Other (Optional)");
  await expect(editor).toBeEditable();
  await expect(nano).toHaveCount(0);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 100));

  await editor.fill("The appendix");
  await expect(nano).toHaveCount(0);
  await page.clock.runFor(400);
  await editor.fill(draft);
  await page.clock.runFor(400);
  await expect(nano).toHaveCount(0);
  await page.clock.runFor(400);
  await expect(nano).toBeVisible();
  await expect(nano).toHaveCSS("animation-name", "drawer-rise-reveal");
  await expect(prompt).toBeEnabled();
  const height = await nano.evaluate((element) => element.offsetHeight);

  await editor.fill("");
  await expect(nano).toHaveCSS("animation-name", "workspace-drawer-tv-off");
  // The card keeps its content while it squeezes, or the exit is invisible.
  expect(await nano.evaluate((element) => element.offsetHeight)).toBe(height);
  await expect(prompt).toBeVisible();
  await page.clock.runFor(220);
  await expect(nano).toHaveCount(0);

  await editor.fill(draft);
  await stage("Summary").click();
  await expect(title).toHaveText("Summary");
  await stage("Other (Optional)").click();
  await expect(title).toHaveText("Other (Optional)");
  await expect(editor).toHaveText(draft);
  await expect(nano).toBeVisible();
  await expect(nano).toHaveCSS("animation-name", "none");
  await expect(prompt).toBeEnabled();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await editor.fill("");
  await expect(nano).toHaveCount(0);
  await editor.fill(draft);
  await expect(nano).toHaveCount(0);
  await page.clock.runFor(800);
  await expect(nano).toBeVisible();
  await expect(nano).toHaveCSS("animation-name", "none");
});

test("Guided writing expansion fades the mounted nano and Half drawer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace");
  await expect(page.locator("html")).toHaveClass(/light/);
  await expect(
    page.getByTestId("pdf-scroll-container").locator("canvas").first(),
  ).toBeVisible();

  const editor = page.getByRole("textbox", { name: "Review point" });
  const overlay = page.locator("[data-chat-drawer-overlay]");
  const drawer = overlay.locator("[data-chat-drawer-panel]");
  const prompt = drawer.getByRole("button", { name: "Check my draft" });
  const artifacts = process.env.CATALEX_538A_ARTIFACTS;
  const shot = async (name: string) => {
    if (!artifacts) return;
    await page.mouse.move(4, 4);
    await page.screenshot({
      path: `${artifacts}/${name}.png`,
      animations: "disabled",
    });
  };
  const toggleWritingPanel = async (expanding: boolean) => {
    if (expanding)
      await page
        .getByRole("button", { name: "More Review view actions", exact: true })
        .click();
    const action = expanding
      ? page.getByRole("menuitem", { name: "Expand Review", exact: true })
      : page.getByRole("button", { name: "Restore Review", exact: true });
    const frames = await action.evaluate(
      (button, expanding) =>
        new Promise<{ opacity: number; fullSize: boolean }[]>((resolve) => {
          const overlay = document.querySelector("[data-chat-drawer-overlay]")!;
          const panel = overlay.closest("[data-workspace-panel-screen]")!;
          const frames: { opacity: number; fullSize: boolean }[] = [];
          const start = performance.now();
          (button as HTMLElement).click();
          const sample = () => {
            const opacity = Number(getComputedStyle(overlay).opacity);
            const floating = panel.hasAttribute(
              "data-expanded-workspace-panel",
            );
            const moving = panel.hasAttribute("data-panel-expansion-motion");
            const fullSize = floating && !moving;
            frames.push({ opacity, fullSize });
            if (expanding && fullSize && opacity > 0) {
              // Preserve the visible frame for a failure screenshot.
              for (const animation of overlay.getAnimations()) {
                const time = animation.currentTime;
                animation.pause();
                animation.currentTime = time;
              }
              resolve(frames);
            } else if (
              (expanding ? fullSize : !floating && !moving && opacity === 1) ||
              performance.now() - start >= 3000
            ) {
              resolve(frames);
            } else {
              requestAnimationFrame(sample);
            }
          };
          requestAnimationFrame(sample);
        }),
      expanding,
    );
    if (expanding) {
      const firstFullSize = frames.find(({ fullSize }) => fullSize);
      if (artifacts && firstFullSize && firstFullSize.opacity > 0)
        await page.screenshot({
          path: `${artifacts}/stuck-first-expanded-frame.png`,
        });
      expect(firstFullSize?.opacity).toBe(0);
    }
    expect(frames.some(({ opacity }) => opacity > 0 && opacity < 1)).toBe(true);
    await expect(overlay).toHaveCSS("opacity", expanding ? "0" : "1");
    await expect(overlay).toHaveJSProperty("inert", expanding);
    await expect(page.locator("[data-panel-expansion-motion]")).toHaveCount(0);
  };

  const point = "The paper evaluates its method across several datasets.";
  await editor.fill(point);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
  await expect(drawer).toHaveCSS("animation-name", "none");
  const originalPrompt = await prompt.elementHandle();
  await toggleWritingPanel(true);
  expect(await originalPrompt.evaluate((element) => element.isConnected)).toBe(
    true,
  );
  await toggleWritingPanel(false);
  await expect(editor).toHaveText(point);
  await expect(prompt).toBeEnabled();
  await editor.fill("");
  await expect(drawer).toHaveCount(0);

  await editor.fill(point);
  await prompt.click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(
    drawer.getByText("The point is clear.", { exact: false }),
  ).toBeVisible();
  const composer = drawer.locator("textarea[data-chat-composer-input]");
  const draft = "Could you say more about the evaluation?";
  await composer.fill(draft);
  const originalComposer = await composer.elementHandle();
  await expect
    .poll(() => drawer.evaluate((element) => element.getAnimations().length))
    .toBe(0);
  const height = await drawer.evaluate((element) => element.offsetHeight);
  await shot("01-before");
  await toggleWritingPanel(true);
  expect(
    await originalComposer.evaluate((element) => element.isConnected),
  ).toBe(true);
  await expect(composer).toHaveValue(draft);
  await shot("02-expanded");
  await toggleWritingPanel(false);
  expect(
    await originalComposer.evaluate((element) => element.isConnected),
  ).toBe(true);
  await expect(composer).toHaveValue(draft);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect
    .poll(() => drawer.evaluate((element) => element.offsetHeight))
    .toBe(height);
  await shot("03-restored");
});

test("Guided nano sends only the full draft and preserves selections for chat", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace");
  const editor = page.getByRole("textbox", { name: "Review point" });
  const nano = page.locator('[data-chat-drawer-mode="nano"]');
  const prompt = nano.getByRole("button", { name: "Check my draft" });
  await editor.fill("The paper assesses document analysis across datasets.");
  await expect(prompt).toBeEnabled();
  const nanoHeight = () => nano.evaluate((element) => element.offsetHeight);
  const height = await nanoHeight();
  const expectBareNano = async () => {
    await expect(nano.locator("[data-context-row-shell]")).toHaveCount(0);
    expect(await nanoHeight()).toBe(height);
  };

  await page.getByTestId("pdf-scroll-container").focus();
  await selectReviewerPdfExcerpt(page);
  await expectBareNano();
  const toolbar = page.locator("[data-selection-toolbar]");
  await expect(
    toolbar.getByRole("button", { name: "Comment", exact: true }),
  ).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: "Send to chat" }),
  ).toHaveCount(0);
  await selectReviewRange(editor, 0, "The paper".length);
  await expectBareNano();

  await prompt.click();
  await expect(
    page.getByRole("textbox", { name: "Review message" }),
  ).toBeEnabled();
  const exchange = await page.evaluate(() =>
    window
      .__reviewerHarness!.inspect()
      .workflow.events.findLast((event) => event.kind === "agentExchange"),
  );
  expect(exchange?.detail).toMatchObject({
    contexts: [{ kind: "reviewText", label: "@Summary", file: "summary" }],
  });
  const composer = page.locator("[data-chat-composer-surface]");
  await expect(
    composer.getByRole("button", { name: /^Show selection @Summary:/ }),
  ).toBeVisible();
  await expect(
    composer.getByRole("button", { name: /Show selection PDF.*paper\.pdf/ }),
  ).toHaveAttribute("data-selection-pinned", "false");
});

for (const theme of ["light", "dark"]) {
  test(`Guided nano hands off to Half and keeps Files in Freeform in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const drawer = page.locator("[data-chat-drawer-panel]");
    const chrome = drawer.locator("[data-drawer-chrome]");
    const model = drawer.getByRole("button", { name: "Model settings" });
    const prompt = drawer.getByRole("button", { name: "Check my draft" });
    const promptGroup = drawer.getByRole("group", {
      name: "Suggested prompts",
    });
    const promptSurface = () =>
      promptGroup.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          background: style.backgroundColor,
          border: style.borderTop,
          radius: style.borderRadius,
          height: style.height,
        };
      });
    const history = drawer.getByRole("button", { name: "Session history" });
    const newChat = drawer.getByRole("button", { name: "New chat" });
    const capture = (name: string) =>
      page.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/worker-reports/518-b/${theme}-${name}.png`,
            import.meta.url,
          ),
        ),
        animations: "disabled",
      });
    await expect(
      page.getByTestId("pdf-scroll-container").locator("canvas").first(),
    ).toBeVisible();
    await expect(drawer).toHaveCount(0);
    await capture("nano-empty");
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill(
        "The paper evaluates a document analysis method across several datasets.",
      );
    await expect(prompt).toHaveAttribute("data-variant", "ghost");
    await expect(promptGroup).not.toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(promptGroup).toHaveCSS("border-top-width", "1px");
    await expect(promptGroup).toHaveCSS("box-shadow", "none");
    const nanoSurface = await promptSurface();
    for (const [size, width, height] of [
      ["wide", 1440, 900],
      ["narrow", 800, 660],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
      await expect(history).toHaveCount(0);
      await expect(newChat).toHaveCount(0);
      await expect(model).toBeVisible();
      await expect(prompt).toBeEnabled();
      await expect(drawer.getByRole("button")).toHaveCount(2);
      await expect(drawer.locator("[data-prompt-divider]")).toHaveCount(0);
      await expect(prompt.locator("svg.lucide-message-circle")).toBeVisible();
      await expect(prompt.getByText("Check my draft")).toBeInViewport();
      if (size === "narrow")
        expect((await drawer.boundingBox())!.width).toBeLessThan(280);
      await capture(`nano-${size}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(chrome).toHaveCSS("opacity", "0");
    const nanoHeight = (await drawer.boundingBox())!.height;
    const motion = await drawer.evaluateHandle(async (panel) => {
      const row = panel.querySelector("[data-mini-chat-bar]")!;
      const header = panel.querySelector("[data-drawer-chrome]")!;
      const overlay = row.parentElement!.parentElement!;
      const firstTransition = new Promise<void>((resolve) =>
        header.addEventListener("transitionrun", () => resolve(), {
          once: true,
        }),
      );
      row
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Check my draft"]',
        )!
        .click();
      await firstTransition;
      const animations = [panel, header, overlay].flatMap((node) =>
        node.getAnimations(),
      );
      animations.forEach((animation) => animation.pause());
      return { animations, row };
    });
    const seek = (time: number) =>
      motion.evaluate(({ animations }, time) => {
        animations.forEach((animation) => {
          animation.currentTime = time;
        });
      }, time);
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    await expect(history).toBeVisible();
    await expect(newChat).toBeVisible();
    expect(await motion.evaluate(({ row }) => row.isConnected)).toBe(true);
    await seek(0);
    await expect(chrome).toHaveCSS("opacity", "0");
    expect((await drawer.boundingBox())!.height).toBeCloseTo(nanoHeight, 0);
    await seek(75);
    const opacity = Number(
      await chrome.evaluate((node) => getComputedStyle(node).opacity),
    );
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
    await motion.evaluate(({ animations }) =>
      animations.forEach((animation) => animation.finish()),
    );
    await expect(chrome).toHaveCSS("opacity", "1");

    await expect(
      drawer.getByText("The point is clear.", { exact: false }),
    ).toBeVisible();
    const openPrompts = drawer.getByRole("button", {
      name: "Show prompt cards",
    });
    if (await openPrompts.isVisible()) await openPrompts.click();
    const chatPrompts = drawer
      .locator("[data-prompt-scroll]")
      .getByRole("button");
    await expect(chatPrompts).toHaveCount(2);
    await expect(chatPrompts.nth(0)).toHaveAccessibleName("Check my draft");
    await expect(chatPrompts.nth(1)).toHaveAccessibleName("Suggest wording");
    await expect(chatPrompts.nth(0)).toContainText(
      "Checks your text against the paper.",
    );
    await expect(chatPrompts.nth(1)).toContainText(
      "Proposes wording that keeps your position and voice.",
    );
    await page.mouse.move(5, 5);
    await capture("chat-prompt-row");
    await selectDrawerSize(drawer, "Mini");
    const showPrompts = drawer.getByRole("button", { name: "Show prompts" });
    if (await showPrompts.isVisible()) await showPrompts.click();
    await expect(prompt).toBeVisible();
    expect(await promptSurface()).toEqual(nanoSurface);
    await expect(promptGroup).toHaveCSS("box-shadow", "none");

    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const files = sidebar.getByRole("button", { name: "Files", exact: true });
    const fileSection = sidebar.locator('[data-sidebar-section="files"]');
    const section = (name: string) =>
      sidebar.locator(`[data-sidebar-section="${name}"]`);
    const checkGuided = async () => {
      await expect(files).toHaveCount(0);
      await expect(fileSection).toHaveCSS("height", "0px");
      await expect(
        fileSection.getByRole("button", { name: "Refresh", exact: true }),
      ).toHaveCount(0);
      await expect(
        fileSection.getByRole("button", { name: "Add", exact: true }),
      ).toHaveCount(0);
      await expect(
        sidebar.getByRole("button", { name: "Outline" }),
      ).toBeVisible();
      await expect(
        sidebar.getByRole("button", { name: "Comments", exact: true }),
      ).toBeVisible();
      await expect
        .poll(async () => {
          const review = (await section("review").boundingBox())!;
          const outline = (await section("outline").boundingBox())!;
          return Math.round(outline.y - (review.y + review.height));
        })
        .toBe(0);
    };
    await checkGuided();
    await sidebar.screenshot({ path: worker518Image(theme, "guided-sidebar") });
    const mode = (name: string) =>
      sidebar.getByRole("tab", { name, exact: true });
    await mode("Artisan").click();
    await expect(files).toHaveAttribute("aria-expanded", "true");
    await files.click();
    await expect(files).toHaveAttribute("aria-expanded", "false");
    await mode("Duet").click();
    await checkGuided();
    await mode("Artisan").click();
    await expect(files).toHaveAttribute("aria-expanded", "false");
  });

  test(`Guided refreshes review files from the dialog in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace");
    const viewed = page.getByRole("combobox", { name: "Viewed file" });
    await expect(viewed).toContainText("paper.pdf");
    const filesystem = await page.evaluateHandle(() => {
      const { __TAURI_INTERNALS__: browser } = window as Window & {
        __TAURI_INTERNALS__: BrowserHarness;
      };
      const invoke = browser.invoke;
      const fixture = {
        reads: 0,
        finishRefresh: undefined as (() => void) | undefined,
      };
      browser.invoke = async (command, args, options) => {
        if (
          command !== "plugin:fs|read_dir" ||
          (args as { path: string }).path !== "/tmp/reviewer-workspace-harness"
        )
          return invoke(command, args, options);
        fixture.reads++;
        await new Promise<void>((resolve) => {
          fixture.finishRefresh = resolve;
        });
        return [
          "paper.pdf",
          "supplement.pdf",
          "proofs.pdf",
          "notes.md",
          "appendix.md",
          "late.pdf",
          "analysis.pdf",
          "revisions.pdf",
        ].map((name) => ({
          name,
          isFile: true,
          isDirectory: false,
          isSymlink: false,
        }));
      };
      return fixture;
    });
    const reads = () => filesystem.evaluate((fixture) => fixture.reads);
    await viewed.click();
    const list = page.getByRole("listbox");
    await list.getByRole("option", { name: "Configure files" }).click();
    const dialog = page.getByRole("dialog", { name: "Files to Review" });
    const title = dialog.getByRole("heading", { name: "Files to Review" });
    const header = dialog.locator('[data-slot="dialog-header"]');
    const footer = dialog.locator('[data-slot="dialog-footer"]');
    const refresh = footer.getByRole("button", {
      name: "Refresh",
      exact: true,
    });
    const cancel = footer.getByRole("button", { name: "Cancel" });
    const save = footer.getByRole("button", { name: "Save" });
    const add = dialog.getByRole("combobox", { name: "Add file" });
    const files = dialog.getByRole("list", { name: "Files to review" });
    const cards = files.getByRole("listitem");
    const addFile = async (name: string) => {
      await add.click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const capture = async (state: string) => {
      const { x, y, width, height } = (await dialog.boundingBox())!;
      const top = Math.max(0, y - 16);
      await page.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/worker-reports/518-c/${theme}-${state}.png`,
            import.meta.url,
          ),
        ),
        clip: {
          x: x - 16,
          y: top,
          width: width + 32,
          height: Math.min(height + 88, page.viewportSize()!.height - top),
        },
        animations: state === "refreshing" ? "allow" : "disabled",
      });
    };
    await expect(header.getByRole("button", { name: /refresh/i })).toHaveCount(
      0,
    );
    await expect(header.locator("svg.lucide-files")).toBeVisible();
    await expect(refresh).toBeEnabled();
    expect(await reads()).toBe(0);
    await addFile("supplement.pdf");
    await title.click();
    await expect(cards).toHaveCount(2);
    await expect(
      cards.first().getByText("Main", { exact: true }),
    ).toBeVisible();
    const surface = await cards.first().evaluate((node) => {
      const { borderRadius, borderTopColor, backgroundColor } =
        getComputedStyle(node);
      return { borderRadius, borderTopColor, backgroundColor };
    });
    await expect(add).toHaveCSS("border-radius", surface.borderRadius);
    await expect(add).toHaveCSS("border-top-color", surface.borderTopColor);
    await expect(add).toHaveCSS("background-color", surface.backgroundColor);
    const [first, second, picker, refreshBox, cancelBox, saveBox] =
      await Promise.all(
        [cards.first(), cards.last(), add, refresh, cancel, save].map(
          (control) => control.boundingBox(),
        ),
      );
    expect(
      [first, second, picker, cancelBox, saveBox].map((box) => box!.height),
    ).toEqual([36, 36, 36, 36, 36]);
    expect(refreshBox!.height).toBe(32);
    expect(second!.y - (first!.y + first!.height)).toBe(
      picker!.y - (second!.y + second!.height),
    );
    expect(refreshBox!.x + refreshBox!.width).toBeLessThan(cancelBox!.x);
    expect(refreshBox!.y + refreshBox!.height / 2).toBeCloseTo(
      saveBox!.y + saveBox!.height / 2,
      0,
    );
    await capture("two-files");
    await add.click();
    await expect(
      page.getByRole("option", { name: "proofs.pdf" }),
    ).toBeVisible();
    await capture("picker-open");
    await add.press("Escape");
    await expect(page.getByRole("listbox", { name: "Add file" })).toBeHidden();
    await refresh.focus();
    await expect(refresh).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(refresh).toBeDisabled();
    await expect(refresh.locator("svg")).toHaveCSS("animation-name", "spin");
    await expect.poll(reads).toBe(1);
    await capture("refreshing");
    await filesystem.evaluate((fixture) => fixture.finishRefresh?.());
    await expect(refresh).toBeEnabled();
    await expect(refresh.locator("svg")).toHaveCSS("animation-name", "none");
    await add.click();
    await expect(page.getByRole("option", { name: "late.pdf" })).toBeVisible();
    await page.getByRole("option", { name: "late.pdf" }).click();
    await addFile("analysis.pdf");
    await addFile("proofs.pdf");
    await expect(cards).toHaveCount(5);
    await page.setViewportSize({ width: 1440, height: 400 });
    const scroll = files.locator("..");
    await expect
      .poll(() =>
        scroll.evaluate((node) => node.scrollHeight - node.clientHeight),
      )
      .toBeGreaterThan(0);
    await scroll.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect
      .poll(() => scroll.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    await expect(add).toBeInViewport();
    await capture("five-files-scrolling");
    await page.setViewportSize({ width: 280, height: 400 });
    const [narrowRefresh, narrowCancel, narrowSave] = await Promise.all(
      [refresh, cancel, save].map((control) => control.boundingBox()),
    );
    expect(narrowRefresh!.y + narrowRefresh!.height).toBeLessThan(
      narrowCancel!.y,
    );
    expect(narrowCancel!.y).toBe(narrowSave!.y);
  });
}

test("Guided nano opens Half immediately with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?debug=reviewer-workspace");
  await page
    .getByRole("textbox", { name: "Review point" })
    .fill("A review summary.");
  const drawer = page.locator("[data-chat-drawer-panel]");
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
  await drawer.getByRole("button", { name: "Check my draft" }).click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(
    drawer.getByRole("button", { name: "Session history" }),
  ).toBeVisible();
  await expect(drawer.getByRole("button", { name: "New chat" })).toBeVisible();
  await expect(drawer.locator("[data-drawer-chrome]")).toHaveCSS(
    "opacity",
    "1",
  );
  expect(await drawer.evaluate((node) => node.getAnimations().length)).toBe(0);
  await expect(
    drawer.getByRole("button", { name: "Model settings" }),
  ).toHaveCount(1);
});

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

test("Guided shares Mini status, prompt visibility and the Half history fade", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = page.locator("[data-chat-drawer-panel]");
  const button = (name: string) =>
    drawer.getByRole("button", { name, exact: true });
  const stage = (name: string) =>
    page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name, exact: true });
  const summary = drawer.getByTestId("collapsed-chat-status");
  const icon = drawer.locator("[data-mini-status-icon]");
  const shelf = drawer.locator("[data-prompt-shelf]");
  const clearance = drawer.locator("[data-prompt-scroll-clearance]");
  const shot = (state: string) =>
    page.screenshot({
      path: fileURLToPath(
        new URL(
          `../../../output/worker-reports/517/${state}.png`,
          import.meta.url,
        ),
      ),
      animations: "disabled",
    });
  const reply = "This is a useful point to include in your review.";

  await expect(summary).toBeVisible();
  await expect(summary).toHaveText(reply);
  await expect(icon).toHaveAccessibleName(reply);
  await summary.hover();
  await expect(page.getByRole("tooltip")).toHaveText(reply);
  await page.mouse.move(5, 5);
  await shot("guided-mini-folded");
  await button("Show prompts").click();
  await expect(summary).toBeHidden();
  await shot("guided-mini-expanded");
  await stage("Strong Points").click();
  await expect(button("Show prompts")).toBeVisible();
  await stage("Summary").click();
  await expect(summary).toBeVisible();

  await selectDrawerSize(drawer, "Half");
  await expect(drawer.getByTestId("virtuoso-scroller")).toHaveCSS(
    "animation-name",
    "chat-history-reveal",
  );
  await expect(clearance).toBeVisible();
  await shot("guided-half");
  await button("Show prompt cards").click();
  await expect(clearance).toHaveCount(0);
  await button("Check my draft").click();
  await expect(shelf).toHaveAttribute("data-prompt-shelf", "folded");

  const input = drawer.getByRole("textbox", { name: "Review message" });
  await expect(input).toBeEnabled();
  await button("New chat").click();
  await expect(shelf).toHaveAttribute("data-prompt-shelf", "expanded");
  await input.fill("Please explain the evaluation.");
  await input.press("Enter");
  await expect(shelf).toHaveAttribute("data-prompt-shelf", "folded");
  await expect(input).toBeEnabled();

  await button("Show prompt cards").click();
  await button("All prompts").click();
  await page.getByRole("menuitemcheckbox", { name: "Pin prompt bar" }).click();
  await input.fill("What could the authors clarify?");
  await input.press("Enter");
  await expect(
    drawer.getByText("What could the authors clarify?", { exact: true }),
  ).toBeVisible();
  await expect(button("Unpin and collapse")).toBeVisible();
  await expect(clearance).toHaveCount(0);
  await page.reload();
  await expect(button("Unpin and collapse")).toBeVisible();
  await button("Unpin and collapse").click();
  await expect(shelf).toHaveAttribute("data-prompt-shelf", "folded");
});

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

async function selectReviewerPdfExcerpt(
  page: Page,
  passage = "Your abstract here.",
) {
  const excerpt = page
    .locator(".mupdf-text-layer text")
    .filter({ hasText: passage })
    .first();
  await expect(excerpt).toBeVisible();
  await excerpt.evaluate((element, passage) => {
    const node = element.firstChild!;
    const offset = node.textContent!.indexOf(passage);
    window
      .getSelection()!
      .setBaseAndExtent(node, offset, node, offset + passage.length);
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, passage);
  return excerpt;
}

const stageStatus = (page: Page) => page.locator("[data-review-stage-status]");

async function setStageStatus(page: Page, status: "In progress" | "Done") {
  await stageStatus(page).click();
  await page.getByRole("menuitemradio", { name: status, exact: true }).click();
  await expect(stageStatus(page)).toHaveText(status);
}

test("Guided stage status shows a focus ring only after keyboard dismissal", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page.getByRole("button", { name: "Summary", exact: true }).click();
  const badge = stageStatus(page);
  await expect(badge).toHaveText("Done");
  await setStageStatus(page, "In progress");
  await expect(badge).toBeFocused();
  await expect(badge).toHaveCSS("outline-style", "none");
  await expect(badge).toHaveCSS(
    "box-shadow",
    /^(?:none|rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, rgba\(0, 0, 0, 0\) 0px 0px 0px 0px)*)$/,
  );

  await badge.press("Enter");
  await expect(
    page.getByRole("menuitemradio", { name: "In progress" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitemradio", { name: "Done" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(badge).toHaveText("Done");
  await expect(badge).toBeFocused();
  await expect(badge).toHaveCSS("outline-style", "solid");

  await badge.press("Space");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(badge).toBeFocused();
  await expect(badge).toHaveCSS("outline-style", "solid");
});

test("Guided stages stay enabled during pending updates", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const nav = page.locator('nav[aria-label="Review steps"]');
  const row = (name: string) => nav.getByRole("button", { name, exact: true });
  const chip = stageStatus(page);
  await expect(row("Summary")).toHaveAttribute("aria-current", "step");
  await expect(chip).toHaveAttribute("aria-haspopup", "menu");

  let holdResponse: ((action: ReviewAction) => Promise<void>) | undefined;
  await page.exposeFunction("holdReviewResponse", (action: ReviewAction) =>
    holdResponse?.(action),
  );
  await page.evaluate(() => {
    const browser = window as Window & {
      __TAURI_INTERNALS__: BrowserHarness;
      holdReviewResponse: (action: ReviewAction) => Promise<void>;
    };
    const harness = browser.__TAURI_INTERNALS__;
    const invoke = harness.invoke;
    harness.invoke = async (command, args, options) => {
      const result = await invoke(command, args, options);
      if (command === "reviewer_workflow_update")
        await browser.holdReviewResponse(
          (args as { action: ReviewAction }).action,
        );
      return result;
    };
  });
  const hold = (type: ReviewAction["type"]) => {
    let received: ReviewAction | undefined;
    const { promise, resolve } = Promise.withResolvers<void>();
    holdResponse = async (action) => {
      if (action.type !== type || received) return;
      received = action;
      await promise;
    };
    return { received: () => received, release: resolve };
  };
  const rows = nav.locator("button[data-sidebar-row]");
  const appearances = () =>
    rows.evaluateAll((elements) =>
      elements.map((element) => {
        const { opacity, cursor } = getComputedStyle(element);
        return { opacity, cursor };
      }),
    );
  const enabledAppearance = await appearances();
  const expectEnabled = async () => {
    await expect(nav.locator("button[disabled]")).toHaveCount(0, {
      timeout: 1000,
    });
    expect(await appearances()).toEqual(enabledAppearance);
    await expect(chip).toHaveAttribute("aria-haspopup", "menu");
    for (const name of ["Review rounds", "New review round"])
      await expect(
        page.getByRole("button", { name, exact: true }),
      ).toBeEnabled();
  };

  const navigation = hold("view");
  await row("Strong Points").click();
  await expect.poll(navigation.received).toEqual({
    type: "view",
    step: "strongPoints",
  });
  await expectEnabled();
  await row("Questions").click();
  navigation.release();
  await expect(row("Strong Points")).toHaveAttribute("aria-current", "step");
  await expect(row("Questions")).not.toHaveAttribute("aria-current", "step");
  await row("Questions").click();
  await expect(row("Questions")).toHaveAttribute("aria-current", "step");
  await expect(chip).toHaveText("Done");

  for (const status of ["In progress", "Done"] as const) {
    const update = hold("setStageDone");
    await chip.click();
    await page
      .getByRole("menuitemradio", { name: status, exact: true })
      .click();
    await expect
      .poll(update.received)
      .toMatchObject({ done: status === "Done" });
    await expectEnabled();
    update.release();
    await expect(chip).toHaveText(status);
  }
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("Full Review omits empty Other Comments and includes the draft when written", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const nav = page.getByRole("navigation", { name: "Review steps" });
  const row = (name: string) => nav.getByRole("button", { name, exact: true });
  const fullReview = row("Full Review");
  const otherComments = row("Other (Optional)");
  const review = page.getByRole("textbox", { name: "Full Review output" });
  const heading = review.locator(".cm-line").filter({
    hasText: /^## Other Comments$/,
  });
  const marker = page.getByRole("button", {
    name: "Edit Other (Optional)",
    exact: true,
  });
  const exportReview = page.getByRole("button", { name: "Export Full Review" });

  await fullReview.click();
  await expect(review).toBeVisible();
  await expect(heading).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  await expect(exportReview).toBeEnabled();

  await otherComments.click();
  const comment = "Please include the hardware requirements for replication.";
  await page.getByRole("textbox", { name: "Review point" }).fill(comment);
  await fullReview.click();
  await expect(heading).toBeVisible();
  await expect(marker).toBeVisible();
  await expect(review).toContainText(comment);
});

for (const theme of ["light", "dark"]) {
  test(`Guided Full Review and Trace stay live in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (mode) => localStorage.setItem("theme", mode),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await page.waitForFunction(() => !!window.__reviewerHarness);
    await page.evaluate(() => {
      const harness = window.__reviewerHarness!;
      const workflow = harness.load();
      workflow.assessment.find(
        ({ dimensionId }) => dimensionId === "confidence",
      )!.value = null;
      workflow.steps.find(({ id }) => id === "questions")!.points = [];
      harness.replace(workflow);
    });
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = (name: string) =>
      nav.getByRole("button", { name, exact: true }).first();
    const reviewRow = row("Full Review");
    const traceRow = row("Trace");
    const review = page.getByRole("textbox", { name: "Full Review output" });
    const trace = page.getByRole("article", { name: "Trace disclosure" });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const output = page.locator('[data-review-card="output"]');
    const chip = stageStatus(page);
    const tooltip = page.getByRole("tooltip");
    const shots = process.env.CATALEX_481_ARTIFACTS;
    const shot = async (name: string) => {
      if (shots)
        await page.screenshot({
          path: `${shots}/${theme}-${name}.png`,
          animations: "disabled",
        });
    };
    const edited =
      "The evaluation should cover a broader set of document formats.";
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await expect(
      page.locator("canvas[data-pdf-rendered-scale]").first(),
    ).toBeVisible();
    await row("Full Review").click();
    await expect(review).toContainText("Confidence: Not scored");
    await expect(review).toContainText("The experimental scope is limited");
    await expect(review).not.toContainText(
      "The paper would benefit from an analysis of runtime and memory usage",
    );
    await expect(output.getByRole("status")).toHaveCount(0);
    await expect(button("Export Full Review")).toBeDisabled();
    await expect(chip).toHaveText("Partial");
    await expect(chip.locator(".lucide-contrast")).toHaveClass(
      /text-yellow-500/,
    );
    await expect(chip.locator(".lucide-circle-question-mark")).toBeVisible();
    await expect(chip).not.toHaveAttribute("aria-haspopup");
    await chip.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await shot("sidebar-partial");
    await chip.hover();
    await expect(tooltip).toHaveText(
      "Still empty: Questions, Confidence score.",
    );
    await shot("tooltip-partial");
    await page.mouse.move(0, 0);
    for (const record of [reviewRow, traceRow]) {
      await expect(record).toHaveCSS("padding-left", "8px");
      await expect(record).toHaveAccessibleDescription("Partial");
      await expect(record.locator(".lucide-contrast")).toHaveClass(
        /text-yellow-500/,
      );
      await expect(
        record.locator(".lucide-chevron-right, .lucide-chevron-down"),
      ).toHaveCount(0);
    }
    await expect(
      nav.getByRole("button", { name: /^(Expand|Collapse) / }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /generate/i })).toHaveCount(
      0,
    );
    await expect(output.locator("[data-editor-minimap]")).toHaveCount(0);
    await expect(review).toHaveAttribute("contenteditable", "false");
    await review.focus();
    await page.keyboard.type("READ ONLY");
    await expect(review).not.toContainText("READ ONLY");
    await output.locator(".cm-scroller").evaluate((scroller) => {
      scroller.scrollTop = 0;
    });
    await selectReviewRange(review, 0, "## Summary".length);
    const copied = await review.evaluate((element) => {
      const clipboardData = new DataTransfer();
      element.dispatchEvent(
        new ClipboardEvent("copy", { bubbles: true, clipboardData }),
      );
      return clipboardData.getData("text/plain");
    });
    expect(copied).toBe("## Summary");
    await selectReviewRange(review, 0, 0);
    await review.blur();
    await page.mouse.move(0, 0);
    await button("Export Full Review").locator("..").focus();
    await expect(tooltip).toHaveText(
      "Available when every section has content.",
    );

    await row("Weak Points").click();
    await button("Reject All").click();
    await page.getByRole("textbox", { name: "Review point" }).fill(edited);
    await setStageStatus(page, "Done");
    await reviewRow.click();
    await expect(review).toContainText(edited);
    await expect(chip).toHaveText("Partial");
    await row("Trace").click();
    await expect(
      trace.getByRole("region", { name: "Statement" }),
    ).toBeVisible();
    await expect(trace.getByRole("textbox")).toHaveCount(0);
    await expect(chip).toHaveText("Partial");
    await expect(output.getByRole("status")).toHaveCount(0);
    await expect(button("Export Trace")).toBeDisabled();

    await row("Questions").click();
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill("What is the baseline?");
    await traceRow.click();
    await chip.focus();
    await expect(tooltip).toHaveText("Still empty: Confidence score.");
    await row("Assessment").click();
    await page.getByRole("slider", { name: "Confidence score" }).press("End");
    await reviewRow.click();
    await expect(review).toContainText("Confidence: 5 / 5");
    await expect(review).toContainText("What is the baseline?");
    await expect(button("Export Full Review")).toBeEnabled();
    await expect(chip).toHaveText("Complete");
    await expect(chip.locator(".lucide-circle-check")).toHaveClass(
      /text-green-600/,
    );
    for (const record of [reviewRow, traceRow]) {
      await expect(record).toHaveAccessibleDescription("Complete");
      await expect(record.locator(".lucide-circle-check")).toBeVisible();
    }
    await page.mouse.move(0, 0);
    await shot("sidebar-complete");
    await chip.hover();
    await expect(tooltip).toHaveText("Every section has content.");
    await button("Export Full Review").click();
    await row("Trace").click();
    await expect(
      trace.getByText(
        "Set by the reviewer. The assistant is unavailable in Assessment.",
      ),
    ).toBeVisible();
    await expect(output.getByRole("status")).toHaveCount(0);
    await expect(button("Export Trace")).toBeEnabled();
    await expect(chip).toHaveText("Complete");
    await button("Export Trace").click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__reviewerHarness!.inspect().exports.map(({ kind }) => kind),
        ),
      )
      .toEqual(["review", "trace"]);
  });
}

for (const theme of ["light", "dark"]) {
  for (const appearance of ["classic", "modern"]) {
    test(`Guided Full Review section markers open their stages in ${appearance} ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(
        ({ appearance, theme }) => {
          localStorage.setItem("theme", theme);
          localStorage.setItem(
            "catalex-settings",
            JSON.stringify({
              state: { modeThemes: { duet: appearance, artisan: appearance } },
              version: 0,
            }),
          );
        },
        { appearance, theme },
      );
      await page.goto("/?debug=reviewer-workspace&demo=all");
      const html = page.locator("html");
      await expect(html).toHaveClass(new RegExp(theme));
      await expect(html).toHaveAttribute("data-ui-theme", appearance);

      const nav = page.getByRole("navigation", { name: "Review steps" });
      const row = (name: string) =>
        nav.getByRole("button", { name, exact: true }).first();
      const output = page.locator('[data-review-card="output"]');
      const gutter = output.locator(".cm-gutter-lint");
      const marker = (label: string) =>
        gutter.getByRole("button", { name: `Edit ${label}`, exact: true });
      const card = output.locator(".cm-tooltip-lint");
      const wording = "This page is read-only. Edit this section in its stage.";
      const sections = [
        ["Summary", "Summary"],
        ["Strong Points", "Strong Points"],
        ["Weak Points", "Weak Points"],
        ["Questions", "Questions for Authors"],
        ["Feedback", "Additional Feedback"],
        ["Assessment", "Assessment"],
      ];

      await row("Full Review").click();
      await expect(gutter.getByRole("button")).toHaveCount(sections.length);
      for (const [label, heading] of sections) {
        const button = marker(label);
        await expect(button).toHaveCount(1);
        const line = output.locator(".cm-line").filter({
          hasText: new RegExp(`^## ${heading}$`),
        });
        const [numberBox, markerBox, headingBox] = await Promise.all([
          output.locator(".cm-lineNumbers").boundingBox(),
          button.boundingBox(),
          line.boundingBox(),
        ]);
        expect(markerBox!.x).toBeGreaterThanOrEqual(
          numberBox!.x + numberBox!.width,
        );
        expect(markerBox!.x + markerBox!.width).toBeLessThanOrEqual(
          headingBox!.x,
        );
        const markerCenter = markerBox!.y + markerBox!.height / 2;
        expect(markerCenter).toBeGreaterThanOrEqual(headingBox!.y);
        expect(markerCenter).toBeLessThan(headingBox!.y + headingBox!.height);
      }

      await marker("Questions").hover();
      await expect(card.getByText("Questions", { exact: true })).toBeVisible();
      await expect(card.getByText(wording, { exact: true })).toBeVisible();
      await card.getByRole("button", { name: "Edit Questions" }).click();
      await expect(row("Questions")).toHaveAttribute("aria-current", "step");

      await row("Full Review").click();
      await marker("Feedback").click();
      await expect(row("Feedback")).toHaveAttribute("aria-current", "step");

      await row("Full Review").click();
      const summary = marker("Summary");
      await expect(summary).toHaveJSProperty("tabIndex", 0);
      await summary.focus();
      await expect(summary).toBeFocused();
      await expect(card.getByText(wording, { exact: true })).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(marker("Strong Points")).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(summary).toBeFocused();
      await summary.press("Enter");
      await expect(row("Summary")).toHaveAttribute("aria-current", "step");

      await row("Trace").click();
      await expect(
        page.getByRole("article", { name: "Trace disclosure" }),
      ).toBeVisible();
      await expect(gutter).toHaveCount(0);
    });
  }
}

for (const theme of ["light", "dark"]) {
  test(`Guided Trace disclosure evidence and Split in ${theme}`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await expect(
      page.locator("canvas[data-pdf-rendered-scale]").first(),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await page.evaluate(() => {
      const harness = window.__reviewerHarness!;
      const state = harness.load();
      const feedback = state.events.find(
        ({ step, kind }) => step === "feedback" && kind === "agentExchange",
      )!;
      feedback.step = "summary";
      feedback.pointId = state.steps.find(
        (step) => step.id === "summary",
      )!.points[0].id;
      (feedback.detail as { task: string }).task =
        "Check my summary against the paper.";
      harness.replace(state);
    });
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = nav.getByRole("button", { name: "Trace", exact: true });
    const fullReviewRow = nav.getByRole("button", {
      name: "Full Review",
      exact: true,
    });
    const output = page.locator('[data-review-card="output"]');
    const header = output.locator("[data-workspace-panel-header]");
    const exportAction = (kind: string) =>
      header.getByRole("button", { name: `Export ${kind}`, exact: true });
    const exportOffset = (button: Locator) =>
      button.evaluate(
        (element) =>
          element.getBoundingClientRect().left -
          element
            .closest("[data-workspace-panel-header]")!
            .getBoundingClientRect().left,
      );
    const checkExport = async (kind: string, compact: boolean) => {
      const button = exportAction(kind);
      await expect(button).toBeVisible();
      const label = button.getByText("Export", { exact: true });
      if (compact) await expect(label).toBeHidden();
      else await expect(label).toBeVisible();
      const pdf = page
        .locator("[data-pdf-toolbar]")
        .getByRole("button", { name: "Export PDF", exact: true });
      expect(await exportOffset(button)).toBeCloseTo(
        await exportOffset(pdf),
        0,
      );
    };
    await nav.getByRole("button", { name: "Assessment", exact: true }).click();
    const justification = page.getByRole("button", {
      name: "A promising contribution with room for a broader evaluation.",
      exact: true,
    });
    const noteStyle = (note: Locator) =>
      note.evaluate(async (element) => {
        await Promise.allSettled(
          element.getAnimations().map((animation) => animation.finished),
        );
        const {
          backgroundColor,
          borderRadius,
          borderWidth,
          fontSize,
          lineHeight,
          padding,
        } = getComputedStyle(element);
        return {
          backgroundColor,
          borderRadius,
          borderWidth,
          fontSize,
          lineHeight,
          padding,
        };
      });
    const assessmentStyle = await noteStyle(justification);
    await row.click();
    const trace = page.getByRole("article", { name: "Trace disclosure" });
    const artifactDirectory = process.env.CATALEX_481F_ARTIFACTS;
    const shot = async (name: string) => {
      if (artifactDirectory)
        await page.screenshot({
          path: `${artifactDirectory}/${theme}-${name}.png`,
          animations: "disabled",
        });
    };
    const statement = trace.getByText(/^I wrote the first draft/);
    const statementSection = trace.getByRole("region", { name: "Statement" });
    await expect(
      statementSection.getByRole("heading", { name: "Statement", level: 2 }),
    ).toBeVisible();
    const statementBlock = statement.locator("..");
    await expect(statementBlock).toHaveCSS("user-select", "text");
    expect(await noteStyle(statementBlock)).toEqual(assessmentStyle);
    await expect(statement).toContainText(
      "I consulted an AI assistant (Claude Sonnet 4.5) 6 times.",
    );
    await expect(statement).toContainText(
      "I accepted 2 of 4 recorded wording suggestions.",
    );
    const headline = trace.getByRole("button", { name: "7%", exact: true });
    await expect(headline).toBeVisible();
    await expect(headline).toHaveCSS("font-size", "48px");
    await expect(
      trace.getByText("from accepted suggestions", { exact: true }),
    ).toBeVisible();
    await expect(
      trace.getByText("7 of 104 words still in the review", { exact: true }),
    ).toBeVisible();
    const share = 7;
    const wording =
      "7 of 104 words in the current text come from accepted suggestions (about 7%).";
    await expect(statement).toContainText(wording);
    const strip = trace.getByRole("img", {
      name: `${share} of 100 squares from accepted suggestions`,
    });
    await expect(strip.locator("[data-credited]")).toHaveCount(100);
    expect(
      await strip
        .locator("[data-credited]")
        .evaluateAll((squares) =>
          squares.map(
            (square) => square.getAttribute("data-credited") === "true",
          ),
        ),
    ).toEqual(Array.from({ length: 100 }, (_, index) => index < share));
    for (const [label, ...values] of [
      ["Sections drafted by the reviewer", "5 of 5"],
      ["Consultations", "6", "Claude Sonnet 4.5"],
      ["Suggestions accepted", "2 of 4"],
    ]) {
      await expect(
        trace.getByText(label, { exact: true }).locator("..").locator("dd"),
      ).toHaveText(values);
    }
    const facts = trace.locator("dl");
    const columns = () =>
      facts.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(" ").length,
      );
    expect(await columns()).toBe(3);
    await expect(facts.locator("div").nth(1)).toHaveCSS(
      "border-left-width",
      "1px",
    );
    const bySection = trace.getByRole("region", { name: "By section" });
    await expect(
      bySection.getByRole("heading", { name: "By section", level: 2 }),
    ).toBeVisible();
    const sections = bySection.getByRole("listitem");
    await expect(sections).toHaveCount(5);
    const sectionButton = (name: string) =>
      bySection.getByRole("button", { name: new RegExp(`^${name}\\b`) });
    const sectionContent = (button: Locator) => button.locator("..");
    const triggers = bySection.getByRole("list").getByRole("button");
    const visibleCounts = triggers.locator("span[role=img] + span");
    await expect(
      triggers.and(bySection.locator('[aria-expanded="false"]')),
    ).toHaveCount(5);
    await expect(visibleCounts).toHaveText([
      "7 of 31 words",
      "0 of 19 words",
      "0 of 22 words",
      "0 of 18 words",
      "0 of 14 words",
    ]);
    await expect(bySection.locator('[data-slot="badge"]')).toHaveCount(0);
    const recordSection = trace.getByRole("region", { name: "Full record" });
    await expect(
      recordSection.getByRole("heading", { name: "Full record", level: 2 }),
    ).toBeVisible();
    const fullRecord = recordSection.getByRole("button", {
      name: "6 exchanges",
      exact: true,
    });
    const recordCard = fullRecord.locator("..");
    const recordChevron = fullRecord.locator(".lucide-chevron-right");
    await expect(fullRecord).toHaveAttribute("aria-expanded", "false");
    await expect(fullRecord.locator("svg:first-child")).toHaveCount(1);
    expect(await noteStyle(recordCard)).toEqual(
      await noteStyle(statementBlock),
    );
    await page.mouse.move(0, 0);
    await checkExport("Trace", false);
    const copyButton = statementSection.getByRole("button", {
      name: "Copy statement",
      exact: true,
    });
    await expect(
      header.getByRole("button", { name: "Copy statement" }),
    ).toHaveCount(0);
    await expect(
      statementSection
        .getByRole("heading", { name: "Statement" })
        .locator("+ button"),
    ).toHaveAttribute("aria-label", "Copy statement");
    const expandAll = bySection.getByRole("button", {
      name: "Expand all",
      exact: true,
    });
    const collapseAll = bySection.getByRole("button", {
      name: "Collapse all",
      exact: true,
    });
    await expect(expandAll).toBeVisible();
    await shot("page-top");
    await expandAll.click();
    await expect(collapseAll).toBeVisible();
    await expect(
      triggers.and(bySection.locator('[aria-expanded="true"]')),
    ).toHaveCount(5);
    await collapseAll.click();
    await expect(expandAll).toBeVisible();
    await expect(
      triggers.and(bySection.locator('[aria-expanded="false"]')),
    ).toHaveCount(5);
    await headline.focus();
    await expect(page.getByRole("tooltip")).toContainText(
      "Counts words added by accepted suggestions that are still in the text.",
    );
    await headline.blur();
    const summaryButton = sectionButton("Summary");
    const evidence = sectionContent(summaryButton);
    const checkChevronAlignment = async () => {
      const inset = await summaryButton.evaluate((button) => {
        const list = button.closest("ul")!.getBoundingClientRect();
        const name = button.firstElementChild!.getBoundingClientRect();
        const svg = button.querySelector("svg")!;
        const icon = svg.getBoundingClientRect();
        const path = svg.querySelector("path")!;
        const halfStroke =
          (parseFloat(getComputedStyle(path).strokeWidth) * icon.width) /
          svg.viewBox.baseVal.width /
          2;
        return {
          left: name.left - list.left,
          paintedRight:
            list.right - path.getBoundingClientRect().right - halfStroke,
        };
      });
      expect(Math.abs(inset.left - inset.paintedRight)).toBeLessThan(1);
    };
    await checkChevronAlignment();
    const centers = (button: Locator) =>
      button.evaluate((element) => {
        const track = element.querySelector("[role=img]")!;
        return [
          element.firstElementChild!,
          track,
          track.nextElementSibling!,
          element.querySelector("svg")!,
        ].map((child) => {
          const rect = child.getBoundingClientRect();
          return rect.top + rect.height / 2;
        });
      });
    const aligned = await centers(summaryButton);
    expect(Math.max(...aligned) - Math.min(...aligned)).toBeLessThan(1);
    await expect(visibleCounts.first().locator("strong")).toHaveText("7");
    const tracks = bySection.getByRole("img");
    await expect(tracks).toHaveCount(5);
    const getTrackMetrics = () =>
      tracks.evaluateAll((elements) =>
        elements.map((track) => {
          const rect = track.getBoundingClientRect();
          const count = track.nextElementSibling!.getBoundingClientRect();
          const chevron = track
            .closest("button")!
            .querySelector("svg")!
            .getBoundingClientRect();
          return {
            left: rect.left,
            width: rect.width,
            fill: track.firstElementChild?.getBoundingClientRect().width ?? 0,
            countGap: count.left - rect.right,
            countEnd: count.right,
            chevronLeft: chevron.left,
          };
        }),
      );
    const checkTrackLengths = async () => {
      const [summaryTrack, ...neutralTracks] = await getTrackMetrics();
      expect(summaryTrack.fill / summaryTrack.width).toBeCloseTo(7 / 31, 3);
      for (const track of [summaryTrack, ...neutralTracks]) {
        expect(track.countGap).toBeCloseTo(6, 0);
        expect(track.chevronLeft).toBeCloseTo(summaryTrack.chevronLeft, 1);
        expect(track.countEnd).toBeLessThan(track.chevronLeft);
      }
      for (const [index, words] of [19, 22, 18, 14].entries()) {
        const track = neutralTracks[index];
        expect(track.left).toBeCloseTo(summaryTrack.left, 1);
        expect(track.width / summaryTrack.width).toBeCloseTo(words / 31, 3);
        expect(track.fill).toBe(0);
      }
    };
    await checkTrackLengths();
    const summaryTrack = summaryButton.getByRole("img", {
      name: "7 of 31 words from accepted suggestions",
    });
    await expect(summaryTrack).toBeVisible();
    const accentToken =
      theme === "dark" ? "--color-violet-400" : "--color-violet-600";
    const accent = await trace.evaluate((element, token) => {
      const sample = document.createElement("span");
      sample.style.color = `var(${token})`;
      element.append(sample);
      const color = getComputedStyle(sample).color;
      sample.remove();
      return color;
    }, accentToken);
    await expect(summaryTrack.locator("span")).toHaveCSS(
      "background-color",
      accent,
    );
    await expect(strip.locator('[data-credited="true"]').first()).toHaveCSS(
      "background-color",
      accent,
    );
    await expect(
      trace.getByText("From the assistant", { exact: true }).locator("span"),
    ).toHaveCSS("background-color", accent);
    const summaryChevron = summaryButton.locator(".lucide-chevron-right");
    await expect(summaryChevron).toHaveCSS("rotate", "none");
    await expect(
      evidence.getByText("Suggest wording · accepted", { exact: true }),
    ).toBeHidden();
    await summaryButton.press("Enter");
    await expect(summaryButton).toBeFocused();
    await expect(summaryButton).toHaveCSS("outline-style", "solid");
    await expect(summaryButton).toHaveAttribute("aria-expanded", "true");
    await expect(summaryChevron).toHaveCSS("rotate", "90deg");
    await expect(expandAll).toBeVisible();
    await expect(
      evidence.getByText("Check my draft", { exact: true }),
    ).toBeVisible();
    await expect(
      evidence.getByText("Suggest wording · accepted", { exact: true }),
    ).toHaveClass(/bg-violet-500\/15/);
    await expect(evidence.locator("mark").first()).toHaveClass(
      /bg-violet-500\/15/,
    );
    const summaryPair = evidence.locator("[data-trace-pair]");
    await expect(summaryPair).toHaveCount(1);
    await expect(summaryPair.getByText("Reviewer's wording")).toBeVisible();
    await expect(
      summaryPair.getByText("Accepted wording", { exact: true }),
    ).toBeVisible();
    await expect(summaryPair.locator("blockquote").first()).toHaveCSS(
      "border-right-width",
      "1px",
    );
    await expect(evidence).toContainText("ablation study");
    await summaryButton.press("Space");
    await expect(summaryButton).toHaveAttribute("aria-expanded", "false");
    await expect(summaryChevron).toHaveCSS("rotate", "none");
    await expect(evidence.getByText("Reviewer's wording")).toBeHidden();
    await copyButton.click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(await statement.textContent());
    const strongButton = sectionButton("Strong Points");
    const declined = sectionContent(strongButton);
    const rewrittenChip = declined.getByText(
      "Suggest wording · accepted, later rewritten",
      { exact: true },
    );
    await expect(rewrittenChip).toBeHidden();
    await strongButton.click();
    await expect(strongButton).toHaveAttribute("aria-expanded", "true");
    await expect(rewrittenChip).toBeVisible();
    await expect(rewrittenChip).not.toHaveClass(/bg-violet-/);
    const strongPairs = declined.locator("[data-trace-pair]");
    await expect(strongPairs).toHaveCount(2);
    await expect(
      strongPairs.first().getByText("Reviewer's wording"),
    ).toBeVisible();
    await expect(
      strongPairs.first().getByText("Accepted wording no longer in the text", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(declined).toContainText("helpful contrasts");
    await expect(strongPairs.last().getByText("Reviewer kept")).toBeVisible();
    await expect(
      strongPairs.last().getByText("Assistant offered"),
    ).toBeVisible();
    await expect(declined).toContainText("particularly accessible");
    const feedbackButton = sectionButton("Feedback");
    if (theme === "dark") {
      await feedbackButton.click();
      await bySection
        .getByRole("heading")
        .evaluate((element) => element.scrollIntoView({ block: "start" }));
    } else {
      await strongButton.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
    }
    await fullRecord.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await shot("row-open");
    if (theme === "dark") await feedbackButton.click();
    await strongButton.click();
    for (const [section, label] of [
      ["Weak Points", "Suggest wording · pending"],
      ["Questions", "Typed question"],
      ["Feedback", "No assistant use"],
    ]) {
      const button = sectionButton(section);
      const chip = sectionContent(button).getByText(label, { exact: true });
      await expect(chip).toBeHidden();
      await button.click();
      await expect(chip).toBeVisible();
      if (section === "Feedback") {
        await expect(chip).toHaveAttribute("data-slot", "badge");
        await expect(chip).toHaveClass(/text-muted-foreground/);
        await expect(chip).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(chip).toHaveCSS("border-top-width", "1px");
      }
      await button.click();
    }
    await fullRecord.press("Enter");
    await expect(fullRecord).toBeFocused();
    await expect(fullRecord).toHaveCSS("outline-style", "solid");
    await expect(fullRecord).toHaveAttribute("aria-expanded", "true");
    await expect(recordChevron).toHaveCSS("rotate", "90deg");
    await expect(
      recordCard.getByText("Your abstract here.", { exact: false }),
    ).toBeVisible();
    if (theme === "dark") {
      await recordSection
        .getByRole("heading")
        .evaluate((element) => element.scrollIntoView({ block: "start" }));
      await page.mouse.move(0, 0);
      await shot("full-record-open");
    }
    await fullRecord.press("Space");
    await expect(fullRecord).toHaveAttribute("aria-expanded", "false");
    await page
      .getByRole("button", { name: "Export Trace", exact: true })
      .click();
    const markdown = await page.evaluate(
      () => window.__reviewerHarness!.inspect().exports.at(-1)?.content,
    );
    expect(markdown).toContain((await statement.textContent())!);
    expect(markdown).toContain(
      "# Trace\n\n**7 of 104 words** from accepted suggestions, still in the review.",
    );
    expect(markdown).toContain("- From accepted suggestions: 7 of 31 words");
    expect(markdown).toContain("### Suggest wording · accepted\n");
    expect(markdown).toContain("### Suggest wording · declined");
    expect(markdown).toContain(
      "### Suggest wording · accepted, later rewritten",
    );
    expect(markdown).toContain("Accepted wording no longer in the text");
    expect(markdown).toContain("### Suggest wording · pending");
    expect(markdown).not.toContain("Find gaps");
    expect(markdown?.match(/^## .+$/gm)).toEqual([
      "## Statement",
      "## Summary",
      "## Strong Points",
      "## Weak Points",
      "## Questions",
      "## Feedback",
      "## Scores",
      "## Full record",
    ]);
    const viewMode = page.getByRole("tablist", { name: "Workspace view mode" });
    await page.setViewportSize({ width: 1920, height: 1050 });
    await viewMode.getByRole("tab", { name: "Review", exact: true }).click();
    const content = trace.locator(":scope > div");
    await expect(content).toHaveCSS("width", "980px");
    await checkChevronAlignment();
    await expect
      .poll(async () => (await header.boundingBox())!.width)
      .toBeGreaterThan(1450);
    const { left, right } = await content.evaluate((element) => {
      const content = element.getBoundingClientRect();
      const viewport = element.parentElement!;
      const offset = viewport.getBoundingClientRect().left;
      return {
        left: content.left - offset,
        right: offset + viewport.clientWidth - content.right,
      };
    });
    expect(left).toBeCloseTo(right, 0);
    await trace.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.mouse.move(0, 0);
    await shot("wide");
    await viewMode.getByRole("tab", { name: "Split", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });

    const checkFullReview = async (compact: boolean) => {
      await fullReviewRow.click();
      await checkExport("Full Review", compact);
      await expect(
        header.getByRole("button", {
          name: /Heading style|Formatting options|Bold/,
        }),
      ).toHaveCount(0);
      const review = output.getByRole("textbox", {
        name: "Full Review output",
      });
      const counts = header.getByTestId("markdown-editor-statistics");
      const paneMenu = header.locator("[data-panel-expand-control]");
      await expect(paneMenu).toBeVisible();
      await expect(counts).toHaveAttribute(
        "aria-label",
        /^\d+ words, \d+ characters$/,
      );
      await selectReviewRange(review, 0, "## Summary".length);
      await expect(counts).toHaveAttribute(
        "aria-label",
        /of .* characters selected/,
      );
      if ((await counts.getAttribute("aria-hidden")) === "true") {
        await paneMenu.click();
        await expect(
          page.locator("[data-editor-statistics-menu]"),
        ).toContainText(/\d+\/\d+/);
      } else await expect(counts).toBeVisible();
      if (!compact)
        await expect(
          header.getByRole("button", { name: "Find", exact: true }),
        ).toBeVisible();
      await page.mouse.move(0, 0);
      if (await page.locator("[data-editor-statistics-menu]").isVisible())
        await page.keyboard.press("Escape");
    };
    await checkFullReview(false);
    await row.click();
    await trace.evaluate((element) => {
      element.scrollTop = 0;
    });
    const handle = page.getByRole("separator", {
      name: "Resize review writing pane",
    });
    const bounds = (await handle.boundingBox())!;
    await page.mouse.move(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(1320, bounds.y + bounds.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(async () => (await trace.boundingBox())?.width ?? 999)
      .toBeLessThan(300);
    expect(
      await trace.evaluate((element) => element.scrollWidth),
    ).toBeLessThanOrEqual(
      await trace.evaluate((element) => element.clientWidth + 1),
    );
    await expect.poll(columns).toBe(2);
    await checkChevronAlignment();
    const [nameCenter, trackCenter, countCenter, chevronCenter] =
      await centers(summaryButton);
    expect(trackCenter).toBeGreaterThan(nameCenter + 4);
    expect(trackCenter).toBeCloseTo(countCenter, 0);
    expect(nameCenter).toBeCloseTo(chevronCenter, 0);
    await checkTrackLengths();
    await expect(
      page.getByRole("button", { name: "Export Trace", exact: true }),
    ).toBeInViewport();
    await page.mouse.move(0, 0);
    await checkExport("Trace", true);
    await expect(headline).toBeVisible();
    await shot("narrow");
    await summaryButton.click();
    await expect(summaryPair).toHaveCount(1);
    await expect(summaryPair.locator("blockquote").first()).toHaveCSS(
      "border-bottom-width",
      "1px",
    );
    await expect(summaryPair.locator("blockquote").first()).toHaveCSS(
      "border-right-width",
      "0px",
    );
    await summaryButton.click();
    await checkFullReview(true);
    await handle.dblclick();

    await page.evaluate(() => {
      const harness = window.__reviewerHarness!;
      const workflow = harness.load();
      const feedback = workflow.steps.find(({ id }) => id === "feedback")!
        .points[0];
      feedback.finalText += " extra".repeat(5000);
      harness.replace(workflow);
    });
    await row.click();
    await expect(tracks.last()).toHaveAccessibleName(
      "0 of 5014 words from accepted suggestions",
    );
    expect((await summaryTrack.boundingBox())!.width).toBeLessThan(3);
    await expect(summaryTrack.locator("span")).toHaveCSS("width", "3px");

    await page.goto("/?debug=reviewer-workspace");
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill("The review draft is in progress.");
    await row.click();
    await expect(statement).toContainText(
      "I had no recorded assistant consultations",
    );
    await expect(
      trace.getByRole("button", { name: "0%", exact: true }),
    ).toBeVisible();
    await expect(
      trace.getByText("0 of 6 words still in the review"),
    ).toBeVisible();
    await expect(
      recordSection.getByText("No exchanges recorded", { exact: true }),
    ).toBeVisible();
    await expect(recordSection.getByRole("button")).toHaveCount(0);
    await summaryButton.click();
    await expect(
      sectionContent(summaryButton).getByText("No assistant use", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(visibleCounts.filter({ hasText: /^0 words$/ })).toHaveCount(4);
    await expect(tracks.last()).toHaveAccessibleName(
      "0 of 0 words from accepted suggestions",
    );
    await expect(tracks.last()).toHaveCSS("position", "absolute");
    await expect(
      trace
        .getByRole("img", {
          name: "0 of 100 squares from accepted suggestions",
        })
        .locator('[data-credited="true"]'),
    ).toHaveCount(0);
    await expect(exportAction("Trace")).toBeDisabled();
    await page.mouse.move(0, 0);
    await shot("empty");
    await exportAction("Trace").locator("..").focus();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Available when every section has content.",
    );
    await exportAction("Trace").locator("..").blur();
    await expect(page.locator("[data-tooltip-exit]")).toHaveCount(0);
  });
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
    await drawer.getByRole("button", { name: "Check my draft" }).click();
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
    await expect(stageStatus(page)).toHaveText("In progress");
    expect(await stageStatus(page).getAttribute("aria-haspopup")).toBe("menu");
    await expect.poll(lastExchange).toMatchObject({
      detail: {
        task: "Check my summary against the paper.",
        contexts: [{ kind: "reviewText", label: "@Summary", file: "summary" }],
      },
    });
    await expect(
      composer.getByRole("button", { name: "Show file @Summary" }),
    ).toHaveCount(0);
    await captureGuidedContext(page, theme, "stage-text");
    await setStageStatus(page, "Done");
    await page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name: "Weak Points", exact: true })
      .click();

    const firstTwoLines = "Small sample.\nLimited baselines.";
    await editor.fill(`${firstTwoLines}\nNo error bars.`);
    await expect(
      drawer.getByRole("button", { name: "Show file @Weak Points" }),
    ).toHaveCount(0);
    const check = drawer.getByRole("button", {
      name: "Check my draft",
      exact: true,
    });
    await expect(check).toBeEnabled();
    await captureGuidedContext(page, theme, "nano");
    await page.evaluate(() => window.__reviewerHarness!.setAgentDelay(200));
    await check.click();
    await expect(input).toBeEnabled();
    await selectReviewRange(editor, 0, firstTwoLines.length);
    const selectionName = "Show selection @Weak Points:1:1-2:19";
    const live = drawer.getByRole("button", { name: selectionName });
    await expect(live).toHaveAttribute("data-selection-pinned", "false");
    await live.getByRole("button", { name: "Pin selection" }).click();
    await selectReviewRange(editor, firstTwoLines.length, firstTwoLines.length);
    await expect(live).toHaveAttribute("data-selection-pinned", "true");
    await input.fill("Can you clarify these points?");
    await input.press("Enter");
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
    await addReviewedPdf(page, "supplement.pdf");
    await viewReviewedPdf(page, "supplement.pdf");
    await expect(viewedFile).toContainText("supplement.pdf");
    const excerpt = await selectReviewerPdfExcerpt(page);
    const toolbar = page.locator("[data-selection-toolbar]");
    await expect(
      toolbar.getByRole("button", { name: "Comment", exact: true }),
    ).toBeVisible();
    const materialName =
      "Show selection PDF p.1 · @supplement.pdf · “Your abstract here.”";
    const material = composer.getByRole("button", { name: materialName });
    await expect(material).toHaveAttribute("data-selection-pinned", "false");
    await material.getByRole("button", { name: "Pin selection" }).click();
    await expect(material).toHaveAttribute("data-selection-pinned", "true");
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
    await viewReviewedPdf(page, "paper.pdf");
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
  for (const marker of await markers.all()) {
    await marker.scrollIntoViewIfNeeded();
    await expect(marker).toBeInViewport();
  }
  await panel.scrollIntoViewIfNeeded();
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
    page.getByRole("combobox", { name: "Viewed file" }),
  ).toContainText("supplement.pdf");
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
  await viewReviewedPdf(page, "paper.pdf");
  await expect(highlight).toHaveCount(0);
  await viewReviewedPdf(page, "supplement.pdf");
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
    await addReviewedPdf(page, "supplement.pdf");

    await page
      .getByRole("textbox", { name: "Review point", exact: true })
      .fill("The paper presents and evaluates a document analysis method.");
    await page.getByRole("button", { name: "Check my draft" }).click();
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
}

for (const theme of ["light", "dark"]) {
  test(`Guided stages unlock and keep one document per text stage in ${theme}`, async ({
    page,
    context,
  }) => {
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
    const chip = stageStatus(page);
    const edit = toolbar.getByRole("button", { name: "Edit", exact: true });
    const originalKept = toolbar.getByText("Original kept", { exact: true });
    const stages = [
      "Summary",
      "Strong Points",
      "Weak Points",
      "Questions",
      "Feedback",
      "Other (Optional)",
      "Assessment",
      "Full Review",
      "Trace",
    ];
    const reportScreenshot = (state: string) =>
      page.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/worker-reports/492/${theme}-${state}.png`,
            import.meta.url,
          ),
        ),
        animations: "disabled",
      });

    for (const name of stages.slice(1)) {
      await expect(row(name)).toBeEnabled();
      await expect(row(name)).toHaveAccessibleDescription("Locked");
    }
    await expect(chip).toHaveText("Not started");
    await expect(chip.and(page.getByRole("button"))).toHaveCount(0);
    await reportScreenshot("not-started");
    await row("Weak Points").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Locked");
    const workspace = page.locator("[data-reviewer-editor-workspace]");
    const lockedPanel = workspace.locator('[data-review-card="locked"]');
    const lockedStages = [
      [
        "Weak Points",
        "weak-points",
        "What should be improved or clarified? One point per line or paragraph.",
      ],
      ["Assessment", "assessment", "Your scores and overall recommendation."],
      [
        "Full Review",
        "full-review",
        "Your whole review on one read-only page, ready to export.",
      ],
      [
        "Trace",
        "trace",
        "A record of how the assistant was used in this review.",
      ],
    ];
    for (const [name, slug, description] of lockedStages) {
      await row(name).click();
      await expect(title).toHaveText(name);
      await expect(chip).toHaveText("Locked");
      await expect(chip.and(page.getByRole("button"))).toHaveCount(0);
      await expect(lockedPanel.locator(".lucide-lock")).toBeVisible();
      for (const text of [
        name,
        description,
        "Write your summary to unlock this section.",
      ])
        await expect(
          lockedPanel.getByText(text, { exact: true }),
        ).toBeVisible();
      await expect(
        workspace.locator(".cm-editor, [data-chat-drawer-panel]"),
      ).toHaveCount(0);
      await expect(toolbar).toHaveCount(0);
      await expect(
        workspace.getByRole("button", { name: /^Export/ }),
      ).toHaveCount(0);
      await page.mouse.move(5, 5);
      if (slug === "weak-points") await reportScreenshot("locked");
      await page.screenshot({
        path: fileURLToPath(
          new URL(
            `../../../output/worker-reports/518-f/${theme}-${slug}.png`,
            import.meta.url,
          ),
        ),
        animations: "disabled",
      });
    }
    await row("Summary").click();

    await editor.fill(
      "The paper presents a method for evaluating document analysis.",
    );
    await expect(chip).toHaveText("In progress");
    await expect(row("Summary")).toHaveAccessibleDescription("In progress");
    for (const name of stages.slice(1))
      await expect(row(name).locator(".lucide-lock")).toHaveCount(0);
    await row("Weak Points").click();
    await expect(editor).toBeEditable();
    await row("Assessment").click();
    await expect(
      workspace.getByRole("group", { name: "Overall Assessment", exact: true }),
    ).toBeVisible();
    await row("Trace").click();
    await expect(
      workspace.getByRole("article", { name: "Trace disclosure" }),
    ).toBeVisible();
    await row("Full Review").click();
    await expect(
      workspace.getByRole("textbox", { name: "Full Review output" }),
    ).toBeVisible();
    await chip.focus();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Still empty: Strong Points, Weak Points, Questions, Feedback, +2 more.",
    );
    await row("Summary").click();
    await expect(
      toolbar.getByRole("button", { name: "Mark done" }),
    ).toHaveCount(0);
    await expect(button("Discard text")).toHaveCount(0);
    await reportScreenshot("in-progress");
    await chip.click();
    const items = page.getByRole("menuitemradio");
    await expect(items).toHaveText(["In progress", "Done"]);
    await expect(items.first()).toHaveAttribute("aria-checked", "true");
    await reportScreenshot("menu");
    await items.last().click();
    await expect(chip).toHaveText("Done");
    await expect(originalKept).toHaveCount(0);
    await expect(title).toHaveText("Summary");
    await expect(row("Summary")).toHaveAccessibleDescription("Done");
    for (const name of stages.slice(1)) {
      await expect(row(name)).toBeEnabled();
      await expect(row(name)).toHaveAccessibleDescription(
        name === "Full Review" || name === "Trace" ? "Partial" : "Not started",
      );
    }
    await reportScreenshot("done");
    for (const name of stages.slice(0, 6)) {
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
    await expect(button("Check my draft")).toHaveCount(0);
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
    await expect(chip).toBeEnabled();
    await expect(button("Discard text")).toHaveCount(0);
    await expect(editorLines).toHaveText(points);
    await expect(weakPointsRow).toHaveAccessibleDescription("In progress");
    await expect(weakPointsRow.locator("svg.lucide-contrast")).toBeVisible();
    await expect(nav.locator("#review-children-weakPoints")).toHaveCount(0);
    for (const name of stages)
      await expect(row(name)).toBeInViewport({ ratio: 1 });
    await captureSingleStage(page, theme, "weak-points");

    await reportScreenshot("sidebar");
    await setStageStatus(page, "Done");
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");
    await expect(
      weakPointsRow.locator("svg.lucide-circle-check"),
    ).toBeVisible();
    await expect(originalKept).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    await expect(editorLines).toHaveText(points);
    await captureSingleStage(page, theme, "weak-points-done");
    await captureWordingCheck(page, theme, "finished-point");
    await setStageStatus(page, "In progress");
    await expect(editorLines).toHaveText(points);
    await setStageStatus(page, "Done");

    const drawer = page.locator("[data-chat-drawer-panel]");
    const showPrompts = button("Show prompt cards");
    const feedback = button("Check my draft");
    await expect(feedback).toBeEnabled();
    await feedback.click();
    await expect(
      drawer.getByText(
        "The point is clear. Consider making the reasoning more specific.",
      ),
    ).toBeVisible();
    await expect(weakPointsRow).toHaveAccessibleDescription("In progress");
    await expect(weakPointsRow.locator("svg.lucide-circle-check")).toHaveCount(
      0,
    );
    await expect(originalKept).toHaveCount(0);
    await expect(chip).toBeEnabled();
    await expect(editorLines).toHaveText(points);
    await setStageStatus(page, "Done");
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");

    if (await showPrompts.isVisible()) await showPrompts.click();
    await button("Suggest wording").click();
    await expect(
      drawer.getByText("Here is a wording suggestion that keeps your point.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(weakPointsRow).toHaveAccessibleDescription("In progress");
    await expect(originalKept).toHaveCount(0);
    await expect(chip.and(page.getByRole("button"))).toHaveCount(0);
    await expect(button("Reject All")).toBeVisible();
    await button("Reject All").click();
    await expect(weakPointsRow).toHaveAccessibleDescription("In progress");
    await expect(editorLines).toHaveText(points);
    await setStageStatus(page, "Done");

    await editor.press("End");
    await page.keyboard.insertText(" Needs more detail.");
    await expect(originalKept).toHaveCount(0);
    await expect(chip).toBeEnabled();
    await expect(weakPointsRow).toHaveAccessibleDescription("In progress");
    await setStageStatus(page, "Done");
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");

    await row("Summary").click();
    await editor.press("ControlOrMeta+End");
    await page.keyboard.insertText(" It also reports evaluation results.");
    await expect(row("Summary")).toHaveAccessibleDescription("In progress");
    await expect(button("Discard text")).toHaveCount(0);
    await row("Weak Points").click();
    await expect(title).toHaveText("Weak Points");

    await row("Summary").click();
    await expect(title).toHaveText("Summary");
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await expect(editor).toContainText("It also reports evaluation results.");
    // Use CodeMirror’s selection so a view update cannot replace a DOM-only range.
    await editor.press("ControlOrMeta+a");
    await editor.press("Backspace");
    await expect(editor.locator(".cm-placeholder")).toBeVisible();
    await expect(chip).toHaveText("Not started");
    for (const name of stages.slice(1)) {
      await expect(row(name)).toHaveAccessibleDescription("Locked");
      await expect(row(name).locator(".lucide-lock")).toBeVisible();
    }
    for (const name of ["Trace", "Full Review"]) {
      await row(name).click();
      await expect(title).toHaveText(name);
      await expect(chip).toHaveText("Locked");
      await expect(lockedPanel.getByText(name, { exact: true })).toBeVisible();
      await expect(workspace.locator(".cm-editor")).toHaveCount(0);
    }
    if (process.env.CATALEX_481_ARTIFACTS) {
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: `${process.env.CATALEX_481_ARTIFACTS}/${theme}-sidebar-locked.png`,
        animations: "disabled",
      });
    }
    await row("Summary").click();
    await editor.fill("A replacement Summary draft.");
    await row("Weak Points").click();
    await expect(editor).toContainText("The evaluation uses few datasets.");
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

    const check = button("Check my draft");
    await expect(editor).toBeEditable();
    await expect(drawer).toHaveCount(0);
    await expect(input).toHaveCount(0);
    await expect(rewrite).toHaveCount(0);
    const summary =
      "The paper presents and evaluates a document analysis method.";
    await editor.fill(summary);
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
    await check.click();
    const checkReply =
      "The point is clear. Consider making the reasoning more specific.";
    await expect(messages.getByText(checkReply)).toBeVisible();
    await expect(diff).toHaveCount(0);
    await expect(editor).toHaveText(summary);
    await captureWordingCheck(page, theme, "summary-check");
    await setStageStatus(page, "Done");
    await button("Show prompt cards").click();
    await expect(rewrite).toBeEnabled();
    await row("Strong Points").click();
    await expect(page.locator("[data-review-stage-title]")).toHaveText(
      "Strong Points",
    );
    await expect(drawer).toHaveCount(0);
    await expect(input).toHaveCount(0);
    await expect(rewrite).toHaveCount(0);
    const strength = "The evaluation uses several datasets.";
    await editor.fill(strength);
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
    await expect(check).toBeEnabled();
    await snapshot("strong-points-nano");
    await check.click();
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
    await button("Show prompt cards").click();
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
    });
    expect(reply?.detail).not.toHaveProperty("points");
    expect(
      afterDiscussion.steps.find(({ id }) => id === "strongPoints")?.points,
    ).toHaveLength(1);
    await snapshot("stage-reply");

    const decisions = afterDiscussion.steps.find(
      ({ id }) => id === "strongPoints",
    )?.points;
    expect(decisions?.map(({ status }) => status)).toEqual(["accepted"]);
    await expect(stageStatus(page)).toHaveText("In progress");

    const newChatMode = theme === "light" ? "Half" : "Mini";
    await selectDrawerSize(drawer, newChatMode);
    await drawer.getByRole("button", { name: "New chat", exact: true }).click();
    await expect(drawer).toHaveAttribute(
      "data-chat-drawer-mode",
      newChatMode.toLowerCase(),
    );
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue("");
    const followUp = "Can we discuss a different strength?";
    await input.fill(followUp);
    await input.press("Enter");
    await expect(input).toHaveValue("");

    await row("Feedback").click();
    const discard = page
      .getByTestId("markdown-editor-toolbar")
      .getByRole("button", { name: "Discard text" });
    await editor.fill("Please expand the description of the evaluation.");
    await expect(stageStatus(page)).toHaveText("In progress");
    await expect(discard).toHaveCount(0);
    await button("Check my draft").click();
    await expect(messages.getByText(checkReply)).toBeVisible();
    await expect(diff).toHaveCount(0);
    await input.fill("Please reword this feedback in my voice.");
    await input.press("Enter");
    await expect(button("Accept All")).toBeVisible();
    await button("Reject All").click();
    await editor.fill("");
    await expect(stageStatus(page)).toHaveText("Not started");
    await expect(discard).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await inspect()).workflow.steps.find(({ id }) => id === "feedback")
            ?.points[0].status,
      )
      .toBe("discarded");

    const beforeAssessment = (await inspect()).requestCount;
    await row("Assessment").click();
    await expect(drawer).toHaveCount(0);
    await expect(input).toHaveCount(0);
    await expect(button("Edit scales")).toBeVisible();
    await snapshot("assessment");
    await row("Full Review").click();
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
    state.viewingStep = "strongPoints";
    state.steps.find((step) => step.id === "strongPoints")!.points = [
      {
        id: "strength",
        revision: 0,
        done: false,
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
    state.steps.find((step) => step.id === "summary")!.points = [
      {
        ...state.steps.find((step) => step.id === "strongPoints")!.points[0],
        id: "summary",
        originalText: "A draft.",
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
  await page
    .getByRole("button", { name: "Check my draft", exact: true })
    .click();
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

test("Reviewer mode switches retain the reading file, sidebar and drawer size", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const reading = page.locator('[data-reviewer-workspace="paper"]');
  const stage = page.locator('[data-reviewer-workspace="discussion"]');
  const writing = page.locator('[data-reviewer-workspace="writing"]');
  const reviewSection = page.locator('[data-sidebar-section="review"]');
  const sessions = page.locator('[data-sidebar-section="sessions"]');
  const drawer = page.locator("[data-chat-drawer-panel]");
  await addReviewedPdf(page, "supplement.pdf");
  await viewReviewedPdf(page, "supplement.pdf");
  const pdf = reading.getByTestId("pdf-scroll-container");
  await expect(pdf).toBeVisible();
  const leftPdf = await pdf.elementHandle();
  const retainedSidebar = await reviewSection.elementHandle();
  await selectDrawerSize(drawer, "Half");
  const guidedDrawer = await drawer.elementHandle();

  await tab("Artisan").click();
  await expect(stage).toHaveCount(0);
  await expect(reviewSection).toBeHidden();
  await expect(reviewSection).toHaveAttribute("inert", "");
  await expect(sessions).toHaveCount(0);
  await expect(writing).toHaveText("Open a file to write your review.");
  await expect(drawer).toHaveCount(0);
  expect(await guidedDrawer!.evaluate((element) => element.isConnected)).toBe(
    false,
  );
  expect(await leftPdf!.evaluate((element) => element.isConnected)).toBe(true);
  expect(
    await retainedSidebar!.evaluate((element) => element.isConnected),
  ).toBe(true);

  await tab("Duet").click();
  await expect(stage).toBeVisible();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(
    page.getByRole("combobox", { name: "Viewed file" }),
  ).toContainText("supplement.pdf");
  await tab("Artisan").click();
  await expect(drawer).toHaveCount(0);
});

test("both Reviewer modes share the persisted Paper, Split, and Review layout", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const views = page.getByRole("tablist", { name: "Workspace view mode" });
  const view = (name: string) => views.getByRole("tab", { name, exact: true });
  const read = page.locator('[data-reviewer-workspace="paper"]');
  const write = page.locator(
    '[data-reviewer-workspace="discussion"], [data-reviewer-workspace="writing"]',
  );
  const drawer = page.locator("[data-chat-drawer-panel]");
  const files = page.locator('[data-sidebar-section="files"]');
  const layout = page.locator("[data-workspace-layout-animating]");
  const capture = async (name: string) => {
    await expect(layout).toHaveAttribute(
      "data-workspace-layout-animating",
      "false",
    );
    const canvas = read.locator("canvas[data-pdf-page-canvas]").first();
    if (await canvas.isVisible()) {
      const zoom = read.getByRole("textbox", { name: "Zoom percentage" });
      await expect
        .poll(async () => {
          const drawn = Number(
            await canvas.getAttribute("data-pdf-rendered-scale"),
          );
          return Math.abs(
            drawn * 100 - Number.parseFloat(await zoom.inputValue()),
          );
        })
        .toBeLessThan(2);
    }
    await page.mouse.move(5, 5);
    await page.screenshot({
      path: `../../output/worker-reports/504/${name}.png`,
      animations: "disabled",
    });
  };

  await expect(views.getByRole("tab")).toHaveCount(3);
  await expect(view("Split")).toHaveAttribute("aria-selected", "true");
  for (const mode of ["Guided", "Freeform"] as const) {
    const modeTab = page.getByRole("tab", {
      name: reviewerModeLabels[mode],
      exact: true,
    });
    await modeTab.click();
    await expect(modeTab).toBeEnabled();
    if (mode === "Freeform") {
      await files
        .getByRole("button", { name: "notes.md", exact: true })
        .click();
      await expect(write.locator(".cm-content")).toContainText(
        "Supporting notes",
      );
      await expect(write.locator(".cm-content")).toHaveAttribute(
        "contenteditable",
        "true",
      );
    }
    for (const name of ["Split", "Paper", "Review"] as const) {
      await view(name).click();
      await expect(view(name)).toHaveAttribute("aria-selected", "true");
      if (name === "Review") await expect(read).toBeHidden();
      else
        await expect(
          read.locator("canvas[data-pdf-rendered-scale]").first(),
        ).toBeVisible();
      if (name === "Paper") {
        await expect(write).toBeHidden();
        await expect(drawer).toBeHidden();
      } else {
        await expect(write).toBeVisible();
        if (mode === "Guided") await expect(drawer).toBeVisible();
        else await expect(drawer).toHaveCount(0);
      }
      await capture(`${mode.toLowerCase()}-${name.toLowerCase()}`);
    }
    await page.reload();
    await expect(view("Review")).toHaveAttribute("aria-selected", "true");
    await expect(read).toBeHidden();
    await view("Split").click();
  }

  const guided = page.getByRole("tab", { name: "Duet", exact: true });
  await guided.click();
  await expect(guided).toBeEnabled();
  await expect(files).toBeHidden();
  await page.getByRole("tab", { name: "Artisan", exact: true }).click();
  await files.getByRole("button", { name: "notes.md", exact: true }).click();
  await expect(write.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await expect(write.locator(".cm-content")).toContainText(
    "# Supporting notes",
  );
  await expect(read.getByTestId("pdf-scroll-container")).toBeVisible();
});

test("Reviewer file switches list their pane's files and restore the main paper", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-reviewer-file:reviewer-project-fixture",
      "notes.md",
    );
  });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const read = page.getByRole("combobox", { name: "Viewed file" });
  const write = page.getByRole("combobox", { name: "Writing file" });
  const options = page.getByRole("option");
  const writing = page.locator('[data-reviewer-workspace="writing"]');
  const files = page.locator('[data-sidebar-section="files"]');
  const view = (name: string) => page.getByRole("tab", { name, exact: true });
  await expect(read).toContainText("paper.pdf");
  await addReviewedPdf(page, "supplement.pdf");
  for (const mode of ["Guided", "Freeform"] as const) {
    await view(reviewerModeLabels[mode]).click();
    await read.click();
    await expect(options).toHaveText([
      "paper.pdfMain",
      "supplement.pdf2",
      "Configure files",
    ]);
    await options.filter({ hasText: "supplement.pdf" }).click();
    await expect(read).toContainText("supplement.pdf");
    if (mode === "Guided") await viewReviewedPdf(page, "paper.pdf");
    else
      await files
        .getByRole("button", { name: "paper.pdf", exact: true })
        .click();
    await expect(read).toContainText("paper.pdf");
  }
  await write.click();
  await expect(options).toHaveText(["proofs.pdf", "notes.md", "appendix.md"]);
  await options.getByText("notes.md").click();
  await expect(writing.locator(".cm-content")).toContainText(
    "Supporting notes",
  );
  await expect(writing.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await expect(page.locator("[data-editor-file-tab]")).toHaveCount(0);
  for (const path of ["paper.pdf", "notes.md"])
    await expect(
      files.locator(`[data-sidebar-file-id="${path}"]`),
    ).toHaveAttribute("aria-current", "true");
  await view("Review").click();
  await expect(read).toBeHidden();
  await files
    .getByRole("button", { name: "supplement.pdf", exact: true })
    .click();
  await expect(read).toContainText("supplement.pdf");
  await expect(view("Split")).toHaveAttribute("aria-selected", "true");
});

test("Freeform reads PDF bookmarks beside a different active file", async ({
  page,
}) => {
  const { PDFDocument } = await import("mupdf");
  const fixture = await readFile(
    new URL(
      "../src/renderer/dev/fixtures/pdf-comments/multipage.pdf",
      import.meta.url,
    ),
  );
  const document = new PDFDocument(fixture);
  const outline = document.outlineIterator();
  outline.insert({ title: "Second page bookmark", uri: "#page=2", open: true });
  outline.destroy();
  const data = document.saveToBuffer();
  const pdf = Buffer.from(data.asUint8Array());
  data.destroy();
  document.destroy();
  await page.route("**/examples/paper-standard/main.pdf", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf" }),
  );
  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page.getByRole("tab", { name: "Artisan", exact: true }).click();
  await page.locator('[data-sidebar-file-id="notes.md"]').click();
  const writing = page.locator(
    '[data-reviewer-workspace="writing"] .cm-content',
  );
  await expect(writing).toContainText("Supporting notes");
  const bookmark = page.getByRole("button", {
    name: "Second page bookmark",
    exact: true,
  });
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-current", "location");
  await expect(writing).toContainText("Supporting notes");
});

test("a saved Full preference opens as Half and the drawer offers Mini and Half", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = page.locator("[data-chat-drawer-panel]");
  await expect(drawer).toBeVisible();
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("catalex-reviewer-chat-layout:"),
    )!;
    localStorage.setItem(
      key,
      JSON.stringify({ mode: "full", drawerMode: "mini" }),
    );
  });
  await page.reload();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await drawer
    .getByRole("button", { name: "Toggle drawer" })
    .locator("..")
    .hover();
  await expect(
    drawer.getByRole("group", { name: "Chat display" }).getByRole("button"),
  ).toHaveText(["Mini", "Half"]);
  await page.getByRole("tab", { name: "Artisan", exact: true }).click();
  await expect(drawer).toHaveCount(0);
});

test("Freeform animates the writing pane and restores the resized split", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const freeform = page.getByRole("tab", { name: "Artisan", exact: true });
  await freeform.click();
  await expect(freeform).toBeEnabled();
  const layout = page.locator("[data-workspace-layout-animating]");
  const read = page.locator('[data-panel-id="reviewer-file"]');
  const handle = page.getByRole("separator", {
    name: "Resize review writing pane",
  });
  const bounds = (await handle.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 200);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 55, bounds.y + 200, { steps: 6 });
  await page.mouse.up();
  const readWidth = (await read.boundingBox())!.width;
  const views = page.getByRole("tablist", { name: "Workspace view mode" });
  await views.getByRole("tab", { name: "Paper" }).click();
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "true",
  );
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  expect((await read.boundingBox())!.width).toBeGreaterThan(readWidth);
  await views.getByRole("tab", { name: "Split" }).click();
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  expect((await read.boundingBox())!.width).toBeCloseTo(readWidth, 0);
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
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });

  await expect(title).toHaveText("Summary");
  await expect(writing.locator("[data-review-stage-title]")).toHaveCount(0);
  await expect(
    titlebar.getByRole("tablist", { name: "Workspace view mode" }),
  ).toBeVisible();
  await expect(page.locator('[data-sidebar-section="sessions"]')).toBeHidden();
  await expect(page.locator('[data-chat-display="Workspace"]')).toHaveCount(0);

  await nav.getByRole("button", { name: /^Strong Points/ }).click();
  await expect(title).toHaveText("Strong Points");
  await expect(writing).toBeVisible();
  const paper = page.locator('[data-reviewer-workspace="paper"]');
  const [fileBounds, reviewBounds, titleBounds] = await Promise.all([
    paper.boundingBox(),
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
    await page.goto("/?debug=reviewer-workspace");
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

    const prompt = drawer.getByRole("button", { name: "Check my draft" });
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
      ).toHaveCount(0);
      await expect(
        drawer.getByRole("button", { name: "Session history" }),
      ).toHaveCount(0);
      const [promptsBox, modelBox] = await Promise.all([
        drawer.getByRole("group", { name: "Suggested prompts" }).boundingBox(),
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

    await expect(editor).toBeEditable();
    await expect(drawer).toHaveCount(0);
    await editor.fill(
      "The paper presents and evaluates a document analysis method.",
    );
    await expect(prompt).toBeEnabled();
    await expect(drawer).toHaveCSS("animation-name", "none");
    const wideGap = await checkNano();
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
    await page.getByRole("tab", { name: "Artisan", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await expect(
      page.locator("[data-workspace-layout-animating]"),
    ).toHaveAttribute("data-workspace-layout-animating", "false");
    await expect(drawer.locator('[data-chat-display="Workspace"]')).toHaveCount(
      0,
    );
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Guided Assessment edits scales together in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await page.waitForFunction(() => !!window.__reviewerHarness);
    await page.evaluate(() => {
      const harness = window.__reviewerHarness!;
      const state = harness.load();
      state.assessment = [];
      state.assessmentDone = false;
      for (const label of ["Novelty", "Soundness", "Clarity"]) {
        state.dimensions.push({
          id: label.toLowerCase(),
          label,
          min: 1,
          max: 5,
          step: label === "Clarity" ? 0.1 : 1,
        });
      }
      const weakness = state.steps.find(({ id }) => id === "weakPoints")!
        .points[0];
      weakness.status = "keptOriginal";
      weakness.proposedText = null;
      weakness.finalText = weakness.originalText;
      harness.replace(state);
    });
    const inspect = () =>
      page.evaluate(() => window.__reviewerHarness!.inspect());
    const nav = page.getByRole("navigation", { name: "Review steps" });
    const row = nav.getByRole("button", { name: "Assessment", exact: true });
    const pane = page.locator("[data-review-assessment]");
    const header = pane.locator("[data-workspace-panel-header]");
    const motion = pane.locator('[data-problems-motion="bar"]');
    const editBar = motion.locator("[data-assessment-edit-bar]");
    const list = pane.locator("[data-review-scale-list]");
    const card = (name: string) =>
      list.getByRole("group", { name, exact: true });
    const slider = (name: string) =>
      pane.getByRole("slider", { name: `${name} score` });
    const edit = header.getByRole("button", { name: "Edit scales" });
    const save = editBar.getByRole("button", { name: "Save", exact: true });
    const cancel = editBar.getByRole("button", { name: "Cancel", exact: true });
    const add = list.getByRole("button", { name: "Add scale", exact: true });
    const headerAdd = header.getByRole("button", { name: "Add scale" });
    const remove = (name: string) =>
      card(name).getByRole("button", { name: "Remove scale" });
    const confirm = pane.getByRole("button", { name: "Confirm delete scale" });
    const scaleOrder = async () =>
      (await inspect()).workflow.dimensions.map(({ label }) => label);
    const status = stageStatus(page);
    const shot = (name: string) =>
      page.screenshot({
        path: `../../output/worker-reports/480-g/${name}-${theme}.png`,
        animations: "disabled",
      });
    await row.click();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await expect(page.locator("[data-review-stage-title]")).toHaveText(
      "Assessment",
    );
    await expect(row).toHaveCount(1);
    await expect(page.locator("[data-chat-drawer-panel]")).toHaveCount(0);
    await expect(header).toHaveCount(1);
    await expect(header.getByText("Assessment", { exact: true })).toBeVisible();
    await expect(header.locator("[data-panel-expand-control]")).toHaveCount(1);
    await expect(edit).toBeVisible();
    await expect(headerAdd).toHaveCount(0);
    await expect(add).toHaveCount(0);
    await expect(save).toHaveCount(0);
    await expect(cancel).toHaveCount(0);
    await expect(motion).toHaveCSS("height", "0px");
    await expect(list).toHaveCSS("row-gap", "12px");
    await expect(list.locator("[data-workspace-panel-screen]")).toHaveCount(0);
    await expect(list.locator("[data-workspace-separator]")).toHaveCount(0);
    await expect(list.locator("[aria-expanded]")).toHaveCount(0);
    await expect(pane.getByRole("slider")).toHaveCount(5);
    expect(
      await pane
        .getByRole("slider")
        .evaluateAll((items) => items.map((item) => item.ariaLabel)),
    ).toEqual([
      "Overall Assessment score",
      "Confidence score",
      "Novelty score",
      "Soundness score",
      "Clarity score",
    ]);
    await expect(status).toHaveText("Not started");

    const overall = slider("Overall Assessment");
    const overallCard = card("Overall Assessment");
    const segment = (index: number) =>
      overallCard.locator("[data-scale-track] span").nth(index);
    const panelFill = await pane.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    const backgroundColor = (element: Element) =>
      getComputedStyle(element).backgroundColor;
    const emptyFill = await segment(0).evaluate(backgroundColor);
    const solidColor = /^okl(ch|ab)\([^/]+\)$/;
    expect(emptyFill).not.toBe(panelFill);
    const [red, green, blue, alpha] = await segment(0).evaluate((element) => {
      const context = document.createElement("canvas").getContext("2d")!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    });
    expect([green, blue]).toEqual([red, red]);
    expect(alpha).toBeGreaterThan(0);
    await expect(overallCard).toHaveCSS("background-color", panelFill);
    await expect(overallCard).toHaveCSS("box-shadow", /1px inset/);
    await expect(overallCard).toHaveCSS("border-top-width", "0px");
    await expect(overallCard).toHaveCSS("padding", "8px");
    const cardBounds = await overallCard.boundingBox();
    const checkGripAlignment = async (scale: Locator) => {
      const dots = scale.locator("svg circle").first();
      const track = scale.locator("[data-scale-track]");
      expect(
        Math.abs(
          (await dots.boundingBox())!.x - (await track.boundingBox())!.x,
        ),
      ).toBeLessThanOrEqual(2);
      await expect(track.locator("..")).toBeEmpty();
    };
    const unset = overallCard.getByText("– / 10", { exact: true });
    await expect(unset).toBeVisible();
    const scoreType = (element: Element) => {
      const { color, fontSize, fontWeight, lineHeight } =
        getComputedStyle(element);
      return { color, fontSize, fontWeight, lineHeight };
    };
    const unsetType = await unset.evaluate(scoreType);
    const position = {
      x: Math.floor((await overall.boundingBox())!.width * 0.65),
      y: 12,
    };
    await overall.hover({ position });
    await expect(segment(0)).toHaveCSS("background-color", solidColor);
    const previewFill = await segment(0).evaluate(backgroundColor);
    await expect(segment(6)).toHaveCSS("background-color", previewFill);
    await expect(segment(9)).toHaveCSS("background-color", emptyFill);
    await expect(card("Overall Assessment").getByText("7 / 10")).toBeVisible();
    await expect(overall).toHaveAttribute("aria-valuetext", "Not scored");
    await overall.click({ position });
    await expect(overall).toHaveAttribute("aria-valuetext", "7 / 10");
    expect(await overallCard.getByText("7 / 10").evaluate(scoreType)).toEqual(
      unsetType,
    );
    await expect(segment(0)).toHaveCSS("background-color", previewFill);
    await expect(segment(6)).toHaveCSS("background-color", previewFill);
    await overall.hover({ position: { ...position, x: position.x * 0.5 } });
    await expect(segment(0)).toHaveCSS("background-color", solidColor);
    await expect(segment(0)).not.toHaveCSS("background-color", previewFill);
    await expect(segment(6)).toHaveCSS("background-color", emptyFill);
    await page.mouse.move(5, 5);
    await expect(segment(6)).toHaveCSS("background-color", previewFill);
    await overall.click({ position });
    await expect(overall).toHaveAttribute("aria-valuetext", "Not scored");
    await expect(segment(0)).toHaveCSS("background-color", emptyFill);
    await page.mouse.move(5, 5);
    await header.locator("[data-panel-expand-control]").focus();
    await page.keyboard.press("Tab");
    if (
      !(await overall.evaluate((element) => element === document.activeElement))
    ) {
      await page.keyboard.press("Tab");
    }
    await expect(overall).toBeFocused();
    await expect(overall.locator("..")).toHaveCSS("outline-style", "solid");
    await overall.press("Home");
    await expect(segment(0)).toHaveCSS("background-color", /25\.331/);
    await overall.press("End");
    await expect(segment(9)).toHaveCSS("background-color", /149\.2/);
    await overall.press("ArrowLeft");
    await expect(overall).toHaveAttribute("aria-valuetext", "9 / 10");
    await overall.press("Delete");
    await expect(overall).toHaveAttribute("aria-valuetext", "Not scored");
    await expect(segment(0)).toHaveCSS("background-color", emptyFill);

    const soundness = card("Soundness");
    const rationale =
      "The main claim is supported, but the ablation covers only one dataset.";
    const savedRationale = `${rationale}\nSecond line of the justification.`;
    await slider("Soundness").press("End");
    await slider("Soundness").press("ArrowLeft");
    await slider("Soundness").press("ArrowLeft");
    await expect(soundness.locator("[data-scale-track] span").nth(2)).toHaveCSS(
      "background-color",
      /70\.08/,
    );
    const placeholder = soundness.getByRole("button", {
      name: "Add justification",
    });
    await expect(placeholder).toBeVisible();
    const normalFill = await placeholder.evaluate(backgroundColor);
    expect(normalFill).not.toBe(panelFill);
    await expect(placeholder).toHaveCSS("box-shadow", "none");
    const initialBox = (await placeholder.boundingBox())!;
    await placeholder.click();
    const note = soundness.getByRole("textbox", {
      name: "Soundness justification",
    });
    await expect(note).toBeFocused();
    await expect(note).toHaveCSS("border-radius", "12px");
    await expect(note).toHaveCSS("border-top-width", "0px");
    await expect(note).not.toHaveCSS("background-color", normalFill);
    expect(await note.boundingBox()).toEqual(initialBox);
    await note.fill(rationale);
    await note.press("End");
    await note.press("Enter");
    await note.pressSequentially("Second line of the justification.");
    expect((await note.boundingBox())!.height).toBeGreaterThan(
      initialBox.height,
    );
    await shot("note-editing");
    await header.getByText("Assessment", { exact: true }).click();
    const savedNote = soundness.getByRole("button", {
      name: /The main claim is supported/,
    });
    await expect(savedNote).toHaveCSS("background-color", normalFill);
    await expect(savedNote).toHaveCSS("white-space", "pre-wrap");
    expect(await savedNote.textContent()).toBe(savedRationale);
    await expect(note).toHaveCount(0);
    const storedNote = async () =>
      (await inspect()).workflow.assessment.find(
        ({ dimensionId }) => dimensionId === "soundness",
      )?.rationale;
    await expect.poll(storedNote).toBe(savedRationale);
    await savedNote.click();
    expect(
      await note.evaluate(
        ({ selectionStart, selectionEnd }: HTMLTextAreaElement) => [
          selectionStart,
          selectionEnd,
        ],
      ),
    ).toEqual([savedRationale.length, savedRationale.length]);
    await note.press("!");
    await note.press("Escape");
    await expect(note).toHaveCount(0);
    await expect(savedNote).toHaveCSS("background-color", normalFill);
    await expect.poll(storedNote).toBe(`${savedRationale}!`);
    await page.reload();
    await expect(savedNote).toBeVisible();
    await expect(note).toHaveCount(0);
    await expect(
      card("Clarity").getByText("– / 5", { exact: true }),
    ).toBeVisible();
    const clarityTrack = card("Clarity").locator("[data-scale-track] > div");
    await expect(clarityTrack).toHaveCSS("background-color", emptyFill);
    await expect(
      page.locator("canvas[data-pdf-rendered-scale]").first(),
    ).toBeVisible();
    await slider("Confidence").press("Home");
    await overall.press("End");
    await header.getByText("Assessment", { exact: true }).click();
    await page.mouse.move(5, 5);
    await shot("rated");
    await overall.hover({ position });
    await expect(segment(0)).toHaveCSS("background-color", previewFill);
    await expect(segment(9)).toHaveCSS("background-color", emptyFill);
    await shot("hover");

    await slider("Novelty").press("End");
    await slider("Novelty").press("ArrowLeft");
    await edit.click();
    await expect(edit).toHaveCount(0);
    await expect(headerAdd).toHaveCount(0);
    await expect(
      header.getByRole("button", { name: /^(Cancel|Save)$/ }),
    ).toHaveCount(0);
    await expect(editBar.getByText("Editing scales")).toBeVisible();
    await expect(motion).toHaveCSS("transition-property", "height");
    await expect(motion).toHaveCSS("height", "48px");
    await expect(cancel).toBeVisible();
    await expect(save).toBeVisible();
    await expect(list).toHaveCSS("row-gap", "12px");
    const draftFill = await segment(0).evaluate(backgroundColor);
    expect(draftFill).not.toBe(emptyFill);
    await expect(add).toBeInViewport({ ratio: 1 });
    await expect(add).toHaveCSS("border-style", "dashed");
    await expect(add).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(overallCard).toHaveCSS("background-color", normalFill);
    await expect(overallCard).toHaveCSS("border-top-width", "0px");
    await expect(overallCard).toHaveCSS("box-shadow", "none");
    await expect(overallCard).toHaveCSS("padding", "8px");
    expect((await overallCard.boundingBox())!.width).toBe(cardBounds!.width);
    await expect(overallCard.getByText("10 values")).toBeVisible();
    await checkGripAlignment(overallCard);
    await expect(list.getByRole("textbox", { name: "Scale name" })).toHaveCount(
      5,
    );
    await expect(list.getByRole("button", { name: /^Move / })).toHaveCount(5);
    await expect(list.getByRole("slider")).toHaveCount(0);
    await expect(savedNote).toHaveCount(0);
    await shot("edit-mode");
    const noveltyName = card("Novelty").getByRole("textbox", {
      name: "Scale name",
    });
    await noveltyName.fill("Discarded name");
    await add.click();
    await expect(card("New scale")).toBeVisible();
    await cancel.click();
    await expect(motion).toHaveCSS("height", "0px");
    await expect(add).toHaveCount(0);
    await expect(card("New scale")).toHaveCount(0);
    await expect(slider("Novelty")).toHaveAttribute("aria-valuetext", "4 / 5");
    expect(await scaleOrder()).not.toContain("Discarded name");

    await edit.click();
    await noveltyName.fill("Originality");
    const move = list.getByRole("button", { name: "Move Originality" });
    await move.focus();
    await page.keyboard.press("Space");
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowUp");
    await expect(
      page.getByText(/was moved over droppable area confidence/),
    ).toBeAttached();
    await page.keyboard.press("Space");
    expect((await scaleOrder()).slice(1, 3)).toEqual(["Confidence", "Novelty"]);
    await save.click();
    await expect(motion).toHaveCSS("height", "0px");
    await expect
      .poll(scaleOrder)
      .toEqual([
        "Overall Assessment",
        "Originality",
        "Confidence",
        "Soundness",
        "Clarity",
      ]);
    const original = slider("Originality");
    await expect(original).toHaveAttribute("aria-valuetext", "4 / 5");
    await page.reload();
    await expect(list.getByRole("slider").nth(1)).toHaveAttribute(
      "aria-label",
      "Originality score",
    );

    await edit.click();
    const from = card("Originality").getByRole("spinbutton", { name: "From" });
    const to = card("Originality").getByRole("spinbutton", { name: "To" });
    await from.fill("0.5");
    await to.fill("0.5");
    await save.click();
    await expect(
      card("Originality").getByText("Check the numbers"),
    ).toBeVisible();
    await expect(save).toBeVisible();
    await to.fill("2002");
    await expect(
      card("Originality").getByText("Check the numbers"),
    ).toBeVisible();
    await from.fill("1");
    await to.fill("5");
    await soundness.getByRole("spinbutton", { name: "Step" }).fill("0.3");
    await expect(soundness.getByText("14 values")).toBeVisible();
    await save.click();
    await expect(original).toHaveAttribute("aria-valuetext", "4 / 5");
    await expect(slider("Soundness")).toHaveAttribute(
      "aria-valuetext",
      "Not scored",
    );
    await expect(soundness.getByText("– / 4.9", { exact: true })).toBeVisible();
    await expect(savedNote).toHaveText(`${savedRationale}!`);

    await edit.click();
    await card("Confidence")
      .getByRole("spinbutton", { name: "Step" })
      .fill("0.1");
    await expect(card("Confidence").getByText("41 values")).toBeVisible();
    const smoothTrack = card("Confidence").locator("[data-scale-track] > div");
    await expect(smoothTrack).toHaveCSS("background-color", draftFill);
    await save.click();
    const confidence = slider("Confidence");
    const smoothFill = smoothTrack.locator("span");
    await confidence.hover({
      position: { x: (await confidence.boundingBox())!.width * 0.48, y: 12 },
    });
    await expect(smoothFill).toHaveCSS("background-color", solidColor);
    const smoothRating = await smoothFill.evaluate(backgroundColor);
    await confidence.click({
      position: { x: (await confidence.boundingBox())!.width * 0.48, y: 12 },
    });
    await expect(confidence).toHaveAttribute("aria-valuetext", "2.9 / 5");
    const bar = confidence.locator("..");
    await expect(smoothTrack).toHaveCSS("background-color", emptyFill);
    await expect(smoothFill).toHaveCSS("background-color", smoothRating);
    await bar.hover({
      position: { x: (await bar.boundingBox())!.width * 0.64, y: 12 },
    });
    await expect(card("Confidence").getByText("3.6 / 5")).toBeVisible();
    await expect(smoothFill).toHaveCSS("background-color", solidColor);
    const nextSmoothRating = await smoothFill.evaluate(backgroundColor);
    expect(nextSmoothRating).not.toBe(smoothRating);
    await expect(confidence).toHaveAttribute("aria-valuetext", "2.9 / 5");
    await page.mouse.move(5, 5);
    await expect(smoothFill).toHaveCSS("background-color", smoothRating);
    await confidence.click({
      position: { x: (await confidence.boundingBox())!.width * 0.64, y: 12 },
    });
    await expect(confidence).toHaveAttribute("aria-valuetext", "3.6 / 5");
    await expect(smoothFill).toHaveCSS("background-color", nextSmoothRating);

    const handle = page.getByRole("separator", {
      name: "Resize review writing pane",
    });
    const divider = (await handle.boundingBox())!;
    await page.mouse.move(divider.x + divider.width / 2, divider.y + 200);
    await page.mouse.down();
    await page.mouse.move(1380, divider.y + 200, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(async () => (await pane.boundingBox())?.width)
      .toBeCloseTo(280, -1);
    await edit.click();
    const editor = card("Originality");
    await checkGripAlignment(editor);
    const title = header.getByText("Assessment", { exact: true });
    expect(
      await title.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    const fields = await editor.getByRole("spinbutton").all();
    expect(fields).toHaveLength(3);
    const boxes = await Promise.all(
      [...fields, move, remove("Originality")].map((control) =>
        control.boundingBox(),
      ),
    );
    const bounds = (await editor.boundingBox())!;
    for (const box of boxes) {
      expect(box!.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box!.x + box!.width).toBeLessThan(bounds.x + bounds.width);
    }
    expect(
      await list.evaluate((element) => element.scrollWidth),
    ).toBeLessThanOrEqual(
      await list.evaluate((element) => element.clientWidth),
    );
    const stepField = editor.getByRole("spinbutton", { name: "Step" });
    await editor.getByRole("spinbutton", { name: "To" }).focus();
    await page.keyboard.press("Tab");
    await expect(stepField).toBeFocused();
    await expect(stepField).toHaveCSS("outline-style", "none");
    await expect(stepField.locator("..")).toHaveCSS(
      "border-top-style",
      "solid",
    );
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await shot("narrow-edit");
    await stepField.fill("2");
    await page.keyboard.press("Escape");
    await expect(original).toHaveAttribute("aria-valuetext", "4 / 5");
    await expect(motion).toHaveCSS("height", "0px");
    await handle.dblclick();

    await edit.click();
    await editor
      .getByRole("textbox", { name: "Scale name" })
      .fill("Unsaved name");
    await nav
      .getByRole("button", { name: "Full Review", exact: true })
      .first()
      .click();
    await row.click();
    await expect(original).toBeVisible();
    await expect(edit).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 550 });
    await edit.click();
    await expect
      .poll(() =>
        list.evaluate((element) => element.scrollHeight > element.clientHeight),
      )
      .toBe(true);
    await add.click();
    const added = card("New scale");
    const newName = added.getByRole("textbox", { name: "Scale name" });
    await expect(newName).toBeFocused();
    await expect(added).toBeInViewport({ ratio: 1 });
    await expect(list.locator('[role="group"] + button')).toHaveText(
      "Add scale",
    );
    await expect(list.getByRole("group").last()).toHaveAccessibleName(
      "New scale",
    );
    await expect(added.getByRole("spinbutton", { name: "From" })).toHaveValue(
      "1",
    );
    await expect(added.getByRole("spinbutton", { name: "To" })).toHaveValue(
      "5",
    );
    await expect(added.getByRole("spinbutton", { name: "Step" })).toHaveValue(
      "1",
    );
    expect(
      await newName.evaluate((input: HTMLInputElement) =>
        input.value.slice(input.selectionStart!, input.selectionEnd!),
      ),
    ).toBe("New scale");
    expect(await scaleOrder()).not.toContain("New scale");
    await newName.fill("Reproducibility");
    await save.click();
    await expect(slider("Reproducibility")).toBeVisible();
    await slider("Reproducibility").press("End");
    await card("Reproducibility")
      .getByRole("button", { name: "Add justification" })
      .click();
    await card("Reproducibility")
      .getByRole("textbox", { name: "Reproducibility justification" })
      .fill("Delete this justification with the scale.");
    await page.setViewportSize({ width: 1440, height: 900 });
    await edit.click();
    await remove("Reproducibility").click();
    await expect(confirm).toBeFocused();
    await expect(card("Reproducibility")).toBeVisible();
    await header.getByText("Assessment", { exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(remove("Reproducibility")).toBeVisible();
    await remove("Reproducibility").click();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(save).toBeVisible();
    await remove("Reproducibility").click();
    await confirm.click();
    await expect(card("Reproducibility")).toHaveCount(0);
    expect(await scaleOrder()).toContain("Reproducibility");
    await save.click();
    await expect.poll(scaleOrder).not.toContain("Reproducibility");
    expect(
      (await inspect()).workflow.assessment.map(({ rationale }) => rationale),
    ).not.toContain("Delete this justification with the scale.");

    await overall.press("Home");
    await original.press("Home");
    await slider("Soundness").press("End");
    await slider("Clarity").press("Home");
    const markDone = async () => {
      await setStageStatus(page, "Done");
      await expect(status).toHaveText("Done");
      await expect(row).toHaveAttribute("aria-description", "Done");
    };
    await markDone();
    await overall.press("ArrowRight");
    await expect(status).toHaveText("In progress");
    await markDone();
    await savedNote.click();
    await note.fill(`${rationale}\nThe code is available.`);
    await expect(status).toHaveText("In progress");
    await markDone();
    await edit.click();
    const confidenceName = card("Confidence").getByRole("textbox", {
      name: "Scale name",
    });
    await confidenceName.fill("Reviewer confidence");
    await save.click();
    await expect(status).toHaveText("In progress");
    await expect(slider("Reviewer confidence")).toHaveAttribute(
      "aria-valuetext",
      "3.6 / 5",
    );

    await nav
      .getByRole("button", { name: "Full Review", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("textbox", { name: "Full Review output", exact: true }),
    ).toContainText("Reviewer confidence: 3.6 / 5");
    expect((await inspect()).workflow.outputs?.trace.scores).toBe(
      "Set by the reviewer. The assistant is unavailable in Assessment.",
    );
    expect((await inspect()).requestCount).toBe(0);
  });
}

test.describe("Assessment focus", () => {
  test.use({ deviceScaleFactor: 2 });

  for (const theme of ["light", "dark"]) {
    test(`follows reading order and matches composer focus in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(
        (theme) => localStorage.setItem("theme", theme),
        theme,
      );
      await page.goto("/?debug=reviewer-workspace&demo=all");
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      const screenshot = async (target: Locator, name: string) => {
        if (!process.env.CATALEX_480_H_SCREENSHOTS) return;
        await target.screenshot({
          path: fileURLToPath(
            new URL(
              `../../../output/worker-reports/480-h/${name}-${theme}.png`,
              import.meta.url,
            ),
          ),
          animations: "disabled",
          scale: "device",
        });
      };
      const composer = page.locator("[data-chat-composer-surface]");
      await composer.getByRole("textbox", { name: "Review message" }).click();
      await expect(composer).toHaveCSS(
        "border-top-color",
        await composer.evaluate((element) =>
          getComputedStyle(element).getPropertyValue("--ring").trim(),
        ),
      );
      const paint = (element: Element, pseudo?: string) => {
        const style = getComputedStyle(element, pseudo);
        return {
          border: style.borderTop,
          outline: style.outlineStyle,
          shadow: style.boxShadow,
        };
      };
      const reference = await composer.evaluate(paint);
      expect(reference.border).toMatch(/^1px solid /);
      if (theme === "light") await screenshot(composer, "composer-focus");
      const stage = page
        .getByRole("navigation", { name: "Review steps" })
        .getByRole("button", { name: "Assessment", exact: true });
      await stage.click();
      const panel = page.locator("[data-review-assessment]");
      const edit = panel.getByRole("button", { name: "Edit scales" });
      const expand = panel.locator("[data-panel-expand-control]");
      const cards = panel
        .locator("[data-review-scale-list]")
        .getByRole("group");
      const track = cards.first().getByRole("slider");
      const trackSurface = track.locator("..");
      const note = cards.first().getByRole("button");
      const textarea = cards.first().getByRole("textbox");
      const keyboardOutline = async (target: Locator) => {
        await expect(target).toHaveCSS("outline-style", "solid");
        await expect(target).toHaveCSS("outline-offset", "-3px");
        await expect(target).toBeInViewport({ ratio: 1 });
      };
      const noOutline = async (target: Locator) => {
        await expect(target).toHaveCSS("outline-style", "none");
        await expect(target).toHaveCSS("box-shadow", "none");
      };
      const tab = async (target: Locator) => {
        await page.keyboard.press("Tab");
        await expect(target).toBeFocused();
      };
      const surfaceMatchesComposer = async (
        input: Locator,
        pseudo?: string,
      ) => {
        await noOutline(input);
        await expect
          .poll(() => input.locator("..").evaluate(paint, pseudo))
          .toEqual(reference);
      };
      await expect(note).toHaveCSS("outline-style", "none");
      await track.click();
      await noOutline(trackSurface);
      await edit.focus();
      await page.keyboard.press("Shift+Tab");
      await tab(edit);
      await keyboardOutline(edit);
      await tab(expand);
      await keyboardOutline(expand);
      await tab(track);
      await keyboardOutline(trackSurface);
      await screenshot(cards.first(), "track-keyboard-focus");
      await tab(note);
      await keyboardOutline(note);
      await page.keyboard.press("Enter");
      await expect(textarea).toBeFocused();
      await surfaceMatchesComposer(textarea, "::after");
      await screenshot(cards.first(), "justification-focus");
      await textarea.press("End");
      await textarea.press("!");
      await page.keyboard.press("Escape");
      await expect(note).toBeFocused();
      await expect(note).toHaveText(/!$/);
      await keyboardOutline(note);
      await page.keyboard.press("Space");
      await expect(textarea).toBeFocused();
      await tab(cards.nth(1).getByRole("slider"));
      await tab(cards.nth(1).getByRole("button"));
      await note.click();
      await surfaceMatchesComposer(textarea, "::after");

      await edit.click();
      const cancel = panel.getByRole("button", { name: "Cancel" });
      const save = panel.getByRole("button", { name: "Save" });
      const add = panel.getByRole("button", { name: "Add scale" });
      await expect(cancel).toBeFocused();
      await noOutline(cancel);
      await page.keyboard.press("Shift+Tab");
      await expect(expand).toBeFocused();
      await tab(cancel);
      await keyboardOutline(cancel);
      await tab(save);
      await keyboardOutline(save);
      for (const card of await cards.all()) {
        const grip = card.getByRole("button", { name: /^Move / });
        const name = card.getByRole("textbox", { name: "Scale name" });
        const fields = await card.getByRole("spinbutton").all();
        const trash = card.getByRole("button", { name: "Remove scale" });
        await tab(grip);
        await keyboardOutline(grip);
        await tab(name);
        await surfaceMatchesComposer(name);
        for (const field of fields) {
          await tab(field);
          await surfaceMatchesComposer(field);
        }
        await tab(trash);
        await keyboardOutline(trash);
        await page.keyboard.press("Enter");
        const confirm = card.getByRole("button", {
          name: "Confirm delete scale",
        });
        await expect(confirm).toBeFocused();
        await keyboardOutline(confirm);
        await page.keyboard.press("Escape");
        await expect(trash).toBeFocused();
      }
      await tab(add);
      await keyboardOutline(add);
      await page.keyboard.press("Tab");
      expect(
        await panel.evaluate((element) =>
          element.contains(document.activeElement),
        ),
      ).toBe(false);

      const card = cards.first();
      const name = card.getByRole("textbox", { name: "Scale name" });
      const from = card.getByRole("spinbutton", { name: "From" });
      const trash = card.getByRole("button", { name: "Remove scale" });
      const grip = card.getByRole("button", { name: /^Move / });
      await name.click();
      await surfaceMatchesComposer(name);
      await screenshot(card, "name-focus");
      const namePill = name.locator("..");
      const numberPill = from.locator("..");
      for (const property of [
        "height",
        "border-radius",
        "font-size",
        "line-height",
      ]) {
        await expect(numberPill).toHaveCSS(
          property,
          await namePill.evaluate(
            (element, property) =>
              getComputedStyle(element).getPropertyValue(property),
            property,
          ),
        );
      }
      const nameBox = (await namePill.boundingBox())!;
      for (const control of [grip, trash]) {
        const box = (await control.boundingBox())!;
        expect(box.y + box.height / 2).toBe(nameBox.y + nameBox.height / 2);
      }
      await card.locator("[data-scale-track]").click();
      await screenshot(card, "edit-row-heights");
      await numberPill.click({ position: { x: 8, y: 12 } });
      await expect(from).toBeFocused();
      await surfaceMatchesComposer(from);
      await screenshot(card, "number-focus");
      await page.keyboard.type("2");
      await expect(from).toHaveValue("2");
      await from.click();
      await page.keyboard.type("3");
      await expect(from).toHaveValue("3");
      await grip.click();
      await noOutline(grip);
      await trash.click();
      await noOutline(
        card.getByRole("button", { name: "Confirm delete scale" }),
      );
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(edit).toBeFocused();
      await keyboardOutline(edit);
      await expect(track).toHaveAttribute("aria-valuemin", "1");

      await edit.click();
      await name.fill("Revised assessment");
      await name.press("Enter");
      await expect(
        panel.getByRole("slider", { name: "Revised assessment score" }),
      ).toBeVisible();
      await expect(edit).toBeFocused();

      await edit.click();
      await add.click();
      await noOutline(add);
      await expect(cards.last().getByRole("textbox")).toBeFocused();
      await cards.last().getByRole("spinbutton", { name: "Step" }).fill("0");
      await save.click();
      await expect(save).toBeFocused();
      await noOutline(save);
      await cancel.click();
      await expect(edit).toBeFocused();
      await noOutline(edit);
    });
  }
});

test("Reviewer titles follow the pane starts and controls stay at the workspace edges", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=focus");
  await page.getByRole("button", { name: "Choose editor app" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByText("Open In", { exact: true })).toBeVisible();
  const authorApps = await menu.getByRole("menuitem").allTextContents();
  expect(authorApps).toEqual(["Finder", "VS Code"]);

  const editorOpens: unknown[] = [];
  await page.exposeFunction("recordReviewerEditorOpen", (args: unknown) => {
    editorOpens.push(args);
  });
  await page.goto("/?debug=reviewer-workspace&demo=all&externalEditors");
  const header = page.locator("[data-workspace-titlebar]");
  const view = (name: string) => page.getByRole("tab", { name, exact: true });
  const home = header.getByRole("button", { name: "Close project" });
  const switcher = header.getByRole("tablist", { name: "Workspace view mode" });
  const openIn = header.locator(".external-app-selector");
  const gitControls = header.locator("[data-workspace-header-git]");
  const chooseEditor = openIn.getByRole("button", {
    name: "Choose editor app",
  });
  const read = header.getByRole("combobox", { name: "Viewed file" });
  const write = header.getByRole("combobox", { name: "Writing file" });
  const previousFile = header.getByRole("button", { name: "Previous file" });
  const stage = header.locator("[data-review-stage-title]").locator("..");
  const left = page.locator('[data-panel-id="reviewer-file"]');
  const right = (mode: string) =>
    page.locator(
      mode === "Guided"
        ? '[data-panel-id="reviewer-discussion"]'
        : '[data-panel-id="reviewer-editor"]',
    );
  const layout = page.locator("[data-workspace-layout-animating]");
  const shots = "../../output/worker-reports/514";
  const capture = async (name: string, directory = shots) => {
    if (await read.isVisible()) {
      const canvas = left.locator("canvas[data-pdf-rendered-scale]").first();
      const zoom = left.getByRole("textbox", { name: "Zoom percentage" });
      await expect(canvas).toBeVisible();
      await expect
        .poll(async () => {
          const rendered = Number(
            await canvas.getAttribute("data-pdf-rendered-scale"),
          );
          return Math.abs(rendered * 100 - parseFloat(await zoom.inputValue()));
        })
        .toBeLessThan(2);
    }
    await page.mouse.move(5, 5);
    await page.screenshot({
      path: `${directory}/${name}.png`,
      animations: "disabled",
    });
  };
  const drag = (locator: Locator) =>
    locator.evaluate((node) =>
      getComputedStyle(node).getPropertyValue("-webkit-app-region"),
    );
  await addReviewedPdf(page, "supplement.pdf");
  await page.evaluate(() => {
    const browser = window as Window & {
      __TAURI_INTERNALS__: BrowserHarness;
      recordReviewerEditorOpen: (args: unknown) => Promise<void>;
    };
    const harness = browser.__TAURI_INTERNALS__;
    const invoke = harness.invoke;
    harness.invoke = (command, args, options) =>
      command === "open_in_editor"
        ? browser.recordReviewerEditorOpen(args)
        : invoke(command, args, options);
  });
  const finder = openIn.getByRole("button", { name: "Open in Finder" });
  const projectPath = "/tmp/reviewer-workspace-harness";
  const finderTarget = (filePath: string) => ({
    editorId: "finder",
    projectPath,
    filePath,
  });
  await finder.click();
  await expect.poll(() => editorOpens).toEqual([finderTarget("paper.pdf")]);
  await header.getByRole("button", { name: "Next file" }).click();
  await expect(read).toContainText("supplement.pdf");
  await finder.click();
  await expect
    .poll(() => editorOpens)
    .toEqual([finderTarget("paper.pdf"), finderTarget("supplement.pdf")]);
  await previousFile.click();
  await view("Artisan").click();
  await expect(view("Artisan")).toHaveAttribute("aria-selected", "true");
  await finder.click();
  await expect
    .poll(() => editorOpens.at(-1))
    .toEqual({ editorId: "finder", projectPath });

  const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
  const paperRow = sidebar.locator('[data-sidebar-file-id="paper.pdf"]');
  const supplementRow = sidebar.locator(
    '[data-sidebar-file-id="supplement.pdf"]',
  );
  const verifyFileColors = async (color: string) => {
    for (const [row, marker, name] of [
      [paperRow, "Main", "paper"],
      [supplementRow, "2", "supplement"],
    ] as const) {
      await expect(row.locator("svg").first()).toHaveCSS("color", color);
      await expect(row.getByText(marker, { exact: true })).toHaveCSS(
        "color",
        color,
      );
      await expect(row.getByText(name, { exact: true })).toHaveCSS(
        "color",
        color,
      );
      await expect(row.getByText(".pdf", { exact: true })).toHaveCSS(
        "color",
        color,
      );
      await row.hover();
      await expect(row.getByText(name, { exact: true })).toHaveCSS(
        "color",
        color,
      );
    }
  };
  await view("Artisan").click();
  await verifyFileColors("rgb(3, 105, 161)");
  const switchWidth = (await switcher.boundingBox())!.width;

  const animateSidebar = async (action: "Hide" | "Show") => {
    const frames = await header.evaluate(async (bar, action) => {
      const control = bar.querySelector('[aria-label="Workspace view mode"]')!;
      const rightGroup = bar.querySelector("[data-workspace-header-git]")!;
      const layout = document.querySelector(
        "[data-workspace-layout-animating]",
      )!;
      const toggle = bar.querySelector<HTMLButtonElement>(
        `[aria-label="${action} right sidebar"]`,
      )!;
      const sample = () => ({
        edge: layout.getBoundingClientRect().right,
        switchEnd: control.getBoundingClientRect().right,
        limit: rightGroup.getBoundingClientRect().left - 8,
      });
      const frames = [sample()];
      toggle.click();
      const end = performance.now() + 400;
      do {
        await new Promise((resolve) =>
          requestAnimationFrame(() => setTimeout(resolve, 0)),
        );
        frames.push(sample());
      } while (performance.now() < end);
      return frames;
    }, action);
    const starts = Math.min(frames[0].edge, frames.at(-1)!.edge);
    const ends = Math.max(frames[0].edge, frames.at(-1)!.edge);
    expect(
      frames.filter(({ edge }) => edge > starts + 5 && edge < ends - 5).length,
    ).toBeGreaterThan(1);
    for (const { edge, switchEnd, limit } of frames) {
      expect(Math.abs(switchEnd - Math.min(edge, limit))).toBeLessThanOrEqual(
        1,
      );
    }
  };

  for (const mode of ["Guided", "Freeform"] as const) {
    const modeTab = view(reviewerModeLabels[mode]);
    await modeTab.click();
    await expect(modeTab).toBeEnabled();
    if (mode === "Freeform") {
      await sidebar
        .getByRole("button", { name: "notes.md", exact: true })
        .click();
    } else {
      await expect(gitControls).toHaveCount(0);
    }
    const readingStart = previousFile;
    const writingTitle = mode === "Guided" ? stage : write;
    for (const width of [1440, 1140]) {
      await page.setViewportSize({ width, height: 900 });
      for (const collapsed of [false, true]) {
        const sidebarToggle = header.getByRole("button", {
          name: collapsed ? "Show right sidebar" : "Hide right sidebar",
        });
        const sampleMotion = width === 1440 && mode === "Freeform";
        if (collapsed) {
          if (sampleMotion) await animateSidebar("Hide");
          else
            await header
              .getByRole("button", { name: "Hide right sidebar" })
              .click();
        }
        for (const name of ["Split", "Paper", "Review"]) {
          await view(name).click();
          await expect(layout).toHaveAttribute(
            "data-workspace-layout-animating",
            "false",
          );
          const showRead = name !== "Review";
          const showWrite = name !== "Paper";
          if (showRead) await expect(read).toBeVisible();
          else await expect(read).toBeHidden();
          if (showWrite) await expect(writingTitle).toBeVisible();
          else await expect(writingTitle).toBeHidden();
          const finalTitle = showWrite ? writingTitle : read;
          await expect(async () => {
            const [
              homeBox,
              viewBox,
              gitBox,
              openBox,
              sidebarBox,
              headerBox,
              panelBox,
              titleBox,
            ] = await Promise.all([
              home.boundingBox(),
              switcher.boundingBox(),
              mode === "Freeform" ? gitControls.boundingBox() : null,
              openIn.boundingBox(),
              sidebarToggle.boundingBox(),
              header.boundingBox(),
              (showWrite ? right(mode) : left).boundingBox(),
              finalTitle.boundingBox(),
            ]);
            const homeEnd = homeBox!.x + homeBox!.width;
            expect(homeEnd).toBeLessThan(titleBox!.x);
            expect(
              await header
                .getByRole("button")
                .first()
                .getAttribute("aria-label"),
            ).toBe("Close project");
            if (showRead) {
              const start = (await readingStart.boundingBox())!.x;
              expect(Math.abs(start - homeEnd - 8)).toBeLessThanOrEqual(1);
            }
            if (showWrite)
              expect(
                Math.abs(titleBox!.x - Math.max(panelBox!.x, homeEnd + 8)),
              ).toBeLessThanOrEqual(1);
            const viewEnd = viewBox!.x + viewBox!.width;
            const workspaceEnd = panelBox!.x + panelBox!.width;
            if (collapsed) {
              expect(
                Math.abs(width - workspaceEnd - headerBox!.x),
              ).toBeLessThanOrEqual(1);
            }
            const nextControl = gitBox ?? openBox!;
            expect(
              Math.abs(viewEnd - Math.min(workspaceEnd, nextControl.x - 8)),
            ).toBeLessThanOrEqual(1);
            expect(viewBox!.width).toBe(switchWidth);
            expect(viewEnd).toBeLessThan(nextControl.x);
            if (mode === "Freeform") {
              expect(
                Math.abs(openBox!.x - gitBox!.x - gitBox!.width - 8),
              ).toBeLessThanOrEqual(1);
            }
            expect(
              Math.abs(sidebarBox!.x - openBox!.x - openBox!.width - 8),
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(
                sidebarBox!.x +
                  sidebarBox!.width -
                  headerBox!.x -
                  headerBox!.width,
              ),
            ).toBeLessThanOrEqual(1);

            const emptyX = (titleBox!.x + titleBox!.width + viewBox!.x) / 2;
            expect(
              await header.evaluate((node, x) => {
                const { top, height } = node.getBoundingClientRect();
                const hit = document.elementFromPoint(x, top + height / 2);
                return (
                  hit?.closest("[data-window-drag-region]") === node &&
                  !hit.closest("button, input, select, textarea, a")
                );
              }, emptyX),
            ).toBe(true);
          }).toPass({ timeout: 5_000 });
          expect(await drag(header)).toBe("drag");
          expect(await drag(view("Paper"))).toBe("no-drag");
          expect(await drag(home)).toBe("no-drag");
          expect(await drag(chooseEditor)).toBe("no-drag");
          expect(await drag(finder)).toBe("no-drag");
          expect(await drag(sidebarToggle)).toBe("no-drag");
          if (showRead) expect(await drag(read)).toBe("no-drag");
          if (showWrite && mode === "Freeform")
            expect(await drag(write)).toBe("no-drag");
          if (width === 1440 && !collapsed) {
            await capture(`${mode.toLowerCase()}-${name.toLowerCase()}`);
          } else if (width === 1440 && mode === "Freeform") {
            await capture(
              `${name.toLowerCase()}-collapsed`,
              "../../output/worker-reports/515",
            );
          }
        }
        if (collapsed) {
          if (sampleMotion) await animateSidebar("Show");
          else
            await header
              .getByRole("button", { name: "Show right sidebar" })
              .click();
        }
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await view("Split").click();
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  await chooseEditor.click();
  await expect(menu.getByText("Open In", { exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(authorApps);
  await capture("open-in-menu");
  await menu.getByRole("menuitem", { name: "VS Code" }).click();
  await expect(
    openIn.getByRole("button", { name: "Open in VS Code" }),
  ).toBeVisible();
  await expect
    .poll(() => editorOpens.at(-1))
    .toEqual({
      editorId: "vscode",
      projectPath,
      filePath: "notes.md",
    });
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    document.documentElement.classList.replace("light", "dark");
    localStorage.setItem("theme", "dark");
  });
  await verifyFileColors("rgb(56, 189, 248)");
});
