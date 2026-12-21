import { expect, type Locator, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function expectLeftChangeBar(editor: Locator, gutterClass: string) {
  const bar = editor.locator(gutterClass);
  await expect(bar).toBeVisible();
  const [barBox, gutters, lineNumbers] = await Promise.all([
    bar.boundingBox(),
    editor.locator(".cm-gutters").boundingBox(),
    editor.locator(".cm-lineNumbers").boundingBox(),
  ]);
  expect(barBox!.x - gutters!.x).toBeCloseTo(4, 2);
  expect(barBox!.width).toBe(4);
  expect(lineNumbers!.x - barBox!.x - barBox!.width).toBeCloseTo(2, 2);
}

test("agent execution keeps the source editor and source PDF visible", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&agentDraft=working&withPdf", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(page.locator('[data-agent-draft-banner="true"]')).toHaveCount(0);
  await expect(page.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await expect(page.locator(".cm-editor")).toContainText(
    "This paragraph is the original text.",
  );
  await expect(page.locator(".cm-editor")).not.toContainText(
    "proposed change from the assistant",
  );
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          window.__editorDiffHarness?.getState?.().compileRequestContents ?? [],
      ),
    )
    .toContain(
      "% Diff harness\n\\documentclass{article}\n\\begin{document}\n\\section{Draft}\nThis paragraph is the original text.\n\\end{document}\n",
    );

  await saveEvidence(page, {
    path: "test-results/agent-workspace-working.png",
    fullPage: true,
  });
});

test("completed Ask draft uses a compact chat link to open the existing review", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&agentDraft=review&withChat", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  if (!(await page.locator("[data-chat-messages]").isVisible())) {
    await page.getByRole("button", { name: "Toggle drawer" }).click();
  }

  const reviewLink = page.locator('[data-agent-workspace-review-link="true"]');
  await expect(reviewLink).toHaveText("Review draft (1 change)");
  await expect(page.getByRole("button", { name: "Accept draft" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Reject draft" })).toHaveCount(
    0,
  );

  await saveEvidence(page, {
    path: "test-results/agent-workspace-chat-link.png",
    fullPage: true,
  });

  await reviewLink.click();
  await expect(
    page.locator('[data-proposed-changes-panel="true"]'),
  ).toContainText("Review draft");
});

test("recovered draft opens its chat and review state without an error banner", async ({
  page,
}) => {
  await page.goto(
    "/?debug=editor-diff&agentDraft=review&recoverDraft&withChat",
    { waitUntil: "domcontentloaded" },
  );

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  const chatMessages = page.locator("[data-chat-messages]");
  await expect(chatMessages.getByText("Polish this paragraph")).toBeVisible();
  await expect(
    chatMessages.getByText("Polished the paragraph and verified the document."),
  ).toBeVisible();
  await expect(
    page.getByText("Recovered an unsettled agent draft", { exact: false }),
  ).toHaveCount(0);
  await expect(page.locator("[data-chat-error-composer]")).toHaveCount(0);
  await expect(
    page.locator('[data-proposed-changes-panel="true"]'),
  ).toContainText("Review draft");

  await saveEvidence(page, {
    path: "test-results/agent-workspace-recovered-chat.png",
    fullPage: true,
  });
});

test("completed Ask draft enters review with the accepted editor and PDF case", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&agentDraft=review&withPdf", {
    waitUntil: "domcontentloaded",
  });

  const panel = page.locator('[data-proposed-changes-panel="true"]');
  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(panel).toContainText("Review draft");
  await expect(panel).not.toContainText("modified");
  await expect(page.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await expect(page.getByRole("button", { name: /Reject All/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Accept All/ })).toBeVisible();
  await expect(page.locator(".cm-editor")).toContainText(
    "This paragraph has a proposed change from the assistant.",
  );
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          window.__editorDiffHarness?.getState?.().compileRequestContents ?? [],
      ),
    )
    .toContain(
      "% Diff harness\n\\documentclass{article}\n\\begin{document}\n\\section{Revised Draft}\nThis paragraph has a proposed change from the assistant.\n\\end{document}\n",
    );

  await saveEvidence(page, {
    path: "test-results/agent-workspace-review.png",
    fullPage: true,
  });
});

