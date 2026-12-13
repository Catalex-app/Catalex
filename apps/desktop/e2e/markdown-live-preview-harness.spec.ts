import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";

const url = "/?debug=markdown-preview";
const screenshotDirectory = process.env.CATALEX_MARKDOWN_SCREENSHOTS;
const bottomRoomEvidence = process.env.CATALEX_MARKDOWN_BOTTOM_ROOM_SCREENSHOTS;
const modeSwitchEvidence = process.env.CATALEX_MARKDOWN_MODE_SCREENSHOTS;
const sourceMode = (page: Page) =>
  page.getByRole("button", { name: "Source", exact: true });
const live = (page: Page) =>
  leftHeader(page).getByRole("button", { name: "Live", exact: true });
const readingFrame = (page: Page) =>
  page.getByTestId("markdown-preview").frameLocator("iframe");
const leftHeader = (page: Page) =>
  page.locator(
    '[data-testid="markdown-editor-toolbar"]:visible, [data-testid="markdown-live-toolbar"]',
  );

const livePane = (page: Page) => page.getByTestId("markdown-live-editor");
const liveContent = (page: Page) =>
  livePane(page).locator(":scope > .cm-scroller > .cm-content");
const mathPreview = (page: Page) => page.getByTestId("markdown-math-preview");
const source = (page: Page) =>
  page.getByTestId("markdown-source-fixture").locator(".cm-content");
const sourceLine = (page: Page, text: string) =>
  source(page).locator(".cm-line").filter({ hasText: text });
const previewHeading = (page: Page) =>
  page.frameLocator('iframe[title="README.md preview"]').locator("h1");

async function setSource(page: Page, content: string) {
  await page.evaluate(async (content) => {
    const module = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(module);
    useDocumentStore.getState().updateFileContent("README.md", content);
  }, content);
}

async function readSource(page: Page) {
  return page.evaluate(async () => {
    const module = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(module);
    return useDocumentStore
      .getState()
      .files.find((file: { id: string }) => file.id === "README.md")?.content;
  });
}

async function selectMarkdownView(page: Page, name: "Live" | "Source") {
  const header = leftHeader(page);
  const segment = header.getByRole("button", { name, exact: true });
  const menu = header.getByRole("button", { name: /^Markdown view:/ });
  await expect(segment.or(menu).first()).toBeVisible();
  if (await segment.isVisible()) {
    await segment.click();
  } else {
    await menu.click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(
      header.getByRole("button", { name: `Markdown view: ${name}` }),
    ).toBeFocused();
  }
}

async function openLive(page: Page) {
  await page.goto(url);
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await selectMarkdownView(page, "Live");
  await expect(liveContent(page)).toBeVisible();
}

test("Source and Live format the same selection with shared undo and redo", async ({
  page,
}) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(url);
  await expect(previewHeading(page)).toBeVisible();
  const original = "Alpha beta";
  await setSource(page, original);
  const header = leftHeader(page);
  const stats = header.getByTestId("markdown-editor-statistics");
  for (const mode of ["Source", "Live"] as const) {
    if (mode === "Live") await selectMarkdownView(page, mode);
    const editor = mode === "Live" ? liveContent(page) : source(page);
    const line = editor.locator(".cm-line").first();
    await expect(line).toHaveText(original);
    for (const [tool, formatted] of [
      ["Bold", "**Alpha** beta"],
      ["Italic", "_Alpha_ beta"],
      ["Strikethrough", "~~Alpha~~ beta"],
      ["Blockquote", "> Alpha beta"],
      ["Bulleted list", "- Alpha beta"],
      ["Numbered list", "1. Alpha beta"],
      ["Checklist", "- [ ] Alpha beta"],
      ["Inline code", "`Alpha` beta"],
      ["Heading 2", "## Alpha beta"],
      ["Link", "[Alpha](https://) beta"],
    ] as const) {
      await test.step(`${mode} ${tool}`, async () => {
        await line.click();
        await page.keyboard.press("Home");
        for (let i = 0; i < 5; i++)
          await page.keyboard.press("Shift+ArrowRight");
        await expect(stats).toHaveAccessibleName(
          "1 of 2 words, 5 of 10 characters selected",
        );
        if (tool === "Heading 2") {
          await header.getByRole("button", { name: "Heading style" }).click();
          await page.getByRole("menuitem", { name: tool, exact: true }).click();
        } else {
          await header.getByRole("button", { name: tool, exact: true }).click();
        }
        await expect.poll(() => readSource(page)).toBe(formatted);
        await expect(editor).toBeFocused();
        if (tool === "Link") {
          await expect(stats).toHaveAccessibleName(
            "1 of 3 words, 8 of 22 characters selected",
          );
        }
        await page.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => readSource(page)).toBe(original);
        if (tool === "Bold") {
          await page.keyboard.press("ControlOrMeta+Shift+z");
          await expect.poll(() => readSource(page)).toBe(formatted);
          await page.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => readSource(page)).toBe(original);
        }
      });
    }
  }
});

