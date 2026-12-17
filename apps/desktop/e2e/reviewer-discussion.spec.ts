import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ReviewWorkflow } from "../src/renderer/lib/reviewer-workflow";
import {
  stageDrawer,
  stageComposer,
  stageReply,
  summaryDraft,
  stagePrompt,
  showStagePrompts,
  freeDiscussion,
  freeDiscussionInput,
  addReviewedPdf,
  viewReviewedPdf,
  selectDrawerSize,
  selectReviewRange,
  enqueueStageDraft,
} from "./reviewer-helpers";

const stageTitle = "Check my draft against the paper and exp...";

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

test("Free Discussion presets use paper selections", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });

  await page.goto("/?debug=reviewer-workspace&antigravity");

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

  await selectReviewerPdfExcerpt(page);
  const badgeName = /Show selection PDF p\.1 · @paper\.pdf/;
  const badge = pane
    .locator("[data-chat-composer-surface]")
    .getByRole("button", { name: badgeName });
  await expect(badge).toHaveAttribute("data-selection-pinned", "false");
  await badge.getByRole("button", { name: "Pin selection" }).click();
  await expect(badge).toHaveAttribute("data-selection-pinned", "true");
  for (const prompt of prompts) await expect(prompt).toBeEnabled();

  await prompts[0].click();
  const explanation =
    "Explain what the attached passage says in plain terms. Define the terms and notation it uses. Do not evaluate it.";
  const chatTitle = "Explain what the attached passage says i...";
  const sent = pane.locator("[data-chat-messages]").getByText(explanation);
  await expect(sent).toBeVisible();
  await expect(pane.getByText(/method across several datasets/)).toBeVisible();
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

  await badge.getByRole("button", { name: "Remove context" }).click();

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
  await trace.getByRole("button", { name: "1 exchange", exact: true }).click();
  const record = trace.getByText(`Free Discussion · ${chatTitle}`);
  await expect(record).toBeVisible();
  await expect(trace.getByText(explanation)).toBeVisible();
  await expect(trace.getByText(/method across several datasets/)).toBeVisible();
  await record.scrollIntoViewIfNeeded();

  await page.goto("/?debug=markdown-settings&section=agent");
  await page.getByRole("tab", { name: "Reviewer", exact: true }).click();
  const library = page.locator('[data-settings-row-id="agent-prompt-library"]');
  for (const title of titles) {
    await expect(
      library.getByRole("switch", { name: `Enable ${title}` }),
    ).toBeChecked();
  }
  await library.evaluate((element) =>
    element.scrollIntoView({ block: "center" }),
  );
});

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