test("AI review puts reject actions before accept actions", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator(".cm-chunkButtons").first()).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);

  const [blockReject, blockAccept, rejectAll, acceptAll] = await Promise.all([
    page
      .locator('.cm-chunkButtons button[name="reject"]')
      .first()
      .boundingBox(),
    page
      .locator('.cm-chunkButtons button[name="accept"]')
      .first()
      .boundingBox(),
    page.getByRole("button", { name: "Reject All", exact: true }).boundingBox(),
    page.getByRole("button", { name: "Accept All", exact: true }).boundingBox(),
  ]);
  expect(blockReject?.x).toBeLessThan(blockAccept?.x ?? 0);
  expect(rejectAll?.x).toBeLessThan(acceptAll?.x ?? 0);

  await saveEvidence(page, {
    path: "test-results/editor-proposed-reject-first.png",
    fullPage: true,
  });
});

test("pending AI review survives Home navigation and an app reload", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&persistentReview=seed", {
    waitUntil: "domcontentloaded",
  });

  const proposalPanel = page.locator('[data-proposed-changes-panel="true"]');
  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(proposalPanel).toBeVisible();
  await expect(page.getByRole("button", { name: /Accept All/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Reject All/ })).toBeVisible();

  const homePendingCount = await page.evaluate(() =>
    window.__editorDiffHarness?.leavePersistentReviewProject?.(),
  );
  expect(homePendingCount).toBe(0);
  await expect(proposalPanel).toHaveCount(0);

  const reopenedPendingCount = await page.evaluate(() =>
    window.__editorDiffHarness?.reopenPersistentReviewProject?.(),
  );
  expect(reopenedPendingCount).toBe(1);
  await expect(proposalPanel).toBeVisible();

  await page.goto("/?debug=editor-diff&persistentReview=restore", {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(proposalPanel).toBeVisible();
  await expect(page.locator(".cm-chunkButtons").first()).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);

  await saveEvidence(page, {
    path: "test-results/editor-restored-ai-review.png",
    fullPage: true,
  });

  await page.getByRole("button", { name: "Accept All", exact: true }).click();
  await expect(proposalPanel).toHaveCount(0);
  const resolvedAfterReopen = await page.evaluate(() => {
    window.__editorDiffHarness?.leavePersistentReviewProject?.();
    return window.__editorDiffHarness?.reopenPersistentReviewProject?.();
  });
  expect(resolvedAfterReopen).toBe(0);
});

test("ignored and unavailable Git baselines hide line markers while untracked files keep them", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&deferDiff=1&gitHead=ignored", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator(".cm-gitChangeGutter")).toHaveCount(0);
  await saveEvidence(page, {
    path: "test-results/editor-ignored-file-no-gutter.png",
    fullPage: true,
  });

  await page.goto("/?debug=editor-diff&deferDiff=1&gitHead=untracked", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  const editor = page.locator(".cm-editor");
  await expect(editor.locator(".cm-gitLineAdd").first()).toBeVisible();
  await expect(editor.locator(".cm-changeGutter")).toHaveCount(0);
  await expectLeftChangeBar(editor, ".cm-gitChangeGutter");
  await saveEvidence(page, {
    path: "test-results/editor-untracked-file-gutter.png",
    fullPage: true,
  });

  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("gitHead", "unavailable");
    history.replaceState(null, "", url);
    window.dispatchEvent(new Event("catalex:git-stats-refresh"));
  });
  await expect(editor.locator(".cm-gitChangeGutter")).toHaveCount(0);
});

test("a narrow two-way Git review keeps its navigator with the title", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&gitConflict=multi", {
    waitUntil: "domcontentloaded",
  });

  const bar = page.locator("[data-git-conflict-panel]");
  const title = bar.getByText("Resolve Git Conflict", { exact: true });
  const navigation = bar.getByRole("group", { name: "Conflict navigation" });
  const keep = bar.getByRole("button", { name: "Keep All Current" });
  const incoming = bar.getByRole("button", { name: "Use All Incoming" });
  await expect(bar).toBeVisible();
  await keep.focus();

  await bar.evaluate((element) => {
    element.style.width = "280px";
  });
  const expectShortcuts = async (visible: boolean) => {
    for (const [button, letter] of [
      [keep, "N"],
      [incoming, "Y"],
    ] as const) {
      const group = button.locator('[data-slot="shortcut-keys"]');
      await expect(group).toHaveCount(1);
      await expect(group).toBeVisible({ visible });
      if (!visible) await expect(group).toHaveCSS("display", "none");
      const keys = group.locator("kbd");
      await expect(keys).toHaveText([/^(⌘|Ctrl)$/, letter]);
      for (const key of await keys.all())
        await expect(key).toBeVisible({ visible });
    }
  };
  await expectShortcuts(false);
  const [titleBox, navigationBox, keepBox, incomingBox, barBox] =
    await Promise.all(
      [title, navigation, keep, incoming, bar].map((item) =>
        item.boundingBox(),
      ),
    );
  expect(titleBox).not.toBeNull();
  expect(navigationBox).not.toBeNull();
  expect(keepBox).not.toBeNull();
  expect(incomingBox).not.toBeNull();
  expect(barBox).not.toBeNull();
  expect(navigationBox!.y).toBeLessThan(titleBox!.y + titleBox!.height);
  expect(keepBox!.y).toBeGreaterThan(navigationBox!.y + navigationBox!.height);
  expect(incomingBox!.y).toBe(keepBox!.y);
  expect(incomingBox!.x + incomingBox!.width).toBeLessThan(
    barBox!.x + barBox!.width,
  );
  await expect(keep).toBeFocused();

  await bar.evaluate((element) => {
    // Leave room for the wider Ctrl modifier on non-Mac platforms.
    element.style.width = "360px";
  });
  await expectShortcuts(true);
  for (const [button, narrow] of [
    [keep, keepBox],
    [incoming, incomingBox],
  ] as const) {
    const group = button.locator('[data-slot="shortcut-keys"]');
    const reclaimed = (await button.boundingBox())!.width - narrow!.width;
    expect(reclaimed).toBeCloseTo((await group.boundingBox())!.width + 4, 0);
  }
  await expect(keep).toBeFocused();
});

