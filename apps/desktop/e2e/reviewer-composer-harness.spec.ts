import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import type {
  AgentWorkspaceMode,
  AgentWorkspaceSession,
} from "../src/renderer/lib/agent-workspace";
import type {
  ReviewAction,
  ReviewWorkflow,
} from "../src/renderer/lib/reviewer-workflow";
import { saveEvidence } from "./evidence";

const reviewerModeLabels = { Guided: "Duet", Freeform: "Artisan" };
const stageDrawer = (page: Page) => page.locator("[data-chat-drawer-panel]");
const stageComposer = (page: Page) =>
  stageDrawer(page).locator("textarea[data-chat-composer-input]");
const stageReply =
  "The point is clear. Consider making the reasoning more specific.";
const summaryDraft =
  "The paper evaluates a document analysis method across several datasets.";
const stagePrompt = "Check my draft against the paper and explain any issues.";
const stageTitle = "Check my draft against the paper and exp...";
const ownedSummaryProposal = [
  "This wording came from the agent draft.",
  "The evaluation cost is unclear.",
];

async function captureChatPolish(page: Page, name: string) {
  const directory = process.env.CATALEX_485_CHAT_POLISH_ARTIFACTS;
  if (!directory) return;
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await page.mouse.move(4, 4);
  await saveEvidence(page, {
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

async function captureNanoControls(page: Page, name: string) {
  const directory = process.env.CATALEX_485_NANO_CONTROLS_ARTIFACTS;
  if (!directory) return;
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await page.mouse.move(4, 4);
  await saveEvidence(page, {
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

async function showStagePrompts(drawer: Locator) {
  await expect(drawer).toBeVisible();
  const show = drawer.getByRole("button", { name: /^Show prompt(s| cards)$/ });
  if (await show.isVisible()) await show.click();
}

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
      await saveEvidence(page, {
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
    const chatTitle = "Explain what the attached passage says i...";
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
        page.evaluate(() =>
          window
            .__reviewerRoundHarness!.savedChats()
            .find(({ reviewStage }) => reviewStage === "freeDiscussion"),
        ),
      )
      .toMatchObject({
        title: chatTitle,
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
    const evidencePath = process.env.CATALEX_485_3B_SCREENSHOT;
    await badge.getByRole("button", { name: "Remove context" }).click();
    if (evidencePath) {
      await page.mouse.move(4, 4);
      await saveEvidence(page, { path: evidencePath, animations: "disabled" });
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
      trace.getByLabel("Free Discussion: 1 chat · 1 exchange"),
    ).toBeVisible();
    await trace
      .getByRole("button", { name: "1 exchange", exact: true })
      .click();
    const record = trace.getByText(`Free Discussion · ${chatTitle}`);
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

test("a missing PDF reference opens its page and shows a toast", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&multipage&missingReference");
  await page
    .getByRole("button", { name: "Free Discussion", exact: true })
    .click();
  const input = freeDiscussionInput(page);
  await input.fill("What does the paper say about the datasets?");
  await input.press("Enter");

  const pdf = page.getByTestId("pdf-scroll-container");
  await expect(pdf.locator('[data-page-number="1"]')).toBeInViewport();
  await freeDiscussion(page)
    .getByRole("button", { name: "Show reference 1", exact: true })
    .click();

  await expect(
    pdf.locator('[data-page-number="4"] canvas[data-pdf-rendered-scale]'),
  ).toBeInViewport();
  await expect(
    page
      .locator(
        '[data-sonner-toaster][data-x-position="right"][data-y-position="bottom"]',
      )
      .getByText("Could not find this passage on page 4.", { exact: true }),
  ).toBeVisible();
  await expect(pdf.locator("[data-pdf-reference-highlight]")).toHaveCount(0);
});

async function captureLivePaperSelection(page: Page, name: string) {
  const directory = process.env.CATALEX_523B_ARTIFACTS;
  if (!directory) return;
  await page.mouse.move(4, 4);
  await saveEvidence(page, {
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
  await expect(stageComposer(page)).toBeEditable();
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
  await saveEvidence(page, {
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

test("Guided previews a pinned paper badge and clears its matching selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = stageDrawer(page);
  const input = stageComposer(page);
  const badge = drawer.getByRole("button", {
    name: /Show selection PDF.*paper\.pdf/,
  });
  const preview = page.locator("[data-pdf-reference-highlight]");
  await expect(input).toHaveAttribute("placeholder", /^Write with /);
  await selectReviewerPdfExcerpt(page);
  await expect(input).toHaveAttribute(
    "placeholder",
    "Ask about this selection…",
  );
  await badge.getByRole("button", { name: "Pin selection" }).click();
  await expect(badge).toHaveAttribute("data-selection-pinned", "true");
  await badge.hover();
  await expect(preview).toBeInViewport();
  await captureBadgePreview(page, "stage-paper-badge-preview");
  await page.mouse.move(5, 5);
  await expect(preview).toHaveCount(0);
  await badge.getByRole("button", { name: "Remove context" }).click();
  await expect(badge).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe("");
  await expect(input).toHaveAttribute("placeholder", /^Write with /);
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
    await expect(stageComposer(page)).toHaveCount(0);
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
  await saveEvidence(
    page,
    "../../output/worker-reports/524-b/round-switched.png",
  );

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
  const chat = page.getByRole("button", {
    name: "What is this round’s evaluation question...",
  });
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
    const newChat = row("New tab");
    const untitledChat = nav.getByRole("button", { name: /^New Chat\b/ });
    const shot = async (name: string) => {
      if (!process.env.CATALEX_519C_ARTIFACTS) return;
      await page.mouse.move(4, 4);
      await saveEvidence(page, {
        path: `${process.env.CATALEX_519C_ARTIFACTS}/${theme}-${name}.png`,
        animations: "disabled",
      });
    };

    await expect(nav.getByRole("button").first()).toHaveText("Free Discussion");
    await expect(free).not.toHaveAttribute("aria-description");
    await expect(summary).toHaveAttribute("aria-current", "step");
    const disclosure = row("Toggle Free Discussion chats");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(disclosure.locator(".lucide-chevron-right")).toBeVisible();
    await free.focus();
    await page.keyboard.press("Tab");
    await expect(disclosure).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(untitledChat).toHaveCount(0);
    await expect(summary).toHaveAttribute("aria-current", "step");
    if (theme === "light")
      await captureChatPolish(page, "free-discussion-empty");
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
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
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
    const chatTitle = "How did the authors evaluate their metho...";
    const firstChat = nav.getByRole("button", { name: chatTitle });
    await expect(untitledChat).toHaveCount(0);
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
            section.querySelector('nav [aria-label="New tab"] svg'),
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
    await expect(untitledChat).toHaveCount(0);
    await expect(disclosure.locator(".lucide-chevron-down")).toBeVisible();
    if (theme === "light")
      await captureChatPolish(page, "free-discussion-with-chats");
    await expect(pane.getByText(question, { exact: true })).toHaveCount(0);
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(firstChat).toHaveCount(0);
    await summary.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await free.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(untitledChat).toHaveCount(0);
    await newChat.focus();
    await page.keyboard.press("Tab");
    await expect(firstChat).toBeFocused();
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
    // Only the chat that received a message appears in the Trace.
    await expect(
      trace
        .getByRole("region", { name: "By section" })
        .getByLabel("Free Discussion: 1 chat · 1 exchange", { exact: true }),
    ).toBeVisible();
    await trace
      .getByRole("button", { name: "1 exchange", exact: true })
      .click();
    await expect(
      trace.getByText(`Free Discussion · ${chatTitle}`),
    ).toBeVisible();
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
    const exportReview = manager.getByRole("button", {
      name: "Export Full Review",
    });
    await exportReview.click();
    await expect(exportReview).toHaveAttribute("aria-pressed", "true");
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
        await saveEvidence(nav, `${artifacts}/${mode}-${frame}.png`);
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
  await saveEvidence(page, {
    path: test.info().outputPath(`${theme}-${state}.png`),
    animations: "disabled",
  });
}

async function captureSingleStage(page: Page, theme: string, state: string) {
  await page.mouse.move(5, 5);
  await saveEvidence(page, {
    path: fileURLToPath(
      new URL(
        `../../../output/playwright/476/${theme}-${state}.png`,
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
      await saveEvidence(bar, {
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
    await row("New tab").click();
    await expect(row("Free Discussion")).toHaveAttribute(
      "aria-current",
      "step",
    );
    await row("New tab").click();
    const untitled = nav.getByRole("button", { name: /^New Chat\b/ });
    await expect(untitled).toHaveCount(0);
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
      await expect
        .poll(async () => (await title.boundingBox())?.x ?? Number.NaN)
        .toBeCloseTo(titleStart, 0);
    }
    await expect(nextSection).toBeDisabled();
    for (const stage of stages.slice(0, -1).reverse()) {
      await previousSection.click();
      await expect(title).toHaveText(stage);
    }
    await expect(previousSection).toBeDisabled();
    await expect(untitled).toHaveCount(0);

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

test("Guided nano waits for a pause in a new draft", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const row = (name: string) =>
    page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name, exact: true });
  const title = page.locator("[data-review-stage-title]");
  const editor = page.getByRole("textbox", { name: "Review point" });
  const drawer = stageDrawer(page);
  const check = drawer.getByRole("button", {
    name: "Check my draft",
    exact: true,
  });
  const rewrite = drawer.getByRole("button", {
    name: "Suggest wording",
    exact: true,
  });
  const draft = "The appendix clarifies the evaluation.";
  await row("Other (Optional)").click();
  await expect(title).toHaveText("Other (Optional)");
  await expect(editor).toBeEditable();
  await expect(drawer).toHaveCount(0);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 100));

  await editor.fill("The appendix");
  await page.clock.runFor(400);
  await editor.fill(draft);
  await page.clock.runFor(799);
  await expect(drawer).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
  await expect(drawer).toHaveCSS("animation-name", "drawer-rise-reveal");
  await expect(check).toBeEnabled();
  await expect(rewrite).toBeEnabled();
  const height = await drawer.evaluate((panel) => panel.offsetHeight);

  await editor.fill("");
  await expect(drawer).toHaveCSS("animation-name", "workspace-drawer-tv-off");
  expect(await drawer.evaluate((panel) => panel.offsetHeight)).toBe(height);
  await expect(check).toBeVisible();
  await page.clock.runFor(230);
  await expect(drawer).toHaveCount(0);

  await editor.fill(draft);
  await row("Summary").click();
  await expect(title).toHaveText("Summary");
  await row("Other (Optional)").click();
  await expect(editor).toHaveText(draft);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
  await expect(drawer).toHaveCSS("animation-name", "none");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await editor.fill("");
  await expect(drawer).toHaveCount(0);
  await editor.fill(draft);
  await expect(drawer).toHaveCount(0);
  await page.clock.runFor(800);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
  await expect(drawer).toHaveCSS("animation-name", "none");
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
  const prompt = drawer.getByRole("button", {
    name: "Check my draft",
    exact: true,
  });
  const artifacts = process.env.CATALEX_538A_ARTIFACTS;
  const shot = async (name: string) => {
    if (!artifacts) return;
    await page.mouse.move(4, 4);
    await saveEvidence(page, {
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
        await saveEvidence(page, `${artifacts}/stuck-first-expanded-frame.png`);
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

test("Guided passes stage guidance once and sends the preset as an ordinary message", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace");
  const editor = page.getByRole("textbox", { name: "Review point" });
  await editor.fill(summaryDraft);
  const drawer = stageDrawer(page);
  await showStagePrompts(drawer);
  await drawer
    .getByRole("button", { name: "Check my draft", exact: true })
    .click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(drawer.getByText(stageReply)).toBeVisible();
  const chat = drawer.getByRole("button", {
    name: "Check my draft against the paper and exp...",
    exact: true,
  });
  await expect(chat).toBeVisible();
  await expect(stageComposer(page)).toBeEditable();
  await stageComposer(page).fill("Can you explain this in more detail?");
  await stageComposer(page).press("Enter");

  const requests = () =>
    page.evaluate(() => window.__reviewerRoundHarness!.runtimeRequests());
  await expect.poll(async () => (await requests()).length).toBe(2);
  const [first, second] = await requests();
  expect(first.reviewStage).toBe("summary");
  expect(first.prompt).toContain("Use the reviewer’s instructions.");
  expect(first.prompt).toContain("summary.md");
  expect(first.prompt).not.toContain(summaryDraft);
  expect(second.reviewStage).toBe("summary");
  expect(second.prompt).not.toContain("[Reviewer]");
  expect(second.prompt).toContain("Can you explain this in more detail?");
  await expect(chat).toBeVisible();
});

test("Guided nano keeps its selected model and permission for the first prompt and Half", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace&nano-models");
  await page.getByRole("textbox", { name: "Review point" }).fill(summaryDraft);
  const drawer = stageDrawer(page);
  const check = drawer.getByRole("button", {
    name: "Check my draft",
    exact: true,
  });
  const rewrite = drawer.getByRole("button", {
    name: "Suggest wording",
    exact: true,
  });
  const permission = drawer.getByRole("button", {
    name: "Permission",
    exact: true,
  });
  const model = drawer.getByRole("button", {
    name: "GPT-5.4 · Model settings",
    exact: true,
  });
  const newModel = drawer.getByRole("button", {
    name: "GPT-5.4-Mini · Model settings",
    exact: true,
  });
  await expect(model).toBeVisible();
  await expect(check).toBeEnabled();
  await page.evaluate(async () => {
    const codexSetupPath = "/src/renderer/stores/codex-setup-store.ts";
    const { useCodexSetupStore } = await import(codexSetupPath);
    useCodexSetupStore.setState({ models: [], modelsStatus: "loading" });
  });
  await expect(check).toBeDisabled();
  await expect(rewrite).toBeDisabled();
  await expect(
    drawer.getByRole("button", { name: "Loading models… · Model settings" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__reviewerRoundHarness!.runtimeRequests().length,
      ),
    )
    .toBe(0);
  await page.evaluate(async () => {
    const codexSetupPath = "/src/renderer/stores/codex-setup-store.ts";
    const { useCodexSetupStore } = await import(codexSetupPath);
    await useCodexSetupStore.getState().refreshModels();
  });
  const setCodexEnabled = (enabled: boolean) =>
    page.evaluate(async (enabled) => {
      const settingsPath = "/src/renderer/stores/settings-store.ts";
      const { useSettingsStore } = await import(settingsPath);
      useSettingsStore.getState().setProviderEnabled("codex", enabled);
    }, enabled);
  await setCodexEnabled(false);
  await expect(check).toBeDisabled();
  await expect(rewrite).toBeDisabled();
  await setCodexEnabled(true);
  await expect(check).toBeEnabled();
  const draft = "Keep this composer draft through the first prompt.";
  await page.evaluate(async (input) => {
    const storePath = "/src/renderer/stores/agent-chat-store.ts";
    const { useAgentChatStore } = await import(storePath);
    const store = useAgentChatStore.getState();
    const tab = store.tabs.find(({ id }) => id === store.activeTabId)!;
    store.saveDraft(tab.id, { ...tab.draft, input });
  }, draft);
  await permission.click();
  const permissions = page.getByRole("dialog", {
    name: "Permission",
    exact: true,
  });
  const askApproval = permissions.getByRole("button", {
    name: "Ask for approval",
    exact: true,
  });
  await askApproval.click();
  await expect(askApproval).toHaveAttribute("aria-pressed", "true");
  await permissions.press("Escape");
  await model.click();
  const models = page.getByRole("dialog", {
    name: "Model settings",
    exact: true,
  });
  await expect(models).toBeVisible();
  await captureNanoControls(page, "nano-model-menu");
  await models
    .getByRole("button", { name: "Reviewer harness model 2", exact: true })
    .click();
  await models.press("Escape");
  await expect(newModel).toBeVisible();
  await check.click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(drawer.getByText(stageReply)).toBeVisible();
  await expect(stageComposer(page)).toHaveValue(draft);
  const composer = drawer.locator("[data-chat-composer-surface]");
  await expect(
    composer.getByRole("button", {
      name: "GPT-5.4-Mini · Model settings",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    composer.getByRole("button", { name: "Permission", exact: true }),
  ).toHaveAttribute("aria-description", /Ask for approval/);
  expect(
    await page.evaluate(
      () => window.__reviewerRoundHarness!.runtimeRequests()[0],
    ),
  ).toMatchObject({
    reviewStage: "summary",
    model: "gpt-5.4-mini",
    permission: "on-request",
  });
});

test("Guided nano sends only the full draft and preserves selections for chat", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace");
  const editor = page.getByRole("textbox", { name: "Review point" });
  const drawer = stageDrawer(page);
  await editor.fill(summaryDraft);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");

  const excerpt = "Your abstract here.";
  await selectReviewRange(editor, 4, 9);
  await page.getByTestId("pdf-scroll-container").focus();
  await selectReviewerPdfExcerpt(page, excerpt);
  await expect(
    page
      .locator("[data-selection-toolbar]")
      .getByRole("button", { name: "Comment", exact: true }),
  ).toBeVisible();
  await expect(drawer.locator("[data-context-row-shell]")).toHaveCount(0);
  await expect(stageComposer(page)).toHaveCount(0);
  await captureStageSelection(page, "nano-no-badge");
  await drawer
    .getByRole("button", { name: "Check my draft", exact: true })
    .click();

  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(drawer.getByText(stageReply)).toBeVisible();
  const request = await page.evaluate(
    () => window.__reviewerRoundHarness!.runtimeRequests()[0],
  );
  expect(request.reviewStage).toBe("summary");
  expect(request.prompt).toContain(stagePrompt);
  expect(request.prompt).toContain("summary.md");
  expect(request.prompt).not.toContain(excerpt);
  expect(request.prompt).not.toContain("[Selected text]");
  expect(
    await page.evaluate(() => window.__reviewerHarness!.load().steps[0].text),
  ).toBe(summaryDraft);
  await expect(
    drawer
      .locator("[data-chat-composer-surface]")
      .getByRole("button", { name: /Show selection PDF.*paper\.pdf/ }),
  ).toHaveAttribute("data-selection-pinned", "false");
  await expect(
    drawer.getByRole("button", { name: "Show selection @Summary:1:5-1:10" }),
  ).toHaveAttribute("data-selection-pinned", "false");
  await captureStageSelection(page, "with-pdf-badge");
});

async function captureStageSelection(page: Page, name: string) {
  const directory = process.env.CATALEX_485_STAGE_SELECTION_ARTIFACTS;
  if (!directory) return;
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await page.mouse.move(4, 4);
  await saveEvidence(page, {
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

test("Guided stage selection uses shared badges and sends the unsaved range", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = stageDrawer(page);
  const editor = page.getByRole("textbox", { name: "Review point" });
  const select = (start: number, end: number) =>
    selectReviewRange(editor, start, end);
  const badge = drawer.getByRole("button", {
    name: "Show selection @Summary:2:1-2:17",
  });
  const draft = `${summaryDraft}\nSelected wording stays tied to this edit.`;
  const start = summaryDraft.length + 1;
  await editor.fill(draft);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
  await select(start, start + 16);
  await expect(badge).toHaveAttribute("data-selection-pinned", "false");
  await captureStageSelection(page, "mini-badge");
  await select(start, start);
  await expect(badge).toHaveCount(0);

  await select(start, start + 16);
  await badge.getByRole("button", { name: "Pin selection" }).click();
  await select(start, start);
  await expect(badge).toHaveAttribute("data-selection-pinned", "true");
  await badge.hover();
  await expect(editor.locator(".cm-selectionChipPreview")).toHaveText(
    "Selected wording",
  );
  await badge.click();
  await badge.getByRole("button", { name: "Remove context" }).click();
  await expect(badge).toHaveCount(0);

  await drawer.getByRole("button", { name: "Toggle drawer" }).click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await select(start, start + 16);
  await expect(badge).toHaveAttribute("data-selection-pinned", "false");
  await captureStageSelection(page, "half-badge");

  const question = "Can you clarify the selected wording?";
  const input = stageComposer(page);
  await input.fill(question);
  await input.press("Enter");
  const messages = drawer.locator("[data-chat-messages]");
  await expect(messages.getByText(question, { exact: true })).toBeVisible();
  const sentBadge = messages.getByText("@Summary:2:1-2:17", { exact: true });
  await expect(sentBadge).toBeVisible();
  await expect(messages.getByText(stageReply)).toBeVisible();
  await sentBadge.scrollIntoViewIfNeeded();
  await expect(sentBadge).toBeInViewport({ ratio: 1 });
  await captureStageSelection(page, "sent-message");
  expect(
    await page.evaluate(
      () => window.__reviewerRoundHarness!.runtimeRequests().at(-1)?.prompt,
    ),
  ).toContain(
    "[Selected text]\nFile: summary.md\nRange: line 2, column 1 to line 2, column 17\nText:\nSelected wording",
  );
  expect(
    await page.evaluate(() => window.__reviewerHarness!.load().steps[0].text),
  ).toBe(draft);
  await expect(badge).toHaveCount(0);

  const stage = (name: string) =>
    page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name, exact: true });
  await select(start, start + 16);
  await expect(badge).toBeVisible();
  await stage("Weak Points").click();
  await expect(badge).toHaveCount(0);
  await stage("Summary").click();
  await expect(badge).toHaveCount(0);
  await select(start, start + 16);
  await expect(badge).toBeVisible();
  await page
    .getByRole("button", { name: "Review rounds", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Manage review rounds" })
    .getByRole("checkbox", { name: "Earlier round", exact: true })
    .check();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(stage("Free Discussion")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(
    page.getByRole("button", { name: /Show selection @Summary/ }),
  ).toHaveCount(0);
});

for (const theme of ["light", "dark"]) {
  test(`Guided nano hands off to Half and keeps Files in Freeform in ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&nano-models");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const drawer = stageDrawer(page);
    const message = stageComposer(page);
    const check = drawer.getByRole("button", {
      name: "Check my draft",
      exact: true,
    });
    const rewrite = drawer.getByRole("button", {
      name: "Suggest wording",
      exact: true,
    });
    const permission = drawer.getByRole("button", {
      name: "Permission",
      exact: true,
    });
    const model = drawer.getByRole("button", {
      name: "GPT-5.4 · Model settings",
      exact: true,
    });
    await expect(
      page.getByRole("textbox", { name: "Review point" }),
    ).toBeEditable();
    await expect(drawer).toHaveCount(0);
    if (theme === "light") await captureChatPolish(page, "empty-stage");
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill(summaryDraft);
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 800, height: 660 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
      await expect(message).toHaveCount(0);
      await expect(drawer.getByRole("button")).toHaveCount(4);
      await expect(
        drawer.locator(
          "[data-composer-submit], [data-composer-shortcuts], [data-chat-display]",
        ),
      ).toHaveCount(0);
      await expect(check).toBeEnabled();
      await expect(rewrite).toBeEnabled();
      await expect(permission).toBeInViewport({ ratio: 1 });
      await expect(model).toBeInViewport({ ratio: 1 });
      await expect(
        drawer.getByRole("group", { name: "Suggested prompts" }),
      ).toHaveCSS("border-top-width", "1px");
      if (viewport.width === 1440) {
        // Separate boundingBox calls can span frames of the drawer's rise.
        await expect(drawer).toHaveCSS("animation-name", "none");
        const boxes = await Promise.all(
          [check, rewrite, permission, model].map((button) =>
            button.boundingBox(),
          ),
        );
        for (const [index, box] of boxes.entries()) {
          expect(box!.y + box!.height / 2).toBeCloseTo(
            boxes[0]!.y + boxes[0]!.height / 2,
            0,
          );
          if (index > 0) expect(box!.x).toBeGreaterThan(boxes[index - 1]!.x);
        }
        await captureNanoControls(
          page,
          theme === "light" ? "nano-controls" : "nano-controls-dark",
        );
      } else if (theme === "light") {
        await captureNanoControls(page, "nano-narrow");
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const chrome = drawer.locator("[data-drawer-chrome]");
    await expect(chrome).toHaveCSS("opacity", "0");
    await expect(drawer).toHaveCSS("animation-name", "none");
    const nanoHeight = await drawer.evaluate((panel) => panel.offsetHeight);
    const handoff = await drawer.evaluate(async (panel) => {
      const chrome = panel.querySelector("[data-drawer-chrome]")!;
      const nano = panel.querySelector("[data-mini-chat-bar]")!;
      const measurements = new Promise<{
        height: number;
        opacity: number;
        retained: boolean;
      }>((resolve) => {
        chrome.addEventListener(
          "transitionrun",
          () => {
            const animations = [panel, chrome].flatMap((node) =>
              node.getAnimations(),
            );
            for (const animation of animations) {
              animation.pause();
              animation.currentTime = 0;
            }
            const height = panel.getBoundingClientRect().height;
            for (const animation of animations) animation.currentTime = 75;
            const opacity = Number(getComputedStyle(chrome).opacity);
            for (const animation of animations) animation.finish();
            resolve({ height, opacity, retained: nano.isConnected });
          },
          { once: true },
        );
      });
      panel
        .querySelector<HTMLButtonElement>('[aria-label="Check my draft"]')!
        .click();
      return measurements;
    });
    expect(handoff.retained).toBe(true);
    expect(handoff.height).toBeCloseTo(nanoHeight, 0);
    expect(handoff.opacity).toBeGreaterThan(0);
    expect(handoff.opacity).toBeLessThan(1);
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    await expect(drawer.getByText(stageReply)).toBeVisible();
    await expect(message).toBeEditable();
    if (theme === "light") await captureChatPolish(page, "after-prompt-half");
    await expect(
      drawer.getByRole("button", { name: "Session history" }),
    ).toBeVisible();
    await expect(drawer.getByRole("button", { name: "New tab" })).toBeVisible();
    await showStagePrompts(drawer);
    await expect(
      drawer.getByRole("button", { name: "Check my draft", exact: true }),
    ).toContainText("Checks your text against the paper.");
    await expect(
      drawer.getByRole("button", { name: "Suggest wording", exact: true }),
    ).toContainText("Proposes wording that keeps your position and voice.");
    await selectDrawerSize(drawer, "Mini");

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
    await saveEvidence(sidebar, testInfo.outputPath("guided-sidebar.png"));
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
      await saveEvidence(page, {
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

test("Guided Mini opens Half immediately with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = stageDrawer(page);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
  await drawer.getByRole("button", { name: "Toggle drawer" }).click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(
    drawer.getByRole("button", { name: "Session history" }),
  ).toBeVisible();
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

test("Guided keeps its prompt shelf preference through a new chat and reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = stageDrawer(page);
  const button = (name: string) =>
    drawer.getByRole("button", { name, exact: true });
  const input = stageComposer(page);
  await selectDrawerSize(drawer, "Half");
  await showStagePrompts(drawer);
  await button("All prompts").click();
  await page.getByRole("menuitemcheckbox", { name: "Pin prompt bar" }).click();
  const newTab = button("New tab");
  const emptyTab = drawer.locator("[data-new-chat-tab]");
  await expect(emptyTab).toHaveCount(0);
  await expect(newTab).toBeEnabled();
  await newTab.click();
  await expect(emptyTab).toHaveText("New Chat");
  await expect(newTab).toBeDisabled();
  await expect(input).toBeEditable();
  await input.fill("What could the authors clarify?");
  await input.press("Enter");
  await expect(
    drawer.getByText("What could the authors clarify?", { exact: true }),
  ).toBeVisible();
  await expect(newTab).toBeEnabled();
  await expect(button("Unpin and collapse")).toBeVisible();
  await page.reload();
  await expect(button("Unpin and collapse")).toBeVisible();
  await button("Unpin and collapse").click();
  await expect(button("Show prompt cards")).toBeVisible();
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

test("Trace prints the output with folded details expanded", async ({
  page,
}) => {
  let printCalls = 0;
  let finishPrint = () => {};
  await page.exposeFunction("mockPrint", () => {
    printCalls += 1;
    return new Promise<void>((resolve) => {
      finishPrint = resolve;
    });
  });
  await page.addInitScript(() => {
    window.print = () =>
      (window as Window & { mockPrint: () => void }).mockPrint();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");

  const sidebar = page.locator('aside[aria-label="Review sidebar"]');
  await sidebar.getByRole("button", { name: "Trace", exact: true }).click();
  const exportButton = page.getByRole("button", { name: "Export Trace" });
  const printButton = page.getByRole("button", { name: "Print Trace" });
  const header = page.locator(
    '[data-review-card="output"] [data-workspace-panel-header]',
  );
  const summary = page
    .getByRole("article", { name: "Trace disclosure" })
    .getByRole("button", { name: /^Summary .*exchange/ });
  const details = summary.locator("..").getByText("First draft: Reviewer");
  await expect(header).toBeVisible();
  await expect(printButton).toBeVisible();
  const exportBounds = await exportButton.boundingBox();
  const printBounds = await printButton.boundingBox();
  expect(printBounds!.x).toBeGreaterThan(exportBounds!.x + exportBounds!.width);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(details).toBeHidden();

  await printButton.click();
  await expect.poll(() => printCalls).toBe(1);
  try {
    await page.emulateMedia({ media: "print" });
    await expect(sidebar).toBeHidden();
    await expect(header).toBeHidden();
    await expect(details).toBeVisible();
  } finally {
    finishPrint();
    await page.emulateMedia({ media: "screen" });
  }
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(details).toBeHidden();
  await expect(printButton).toBeEnabled();
});

test("Empty review rounds export Trace and enable Full Review when text exists", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  await page.waitForFunction(() => !!window.__reviewerHarness);
  await page.evaluate(() => {
    const harness = window.__reviewerHarness!;
    const workflow = harness.load();
    for (const step of workflow.steps) step.text = "";
    harness.replace(workflow);
  });
  const nav = page.getByRole("navigation", { name: "Review steps" });
  const row = (name: string) => nav.getByRole("button", { name, exact: true });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const emptyHint = "Write something in a review section to export.";
  const reviewExport = button("Export Full Review");
  const traceExport = button("Export Trace");
  const toasts = page.locator("[data-sonner-toast]");

  await row("Full Review").click();
  await expect(reviewExport).toBeDisabled();
  await reviewExport.locator("..").focus();
  await expect(page.getByRole("tooltip")).toHaveText(emptyHint);
  await expect(row("Full Review")).toHaveAccessibleDescription("Locked");
  await row("Trace").click();
  await expect(row("Trace")).toHaveAccessibleDescription("Locked");
  await traceExport.click();
  await expect(traceExport).toBeEnabled();
  await expect(toasts).toHaveCount(0);

  await row("Summary").click();
  await page.getByRole("textbox", { name: "Review point" }).fill(summaryDraft);
  await button("Review rounds").click();
  await page.getByRole("checkbox", { name: "Earlier round" }).check();
  await expect(reviewExport).toBeDisabled();
  await expect(reviewExport).toHaveAttribute("title", emptyHint);
  await traceExport.click();
  await button("Continue").click();
  await expect(traceExport).toBeEnabled();
  await expect(toasts).toHaveCount(0);

  await page.getByRole("checkbox", { name: "Earlier round" }).uncheck();
  await page.getByRole("checkbox", { name: "Initial review" }).check();
  await expect(reviewExport).toBeEnabled();
  await expect(reviewExport).toHaveAttribute(
    "title",
    /^Export Full Review\. Still empty: /,
  );
  await reviewExport.click();
  await button("Continue").click();
  await expect(toasts).toHaveText(/^Still empty: /);
  const exports = await page.evaluate(
    () => window.__reviewerHarness!.inspect().exports,
  );
  expect(exports.map(({ kind }) => kind)).toEqual(["trace", "trace", "review"]);
  expect(exports[2].content).toContain(summaryDraft);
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
      workflow.steps.find(({ id }) => id === "questions")!.text = "";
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
        await saveEvidence(page, {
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
    await expect(button("Export Full Review")).toBeEnabled();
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
    await button("Export Full Review").focus();
    const gaps = "Still empty: Questions, Confidence score";
    await expect(tooltip).toHaveText(`Export Full Review. ${gaps}`);
    await shot("partial-export-hint");
    await page.evaluate(() => {
      const harness = (
        window as Window & { __TAURI_INTERNALS__: BrowserHarness }
      ).__TAURI_INTERNALS__;
      const invoke = harness.invoke;
      harness.invoke = async (command, args, options) => {
        if (command !== "desktop:reviewer:export")
          return invoke(command, args, options);
        harness.invoke = invoke;
        return false;
      };
    });
    await button("Export Full Review").click();
    await expect(button("Export Full Review")).toBeEnabled();
    const exportToast = page.locator("[data-sonner-toast]");
    await expect(exportToast).toHaveCount(0);
    await button("Export Full Review").click();
    await expect(exportToast).toHaveText(gaps);
    await shot("partial-export-toast");
    expect(
      await page.evaluate(() => window.__reviewerHarness!.inspect().exports[0]),
    ).toEqual({
      kind: "review",
      content: await page.evaluate(
        () => window.__reviewerHarness!.load().outputs!.review,
      ),
    });

    await row("Weak Points").click();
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
    await expect(button("Export Trace")).toBeEnabled();
    await button("Export Trace").focus();
    await expect(tooltip).toHaveText("Export Trace");
    await button("Export Trace").click();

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
      .toEqual(["review", "trace", "review", "trace"]);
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

const traceArtifacts = process.env.CATALEX_485_3C_3C_ARTIFACTS;

async function captureTrace(page: Page, name: string) {
  if (!traceArtifacts) return;
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await mkdir(traceArtifacts, { recursive: true });
  await page.mouse.move(4, 4);
  await saveEvidence(page, {
    path: `${traceArtifacts}/trace-${name}.png`,
    animations: "disabled",
  });
}

for (const theme of ["light", "dark"]) {
  test(`Guided Trace discloses settled wording and fits in Split in ${theme}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    const stage = (name: string) =>
      page
        .getByRole("navigation", { name: "Review steps" })
        .getByRole("button", { name, exact: true });
    await stage("Trace").click();
    const trace = page.getByRole("article", { name: "Trace disclosure" });
    const statement = trace.getByRole("region", { name: "Statement" });
    const sections = trace.getByRole("region", { name: "By section" });
    const row = (name: string) =>
      sections.getByRole("button", { name: `${name} 1 chat · 1 exchange` });
    const summary = row("Summary");
    await expect(summary).toBeVisible();
    const grid = trace.getByRole("img", {
      name: /of 100 squares from accepted suggestions/,
    });
    await expect(grid.locator("[data-credited]")).toHaveCount(100);
    await expect(
      trace.getByText("Suggestions accepted", { exact: true }),
    ).toBeVisible();
    await expect(trace.getByText("2 of 3", { exact: true })).toBeVisible();
    const words = await trace
      .getByText(/words still in the review/)
      .innerText();
    await captureTrace(page, theme === "light" ? "top" : "top-dark");
    await summary.click();
    await expect(sections.getByText("First draft: Reviewer")).toHaveCount(1);
    await expect(sections.getByText("Codex", { exact: true })).toBeVisible();
    const accepted = sections.getByText("Suggest wording · accepted", {
      exact: true,
    });
    await expect(accepted).toBeVisible();
    await expect(sections.locator("mark").first()).toContainText("The results");
    if (theme === "light") {
      await sections.locator("[data-trace-pair]").scrollIntoViewIfNeeded();
      await captureTrace(page, "section-accepted");
      await summary.click();
      for (const [label, status, heading] of [
        [
          "Weak Points",
          "accepted, later rewritten",
          "Accepted wording no longer in the text",
        ],
        ["Questions", "declined", "Reviewer kept"],
      ]) {
        const trigger = row(label);
        await trigger.click();
        await expect(
          sections.getByText(`Suggest wording · ${status}`, { exact: true }),
        ).toBeVisible();
        await expect(
          sections.getByText(heading, { exact: true }),
        ).toBeVisible();
        await sections.locator("[data-trace-pair]").scrollIntoViewIfNeeded();
        await captureTrace(
          page,
          `section-${label === "Questions" ? "declined" : "rewritten"}`,
        );
        await trigger.click();
      }
    }
    await sections.getByRole("button", { name: "Expand all" }).click();
    await expect(sections.getByText("First draft: Reviewer")).toHaveCount(5);
    await sections.getByRole("button", { name: "Collapse all" }).click();
    await expect(sections.getByText("First draft: Reviewer")).toHaveCount(0);
    await expect(statement).toContainText(
      "I wrote the first draft of every section.",
    );
    await expect(statement).toContainText(
      "I accepted 2 of 3 recorded wording suggestions.",
    );
    if (theme === "light") {
      await page.setViewportSize({ width: 800, height: 660 });
      await trace.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect(grid).toBeInViewport();
      await expect
        .poll(() =>
          trace.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        )
        .toBeLessThanOrEqual(0);
      await captureTrace(page, "narrow");
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await statement.getByRole("button", { name: "Copy statement" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("I consulted an AI assistant (Codex) 5 times.");
    const record = trace.getByRole("region", { name: "Full record" });
    await record.getByRole("button", { name: "5 exchanges" }).click();
    await expect(
      record.getByText(/^Summary · Check my summary against the paper\./),
    ).toBeVisible();
    await expect(
      record
        .locator("blockquote")
        .filter({ hasText: "Check my summary against the paper." }),
    ).toBeVisible();
    await expect(
      record.getByText(/This is a useful point to include in your review/),
    ).toHaveCount(5);
    await expect(
      record.getByText(/Verified source|Offered wording/),
    ).toHaveCount(0);

    await page.getByRole("button", { name: "Export Trace" }).click();
    const markdown = await page.evaluate(
      () => window.__reviewerHarness!.inspect().exports.at(-1)?.content,
    );
    expect(markdown).toContain(
      "## Summary\n\n- First draft: Reviewer\n- 1 chat · 1 exchange",
    );
    expect(markdown).toContain(
      "### Summary · Check my summary against the paper.",
    );
    expect(markdown).toContain(
      `**${words.replace(" still in the review", "")}** from accepted suggestions, still in the review.`,
    );
    expect(markdown).toContain("- Suggestions accepted: 2 of 3");
    expect(markdown).toContain(
      "### Suggest wording · accepted, later rewritten",
    );
    expect(markdown).toContain("### Suggest wording · declined");
    if (theme === "light" && traceArtifacts)
      await writeFile(`${traceArtifacts}/trace-export.md`, markdown!);

    const viewMode = page.getByRole("tablist", { name: "Workspace view mode" });
    await page.setViewportSize({ width: 1920, height: 1050 });
    await viewMode.getByRole("tab", { name: "Review", exact: true }).click();
    await expect(trace.locator(":scope > div")).toHaveCSS("width", "980px");
    await viewMode.getByRole("tab", { name: "Split", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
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
      .poll(async () => (await trace.boundingBox())!.width)
      .toBeLessThan(300);
    await expect
      .poll(() =>
        trace.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(0);
    await expect(
      page.getByRole("button", { name: "Export Trace" }),
    ).toBeInViewport();
    await stage("Full Review").click();
    const review = page.getByRole("textbox", { name: "Full Review output" });
    await selectReviewRange(review, 0, "## Summary".length);
    await expect(
      page.getByTestId("markdown-editor-statistics"),
    ).toHaveAttribute("aria-label", /of .* characters selected/);
  });
}

test("Guided Trace shows zero in a round without settled suggestions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace");
  await page
    .getByRole("textbox", { name: "Review point", exact: true })
    .fill(summaryDraft);
  await page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: "Trace", exact: true })
    .click();
  const trace = page.getByRole("article", { name: "Trace disclosure" });
  const grid = trace.getByRole("img", {
    name: "0 of 100 squares from accepted suggestions",
  });
  await expect(
    trace.getByRole("button", { name: "0%", exact: true }),
  ).toBeVisible();
  await expect(grid.locator('[data-credited="true"]')).toHaveCount(0);
  await expect(
    trace.getByText("0 of 10 words still in the review"),
  ).toBeVisible();
  await expect(trace.getByText("0 of 0", { exact: true })).toBeVisible();
  await captureTrace(page, "empty");
});

test("Guided Trace counts demo decisions after accepting or rejecting", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(
    page,
    "summary,strongPoints,questions",
  );
  const trace = page.getByRole("article", { name: "Trace disclosure" });
  await view.row("Trace").click();
  await expect(trace.getByText("2 of 3", { exact: true })).toBeVisible();
  await view.row("Summary").click();
  await view.accept.click();
  await expect(view.editor).toBeEditable();
  await view.row("Questions").click();
  await view.reject.click();
  await expect(view.editor).toBeEditable();
  await view.row("Trace").click();
  await expect(trace.getByText("3 of 5", { exact: true })).toBeVisible();
  await expect(trace.getByRole("region", { name: "Statement" })).toContainText(
    "I accepted 3 of 5 recorded wording suggestions.",
  );
  await trace
    .getByRole("button", { name: "Questions 1 chat · 1 exchange", exact: true })
    .click();
  await expect(
    trace.getByText(
      /How well does the method transfer to documents from unseen domains/,
    ),
  ).toBeVisible();
  const stages = await page.evaluate(
    () => window.__reviewerHarness!.inspect().workflow.outputs!.trace.stages,
  );
  expect(stages.find(({ label }) => label === "Strong Points")?.wording).toBe(
    "0 of 0",
  );
});

test("Trace shows a waiting stage proposal and its Free Discussion origin after acceptance", async ({
  page,
}, testInfo) => {
  const view = await setupStageDraftDemo(page, "freeDiscussion");
  await expect(view.accept).toBeVisible();
  const trace = page.getByRole("article", { name: "Trace disclosure" });
  const summary = trace.getByRole("button", { name: /^Summary .*exchange/ });
  const exportTrace = async () => {
    await page.getByRole("button", { name: "Export Trace" }).click();
    return page.evaluate(
      () => window.__reviewerHarness!.inspect().exports.at(-1)?.content,
    );
  };
  await view.row("Trace").click();
  await summary.click();
  await expect(trace.getByText("Suggest wording · pending")).toBeVisible();
  await expect(trace.getByText("No decision recorded.")).toBeVisible();
  expect(await exportTrace()).toContain(
    "### Suggest wording · pending\n\nNo decision recorded.",
  );
  await saveEvidence(trace, testInfo.outputPath("trace-waiting.png"));

  await view.row("Summary").click();
  await view.accept.click();
  await expect(view.accept).toHaveCount(0);
  await view.row("Trace").click();
  await summary.click();
  await expect(
    trace.getByText("Accepted wording · Free Discussion"),
  ).toBeVisible();
  await expect(trace.getByText("Suggest wording · pending")).toHaveCount(0);
  expect(await exportTrace()).toContain(
    "### Suggest wording · accepted · Free Discussion",
  );
  await saveEvidence(trace, testInfo.outputPath("trace-accepted.png"));
});

for (const theme of ["light", "dark"]) {
  test(`Guided stage chat sends pinned paper selections in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    const drawer = stageDrawer(page);
    await page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name: "Weak Points", exact: true })
      .click();
    await selectDrawerSize(drawer, "Half");
    await addReviewedPdf(page, "supplement.pdf");
    await viewReviewedPdf(page, "supplement.pdf");
    await selectReviewerPdfExcerpt(page);
    const material = drawer.getByRole("button", {
      name: "Show selection PDF p.1 · @supplement.pdf · “Your abstract here.”",
    });
    await expect(material).toHaveAttribute("data-selection-pinned", "false");
    await material.getByRole("button", { name: "Pin selection" }).click();
    await expect(material).toHaveAttribute("data-selection-pinned", "true");

    const question = "Does this passage address the concern?";
    const input = stageComposer(page);
    await input.fill(question);
    await input.press("Enter");
    const sent = drawer.locator("[data-chat-messages]").getByText(question);
    await expect(sent).toBeVisible();
    await expect(sent).toContainText("PDF p.1 · @supplement.pdf");
    await expect(
      sent.getByRole("button", { name: /Pin selection/ }),
    ).toHaveCount(0);
    await expect(drawer.getByText(stageReply)).toBeVisible();
    const request = await page.evaluate(() =>
      window.__reviewerRoundHarness!.runtimeRequests().at(-1),
    );
    expect(request?.reviewStage).toBe("weakPoints");
    expect(request?.prompt).toContain("supplement.pdf");
    expect(request?.prompt).toContain("Your abstract here.");
    await expect(material).toHaveCount(0);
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
    await showStagePrompts(stageDrawer(page));
    await page.getByRole("button", { name: "Check my draft" }).click();
    const reply = stageDrawer(page)
      .locator("[data-message-index]")
      .filter({ hasText: stageReply });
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
    const reviewExport = workspace.getByRole("button", {
      name: "Export Full Review",
    });
    const traceExport = workspace.getByRole("button", { name: "Export Trace" });
    const print = workspace.getByRole("button", { name: /^Print/ });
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
      if (slug === "full-review") {
        await expect(reviewExport).toBeDisabled();
      } else if (slug === "trace") {
        await expect(traceExport).toBeEnabled();
      } else {
        await expect(
          workspace.getByRole("button", { name: /^Export/ }),
        ).toHaveCount(0);
      }
      await expect(print).toHaveCount(0);
      await page.mouse.move(5, 5);
      if (slug === "weak-points") await reportScreenshot("locked");
      await saveEvidence(page, {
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
    await expect(traceExport).toBeEnabled();
    await expect(print).toHaveAccessibleName("Print Trace");
    await row("Full Review").click();
    await expect(
      workspace.getByRole("textbox", { name: "Full Review output" }),
    ).toBeVisible();
    await expect(reviewExport).toBeEnabled();
    await expect(print).toHaveCount(0);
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

    const drawer = stageDrawer(page);
    await showStagePrompts(drawer);
    await drawer.getByRole("button", { name: "Check my draft" }).click();
    await expect(drawer.getByText(stageReply)).toBeVisible();
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");
    await expect(editorLines).toHaveText(points);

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
      await saveEvidence(page, {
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
  test(`Guided stage chats keep separate history and drafts in ${theme}`, async ({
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
    const row = (name: string) =>
      page
        .getByRole("navigation", { name: "Review steps" })
        .getByRole("button", { name, exact: true });
    const drawer = stageDrawer(page);
    const messages = drawer.locator("[data-chat-messages]");
    const input = stageComposer(page);
    const editor = page.getByRole("textbox", { name: "Review point" });
    const persisted = () =>
      page.evaluate(() => window.__reviewerRoundHarness!.savedChats());
    const shot = async (name: string, message?: Locator) => {
      const directory = process.env.CATALEX_485_CHAT_TITLE_ARTIFACTS;
      if (theme !== "light" || !directory) return;
      await message?.scrollIntoViewIfNeeded();
      await page.mouse.move(4, 4);
      await saveEvidence(page, {
        path: `${directory}/${name}.png`,
        animations: "disabled",
      });
    };

    await expect(editor).toBeEditable();
    await expect(drawer).toHaveCount(0);
    await editor.fill(summaryDraft);
    await drawer.getByRole("button", { name: "Check my draft" }).click();
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    const question = stagePrompt;
    const summaryTitle = stageTitle;
    const summaryChat = drawer.getByRole("button", {
      name: summaryTitle,
      exact: true,
    });
    await expect(messages.getByText(question, { exact: true })).toBeVisible();
    await expect(messages.getByText(stageReply)).toBeVisible();
    await expect.poll(persisted).toEqual([
      expect.objectContaining({
        reviewStage: "summary",
        title: summaryTitle,
        messages: expect.arrayContaining([
          expect.objectContaining({ type: "user" }),
          expect.objectContaining({ type: "assistant" }),
        ]),
      }),
    ]);
    await expect(editor).toHaveText(summaryDraft);
    await expect(summaryChat).toBeVisible();
    await shot("after-first-message", messages.getByText(question));
    if (theme === "light" && process.env.CATALEX_485_3C_1_SCREENSHOT) {
      await expect(
        page.getByTestId("pdf-scroll-container").locator("canvas").first(),
      ).toBeVisible();
      await enlargeChat(page);
      await expect(
        messages.getByText(question, { exact: true }),
      ).toBeInViewport();
      await expect(messages.getByText(stageReply)).toBeInViewport();
      await page.mouse.move(4, 4);
      await saveEvidence(page, {
        path: process.env.CATALEX_485_3C_1_SCREENSHOT,
        animations: "disabled",
      });
    }

    const unsent = "This draft belongs to Summary.";
    await input.fill(unsent);
    await row("Strong Points").click();
    await expect(editor).not.toContainText(summaryDraft);
    await expect(drawer).toHaveCount(0);
    await expect(messages.getByText(question, { exact: true })).toHaveCount(0);
    await editor.fill("The paper compares its method with two baselines.");
    await showStagePrompts(drawer);
    const wording =
      "Suggest improved wording for this point. Keep my position and my voice.";
    const wordingTitle = "Suggest improved wording for this point....";
    await drawer.getByRole("button", { name: "Suggest wording" }).click();
    await expect(messages.getByText(wording, { exact: true })).toBeVisible();
    await expect(messages.getByText(stageReply)).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: wordingTitle, exact: true }),
    ).toBeVisible();
    await shot("preset", messages.getByText(wording));
    await expect
      .poll(async () =>
        (await persisted()).map((chat) => chat.reviewStage).sort(),
      )
      .toEqual(["strongPoints", "summary"]);
    await expect(editor).toHaveText(
      "The paper compares its method with two baselines.",
    );
    await expect(page.getByRole("button", { name: "Accept All" })).toHaveCount(
      0,
    );

    await row("Summary").click();
    await expect(input).toHaveValue(unsent);
    await expect(messages.getByText(question, { exact: true })).toBeVisible();
    await expect(messages.getByText(wording, { exact: true })).toHaveCount(0);
    await drawer.getByRole("button", { name: "New tab", exact: true }).click();
    await expect(input).toHaveValue("");
    await expect(messages.getByText(question, { exact: true })).toHaveCount(0);
    const history = drawer.getByRole("button", { name: "Session history" });
    await expect(
      drawer.getByRole("button", { name: "New Chat", exact: true }),
    ).toBeVisible();
    await expect(input).toBeEditable();
    if (theme === "light") await captureChatPolish(page, "history-new-chat");
    await history.click();
    const savedSummary = page
      .getByRole("menuitem")
      .filter({ hasText: summaryTitle });
    await expect(savedSummary).toBeVisible();
    await expect(
      page.getByRole("menuitem").filter({ hasText: "New Chat" }),
    ).toHaveCount(0);
    await expect(page.getByRole("menuitem")).toHaveCount(1);
    await shot("second-chat");
    await page.keyboard.press("Escape");
    await row("Trace").click();
    const trace = page.getByRole("article", { name: "Trace disclosure" });
    await expect(
      trace.getByRole("button", { name: "Summary 1 chat · 1 exchange" }),
    ).toBeVisible();
    await expect(
      trace.getByRole("button", { name: "Strong Points 1 chat · 1 exchange" }),
    ).toBeVisible();
    const record = trace.getByRole("region", { name: "Full record" });
    await record
      .getByRole("button", { name: "2 exchanges", exact: true })
      .click();
    const summaryHeading = record.getByText(`Summary · ${summaryTitle}`);
    await expect(summaryHeading).toBeVisible();
    await expect(
      record.getByText(`Strong Points · ${wordingTitle}`),
    ).toBeVisible();
    await expect(record.getByText(question, { exact: false })).toBeVisible();
    await expect(record.getByText(wording, { exact: false })).toBeVisible();
    await summaryHeading.scrollIntoViewIfNeeded();
    await shot("trace-record");

    await page.reload();
    await row("Summary").click();
    await expect(summaryChat).toBeVisible();
    await history.click();
    await savedSummary.click();
    await expect(messages.getByText(question, { exact: true })).toBeVisible();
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
    state.steps.find((step) => step.id === "strongPoints")!.text =
      "A clear presentation.";
    state.steps.find((step) => step.id === "summary")!.text = "A draft.";
    localStorage.setItem(
      "catalex-reviewer-workflow-harness-summary-progress",
      JSON.stringify(state),
    );
  });
  await page.reload();
  const input = stageComposer(page);
  await showStagePrompts(stageDrawer(page));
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
  // The Mini grid grows upward as the controls wrap, moving the handle
  // out from under a stationary pointer before the size buttons appear.
  await expect
    .poll(() =>
      input.locator("..").evaluate((grid) => grid.getAnimations().length),
    )
    .toBe(0);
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
    await saveEvidence(page, {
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
  const input = stageComposer(page);
  expect((await input.boundingBox())!.x).toBeGreaterThan(reviewBounds!.x);
  await page.reload();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
});

for (const theme of ["light", "dark"]) {
  test(`Guided floats the shared drawer inside its editor in ${theme}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const pane = page.locator('[data-reviewer-workspace="discussion"]');
    const card = pane.locator('[data-review-card="editor"]');
    const drawer = page.locator("[data-chat-drawer-panel]");
    const editor = card.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    const input = stageComposer(page);
    const capture = async (state: string) => {
      await expect(
        page
          .getByTestId("pdf-scroll-container")
          .locator("canvas[data-pdf-rendered-scale]")
          .first(),
      ).toBeVisible({ timeout: 20_000 });
      await page.mouse.move(5, 5);
      await saveEvidence(page, {
        path: testInfo.outputPath(`${theme}-${state}.png`),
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

    const prompt = drawer.getByRole("button", {
      name: "Check my draft",
      exact: true,
    });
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
    const checkMini = async () => {
      await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
      await expect(input).toBeEditable();
      await expect(
        drawer.getByRole("button", { name: "Toggle drawer" }),
      ).toBeVisible();
      await expect(model).toBeVisible();
      await checkPlacement();
      return bottomGap();
    };

    await expect(editor).toBeEditable();
    await expect(drawer).toBeVisible();
    await editor.fill(summaryDraft);
    await expect(drawer).toHaveCSS("animation-name", "none");
    const wideGap = await checkMini();
    await expect(modelLabel).toBeVisible();
    await capture("guided-mini");

    await page.setViewportSize({ width: 920, height: 660 });
    const narrowGap = await checkMini();
    await capture("guided-narrow-mini");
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
    const miniCard = await card.boundingBox();
    await showStagePrompts(drawer);
    await prompt.click();
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
    await expect(
      drawer.getByRole("button", { name: "Half", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(drawer.locator('[data-chat-display="Workspace"]')).toHaveCount(
      0,
    );
    await checkPlacement();
    expect(await card.boundingBox()).toEqual(miniCard);
    const reply = drawer
      .locator("[data-message-index]")
      .filter({ hasText: stageReply });
    await expect(reply).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "Session history" }),
    ).toBeVisible();
    await expect(drawer.getByRole("button", { name: "New tab" })).toBeVisible();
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
    // Hover retries can scroll the clipped card sideways while Mini is moving.
    await expect
      .poll(() => drawer.evaluate((panel) => panel.getAnimations().length))
      .toBe(0);
    await drawer
      .getByRole("button", { name: "Toggle drawer" })
      .locator("..")
      .hover();
    // A locator click retry can scroll the clipped editor card horizontally.
    // Click the visible control without letting Playwright reposition it.
    const halfPoint = await page.waitForFunction(() => {
      const half = document.querySelector(
        '[data-review-card="editor"] [data-chat-display="Expanded"]',
      );
      if (!half) return;
      const { x, y, width, height } = half.getBoundingClientRect();
      const point = { x: x + width / 2, y: y + height / 2 };
      if (half.contains(document.elementFromPoint(point.x, point.y)))
        return point;
    });
    const { x, y } = (await halfPoint.jsonValue())!;
    await page.mouse.click(x, y);
    await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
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
    expect(
      await page.evaluate(() =>
        window.__reviewerRoundHarness!.runtimeRequests(),
      ),
    ).toHaveLength(0);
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
        await saveEvidence(target, {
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
      await composer.locator("textarea[data-chat-composer-input]").click();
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
    await saveEvidence(page, {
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

const stageDraftDemo = (steps: string) =>
  `/?debug=reviewer-workspace&demo=all${steps ? `&draft=${steps}` : ""}`;

function stageProposalView(page: Page) {
  const steps = page.getByRole("navigation", { name: "Review steps" });
  const row = (name: string) =>
    steps.getByRole("button", { name: new RegExp(`^${name}\\b`) });
  return {
    row,
    waitingRows: steps.getByRole("button", { name: /Proposal waiting$/ }),
    title: page.locator("[data-review-stage-title]"),
    status: page.locator("[data-review-stage-status]"),
    navigator: page.getByRole("group", { name: "Review proposals" }),
    openFirst: page.getByRole("button", {
      name: "Open the first section awaiting review",
      exact: true,
    }),
    editor: page.getByRole("textbox", { name: "Review point", exact: true }),
    accept: page.getByRole("button", { name: "Accept All" }),
    reject: page.getByRole("button", { name: "Reject All" }),
  };
}

async function setupStageDraftDemo(page: Page, stages = "", query = "") {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${stageDraftDemo(stages)}${query}`);
  await expect(page.locator("html")).toHaveClass(/light/);
  const view = stageProposalView(page);
  await expect(view.title).toHaveText("Summary");
  return view;
}

async function captureStageProposal(
  page: Page,
  name: string,
  directory = process.env.CATALEX_485_3C_3A_FIX_ARTIFACTS,
) {
  if (!directory) return;
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await page.mouse.move(4, 4);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
  });
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await saveEvidence(page, {
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

async function expectSelectedProposalTint(row: Locator, dark = false) {
  await expect(row).not.toHaveClass(/(?:^|\s)bg-sidebar-accent(?:\s|$)/);
  await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const colors = await row.evaluate((row, dark) => {
    const sample = document.createElement("span");
    sample.hidden = true;
    sample.style.backgroundColor = dark
      ? "color-mix(in srgb, var(--color-emerald-600) 20%, var(--workspace-chrome-fill))"
      : "var(--color-emerald-100)";
    row.append(sample);
    const expected = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return {
      actual: getComputedStyle(row, "::before").backgroundColor,
      expected,
    };
  }, dark);
  expect(colors.actual).toBe(colors.expected);
}

async function measureSectionNavigation(title: Locator) {
  return title.evaluate((title) => {
    const lane = title.closest('[class*="@container/file-switcher"]')!;
    const navigator = lane.querySelector("[data-review-file-navigation]");
    const chip = lane.querySelector("[data-review-stage-status]");
    const icon = title.previousElementSibling!;
    const [previous, stageIcon, label, next] = [
      icon.previousElementSibling!,
      icon,
      title,
      title.nextElementSibling!,
    ].map((control) => control.getBoundingClientRect());
    return {
      widths: [previous.width, stageIcon.width, label.width, next.width],
      gaps: [
        stageIcon.left - previous.right,
        label.left - stageIcon.right,
        next.left - label.right,
      ],
      navigatorGap: navigator
        ? previous.left - navigator.getBoundingClientRect().right
        : null,
      chipGap: chip ? chip.getBoundingClientRect().left - next.right : null,
    };
  });
}

test("Duet stage proposals take precedence over a visible nano bar", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace");
  const view = stageProposalView(page);
  const drawer = stageDrawer(page);
  await view.editor.fill(summaryDraft);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
  await enqueueStageDraft(page, "ask");
  await expect(view.accept).toBeVisible();
  await expect(view.editor).toBeEditable();
  await expect(drawer).toHaveCount(0);
  await view.reject.click();
  await expect(view.accept).toHaveCount(0);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "nano");
});

test("Duet stage proposals show a single waiting edit on the opened stage", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary");
  const summary = view.row("Summary");
  await expect(view.waitingRows).toHaveCount(1);
  await expect(summary).toHaveAccessibleName("Summary. Proposal waiting");
  await expect(summary).toHaveAccessibleDescription("Done");
  await expect(summary.getByText("Summary")).toHaveCSS(
    "color",
    "oklch(0.508 0.118 165.612)",
  );
  await expect(summary.locator("[data-sidebar-row-icon] svg")).toHaveCSS(
    "color",
    "oklch(0.508 0.118 165.612)",
  );
  const statusMark = summary.locator(
    ":scope > :last-child svg.lucide-circle-check",
  );
  await expect(statusMark).toBeVisible();
  await expect(statusMark).toHaveCSS("color", "oklch(0.627 0.194 149.214)");
  await expectSelectedProposalTint(summary);
  await summary.hover();
  await expectSelectedProposalTint(summary);
  await expect(view.navigator.getByRole("status")).toHaveText("Review1/1");
  await expect(view.navigator.getByRole("status")).toHaveAccessibleName(
    "1 of 1 sections awaiting review",
  );
  for (const direction of ["Previous", "Next"]) {
    await expect(
      view.navigator.getByRole("button", { name: `${direction} proposal` }),
    ).toBeDisabled();
  }
  await expect(view.status).toHaveCount(0);
  await expect(view.accept).toBeVisible();
  await expect(view.reject).toBeVisible();
  await expect(view.editor).toBeEditable();
  await expect(page.locator(".cm-deletedChunk")).toContainText(
    "This paper presents a method",
  );
  const drawer = stageDrawer(page);
  await drawer.getByRole("button", { name: "Toggle drawer" }).click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await showStagePrompts(drawer);
  await expect(
    drawer.getByRole("button", { name: "Check my draft", exact: true }),
  ).toBeEnabled();
  await expect(
    view.editor
      .locator(".cm-changedLine")
      .filter({ hasText: ownedSummaryProposal[0] }),
  ).toBeVisible();
  await expect(
    view.editor
      .locator(".cm-changedLine")
      .filter({ hasText: ownedSummaryProposal[1] }),
  ).toBeVisible();
  await captureStageProposal(page, "one-own");
  await view.accept.click();
  await expect(view.title).toHaveText("Summary");
  await expect(view.navigator).toHaveCount(0);
  await expect(view.status.and(page.getByRole("button"))).toHaveText(
    "In progress",
  );
});

async function captureProposalSelection(page: Page, name: string) {
  const directory = process.env.CATALEX_485_PROPOSAL_SELECTION_ARTIFACTS;
  if (!directory) return;
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await page.mouse.move(4, 4);
  await saveEvidence(page, {
    path: `${directory}/${name}.png`,
    animations: "disabled",
  });
}

test("Duet stage proposals let the owning chat select and refine proposed wording", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page);
  await enqueueStageDraft(page, "ask", "summary");
  await expect(view.accept).toBeVisible();
  const drawer = stageDrawer(page);
  const badge = drawer.getByRole("button", {
    name: "Show selection @Summary:2:1-2:20",
  });
  const proposedLine = "The evaluation cost is unclear.";
  const lineStart = "This wording came from the agent draft.\n".length;
  const select = () =>
    selectReviewRange(view.editor, lineStart, lineStart + 19);

  const deleted = page.locator(".cm-deletedChunk").first();
  await expect(deleted).toBeVisible();
  await deleted.dblclick();
  await expect(
    drawer.getByRole("button", { name: /Show selection @Summary/ }),
  ).toHaveCount(0);
  await select();
  await expect(badge).toHaveAttribute("data-selection-pinned", "false");
  await captureProposalSelection(page, "proposal-badge");
  await badge.getByRole("button", { name: "Pin selection" }).click();
  await selectReviewRange(view.editor, 0, 0);
  await expect(badge).toHaveAttribute("data-selection-pinned", "true");
  await badge.getByRole("button", { name: "Remove context" }).click();
  await expect(badge).toHaveCount(0);

  await drawer.getByRole("button", { name: "Toggle drawer" }).click();
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await showStagePrompts(drawer);
  const check = drawer.getByRole("button", {
    name: "Check my draft",
    exact: true,
  });
  await expect(check).toBeEnabled();
  await expect(
    drawer.getByRole("button", { name: "Suggest wording", exact: true }),
  ).toBeEnabled();
  await captureProposalSelection(page, "proposal-prompts-enabled");

  await select();
  await expect(badge).toBeVisible();
  const feedback = "Make the selected wording more specific.";
  await stageComposer(page).fill(feedback);
  await stageComposer(page).press("Enter");
  await expect(view.editor.locator(".cm-line").last()).toHaveText(
    "Refinement 1: Report the time per document.",
  );
  await expect(view.accept).toBeVisible();
  await expect(badge).toHaveCount(0);
  const requests = () =>
    page.evaluate(() => window.__reviewerRoundHarness!.runtimeRequests());
  const [typedRequest] = await requests();
  expect(typedRequest).toMatchObject({
    reviewStage: "summary",
    projectPath: expect.stringContaining("/agent-workspaces/fixture/candidate"),
    prompt: expect.stringContaining(
      "User feedback:\n[Selected text]\nFile: summary.md\nRange: line 2, column 1 to line 2, column 20\nText:\nThe evaluation cost",
    ),
  });
  expect(typedRequest.prompt).toContain(feedback);
  await captureProposalSelection(page, "refined-proposal");

  await showStagePrompts(drawer);
  await check.click();
  await expect(view.editor.locator(".cm-line").last()).toHaveText(
    "Refinement 2: Report the time per document.",
  );
  expect((await requests())[1]).toMatchObject({
    projectPath: typedRequest.projectPath,
    prompt: expect.stringContaining(`User feedback:\n${stagePrompt}`),
  });

  await select();
  await expect(badge).toBeVisible();
  await view.accept.click();
  await expect(view.accept).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  await expect(view.editor.locator(".cm-line").nth(1)).toHaveText(proposedLine);
  await select();
  await expect(badge).toBeVisible();
});

test("Duet stage proposals hide the badge in a chat that does not own the draft", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "freeDiscussion");
  await expect(view.accept).toBeVisible();
  const badge = stageDrawer(page).getByRole("button", {
    name: /Show selection @Summary/,
  });
  await selectReviewRange(view.editor, 0, 12);
  await expect(badge).toHaveCount(0);
  await captureProposalSelection(page, "other-chat-no-badge");
  await view.reject.click();
  await expect(view.reject).toHaveCount(0);
  await selectReviewRange(view.editor, 0, 12);
  await expect(badge).toBeVisible();
});

test("Duet stage proposals clear the live badge after rejecting the owning chat's draft", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page);
  await enqueueStageDraft(page, "ask", "summary");
  await expect(view.reject).toBeVisible();
  const badge = stageDrawer(page).getByRole("button", {
    name: "Show selection @Summary:1:1-1:5",
  });
  await selectReviewRange(view.editor, 0, 4);
  await expect(badge).toBeVisible();
  await view.reject.click();
  await expect(view.reject).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  await selectReviewRange(view.editor, 0, 4);
  await expect(badge).toBeVisible();
});

test("Duet stage proposals mark a single waiting edit on another stage", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "weakPoints");
  const weakPoints = view.row("Weak Points");
  await expect(view.waitingRows).toHaveCount(1);
  await expect(weakPoints).toHaveAccessibleName(
    "Weak Points. Proposal waiting",
  );
  await expect(weakPoints.getByText("Weak Points")).toHaveCSS(
    "color",
    "oklch(0.508 0.118 165.612)",
  );
  await expect(weakPoints.locator("[data-sidebar-row-icon] svg")).toHaveCSS(
    "color",
    "oklch(0.508 0.118 165.612)",
  );
  await expect(weakPoints).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(
    await weakPoints.evaluate(
      (row) => getComputedStyle(row, "::before").backgroundColor,
    ),
  ).toBe("rgba(0, 0, 0, 0)");
  await expect(view.row("Summary")).toHaveClass(/\bbg-sidebar-accent\b/);
  await expect(view.navigator.getByRole("button")).toHaveCount(1);
  await expect(view.openFirst).toHaveText("Review1 left");
  await expect(view.openFirst).toHaveAccessibleDescription(
    "1 sections awaiting review",
  );
  await expect(view.accept).toHaveCount(0);
  await expect(view.reject).toHaveCount(0);
  await expect(view.editor).toBeEditable();
  await expect(view.status).toHaveCount(0);
  await captureStageProposal(page, "one-other");
  await view.openFirst.press("Space");
  await expect(view.title).toHaveText("Weak Points");
  await expect(view.navigator.getByRole("status")).toHaveText("Review1/1");
  await expect(
    view.navigator.getByRole("button", { name: "Next proposal" }),
  ).toBeDisabled();
});

test("Duet stage proposals navigate several waiting stages in sidebar order", async ({
  page,
}) => {
  const proposals = "summary,weakPoints,questions";
  const view = await setupStageDraftDemo(page);
  await expect(view.status.and(page.getByRole("button"))).toHaveText("Done");
  const plain = await measureSectionNavigation(view.title);
  await page.goto(stageDraftDemo("questions,summary,weakPoints"));
  const counter = view.navigator.getByRole("status");
  const next = view.navigator.getByRole("button", { name: "Next proposal" });
  const previous = view.navigator.getByRole("button", {
    name: "Previous proposal",
  });
  await expect(view.waitingRows).toHaveCount(3);
  await expect(view.navigator).toBeVisible();
  await expect(counter).toHaveText("Review1/3");
  await expect(counter).toHaveAccessibleName("1 of 3 sections awaiting review");
  await expect(view.title).toHaveText("Summary");
  await expect(view.status).toHaveCount(0);
  const expectSelectionBadge = async (stage: string, count: number) => {
    await selectReviewRange(view.editor, 0, 12);
    await expect(
      stageDrawer(page).getByRole("button", {
        name: new RegExp(`Show selection @${stage}`),
      }),
    ).toHaveCount(count);
  };
  await expect
    .poll(() => pendingStageDrafts(page))
    .toMatchObject([{ sharedSessionId: "demo-chat-questions" }]);
  const multi = await measureSectionNavigation(view.title);
  expect(multi.widths).toEqual(plain.widths);
  expect(multi.gaps).toEqual(plain.gaps);
  expect(multi.navigatorGap).toBe(plain.chipGap);
  await captureStageProposal(page, "multi-first");
  await next.click();
  await expect(view.title).toHaveText("Weak Points");
  await expect(counter).toHaveText("Review2/3");
  await expect(view.accept).toBeVisible();
  await expectSelectionBadge("Weak Points", 0);
  await captureStageProposal(page, "multi-other");
  await previous.click();
  await expect(view.title).toHaveText("Summary");
  await previous.click();
  await expect(view.title).toHaveText("Questions");
  await expect(counter).toHaveText("Review3/3");
  await expectSelectionBadge("Questions", 1);
  await next.click();
  await expect(view.title).toHaveText("Summary");
  await view.row("Strong Points").click();
  await expect(view.openFirst).toHaveText("Review3 left");
  await expect(counter).toHaveAccessibleName("3 sections awaiting review");
  await expect(view.status).toHaveCount(0);
  await captureStageProposal(page, "multi-on-stage-without-proposal");
  await view.openFirst.click();
  await expect(view.title).toHaveText("Summary");

  for (const [state, steps] of [
    ["with", "summary,strongPoints,weakPoints"],
    ["without", proposals],
  ]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${stageDraftDemo(steps)}&many`);
    await view.row("Strong Points").click();
    await expect(view.waitingRows).toHaveCount(3);
    await expect(view.accept).toHaveCount(state === "with" ? 1 : 0);
    const file = page.getByRole("combobox", { name: "Viewed file" });
    await file.click();
    await page
      .getByRole("option")
      .filter({ hasText: "extra_ablations_router" })
      .first()
      .click();
    await expect(file).toContainText("extra_ablations_router");
    await page.setViewportSize({ width: 800, height: 660 });
    await expect(view.title).toHaveText("Strong Points");
    await expect(view.title).toHaveCSS("white-space", "nowrap");
    await expect(view.status).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^(Previous|Next) section$/ }),
    ).toHaveCount(0);
    await captureStageProposal(page, `multi-narrow-${state}`);
    const geometry = await view.title.evaluate((title) => {
      const lane = title.closest('[class*="@container/file-switcher"]')!;
      const edge = lane.getBoundingClientRect().right;
      const clippedBy = (control: Element | null) => {
        if (!control) return null;
        const { right, width } = control.getBoundingClientRect();
        return Math.min(width, Math.max(0, right - edge));
      };
      return {
        titleWidth: title.getBoundingClientRect().width,
        titleTextWidth: title.scrollWidth,
        navigatorClippedBy: clippedBy(
          lane.querySelector("[data-review-file-navigation]"),
        ),
        previousClippedBy: clippedBy(
          lane.querySelector('[aria-label="Previous section"]'),
        ),
        iconClippedBy: clippedBy(title.previousElementSibling),
        nextClippedBy: clippedBy(
          lane.querySelector('[aria-label="Next section"]'),
        ),
      };
    });
    console.log(`800×660 Strong Points ${state} a proposal`, geometry);
  }

  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(stageDraftDemo(proposals));
  await expect(page.locator("html")).toHaveClass(/dark/);
  await view.row("Summary").click();
  await expect(counter).toHaveText("Review1/3");
  const summary = view.row("Summary");
  await expect(summary.getByText("Summary")).toHaveCSS(
    "color",
    "oklch(0.765 0.177 163.223)",
  );
  await expect(summary.locator("[data-sidebar-row-icon] svg")).toHaveCSS(
    "color",
    "oklch(0.765 0.177 163.223)",
  );
  await expect(summary.locator(":scope > :last-child svg")).toHaveCSS(
    "color",
    "oklch(0.723 0.219 149.579)",
  );
  await expectSelectedProposalTint(summary, true);
  await expect(view.navigator).toHaveCSS("color", "rgb(54, 173, 94)");
  await captureStageProposal(page, "multi-dark");
});

test("Duet stage proposals accept and reject wording in place as the count drops", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary,weakPoints,questions");
  const readStages = () =>
    page.evaluate(() => window.__reviewerHarness!.load().steps);
  const initial = await readStages();
  expect(initial.find(({ id }) => id === "summary")?.done).toBe(true);
  await expect(view.accept).toBeVisible();
  const [draft] = await pendingStageDrafts(page);
  expect(draft.sharedSessionId).toBe("demo-chat-summary");
  await view.accept.click();
  await expect(view.title).toHaveText("Summary");
  await expect(view.accept).toHaveCount(0);
  await expect(view.row("Summary")).toHaveAccessibleName("Summary");
  await expect(view.row("Summary")).toHaveAccessibleDescription("In progress");
  await expect(view.waitingRows).toHaveCount(2);
  await expect(view.status).toHaveCount(0);
  await expect(view.editor.locator(".cm-line")).toHaveText(
    ownedSummaryProposal,
  );
  expect((await readStages()).find(({ id }) => id === "summary")).toMatchObject(
    { text: ownedSummaryProposal.join("\n"), done: false },
  );
  await expect
    .poll(() => pendingStageDrafts(page))
    .toMatchObject([{ sessionId: draft.sessionId }]);
  await expect(view.openFirst).toHaveText("Review2 left");

  await view.openFirst.click();
  await expect(view.title).toHaveText("Weak Points");
  await view.navigator.getByRole("button", { name: "Next proposal" }).click();
  await expect(view.title).toHaveText("Questions");
  const questions = initial.find(({ id }) => id === "questions")!;
  await view.reject.click();
  await expect(view.title).toHaveText("Questions");
  await expect(view.reject).toHaveCount(0);
  await expect(view.row("Questions")).toHaveAccessibleName("Questions");
  await expect(view.row("Weak Points")).toHaveAccessibleName(
    "Weak Points. Proposal waiting",
  );
  await expect(view.waitingRows).toHaveCount(1);
  await expect(view.openFirst).toHaveText("Review1 left");
  await expect(view.status).toHaveCount(0);
  await expect(view.editor.locator(".cm-line")).toHaveText(
    questions.text.split("\n"),
  );
  expect((await readStages()).find(({ id }) => id === "questions")).toEqual(
    questions,
  );
  await expect
    .poll(() => pendingStageDrafts(page))
    .toMatchObject([{ sessionId: draft.sessionId }]);

  await view.openFirst.click();
  await expect(view.title).toHaveText("Weak Points");
  await expect(view.navigator.getByRole("status")).toHaveText("Review1/1");
  await view.reject.click();
  await expect(view.title).toHaveText("Weak Points");
  await expect(view.waitingRows).toHaveCount(0);
  await expect(view.navigator).toHaveCount(0);
  await expect.poll(() => pendingStageDrafts(page)).toEqual([]);
  const statusButton = view.status.and(page.getByRole("button"));
  await expect(statusButton).toHaveText("In progress");
  await statusButton.click();
  await expect(
    page.getByRole("menuitemradio", { name: "In progress" }),
  ).toBeChecked();
});

async function enqueueStageDraft(
  page: Page,
  mode: AgentWorkspaceMode,
  owner?: "summary" | "freeDiscussion",
) {
  await page.evaluate(
    (options) => window.__reviewerRoundHarness!.enqueueStageDraft(options),
    { mode, owner },
  );
}

async function pendingStageDrafts(page: Page) {
  return page.evaluate(async () => {
    const { __TAURI_INTERNALS__: harness } = window as Window & {
      __TAURI_INTERNALS__: BrowserHarness;
    };
    const { agentProjectRoot: projectRoot } = (await harness.invoke(
      "desktop:project:context",
    )) as { agentProjectRoot: string };
    return (await harness.invoke("list_agent_workspaces", {
      projectRoot,
    })) as AgentWorkspaceSession[];
  });
}

test("Duet leaves Reviewer source Git unlocked while a stage draft waits", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary", "&git=external");
  await expect(view.accept).toBeVisible();
  await page.evaluate(() => window.__reviewerRoundHarness!.startGitOperation());
  const duet = page.getByRole("tab", { name: "Duet" });
  const abort = page.getByRole("button", { name: "Abort merge", exact: true });
  const acceptVersion = page.getByRole("button", {
    name: "Accept current",
    exact: true,
  });
  await expect(duet).toBeDisabled();
  await expect.poll(() => pendingStageDrafts(page)).toHaveLength(1);
  await expect(abort).toBeEnabled();
  await expect(acceptVersion).toBeEnabled();
  await captureStageProposal(
    page,
    "git-unlocked",
    process.env.CATALEX_485_PARITY_2_ARTIFACTS,
  );
  await acceptVersion.click();
  await expect(
    page.getByRole("group", { name: "Git conflict files" }).getByRole("status"),
  ).toHaveAccessibleName(/of 2 unresolved Git files/);
  page.once("dialog", (dialog) => dialog.accept());
  await abort.click();
  await expect(duet).toHaveAttribute("aria-selected", "true");
  await expect(view.accept).toBeVisible();
});

test("Duet keeps each stage's Markdown view and restores Preview after a proposal", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "", "&stagePreview");
  const switcher = page.getByRole("group", { name: "Markdown view" });
  const source = switcher.getByRole("button", { name: "Source" });
  const preview = switcher.getByRole("button", { name: "Preview" });
  const rendered = page.getByTestId("markdown-preview").frameLocator("iframe");
  const heading = rendered.getByRole("heading", { name: "Evaluation summary" });
  const badge = stageDrawer(page).getByRole("button", {
    name: /Show selection @Summary/,
  });
  const words = page.getByTestId("markdown-word-count");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  const total = await words.innerText();
  await selectReviewRange(view.editor, 3, 13);
  await expect(badge).toBeVisible();
  await preview.click();
  await expect(heading).toBeVisible();
  await expect(view.editor).toBeHidden();
  await expect(badge).toHaveCount(0);
  await expect(words).toHaveText(total);
  await expect(stageComposer(page)).toBeVisible();
  const status = view.status.and(page.getByRole("button"));
  await status.click();
  await page.getByRole("menuitemradio", { name: "In progress" }).click();
  await expect(status).toHaveText("In progress");
  await captureStageProposal(
    page,
    "stage-preview",
    process.env.CATALEX_485_PARITY_2_ARTIFACTS,
  );

  await view.row("Questions").click();
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await view.row("Summary").click();
  await expect(preview).toHaveAttribute("aria-pressed", "true");
  await expect(heading).toBeVisible();
  await enqueueStageDraft(page, "ask", "summary");
  await expect(view.reject).toBeVisible();
  await expect(view.editor).toBeVisible();
  await expect(switcher).toHaveCount(0);
  await captureStageProposal(
    page,
    "stage-preview-proposal",
    process.env.CATALEX_485_PARITY_2_ARTIFACTS,
  );
  await view.reject.click();
  await expect(heading).toBeVisible();
  await expect(preview).toHaveAttribute("aria-pressed", "true");

  await source.click();
  await view.editor.fill("");
  await preview.click();
  await expect(rendered.locator("#write")).toBeAttached();
  await expect(rendered.locator("#write")).toBeEmpty();
  await expect(words).toHaveText("0 words");
});

test("Duet lists dropped files once, including when every file is dropped", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(
    page,
    "summary",
    "&outsideStages=notes.md,appendix.md,data.csv,results.txt",
  );
  const toast = page.locator("[data-sonner-toast]");
  await expect(toast).toHaveCount(1);
  await expect(toast).toHaveText(
    "Changes outside the review sections were not applied: notes.md, appendix.md, data.csv and 1 more",
  );
  await expect(view.waitingRows).toHaveCount(1);
  await captureStageProposal(
    page,
    "toast",
    process.env.CATALEX_485_PARITY_2_ARTIFACTS,
  );
  const drawer = stageDrawer(page);
  await drawer.getByRole("button", { name: "Toggle drawer" }).click();
  await expect(
    drawer.getByRole("button", { name: "Review draft (1 change)" }),
  ).toBeVisible();
  await view.accept.click();
  await expect(view.waitingRows).toHaveCount(0);

  await page.goto(stageDraftDemo(""));
  await expect(view.editor).toBeVisible();
  await page.evaluate(() =>
    window.__reviewerRoundHarness!.enqueueStageDraft({
      mode: "ask",
      stages: [],
      outsideStageFiles: ["attachments/extra.md"],
    }),
  );
  await expect(toast).toHaveCount(1);
  await expect(toast).toHaveText(
    "Changes outside the review sections were not applied: extra.md",
  );
  await expect(view.waitingRows).toHaveCount(0);
});

test("Duet chat review link counts stage changes and opens the first waiting stage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(stageDraftDemo("questions,summary&draftChat"));
  await expect(page.locator("html")).toHaveClass(/light/);
  const view = stageProposalView(page);
  await expect(view.title).toHaveText("Questions");
  const link = stageDrawer(page).getByRole("button", {
    name: "Review draft (2 changes)",
    exact: true,
  });
  await expect(link).toBeVisible();
  await captureStageProposal(
    page,
    "review-draft-line",
    process.env.CATALEX_485_PARITY_2_ARTIFACTS,
  );
  await link.click();
  await expect(view.title).toHaveText("Summary");
  await expect(view.accept).toBeVisible();
  await expect(view.navigator.getByRole("status")).toHaveAccessibleName(
    "1 of 2 sections awaiting review",
  );
});

test("Duet demo opens a chat-owned Summary draft for refinement and review", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(stageDraftDemo("summary"));
  const view = stageProposalView(page);
  const drawer = stageDrawer(page);
  const proposalLine = view.editor.locator(".cm-line").nth(1);
  const badge = drawer.getByRole("button", {
    name: "Show selection @Summary:2:1-2:20",
  });
  const capture = async (name: string) => {
    await page.mouse.move(4, 4);
    await saveEvidence(page, {
      path: testInfo.outputPath(`${name}.png`),
      animations: "disabled",
    });
  };
  const pendingDrafts = () => pendingStageDrafts(page);
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();
  await expect(view.title).toHaveText("Summary");
  await expect(view.accept).toBeVisible();
  await expect(drawer).toBeVisible();
  await expect(proposalLine).toHaveText("The evaluation cost is unclear.");
  await expect.poll(pendingDrafts).toHaveLength(1);
  await capture("opened");

  const lineStart = "This wording came from the agent draft.\n".length;
  await selectReviewRange(view.editor, lineStart, lineStart + 19);
  await expect(badge).toBeVisible();
  await capture("badge");

  await stageComposer(page).fill("Make the selected wording more specific.");
  await stageComposer(page).press("Enter");
  const lastLine = view.editor.locator(".cm-line").last();
  await expect(lastLine).toHaveText(
    "Refinement 1: Report the time per document.",
  );
  await expect(view.accept).toBeVisible();
  await expect(badge).toHaveCount(0);
  await capture("refined");

  await showStagePrompts(drawer);
  await drawer
    .getByRole("button", { name: "Check my draft", exact: true })
    .click();
  const acceptedLine = "Refinement 2: Report the time per document.";
  await expect(lastLine).toHaveText(acceptedLine);
  await view.accept.click();
  await expect(view.waitingRows).toHaveCount(0);
  await expect(view.accept).toHaveCount(0);
  await expect(view.editor).toBeEditable();
  await expect(lastLine).toHaveText(acceptedLine);
  await expect.poll(pendingDrafts).toEqual([]);
  await capture("accepted");

  await page.reload();
  await expect(view.reject).toBeVisible();
  await view.reject.click();
  await expect(view.waitingRows).toHaveCount(0);
  await expect(lastLine).toHaveText(acceptedLine);
  await expect.poll(pendingDrafts).toEqual([]);
});

test("Duet live stage draft follows its round and saves typing after acceptance", async ({
  page,
}, testInfo) => {
  const view = await setupStageDraftDemo(page);
  await enqueueStageDraft(page, "ask");
  await expect(view.navigator.getByRole("status")).toHaveText("Review1/1");
  await expect(view.status).toHaveCount(0);
  await saveEvidence(page, testInfo.outputPath("waiting.png"));

  const openRound = async (name: string) => {
    await page
      .getByRole("button", { name: "Review rounds", exact: true })
      .click();
    await page.getByRole("checkbox", { name }).check();
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Manage review rounds" }),
    ).toBeHidden();
  };
  await openRound("Earlier round");
  await expect(view.row("Free Discussion")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(view.waitingRows).toHaveCount(0);
  await openRound("Initial review");
  await expect(view.accept).toBeVisible();
  await view.accept.click();
  await expect(view.editor).toHaveText(
    "This wording came from the agent draft.",
  );
  await expect(view.waitingRows).toHaveCount(0);
  await expect(view.status).toHaveText("In progress");
  await saveEvidence(page, testInfo.outputPath("accepted.png"));

  await view.editor.fill("Typing after acceptance");
  await expect
    .poll(() =>
      page.evaluate(() => window.__reviewerHarness!.load().steps[0].text),
    )
    .toBe("Typing after acceptance");
});

test("Duet live stage draft refreshes Summary after automatic apply", async ({
  page,
}, testInfo) => {
  const view = await setupStageDraftDemo(page);
  await expect(view.status).toHaveText("Done");
  await enqueueStageDraft(page, "edit");
  await expect(view.editor).toHaveText(
    "This wording came from the agent draft.",
  );
  await expect(view.status).toHaveText("In progress");
  await expect(view.waitingRows).toHaveCount(0);
  await expect(view.accept).toHaveCount(0);
  await saveEvidence(page, testInfo.outputPath("automatic.png"));
});

test("Duet stage saves use Author's external change review", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/?debug=reviewer-workspace&demo=all&stageExternalChange&cases",
  );
  await expect(page.getByRole("combobox", { name: "Demo case" })).toHaveValue(
    (await page
      .getByRole("option", { name: /Stage save: file changed on disk/ })
      .getAttribute("value")) ?? "",
  );
  const view = stageProposalView(page);
  const bar = page.locator("[data-external-file-review]");
  await view.editor.fill("Reviewer wording.");
  await expect(bar.getByText("File changed on disk")).toBeVisible();
  await expect(page.locator(".cm-deletedChunk").first()).toContainText(
    "Reviewer wording.",
  );
  await expect(view.editor.locator(".cm-line")).toHaveText(
    "This wording was saved on disk.",
  );
  await expect(
    bar.getByRole("button", { name: "Keep my version" }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Use disk version" }),
  ).toBeVisible();
  await saveEvidence(page, testInfo.outputPath("stage-external-change.png"));

  await view.editor.fill("Reviewer wording.");
  await expect(bar).toBeVisible();
  await view.editor.fill("Reviewed wording.");
  expect((await stageTextAndDecision(page)).text).toBe(
    "This wording was saved on disk.",
  );
  await bar.getByRole("button", { name: "Save reviewed version" }).click();
  await expect(bar).toHaveCount(0);
  await expect(view.editor).toHaveText("Reviewed wording.");
  expect((await stageTextAndDecision(page)).text).toBe("Reviewed wording.");

  await page.goto("/?debug=external-files");
  const authorEditor = page.locator(".cm-content");
  await authorEditor.fill("Reviewer wording.");
  await page.evaluate(() =>
    window.__externalFilesHarness!.write(
      "main.tex",
      "This wording was saved on disk.",
    ),
  );
  await expect(bar.getByText("File changed on disk")).toBeVisible();
  await expect(page.locator(".cm-deletedChunk").first()).toContainText(
    "Reviewer wording.",
  );
  await expect(authorEditor.locator(".cm-line")).toHaveText(
    "This wording was saved on disk.",
  );
  await saveEvidence(page, testInfo.outputPath("author-external-change.png"));
  await bar.getByRole("button", { name: "Keep my version" }).click();
  await expect(bar).toHaveCount(0);
  await expect(authorEditor).toHaveText("Reviewer wording.");
});

const stageTextAndDecision = (page: Page) =>
  page.evaluate(() => {
    const { steps, events } = window.__reviewerHarness!.load();
    return {
      text: steps.find(({ id }) => id === "summary")!.text,
      decision: events.findLast(
        ({ kind, step }) =>
          kind === "stageProposalSettled" && step === "summary",
      )?.detail,
    };
  });

const stageReviewControl = (page: Page, decision: "accept" | "reject") =>
  page.locator(
    `[data-review-card="editor"] .cm-deletedChunk button[name="${decision}"]`,
  );

test("Duet chunks navigate, undo, and settle a mixed decision with edited wording", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary&chunks");
  const capture = (name: string) =>
    captureStageProposal(page, name, process.env.CATALEX_485_PARITY_ARTIFACTS);
  const nav = page.getByRole("group", { name: "Change navigation" });
  const status = nav.getByRole("status");
  const beforeState = await stageTextAndDecision(page);
  const before = beforeState.text;
  await expect(status).toHaveText("1/3");
  await capture("chunks");
  await nav.getByRole("button", { name: "Next change" }).click();
  await expect(status).toHaveText("2/3");
  await nav.getByRole("button", { name: "Previous change" }).click();
  await expect(status).toHaveText("1/3");

  await stageReviewControl(page, "accept").first().click();
  await expect(status).toHaveText("1/2");
  await view.editor.press("ControlOrMeta+z");
  await expect(status).toHaveText("1/3");
  await stageReviewControl(page, "accept").first().click();
  await stageReviewControl(page, "reject").first().click();
  await expect(status).toHaveText("1/1");

  const editorLines = view.editor.locator(":scope > .cm-line");
  const wording = "Estimator: bias-corrected median.";
  const editOffset = (await editorLines.allTextContents())
    .join("\n")
    .indexOf("Estimator: median.");
  expect(editOffset).toBeGreaterThan(0);
  await selectReviewRange(
    view.editor,
    editOffset,
    editOffset + "Estimator: median.".length,
  );
  await page.keyboard.insertText(wording);
  await expect(editorLines).toContainText([wording]);
  await view.editor.press("ControlOrMeta+z");
  await expect(editorLines).toContainText(["Estimator: median."]);
  await selectReviewRange(
    view.editor,
    editOffset,
    editOffset + "Estimator: median.".length,
  );
  await page.keyboard.insertText(wording);
  await capture("edited-proposal");
  expect(await stageTextAndDecision(page)).toEqual(beforeState);

  await stageReviewControl(page, "accept").first().click();
  await expect(view.accept).toHaveCount(0);
  const { text, decision } = await stageTextAndDecision(page);
  expect(text).toContain("Sites: three clinics.");
  expect(text).toContain("Calibration: once per day.");
  expect(text).toContain(wording);
  expect(decision).toMatchObject({
    outcome: "accepted",
    before,
    proposed: expect.stringContaining("Estimator: median."),
    after: text,
  });
  await view.editor.press("ControlOrMeta+z");
  await expect
    .poll(async () => (await stageTextAndDecision(page)).text)
    .toBe(before);
});

test("Duet chunks settle as declined after every chunk is rejected", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary&chunks");
  const before = (await stageTextAndDecision(page)).text;
  const reject = stageReviewControl(page, "reject");
  await expect(reject).toHaveCount(3);
  for (const count of [3, 2, 1]) {
    await expect(reject).toHaveCount(count);
    await reject.first().click();
  }
  await expect(view.accept).toHaveCount(0);
  expect(await stageTextAndDecision(page)).toMatchObject({
    text: before,
    decision: { outcome: "declined", before },
  });
});

for (const accept of [true, false]) {
  test(`Duet conflict ${accept ? "acceptance keeps non-overlapping typing" : "rejection keeps the current stage"}`, async ({
    page,
  }) => {
    const view = await setupStageDraftDemo(page, "summary&conflict");
    const capture = (name: string) =>
      captureStageProposal(
        page,
        name,
        process.env.CATALEX_485_PARITY_ARTIFACTS,
      );
    const conflict = page.locator("[data-three-way-ancestor]").first();
    await expect(conflict).toContainText("Sample count: 10.");
    const before = (await stageTextAndDecision(page)).text;
    if (accept) {
      await capture("conflict");
      await conflict
        .getByRole("button", { name: "Reject", exact: true })
        .click();
      await expect(view.editor).toContainText("Sample count: 20.");
    }
    await (accept ? view.accept : view.reject).click();
    await expect(view.accept).toHaveCount(0);
    const { text, decision } = await stageTextAndDecision(page);
    if (!accept) {
      expect(text).toBe(before);
      expect(decision).toMatchObject({ outcome: "declined" });
      return;
    }
    expect(text).toContain("Sample count: 20.");
    expect(text).toContain("Estimator: median.");
    expect(text).toContain("Sites: two clinics.");
    expect(text).toContain("Calibration: twice per day.");
    expect(text).toContain("Review: automated inspection.");
    expect(decision).toMatchObject({
      outcome: "accepted",
      before,
      after: text,
    });
    await capture("conflict-accepted");
  });
}

test("Duet apply errors stay in the review bar and allow retry", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary&applyError");
  const panel = page.locator("[data-proposed-changes-panel]");
  const before = (await stageTextAndDecision(page)).text;
  await view.accept.click();
  await expect(panel.getByText("conflict — source unchanged")).toBeVisible();
  expect((await stageTextAndDecision(page)).text).toBe(before);
  await captureStageProposal(
    page,
    "apply-error",
    process.env.CATALEX_485_PARITY_ARTIFACTS,
  );
  await view.accept.click();
  await expect(panel).toHaveCount(0);
  expect((await stageTextAndDecision(page)).text).toBe(
    ownedSummaryProposal.join("\n"),
  );
});

test("Duet waiting link opens the owning chat on its stage", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary&waiting");
  await expect(view.accept).toBeVisible();
  await view.row("Free Discussion").click();
  await expect(view.title).toHaveText("Free Discussion");
  const waiting = page.getByText("Waiting for review of", { exact: false });
  await waiting.getByRole("button").click();
  await expect(view.title).toHaveText("Summary");
  await expect(stageComposer(page)).toBeVisible();
  await expect(view.accept).toBeVisible();
  await captureStageProposal(
    page,
    "waiting-link-moves",
    process.env.CATALEX_485_PARITY_ARTIFACTS,
  );
});

test("Duet refinement receives edited stage wording at the live selection coordinates", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary");
  await expect(view.accept).toBeVisible();
  const before = (await stageTextAndDecision(page)).text;
  const edit = "Reviewer wording above the draft.";
  await selectReviewRange(view.editor, 0, 0);
  await page.keyboard.insertText(`${edit}\n`);
  const lineStart = edit.length + 1 + ownedSummaryProposal[0].length + 1;
  await selectReviewRange(view.editor, lineStart, lineStart + 19);
  const badge = stageDrawer(page).getByRole("button", {
    name: "Show selection @Summary:3:1-3:20",
  });
  await expect(badge).toBeVisible();
  await stageComposer(page).fill("Refine the selected wording.");
  await stageComposer(page).press("Enter");
  const lines = view.editor.locator(":scope > .cm-line");
  await expect(lines.last()).toHaveText(
    "Refinement 1: Report the time per document.",
  );
  await expect(lines.first()).toHaveText(edit);
  expect((await stageTextAndDecision(page)).text).toBe(before);
  const [request] = await page.evaluate(() =>
    window.__reviewerRoundHarness!.runtimeRequests(),
  );
  expect(request.prompt).toContain(
    "Range: line 3, column 1 to line 3, column 20\nText:\nThe evaluation cost",
  );
});

test("Reviewer scopes new tabs, shortcuts, saved history, and status by stage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const navigation = page.getByRole("navigation", { name: "Review steps" });
  const drawer = stageDrawer(page);
  const freeNewTab = navigation.getByRole("button", {
    name: "New tab",
    exact: true,
  });
  const savedChats = () =>
    page.evaluate(() => window.__reviewerRoundHarness!.savedChats());
  const activeTab = () =>
    page.evaluate(async () => {
      const modulePath = "/src/renderer/stores/agent-chat-store.ts";
      const { useAgentChatStore } = (await import(
        modulePath
      )) as typeof import("../src/renderer/stores/agent-chat-store");
      const { activeTabId, tabs } = useAgentChatStore.getState();
      return tabs.find(({ id }) => id === activeTabId);
    });

  await freeNewTab.click();
  await expect(freeDiscussionInput(page)).toBeEditable();
  const discussion = (await activeTab())!.id;
  const initialChats = await savedChats();
  await freeNewTab.click();
  await expect.poll(async () => (await activeTab())?.id).toBe(discussion);
  expect(await savedChats()).toEqual(initialChats);

  await page.evaluate(() => window.__reviewerRoundHarness!.holdNextReply());
  await freeDiscussionInput(page).fill("Can you compare their methods?");
  await freeDiscussionInput(page).press("Enter");
  const discussionRow = navigation.getByRole("button", {
    name: /Can you compare their methods/,
  });
  await expect(
    discussionRow.getByRole("img", { name: "Agent working" }),
  ).toBeVisible();

  await navigation
    .getByRole("button", { name: "Summary", exact: true })
    .click();
  await selectDrawerSize(drawer, "Half");
  const newTab = drawer.getByRole("button", { name: "New tab", exact: true });
  await newTab.click();
  await expect(newTab).toBeDisabled();
  await page.evaluate(() => window.__reviewerRoundHarness!.holdNextReply());
  await stageComposer(page).fill("How clear is the summary?");
  await stageComposer(page).press("Enter");
  const summary = drawer.getByRole("button", {
    name: /How clear is the summary/,
  });
  await expect(
    summary.getByRole("img", { name: "Agent working" }),
  ).toBeVisible();

  const history = drawer.getByRole("button", { name: "Session history" });
  await history.click();
  const row = page
    .getByRole("menuitem")
    .filter({ hasText: "How clear is the summary?" });
  await expect(row.getByRole("img", { name: "Agent working" })).toBeVisible();
  await expect(row).toContainText("Codex");
  await expect(
    page.getByRole("menuitem").filter({ hasText: "Can you compare" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Archived/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await summary.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Open in pop-out" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("menuitem", { name: "Archive chat" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await newTab.click();
  const pinned = drawer.locator("[data-new-chat-tab]");
  const strip = drawer.locator("[data-chat-tab-strip]");
  await expect(
    pinned.getByRole("button", { name: "New Chat", exact: true }),
  ).toBeVisible();
  expect((await pinned.boundingBox())!.x).toBeGreaterThan(
    (await strip.boundingBox())!.x,
  );
  await expect(newTab).toBeDisabled();
  const empty = (await activeTab())!.id;
  const newTabShortcut = await page.evaluate(() =>
    navigator.platform.startsWith("Mac") ? "Meta+t" : "Control+t",
  );
  await page.keyboard.press(newTabShortcut);
  await expect.poll(async () => (await activeTab())?.id).toBe(empty);
  await page.keyboard.press("Control+Shift+Tab");
  await expect
    .poll(async () => (await activeTab())?.title)
    .toBe("How clear is the summary?");
  await expect
    .poll(async () => (await savedChats()).length)
    .toBe(initialChats.length + 2);

  await newTab.click();
  const beforeReload = (await activeTab())!.id;
  await page.reload();
  await expect(summary).toBeVisible();
  await expect.poll(async () => (await activeTab())?.id).not.toBe(beforeReload);
  await expect
    .poll(async () => (await savedChats()).length)
    .toBe(initialChats.length + 2);
});

test("Reviewer chat pop-out sends on the same chat and stage", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const drawer = stageDrawer(page);
  await selectDrawerSize(drawer, "Half");
  const chat = drawer.locator("[data-chat-tab-strip]").getByRole("button", {
    name: "Check my summary against the paper.",
  });
  await chat.click({ button: "right" });
  const opened = page.waitForEvent("popup");
  await page.getByRole("menuitem", { name: "Open in pop-out" }).click();
  const popup = await opened;
  await expect(popup.locator("[data-panel-window-title]")).toHaveText(
    "Check my summary against the paper.",
  );

  const nav = page.getByRole("navigation", { name: "Review steps" });
  await nav.getByRole("button", { name: "Strong Points", exact: true }).click();
  const composer = popup.locator("[data-chat-composer-input]");
  const request = "Please clarify the Summary wording from this window.";
  await composer.fill(request);
  await composer.press("Enter");
  await expect(popup.getByText(stageReply)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__reviewerRoundHarness!.runtimeRequests().at(-1),
      ),
    )
    .toMatchObject({
      projectPath: expect.stringContaining("/reviews/"),
      reviewStage: "summary",
    });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window
            .__reviewerRoundHarness!.savedChats()
            .find((chat) => chat.shared_session_id === "demo-chat-summary")
            ?.messages,
      ),
    )
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: { content: [{ type: "text", text: request }] },
        }),
      ]),
    );
  await enqueueStageDraft(page, "ask", "summary");
  await expect(
    nav.getByRole("button", { name: "Summary. Proposal waiting" }),
  ).toBeVisible();
  await popup.close();
});
