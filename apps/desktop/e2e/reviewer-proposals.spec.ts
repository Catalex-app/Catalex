import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import type { AgentWorkspaceSession } from "../src/renderer/lib/agent-workspace";
import {
  stageDrawer,
  stageComposer,
  summaryDraft,
  stagePrompt,
  showStagePrompts,
  selectReviewRange,
  enqueueStageDraft,
} from "./reviewer-helpers";

const ownedSummaryProposal = [
  "This wording came from the agent draft.",
  "The evaluation cost is unclear.",
];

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

  await view.accept.click();
  await expect(view.title).toHaveText("Summary");
  await expect(view.navigator).toHaveCount(0);
  await expect(view.status.and(page.getByRole("button"))).toHaveText(
    "In progress",
  );
});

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

  await next.click();
  await expect(view.title).toHaveText("Weak Points");
  await expect(counter).toHaveText("Review2/3");
  await expect(view.accept).toBeVisible();
  await expectSelectionBadge("Weak Points", 0);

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

    await expect(view.title).toBeInViewport();
    await expect(view.navigator).toBeInViewport({ ratio: 1 });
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
});

test("Duet stage proposals accept and reject wording in place as the count drops @release", async ({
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

  await view.row("Questions").click();
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await view.row("Summary").click();
  await expect(preview).toHaveAttribute("aria-pressed", "true");
  await expect(heading).toBeVisible();
  await enqueueStageDraft(page, "ask", "summary");
  await expect(view.reject).toBeVisible();
  await expect(view.editor).toBeVisible();
  await expect(switcher).toHaveCount(0);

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

  await link.click();
  await expect(view.title).toHaveText("Summary");
  await expect(view.accept).toBeVisible();
  await expect(view.navigator.getByRole("status")).toHaveAccessibleName(
    "1 of 2 sections awaiting review",
  );
});

test("Duet demo opens a chat-owned Summary draft for refinement and review", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(stageDraftDemo("summary"));
  const view = stageProposalView(page);
  const drawer = stageDrawer(page);
  const proposalLine = view.editor.locator(".cm-line").nth(1);
  const badge = drawer.getByRole("button", {
    name: "Show selection @Summary:2:1-2:20",
  });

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

  const lineStart = "This wording came from the agent draft.\n".length;
  await selectReviewRange(view.editor, lineStart, lineStart + 19);
  await expect(badge).toBeVisible();

  await stageComposer(page).fill("Make the selected wording more specific.");
  await stageComposer(page).press("Enter");
  const lastLine = view.editor.locator(".cm-line").last();
  await expect(lastLine).toHaveText(
    "Refinement 1: Report the time per document.",
  );
  await expect(view.accept).toBeVisible();
  await expect(badge).toHaveCount(0);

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

  await page.reload();
  await expect(view.reject).toBeVisible();
  await view.reject.click();
  await expect(view.waitingRows).toHaveCount(0);
  await expect(lastLine).toHaveText(acceptedLine);
  await expect.poll(pendingDrafts).toEqual([]);
});

test("Duet live stage draft follows its round and saves typing after acceptance @core", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page);
  await enqueueStageDraft(page, "ask");
  await expect(view.navigator.getByRole("status")).toHaveText("Review1/1");
  await expect(view.status).toHaveCount(0);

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

  await view.editor.fill("Typing after acceptance");
  await expect
    .poll(() =>
      page.evaluate(() => window.__reviewerHarness!.load().steps[0].text),
    )
    .toBe("Typing after acceptance");
});

test("Duet live stage draft refreshes Summary after automatic apply", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page);
  await expect(view.status).toHaveText("Done");
  await enqueueStageDraft(page, "edit");
  await expect(view.editor).toHaveText(
    "This wording came from the agent draft.",
  );
  await expect(view.status).toHaveText("In progress");
  await expect(view.waitingRows).toHaveCount(0);
  await expect(view.accept).toHaveCount(0);
});

test("Duet stage saves use Author's external change review @release", async ({
  page,
}) => {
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

  const replaceMergeText = async (text: string) => {
    await view.editor.locator(".cm-line").first().click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(text);
    await expect(view.editor.locator(".cm-line")).toHaveText(text);
  };
  await replaceMergeText("Reviewer wording.");
  await expect(bar).toBeVisible();
  await replaceMergeText("Reviewed wording.");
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

test("Duet chunks navigate, undo, and settle a mixed decision with edited wording @release", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary&chunks");

  const nav = page.getByRole("group", { name: "Change navigation" });
  const status = nav.getByRole("status");
  const beforeState = await stageTextAndDecision(page);
  const before = beforeState.text;
  await expect(status).toHaveText("1/3");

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
  test(`Duet conflict ${accept ? "acceptance keeps non-overlapping typing" : "rejection keeps the current stage"} @release`, async ({
    page,
  }) => {
    const view = await setupStageDraftDemo(page, "summary&conflict");

    const conflict = page.locator("[data-three-way-ancestor]").first();
    await expect(conflict).toContainText("Sample count: 10.");
    const before = (await stageTextAndDecision(page)).text;
    if (accept) {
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
  });
}

test("Duet apply errors stay in the review bar and allow retry @core", async ({
  page,
}) => {
  const view = await setupStageDraftDemo(page, "summary&applyError");
  const panel = page.locator("[data-proposed-changes-panel]");
  const before = (await stageTextAndDecision(page)).text;
  await view.accept.click();
  await expect(panel.getByText("conflict — source unchanged")).toBeVisible();
  expect((await stageTextAndDecision(page)).text).toBe(before);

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
}) => {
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
});