test("Live collapses formatting before moving counts into the Editor menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await openLive(page);
  const header = leftHeader(page);
  const stats = header.getByTestId("markdown-editor-statistics");
  const options = header.getByRole("button", { name: "Formatting options" });
  await expect(header.getByRole("button", { name: "Bold" })).toBeVisible();
  await page.setViewportSize({ width: 1040, height: 900 });
  await expect(options).toBeVisible();
  await expect(stats).toBeVisible();
  await page.setViewportSize({ width: 640, height: 900 });
  await expect(stats).toBeHidden();
  await expect(options).toBeVisible();
  expect(
    await header.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  const evidence = process.env.CATALEX_LEFT_PANEL_SCREENSHOTS;
  if (evidence)
    await page.screenshot({
      path: `${evidence}/narrow.png`,
      animations: "disabled",
    });
  await options.click();
  await expect(page.getByRole("button", { name: "Bold" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await liveContent(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(header.getByTestId("markdown-word-count")).toHaveText(
    /^([\d,]+)\/\1 words$/,
  );
  await header
    .getByRole("button", { name: "More Editor view actions" })
    .click();
  const menu = page.locator("[data-editor-statistics-menu]");
  for (const id of ["markdown-word-count", "markdown-character-count"]) {
    const count = await header.getByTestId(id).textContent();
    await expect(menu).toContainText(count!.split(" ")[0]);
  }
});

test("syncs Live and Reading in both directions and respects the lock", async ({
  page,
}) => {
  await openLive(page);
  await setSource(
    page,
    Array.from({ length: 120 }, (_, i) => `Paragraph ${i}.`).join("\n\n"),
  );
  const liveRoot = livePane(page).locator(".cm-scroller");
  const readingRoot = readingFrame(page).locator("html");
  const paragraph = (i: number) =>
    readingFrame(page).getByText(`Paragraph ${i}.`, { exact: true });
  await expect(paragraph(119)).toBeAttached();
  await scrollPreviewTo(
    page,
    (await readSource(page)).indexOf("Paragraph 80."),
  );
  await expect(paragraph(80)).toBeInViewport();
  // Let Reading's programmatic scroll suppression expire.
  await page.waitForTimeout(150);
  await paragraph(25).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(
    livePane(page).getByText("Paragraph 25.", { exact: true }),
  ).toBeInViewport();
  await page
    .getByRole("button", { name: "Disable synchronized scrolling" })
    .click();
  const top = await readingRoot.evaluate((el) => el.scrollTop);
  await liveRoot.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    livePane(page).getByText("Paragraph 119.", { exact: true }),
  ).toBeInViewport();
  await page.waitForTimeout(350);
  expect(await readingRoot.evaluate((el) => el.scrollTop)).toBe(top);
});

test("defaults to Source and persists the view choice", async ({ page }) => {
  await page.goto(url);
  await expect(sourceMode(page)).toHaveAttribute("aria-pressed", "true");
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  const preview = page.frameLocator('iframe[title="README.md preview"]');
  await expect(preview.locator("strong")).toHaveText(
    "GitHub-flavored Markdown",
  );
  await expect(preview.locator("table")).toBeVisible();

  await selectMarkdownView(page, "Live");
  await expect(live(page)).toHaveAttribute("aria-pressed", "true");
  await expect(liveContent(page)).toBeVisible();
  await expect(livePane(page).locator(".cm-lineNumbers")).toHaveCount(0);
  await expect(page.getByTestId("sync-navigation-control")).toBeVisible();
  await expect(
    page
      .getByTestId("markdown-preview-toolbar")
      .locator('[aria-label^="Markdown view"]'),
  ).toHaveCount(0);
  await expect(page.locator('iframe[title="README.md preview"]')).toHaveCount(
    1,
  );
  await expect(previewHeading(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Export Markdown as PDF" }),
  ).toBeEnabled();
  await page.reload();
  await expect(liveContent(page)).toBeVisible();

  await selectMarkdownView(page, "Source");
  await expect(page.locator(".cm-lineNumbers")).toBeVisible();
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await expect(
    page.getByRole("button", { name: "Export Markdown as PDF" }),
  ).toBeEnabled();
});

test("keeps the Author editor switch fixed and Reading controls separate at both widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=markdown-workspace");
  const header = leftHeader(page);
  const group = header.getByRole("group", { name: "Markdown view" });
  const right = page.getByTestId("markdown-preview-toolbar");
  const themeButton = right.getByRole("button", {
    name: "Markdown preview settings",
  });
  const exportButton = right.getByRole("button", {
    name: "Export Markdown as PDF",
  });
  const panelActions = right.getByRole("button", {
    name: "More Preview view actions",
  });
  const dragRegion = right.locator("[data-window-drag-region]");
  await expect(dragRegion).toHaveCSS("-webkit-app-region", "drag");
  await expect(
    right.getByRole("button", { name: "Source", exact: true }),
  ).toHaveCount(0);
  await expect(
    right.getByRole("group", { name: "Markdown preview mode" }),
  ).toHaveCount(0);

  for (const theme of ["light", "dark"]) {
    if (theme === "dark") {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => localStorage.setItem("theme", "dark"));
      await page.reload();
    }
    await expect(
      themeButton.getByTestId("markdown-theme-icon"),
    ).toHaveAttribute("data-theme-mode-icon", theme);

    for (const [size, width] of [
      ["wide", 1440],
      ["narrow", 820],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      if (size === "wide") {
        await expect(group.getByRole("button")).toHaveCount(2);
        await expect(group.getByRole("button")).toHaveText(["", ""]);
      } else {
        await expect(group).toBeHidden();
      }
      const switchBefore = await (size === "wide"
        ? group
        : header.getByRole("button", { name: /^Markdown view:/ })
      ).boundingBox();
      const actionsBefore = await panelActions.boundingBox();
      for (const [mode, content] of [
        ["Live", liveContent(page)],
        ["Source", page.getByTestId("markdown-editor-toolbar")],
      ] as const) {
        if (size === "wide") {
          await group.getByRole("button", { name: mode, exact: true }).click();
        } else {
          await header.getByRole("button", { name: /^Markdown view:/ }).click();
          const items = page.getByRole("menuitemradio");
          await expect(items).toHaveText(["Source", "Live"]);
          await items.getByText(mode, { exact: true }).click();
        }
        await expect(content).toBeVisible();
        const modeControl =
          size === "wide"
            ? group
            : header.getByRole("button", { name: `Markdown view: ${mode}` });
        if (size === "wide") {
          await expect(
            group.getByRole("button", { name: mode, pressed: true }),
          ).toBeVisible();
        } else {
          await expect(modeControl).toBeVisible();
          await expect(modeControl).toHaveText("");
        }
        await expect(exportButton).toBeEnabled();
        const [headerBox, switchBox, themeBox, exportBox, actionsBox] =
          await Promise.all([
            header.boundingBox(),
            modeControl.boundingBox(),
            themeButton.boundingBox(),
            exportButton.boundingBox(),
            panelActions.boundingBox(),
          ]);
        expect(
          headerBox && switchBox && themeBox && exportBox && actionsBox,
        ).toBeTruthy();
        expect(switchBox).toEqual(switchBefore);
        expect(switchBox!.x - headerBox!.x).toBeCloseTo(8, 0);
        await expect(
          header.locator("[data-formatting-collapsed]"),
        ).toBeVisible();
        await expect(
          header.getByTestId("markdown-editor-statistics"),
        ).toBeAttached();
        if (mode === "Live") {
          await expect(
            header.locator(
              '[aria-label="Markdown preview settings"], [aria-label="Export Markdown as PDF"], [aria-label="Comment"]',
            ),
          ).toHaveCount(0);
        }
        expect(themeBox!.x + themeBox!.width).toBeLessThanOrEqual(exportBox!.x);
        expect(exportBox!.x + exportBox!.width).toBeLessThanOrEqual(
          actionsBox!.x,
        );
        expect(actionsBox).toEqual(actionsBefore);
        if (modeSwitchEvidence) {
          await page.mouse.move(0, 0);
          await header.screenshot({
            path: `${modeSwitchEvidence}/author-${theme}-${size}-${mode.toLowerCase()}.png`,
            animations: "disabled",
          });
        }
      }
    }
  }
});

test("keeps the compact Markdown view menu anchored while the Author header widens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=markdown-workspace");
  const header = leftHeader(page);
  const group = header.locator('[role="group"][aria-label="Markdown view"]');
  const compact = header.locator('button[aria-label^="Markdown view:"]');
  const resize = (width: number) =>
    header.evaluate((element, width) => {
      element.closest<HTMLElement>(
        "[data-workspace-editor-shell]",
      )!.style.width = `${width}px`;
    }, width);

  await expect(
    group.getByRole("button", { name: "Source", pressed: true }),
  ).toBeVisible();
  await resize(440);
  await expect(group).toBeHidden();
  await compact.press("Enter");
  await expect(
    page.getByRole("menuitemradio", { name: "Source", checked: true }),
  ).toBeVisible();
  await resize(480);
  await expect(group).toBeHidden();
  await expect(compact).toBeVisible();
  await page.keyboard.press("End");
  await expect(
    page.getByRole("menuitemradio", { name: "Live", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(liveContent(page)).toBeVisible();
  await expect(
    group.getByRole("button", { name: "Live", pressed: true }),
  ).toBeVisible();
  await expect(group.getByRole("button")).toHaveText(["", ""]);
  await resize(440);
  await expect(compact).toHaveAccessibleName("Markdown view: Live");
  await compact.click();
  await page.getByRole("menuitemradio", { name: "Source" }).click();
  await expect(compact).toHaveAccessibleName("Markdown view: Source");
  await expect(previewHeading(page)).toBeVisible();
});

test("edits both ways and undoes and redoes across panes", async ({ page }) => {
  await openLive(page);
  const heading = livePane(page).locator(".md-live-h1");
  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Right");
  await selectMarkdownView(page, "Source");
  await expect(sourceLine(page, "# Markdown Preview Right")).toBeVisible();

  await sourceLine(page, "# Markdown Preview Right").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Left");
  await selectMarkdownView(page, "Live");
  await expect(heading).toHaveText("# Markdown Preview Right Left");

  await heading.click();
  await page.keyboard.press("ControlOrMeta+z");
  await selectMarkdownView(page, "Source");
  await expect(sourceLine(page, "# Markdown Preview Right")).toHaveText(
    "# Markdown Preview Right",
  );
  await sourceLine(page, "# Markdown Preview Right").click();
  await page.keyboard.press("ControlOrMeta+z");
  await selectMarkdownView(page, "Live");
  await expect(heading).toHaveText("# Markdown Preview");

  await heading.click();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await selectMarkdownView(page, "Source");
  await expect(sourceLine(page, "# Markdown Preview Right Left")).toBeVisible();
});

const replacementDocument = `# Alpha Bravo Charlie Delta

Intro with **bold words here** and a [link text](notes.md) and inline $q_1+1$ then $q_2+2$ and again $q_1+1$.

## Second Level Heading Words

$$
D_1 = \\frac{1}{2}
$$

Between one and two with $q_3$ inline.

$$
D_2 = \\sum_{k=1}^{n} k^2
$$

- item with $q_4$ math
- another item

| Col | Val |
| --- | --- |
| a | $q_5$ |

${Array.from({ length: 14 }, (_, i) => `Filler paragraph ${i} with some ordinary words in it.`).join("\n\n")}

### Third Level Far Down

$$
D_3 = \\int_0^1 x^2\\,dx
$$

Tail paragraph with $q_6$ end.

$$
D_2 = \\sum_{k=1}^{n} k^2
$$

Last line.
`;

async function expectDocuments(page: Page, expected: string, unlocked = true) {
  await expect
    .poll(async () => {
      const docs = await page.evaluate(async () => {
        const harness =
          "/src/renderer/dev/harnesses/markdown-preview-harness.tsx";
        const { markdownHarnessDocuments } = await import(harness);
        return markdownHarnessDocuments();
      });
      return { ...docs, store: await readSource(page) };
    })
    .toEqual({
      source: expected,
      live: unlocked ? expected : undefined,
      store: expected,
    });
}

async function expectReplacementRendering(page: Page) {
  const pane = livePane(page);
  await expect(pane.locator(".md-live-h2")).toHaveText(
    "## Second Level Heading Words",
  );
  await expect(pane.locator("table")).toHaveCount(1);
  await expect(pane.locator("table")).toContainText("Col");
  await expect(pane.locator("table")).not.toContainText("Feature");
  await expect(liveContent(page).locator(".katex")).toHaveCount(11);
  await expect(
    pane.locator(".cm-line", { hasText: "Tail paragraph with" }),
  ).toBeVisible();
}

async function appendToReplacement(page: Page, content: Locator) {
  await content.locator(".cm-line", { hasText: "Last line." }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Added.");
}

// Keep the whole fixture in CodeMirror’s viewport to count all 11 formulas.
for (const mode of [
  "unlocked",
  "formula source open",
  "pointer down",
  "locked",
] as const) {
  test(`replaces the full document and keeps the next edit exact with the pane ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 2000 });
    const unlocked = mode !== "locked";
    if (unlocked) await openLive(page);
    else {
      await page.goto(url);
      await expect(sourceMode(page)).toHaveAttribute("aria-pressed", "true");
    }
    const display = livePane(page).locator(
      '[data-markdown-widget="display-math"]',
    );
    if (mode === "formula source open") {
      await display.locator(".katex").click();
      await expect(display).toHaveCount(0);
      await expect(mathPreview(page)).toBeVisible();
      await expect(
        livePane(page).locator(".cm-line", { hasText: "\\int_0^1" }),
      ).toBeVisible();
    } else if (mode === "pointer down") {
      const formula = display.locator(".katex");
      await formula.scrollIntoViewIfNeeded();
      const box = (await formula.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
    }

    await setSource(page, replacementDocument);
    await expectDocuments(page, replacementDocument, unlocked);
    if (mode === "formula source open") {
      await livePane(page).locator(".md-live-h1").click();
      await expect(mathPreview(page)).toHaveCount(0);
    }
    if (unlocked) await expectReplacementRendering(page);
    if (mode === "pointer down") {
      // Keep the mouse held during input as well as the replacement.
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.insertText("Still editing.");
      await expectDocuments(page, `${replacementDocument}Still editing.`);
      await page.mouse.up();
      await expectReplacementRendering(page);
      return;
    }
    if (mode === "formula source open") {
      const firstFormula = display.first();
      await firstFormula.locator(".katex").click();
      await expect(mathPreview(page).locator("annotation")).toHaveText(
        "D_1 = \\frac{1}{2}",
      );
      await page.keyboard.press("End");
      await page.keyboard.insertText(" + 5");
      await expectDocuments(
        page,
        replacementDocument.replace(
          "D_1 = \\frac{1}{2}",
          "D_1 = \\frac{1}{2} + 5",
        ),
      );
      return;
    }

    await appendToReplacement(
      page,
      unlocked ? liveContent(page) : source(page),
    );
    await expectDocuments(
      page,
      replacementDocument.replace("Last line.", "Last line. Added."),
      unlocked,
    );
  });
}

test("keeps an external replacement when an active composition is cancelled", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 2000 });
  await openLive(page);
  const initial = (await readSource(page))!;
  await livePane(page).locator(".md-live-h1").click();
  await page.keyboard.press("End");
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.imeSetComposition", {
      text: "仮",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expectDocuments(
      page,
      initial.replace("# Markdown Preview", "# Markdown Preview仮"),
    );
    await setSource(page, replacementDocument);
    await expectDocuments(page, replacementDocument);
    await cdp.send("Input.imeSetComposition", {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
    await expectDocuments(page, replacementDocument);
    await expectReplacementRendering(page);
  } finally {
    await cdp.detach();
  }
  await appendToReplacement(page, liveContent(page));
  await expectDocuments(
    page,
    replacementDocument.replace("Last line.", "Last line. Added."),
  );
});

test("reveals syntax around selection and lets arrows cross a marker boundary", async ({
  page,
}) => {
  await openLive(page);
  const pane = livePane(page);
  const heading = pane.locator(".md-live-h1");
  const bold = pane.locator(".md-live-strong");
  const paragraph = pane
    .locator(".cm-line")
    .filter({ hasText: "GitHub-flavored Markdown" });
  await expect(heading).toHaveText("# Markdown Preview");
  await expect(heading).toHaveCSS("font-size", "32px");
  await expect(bold).toHaveCSS("font-weight", "700");

  await bold.click();
  await expect(paragraph).toContainText("**GitHub-flavored Markdown**");
  await page.keyboard.press("Home");
  for (let i = 0; i < "Live **Git".length; i++)
    await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("!");
  expect(await readSource(page)).toContain(
    "Live **Git!Hub-flavored Markdown**",
  );
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("Home");
  for (let i = 0; i < "Live **Git".length; i++)
    await page.keyboard.press("Shift+ArrowRight");
  const selection = await liveContent(page).evaluate((element) =>
    element.ownerDocument.getSelection()?.toString(),
  );
  expect(selection).toBe("Live **Git");

  await heading.click();
  await expect(heading).toHaveText("# Markdown Preview");
  await expect(paragraph).not.toContainText("**");
});

test("preserves untouched spelling, spacing, and entities through paste", async ({
  page,
}) => {
  await openLive(page);
  const fixture = [
    "---",
    'title: "A & B"',
    "---",
    "",
    "# Fixture",
    "",
    "+ _em_ and &copy;",
    "+ another item",
    "",
    "| col |value  |",
    "|------| --- |",
    "| A   |   B |",
    "",
    "Paste here.",
    "",
  ].join("\n");
  await setSource(page, fixture);
  const line = livePane(page)
    .locator(".cm-line")
    .filter({ hasText: "Paste here." });
  await line.click();
  await page.keyboard.press("End");
  await liveContent(page).evaluate((element) => {
    const data = new DataTransfer();
    data.setData("text/plain", " Pasted **Markdown**.");
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect
    .poll(() => readSource(page))
    .toBe(fixture.replace("Paste here.", "Paste here. Pasted **Markdown**."));
});

test("composes CJK text beside Markdown markers through Chromium IME input", async ({
  page,
}) => {
  await openLive(page);
  const fixture = "# IME\n\nBefore **bold** after.\n";
  await setSource(page, fixture);
  await livePane(page).locator(".md-live-strong").click();
  await page.keyboard.press("Home");
  for (let i = 0; i < "Before **bo".length; i++)
    await page.keyboard.press("ArrowRight");
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.imeSetComposition", {
      text: "n",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await session.send("Input.imeSetComposition", {
      text: "ni",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await session.send("Input.imeSetComposition", {
      text: "你",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await session.send("Input.insertText", { text: "你好" });
  } finally {
    await session.detach();
  }
  await expect
    .poll(() => readSource(page))
    .toBe(fixture.replace("bold", "bo你好ld"));
  await expect(livePane(page).locator(".md-live-strong")).toHaveText(
    "bo你好ld",
  );
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => readSource(page)).toBe(fixture);
});

test("falls back to Reading during review and restores Live", async ({
  page,
}) => {
  await openLive(page);
  await page.evaluate(async () => {
    const docPath = "/src/renderer/stores/document-store.ts";
    const proposalPath = "/src/renderer/stores/proposed-changes-store.ts";
    const { useDocumentStore } = await import(docPath);
    const { useProposedChangesStore } = await import(proposalPath);
    const doc = useDocumentStore.getState().files[0];
    useProposedChangesStore.setState({
      changes: [
        {
          id: "markdown-review-test",
          filePath: "README.md",
          absolutePath: doc.absolutePath,
          oldContent: doc.content,
          newContent: doc.content.replace(
            "Markdown Preview",
            "Pending Markdown Preview",
          ),
          toolName: "Edit",
          timestamp: Date.now(),
        },
      ],
    });
  });
  await expect(liveContent(page)).toHaveCount(0);
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  const header = leftHeader(page);
  await expect(
    header.getByRole("group", { name: "Markdown view" }),
  ).toHaveCount(0);
  await expect(
    header.getByRole("button", { name: /^Markdown view:/ }),
  ).toHaveCount(0);

  await page.evaluate(async () => {
    const module = "/src/renderer/stores/proposed-changes-store.ts";
    const { useProposedChangesStore } = await import(module);
    useProposedChangesStore.setState({ changes: [] });
  });
  await expect(liveContent(page)).toBeVisible();
  await expect(live(page)).toHaveAttribute("aria-pressed", "true");
});

test("toggles task boxes and opens a local link with Cmd-click", async ({
  page,
}) => {
  await openLive(page);
  const pane = livePane(page);
  const checkboxes = pane.getByRole("checkbox", { name: "Markdown task" });
  await expect(checkboxes).toHaveCount(2);
  await expect(checkboxes.nth(1)).not.toBeChecked();
  await checkboxes.nth(1).click();
  await expect(checkboxes.nth(1)).toBeChecked();
  await expect
    .poll(() => readSource(page))
    .toContain("- [x] Typora theme compatibility");
  const link = pane.locator(".md-live-link").getByText("a local link");
  await link.click();
  await expect(
    pane.locator(".cm-line").filter({ hasText: "(notes.md)" }),
  ).toBeVisible();
  await link.click({ modifiers: ["Meta"] });
  await expect(livePane(page).locator(".md-live-h1")).toHaveText(
    "# Linked note",
  );
});

test("renders the live editing surface in light and dark with markers hidden and revealed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openLive(page);
  await setSource(
    page,
    [
      "# Live Markdown",
      "",
      "Edit **formatted text**, _emphasis_, ~~struck text~~, and `inline code`.",
      "",
      "> The same Markdown source is visible in the left pane.",
      "",
      "+ [x] Shared history",
      "+ [ ] Write the next section",
      "+ A bullet item",
      "",
      "1. A numbered item",
      "2. [A local link](notes.md)",
      "",
      "---",
      "",
      "~~~ts",
      'const preview = "live";',
      "~~~",
      "",
      "| Feature | Status |",
      "|---------| ------ |",
      "| Math    | $E = mc^2$ |",
      "",
    ].join("\n"),
  );
  const pane = livePane(page);
  const emphasizedLine = pane
    .locator(".cm-line")
    .filter({ hasText: "formatted text" });
  for (const theme of ["light", "dark"]) {
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await expect(pane.locator(".cm-content")).toHaveCSS(
      "color",
      theme === "dark" ? "rgb(230, 237, 243)" : "rgb(31, 35, 40)",
    );
    await emphasizedLine.click({ position: { x: 11, y: 11 } });
    await expect(emphasizedLine).not.toContainText("**");
    if (screenshotDirectory)
      await page.screenshot({
        path: `${screenshotDirectory}/live-${theme}-outside.png`,
        animations: "disabled",
        caret: "initial",
      });
    await pane.getByText("formatted text", { exact: true }).click();
    await expect(emphasizedLine).toContainText("**formatted text**");
    if (screenshotDirectory)
      await page.screenshot({
        path: `${screenshotDirectory}/live-${theme}-inside.png`,
        animations: "disabled",
        caret: "initial",
      });
  }
});

const parityFixture = [
  "# The live preview",
  "",
  "Read **formatted text**, _emphasis_, `inline code`, and [a link](notes.md).",
  "",
  "> Theme styles apply while editing.",
  "",
  "Euler’s identity is $e^{i\\pi} + 1 = 0$.",
  "",
  "$$",
  "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
  "$$",
  "",
  "Code, a table, and a project image follow.",
  "",
  "```js",
  'const preview = "formatted";',
  "```",
  "",
  "| Feature | Status |",
  "|---|---|",
  "| Math | $x^2$ |",
  "| Image | Ready |",
  "",
  "![Catalex mark](images/parity-cat.svg)",
  "",
  "A final paragraph.",
  "",
].join("\n");

const assetPath = "/tmp/markdown-preview-harness/images/parity-cat.svg";

async function loadParityFixture(page: Page, content = parityFixture) {
  const image = await readFile(
    new URL("../public/cat-leaf.svg", import.meta.url),
    "utf8",
  );
  await page.route(`**${assetPath}`, (route) =>
    route.fulfill({
      body: image
        .replace('width="768" height="636"', 'width="144" height="119.25"')
        .replaceAll('"black"', '"#6375a0"'),
      contentType: "image/svg+xml",
    }),
  );
  await page.evaluate(async (absolutePath) => {
    const module = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(module);
    useDocumentStore.setState((state: { files: unknown[] }) => ({
      files: [
        ...state.files,
        {
          id: "images/parity-cat.svg",
          relativePath: "images/parity-cat.svg",
          name: "parity-cat.svg",
          absolutePath,
          type: "image",
          isDirty: false,
        },
      ],
    }));
  }, assetPath);
  await setSource(page, content);
}

async function pickPreviewOption(page: Page, name: string) {
  await page.getByRole("button", { name: "Markdown preview settings" }).click();
  const option = page.getByRole("menuitemradio", { name, exact: true });
  if (name.startsWith("themes/") && !(await option.isVisible()))
    await page
      .getByRole("menuitem", { name: "All Typora themes", exact: true })
      .click();
  await option.click();
  await page.getByRole("heading", { name: "Markdown preview harness" }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

test("keeps wide Live content inside the Author pane as it shrinks", async ({
  page,
}) => {
  await openLive(page);
  await setSource(
    page,
    "# Heading\n\n| Key | Value |\n| --- | --- |\n| Example | " +
      "wide".repeat(100) +
      " |",
  );
  await expect(livePane(page).locator("table")).toBeVisible();
  for (const width of [1440, 850]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(() =>
        livePane(page).evaluate((el) => el.getBoundingClientRect().right),
      )
      .toBeLessThan(width * 0.6);
    await expect(previewHeading(page)).toBeInViewport();
  }
});

function styleSnapshot(locator: Locator, names: string[]) {
  return locator.evaluate((element, names) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(
      names.map((name) => [name, style.getPropertyValue(name)]),
    );
  }, names);
}

test("Live follows the app while Reading uses a custom theme", async ({
  page,
}) => {
  await openLive(page);
  await pickPreviewOption(page, "themes/academic.css");
  await expect(previewHeading(page)).toHaveCSS("font-size", "54px");
  const heading = livePane(page).locator(".md-live-h1");
  await expect(heading).toHaveCSS("font-size", "32px");
  await expect(heading).toHaveCSS("color", "rgb(31, 35, 40)");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(heading).toHaveCSS("color", "rgb(230, 237, 243)");
  await expect(heading).toHaveCSS("border-bottom-color", "rgb(33, 38, 45)");
});

test("renders and reveals math, highlighted code, an image, and a table", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openLive(page);
  await loadParityFixture(page);
  const pane = livePane(page);
  const inlineMath = pane.locator('[data-markdown-widget="inline-math"]');
  const displayMath = pane.locator('[data-markdown-widget="display-math"]');
  const image = pane.getByRole("img", { name: "Catalex mark" });
  const table = pane.getByRole("table");
  const code = pane.locator('[data-markdown-widget="code"] pre');
  await expect(inlineMath.locator(".katex")).toBeVisible();
  await expect(displayMath.locator(".katex-display")).toBeVisible();
  await expect(code.locator(".hljs-keyword")).toHaveText("const");
  await expect(pane).not.toContainText("```js");
  await expect(image).toHaveAttribute("src", assetPath);
  await expect
    .poll(() =>
      image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(table.getByRole("cell", { name: "Ready" })).toBeVisible();

  await inlineMath.click();
  await expect(pane).toContainText("$e^{i\\pi} + 1 = 0$");
  await expect(inlineMath).toHaveCount(0);
  await expect(pane.locator(".md-live-edit-inline-math")).toHaveText(
    "$e^{i\\pi} + 1 = 0$",
  );
  await displayMath.click();
  await expect(inlineMath.locator(".katex")).toBeVisible();
  await expect(
    pane.locator(".cm-line").getByText("\\int_0^1", { exact: false }),
  ).toBeVisible();
  await expect(displayMath).toHaveCount(0);
  await expect(mathPreview(page).locator(".katex-display")).toBeVisible();

  await code.click();
  await expect(code).toHaveCount(0);
  await expect(mathPreview(page)).toHaveCount(0);
  await expect(pane).toContainText("```js");
  await expect(pane.locator(".cm-line .hljs-keyword")).toHaveText("const");
  const imageBeforeTyping = await image.elementHandle();
  await pane.getByText("A final paragraph.", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Additional text.");
  await expect(pane).toContainText("A final paragraph. Additional text.");
  expect(
    await image.evaluate(
      (element, earlier) => element === earlier,
      imageBeforeTyping,
    ),
  ).toBe(true);
  await page.keyboard.press("ControlOrMeta+z");

  await table.getByRole("cell", { name: "Ready" }).click();
  await expect(page.getByLabel("Table cell", { exact: true })).toHaveText(
    "Ready",
  );
  await expect(table).toBeVisible();

  await image.click();
  await expect(pane).toContainText("![Catalex mark](images/parity-cat.svg)");
  await expect(image).toBeVisible();

  await pickPreviewOption(page, "MathJax (OpenReview)");
  await expect(
    readingFrame(page).locator("mjx-container svg").first(),
  ).toBeVisible();
  await expect(displayMath.locator(".katex-display")).toBeVisible();
  await expect(inlineMath.locator(".katex")).toBeVisible();
  await inlineMath.click();
  await expect(pane).toContainText("$e^{i\\pi} + 1 = 0$");
  await expect(mathPreview(page).locator(".katex")).toBeVisible();
  expect(await readSource(page)).toBe(parityFixture);
});

test("steps through rendered blocks and keeps invalid math editable", async ({
  page,
}) => {
  await openLive(page);
  const fixture = "Above\n\n$$\n\\frac{1}{\n$$\n\nBelow";
  await setSource(page, fixture);
  const pane = livePane(page);
  const math = pane.locator('[data-markdown-widget="display-math"]');
  await expect(math.locator(".katex-error")).toBeVisible();
  await pane.getByText("Above", { exact: true }).click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(
    pane.locator(".cm-line").filter({ hasText: "\\frac{1}{" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(
    pane.locator(".cm-line").filter({ hasText: "\\frac{1}{" }),
  ).toHaveCount(0);
  await expect(math.locator(".katex-error")).toBeVisible();
  expect(await readSource(page)).toBe(fixture);
});

test("selects across a tall table and steps into cells without losing the viewport", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openLive(page);
  const before = Array.from(
    { length: 18 },
    (_, index) => `Introduction ${index + 1}.`,
  ).join("\n\n");
  const table = [
    "| Key | Value |",
    "| --- | --- |",
    ...Array.from(
      { length: 33 },
      (_, index) => `| Item ${index + 1} | Cell ${index + 1} |`,
    ),
  ].join("\n");
  const doc = `${before}\n\nBefore the table.\n\n${table}\n\nAfter the table.\n`;
  await setSource(page, doc);
  const pane = livePane(page);
  const lead = pane.getByText("Before the table.", { exact: true });
  await expectDocuments(page, doc);
  await scrollPreviewTo(page, doc.indexOf("Before the table."));
  await expect(lead).toBeInViewport();
  await lead.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  const top = async () => (await lead.boundingBox())!.y;
  const beforeArrow = await top();
  await page.keyboard.press("ArrowDown");
  await expect(pane.getByRole("table")).toBeVisible();
  await expect(page.getByLabel("Table cell", { exact: true })).toHaveText(
    "Key",
  );
  expect(Math.abs((await top()) - beforeArrow)).toBeLessThan(75);

  await page.keyboard.press("ArrowUp");
  await expect(pane.getByRole("table")).toBeVisible();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(pane.getByRole("table")).toBeVisible();
  for (let i = 0; i < 36; i++) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ControlOrMeta+c");
  const selected = await page.evaluate(() => navigator.clipboard.readText());
  expect(selected).toContain(table);
  expect(await readSource(page)).toBe(doc);
});

async function wordBox(_page: Page, line: Locator, word: string) {
  const rect = await line.evaluate((element, word) => {
    const doc = element.ownerDocument;
    const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const offset = node.textContent?.indexOf(word) ?? -1;
      if (offset < 0) continue;
      const range = doc.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + word.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    }
    throw new Error(`Could not find "${word}" in the rendered line`);
  }, word);
  return rect;
}

function selectionText(page: Page) {
  return liveContent(page).evaluate((element) =>
    element.ownerDocument.getSelection()?.toString(),
  );
}

function liveSelection(page: Page) {
  return page.evaluate(async () => {
    const path = "/src/renderer/dev/harnesses/markdown-preview-harness.tsx";
    const { markdownHarnessLiveSelection } = await import(path);
    return markdownHarnessLiveSelection() as { anchor: number; head: number };
  });
}

function scrollPreviewTo(page: Page, position: number) {
  return page.evaluate(async (position) => {
    const path = "/src/renderer/dev/harnesses/markdown-preview-harness.tsx";
    const { markdownHarnessScrollTo } = await import(path);
    markdownHarnessScrollTo(position);
  }, position);
}

async function afterText(page: Page, target: Locator, text: string) {
  const box = await wordBox(page, target, text);
  return { x: box.x + box.width - 0.25, y: box.y + box.height / 2 };
}

const feelThemes = [
  ["github-light", "GitHub Light"],
  ["typora", "themes/academic.css"],
];

for (const [key, theme] of feelThemes) {
  test(`${key} freezes layout while clicking and still supports mouse selections`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openLive(page);
    await pickPreviewOption(page, theme);
    const headingText = "One Two Third Fourth Fifth";
    const fixture = `# ${headingText}\n\nThe paragraph has **several words** to click.\n`;
    await setSource(page, fixture);
    const pane = livePane(page);
    const heading = pane.locator(".md-live-h1");
    const paragraph = pane
      .locator(".cm-line")
      .filter({ hasText: "The paragraph" });
    await expect(heading).toHaveText(`# ${headingText}`);
    const third = await wordBox(page, heading, "Third");
    const { x, y } = await afterText(page, heading, "Thi");
    const expectedHeadingCaret = fixture.indexOf("Third") + 3;
    const cdp = await page.context().newCDPSession(page);
    // Preserve the pressed button state through the drag.
    const moveWhilePressed = (x: number, y: number) =>
      cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
        button: "left",
        buttons: 1,
      });

    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(heading).toHaveText(`# ${headingText}`);
    await moveWhilePressed(x + 3, y);
    expect(await wordBox(page, heading, "Third")).toEqual(third);
    await page.mouse.up();
    await expect(heading).toHaveText(`# ${headingText}`);
    expect(await liveSelection(page)).toEqual({
      anchor: expectedHeadingCaret,
      head: expectedHeadingCaret,
    });
    expect(await selectionText(page)).toBe("");
    const marker = heading.locator(".md-live-syntax");
    const font = ["font-size", "font-weight"];
    expect(await styleSnapshot(marker, font)).toEqual(
      await styleSnapshot(heading, font),
    );
    const hash = await afterText(page, marker, "#");
    await page.mouse.click(hash.x, hash.y);
    await expect
      .poll(() => liveSelection(page))
      .toEqual({ anchor: 1, head: 1 });
    await page.keyboard.press("Backspace");
    await expect.poll(() => readSource(page)).toBe(fixture.slice(1));
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => readSource(page)).toBe(fixture);
    await expect(heading).toHaveText(`# ${headingText}`);

    const several = await wordBox(page, paragraph, "several");
    const px = several.x + several.width / 2;
    const py = several.y + several.height / 2;
    await page.mouse.move(px, py);
    await page.mouse.down();
    await expect(heading).toHaveText(`# ${headingText}`);
    await expect(paragraph).not.toContainText("**");
    await moveWhilePressed(px + 3, py);
    expect(await wordBox(page, paragraph, "several")).toEqual(several);
    await page.mouse.up();
    await expect(paragraph).toContainText("**several words**");
    expect((await selectionText(page))?.length).toBeLessThanOrEqual(1);

    const leaveHeading = async () => {
      const clear = await afterText(page, paragraph, "paragraph");
      await page.mouse.click(clear.x, clear.y);
      await expect(heading).toHaveText(`# ${headingText}`);
    };
    const first = await wordBox(page, heading, "One");
    await page.mouse.click(first.x + 0.25, first.y + first.height / 2);
    await expect(heading).toHaveText(`# ${headingText}`);
    expect(await liveSelection(page)).toEqual({ anchor: 2, head: 2 });
    await leaveHeading();
    const last = await afterText(page, heading, "Fifth");
    await page.mouse.click(last.x, last.y);
    await expect(heading).toHaveText(`# ${headingText}`);
    const lineEnd = fixture.indexOf("\n");
    expect(await liveSelection(page)).toEqual({
      anchor: lineEnd,
      head: lineEnd,
    });
    await leaveHeading();

    const word = await afterText(page, heading, "Two T");
    await page.mouse.move(word.x, word.y);
    await page.mouse.down();
    await page.mouse.up();
    await expect(heading).toHaveText(`# ${headingText}`);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect.poll(() => selectionText(page)).toBe("Third");
    const triple = await afterText(page, heading, "Thi");
    await page.mouse.click(triple.x, triple.y, { clickCount: 3 });
    await expect
      .poll(async () => (await selectionText(page))?.trimEnd())
      .toBe(`# ${headingText}`);
    expect(await liveSelection(page)).toEqual({
      anchor: 0,
      head: fixture.indexOf("\n") + 1,
    });

    const one = await afterText(page, heading, "On");
    const fourth = await afterText(page, heading, "Four");
    await page.mouse.click(one.x, one.y);
    await page.keyboard.down("Shift");
    await page.mouse.click(fourth.x, fourth.y);
    await page.keyboard.up("Shift");
    expect(await liveSelection(page)).toEqual({
      anchor: fixture.indexOf("One") + 2,
      head: fixture.indexOf("Fourth") + 4,
    });

    // Start outside the earlier selection and drag backwards across lines.
    const dragStart = await afterText(page, paragraph, "para");
    const dragEnd = await afterText(page, heading, "Thi");
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await moveWhilePressed(dragEnd.x, dragEnd.y);
    await expect(heading).toHaveText(`# ${headingText}`);
    await expect(paragraph).not.toContainText("**");
    await page.mouse.up();
    const anchor = fixture.indexOf("paragraph") + 4;
    await expect
      .poll(() => liveSelection(page))
      .toEqual({ anchor, head: expectedHeadingCaret });
    expect(await selectionText(page)).toBe(
      fixture.slice(expectedHeadingCaret, anchor),
    );
    await cdp.detach();
  });

  test(`${key} maps repeated, table, and scrolled widget clicks to their own source`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openLive(page);
    await pickPreviewOption(page, theme);
    await loadParityFixture(page);
    const near = [
      "# Widget targets",
      "First $a^2$, then $b^7$, and again $a^2$.",
      "$$\nD_1 = x^2\n$$",
      "Another paragraph containing $k^5$.",
      "- The list entry evaluates $m^8$.",
      "$$\nD_2 = y^3\n$$",
      "| First table | Formula |\n| --- | --- |\n| First cell | $t^3$ |\n| Next cell | $u^4$ |",
      "~~~js\nconst apple = 1;\n~~~",
      "![First image](images/parity-cat.svg)",
      "| Second table | Value |\n| --- | --- |\n| Sample | $t^3$ |",
      "~~~js\nconst pear = 2;\n~~~",
      "![Second image](images/parity-cat.svg)",
    ];
    const filler = Array.from(
      { length: 55 },
      (_, i) => `Scroll past reading paragraph ${i + 1}.`,
    );
    const fixture = [
      ...near,
      ...filler,
      "Far below, $q^6$ and $r^9$.",
      "$$\nD_3 = z^4\n$$",
      "After the last display.",
    ].join("\n\n");
    await setSource(page, fixture);
    const pane = livePane(page);
    const frame = page;
    const retained = pane.locator('[data-markdown-result="retained"]');
    const selectionAt = async (expected: number) => {
      await expect
        .poll(() => liveSelection(page))
        .toEqual({ anchor: expected, head: expected });
      expect(await selectionText(page)).toBe("");
    };
    const click = async (target: Locator) => {
      await target.scrollIntoViewIfNeeded();
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.up();
    };
    const formula = async (
      text: string,
      occurrence = 0,
      table?: Locator,
      sourceOccurrence = occurrence,
    ) => {
      // Match the TeX annotation, but click on the painted glyphs.
      const exact = new RegExp(
        `^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
      );
      let expected = fixture.indexOf(text);
      for (let index = 0; index < sourceOccurrence; index++)
        expected = fixture.indexOf(text, expected + text.length);
      if (await mathPreview(page).count()) {
        await scrollPreviewTo(page, fixture.indexOf("After the last display."));
        await pane
          .getByText("After the last display.", { exact: true })
          .click();
      }
      await scrollPreviewTo(page, expected);
      const widget = (table ?? liveContent(page))
        .locator(".katex")
        .filter({ has: frame.locator("annotation").filter({ hasText: exact }) })
        .nth(occurrence);
      await click(widget.locator(".katex-html"));
      await expect(mathPreview(page).locator("annotation")).toHaveText(text);
      const { anchor, head } = await liveSelection(page);
      expect(anchor).toBe(head);
      expect(head).toBeGreaterThanOrEqual(expected);
      expect(head).toBeLessThanOrEqual(expected + text.length);
      await expect(retained).toHaveCount(0);
    };

    await formula("a^2", 1);
    await formula("b^7");
    await formula("a^2");
    await formula("D_1 = x^2");
    await formula("D_2 = y^3");
    await formula("k^5");
    await formula("m^8");
    const firstTable = pane
      .getByRole("table")
      .filter({ hasText: "First table" });
    await formula("t^3", 0, firstTable);
    await formula("u^4", 0, firstTable);
    const secondTable = pane
      .getByRole("table")
      .filter({ hasText: "Second table" });
    await formula("t^3", 0, secondTable, 1);

    for (const [picture, codeText] of [
      ["First image", "const apple = 1;"],
      ["Second image", "const pear = 2;"],
    ]) {
      const image = pane.getByRole("img", { name: picture });
      await click(image);
      await selectionAt(fixture.indexOf(`![${picture}`) + 2);
      await expect(retained.getByRole("img", { name: picture })).toBeVisible();
      const renderedCode = pane
        .locator('[data-markdown-widget="code"] pre')
        .filter({ hasText: codeText });
      await click(renderedCode);
      await expect(
        pane.locator(".cm-line.md-live-code").filter({ hasText: codeText }),
      ).toBeVisible();
      const selection = await liveSelection(page);
      expect(selection.anchor).toBe(selection.head);
      const from = fixture.indexOf(`~~~js\n${codeText}`);
      expect(selection.head).toBeGreaterThan(from);
      expect(selection.head).toBeLessThan(from + 6 + codeText.length + 4);
    }

    await page.locator("body").evaluate((body) => {
      const scroll = body.querySelector(".markdown-live-editor .cm-scroller")!;
      scroll.scrollTop = scroll.scrollHeight;
    });
    await formula("q^6");
    await formula("r^9");
    await formula("D_3 = z^4");
    expect(await readSource(page)).toBe(fixture);
  });

  test(`${key} keeps the top of each block and the text above it fixed`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLive(page);
    await pickPreviewOption(page, theme);
    await loadParityFixture(page);
    const filler = Array.from(
      { length: 14 },
      (_, i) => `Reading paragraph ${i + 1}.`,
    ).join("\n\n");
    const fixture = `${filler}\n\n${parityFixture
      .replace("$$\n", () => "Before display.\n\n$$\n")
      .replace("```js", "Before code.\n\n```js")
      .replace("| Feature", "Before table.\n\n| Feature")
      .replace(
        "![Catalex mark]",
        "Before image.\n\n![Catalex mark]",
      )}\n\n${filler}`;
    await setSource(page, fixture);
    await expectDocuments(page, fixture);
    const pane = livePane(page);
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    for (const [kind, beforeText, sourceStart] of [
      ["display-math", "Before display.", ".md-live-source-start"],
      ["code", "Before code.", ".md-live-code-start"],
      ["table", "Before table.", ".md-live-source-start"],
      ["image", "Before image.", ".md-live-source-start"],
    ]) {
      const widget = pane.locator(`[data-markdown-widget="${kind}"]`);
      const before = pane.getByText(beforeText, { exact: true });
      await before.evaluate((element) =>
        element.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      await expect
        .poll(() =>
          before.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return Math.abs(
              rect.y +
                rect.height / 2 -
                element.closest(".cm-scroller")!.getBoundingClientRect().top -
                element.closest(".cm-scroller")!.clientHeight / 2,
            );
          }),
        )
        .toBeLessThan(2);
      if (kind === "image")
        await widget
          .locator("img")
          .evaluate((image) => (image as HTMLImageElement).decode());
      await expect(before).toBeInViewport();
      const previousY = await top(before);
      const itemY = await top(widget);
      const source = pane.locator(sourceStart);
      const scrollBefore = await before.evaluate(
        (element) => element.closest(".cm-scroller")!.scrollTop,
      );
      expect(scrollBefore).toBeGreaterThan(100);

      const painted = widget.locator(":scope > :first-child");
      const box = (await painted.boundingBox())!;
      await page.mouse.move(
        box.x + box.width / 2,
        box.y + Math.min(box.height / 2, 25),
      );
      await page.mouse.down();
      await expect(source).toHaveCount(0);
      expect(await top(widget)).toBeCloseTo(itemY, 0);
      await page.mouse.up();
      if (kind === "table") await expect(widget).toBeVisible();
      else await expect(source).toBeVisible();
      expect(
        Math.abs((await top(kind === "table" ? widget : source)) - itemY),
      ).toBeLessThan(1);
      expect(Math.abs((await top(before)) - previousY)).toBeLessThan(1);

      const beforeBox = (await before.boundingBox())!;
      await page.mouse.click(
        beforeBox.x + 5,
        beforeBox.y + beforeBox.height / 2,
      );
      await expect(source).toHaveCount(0);
      expect(Math.abs((await top(widget)) - itemY)).toBeLessThan(1);
      expect(Math.abs((await top(before)) - previousY)).toBeLessThan(1);
    }
  });
}

test("keeps the viewport fixed while opening, editing, and undoing a table at the end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await openLive(page);
  const filler = Array.from(
    { length: 24 },
    (_, i) => `Reading paragraph ${i + 1}.`,
  ).join("\n\n");
  const rows = Array.from(
    { length: 8 },
    (_, i) => `| Row ${i + 1} | Value |`,
  ).join("\n");
  const fixture = `${filler}\n\nAbove table.\n\n| A | B |\n| --- | --- |\n${rows}\n\nLast line.`;
  await setSource(page, fixture);
  await expectDocuments(page, fixture);
  const pane = livePane(page);
  const above = pane.getByText("Above table.", { exact: true });
  const scroll = () =>
    above.evaluate((element) => element.closest(".cm-scroller")!.scrollTop);
  // The permanent room extends past the last line, so anchor the table at
  // the top of the visible document to measure the same reveal in place.
  await scrollPreviewTo(page, fixture.indexOf("Above table."));
  await expect(above).toBeInViewport();

  const table = pane.getByRole("table");
  const top = (await table.boundingBox())!.y;
  const heading = (await above.boundingBox())!.y;
  await expect.poll(scroll).toBeGreaterThan(100);
  // CodeMirror revises offscreen height estimates as it measures the document.
  // Track the actual text and table positions in the viewport.
  const previous = pane.getByText("Reading paragraph 24.", { exact: true });
  const previousTop = (await previous.boundingBox())!.y;
  await table.getByRole("cell", { name: "Row 3", exact: true }).click();
  await expect(page.getByLabel("Table cell", { exact: true })).toBeFocused();
  const expectFixed = async () => {
    expect(Math.abs((await table.boundingBox())!.y - top)).toBeLessThan(1);
    expect(Math.abs((await above.boundingBox())!.y - heading)).toBeLessThan(1);
    expect((await previous.boundingBox())!.y).toBeCloseTo(previousTop, 0);
  };
  await expectFixed();

  const { head } = await liveSelection(page);
  await page.keyboard.insertText("X");
  await expect
    .poll(() => readSource(page))
    .toContain(
      fixture.slice(fixture.indexOf("Row 3"), head) +
        "X" +
        fixture.slice(head, fixture.indexOf("Row 3") + 5),
    );
  const edited = (await readSource(page))!;
  await expectDocuments(page, edited);
  await expectFixed();

  await page.keyboard.press("ControlOrMeta+z");
  await expectDocuments(page, fixture);
  await expectFixed();

  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expectDocuments(page, edited);
  await expectFixed();

  await above.click();
  await expect(table).toBeVisible();
  expect(Math.abs((await table.boundingBox())!.y - top)).toBeLessThan(1);

  const replacement = "Short replacement.";
  await setSource(page, replacement);
  await expectDocuments(page, replacement);
  const html = livePane(page).locator(".cm-scroller");
  await expect
    .poll(() => html.evaluate((element) => element.scrollTop))
    .toBe(0);
});

const sourcePreviewThemes = [
  ["github-light", "GitHub Light"],
  ["github-dark", "GitHub Dark"],
  ["typora", null],
] as const;

for (const [key, theme] of sourcePreviewThemes) {
  test(`${key} swaps source in place and floats formula results`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openLive(page);
    if (key === "github-dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    if (theme) await pickPreviewOption(page, theme);
    else
      await page
        .getByRole("button", { name: "Use configured Typora theme" })
        .click();
    await loadParityFixture(page);
    await expectDocuments(page, parityFixture);

    const pane = livePane(page);
    const preview = mathPreview(page);
    const dismiss = pane.getByText("A final paragraph.", { exact: true });
    for (const [kind, target, rawText, prefix] of [
      ["inline-math", ".katex-html", "e^{i", "e^{i"],
      ["display-math", ".katex-html", "\\int_0^1", "\\int"],
      ["table", "td", "Ready", "Re"],
      ["code", ".hljs-string", '"formatted"', '"form'],
      ["image", "img", "Catalex mark", "Cat"],
    ]) {
      const widget = pane.locator(`[data-markdown-widget="${kind}"]`);
      if (kind === "table")
        await widget.getByText(rawText, { exact: true }).click();
      else await widget.locator(target).first().click();
      const raw =
        kind === "inline-math"
          ? pane.locator(".md-live-edit-inline-math")
          : pane.locator(".cm-line", { hasText: rawText }).first();
      await expect(raw).toBeVisible();
      if (kind === "image")
        await expect(widget).toHaveAttribute(
          "data-markdown-result",
          "retained",
        );
      else if (kind === "table") await expect(widget).toBeVisible();
      else await expect(widget).toHaveCount(0);

      if (kind.endsWith("math")) {
        await expect(preview.locator(".katex")).toBeVisible();
        await expect(preview).toHaveCSS("pointer-events", "none");
      } else await expect(preview).toHaveCount(0);

      await raw.scrollIntoViewIfNeeded();
      const point = await afterText(page, raw, prefix);
      await page.mouse.click(point.x, point.y);
      const offset = parityFixture.indexOf(rawText) + prefix.length;
      await expect
        .poll(() => liveSelection(page))
        .toEqual({ anchor: offset, head: offset });

      if (kind !== "image" && screenshotDirectory) {
        await expect(page.getByTestId("markdown-character-count")).toHaveText(
          `${parityFixture.length} chars`,
        );
        await raw.evaluate((element) =>
          element.scrollIntoView({ block: "center" }),
        );
        if (kind.endsWith("math"))
          await expect(preview).toHaveAttribute("data-side", "below");
        await page.screenshot({
          path: `${screenshotDirectory}/source-preview-${key}-${kind}.png`,
          caret: "initial",
        });
      }
      await dismiss.click();
      await expect(widget).toBeVisible();
      await expect(preview).toHaveCount(0);
    }
    expect(await readSource(page)).toBe(parityFixture);
  });
}

const displayMathTex = "a + b + \\frac{c}{d} + e + f";
const displayMathCases = [
  { name: "top-level", before: "Above.", gap: "\n\n", prefix: "" },
  { name: "list", before: "- Above.", gap: "\n", prefix: "  " },
  { name: "blockquote", before: "> Above.", gap: "\n", prefix: "> " },
  { name: "after-paragraph", before: "Above.", gap: "\n", prefix: "" },
  { name: "indented-list", before: "- Above.", gap: "\n", prefix: "    " },
  {
    name: "opening-label",
    before: "Above.",
    gap: "\n",
    prefix: "",
    label: " label",
  },
] as const;

for (const key of ["github-dark", "typora"]) {
  for (const fixture of displayMathCases) {
    test(`${key} opens display math as one block for ${fixture.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openLive(page);
      if (key === "github-dark")
        await page.getByRole("button", { name: "Switch to dark mode" }).click();
      else
        await page
          .getByRole("button", { name: "Use configured Typora theme" })
          .click();

      const { name, before, gap, prefix } = fixture;
      const opening = `$$${"label" in fixture ? fixture.label : ""}`;
      const document =
        before +
        gap +
        [opening, displayMathTex, "$$"]
          .map((line) => prefix + line)
          .join("\n") +
        "\n\nBelow.";
      await setSource(page, document);

      const pane = livePane(page);
      const above = pane.locator(".cm-line").filter({ hasText: "Above." });
      const below = pane.getByText("Below.", { exact: true });
      const widget = pane.locator('[data-markdown-widget="display-math"]');
      const formula = widget.locator(".katex-html");
      const lines = pane.locator(".cm-line.md-live-source-line");
      const top = async (locator: Locator) => (await locator.boundingBox())!.y;
      await expect(formula).toBeVisible();
      const aboveY = await top(above);
      const widgetY = await top(widget);

      for (const ratio of [0.03, 0.5, 0.97]) {
        const box = (await formula.boundingBox())!;
        await page.mouse.click(
          box.x + box.width * ratio,
          box.y + box.height / 2,
        );
        await expect(lines).toHaveCount(3);
        await expect(lines.first()).toHaveClass(/md-live-source-start/);
        await expect(pane.locator(".md-live-edit-inline-math")).toHaveCount(0);
        await expect(mathPreview(page)).toBeVisible();
        await expect(
          mathPreview(page).locator(".katex-display annotation"),
        ).toHaveText(displayMathTex);
        const { anchor, head } = await liveSelection(page);
        expect(anchor).toBe(head);
        const withinTex = head - document.indexOf(displayMathTex);
        expect(
          Math.abs(withinTex / displayMathTex.length - ratio),
        ).toBeLessThan(0.15);
        expect(Math.abs((await top(lines.first())) - widgetY)).toBeLessThan(1);
        expect(Math.abs((await top(above)) - aboveY)).toBeLessThan(1);
        if (ratio !== 0.97) {
          await below.click();
          await expect(mathPreview(page)).toHaveCount(0);
          await expect(formula).toBeVisible();
        }
      }

      const tint = await lines.evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          const css = getComputedStyle(element);
          const overlay = getComputedStyle(element, "::before");
          const inset = overlay.content !== "none";
          return {
            left:
              rect.left +
              (inset
                ? parseFloat(css.borderLeftWidth) + parseFloat(overlay.left)
                : 0),
            right:
              rect.right -
              (inset
                ? parseFloat(css.borderRightWidth) + parseFloat(overlay.right)
                : 0),
            top: rect.top,
            bottom: rect.bottom,
            color: inset ? overlay.backgroundColor : css.backgroundColor,
          };
        }),
      );
      for (const [index, line] of tint.entries()) {
        expect(line.left).toBeCloseTo(tint[0].left, 0);
        expect(line.right).toBeCloseTo(tint[0].right, 0);
        expect(line.color).toBe(tint[0].color);
        expect(line.color).not.toBe("rgba(0, 0, 0, 0)");
        if (index) expect(line.top).toBeCloseTo(tint[index - 1].bottom, 0);
      }

      if (name === "blockquote" || name.includes("list")) {
        const { x } = await wordBox(page, above, "Above.");
        expect(Math.abs(tint[0].left - x)).toBeLessThan(2);
        const center = (tint[0].left + tint[0].right) / 2;
        const float = (await mathPreview(page).boundingBox())!;
        expect(Math.abs(float.x + float.width / 2 - center)).toBeLessThan(1);
      }
      if (name === "blockquote") {
        const bar = await above.evaluate(
          (element) => getComputedStyle(element).borderLeft,
        );
        for (const [index, line] of (await lines.all()).entries()) {
          await expect(line).toHaveCSS("border-left", bar);
          const marker = await wordBox(page, line, ">");
          const tex = await wordBox(
            page,
            line,
            index === 1 ? displayMathTex : "$$",
          );
          expect(marker.x + marker.width).toBeLessThan(tex.x);
        }
      }

      await page.keyboard.insertText("g");
      await expect.poll(() => readSource(page)).not.toBe(document);
      const edited = await readSource(page);
      expect(Math.abs((await top(lines.first())) - widgetY)).toBeLessThan(1);
      expect(Math.abs((await top(above)) - aboveY)).toBeLessThan(1);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => readSource(page)).toBe(document);
      expect(Math.abs((await top(lines.first())) - widgetY)).toBeLessThan(1);
      expect(Math.abs((await top(above)) - aboveY)).toBeLessThan(1);
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(() => readSource(page)).toBe(edited);
      expect(Math.abs((await top(lines.first())) - widgetY)).toBeLessThan(1);
      expect(Math.abs((await top(above)) - aboveY)).toBeLessThan(1);
      await page.keyboard.press("ControlOrMeta+z");
      await expect(mathPreview(page).locator("annotation")).toHaveText(
        displayMathTex,
      );
      if (
        process.env.CATALEX_DISPLAY_MATH_SCREENSHOTS &&
        !("label" in fixture) &&
        name !== "indented-list"
      ) {
        await page.screenshot({
          path: `${process.env.CATALEX_DISPLAY_MATH_SCREENSHOTS}/display-math-${key}-${name}.png`,
          caret: "initial",
        });
      }
    });
  }
}

test("keeps a one-line double-dollar expression inline in prose and on its own", async ({
  page,
}) => {
  await openLive(page);
  const document = "Before $$x^2$$ after.\n\n$$x^2$$\n\nBelow.";
  await setSource(page, document);
  const pane = livePane(page);
  const widgets = pane.locator(
    '[data-markdown-widget="inline-math"] .katex-html',
  );
  await expect(widgets).toHaveCount(2);
  for (const index of [0, 1]) {
    await widgets.nth(index).click();
    await expect(pane.locator(".md-live-edit-inline-math")).toHaveText(
      "$$x^2$$",
    );
    await expect(pane.locator(".md-live-source-line")).toHaveCount(0);
    await expect(mathPreview(page).locator("annotation")).toHaveText("x^2");
    await expect(mathPreview(page).locator(".katex-display")).toHaveCount(0);
    const start = index ? document.lastIndexOf("x^2") : document.indexOf("x^2");
    const { head } = await liveSelection(page);
    expect(head).toBeGreaterThanOrEqual(start);
    expect(head).toBeLessThanOrEqual(start + 3);
    await pane.getByText("Below.", { exact: true }).click();
    await expect(mathPreview(page)).toHaveCount(0);
  }
});

async function semanticHtml(locator: Locator) {
  return locator.evaluate((element) => {
    const clone = element.cloneNode(true) as Element;
    for (const span of clone.querySelectorAll("span[data-comment-start]"))
      span.replaceWith(...span.childNodes);
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      // Position markers and lazy loading belong to the preview surface.
      for (const attr of node.getAttributeNames())
        if (attr.startsWith("data-") || attr === "loading")
          node.removeAttribute(attr);
    }
    return clone.outerHTML;
  });
}

const htmlDetails = [
  "<details>",
  "<summary>Extra context</summary>",
  "",
  "**Markdown inside HTML** and an ordinary sentence.",
  "",
  "</details>",
].join("\n");
const htmlTable = [
  "<table>",
  "<tr><th>First</th><th>Second</th></tr>",
  "<tr><td>Repeat &amp; match</td><td>Repeat &amp; match</td></tr>",
  "</table>",
].join("\n");
const htmlImage =
  '<p align="center"><img src="images/parity-cat.svg" alt="Catalex mark"></p>';
const htmlKeys = "Press <kbd>Tab</kbd> to move to x<sub>2</sub>.";

test("matches locked HTML rendering and sanitization in the live preview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto(url);
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  const inline =
    'Press <kbd onclick="void 0">Tab</kbd> for x<sub>2</sub> and y<sup>3</sup> before <mark>mark</mark> and <u>underline</u>.<br>Next <span style="color: #315498">colored text</span> <img src="images/parity-cat.svg" alt="Inline cat">.';
  const fixture = [
    '<div title="Example" onclick="void 0">\n\n**Markdown inside the div.**\n\n</div>',
    htmlImage,
    inline,
    "<script>/* benign fixture */</script>",
    "<!-- Keep this comment editable. -->",
    "After the snippets.",
  ].join("\n\n");
  await loadParityFixture(page, fixture);

  const frame = readingFrame(page);
  const selectors = [
    'div[title="Example"]',
    'p[align="center"]',
    "kbd",
    "sub",
    "sup",
    "mark",
    "u",
    "br",
    "span[style]",
    'img[alt="Inline cat"]',
  ];
  const locked = new Map<string, string>();
  for (const selector of selectors) {
    const element = frame.locator("#write").locator(selector);
    await expect(element).toHaveCount(1);
    locked.set(selector, await semanticHtml(element));
  }
  await selectMarkdownView(page, "Live");
  await expectDocuments(page, fixture);
  const pane = livePane(page);
  for (const selector of selectors) {
    const element = pane.locator(
      selector === "br" ? ".md-live-inline-widget br" : selector,
    );
    await expect(element).toHaveCount(1);
    expect(await semanticHtml(element)).toBe(locked.get(selector));
  }
  await expect(pane.locator("script, [onclick]")).toHaveCount(0);
  const underline = await wordBox(page, pane.locator("u"), "underline");
  const next = await wordBox(
    page,
    pane.locator(".cm-line").filter({ hasText: "Next" }),
    "Next",
  );
  expect(next.y).toBeGreaterThan(underline.y);
  await expect(
    pane
      .locator(".md-live-raw")
      .filter({ hasText: "Keep this comment editable." }),
  ).toBeVisible();
  const image = pane.getByAltText("Catalex mark");
  await expect(image).toHaveAttribute(
    "src",
    /markdown-preview-harness.*parity-cat\.svg/,
  );
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);

  const key = pane.locator("kbd");
  const press = await afterText(page, key, "Ta");
  await page.mouse.click(press.x, press.y);
  const offset = fixture.indexOf("Tab") + 2;
  expect(await liveSelection(page)).toEqual({ anchor: offset, head: offset });
  await expect(pane.locator(".md-live-syntax")).toHaveText([
    '<kbd onclick="void 0">',
    "</kbd>",
  ]);
  await expect(pane.locator("script, [onclick]")).toHaveCount(0);
  await pane.getByText("After the snippets.", { exact: true }).click();
  await expect(pane.locator(".md-live-syntax")).toHaveCount(0);
  await expect(pane.locator("kbd")).toHaveText("Tab");
});