test("Git conflicts use a Current versus Incoming merge review", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&gitConflict=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await expect(page.getByText("Resolve Git Conflict")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use incoming for this conflict" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Keep current for this conflict" }),
  ).toBeVisible();

  const editor = page.locator(".cm-editor");
  await expect(editor).toContainText("Making some issues");
  await expect(editor).toContainText("Making some problems");
  await expect(editor).not.toContainText("<<<<<<< HEAD");
  await expect(editor.locator(".cm-changeGutter")).toHaveCount(1);
  await expect(editor.locator(".cm-changedLineGutter")).toBeVisible();
  await expect(editor.locator(".cm-deletedLineGutter")).toBeVisible();
  await expect(editor.locator(".cm-gitChangeGutter")).toHaveCount(0);
  await expectLeftChangeBar(editor, ".cm-changeGutter");

  const conflictColors = await page.evaluate(() => {
    const incoming = document.querySelector<HTMLButtonElement>(
      '.cm-chunkButtons button[name="accept"]',
    );
    const current = document.querySelector<HTMLButtonElement>(
      '.cm-chunkButtons button[name="reject"]',
    );
    const incomingGutter = document.querySelector<HTMLElement>(
      ".cm-changedLineGutter",
    );
    const currentGutter = document.querySelector<HTMLElement>(
      ".cm-deletedLineGutter",
    );
    return {
      incoming: incoming ? getComputedStyle(incoming).backgroundColor : null,
      current: current ? getComputedStyle(current).backgroundColor : null,
      incomingGutter: incomingGutter
        ? getComputedStyle(incomingGutter).backgroundColor
        : null,
      currentGutter: currentGutter
        ? getComputedStyle(currentGutter).backgroundColor
        : null,
    };
  });
  expect(conflictColors).toEqual({
    incoming: "rgb(124, 58, 237)",
    current: "rgb(37, 99, 235)",
    incomingGutter: "rgb(124, 58, 237)",
    currentGutter: "rgb(37, 99, 235)",
  });
  const [blockCurrent, blockIncoming, allCurrent, allIncoming] =
    await Promise.all([
      page
        .getByRole("button", { name: "Keep current for this conflict" })
        .boundingBox(),
      page
        .getByRole("button", { name: "Use incoming for this conflict" })
        .boundingBox(),
      page.getByRole("button", { name: /Keep All Current/ }).boundingBox(),
      page.getByRole("button", { name: /Use All Incoming/ }).boundingBox(),
    ]);
  expect(blockCurrent?.x).toBeLessThan(blockIncoming?.x ?? 0);
  expect(allCurrent?.x).toBeLessThan(allIncoming?.x ?? 0);

  await saveEvidence(page, {
    path: "test-results/editor-git-conflict.png",
    fullPage: true,
  });

  await page
    .getByRole("button", { name: "Use incoming for this conflict" })
    .click();
  await expect(page.locator('[data-git-conflict-panel="true"]')).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText(
    "Making some problems",
  );
  await expect(page.locator(".cm-content")).not.toContainText(
    "Making some issues",
  );
});