test("Free Discussion keeps live paper selections through chat focus and sends them @release", async ({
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

  await input.click();
  await input.pressSequentially("What");
  await expect(input).toHaveValue("What");
  await expect(first).toHaveAttribute("data-selection-pinned", "false");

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
});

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

  const before = await scroll();
  await pinned.focus();
  await expect(preview).toBeInViewport();
  await input.focus();
  await expect(preview).toHaveCount(0);
  await pinned.hover();
  await expect(preview).toBeInViewport();
  expect(await scroll()).toEqual(before);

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

test("Free Discussion works before Summary @release", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/?debug=reviewer-workspace");

  const nav = page.getByRole("navigation", { name: "Review steps" });
  const row = (name: string) => nav.getByRole("button", { name, exact: true });
  const free = row("Free Discussion");
  const summary = row("Summary");
  const newChat = row("New tab");
  const untitledChat = nav.getByRole("button", { name: /^New Chat\b/ });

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

  await expect(row("Strong Points")).toHaveAttribute(
    "aria-description",
    "Locked",
  );
  await expect(
    page.locator("canvas[data-pdf-rendered-scale]").first(),
  ).toBeVisible();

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

  const question = "How did the authors evaluate their method?";
  const chatTitle = "How did the authors evaluate their metho...";
  const firstChat = nav.getByRole("button", { name: chatTitle });
  await expect(untitledChat).toHaveCount(0);
  await composer.fill(question);
  await composer.press("Enter");
  await expect(pane.getByText(question, { exact: true })).toBeVisible();
  await expect(pane.getByText(/method across several datasets/)).toBeVisible();
  await expect(row("Full Review")).toHaveAttribute(
    "aria-description",
    "Locked",
  );
  await expect(row("Trace")).toHaveAttribute("aria-description", "Locked");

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
          section.querySelector('nav [aria-current="true"] > span:last-child'),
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
  await trace.getByRole("button", { name: "1 exchange", exact: true }).click();
  await expect(trace.getByText(`Free Discussion · ${chatTitle}`)).toBeVisible();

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

test("Guided writing expansion preserves the mounted nano and Half drawer", async ({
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

  const toggleWritingPanel = async (expanding: boolean) => {
    if (expanding)
      await page
        .getByRole("button", { name: "More Review view actions", exact: true })
        .click();
    const action = expanding
      ? page.getByRole("menuitem", { name: "Expand Review", exact: true })
      : page.getByRole("button", { name: "Restore Review", exact: true });
    await action.click();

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

  await toggleWritingPanel(true);
  expect(
    await originalComposer.evaluate((element) => element.isConnected),
  ).toBe(true);
  await expect(composer).toHaveValue(draft);

  await toggleWritingPanel(false);
  expect(
    await originalComposer.evaluate((element) => element.isConnected),
  ).toBe(true);
  await expect(composer).toHaveValue(draft);
  await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect
    .poll(() => drawer.evaluate((element) => element.offsetHeight))
    .toBe(height);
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
});

test("Guided stage selection uses shared badges and sends the unsaved range @release", async ({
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

test("Guided nano hands off to Half and keeps Files in Freeform", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/?debug=reviewer-workspace&nano-models");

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

  await page.getByRole("textbox", { name: "Review point" }).fill(summaryDraft);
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

test("Guided stage chat sends pinned paper selections", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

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
  await expect(sent.getByRole("button", { name: /Pin selection/ })).toHaveCount(
    0,
  );
  await expect(drawer.getByText(stageReply)).toBeVisible();
  const request = await page.evaluate(() =>
    window.__reviewerRoundHarness!.runtimeRequests().at(-1),
  );
  expect(request?.reviewStage).toBe("weakPoints");
  expect(request?.prompt).toContain("supplement.pdf");
  expect(request?.prompt).toContain("Your abstract here.");
  await expect(material).toHaveCount(0);
});

async function verifyInlineReferences(page: Page, reply: Locator) {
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

test("Guided reply references open temporary PDF highlights @release", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&repeatedReference");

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
  await verifyInlineReferences(page, reply);
});

test("Guided stage chats keep separate history and drafts @release", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/?debug=reviewer-workspace");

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

  await expect(
    page.getByTestId("pdf-scroll-container").locator("canvas").first(),
  ).toBeVisible();
  await enlargeChat(page);
  await expect(messages.getByText(question, { exact: true })).toBeInViewport();
  await expect(messages.getByText(stageReply)).toBeInViewport();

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

  await expect
    .poll(async () =>
      (await persisted()).map((chat) => chat.reviewStage).sort(),
    )
    .toEqual(["strongPoints", "summary"]);
  await expect(editor).toHaveText(
    "The paper compares its method with two baselines.",
  );
  await expect(page.getByRole("button", { name: "Accept All" })).toHaveCount(0);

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

  await history.click();
  const savedSummary = page
    .getByRole("menuitem")
    .filter({ hasText: summaryTitle });
  await expect(savedSummary).toBeVisible();
  await expect(
    page.getByRole("menuitem").filter({ hasText: "New Chat" }),
  ).toHaveCount(0);
  await expect(page.getByRole("menuitem")).toHaveCount(1);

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

  await page.reload();
  await row("Summary").click();
  await expect(summaryChat).toBeVisible();
  await history.click();
  await savedSummary.click();
  await expect(messages.getByText(question, { exact: true })).toBeVisible();
});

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

test("Guided floats the shared drawer inside its editor", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/?debug=reviewer-workspace&demo=all");

  const pane = page.locator('[data-reviewer-workspace="discussion"]');
  const card = pane.locator('[data-review-card="editor"]');
  const drawer = page.locator("[data-chat-drawer-panel]");
  const editor = card.getByRole("textbox", {
    name: "Review point",
    exact: true,
  });
  const input = stageComposer(page);
  const expectPaper = async () => {
    await expect(
      page
        .getByTestId("pdf-scroll-container")
        .locator("canvas[data-pdf-rendered-scale]")
        .first(),
    ).toBeVisible({ timeout: 20_000 });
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
  await expectPaper();

  await page.setViewportSize({ width: 920, height: 660 });
  const narrowGap = await checkMini();
  await expectPaper();
  await model.click();
  const modelSettings = page.getByRole("dialog", { name: "Model settings" });
  await expect(modelSettings).toBeVisible();
  await modelSettings.press("Escape");
  await expect(modelSettings).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });

  await editor.fill(
    [
      ...Array.from({ length: 69 }, (_, index) => `Summary line ${index + 1}.`),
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
  await expectPaper();
  await selectDrawerSize(drawer, "Half");
  await checkLastLine();
  await expect
    .poll(() => drawer.evaluate((panel) => panel.getAnimations().length))
    .toBe(0);
  await expect(reply).toBeInViewport();
  await expectPaper();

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
  await page.keyboard.press("ControlOrMeta+t");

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