test("opens HTML at the clicked occurrence in place and clears it on full replacement", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLive(page);
  const fixture = ["Before the table.", htmlTable, "After the table."].join(
    "\n\n",
  );
  await setSource(page, fixture);
  await expectDocuments(page, fixture);
  const pane = livePane(page);
  const before = pane.getByText("Before the table.", { exact: true });
  const after = pane.getByText("After the table.", { exact: true });
  const widget = pane.locator('[data-markdown-widget="html"]');
  const sourceStart = pane.locator(".md-live-source-start");
  await expect(widget).toHaveCount(1);
  const aboveY = (await before.boundingBox())!.y;
  const closedY = (await widget.boundingBox())!.y;
  const secondCell = widget
    .getByRole("cell", { name: "Repeat & match" })
    .nth(1);
  const press = await afterText(page, secondCell, "Repeat & ma");
  await page.mouse.move(press.x, press.y);
  await page.mouse.down();
  await expect(widget).toBeVisible();
  await page.mouse.up();
  await expect(widget).toHaveCount(0);
  await expect(sourceStart).toHaveText("<table>");
  const secondOffset =
    fixture.lastIndexOf("Repeat &amp; ma") + "Repeat &amp; ma".length;
  expect(await liveSelection(page)).toEqual({
    anchor: secondOffset,
    head: secondOffset,
  });
  expect((await sourceStart.boundingBox())!.y).toBeCloseTo(closedY, 0);
  expect((await before.boundingBox())!.y).toBeCloseTo(aboveY, 0);
  await expect(mathPreview(page)).toHaveCount(0);
  const edited = `${fixture.slice(0, secondOffset)}X${fixture.slice(secondOffset)}`;
  await page.keyboard.insertText("X");
  await expectDocuments(page, edited);
  expect((await sourceStart.boundingBox())!.y).toBeCloseTo(closedY, 0);
  expect((await before.boundingBox())!.y).toBeCloseTo(aboveY, 0);
  await page.keyboard.press("ControlOrMeta+z");
  await expectDocuments(page, fixture);
  expect((await sourceStart.boundingBox())!.y).toBeCloseTo(closedY, 0);
  expect((await before.boundingBox())!.y).toBeCloseTo(aboveY, 0);

  await after.click();
  await expect(sourceStart).toHaveCount(0);
  await expect(widget.getByRole("table")).toBeVisible();
  expect((await widget.boundingBox())!.y).toBeCloseTo(closedY, 0);
  const box = (await widget.boundingBox())!;
  await page.mouse.click(box.x + box.width - 5, box.y + 2);
  await expect(sourceStart).toBeVisible();
  expect((await liveSelection(page)).head).toBe(fixture.indexOf("<table>"));

  const replacement =
    "Replacement paragraph.\n\n<kbd>New key</kbd> in another sentence.";
  await setSource(page, replacement);
  await expectDocuments(page, replacement);
  await expect(widget).toHaveCount(0);
  await expect(sourceStart).toHaveCount(0);
  await expect(pane.getByRole("table")).toHaveCount(0);
  await expect(pane.locator("kbd")).toHaveText("New key");
});