test("Git conflicts can use all incoming content", async ({ page }) => {
  await page.goto("/?debug=editor-diff&gitConflict=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await page.getByRole("button", { name: /Use All Incoming/ }).click();
  await expect(page.locator('[data-git-conflict-panel="true"]')).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText(
    "Making some problems",
  );
  await expect(page.locator(".cm-content")).not.toContainText(
    "Making some issues",
  );
});

test("Undo reopens the last resolved conflict before finishing the merge", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&gitConflict=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await page.getByRole("button", { name: /Use All Incoming/ }).click();
  await expect(page.locator('[data-git-conflict-panel="true"]')).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText(
    "Making some problems",
  );

  await page.keyboard.press("ControlOrMeta+z");

  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("Making some issues");
  await expect(page.locator(".cm-content")).toContainText(
    "Making some problems",
  );
  await expect(page.locator(".cm-content")).not.toContainText("<<<<<<<");

  await saveEvidence(page, {
    path: "test-results/editor-git-conflict-undo.png",
    fullPage: true,
  });
});

test("Undo restores Git conflict choices one action at a time", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&gitConflict=multi", {
    waitUntil: "domcontentloaded",
  });

  const incomingActions = page.getByRole("button", {
    name: "Use incoming for this conflict",
  });
  const currentActions = page.getByRole("button", {
    name: "Keep current for this conflict",
  });
  const editor = page.locator(".cm-content");
  const initialPreviewRefreshCount = await page.evaluate(
    () =>
      window.__editorDiffHarness?.getState?.().mergePreviewRefreshCount ?? 0,
  );

  await expect(incomingActions).toHaveCount(2);
  await incomingActions.first().click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__editorDiffHarness?.getState?.().mergePreviewRefreshCount ??
          0,
      ),
    )
    .toBe(initialPreviewRefreshCount + 1);
  await expect(incomingActions).toHaveCount(1);
  await expect(editor).toContainText("First choice from incoming");
  await expect(editor).not.toContainText("First choice from current");

  await currentActions.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__editorDiffHarness?.getState?.().mergePreviewRefreshCount ??
          0,
      ),
    )
    .toBe(initialPreviewRefreshCount + 2);
  await expect(page.locator('[data-git-conflict-panel="true"]')).toHaveCount(0);
  await expect(editor).toContainText("First choice from incoming");
  await expect(editor).toContainText("Second choice from current");

  await page.keyboard.press("ControlOrMeta+z");

  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__editorDiffHarness?.getState?.().mergePreviewRefreshCount ??
          0,
      ),
    )
    .toBe(initialPreviewRefreshCount + 3);
  await expect(incomingActions).toHaveCount(1);
  await expect(editor).toContainText("First choice from incoming");
  await expect(editor).not.toContainText("First choice from current");
  await expect(editor).toContainText("Second choice from incoming");
  await expect(editor).toContainText("Second choice from current");

  await page.keyboard.press("ControlOrMeta+z");

  await expect(incomingActions).toHaveCount(2);
  await expect(editor).toContainText("First choice from incoming");
  await expect(editor).toContainText("First choice from current");

  await saveEvidence(page, {
    path: "test-results/editor-git-conflict-action-undo.png",
    fullPage: true,
  });
});

test("Git conflicts can keep all current content", async ({ page }) => {
  await page.goto("/?debug=editor-diff&gitConflict=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await page.getByRole("button", { name: /Keep All Current/ }).click();
  await expect(page.locator('[data-git-conflict-panel="true"]')).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("Making some issues");
  await expect(page.locator(".cm-content")).not.toContainText(
    "Making some problems",
  );
});

test("Keep Current recompiles the provisional Current source", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&gitConflict=multi&withPdf=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.locator('[data-git-conflict-panel="true"]')).toBeVisible();
  await expect(page.getByTestId("editor-diff-pdf-shell")).toBeVisible();
  await page.waitForFunction(
    () =>
      (window.__editorDiffHarness?.getState?.().compileRequestContents.length ??
        0) > 0,
  );
  const initialCompileCount = await page.evaluate(
    () =>
      window.__editorDiffHarness?.getState?.().compileRequestContents.length ??
      0,
  );

  await page
    .getByRole("button", { name: "Keep current for this conflict" })
    .first()
    .click();

  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            window.__editorDiffHarness?.getState?.().compileRequestContents
              .length ?? 0,
        ),
      { timeout: 5_000 },
    )
    .toBeGreaterThan(initialCompileCount);
  const latestCompiledSource = await page.evaluate(() => {
    const contents =
      window.__editorDiffHarness?.getState?.().compileRequestContents ?? [];
    return contents[contents.length - 1] ?? "";
  });
  expect(latestCompiledSource).toContain("First choice from current");
  expect(latestCompiledSource).not.toContain("First choice from incoming");
  expect(latestCompiledSource).toContain("Second choice from incoming");
  expect(latestCompiledSource).not.toContain("<<<<<<<");

  await saveEvidence(page, {
    path: "test-results/editor-git-conflict-pdf-current.png",
    fullPage: true,
  });
});

