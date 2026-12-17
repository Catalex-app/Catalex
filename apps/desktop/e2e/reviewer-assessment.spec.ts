import { expect, test, type Locator } from "@playwright/test";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import {
  summaryDraft,
  selectReviewRange,
  stageStatus,
  setStageStatus,
} from "./reviewer-helpers";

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

test("Trace prints the output with folded details expanded @release", async ({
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

test("Guided Full Review and Trace stay live @release", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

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

  const edited =
    "The evaluation should cover a broader set of document formats.";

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
  await expect(chip.locator(".lucide-contrast")).toHaveClass(/text-yellow-500/);
  await expect(chip.locator(".lucide-circle-question-mark")).toBeVisible();
  await expect(chip).not.toHaveAttribute("aria-haspopup");
  await chip.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.mouse.move(0, 0);

  await chip.hover();
  await expect(tooltip).toHaveText("Still empty: Questions, Confidence score.");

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
  await expect(page.getByRole("button", { name: /generate/i })).toHaveCount(0);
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

  await page.evaluate(() => {
    const harness = (window as Window & { __TAURI_INTERNALS__: BrowserHarness })
      .__TAURI_INTERNALS__;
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
  await expect(trace.getByRole("region", { name: "Statement" })).toBeVisible();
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

test("Full Review section markers open their stages by pointer and keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");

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
    expect(markerBox!.x + markerBox!.width).toBeLessThanOrEqual(headingBox!.x);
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

test("Guided Trace discloses settled wording and fits in Split", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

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
  const words = await trace.getByText(/words still in the review/).innerText();

  await summary.click();
  await expect(sections.getByText("First draft: Reviewer")).toHaveCount(1);
  await expect(sections.getByText("Codex", { exact: true })).toBeVisible();
  const accepted = sections.getByText("Suggest wording · accepted", {
    exact: true,
  });
  await expect(accepted).toBeVisible();
  await expect(sections.locator("mark").first()).toContainText("The results");

  await sections.locator("[data-trace-pair]").scrollIntoViewIfNeeded();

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
    await expect(sections.getByText(heading, { exact: true })).toBeVisible();
    await sections.locator("[data-trace-pair]").scrollIntoViewIfNeeded();

    await trigger.click();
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

  await page.setViewportSize({ width: 800, height: 660 });
  await trace.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(grid).toBeInViewport();
  await expect
    .poll(() =>
      trace.evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1440, height: 900 });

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
  await expect(record.getByText(/Verified source|Offered wording/)).toHaveCount(
    0,
  );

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
  expect(markdown).toContain("### Suggest wording · accepted, later rewritten");
  expect(markdown).toContain("### Suggest wording · declined");

  const viewMode = page.getByRole("tablist", { name: "Workspace view mode" });
  await page.setViewportSize({ width: 1920, height: 1050 });
  await viewMode.getByRole("tab", { name: "Review", exact: true }).click();
  await expect(trace.locator(":scope > div")).toHaveCSS("width", "980px");
  await viewMode.getByRole("tab", { name: "Split", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const handle = page.getByRole("separator", {
    name: "Resize review writing pane",
  });
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  await expect(handle).toBeVisible();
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
  await expect(page.getByTestId("markdown-editor-statistics")).toHaveAttribute(
    "aria-label",
    /of .* characters selected/,
  );
});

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
});

test("Guided Assessment edits scales together @release", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });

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
  const card = (name: string) => list.getByRole("group", { name, exact: true });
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

  await row.click();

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
      Math.abs((await dots.boundingBox())!.x - (await track.boundingBox())!.x),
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
  expect((await note.boundingBox())!.height).toBeGreaterThan(initialBox.height);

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

  await overall.hover({ position });
  await expect(segment(0)).toHaveCSS("background-color", previewFill);
  await expect(segment(9)).toHaveCSS("background-color", emptyFill);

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
  ).toBeLessThanOrEqual(await list.evaluate((element) => element.clientWidth));
  const stepField = editor.getByRole("spinbutton", { name: "Step" });
  await editor.getByRole("spinbutton", { name: "To" }).focus();
  await page.keyboard.press("Tab");
  await expect(stepField).toBeFocused();
  await expect(stepField).toHaveCSS("outline-style", "none");
  await expect(stepField.locator("..")).toHaveCSS("border-top-style", "solid");
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });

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
  await expect(list.locator('[role="group"] + button')).toHaveText("Add scale");
  await expect(list.getByRole("group").last()).toHaveAccessibleName(
    "New scale",
  );
  await expect(added.getByRole("spinbutton", { name: "From" })).toHaveValue(
    "1",
  );
  await expect(added.getByRole("spinbutton", { name: "To" })).toHaveValue("5");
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
    await page.evaluate(() => window.__reviewerRoundHarness!.runtimeRequests()),
  ).toHaveLength(0);
});

test.describe("Assessment focus", () => {
  test.use({ deviceScaleFactor: 2 });

  test("follows reading order and matches composer focus", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto("/?debug=reviewer-workspace&demo=all");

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

    const stage = page
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name: "Assessment", exact: true });
    await stage.click();
    const panel = page.locator("[data-review-assessment]");
    const edit = panel.getByRole("button", { name: "Edit scales" });
    const expand = panel.locator("[data-panel-expand-control]");
    const cards = panel.locator("[data-review-scale-list]").getByRole("group");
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
    const surfaceMatchesComposer = async (input: Locator, pseudo?: string) => {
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

    await tab(note);
    await keyboardOutline(note);
    await page.keyboard.press("Enter");
    await expect(textarea).toBeFocused();
    await surfaceMatchesComposer(textarea, "::after");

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

    await numberPill.click({ position: { x: 8, y: 12 } });
    await expect(from).toBeFocused();
    await surfaceMatchesComposer(from);

    await page.keyboard.type("2");
    await expect(from).toHaveValue("2");
    await from.click();
    await page.keyboard.type("3");
    await expect(from).toHaveValue("3");
    await grip.click();
    await noOutline(grip);
    await trash.click();
    await noOutline(card.getByRole("button", { name: "Confirm delete scale" }));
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
});
