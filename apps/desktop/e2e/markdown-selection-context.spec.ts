import { expect, type Page, test } from "@playwright/test";

async function openWorkspace(page: Page) {
  await page.goto("/?debug=markdown-workspace");
  await expect(page.getByTestId("markdown-preview")).toBeVisible();
  await page.getByRole("tab", { name: "Duet", exact: true }).click();
  await page.evaluate(async () => {
    const path = "/src/renderer/stores/agent-chat-store.ts";
    const store = (await import(path)).useAgentChatStore;
    store.getState().requestDrawerOpen();
  });
  await expect(
    page.locator(
      '[data-chat-drawer-panel="true"] [data-chat-composer-input]:visible',
    ),
  ).toBeVisible();
}

async function selectPreview(page: Page, selector: string) {
  const text = page
    .frameLocator('iframe[title="README.md preview"]')
    .locator(selector)
    .first();
  await expect(text).toBeVisible();
  await text.evaluate((element) => {
    const selection = element.ownerDocument.getSelection()!;
    const range = element.ownerDocument.createRange();
    const walker = element.ownerDocument.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT,
    );
    const nodes: Node[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    range.setStart(nodes[0], 0);
    range.setEnd(nodes.at(-1)!, nodes.at(-1)!.textContent!.length);
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

const chips = (page: Page) =>
  page.locator(
    '[data-chat-drawer-panel="true"] [data-selection-chip="true"]:visible',
  );

async function clearPreview(page: Page) {
  await page
    .frameLocator('iframe[title="README.md preview"]')
    .locator("body")
    .evaluate((element) =>
      element.ownerDocument.getSelection()?.removeAllRanges(),
    );
}

const readMarkdownBadge = (page: Page) =>
  page.evaluate(async () => {
    const path = "/src/renderer/stores/document-store.ts";
    return (await import(path)).useDocumentStore.getState()
      .markdownSelectionContext;
  });

for (const theme of ["light", "dark"]) {
  test(`Live selection uses exact source text and hands off the composer badge (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await openWorkspace(page);
    const firstLine = "Before $a+b$ after.";
    const secondLine = "**Second** paragraph.";
    await page.evaluate(async (content) => {
      const path = "/src/renderer/stores/document-store.ts";
      (await import(path)).useDocumentStore
        .getState()
        .updateFileContent("README.md", content);
    }, `${firstLine}\n\n${secondLine}`);
    const editor = page.locator(".cm-content");
    await expect(editor.locator(".cm-line").first()).toHaveText(firstLine);
    await editor.press("ControlOrMeta+Home");
    await editor.press("Shift+End");
    await chips(page)
      .getByRole("button", { name: "Pin selection", exact: true })
      .click();
    const sourceBadge = await page.evaluate(async () => {
      const path = "/src/renderer/stores/agent-chat-store.ts";
      const { useAgentChatStore } = await import(path);
      const { tabs, activeTabId } = useAgentChatStore.getState();
      return tabs.find(({ id }) => id === activeTabId)?.draft.pinnedContexts[0];
    });
    expect(sourceBadge).toMatchObject({
      filePath: "README.md",
      label: `@README.md:1:1-1:${firstLine.length + 1}`,
      selectedText: firstLine,
    });
    await chips(page)
      .getByRole("button", { name: "Remove context", exact: true })
      .click();

    const header = page.locator(
      '[data-testid="markdown-editor-toolbar"]:visible, [data-testid="markdown-live-toolbar"]',
    );
    const mode = (name: "Live" | "Source") =>
      header.getByRole("button", { name, exact: true });
    await mode("Live").click();
    const live = page.locator(".markdown-live-editor .cm-content");
    const line = live.locator(".cm-line", { hasText: "Before" });
    await live.press("ControlOrMeta+Home");
    await live.press("End");
    await expect(
      line.locator('[data-markdown-widget="inline-math"]'),
    ).toBeVisible();
    await live.press("Shift+Home");
    await expect.poll(() => readMarkdownBadge(page)).toBeNull();
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page)).toContainText(sourceBadge.label);
    const evidence = process.env.CATALEX_LIVE_SELECTION_SCREENSHOTS;
    if (evidence) {
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: `${evidence}/author-live-selection-${theme}.png`,
        animations: "disabled",
      });
    }

    const composer = page.locator(
      '[data-chat-drawer-panel="true"] [data-chat-composer-input]:visible',
    );
    await composer.focus();
    await expect(chips(page)).toHaveCount(1);
    await chips(page)
      .getByRole("button", { name: "Pin selection", exact: true })
      .click();
    const pinned = await page.evaluate(async () => {
      const path = "/src/renderer/stores/agent-chat-store.ts";
      const { tabs, activeTabId } = (
        await import(path)
      ).useAgentChatStore.getState();
      return tabs.find(({ id }) => id === activeTabId)?.draft.pinnedContexts[0];
    });
    expect(pinned).toMatchObject({
      filePath: sourceBadge.filePath,
      label: sourceBadge.label,
      selectedText: sourceBadge.selectedText,
    });
    await live.press("ArrowRight");
    await expect.poll(() => readMarkdownBadge(page)).toBeNull();
    await expect(chips(page)).toHaveAttribute("data-selection-pinned", "true");
    await chips(page)
      .getByRole("button", { name: "Remove context", exact: true })
      .click();

    const selectLiveStart = async () => {
      await live.press("ControlOrMeta+Home");
      await live.press("Shift+End");
      await expect(chips(page)).toContainText(sourceBadge.label);
    };
    await selectLiveStart();
    await mode("Source").click();
    await editor.press("ControlOrMeta+End");
    await editor.press("Shift+Home");
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page)).toContainText(
      `README.md:3:1-3:${secondLine.length + 1}`,
    );
    await expect.poll(() => readMarkdownBadge(page)).toBeNull();

    await mode("Live").click();
    await selectLiveStart();
    await mode("Source").click();
    await expect(chips(page)).toContainText(sourceBadge.label);
    await selectPreview(page, "strong");
    await expect
      .poll(async () => (await readMarkdownBadge(page))?.selectedText)
      .toBe("Second");
    await mode("Live").click();
    await expect(chips(page)).toHaveCount(1);

    await selectLiveStart();
    await page.locator('[data-sidebar-file-id="notes.md"]').click();
    await expect(chips(page)).toHaveCount(0);
    await expect.poll(() => readMarkdownBadge(page)).toBeNull();
  });
}

for (const theme of ["light", "dark"]) {
  test(`Markdown preview badge updates, pins, clears, and sends rendered text with its file (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await openWorkspace(page);
    await selectPreview(page, "p");
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page)).toContainText("README.md");
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const path = "/src/renderer/stores/document-store.ts";
          return (await import(path)).useDocumentStore.getState()
            .markdownSelectionContext?.selectedText;
        }),
      )
      .toBe("Live GitHub-flavored Markdown with a local link.");
    await selectPreview(page, "strong");
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page)).toContainText("README.md:3:8-3:32");
    await clearPreview(page);
    await expect(chips(page)).toHaveCount(0);
    await selectPreview(page, "strong");
    await chips(page)
      .getByRole("button", { name: "Pin selection", exact: true })
      .click();
    await clearPreview(page);
    await expect(chips(page)).toHaveAttribute("data-selection-pinned", "true");
    await selectPreview(page, "blockquote p");
    await expect(chips(page)).toHaveCount(2);
    await clearPreview(page);
    await expect(chips(page)).toHaveCount(1);
    await page.screenshot({
      path: `../../output/playwright/markdown-selection-${theme}.png`,
      animations: "disabled",
    });
    await page.screenshot({
      path: `../../output/playwright/478/${theme}-author-selection.png`,
      animations: "disabled",
    });
    await selectPreview(page, "p");
    await expect(chips(page)).toHaveCount(2);
    await page.evaluate(async () => {
      const path = "/src/renderer/stores/agent-chat-store.ts";
      const store = (await import(path)).useAgentChatStore;
      store.setState({
        sendPrompt: (prompt: string, context: unknown) => {
          Object.assign(window, { markdownSentPrompt: { prompt, context } });
        },
      });
    });
    await page
      .locator(
        '[data-chat-drawer-panel="true"] [data-chat-composer-input]:visible',
      )
      .fill("Explain the selected passage");
    await page
      .locator(
        '[data-chat-drawer-panel="true"] [data-chat-composer-input]:visible',
      )
      .press("Enter");
    await expect
      .poll(() =>
        page.evaluate(() => Reflect.get(window, "markdownSentPrompt")),
      )
      .toMatchObject({
        prompt: "Explain the selected passage",
        context: [
          {
            filePath: "README.md",
            selectedText: "GitHub-flavored Markdown",
          },
          {
            filePath: "README.md",
            selectedText: "Live GitHub-flavored Markdown with a local link.",
          },
        ],
      });
  });
}