test("accepted agent edits remain undoable and redoable", async ({ page }) => {
  await page.goto("/?debug=editor-diff&deferDiff=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await page.waitForFunction(() => {
    return !!window.__editorDiffHarness?.ready;
  });
  const activated = await page.evaluate(() => {
    return window.__editorDiffHarness?.activateDiffWithStaleWholeDocumentSelection?.();
  });
  expect(activated).toBe(true);
  await expect(
    page.getByRole("button", { name: "Accept All", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reject All", exact: true }),
  ).toBeVisible();
  await saveEvidence(page, {
    path: "test-results/editor-proposed-actions.png",
    fullPage: true,
  });

  const beforeAcceptState = await page.evaluate(() => {
    return window.__editorDiffHarness?.getState?.();
  });
  expect(beforeAcceptState?.cmSelection?.empty).toBe(true);
  expect(beforeAcceptState?.cmSelection?.from).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Accept All", exact: true }).click();

  const editor = page.locator(".cm-content");
  await expect(editor).toContainText("Revised Draft");
  await expect(editor).toBeFocused();
  const acceptedState = await page.evaluate(() => {
    return window.__editorDiffHarness?.getState?.();
  });
  expect(acceptedState?.cmSelection).toEqual(beforeAcceptState?.cmSelection);
  await page.keyboard.press("ControlOrMeta+z");

  await expect(editor).toContainText("This paragraph is the original text.");
  await expect(editor).not.toContainText("Revised Draft");
  const undoneState = await page.evaluate(() => {
    return window.__editorDiffHarness?.getState?.();
  });
  expect(undoneState?.cmSelection?.empty).toBe(true);
  expect(undoneState?.cmSelection?.from).toBe(
    beforeAcceptState?.cmSelection?.from,
  );
  expect(undoneState?.cmSelection?.to).toBe(beforeAcceptState?.cmSelection?.to);

  await page.keyboard.press("ControlOrMeta+Shift+z");

  await expect(editor).toContainText("Revised Draft");
  await expect(editor).toContainText(
    "This paragraph has a proposed change from the assistant.",
  );
  const redoneState = await page.evaluate(() => {
    return window.__editorDiffHarness?.getState?.();
  });
  expect(redoneState?.cmSelection?.empty).toBe(true);
});

test("editor diff harness clears stale selection context when merge mode starts", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&deferDiff=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await page.waitForFunction(() => {
    return !!window.__editorDiffHarness?.ready;
  });

  const activated = await page.evaluate(() => {
    return window.__editorDiffHarness?.activateDiffWithStaleWholeDocumentSelection?.();
  });
  expect(activated).toBe(true);

  await expect(
    page.locator('[data-proposed-changes-panel="true"]'),
  ).toBeVisible();
  await page.waitForFunction(() => {
    return window.__editorDiffHarness?.getState?.().storeSelection === null;
  });

  const state = await page.evaluate(() => {
    return window.__editorDiffHarness?.getState?.();
  });

  expect(state?.storeSelection).toBeNull();
  expect(state?.cmSelection?.empty).toBe(true);
  expect(state?.proposedPanelVisible).toBe(true);
  expect(state?.inlineCommentMarkCount).toBe(0);
});

test("editor diff harness keeps merge controls in the reserved spacer row", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&deferDiff=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await page.waitForFunction(() => {
    return !!window.__editorDiffHarness?.ready;
  });

  const activated = await page.evaluate(() => {
    return window.__editorDiffHarness?.activateDiffWithStaleWholeDocumentSelection?.();
  });
  expect(activated).toBe(true);

  await expect(page.locator(".cm-chunkButtons")).toBeVisible();
  await expect(page.getByLabel("Accept this change")).toHaveCount(0);
  await expect(page.getByLabel("Reject this change")).toHaveCount(0);

  const layout = await page.evaluate(() => {
    const buttons = document.querySelector(".cm-chunkButtons");
    const deletedChunk = document.querySelector(".cm-deletedChunk");
    if (!(buttons instanceof HTMLElement)) return null;
    if (!(deletedChunk instanceof HTMLElement)) return null;

    const buttonRect = buttons.getBoundingClientRect();
    const deletedRect = deletedChunk.getBoundingClientRect();
    return {
      buttonsBottom: buttonRect.bottom,
      deletedTop: deletedRect.top,
    };
  });

  expect(layout).not.toBeNull();
  expect(layout?.buttonsBottom).toBeLessThanOrEqual(
    (layout?.deletedTop ?? 0) + 1,
  );
});