for (const [key, theme] of sourcePreviewThemes) {
  test(`${key} renders HTML snippets and reveals details source in place`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLive(page);
    if (key === "github-dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    if (theme) await pickPreviewOption(page, theme);
    else
      await page
        .getByRole("button", { name: "Use configured Typora theme" })
        .click();
    const pane = livePane(page);
    const fixture = (code: string) =>
      `# HTML snippets\n\n${code}\n\nAfter the snippet.`;
    await loadParityFixture(page, fixture(htmlDetails));
    const screenshot = async (name: string) => {
      if (process.env.CATALEX_HTML_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.CATALEX_HTML_SCREENSHOTS}/html-${key}-${name}.png`,
          caret: "initial",
        });
    };

    const details = pane.locator("details");
    const summary = details.locator("summary");
    await expect(summary).toHaveText("Extra context");
    expect(
      await details.evaluate((element: HTMLDetailsElement) => element.open),
    ).toBe(false);
    await expect(details.locator("strong")).toHaveText("Markdown inside HTML");
    await screenshot("details-closed");
    const widget = pane.locator('[data-markdown-widget="html"]');
    const closedY = (await widget.boundingBox())!.y;
    await summary.click();
    await expect(details).toHaveCount(0);
    await expect(mathPreview(page)).toHaveCount(0);
    const open = pane.locator(".md-live-source-start");
    await expect(open).toHaveText("<details>");
    expect((await open.boundingBox())!.y).toBeCloseTo(closedY, 0);
    await screenshot("details-source");
    await pane.getByText("After the snippet.", { exact: true }).click();
    await expect(summary).toBeVisible();
    expect(
      await details.evaluate((element: HTMLDetailsElement) => element.open),
    ).toBe(false);

    for (const [name, fragment, selector] of [
      ["table", htmlTable, "table"],
      ["centered-image", htmlImage, 'p[align="center"] img'],
      ["inline-tags", htmlKeys, "kbd"],
    ]) {
      await setSource(page, fixture(fragment));
      const element = pane.locator(selector);
      await expect(element).toBeVisible();
      if (name === "centered-image") {
        await element.evaluate((image: HTMLImageElement) => image.decode());
        const image = (await element.boundingBox())!;
        const paragraph = (await pane
          .locator('p[align="center"]')
          .boundingBox())!;
        expect(image.x + image.width / 2).toBeCloseTo(
          paragraph.x + paragraph.width / 2,
          0,
        );
      }
      if (name === "inline-tags")
        await expect(pane.locator("sub")).toHaveText("2");
      await screenshot(name);
    }
  });
}

for (const theme of ["light", "dark"]) {
  test(`github-${theme} centers display floats and keeps inline floats left-aligned`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 950 });
    await openLive(page);
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    const fixture = [
      "# Formula alignment",
      "An inline formula $a^2 + b^2 = c^2$ sits inside this sentence.",
      "$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$",
      "End of the sample.",
    ].join("\n\n");
    await setSource(page, fixture);
    const pane = livePane(page);
    const float = mathPreview(page);
    const display = pane.locator(
      '[data-markdown-widget="display-math"] .katex-html',
    );
    const closed = (await display.boundingBox())!;
    await display.click();
    await expect(float).toBeVisible();
    const open = pane.locator(".cm-line.md-live-source-start");
    await expect(open).toBeVisible();
    const block = (await open.boundingBox())!;
    await expect
      .poll(async () => {
        const box = (await float.boundingBox())!;
        return Math.abs(box.x + box.width / 2 - block.x - block.width / 2);
      })
      .toBeLessThan(1);
    const box = (await float.boundingBox())!;
    expect(box.x + box.width / 2).toBeCloseTo(closed.x + closed.width / 2, 0);
    if (bottomRoomEvidence)
      await page.screenshot({
        path: `${bottomRoomEvidence}/float-github-${theme}-display.png`,
        caret: "initial",
      });

    await pane
      .locator('[data-markdown-widget="inline-math"] .katex-html')
      .click();
    const inline = pane.locator(".md-live-edit-inline-math");
    await expect(inline).toBeVisible();
    const source = await wordBox(page, inline, "$");
    await expect
      .poll(async () => Math.abs((await float.boundingBox())!.x - source.x))
      .toBeLessThan(1);
    if (bottomRoomEvidence)
      await page.screenshot({
        path: `${bottomRoomEvidence}/float-github-${theme}-inline.png`,
        caret: "initial",
      });
  });
}

async function seedDrawerResume(page: Page) {
  await page.evaluate(async () => {
    const agentModule = "/src/renderer/stores/agent-chat-store.ts";
    const resumeModule = "/src/renderer/stores/paused-review-store.ts";
    const docModule = "/src/renderer/stores/document-store.ts";
    const { useAgentChatStore } = await import(agentModule);
    const { usePausedReviewStore } = await import(resumeModule);
    const { useDocumentStore } = await import(docModule);
    const agent = useAgentChatStore.getState();
    const tabId = agent.activeTabId;
    const projectRoot = useDocumentStore.getState().projectRoot;
    const session = {
      version: 1,
      sessionId: "markdown-resume",
      projectRoot,
      tabId,
      mode: "ask",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
      candidateRoot: "/tmp/markdown-resume-fixture",
      warnings: [],
    };
    agent._setAgentWorkspace(tabId, session);
    usePausedReviewStore.setState({
      pending: {
        [tabId]: {
          session,
          inspection: { changed: true, revision: "fixture", changes: [] },
          prompt: "Continue drafting.",
        },
      },
    });
  });
}

for (const theme of ["Light", "Dark"]) {
  test(`github ${theme} leaves scrolling room above the tallest drawer in both Markdown modes`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    if (theme === "Dark")
      await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await page.goto("/?debug=markdown-workspace");
    await expect(previewHeading(page)).toHaveText("Markdown Preview");
    const paragraphs = Array.from(
      { length: 40 },
      (_, index) => `Paragraph ${index + 1}.`,
    );
    const fixture = [
      "# First heading",
      ...paragraphs,
      "## Final heading",
      "Last line above the chat drawer.",
    ].join("\n\n");
    await setSource(page, fixture);
    await expect(previewHeading(page)).toHaveText("First heading");
    if (theme === "Dark") {
      await page
        .getByRole("button", { name: "Markdown preview settings" })
        .click();
      await page
        .getByRole("menuitemradio", { name: "GitHub Dark", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
    const tabs = page.getByRole("tablist", { name: "Workspace view mode" });
    const sourceScroller = page.locator(".cm-scroller");
    const preview = readingFrame(page);
    let last = preview.getByText("Last line above the chat drawer.", {
      exact: true,
    });
    let html = preview.locator("html");
    const room = preview.locator("#markdown-scroll-room");
    const scrollToEnd = () =>
      html.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });

    if (theme === "Light") {
      await sourceScroller.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(last).toBeInViewport({ ratio: 0.99 });
      // Let the source-to-preview feedback guard expire before scrolling back.
      await page.waitForTimeout(150);
      await html.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect
        .poll(() => sourceScroller.evaluate((element) => element.scrollTop))
        .toBeLessThan(100);
      await scrollToEnd();
      await expect
        .poll(() => sourceScroller.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(500);
    }

    await tabs.getByRole("tab", { name: "Preview", exact: true }).click();
    await expect(
      tabs.getByRole("tab", { name: "Preview", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    if (theme === "Light") {
      await html.evaluate((element) => {
        element.scrollTop = 0;
      });
      await page
        .locator('[data-sidebar-section="outline"] [data-outline-line]')
        .filter({ hasText: "Final heading" })
        .click();
      await expect(
        preview.getByRole("heading", { name: "Final heading", exact: true }),
      ).toBeInViewport();
    }

    const drawer = page.locator("[data-chat-drawer-panel]");
    const handle = drawer.getByRole("button", { name: "Toggle drawer" });
    await expect(handle).toBeVisible();
    const closedRoom = (await room.boundingBox())!.height;
    await seedDrawerResume(page);
    await handle.hover();
    const half = drawer.getByRole("button", { name: "Half", exact: true });
    await half.click();
    await expect(drawer).toContainText(
      "The document changed while this agent was paused",
    );
    await expect
      .poll(async () => (await drawer.boundingBox())!.height)
      .toBeGreaterThan(250);
    await half.evaluate(async (element) => {
      const rect = element.getBoundingClientRect();
      const clientX = rect.x + rect.width / 2;
      const input = { bubbles: true, cancelable: true, button: 0, clientX };
      element.dispatchEvent(
        new MouseEvent("mousedown", {
          ...input,
          buttons: 1,
          clientY: rect.y + rect.height / 2,
        }),
      );
      // Dispatch on the drawer's document as a pointer crossing the iframe
      // can route the browser's synthetic pointer events to the other frame.
      document.dispatchEvent(
        new MouseEvent("mousemove", { ...input, buttons: 1, clientY: 0 }),
      );
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      document.dispatchEvent(
        new MouseEvent("mouseup", { ...input, clientY: 0 }),
      );
    });
    const maxDrawerSize = async () =>
      drawer.evaluate((element) => {
        const clip = element.closest("[data-chat-drawer-clip]")!;
        const height = (clip as HTMLElement).offsetHeight;
        const iframe = document.querySelector<HTMLIFrameElement>(
          'iframe[title$=" preview"]',
        )!;
        const rem = parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        const expected = Math.min(
          0.85 * height + 24,
          Math.floor(iframe.clientHeight - 4.25 * rem),
        );
        return Math.abs(element.getBoundingClientRect().height - expected);
      });
    await expect.poll(maxDrawerSize).toBeLessThan(2);
    expect((await room.boundingBox())!.height).toBeCloseTo(closedRoom, 0);
    const endAboveDrawer = async () => {
      const line = (await last.boundingBox())!;
      const panel = (await drawer.boundingBox())!;
      return panel.y - line.y - line.height;
    };
    const endIsReadable = async () => {
      await expect(last).toBeInViewport({ ratio: 0.99 });
      await expect.poll(endAboveDrawer).toBeGreaterThan(-1);
    };
    const clearEnd = async () => {
      await scrollToEnd();
      await endIsReadable();
    };
    await clearEnd();
    if (bottomRoomEvidence)
      await page.screenshot({
        path: `${bottomRoomEvidence}/drawer-github-${theme.toLowerCase()}-locked.png`,
      });

    await tabs.getByRole("tab", { name: "Editor", exact: true }).click();
    await selectMarkdownView(page, "Live");
    await expect(liveContent(page)).toBeVisible();
    html = livePane(page).locator(".cm-scroller");
    await scrollToEnd();
    last = livePane(page).getByText("Last line above the chat drawer.", {
      exact: true,
    });
    await expect.poll(endAboveDrawer).toBeGreaterThan(-1);
  });
}

test("the formula float updates, follows scroll, flips above, and never takes input", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await openLive(page);
  const filler = Array.from(
    { length: 18 },
    (_, i) => `Reading line ${i + 1}.`,
  ).join("\n\n");
  const fixture = `${filler}\n\nFormula $a+b$ here.\n\n${filler}`;
  await setSource(page, fixture);
  const pane = livePane(page);
  const source = pane.locator(".md-live-edit-inline-math");
  const preview = mathPreview(page);
  await expect(preview).toHaveCount(0);
  const formula = pane.locator(
    '[data-markdown-widget="inline-math"] .katex-html',
  );
  await expectDocuments(page, fixture);
  await scrollPreviewTo(page, fixture.indexOf("Formula"));
  await expect(formula).toBeInViewport();
  await formula.click();
  await expect(preview).toHaveAttribute("data-side", "below");
  const point = await afterText(page, source, "b");
  await page.mouse.click(point.x, point.y);
  const beforeTyping = (await preview.boundingBox())!;
  await page.keyboard.insertText("+c");
  await expect(preview.locator("annotation")).toHaveText("a+b+c");
  const afterTyping = (await preview.boundingBox())!;
  expect(afterTyping.x).toBeCloseTo(beforeTyping.x, 0);
  expect(afterTyping.y).toBeCloseTo(beforeTyping.y, 0);
  await expectDocuments(page, fixture.replace("a+b", "a+b+c"));
  await page.keyboard.insertText("\\frac{");
  await expect(preview.locator(".katex-error")).toBeVisible();
  for (let i = 0; i < "\\frac{".length; i++)
    await page.keyboard.press("Backspace");
  await expect(preview.locator("annotation")).toHaveText("a+b+c");

  const positionLine = (inset: number) =>
    source.evaluate((element, inset) => {
      const scroll = element.closest(".cm-scroller")!;
      scroll.scrollTop +=
        element.getBoundingClientRect().bottom -
        (scroll.getBoundingClientRect().bottom - inset);
    }, inset);
  await positionLine(15);
  await expect(preview).toHaveAttribute("data-side", "above");
  let tip = (await preview.boundingBox())!;
  let anchor = (await source.boundingBox())!;
  expect(tip.y + tip.height).toBeLessThan(anchor.y);

  await positionLine(240);
  await expect(preview).toHaveAttribute("data-side", "below");
  tip = (await preview.boundingBox())!;
  anchor = (await source.boundingBox())!;
  expect(tip.y).toBeGreaterThan(anchor.y + anchor.height);
  const frame = await page.locator(".markdown-live-editor").boundingBox();
  expect(tip.x).toBeGreaterThanOrEqual(frame!.x);
  expect(tip.x + tip.width).toBeLessThanOrEqual(frame!.x + frame!.width);
  const underneath = await preview.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = element.ownerDocument.elementFromPoint(rect.x + 4, rect.y + 4);
    return !element.contains(hit);
  });
  expect(underneath).toBe(true);
  await expect(liveContent(page)).toBeFocused();
  await selectMarkdownView(page, "Source");
  await expect(preview).toHaveCount(0);
  await expect(readingFrame(page).locator(".katex")).toBeVisible();
});

test("maps clicks across math and to specific repeated code lines and table cells", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openLive(page);
  const code = 'const same = "repeat";';
  const tex = "a + b + \\frac{c}{d} + e + f";
  const fixture = [
    "Before.",
    `$$\n${tex}\n$$`,
    "| Same | Same |\n| --- | --- |\n| **Repeat** | **Repeat** |",
    `  ~~~js\n  ${code}\n  ${code}\n  ~~~`,
    "After.",
  ].join("\n\n");
  await setSource(page, fixture);
  const pane = livePane(page);
  const before = pane.getByText("Before.", { exact: true });
  const formula = pane.locator(
    '[data-markdown-widget="display-math"] .katex-html',
  );
  const texStart = fixture.indexOf(tex);
  for (const ratio of [0.03, 0.5, 0.97]) {
    const box = (await formula.boundingBox())!;
    await page.mouse.move(box.x + box.width * ratio, box.y + box.height / 2);
    await page.mouse.down();
    await expect(formula).toBeVisible();
    await page.mouse.up();
    await expect(mathPreview(page).locator("annotation")).toHaveText(tex);
    const { anchor, head } = await liveSelection(page);
    const landed = head - texStart;
    expect(anchor).toBe(head);
    expect(Math.abs(landed / tex.length - ratio)).toBeLessThan(0.15);
    expect(
      landed > tex.indexOf("\\frac") && landed < tex.indexOf("\\frac") + 5,
    ).toBe(false);
    await before.click();
  }

  const lastCell = pane.getByRole("cell", { name: "Repeat" }).last();
  const cellPoint = await afterText(page, lastCell, "Rep");
  await page.mouse.click(cellPoint.x, cellPoint.y);
  const cellOffset = fixture.lastIndexOf("Repeat") + 3;
  await expect
    .poll(() => liveSelection(page))
    .toEqual({ anchor: cellOffset, head: cellOffset });
  await before.click();

  const repeatedToken = pane
    .locator('[data-markdown-widget="code"] .hljs-string')
    .last();
  const codePoint = await afterText(page, repeatedToken, '"rep');
  await page.mouse.click(codePoint.x, codePoint.y);
  const codeOffset = fixture.lastIndexOf('"repeat"') + 4;
  await expect
    .poll(() => liveSelection(page))
    .toEqual({ anchor: codeOffset, head: codeOffset });
  expect(await readSource(page)).toBe(fixture);
});

test("uses the clicked KaTeX row while Reading uses MathJax", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openLive(page);
  await pickPreviewOption(page, "MathJax (OpenReview)");
  const upper = "a + b &= c + d";
  const lower = "u + v &= w + x";
  const fixture = [
    "Above.",
    "",
    "$$",
    "\\begin{aligned}",
    `${upper} \\\\`,
    lower,
    "\\end{aligned}",
    "$$",
    "",
    "Below.",
  ].join("\n");
  await setSource(page, fixture);
  const pane = livePane(page);
  await expect(readingFrame(page).locator("mjx-container svg")).toBeVisible();
  const formula = pane.locator(
    '[data-markdown-widget="display-math"] .katex-html',
  );
  await formula.scrollIntoViewIfNeeded();
  const box = (await formula.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.75);
  await expect(mathPreview(page).locator(".katex")).toBeVisible();
  const { anchor, head } = await liveSelection(page);
  expect(anchor).toBe(head);
  expect(head).toBeGreaterThanOrEqual(fixture.indexOf(lower));
  expect(head).toBeLessThanOrEqual(fixture.indexOf(lower) + lower.length);
});

test("keeps an inline image with its source inside the paragraph", async ({
  page,
}) => {
  await openLive(page);
  await loadParityFixture(page);
  const inlineDocument =
    "Before ![Inline emblem](images/parity-cat.svg) after.";
  await setSource(page, inlineDocument);
  const pane = livePane(page);
  const image = pane.getByRole("img", { name: "Inline emblem" });
  await image.click();
  const box = pane.locator(
    '.md-live-edit-inline-image:has(> [data-markdown-result="retained"])',
  );
  await expect(box).toContainText("![Inline emblem](images/parity-cat.svg)");
  await expect(box.getByRole("img", { name: "Inline emblem" })).toBeVisible();
  const position = inlineDocument.indexOf("![") + 2;
  expect(await liveSelection(page)).toEqual({
    anchor: position,
    head: position,
  });
  const after = await afterText(page, pane.locator(".cm-line"), "after");
  await page.mouse.click(after.x, after.y);
  await expect(box).toHaveCount(0);
  await expect(pane.locator(".md-live-edit-inline-image")).toHaveCount(0);
  await expect(image).toBeVisible();
  expect(await readSource(page)).toBe(inlineDocument);
});

test("exports the same themed PDF while unlocked and preserves editor state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url);
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await loadParityFixture(page);
  const exportFixture = parityFixture.replace(
    "A final paragraph.",
    () => "> Quoted display math\n> $$\n> a + b\n> $$\n\nA final paragraph.",
  );
  await setSource(page, exportFixture);
  await pickPreviewOption(page, "themes/academic.css");
  await expect(previewHeading(page)).toHaveCSS("font-size", "54px");
  const exportButton = page.getByRole("button", {
    name: "Export Markdown as PDF",
  });
  await page.evaluate(() => {
    const win = window as Window & {
      __TAURI_INTERNALS__: {
        invoke: (
          command: string,
          args?: unknown,
          options?: unknown,
        ) => Promise<unknown>;
      };
      markdownExports: {
        html: string;
        css: string;
        pdf?: string;
        hasScrollRoom: boolean;
      }[];
    };
    win.markdownExports = [];
    const { invoke } = win.__TAURI_INTERNALS__;
    win.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
      if (command === "plugin:dialog|save")
        return "/tmp/live-markdown-test.pdf";
      if (command === "export_markdown_pdf_native") {
        win.markdownExports.push({
          hasScrollRoom: Array.from(
            document.querySelectorAll<HTMLIFrameElement>(
              'iframe[aria-hidden="true"]',
            ),
          ).some((frame) =>
            frame.contentDocument?.getElementById("markdown-scroll-room"),
          ),
          html: document.querySelector("[data-catalex-markdown-pdf-root]")!
            .innerHTML,
          css: document.getElementById("catalex-markdown-pdf-theme")!
            .textContent!,
        });
        return false;
      }
      if (command === "plugin:fs|write_file") {
        const pdf = new TextDecoder("latin1")
          .decode(args as Uint8Array)
          .replace(/\/CreationDate \([^)]*\)/, "")
          .replace(/\/ID\s*\[.*?\]/, "");
        const hash = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(pdf),
        );
        const content = Array.from(new Uint8Array(hash), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        win.markdownExports.at(-1)!.pdf = pdf.slice(0, 5) + content;
        return null;
      }
      return invoke(command, args, options);
    };
  });
  const exports = () =>
    page.evaluate(
      () =>
        (
          window as Window & {
            markdownExports: {
              html: string;
              css: string;
              pdf?: string;
              hasScrollRoom: boolean;
            }[];
          }
        ).markdownExports,
    );
  await expect(exportButton).toBeEnabled();
  await exportButton.click();
  await expect
    .poll(async () => (await exports())[0]?.pdf?.startsWith("%PDF-"))
    .toBe(true);
  await expect(exportButton).toBeEnabled();

  await selectMarkdownView(page, "Live");
  await expectDocuments(page, exportFixture);
  const pane = livePane(page);
  const paragraph = pane.getByText("A final paragraph.", { exact: true });
  await paragraph.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  const state = () =>
    liveContent(page).evaluate((element) => {
      const doc = element.ownerDocument;
      const selection = doc.getSelection();
      return {
        anchor: selection?.anchorOffset,
        head: selection?.focusOffset,
        text: selection?.toString(),
        top: element.closest(".cm-scroller")?.scrollTop,
        focused: doc.activeElement === element,
      };
    });
  const before = await state();
  expect(before).toMatchObject({ text: "A final paragraph.", focused: true });
  await expect(exportButton).toBeEnabled();
  await exportButton.click();
  await expect
    .poll(async () => (await exports())[1]?.pdf?.startsWith("%PDF-"))
    .toBe(true);
  await expect(exportButton).toBeEnabled();
  await expect(live(page)).toHaveAttribute("aria-pressed", "true");
  expect(await state()).toEqual(before);
  const [locked, unlocked] = await exports();
  await expect(
    readingFrame(page).locator("#markdown-scroll-room"),
  ).toBeAttached();
  expect(locked.hasScrollRoom).toBe(false);
  expect(unlocked.hasScrollRoom).toBe(false);
  expect(locked.html).not.toContain("markdown-scroll-room");
  expect(unlocked.css).toBe(locked.css);
  expect(unlocked.html).toBe(locked.html);
  expect(unlocked.pdf).toBe(locked.pdf);

  await pane
    .locator('[data-markdown-widget="inline-math"] .katex-html')
    .click();
  await expect(mathPreview(page).locator(".katex")).toBeVisible();
  const formulaCaret = await liveSelection(page);
  await exportButton.click();
  await expect.poll(async () => (await exports())[2]?.pdf).toBe(locked.pdf);
  await expect(mathPreview(page).locator(".katex")).toBeVisible();
  expect(await liveSelection(page)).toEqual(formulaCaret);
  expect((await exports())[2]?.html).toBe(locked.html);

  await scrollPreviewTo(page, exportFixture.indexOf("Quoted display math"));
  const quotedMath = pane.locator(
    '.md-live-quote[data-markdown-widget="display-math"] .katex-html',
  );
  await quotedMath.click();
  await expect(mathPreview(page).locator("annotation")).toHaveText("a + b");
  const displayCaret = await liveSelection(page);
  await exportButton.click();
  await expect.poll(async () => (await exports())[3]?.pdf).toBe(locked.pdf);
  await expect(mathPreview(page).locator("annotation")).toHaveText("a + b");
  expect(await liveSelection(page)).toEqual(displayCaret);
  expect((await exports())[3]?.html).toBe(locked.html);
});

test("Source and Live keep one editor and Find reveals all syntax across switches", async ({
  page,
}) => {
  await page.goto(url);
  const content = source(page);
  await expect(content).toBeVisible();
  const original = await content.elementHandle();
  const doc =
    "# Field notes\n\nStart here.\n\n## Results\n\n**Alpha** and **Beta**\n\n| Key | Value |\n| --- | --- |\n| Cell | Orange |";
  await setSource(page, doc);
  await expect(content).toContainText("**Alpha**");
  const font = await content.evaluate((el) => getComputedStyle(el).fontFamily);
  await selectMarkdownView(page, "Live");
  await expect(livePane(page).locator("table")).toBeVisible();
  await expect(content).not.toContainText("**");
  await livePane(page).getByText("Start here.").click();
  await expect(content.locator(".md-live-h2")).toHaveText("## Results");
  await livePane(page).getByText("Orange", { exact: true }).click();
  await expect(page.getByLabel("Table cell", { exact: true })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+f");
  const find = page
    .getByTestId("editor-search-panel")
    .getByPlaceholder("Search...");
  const outer = liveContent(page);
  await find.fill("");
  await expect(page.getByLabel("Table cell", { exact: true })).toHaveCount(0);
  await expect(outer).toContainText("| Cell | Orange |");
  await find.fill("missing");
  await expect(outer).toContainText("**Alpha** and **Beta**");
  await expect(livePane(page).locator("table")).toHaveCount(0);
  await find.fill("**");
  const active = outer.locator(".cm-selectionMatchActive");
  await expect(active).toHaveText("**");
  await expect(outer).toContainText("**Alpha** and **Beta**");
  await expect(
    outer.locator(".cm-selectionMatch, .cm-selectionMatchActive"),
  ).toHaveCount(4);
  await find.fill("|");
  await expect(active).toHaveText("|");
  await expect(outer.locator(".cm-selectionMatch")).toHaveCount(8);
  await find.fill("Orange");
  await expect(active).toHaveText("Orange");
  await page.getByRole("button", { name: "Toggle Replace" }).click();
  await page.getByPlaceholder("Replace...").fill("Apple");
  await page.getByRole("button", { name: "Replace All" }).click();
  await expect(outer).toContainText("| Cell | Apple |");
  await expect(livePane(page).locator("table")).toHaveCount(0);
  await find.fill("Start");
  await expect(livePane(page).locator("table")).toHaveCount(0);
  await page
    .getByTestId("editor-search-panel")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(livePane(page).locator("table")).toContainText("Apple");
  await expect(content).not.toContainText("**");
  await selectMarkdownView(page, "Source");
  expect(await content.evaluate((el, before) => el === before, original)).toBe(
    true,
  );
  await expect(content).toHaveCSS("font-family", font);
  await expect(content).toContainText("**Alpha**");
  expect(await readSource(page)).toBe(doc.replace("Orange", "Apple"));
});

for (const theme of ["light", "dark"]) {
  test(`Live keeps table comments and pointer selections in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1720, height: 960 });
    await openLive(page);
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    const doc = [
      "# Editorial review",
      "Read **the draft** alongside [the notes](notes.md).",
      "> Review the figures before publication.",
      "Start here.",
      "| Section | Status |\n| --- | --- |\n| Methods | Ready |\n| Results | Pending |",
      "End here.",
      "## Next steps",
      "- Check **citations**\n- Confirm the final figures",
      "Compare the estimates using $E=mc^2$.",
    ].join("\n\n");
    await setSource(page, doc);
    const pane = livePane(page);
    const line = (text: string) =>
      pane.locator(".cm-line").filter({ hasText: text });
    await expect(pane.locator("table")).toBeVisible();
    const start = await wordBox(page, line("Start here"), "Start");
    const end = await wordBox(page, line("End here"), "End");
    await page.mouse.move(start.x, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width, end.y + end.height / 2, {
      steps: 10,
    });
    await expect(pane.locator("table")).toBeVisible();
    await page.mouse.up();
    await expect(pane.locator("table")).toBeVisible();
    const { anchor, head } = await liveSelection(page);
    expect(doc.slice(anchor, head)).toContain("| Methods | Ready |");
    const cell = await wordBox(page, pane.locator("table"), "Methods");
    await page.mouse.dblclick(
      cell.x + cell.width / 2,
      cell.y + cell.height / 2,
    );
    const menu = page.locator("[data-selection-toolbar]");
    await menu.getByRole("button", { name: "Comment", exact: true }).click();
    await pane
      .locator("textarea")
      .fill("Check the sample size against the source data.");
    await pane
      .getByRole("button", { name: "Save comment", exact: true })
      .click();
    await line("Start here").click();
    await expect(
      pane.getByText("Check the sample size against the source data."),
    ).toBeVisible();
    await expect(pane.locator("table .cm-inlineCommentMark")).toHaveText(
      "Methods",
    );
    await expect(page.locator("[data-editor-minimap]")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+f");
    const find = page
      .getByTestId("editor-search-panel")
      .getByPlaceholder("Search...");
    await find.fill("**citations**");
    await expect(line("citations")).toContainText("**citations**");
    const capture = async (name: string) => {
      if (screenshotDirectory) {
        await page.mouse.move(0, 0);
        await page.screenshot({
          path: `${screenshotDirectory}/live-${theme}-${name}.png`,
          animations: "disabled",
        });
      }
    };
    await pane.locator(".cm-scroller").evaluate((el) => {
      el.scrollTop = 0;
    });
    await readingFrame(page)
      .locator("html")
      .evaluate((el) => {
        el.scrollTop = 0;
      });
    await expect(line("Read **the draft**")).toBeInViewport();
    await capture("find");
    const word = await wordBox(page, line("Read **the draft**"), "Read");
    await page.mouse.dblclick(
      word.x + word.width / 2,
      word.y + word.height / 2,
    );
    await expect(menu).toBeVisible();
    await expect(line("citations")).toContainText("**citations**");
    await capture("selection");
  });
}