test("preview selection works without comments or source mapping and clears on file changes", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.evaluate(async () => {
    const settingsPath = "/src/renderer/stores/settings-store.ts";
    (await import(settingsPath)).useSettingsStore.setState({
      displayComments: false,
    });
  });
  // Highlighted code has no exact source text spans; keep the real passage anyway.
  await selectPreview(page, "pre code");
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page)).toContainText("README.md");
  await chips(page)
    .getByRole("button", { name: "Remove context", exact: true })
    .click();
  await expect(chips(page)).toHaveCount(0);
  await selectPreview(page, "strong");
  await expect(chips(page)).toHaveCount(1);
  await page.evaluate(async () => {
    const path = "/src/renderer/stores/document-store.ts";
    (await import(path)).useDocumentStore.getState().setActiveFile("notes.md");
  });
  await expect(chips(page)).toHaveCount(0);
});

test("editor and preview selections replace each other without a stale badge @core", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Shift+End");
  await expect(chips(page)).toHaveCount(1);
  await selectPreview(page, "strong");
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page)).toContainText("README.md:3:8-3:32");
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Shift+End");
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page)).toContainText("README.md:1:1-1:19");
  await page.keyboard.press("ArrowRight");
  await expect(chips(page)).toHaveCount(0);
});

for (const theme of ["light", "dark"]) {
  test(`Live table selection uses cell source offsets (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await openWorkspace(page);
    const content = [
      "# Field notes",
      "",
      "Observations from the spring survey.",
      "",
      "| Station | Habitat | Observations |",
      "| --- | --- | ---: |",
      "| North ridge | **Woodland** | 14 |",
      "| East bank | Wetland | 23 |",
      "| South trail | Meadow | 18 |",
      "",
      "Next survey in May.",
    ].join("\n");
    await page.evaluate(async (content) => {
      const path = "/src/renderer/stores/document-store.ts";
      (await import(path)).useDocumentStore
        .getState()
        .updateFileContent("README.md", content);
    }, content);
    await page
      .getByTestId("markdown-editor-toolbar")
      .getByRole("button", { name: "Live", exact: true })
      .click();
    const live = page.getByTestId("markdown-live-editor");
    await live.getByText("Wetland", { exact: true }).click();
    const cell = page.getByLabel("Table cell", { exact: true });
    await expect(cell).toBeFocused();
    await page.keyboard.press("Shift+ArrowDown");
    await expect(live.locator(".md-live-selected-cell")).toHaveCount(2);
    await expect(chips(page)).toContainText("@README.md:8:15-9:23");
    await expect(page.locator("[data-selection-toolbar]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(cell).toHaveText("Meadow");
    await live.getByText("Wetland", { exact: true }).click();
    await expect(cell).toHaveText("Wetland");
    await page.keyboard.press("ControlOrMeta+a");
    await expect(chips(page)).toContainText("@README.md:8:15-8:22");
    const grid = await live.locator(".md-live-active-cell").boundingBox();
    const overlay = await live.locator(".md-live-cell").boundingBox();
    expect(overlay!.x).toBeCloseTo(grid!.x, 0);
    expect(overlay!.y).toBeCloseTo(grid!.y, 0);
    expect(overlay!.width).toBeCloseTo(grid!.width, 0);
    const evidence = process.env.CATALEX_TABLE_SCREENSHOTS;
    if (evidence) {
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: `${evidence}/cell-${theme}.png`,
        animations: "disabled",
        caret: "initial",
      });
    }
    await chips(page)
      .getByRole("button", { name: "Pin selection", exact: true })
      .click();
    const selected = await page.evaluate(async () => {
      const path = "/src/renderer/stores/agent-chat-store.ts";
      const { tabs, activeTabId } = (
        await import(path)
      ).useAgentChatStore.getState();
      return tabs.find(({ id }) => id === activeTabId)?.draft.pinnedContexts[0]
        ?.selectedText;
    });
    expect(selected).toBe("Wetland");
  });
}