test("first-line fallback merge controls fit inside the editor", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all&git=conflict", {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#loading-screen").waitFor({ state: "detached" });
  await expect(
    page.getByRole("region", { name: "File conflict versions" }),
  ).toBeVisible();
  const file = page.locator('[data-sidebar-file-id="notes.md"]');
  await expect(file).toHaveAttribute("data-git-conflicted", "true");
  await file.click();

  const editor = page.locator(".cm-gitConflictMerge");
  const controls = editor.locator(
    ".cm-deletedChunk:first-child .cm-chunkButtons",
  );
  await expect(controls).toBeVisible();
  const layout = await editor.evaluate((element) => {
    const top = (selector: string) =>
      element.querySelector(selector)!.getBoundingClientRect().top;
    return {
      controlsTop: top(".cm-chunkButtons"),
      scrollerTop: top(".cm-scroller"),
      lineTop: top(".cm-content > .cm-line"),
      gutterTop: top(".cm-lineNumbers .cm-activeLineGutter"),
    };
  });
  expect(layout.controlsTop).toBeGreaterThanOrEqual(layout.scrollerTop);
  expect(layout.gutterTop).toBeCloseTo(layout.lineTop, 1);
  await controls
    .getByRole("button", {
      name: "Keep current for this conflict",
      exact: true,
    })
    .click({ trial: true });
  await controls
    .getByRole("button", {
      name: "Use incoming for this conflict",
      exact: true,
    })
    .click();
  await expect(controls).toHaveCount(0);
  await expect(file).not.toHaveAttribute("data-git-conflicted", "true");
});

test("editor diff harness centers the first AI change when entering diff mode", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&deferDiff=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await page.waitForFunction(() => {
    return !!window.__editorDiffHarness?.ready;
  });

  const activated = await page.evaluate(() => {
    return window.__editorDiffHarness?.activateDiffWithLongUnchangedPrefix?.();
  });
  expect(activated).toBe(true);

  await expect(page.locator(".cm-chunkButtons")).toBeVisible();
  await page.waitForFunction(() => {
    const metrics = window.__editorDiffHarness?.getFirstDiffViewportMetrics?.();
    return metrics !== null && metrics.deltaFromCenter <= 48;
  });

  const state = await page.evaluate(() => {
    return window.__editorDiffHarness?.getState?.();
  });
  const metrics = await page.evaluate(() => {
    return window.__editorDiffHarness?.getFirstDiffViewportMetrics?.();
  });

  expect(state?.cmSelection?.empty).toBe(true);
  expect(metrics).not.toBeNull();
  expect(metrics?.deltaFromCenter).toBeLessThanOrEqual(48);
});

test("editor diff harness centers the first AI change after comment layout is removed", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&deferDiff=1", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-diff-harness-shell")).toBeVisible();
  await page.waitForFunction(() => {
    return !!window.__editorDiffHarness?.ready;
  });

  const prepared = await page.evaluate(() => {
    return window.__editorDiffHarness?.prepareLongPrefixDocument?.();
  });
  expect(prepared).toBe(true);
  await expect(page.locator(".cm-inlineCommentCard")).toHaveCount(2);

  const scrolled = await page.evaluate(() => {
    return window.__editorDiffHarness?.setScrollTop?.(900);
  });
  expect(scrolled).toBe(true);

  const activated = await page.evaluate(() => {
    return window.__editorDiffHarness?.activateDiffWithLongUnchangedPrefix?.();
  });
  expect(activated).toBe(true);

  await expect(page.locator(".cm-inlineCommentCard")).toHaveCount(0);
  await expect(page.locator(".cm-chunkButtons")).toBeVisible();
  await page.waitForFunction(() => {
    const metrics = window.__editorDiffHarness?.getFirstDiffViewportMetrics?.();
    return metrics !== null && metrics.deltaFromCenter <= 48;
  });

  const metrics = await page.evaluate(() => {
    return window.__editorDiffHarness?.getFirstDiffViewportMetrics?.();
  });
  expect(metrics).not.toBeNull();
  expect(metrics?.deltaFromCenter).toBeLessThanOrEqual(48);
});