test("edits a tall table cell with composition and writing tools", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await openLive(page);
  const doc = [
    "Before",
    "",
    "| Key | Value |",
    "| --- | --- |",
    ...Array.from({ length: 36 }, (_, i) => `| Row ${i} | Value |`),
    "",
    "After",
  ].join("\n");
  await setSource(page, doc);
  await expectDocuments(page, doc);
  const cell = page.getByLabel("Table cell", { exact: true });
  await livePane(page).getByText("Row 18", { exact: true }).click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await expect
    .poll(() => liveSelection(page))
    .toEqual({
      anchor: doc.indexOf("Row 18"),
      head: doc.indexOf("Row 18") + 6,
    });
  await leftHeader(page)
    .getByRole("button", { name: "Bold", exact: true })
    .click();
  await expect(cell).toHaveText("**Row 18**");
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cell).toHaveText("Row 18");
  await page.keyboard.press("ArrowRight");
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "zhong",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await expect(cell).toContainText("zhong");
  expect(await readSource(page)).toBe(doc);
  await client.send("Input.insertText", { text: "中" });
  await expect(cell).toHaveText("Row 18中");
  await expect.poll(() => readSource(page)).toContain("Row 18中");
  await expect(cell).toBeFocused();
});

test("navigates and aligns Live cells, shares undo with Source and updates Reading", async ({
  page,
}) => {
  await openLive(page);
  const doc =
    "Before\n\n| Name | Score |\n| :--- | ---: |\n| Cat | 12 |\n\nAfter";
  await setSource(page, doc);
  await expectDocuments(page, doc);
  const cell = page.getByLabel("Table cell", { exact: true });
  const pane = livePane(page);
  await pane.getByText("Cat", { exact: true }).click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("猫|🐈");
  await expect(cell).toHaveText("猫\\|🐈");
  const aligned =
    "Before\n\n| Name   | Score |\n| :----- | ----: |\n| 猫\\|🐈 | 12    |\n\nAfter";
  await expectDocuments(page, aligned);
  await expect(
    readingFrame(page).getByRole("cell", { name: "猫|🐈" }),
  ).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(cell).toHaveText("12");
  await page.keyboard.press("Shift+Tab");
  await expect(cell).toHaveText("猫\\|🐈");
  await page.keyboard.press("ArrowUp");
  await expect(cell).toHaveText("Name");
  await page.keyboard.press("Enter");
  await expect(cell).toHaveText("猫\\|🐈");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(cell).toHaveText("");
  await page.keyboard.insertText("Dog");
  await expect(cell).toHaveText("Dog");
  await page.keyboard.press("Enter");
  await expect(pane.getByRole("row")).toHaveCount(4);
  await page.keyboard.press("ArrowDown");
  await expect(cell).toHaveCount(0);
  await expect(liveContent(page)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(cell).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cell).toHaveCount(0);
  const after = (await readSource(page))!;
  expect((await liveSelection(page)).head).toBe(after.indexOf("\n\nAfter") + 1);
  await selectMarkdownView(page, "Source");
  await source(page).focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() => readSource(page))
    .toBe(after.replace(/\n\| +\| +\|\n\nAfter/, "\n\nAfter"));
  await selectMarkdownView(page, "Live");
  await liveContent(page).focus();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expectDocuments(page, after);
});

