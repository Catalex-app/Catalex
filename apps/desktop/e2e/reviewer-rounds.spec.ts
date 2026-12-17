import { expect, test, type Locator } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import type { ReviewAction } from "../src/renderer/lib/reviewer-workflow";
import {
  stageDrawer,
  stageComposer,
  stageReply,
  showStagePrompts,
  freeDiscussion,
  freeDiscussionInput,
  addReviewedPdf,
  viewReviewedPdf,
  selectDrawerSize,
  stageStatus,
  setStageStatus,
} from "./reviewer-helpers";

const reviewerModeLabels = { Guided: "Duet", Freeform: "Artisan" };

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

test("an outgoing assistant reply and citation cannot change the new round @release", async ({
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

test("manages review rounds @release", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/?debug=reviewer-workspace&demo=all");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = (name: string) => page.getByRole("dialog", { name });

  await expect(button("Review rounds")).toBeVisible();
  await expect(button("Review rounds").locator(".lucide-clock")).toHaveCount(1);

  const renderedPage = page.locator("canvas[data-pdf-rendered-scale]").first();
  await expect(renderedPage).toBeVisible();
  await page.evaluate(() => {
    const harness = window.__reviewerHarness!;
    const workflow = harness.load();
    workflow.dimensions[0].step = 0.5;
    harness.replace(workflow);
  });

  await button("New review round").click();
  const create = dialog("New review round");
  const scales = create.getByRole("checkbox", { name: "Scales" });
  await expect(create.getByText("Carry over", { exact: true })).toBeVisible();
  await expect(create.getByRole("checkbox")).toHaveCount(1);
  await expect(scales).toBeChecked();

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

test("Guided status announces drafting without animation under reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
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

  await input.fill("A draft in progress.");
  await expect(summary).toHaveAccessibleDescription("In progress");
  await expect(indicator.locator(".lucide-contrast")).toBeVisible();
  await expect(nav.locator(".file-status-glyph")).toHaveCount(0);
  expect(
    await indicator.evaluate(
      (element) => element.getAnimations({ subtree: true }).length,
    ),
  ).toBe(0);
});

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

test("Guided header arrows follow saved files and Review stages", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });

  await page.goto("/?debug=reviewer-workspace");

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
  const row = (name: string) => nav.getByRole("button", { name, exact: true });

  await expect(viewed).toContainText("paper.pdf");
  await expect(previousFile).toHaveCount(0);
  await expect(nextFile).toHaveCount(0);
  await addReviewedPdf(page, "supplement.pdf");
  await addReviewedPdf(page, "proofs.pdf");
  await expect(previousFile).toBeDisabled();
  await expect(row("Strong Points")).toHaveAccessibleDescription("Locked");
  await expect(nextSection).toBeDisabled();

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
  await expect(row("Free Discussion")).toHaveAttribute("aria-current", "step");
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
});

test("Guided refreshes review files from the dialog @release", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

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

  await expect(header.getByRole("button", { name: /refresh/i })).toHaveCount(0);
  await expect(header.locator("svg.lucide-files")).toBeVisible();
  await expect(refresh).toBeEnabled();
  expect(await reads()).toBe(0);
  await addFile("supplement.pdf");
  await title.click();
  await expect(cards).toHaveCount(2);
  await expect(cards.first().getByText("Main", { exact: true })).toBeVisible();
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
      [cards.first(), cards.last(), add, refresh, cancel, save].map((control) =>
        control.boundingBox(),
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

  await add.click();
  await expect(page.getByRole("option", { name: "proofs.pdf" })).toBeVisible();

  await add.press("Escape");
  await expect(page.getByRole("listbox", { name: "Add file" })).toBeHidden();
  await refresh.focus();
  await expect(refresh).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(refresh).toBeDisabled();
  await expect(refresh.locator("svg")).toHaveCSS("animation-name", "spin");
  await expect.poll(reads).toBe(1);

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

  await page.setViewportSize({ width: 280, height: 400 });
  const [narrowRefresh, narrowCancel, narrowSave] = await Promise.all(
    [refresh, cancel, save].map((control) => control.boundingBox()),
  );
  expect(narrowRefresh!.y + narrowRefresh!.height).toBeLessThan(
    narrowCancel!.y,
  );
  expect(narrowCancel!.y).toBe(narrowSave!.y);
});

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

for (const input of ["paste", "typing"]) {
  test(`Guided stages unlock and keep one document per text stage with ${input} @release`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto("/?debug=reviewer-workspace");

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

    for (const name of stages.slice(1)) {
      await expect(row(name)).toBeEnabled();
      await expect(row(name)).toHaveAccessibleDescription("Locked");
    }
    await expect(chip).toHaveText("Not started");
    await expect(chip.and(page.getByRole("button"))).toHaveCount(0);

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

    await chip.click();
    const items = page.getByRole("menuitemradio");
    await expect(items).toHaveText(["In progress", "Done"]);
    await expect(items.first()).toHaveAttribute("aria-checked", "true");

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

    for (const name of stages.slice(0, 6)) {
      await expect(
        nav.getByRole("button", { name: `Expand ${name}` }),
      ).toHaveCount(0);
      await expect(
        nav.getByRole("button", { name: `Collapse ${name}` }),
      ).toHaveCount(0);
    }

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
    if (input === "paste") {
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

    await setStageStatus(page, "Done");
    await expect(weakPointsRow).toHaveAccessibleDescription("Done");
    await expect(
      weakPointsRow.locator("svg.lucide-circle-check"),
    ).toBeVisible();
    await expect(originalKept).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    await expect(editorLines).toHaveText(points);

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
    // Clear in one operation. A stage refresh between Select All and Backspace
    // can collapse the selection, leaving the Summary unchanged.
    await editor.fill("");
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

    await row("Summary").click();
    await editor.fill("A replacement Summary draft.");
    await row("Weak Points").click();
    await expect(editor).toContainText("The evaluation uses few datasets.");
  });
}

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
  const expectRenderedZoom = async () => {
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
      await expectRenderedZoom();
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

  const expectRenderedZoom = async () => {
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
          if (width === 1440 && (!collapsed || mode === "Freeform"))
            await expectRenderedZoom();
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
  await expectRenderedZoom();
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