test("new proposals center the first change without interrupting chat typing", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&deferDiff=1&withChat");
  await page.waitForFunction(() => window.__editorDiffHarness?.ready);
  await page.getByRole("button", { name: "Toggle drawer" }).click();
  const chat = page
    .locator('[data-chat-drawer-panel="true"] textarea:visible')
    .last();
  await chat.fill("Keep this feedback draft");
  await chat.evaluate((input) => {
    (input as HTMLTextAreaElement).setSelectionRange(9, 9);
  });

  expect(
    await page.evaluate(() =>
      window.__editorDiffHarness?.activateDiffWithLongUnchangedPrefix?.(),
    ),
  ).toBe(true);
  const waitForFirstChange = () =>
    page.waitForFunction(() => {
      const metrics =
        window.__editorDiffHarness?.getFirstDiffViewportMetrics?.();
      return metrics && metrics.deltaFromCenter <= 48;
    });
  await waitForFirstChange();
  await expect(chat).toBeFocused();
  await expect(chat).toHaveValue("Keep this feedback draft");
  await expect(chat).toHaveJSProperty("selectionStart", 9);
  await expect(chat).toHaveJSProperty("selectionEnd", 9);

  await page.evaluate(async () => {
    const path = "/src/renderer/stores/proposed-changes-store.ts";
    const { useProposedChangesStore } = await import(path);
    const proposals = useProposedChangesStore.getState();
    const first = proposals.changes[0];
    window.__editorDiffHarness?.setScrollTop?.(0);
    (document.activeElement as HTMLElement).blur();
    proposals.addChange({
      ...first,
      id: "replacement-proposal",
      newContent: first.newContent.replace(
        "has a proposed change from the assistant",
        "has a replacement proposal",
      ),
    });
  });
  await waitForFirstChange();
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect(page.locator(".cm-content")).toContainText(
    "has a replacement proposal",
  );
});

test("proposal originals remain selectable and read-only with Git indicators", async ({
  page,
}) => {
  await page.goto("/?debug=editor-diff&gitHead=untracked");
  const original = page.locator(".cm-deletedLine").last();
  await expect(original).toHaveText("This paragraph is the original text.");
  await expect(
    page.locator(".cm-gitChangeGutter .cm-gitLineAdd").first(),
  ).toBeVisible();
  const editor = page.locator(".cm-editor");
  await expectLeftChangeBar(editor, ".cm-gitChangeGutter");
  await expectLeftChangeBar(editor, ".cm-changeGutter");
  const before = await page.locator(".cm-content").textContent();
  const box = (await original.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 180, box.y + 8, { steps: 20 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toContain("This paragraph");
  const originalSelection = page
    .locator(".cm-diffSelectionLayer .cm-selectionBackground")
    .first();
  await expect(originalSelection).toBeVisible();
  const originalStyle = await originalSelection.evaluate((marker) => {
    const { backgroundColor, borderTopLeftRadius } = getComputedStyle(marker);
    return { backgroundColor, borderTopLeftRadius };
  });
  expect(parseFloat(originalStyle.borderTopLeftRadius)).toBeGreaterThan(0);
  await page.keyboard.type("must not edit");
  await expect(page.locator(".cm-content")).toHaveText(before!);
  await page.locator(".cm-content").evaluate((content) => content.blur());
  const unfocusedColor = "rgba(225, 227, 231, 0.55)";
  await expect(originalSelection).toHaveCSS("background-color", unfocusedColor);
  await page.evaluate(() => {
    window.__editorDiffHarness?.selectText?.("This paragraph");
  });
  const editableSelection = page
    .locator(".cm-rowSelectionLayer .cm-selectionBackground")
    .first();
  await expect(editableSelection).toHaveCSS(
    "background-color",
    originalStyle.backgroundColor,
  );
  await expect(editableSelection).toHaveCSS(
    "border-top-left-radius",
    originalStyle.borderTopLeftRadius,
  );
  await page.locator(".cm-content").evaluate((content) => content.blur());
  await expect(editableSelection).toHaveCSS("background-color", unfocusedColor);
  await page.getByRole("button", { name: "Accept All", exact: false }).click();
  await expect(page.locator(".cm-deletedChunk")).toHaveCount(0);
  await expect(
    page.locator(".cm-gitChangeGutter .cm-gitLineAdd").first(),
  ).toBeVisible();
});

for (const firstChange of ["grows", "shrinks"] as const) {
  test(`remaining original blocks stay aligned after an accepted change ${firstChange}`, async ({
    page,
  }) => {
    await page.goto("/?debug=editor-diff&deferDiff=1");
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect(page.locator("#loading-screen")).toHaveCount(0);
    const oldBlocks = Array.from(
      { length: 5 },
      (_, index) => `BLOCK_${index + 1}: original wording.`,
    );
    const newBlocks = oldBlocks.map((block) =>
      block.replace("original", "revised"),
    );
    if (firstChange === "grows")
      newBlocks[0] += "\nAn extra line accepted into the baseline.";
    else
      oldBlocks[0] +=
        " This longer sentence is removed by the first acceptance.";
    const separator = (index: number) =>
      Array.from(
        { length: 50 },
        (_, line) => `Section ${index} stable line ${line}: unchanged text.\n`,
      ).join("");
    const document = (blocks: string[]) =>
      "Document introduction.\n".repeat(12) +
      blocks.map((block, index) => `${block}\n${separator(index)}`).join("");
    const oldContent = document(oldBlocks);
    const newContent = document(newBlocks);
    await page.evaluate(
      async ({ oldContent, newContent }) => {
        const docPath = "/src/renderer/stores/document-store.ts";
        const proposalPath = "/src/renderer/stores/proposed-changes-store.ts";
        const { useDocumentStore } = await import(docPath);
        const { useProposedChangesStore } = await import(proposalPath);
        useDocumentStore.getState().updateFileContent("main.tex", oldContent);
        useProposedChangesStore.getState().addChange({
          id: "five-block-review",
          filePath: "main.tex",
          absolutePath: "/tmp/harness/main.tex",
          oldContent,
          newContent,
          toolName: "Edit",
        });
      },
      { oldContent, newContent },
    );
    await expect(page.locator(".cm-deletedLine").first()).toHaveText(
      oldBlocks[0],
    );
    // Later widgets must not have been rendered before the baseline changes.
    expect(
      await page.locator(".cm-deletedLine").allTextContents(),
    ).not.toContain(oldBlocks[4]);
    const decisions = ["accept", "reject", "accept", "reject", "accept"];
    for (let index = 0; index < oldBlocks.length; index++) {
      await page.evaluate(
        (needle) => window.__editorDiffHarness?.selectText?.(needle),
        `BLOCK_${index + 1}: revised`,
      );
      const block = page
        .locator(".cm-deletedChunk")
        .filter({ hasText: oldBlocks[index] });
      await expect(block.locator(".cm-deletedLine")).toHaveText([
        oldBlocks[index],
      ]);
      await block.locator(`button[name="${decisions[index]}"]`).click();
    }
    await expect(page.locator("[data-proposed-changes-panel]")).toHaveCount(0);
    const expected = document(
      oldBlocks.map((block, index) =>
        decisions[index] === "accept" ? newBlocks[index] : block,
      ),
    );
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const docPath = "/src/renderer/stores/document-store.ts";
          const { useDocumentStore } = await import(docPath);
          return useDocumentStore
            .getState()
            .files.find((file: any) => file.relativePath === "main.tex")
            ?.content;
        }),
      )
      .toBe(expected);
  });
}