test("keeps typing in a cell through alignment, escapes and inline formatting", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await openLive(page);
  const doc =
    "Before\n\n| One | Two |\n| --- | --- |\n|    | **bold** |\n\nAfter";
  await setSource(page, doc);
  await expectDocuments(page, doc);
  const pane = livePane(page);
  const cell = page.getByLabel("Table cell", { exact: true });
  await pane.locator("td").first().click();
  await expect(cell).toBeFocused();
  await page.keyboard.type("a b|c");
  await expect(cell).toHaveText("a b\\|c");
  await expect(pane.locator("strong")).toHaveText("bold");
  for (const [tool, text] of [
    ["Italic", "_a b\\|c_"],
    ["Inline code", "`a b\\|c`"],
    ["Link", "[a b\\|c](https://)"],
  ]) {
    await page.keyboard.press("ControlOrMeta+a");
    await leftHeader(page)
      .getByRole("button", { name: tool, exact: true })
      .click();
    await expect(cell).toHaveText(text);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(cell).toHaveText("a b\\|c");
  }
  await page.keyboard.press("Escape");
  await expect(pane.locator("td").first()).toHaveText("a b|c");
});

test("edits a missing trailing cell without rewriting the short row on focus", async ({
  page,
}) => {
  await openLive(page);
  const doc = "Before\n\nKey | Value | Unit\n--- | --- | ---\nSize | 5";
  await setSource(page, doc);
  await expectDocuments(page, doc);
  const pane = livePane(page);
  await pane.locator("td").last().click();
  const cell = page.getByLabel("Table cell", { exact: true });
  await expect(cell).toBeFocused();
  await expect(cell).toHaveText("");
  expect(await readSource(page)).toBe(doc);
  await page.keyboard.type("cm");
  await expect
    .poll(() => readSource(page))
    .toContain("| Size | 5     | cm   |");
  await page.keyboard.press("Escape");
  await expect(liveContent(page)).toBeFocused();
});

const habitatTable = [
  "Before",
  "",
  "| Station | Habitat | Count |",
  "| --- | :---: | ---: |",
  "| North ridge | **Woodland** | 14 |",
  "| East bank | Wetland | 23 |",
  "",
  "After",
].join("\n");

test("Live clears cell text and rectangular selections on the first click elsewhere", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  const cell = page.getByLabel("Table cell", { exact: true });
  const selected = pane.locator(".md-live-selected-cell");
  const wetland = pane.getByText("Wetland", { exact: true });
  const clickBefore = async () => {
    const point = await afterText(
      page,
      pane.getByText("Before", { exact: true }),
      "Bef",
    );
    await page.mouse.click(point.x, point.y);
    await expect
      .poll(() => liveSelection(page))
      .toEqual({ anchor: 3, head: 3 });
    await expect(cell).toHaveCount(0);
    await expect(selected).toHaveCount(0);
    await expect(pane.locator(".md-live-active-cell")).toHaveCount(0);
    expect(await selectionText(page)).toBe("");
  };
  await wetland.click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await expect.poll(() => selectionText(page)).toBe("Wetland");
  await clickBefore();
  await pane.getByText("North ridge", { exact: true }).dragTo(wetland);
  await expect(selected).toHaveCount(4);
  await clickBefore();
  await pane.getByText("North ridge", { exact: true }).dragTo(wetland);
  await expect(selected).toHaveCount(4);
  const box = (await pane.boundingBox())!;
  await page.mouse.click(box.x + 90, box.y + box.height - 40);
  await expect(selected).toHaveCount(0);
  await expect(cell).toHaveCount(0);
  await wetland.click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await readingFrame(page).getByText("After", { exact: true }).click();
  await expect(cell).toHaveCount(0);
  const { anchor, head } = await liveSelection(page);
  expect(anchor).toBe(head);
});

const paintedTableText = (page: Page) =>
  page.evaluate(() =>
    Array.from(CSS.highlights.get("catalex-table-selection") ?? [], (r) =>
      r.toString(),
    ),
  );

test("Live paints table text as the mouse crosses the grid in either direction", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  const point = (word: string, prefix: string) =>
    afterText(page, pane.getByText(word, { exact: true }), prefix);
  const before = await point("Before", "Bef");
  const after = await point("After", "Aft");
  const wet = await point("Wetland", "Wet");
  const north = await point("North ridge", "Nor");
  const move = ({ x, y }: { x: number; y: number }) =>
    page.mouse.move(x, y, { steps: 6 });
  const release = async () => {
    const runs = await paintedTableText(page);
    const top = (await point("After", "Aft")).y;
    await page.mouse.up();
    // Wait through the deferred Markdown reveal and the resulting layout.
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    await expect(pane.getByRole("table")).toBeVisible();
    expect(await paintedTableText(page)).toEqual(runs);
    expect((await point("After", "Aft")).y).toBeCloseTo(top, 0);
  };
  await move(before);
  await page.mouse.down();
  await move(north);
  expect(await paintedTableText(page)).toEqual([
    "Station",
    "Habitat",
    "Count",
    "Nor",
  ]);
  await move(wet);
  const throughWet = [
    "Station",
    "Habitat",
    "Count",
    "North ridge",
    "Woodland",
    "14",
    "East bank",
    "Wet",
  ];
  expect(await paintedTableText(page)).toEqual(throughWet);
  if (step3Shots)
    await pane.screenshot({ path: `${step3Shots}/drag-table.png` });
  await move(after);
  expect(await paintedTableText(page)).toHaveLength(9);
  await release();
  if (step3Shots)
    await pane.screenshot({ path: `${step3Shots}/released-table.png` });
  await page.mouse.click(after.x, after.y);
  await page.mouse.down();
  await move(wet);
  expect(await paintedTableText(page)).toEqual(["land", "23"]);
  await release();
  await page.mouse.click(before.x, before.y);
  await pane.getByText("Wetland", { exact: true }).click();
  const inner = page.getByLabel("Table cell", { exact: true });
  await expect(inner).toBeFocused();
  await move(await afterText(page, inner, "Wet"));
  await page.mouse.down();
  await move(before);
  expect(await paintedTableText(page)).toEqual(throughWet);
  await expect(pane.locator(".md-live-selected-cell")).toHaveCount(0);
  await release();
  await expect
    .poll(() => liveSelection(page))
    .toEqual({ anchor: habitatTable.indexOf("Wetland") + 3, head: 3 });
});

test("Live anchors the selection toolbar to cell text throughout a drag", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  const toolbar = page.locator("[data-selection-toolbar]");
  const cell = page.getByLabel("Table cell", { exact: true });
  const wetland = pane.getByText("Wetland", { exact: true });
  const word = await wordBox(page, wetland, "Wetland");
  const y = word.y + word.height / 2;
  const measure = async () => {
    await expect(toolbar).toBeVisible();
    return (await toolbar.boundingBox())!;
  };
  await page.mouse.move(word.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(word.x + word.width - 1, y, { steps: 8 });
  const during = await measure();
  const original = await toolbar.elementHandle();
  if (step3Shots)
    await pane.screenshot({ path: `${step3Shots}/toolbar-drag.png` });
  await page.mouse.up();
  await expect(cell).toBeFocused();
  const after = await measure();
  if (step3Shots)
    await pane.screenshot({ path: `${step3Shots}/toolbar-release.png` });
  const text = await wordBox(page, cell, "Wetland");
  expect(
    await toolbar.evaluate((el, previous) => el === previous, original),
  ).toBe(true);
  expect(Math.abs(after.y - text.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(during.y - word.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(after.y - during.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(after.x - during.x)).toBeLessThanOrEqual(2);

  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  expect(Math.abs((await measure()).y - text.y)).toBeLessThanOrEqual(2);
  await page.keyboard.press("Shift+ArrowUp");
  await expect(pane.locator(".md-live-selected-cell")).toHaveCount(2);
  await expect(toolbar).toHaveCount(0);

  const afterLine = pane.getByText("After", { exact: true });
  const normal = await wordBox(page, afterLine, "After");
  await afterLine.dblclick();
  expect(Math.abs((await measure()).y - normal.y)).toBeLessThanOrEqual(2);
  await afterLine.click();
  await wetland.dblclick();
  await expect(cell).toBeFocused();
  expect(Math.abs((await measure()).y - text.y)).toBeLessThanOrEqual(2);

  await afterLine.click();
  await expect(cell).toHaveCount(0);
  await page.mouse.move(
    normal.x + normal.width / 2,
    normal.y + normal.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(word.x + word.width / 2, y, { steps: 8 });
  expect(Math.abs((await measure()).y - word.y)).toBeLessThanOrEqual(2);
  await page.mouse.up();
  await expect(cell).toHaveCount(0);
  expect(Math.abs((await measure()).y - word.y)).toBeLessThanOrEqual(2);
});

test("Live keeps the selection toolbar through cell focus and re-entry", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  const toolbar = page.locator("[data-selection-toolbar]");
  const cell = page.getByLabel("Table cell", { exact: true });
  const wetland = pane.getByText("Wetland", { exact: true });
  const normal = pane.getByText("After", { exact: true });
  const drag = async (target: Locator, word: string, steps: number) => {
    const box = await wordBox(page, target, word);
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, y, { steps });
    await page.mouse.up();
    await expect(cell).toBeFocused();
    await expect.poll(() => selectionText(page)).toBe(word);
    await expect(toolbar).toBeVisible();
  };
  await drag(wetland, "Wetland", 1);
  await page.keyboard.press("Escape");
  await expect(toolbar).toHaveCount(0);
  await normal.click();
  await pane.getByText("North ridge", { exact: true }).click();
  await expect(cell).toBeFocused();
  await drag(cell, "North", 6);
  await drag(wetland, "Wetland", 1);
  await normal.click();
  await wetland.click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole("button", { name: "Highlight", exact: true }).click();
  await normal.click();
  const mark = pane.locator("table .cm-inlineCommentMark");
  await expect(mark).toHaveText("Wetland");
  await drag(mark, "Wetland", 8);
  await expect(
    page.locator("[data-selection-toolbar]:not([data-comment-toolbar])"),
  ).toBeVisible();
});

test("Live keeps the grid for extended selections and copies and cuts Markdown", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  const before = await afterText(
    page,
    pane.getByText("Before", { exact: true }),
    "Bef",
  );
  await page.mouse.click(before.x, before.y);
  await pane
    .getByText("Wetland", { exact: true })
    .click({ modifiers: ["Shift"] });
  await expect.poll(() => paintedTableText(page)).toContain("Woodland");
  await page.keyboard.press("ControlOrMeta+c");
  const { anchor, head } = await liveSelection(page);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    habitatTable.slice(anchor, head),
  );
  await page.mouse.click(before.x, before.y);
  await page.keyboard.press("ControlOrMeta+a");
  await expect(pane.getByRole("table")).toBeVisible();
  expect(await paintedTableText(page)).toHaveLength(9);
  await page.keyboard.press("ControlOrMeta+x");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    habitatTable,
  );
  await expect.poll(() => readSource(page)).toBe("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(pane.getByRole("table")).toBeVisible();
  await expect.poll(() => readSource(page)).toBe(habitatTable);
});

test("Shift+Left and Right select text until the head reaches a cell edge", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  const selected = pane.locator(".md-live-selected-cell");
  await pane.getByText("North ridge", { exact: true }).click();
  await page.keyboard.press("ControlOrMeta+Home");
  const start = habitatTable.indexOf("North ridge");
  for (let i = 1; i <= "North ridge".length; i++) {
    await page.keyboard.press("Shift+ArrowRight");
    expect(await liveSelection(page)).toEqual({
      anchor: start,
      head: start + i,
    });
  }
  await page.keyboard.press("Shift+ArrowRight");
  await expect(selected).toHaveText(["North ridge", "Woodland"]);
  await page.keyboard.press("Shift+ArrowRight");
  await expect(selected).toHaveText(["North ridge", "Woodland", "14"]);
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(selected).toHaveText(["North ridge", "Woodland"]);
  await page.keyboard.press("Escape");
  await page
    .getByLabel("Table cell", { exact: true })
    .press("ControlOrMeta+End");
  const end = habitatTable.indexOf("**Woodland**") + "**Woodland**".length;
  for (let i = 1; i <= "**Woodland**".length; i++) {
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await liveSelection(page)).toEqual({ anchor: end, head: end - i });
  }
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(selected).toHaveText(["North ridge", "Woodland"]);
});

for (const down of [true, false]) {
  const arrow = down ? "Shift+ArrowDown" : "Shift+ArrowUp";
  test(`${arrow} selects a wrapped line before starting a cell block`, async ({
    page,
  }) => {
    await openLive(page);
    await setSource(page, habitatTable);
    const pane = livePane(page);
    await pane.getByText("Woodland", { exact: true }).click();
    await page.keyboard.press(
      down ? "ControlOrMeta+Home" : "ControlOrMeta+End",
    );
    const start = habitatTable.indexOf("**Woodland**");
    const end = start + "**Woodland**".length;
    await page.keyboard.press(arrow);
    const range = await liveSelection(page);
    expect(range.anchor).toBe(down ? start : end);
    expect(range.head).toBeGreaterThanOrEqual(start);
    expect(range.head).toBeLessThanOrEqual(end);
    expect(range.head).not.toBe(range.anchor);
    await page.keyboard.press(arrow);
    await expect(pane.locator(".md-live-selected-cell")).toHaveText(
      down ? ["Woodland", "Wetland"] : ["Habitat", "Woodland"],
    );
  });
}

test("moves through a wrapped cell before crossing rows and table edges", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  await expectDocuments(page, habitatTable);
  const pane = livePane(page);
  const cell = page.getByLabel("Table cell", { exact: true });
  await pane.getByText("Woodland", { exact: true }).click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Home");
  const start = habitatTable.indexOf("**Woodland**");
  expect((await liveSelection(page)).head).toBe(start);
  await page.keyboard.press("ArrowDown");
  await expect(cell).toHaveText("**Woodland**");
  expect((await liveSelection(page)).head).toBeGreaterThan(start);
  await page.keyboard.press("ArrowUp");
  await expect(cell).toHaveText("**Woodland**");
  await page.keyboard.press("ArrowUp");
  await expect(cell).toHaveText("Habitat");
  await page.keyboard.press("ArrowUp");
  await expect(cell).toHaveCount(0);
  expect((await liveSelection(page)).head).toBe("Before\n".length);
  await pane.getByText("Woodland", { exact: true }).click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(cell).toHaveText("Wetland");
  await page.keyboard.press("ArrowDown");
  await expect(cell).toHaveCount(0);
  expect((await liveSelection(page)).head).toBe(
    habitatTable.indexOf("\n\nAfter") + 1,
  );
});