test("wrapped before and after paragraphs remain readable and selectable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto("/?debug=editor-diff&deferDiff=1");
  const editor = page.locator(".cm-editor");
  await expect(editor).toBeVisible();
  const oldParagraph = "Original records were reviewed at each site. "
    .repeat(9)
    .trim();
  const newParagraph = "Revised observations use a different protocol. "
    .repeat(9)
    .trim();
  await page.evaluate(
    async ({ oldParagraph, newParagraph }) => {
      const docPath = "/src/renderer/stores/document-store.ts";
      const proposalPath = "/src/renderer/stores/proposed-changes-store.ts";
      const { useDocumentStore } = await import(docPath);
      const { useProposedChangesStore } = await import(proposalPath);
      const original = `\\begin{abstract}\n${oldParagraph}\n\\end{abstract}\n`;
      const proposed = `\\begin{abstract}\n${newParagraph}\n\\end{abstract}\n`;
      useDocumentStore.getState().updateFileContent("main.tex", original);
      useProposedChangesStore.getState().addChange({
        id: "wrapped-review",
        filePath: "main.tex",
        absolutePath: "/tmp/harness/main.tex",
        oldContent: original,
        newContent: proposed,
        toolName: "Edit",
      });
    },
    { oldParagraph, newParagraph },
  );

  const removed = editor.locator(".cm-deletedChunk");
  const added = editor.locator(".cm-changedLine");
  await expect(removed).toContainText(oldParagraph);
  await expect(added).toHaveText(newParagraph);
  for (const mark of [".cm-deletedText", ".cm-changedText"]) {
    expect(
      await editor
        .locator(mark)
        .first()
        .evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length;
        }),
    ).toBeGreaterThan(1);
  }
  await page.evaluate((text) => {
    window.__editorDiffHarness?.selectText?.(text);
  }, newParagraph);
  await expect(added).toHaveClass(/cm-activeLine/);
  await removed.locator('button[name="reject"]').click();
  await expect(editor.locator(".cm-content")).toContainText(oldParagraph);
  await expect(editor.locator(".cm-content")).not.toContainText(newParagraph);
});