test("groups cell word deletion and typing in undo history like the editor", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  await expectDocuments(page, habitatTable);
  const cell = page.getByLabel("Table cell", { exact: true });
  await livePane(page).getByText("Wetland", { exact: true }).click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("Home");
  expect((await liveSelection(page)).head).toBe(
    habitatTable.indexOf("Wetland"),
  );
  await page.keyboard.press("End");
  expect((await liveSelection(page)).head).toBe(
    habitatTable.indexOf("Wetland") + 7,
  );
  await page.keyboard.press(
    process.platform === "darwin" ? "Alt+Backspace" : "Control+Backspace",
  );
  await page.keyboard.type("Fen");
  await expect(cell).toHaveText("Fen");
  // CodeMirror joins an adjacent word deletion and typing into one step.
  await page.keyboard.press("ControlOrMeta+z");
  await expectDocuments(page, habitatTable);
});

const tableItem = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const alignmentItem = (page: Page, name: string) =>
  page.getByRole("menuitemcheckbox", { name, exact: true });
const tableEvidence = process.env.CATALEX_TABLE_MENU_SCREENSHOTS;
for (const theme of ["light", "dark"]) {
  test(`Live table menu reveals the clicked source and returns in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 850 });
    await openLive(page);
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await setSource(page, habitatTable);
    await expectDocuments(page, habitatTable);
    const pane = livePane(page);
    const table = pane.getByRole("table");
    const before = pane.getByText("Before", { exact: true });
    const y = (await before.boundingBox())!.y;
    await table.getByText("Wetland").click({ button: "right" });
    const items = page.getByRole("menuitem");
    await expect(items).toHaveText([
      "Insert row above",
      "Insert row below",
      "Delete row",
      "Insert column left",
      "Insert column right",
      "Delete column",
      "Align column",
      "Show table source",
      "Delete table",
    ]);
    await expect(items.locator("svg:first-child")).toHaveCount(9);
    await expect(
      tableItem(page, "Show table source").locator("svg.lucide-code-xml"),
    ).toBeVisible();
    await tableItem(page, "Align column").hover();
    const choices = page
      .locator('[data-slot="context-menu-sub-content"]')
      .getByRole("menuitemcheckbox");
    await expect(choices).toHaveText(["Left", "Center", "Right", "Default"]);
    await expect(choices.locator(":scope > svg")).toHaveCount(4);
    await expect(alignmentItem(page, "Center")).toBeChecked();
    if (tableEvidence)
      await page.screenshot({
        path: `${tableEvidence}/table-menu3-${theme}.png`,
        animations: "disabled",
      });
    await tableItem(page, "Show table source").click();
    await expect(table).toHaveCount(0);
    await expect(liveContent(page)).toBeFocused();
    expect((await liveSelection(page)).head).toBe(
      habitatTable.indexOf("Wetland"),
    );
    await expect(
      pane.locator(".cm-line").filter({ hasText: "Wetland" }),
    ).toBeInViewport();
    expect(Math.abs((await before.boundingBox())!.y - y)).toBeLessThan(2);
    if (tableEvidence)
      await page.screenshot({
        path: `${tableEvidence}/table-source-${theme}.png`,
        animations: "disabled",
      });
    await page.keyboard.type("New ");
    await expectDocuments(page, habitatTable.replace("Wetland", "New Wetland"));
    await before.click();
    await expect(table.getByText("New Wetland")).toBeVisible();
    await table.getByText("Station").click({ button: "right" });
    for (const label of ["Delete row", "Insert row above"])
      await expect(tableItem(page, label)).toBeDisabled();
    await tableItem(page, "Show table source").click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    await page.keyboard.insertText("broken");
    await before.click();
    await expect(table).toHaveCount(0);
    await expect(pane.getByText(/broken.*---/)).toBeVisible();
  });
}

test("Live table menu edits the clicked cell with shared undo and clipboard actions", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openLive(page);
  await setSource(page, habitatTable);
  await expectDocuments(page, habitatTable);
  const pane = livePane(page);
  const cell = page.getByLabel("Table cell", { exact: true });
  const wetland = pane.getByText("Wetland", { exact: true }).first();
  await wetland.click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await cell.click({ button: "right" });
  await expect(page.getByRole("menuitem").allTextContents()).resolves.toEqual(
    expect.arrayContaining(["Copy", "Cut", "Paste"]),
  );
  await tableItem(page, "Copy").click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("Wetland");
  await cell.click({ button: "right" });
  await page.keyboard.press("Escape");
  await expect(cell).toBeFocused();
  await cell.click({ button: "right" });
  await tableItem(page, "Insert row above").click();
  await expect(cell).toBeFocused();
  await expect(cell).toHaveText("");
  await page.keyboard.type("Fen");
  await expect(cell).toHaveText("Fen");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cell).toHaveText("");
  await selectMarkdownView(page, "Source");
  await source(page).locator(".cm-line").first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => readSource(page)).toBe(habitatTable);
  await selectMarkdownView(page, "Live");
  await wetland.click({ button: "right" });
  await tableItem(page, "Align column").hover();
  await alignmentItem(page, "Right").click();
  await expect(cell).toBeFocused();
  await expect(cell).toHaveText("Wetland");
  await expect.poll(() => readSource(page)).toMatch(/\n\| -+ \| -+: \|/);
  await cell.click({ button: "right" });
  await tableItem(page, "Delete table").click();
  await expectDocuments(page, "Before\n\n\nAfter");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(pane.locator("table")).toBeVisible();
});

test("Live table checks the current alignment and skips redundant edits", async ({
  page,
}) => {
  await openLive(page);
  const doc = "Before\n\n| A | B |\n| ---: | :-----: |\n| x | y |\n\nAfter";
  await setSource(page, doc);
  await expectDocuments(page, doc);
  await livePane(page).getByRole("cell", { name: "y" }).click();
  const cell = page.getByLabel("Table cell", { exact: true });
  for (const [current, next, rule] of [
    ["Center", "Center", ":-----:"],
    ["Center", "Left", ":---"],
    ["Left", "Default", "---"],
    ["Default", "Right", "---:"],
    ["Right", "Right", "---:"],
  ]) {
    await cell.click({ button: "right" });
    await tableItem(page, "Align column").hover();
    await expect(alignmentItem(page, current)).toBeChecked();
    await expect(
      alignmentItem(page, current).locator("svg.lucide-check"),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitemcheckbox", { checked: true }),
    ).toHaveCount(1);
    await alignmentItem(page, next).click();
    await expect(cell).toBeFocused();
    await expect.poll(() => readSource(page)).toContain(`| ---: | ${rule} |`);
    if (next === "Center") await expectDocuments(page, doc);
  }
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => readSource(page)).toContain("| ---: | --- |");
});

test("Live table alignment supports keyboard navigation and restores cell focus", async ({
  page,
}) => {
  await openLive(page);
  await setSource(page, habitatTable);
  await expectDocuments(page, habitatTable);
  await livePane(page).getByText("Wetland", { exact: true }).first().click();
  const cell = page.getByLabel("Table cell", { exact: true });
  const align = tableItem(page, "Align column");
  for (const key of ["Escape", "Enter"]) {
    await cell.click({ button: "right" });
    await page.keyboard.press("End");
    await expect(tableItem(page, "Delete table")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(tableItem(page, "Show table source")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(align).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(alignmentItem(page, "Left")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(align).toBeFocused();
    await expect(align).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(alignmentItem(page, "Left")).toBeFocused();
    await page.keyboard.press(key);
    await expect(cell).toBeFocused();
    await expect
      .poll(() => readSource(page))
      .toMatch(key === "Escape" ? /\| :---: \|/ : /\| :-+ \|/);
  }
});

test("Live table menu keeps a tall table source caret visible", async ({
  page,
}) => {
  await openLive(page);
  const doc = [
    "Before",
    "",
    "| Key | Value |",
    "| --- | --- |",
    ...Array.from({ length: 75 }, (_, i) => `| Row ${i} | Value |`),
    "",
    "After",
  ].join("\n");
  await setSource(page, doc);
  await expectDocuments(page, doc);
  const pane = livePane(page);
  await pane.getByText("Row 59", { exact: true }).click({ button: "right" });
  await tableItem(page, "Show table source").click();
  await expect(liveContent(page)).toBeFocused();
  await expect(
    pane.locator(".cm-line").filter({ hasText: "Row 59" }),
  ).toBeInViewport({ ratio: 1 });
  expect((await liveSelection(page)).head).toBe(doc.indexOf("Row 59"));
  await page.keyboard.press("ControlOrMeta+End");
  await expect(pane.getByRole("table")).toBeVisible();
});

test("Live table menu targets the active editor and respects a single column", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await openLive(page);
  const doc =
    "| Key |\n| --- |\n| First |\n\nBetween\n\n| Key |\n| --- |\n| Second |\n\nAfter";
  await setSource(page, doc);
  await expectDocuments(page, doc);
  const pane = livePane(page);
  const cell = page.getByLabel("Table cell", { exact: true });
  await pane.getByText("Second", { exact: true }).click();
  await expect(cell).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await cell.click({ button: "right" });
  await expect(tableItem(page, "Delete column")).toBeDisabled();
  await expect(tableItem(page, "Copy")).toHaveCount(0);
  await tableItem(page, "Show table source").click();
  await expect(liveContent(page)).toBeFocused();
  expect((await liveSelection(page)).head).toBe(doc.indexOf("Second") + 1);
  await expect(pane.getByRole("table")).toHaveCount(1);
  await expect(pane.getByRole("cell", { name: "First" })).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(pane.getByRole("table")).toHaveCount(2);
  await selectMarkdownView(page, "Source");
  await sourceLine(page, "Second").click({ button: "right" });
  await expect(tableItem(page, "Undo")).toBeVisible();
  await expect(tableItem(page, "Delete table")).toHaveCount(0);
});

const step3Shots = process.env.CATALEX_STEP3_SHOTS;
for (const theme of ["light", "dark"]) {
  test(`Live annotates cell selections in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 880 });
    await openLive(page);
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    const doc = `# Spring survey\n\n${habitatTable.replace("North ridge", "Meadow")}`;
    await setSource(page, doc);
    const pane = livePane(page);
    const table = pane.locator("table");
    const cell = page.getByLabel("Table cell", { exact: true });
    const menu = page.locator("[data-selection-toolbar]");
    await table.getByText("Wetland", { exact: true }).click();
    await expect(cell).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await menu.getByRole("button", { name: "Comment", exact: true }).click();
    await pane.locator("textarea").fill("Confirm the habitat classification.");
    await pane
      .getByRole("button", { name: "Save comment", exact: true })
      .click();
    await pane.getByText("Before", { exact: true }).click();
    await expect(table.locator(".cm-inlineCommentMark")).toHaveText("Wetland");
    const card = pane.locator(".cm-inlineCommentCard");
    await expect(card).toBeVisible();
    const box = (await table.boundingBox())!;
    expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(
      box.y + box.height - 1,
    );
    await table.getByText("Meadow", { exact: true }).click();
    await expect(cell).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await menu.getByRole("button", { name: "Highlight", exact: true }).click();
    await pane.getByText("Before", { exact: true }).click();
    await expect(table.locator(".cm-inlineCommentMark")).toHaveText([
      "Meadow",
      "Wetland",
    ]);
    await expect(table.locator(".cm-inlineCommentSuperscript")).toHaveCount(2);
    if (step3Shots)
      await pane.screenshot({
        path: `${step3Shots}/annotations-${theme}.png`,
        animations: "disabled",
      });
    await table.locator(".cm-inlineCommentMark").last().click();
    await expect(
      page.locator("[data-comment-toolbar][data-selection-toolbar]"),
    ).toBeVisible();
    await expect(cell.locator(".cm-inlineCommentMark")).toHaveText("Wetland");
    await page.keyboard.press("ControlOrMeta+a");
    await expect(
      page.locator("[data-selection-toolbar]:not([data-comment-toolbar])"),
    ).toBeVisible();
    const mark = (await cell.locator(".cm-inlineCommentMark").boundingBox())!;
    const badge = (await cell
      .locator(".cm-inlineCommentSuperscript")
      .boundingBox())!;
    expect(badge.x).toBeGreaterThanOrEqual(mark.x + mark.width);
    expect(badge.y).toBeLessThan(mark.y + mark.height);
    expect((await table.boundingBox())!.height).toBe(box.height);
    if (step3Shots)
      await pane.screenshot({
        path: `${step3Shots}/active-badge-${theme}.png`,
        animations: "disabled",
      });
    await pane.getByText("Before", { exact: true }).click();
    await table.locator(".cm-inlineCommentMark").first().click();
    await expect(
      page.locator("[data-comment-toolbar][data-selection-toolbar]"),
    ).toBeVisible();
    expect(await readSource(page)).toBe(doc);
  });
}

test("Live splits a source comment across formatted cells with one badge and card", async ({
  page,
}) => {
  await page.goto(url);
  await expect(previewHeading(page)).toBeVisible();
  await setSource(page, habitatTable);
  const line = sourceLine(page, "North ridge");
  const start = await wordBox(page, line, "ridge");
  const end = await wordBox(page, line, "Wood");
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await page
    .locator("[data-selection-toolbar]")
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  await source(page).locator("textarea").fill("Compare the two cells.");
  await source(page)
    .getByRole("button", { name: "Save comment", exact: true })
    .click();
  await sourceLine(page, "Before").click();
  await page.keyboard.press("ArrowLeft");
  await selectMarkdownView(page, "Live");
  const pane = livePane(page);
  await expect(liveContent(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pane.locator("table .cm-inlineCommentMark")).toHaveText([
    "ridge",
    "Wood",
  ]);
  await expect(pane.locator(".cm-inlineCommentSuperscript")).toHaveCount(1);
  await expect(pane.locator(".cm-inlineCommentCard")).toHaveCount(1);
  await pane.getByRole("button", { name: "Edit comment", exact: true }).click();
  await pane.locator("textarea").fill("Updated note");
  await pane.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(pane.locator(".cm-inlineCommentCard")).toContainText(
    "Updated note",
  );
});

for (const theme of ["light", "dark"]) {
  test(`Live copies and clears rectangular cells in ${theme}`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1500, height: 880 });
    await openLive(page);
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await setSource(page, habitatTable);
    const pane = livePane(page);
    const selected = pane.locator(".md-live-selected-cell");
    const cell = page.getByLabel("Table cell", { exact: true });
    await pane.getByText("Wetland", { exact: true }).click();
    await expect(cell).toBeFocused();
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(selected).toHaveText(["Woodland", "14", "Wetland", "23"]);
    await expect(cell).toHaveCount(0);
    if (step3Shots)
      await pane.screenshot({
        path: `${step3Shots}/block-${theme}.png`,
        animations: "disabled",
      });
    const formats = await liveContent(page).evaluate((el) => {
      const clipboardData = new DataTransfer();
      el.dispatchEvent(
        new ClipboardEvent("copy", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
      return [
        clipboardData.getData("text/plain"),
        clipboardData.getData("text/markdown"),
      ];
    });
    expect(formats).toEqual([
      "**Woodland**\t14\nWetland\t23",
      "| **Woodland** | 14 |\n| :---: | ---: |\n| Wetland | 23 |",
    ]);
    await page.keyboard.press("ControlOrMeta+c");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      formats[0],
    );
    await page.keyboard.press("ControlOrMeta+x");
    await expect.poll(() => readSource(page)).not.toContain("Wetland");
    expect(await readSource(page)).toContain("East bank");
    await page.keyboard.press("ControlOrMeta+z");
    await expectDocuments(page, habitatTable);
    await pane.getByText("Before", { exact: true }).click();
    await pane
      .getByText("North ridge", { exact: true })
      .dragTo(pane.getByText("Wetland", { exact: true }));
    await expect(selected).toHaveCount(4);
    await page.keyboard.press("Escape");
    await expect(cell).toBeFocused();
    await expect(cell).toHaveText("Wetland");
    await cell.dragTo(pane.getByText("14", { exact: true }));
    await expect(selected).toHaveCount(4);
    await page.keyboard.press("Escape");
    await expect(cell).toHaveText("14");
    await pane
      .getByText("Wetland", { exact: true })
      .click({ modifiers: ["Shift"] });
    await expect(selected).toHaveCount(4);
    await page.keyboard.press("Delete");
    await expect.poll(() => readSource(page)).not.toContain("Woodland");
    await page.keyboard.press("ControlOrMeta+z");
    await expectDocuments(page, habitatTable);
  });
}

test("Live pastes spreadsheet rows from an active cell with one shared undo", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openLive(page);
  await setSource(page, habitatTable);
  const pane = livePane(page);
  await pane.getByText("23", { exact: true }).click();
  const cell = page.getByLabel("Table cell", { exact: true });
  await expect(cell).toBeFocused();
  await page.evaluate(() => navigator.clipboard.writeText("42\tA|B\n35\tRain"));
  await page.keyboard.press("ControlOrMeta+v");
  await expect(pane.locator("tr")).toHaveCount(4);
  await expect(pane.locator("th")).toHaveCount(4);
  await expect(pane.locator("tr").last().locator("td")).toHaveText([
    "",
    "",
    "35",
    "Rain",
  ]);
  expect(await readSource(page)).toContain("A\\|B");
  await selectMarkdownView(page, "Source");
  await sourceLine(page, "Rain").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => readSource(page)).toBe(habitatTable);
});
