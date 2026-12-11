import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";

const url = "/?debug=markdown-preview";
const screenshotDirectory = process.env.CATALEX_MARKDOWN_SCREENSHOTS;
const bottomRoomEvidence = process.env.CATALEX_MARKDOWN_BOTTOM_ROOM_SCREENSHOTS;
const modeSwitchEvidence = process.env.CATALEX_MARKDOWN_MODE_SCREENSHOTS;
const mathSurfaceEvidence =
  process.env.CATALEX_MARKDOWN_MATH_SURFACE_SCREENSHOTS;
const readOnly = (page: Page) =>
  page.getByRole("button", { name: "Read-only", exact: true });
const editable = (page: Page) =>
  page.getByRole("button", { name: "Editable", exact: true });
const previewFrame = (page: Page) =>
  page.frameLocator('iframe[title$=" preview"]');
const livePane = (page: Page) =>
  previewFrame(page).getByTestId("markdown-live-editor");
const liveContent = (page: Page) =>
  previewFrame(page).getByRole("textbox", { name: "Live Markdown editor" });
const mathPreview = (page: Page) =>
  previewFrame(page).getByTestId("markdown-math-preview");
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

async function unlock(page: Page) {
  await page.goto(url);
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await editable(page).click();
  await expect(liveContent(page)).toBeVisible();
}

test("defaults to the existing locked preview and persists the view choice", async ({
  page,
}) => {
  await page.goto(url);
  await expect(readOnly(page)).toHaveAttribute("aria-pressed", "true");
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  const preview = page.frameLocator('iframe[title="README.md preview"]');
  await expect(preview.locator("strong")).toHaveText(
    "GitHub-flavored Markdown",
  );
  await expect(preview.locator("table")).toBeVisible();

  await editable(page).click();
  await expect(editable(page)).toHaveAttribute("aria-pressed", "true");
  await expect(liveContent(page)).toBeVisible();
  await expect(page.getByTestId("sync-navigation-control")).toHaveCount(0);
  await expect(page.locator('iframe[title="README.md preview"]')).toHaveCount(
    1,
  );
  await expect(previewHeading(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Export Markdown as PDF" }),
  ).toBeEnabled();
  await page.reload();
  await expect(liveContent(page)).toBeVisible();

  await readOnly(page).click();
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await expect(
    page.getByRole("button", { name: "Export Markdown as PDF" }),
  ).toBeEnabled();
});

test("keeps the preview mode switch next to the rightmost panel actions on normal and narrow panes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=markdown-workspace");
  await expect(previewHeading(page)).toHaveText("Markdown Preview");

  const header = page.getByTestId("markdown-preview-toolbar");
  const group = header.getByRole("group", { name: "Markdown preview mode" });
  const panelActions = header.getByRole("button", {
    name: "More Preview view actions",
    exact: true,
  });
  const themeButton = header.getByRole("button", {
    name: "Markdown preview settings",
  });
  const exportButton = header.getByRole("button", {
    name: "Export Markdown as PDF",
  });
  const dragRegion = header.locator("[data-window-drag-region]");
  const separator = header.locator("[data-panel-control-separator]");
  await expect(dragRegion).toHaveCSS("-webkit-app-region", "drag");
  await expect(group).toHaveCSS("-webkit-app-region", "no-drag");
  await expect(separator).toBeVisible();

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
      ["normal", 1440],
      ["narrow", 820],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      const labels = size === "normal" ? ["Read-only", "Editable"] : [];
      await expect(group.locator("button > span")).toHaveText(labels);
      const before = await Promise.all([
        group.boundingBox(),
        panelActions.boundingBox(),
      ]);
      for (const [mode, button, content] of [
        ["read-only", readOnly(page), previewHeading(page)],
        ["editable", editable(page), liveContent(page)],
      ] as const) {
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await expect(group.locator("button > span")).toHaveText(labels);
        await expect(content).toBeVisible();
        await expect(exportButton).toBeEnabled();
        const [
          headerBox,
          themeBox,
          exportBox,
          groupBox,
          separatorBox,
          actionsBox,
        ] = await Promise.all([
          header.boundingBox(),
          themeButton.boundingBox(),
          exportButton.boundingBox(),
          group.boundingBox(),
          separator.boundingBox(),
          panelActions.boundingBox(),
        ]);
        if (
          !headerBox ||
          !themeBox ||
          !exportBox ||
          !groupBox ||
          !separatorBox ||
          !actionsBox
        ) {
          throw new Error("Preview header and its controls must be visible");
        }
        const rightInset =
          headerBox.x + headerBox.width - actionsBox.x - actionsBox.width;
        expect([groupBox, actionsBox]).toEqual(before);
        expect(rightInset).toBeCloseTo(themeBox.x - headerBox.x, 0);
        expect(separatorBox.x - groupBox.x - groupBox.width).toBeCloseTo(8, 0);
        expect(actionsBox.x - separatorBox.x - separatorBox.width).toBeCloseTo(
          8,
          0,
        );
        expect(themeBox.x + themeBox.width).toBeLessThanOrEqual(exportBox.x);
        expect(exportBox.x + exportBox.width).toBeLessThanOrEqual(groupBox.x);
        if (modeSwitchEvidence) {
          await page.mouse.move(0, 0);
          await header.screenshot({
            path: `${modeSwitchEvidence}/${size}-${theme}-${mode}.png`,
            animations: "disabled",
          });
        }
      }
    }
  }
  await readOnly(page).click();
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
});

test("shows both preview mode labels together with a stable resize threshold", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=markdown-workspace");
  const header = page.getByTestId("markdown-preview-toolbar");
  const mode = header.getByRole("group", { name: "Markdown preview mode" });
  const labels = mode.locator("button > span");
  await expect(labels).toHaveText(["Read-only", "Editable"]);

  const resizeHeader = (width: number) =>
    header.evaluate(async (element, width) => {
      element.style.width = `${width}px`;
      // Wait for the header's ResizeObserver and its scheduled fit measurement.
      for (let frame = 0; frame < 3; frame++) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
      }
    }, width);
  const startingWidth = await header.evaluate((element) => element.clientWidth);
  let collapseWidth = startingWidth;
  while (collapseWidth > 360 && (await labels.count()) === 2) {
    collapseWidth -= 4;
    await resizeHeader(collapseWidth);
  }
  expect(collapseWidth).toBeGreaterThan(360);
  await expect(labels).toHaveCount(0);
  const themeText = header
    .getByRole("button", { name: "Markdown preview settings" })
    .locator("span.truncate");
  await expect
    .poll(() =>
      themeText.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    )
    .toBe(0);

  // This width fits when shrinking, but must stay compact when growing.
  await resizeHeader(collapseWidth + 4);
  await expect(labels).toHaveCount(0);
  await editable(page).click();
  await expect(liveContent(page)).toBeVisible();
  await expect(labels).toHaveCount(0);
  await resizeHeader(collapseWidth + 20);
  await expect(labels).toHaveText(["Read-only", "Editable"]);
  await resizeHeader(collapseWidth + 4);
  await expect(labels).toHaveText(["Read-only", "Editable"]);
  await readOnly(page).click();
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await expect(labels).toHaveText(["Read-only", "Editable"]);
});

test("edits both ways and undoes and redoes across panes", async ({ page }) => {
  await unlock(page);
  const heading = livePane(page).locator(".md-live-h1");
  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Right");
  await expect(sourceLine(page, "# Markdown Preview Right")).toBeVisible();

  await sourceLine(page, "# Markdown Preview Right").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Left");
  await expect(heading).toHaveText("Markdown Preview Right Left");

  await heading.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(sourceLine(page, "# Markdown Preview Right")).toHaveText(
    "# Markdown Preview Right",
  );
  await sourceLine(page, "# Markdown Preview Right").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(heading).toHaveText("Markdown Preview");

  await heading.click();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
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
    "Second Level Heading Words",
  );
  await expect(pane.locator("table")).toHaveCount(1);
  await expect(pane.locator("table")).toContainText("Col");
  await expect(pane.locator("table")).not.toContainText("Feature");
  await expect(liveContent(page).locator(".katex, mjx-container")).toHaveCount(
    11,
  );
  await expect(
    pane.locator(".cm-line", { hasText: "Tail paragraph with" }),
  ).toBeVisible();
}

async function appendToReplacement(page: Page, content: Locator) {
  await content.locator(".cm-line", { hasText: "Last line." }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Added.");
}

for (const mode of [
  "unlocked",
  "formula source open",
  "pointer down",
  "locked",
] as const) {
  test(`replaces the full document and keeps the next edit exact with the pane ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const unlocked = mode !== "locked";
    if (unlocked) await unlock(page);
    else {
      await page.goto(url);
      await expect(readOnly(page)).toHaveAttribute("aria-pressed", "true");
    }
    const display = livePane(page).locator(
      '[data-markdown-widget="display-math"]',
    );
    if (mode === "formula source open") {
      await display.locator(".katex, mjx-container").click();
      await expect(display).toHaveCount(0);
      await expect(mathPreview(page)).toBeVisible();
      await expect(
        livePane(page).locator(".cm-line", { hasText: "\\int_0^1" }),
      ).toBeVisible();
    } else if (mode === "pointer down") {
      const formula = display.locator(".katex, mjx-container");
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
      await firstFormula.locator(".katex, mjx-container").click();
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
  await page.setViewportSize({ width: 1440, height: 1000 });
  await unlock(page);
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
  await unlock(page);
  const pane = livePane(page);
  const heading = pane.locator(".md-live-h1");
  const bold = pane.locator(".md-live-strong");
  const paragraph = pane
    .locator(".cm-line")
    .filter({ hasText: "GitHub-flavored Markdown" });
  await expect(heading).toHaveText("Markdown Preview");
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
  await unlock(page);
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
  await unlock(page);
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

test("falls back to the locked preview during review and restores live mode", async ({
  page,
}) => {
  await unlock(page);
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
  await expect(readOnly(page)).toBeDisabled();
  await expect(readOnly(page)).toHaveAttribute("aria-pressed", "true");
  await expect(editable(page)).toBeDisabled();

  await page.evaluate(async () => {
    const module = "/src/renderer/stores/proposed-changes-store.ts";
    const { useProposedChangesStore } = await import(module);
    useProposedChangesStore.setState({ changes: [] });
  });
  await expect(liveContent(page)).toBeVisible();
  await expect(editable(page)).toHaveAttribute("aria-pressed", "true");
});

test("toggles task boxes and opens a local link with Cmd-click", async ({
  page,
}) => {
  await unlock(page);
  const pane = livePane(page);
  const checkboxes = pane.getByRole("checkbox", { name: "Markdown task" });
  await expect(checkboxes).toHaveCount(2);
  await expect(checkboxes.nth(1)).not.toBeChecked();
  await checkboxes.nth(1).click();
  await expect(checkboxes.nth(1)).toBeChecked();
  await expect(
    sourceLine(page, "- [x] Typora theme compatibility"),
  ).toBeVisible();
  const link = pane.locator(".md-live-link").getByText("a local link");
  await link.click();
  await expect(
    pane.locator(".cm-line").filter({ hasText: "(notes.md)" }),
  ).toBeVisible();
  await link.click({ modifiers: ["Meta"] });
  await expect(livePane(page).locator(".md-live-h1")).toHaveText("Linked note");
});

test("renders the live editing surface in light and dark with markers hidden and revealed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await unlock(page);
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
    await expect(previewFrame(page).locator("body")).toHaveAttribute(
      "data-color-scheme",
      theme,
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

function styleSnapshot(locator: Locator, names: string[]) {
  return locator.evaluate((element, names) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(
      names.map((name) => [name, style.getPropertyValue(name)]),
    );
  }, names);
}

const headingStyle = [
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "color",
  "border-bottom-width",
  "border-bottom-color",
];
const pageStyle = ["width", "padding-top", "padding-left", "padding-bottom"];

test("matches the locked theme and changes themes live in the same preview frame", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1040 });
  await page.goto(url);
  await expect(previewHeading(page)).toHaveText("Markdown Preview");
  await loadParityFixture(page);

  await expect(page.getByTestId("markdown-word-count")).toHaveText("63 words");
  const frame = previewFrame(page);
  const header = frame.locator("h1");
  const liveHeading = livePane(page).locator(".md-live-h1");
  const picture = frame.getByRole("img", { name: "Catalex mark" });
  const themeStyles: Record<string, Record<string, string>> = {};
  for (const [key, theme] of [
    ["github-light", "GitHub Light"],
    ["github-dark", "GitHub Dark"],
    ["typora", "themes/academic.css"],
  ]) {
    await pickPreviewOption(page, theme);
    await expect(header).toHaveText("The live preview");
    if (key === "typora")
      await expect(header).toHaveCSS("color", "rgb(126, 58, 47)");
    await expect(picture).toBeVisible();
    await expect
      .poll(() =>
        picture.evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(frame.locator("pre .hljs-keyword")).toHaveText("const");
    await expect(frame.locator("table").first()).toBeVisible();
    const expected = (themeStyles[theme] = await styleSnapshot(
      header,
      headingStyle,
    ));
    const expectedPage = await styleSnapshot(
      frame.locator("#write"),
      pageStyle,
    );
    const expectedBackground = await styleSnapshot(frame.locator("body"), [
      "background-color",
    ]);
    const expectedLink = await styleSnapshot(
      frame.getByRole("link", { name: "a link", exact: true }),
      ["color", "text-decoration-line"],
    );
    const expectedCode = await styleSnapshot(frame.locator("pre"), [
      "background-color",
    ]);
    if (screenshotDirectory)
      await page.screenshot({
        path: `${screenshotDirectory}/parity-${key}-locked.png`,
        animations: "disabled",
      });

    await editable(page).click();
    await expect(liveHeading).toHaveText("The live preview");
    await expect
      .poll(() => styleSnapshot(liveHeading, headingStyle))
      .toEqual(expected);
    expect(await styleSnapshot(frame.locator("#write"), pageStyle)).toEqual(
      expectedPage,
    );
    expect(
      await styleSnapshot(frame.locator("body"), ["background-color"]),
    ).toEqual(expectedBackground);
    expect(
      await styleSnapshot(
        livePane(page).getByRole("link", { name: "a link", exact: true }),
        ["color", "text-decoration-line"],
      ),
    ).toEqual(expectedLink);
    expect(
      await styleSnapshot(livePane(page).locator("pre"), ["background-color"]),
    ).toEqual(expectedCode);
    await expect(
      livePane(page).locator(
        '[data-markdown-widget="display-math"] .katex-display',
      ),
    ).toBeVisible();
    await expect(livePane(page).getByRole("table")).toBeVisible();
    await expect(
      livePane(page).getByRole("img", { name: "Catalex mark" }),
    ).toBeVisible();
    if (screenshotDirectory)
      await page.screenshot({
        path: `${screenshotDirectory}/parity-${key}-unlocked.png`,
        animations: "disabled",
      });
    if (key !== "typora") await readOnly(page).click();
  }
  // Update the open live editor without relocking or rebuilding its text state.
  for (const theme of ["GitHub Light", "GitHub Dark", "themes/academic.css"]) {
    await pickPreviewOption(page, theme);
    await expect
      .poll(() => styleSnapshot(liveHeading, headingStyle))
      .toEqual(themeStyles[theme]);
    await expect(editable(page)).toHaveAttribute("aria-pressed", "true");
  }
  expect(await readSource(page)).toBe(parityFixture);
});

test("renders and reveals math, highlighted code, an image, and a table", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await unlock(page);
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
  await expect(pane).toContainText("| Image | Ready |");
  await expect(table).toHaveCount(0);

  await image.click();
  await expect(pane).toContainText("![Catalex mark](images/parity-cat.svg)");
  await expect(image).toBeVisible();

  await pickPreviewOption(page, "MathJax (OpenReview)");
  await expect(
    displayMath.locator('mjx-container[display="true"] svg'),
  ).toBeVisible();
  await expect(inlineMath.locator("mjx-container svg")).toBeVisible();
  await inlineMath.click();
  await expect(pane).toContainText("$e^{i\\pi} + 1 = 0$");
  await expect(mathPreview(page).locator("mjx-container svg")).toBeVisible();
  expect(await readSource(page)).toBe(parityFixture);
});

test("steps through rendered blocks and keeps invalid math editable", async ({
  page,
}) => {
  await unlock(page);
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

test("selects across a tall table and steps into source without losing the viewport", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await unlock(page);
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
  await expect(lead).toBeVisible();
  await lead.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await lead.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  const top = () =>
    previewFrame(page)
      .locator("body")
      .evaluate((body) => body.ownerDocument.scrollingElement?.scrollTop ?? 0);
  const beforeArrow = await top();
  await page.keyboard.press("ArrowDown");
  await expect(pane.getByRole("table")).toHaveCount(0);
  await expect(
    pane.locator(".cm-line").filter({ hasText: "| Key | Value |" }),
  ).toBeInViewport();
  expect(Math.abs((await top()) - beforeArrow)).toBeLessThan(75);

  await page.keyboard.press("ArrowUp");
  await expect(pane.getByRole("table")).toBeVisible();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(pane.getByRole("table")).toHaveCount(0);
  for (let i = 0; i < 36; i++) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ControlOrMeta+c");
  const selected = await page.evaluate(() => navigator.clipboard.readText());
  expect(selected).toContain(table);
  expect(await readSource(page)).toBe(doc);
});

async function wordBox(page: Page, line: Locator, word: string) {
  const iframe = (await page
    .locator('iframe[title$=" preview"]')
    .boundingBox())!;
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
  return { ...rect, x: rect.x + iframe.x, y: rect.y + iframe.y };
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
    await unlock(page);
    await pickPreviewOption(page, theme);
    const headingText = "One Two Third Fourth Fifth";
    const fixture = `# ${headingText}\n\nThe paragraph has **several words** to click.\n`;
    await setSource(page, fixture);
    const pane = livePane(page);
    const heading = pane.locator(".md-live-h1");
    const paragraph = pane
      .locator(".cm-line")
      .filter({ hasText: "The paragraph" });
    await expect(heading).toHaveText(headingText);
    const third = await wordBox(page, heading, "Third");
    const { x, y } = await afterText(page, heading, "Thi");
    const expectedHeadingCaret = fixture.indexOf("Third") + 3;
    const cdp = await page.context().newCDPSession(page);
    // Real pointer moves through CDP avoid Playwright's drag-interception wait
    // in the sandboxed Markdown iframe while a mouse button is held.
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
    await expect(heading).toHaveText(headingText);
    await moveWhilePressed(x + 3, y);
    expect(await wordBox(page, heading, "Third")).toEqual(third);
    await page.mouse.up();
    await expect(heading).toHaveText(`# ${headingText}`);
    expect((await wordBox(page, heading, "Third")).x).toBeGreaterThan(third.x);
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
      await expect(heading).toHaveText(headingText);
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
    await unlock(page);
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
    const frame = previewFrame(page);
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

    await previewFrame(page)
      .locator("body")
      .evaluate((body) => {
        const scroll = body.ownerDocument.scrollingElement!;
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
    await unlock(page);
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
                element.ownerDocument.documentElement.clientHeight / 2,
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
        (element) => element.ownerDocument.scrollingElement!.scrollTop,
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
      await expect(source).toBeVisible();
      expect(Math.abs((await top(source)) - itemY)).toBeLessThan(1);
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
  await unlock(page);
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
    above.evaluate(
      (element) => element.ownerDocument.scrollingElement!.scrollTop,
    );
  // The permanent room extends past the last line, so anchor the table at
  // the top of the visible document to measure the same reveal in place.
  await scrollPreviewTo(page, fixture.indexOf("Above table."));
  await expect(above).toBeInViewport();

  const table = pane.getByRole("table");
  const top = (await table.boundingBox())!.y;
  const heading = (await above.boundingBox())!.y;
  const before = await scroll();
  expect(before).toBeGreaterThan(100);
  await table.getByRole("cell", { name: "Row 3", exact: true }).click();
  const source = pane.locator(".md-live-source-start");
  await expect(source).toBeVisible();
  const expectFixed = async () => {
    expect(Math.abs((await source.boundingBox())!.y - top)).toBeLessThan(1);
    expect(Math.abs((await above.boundingBox())!.y - heading)).toBeLessThan(1);
    expect(await scroll()).toBeCloseTo(before, 0);
  };
  await expectFixed();

  const { head } = await liveSelection(page);
  const edited = `${fixture.slice(0, head)}X${fixture.slice(head)}`;
  await page.keyboard.insertText("X");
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
  const html = previewFrame(page).locator("html");
  await expect
    .poll(() =>
      html.evaluate((element) =>
        element.style.getPropertyValue("--md-live-scroll-floor"),
      ),
    )
    .toBe("");
  await expect
    .poll(() => html.evaluate((element) => element.scrollTop))
    .toBe(0);
});

const sourcePreviewThemes = [
  ["github-light", "GitHub Light"],
  ["github-dark", "GitHub Dark"],
  ["typora", null],
] as const;

const menuSurfaceProperties = [
  "background-color",
  "background-image",
  "background-size",
  "backdrop-filter",
  "border",
  "border-color",
  "border-radius",
  "box-shadow",
  "color",
];
const paddingProperties = [
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
];

for (const appearance of ["light", "dark"] as const) {
  for (const [documentTheme, themeName] of sourcePreviewThemes) {
    test(`matches the context menu formula surface in app ${appearance} with ${documentTheme}`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(
        (theme) => localStorage.setItem("theme", theme),
        appearance,
      );
      await page.goto("/?debug=markdown-workspace");
      await expect(previewHeading(page)).toHaveText("Markdown Preview");

      await page.evaluate(async (theme) => {
        const settingsPath = "/src/renderer/stores/settings-store.ts";
        const themesPath = "/src/renderer/lib/markdown-theme.ts";
        const { useSettingsStore } = await import(settingsPath);
        const {
          GITHUB_LIGHT_MARKDOWN_THEME_ID,
          GITHUB_DARK_MARKDOWN_THEME_ID,
        } = await import(themesPath);
        const settings = useSettingsStore.getState();
        const typoraDirectory = "/tmp/typora-themes";
        const id = {
          "github-light": GITHUB_LIGHT_MARKDOWN_THEME_ID,
          "github-dark": GITHUB_DARK_MARKDOWN_THEME_ID,
          typora: `${typoraDirectory}/Academic.css`,
        }[theme];
        settings.setMarkdownThemeDirectory(typoraDirectory);
        settings.setMarkdownPreviewLightTheme(id);
        settings.setMarkdownPreviewDarkTheme(id);
      }, documentTheme);
      const settings = page.getByRole("button", {
        name: "Markdown preview settings",
      });
      await expect(settings).toContainText(themeName ?? "Academic");
      await setSource(
        page,
        "# Formula surfaces\n\nInline $a+b$ formula.\n\n$$\n\\frac{a}{b} + c\n$$\n\nInvalid $\\frac{$ formula.",
      );
      await expect(previewHeading(page)).toHaveText("Formula surfaces");
      if (documentTheme === "typora") {
        await expect(previewHeading(page)).toHaveCSS(
          "color",
          "rgb(35, 99, 235)",
        );
      }

      const setPreset = async (preset: "classic" | "modern") => {
        await page.evaluate(async (preset) => {
          const module = "/src/renderer/stores/settings-store.ts";
          const { useSettingsStore } = await import(module);
          const mode = document.documentElement.dataset.workspaceMode;
          useSettingsStore.getState().setModeTheme(mode, preset);
        }, preset);
        await expect(page.locator("html")).toHaveAttribute(
          "data-ui-theme",
          preset,
        );
      };
      const presets = ["classic", "modern"] as const;
      const expected = new Map<string, Record<string, string>>();
      const evidence = async (preset: string, view: string) => {
        if (mathSurfaceEvidence) {
          await page.screenshot({
            path: `${mathSurfaceEvidence}/${appearance}-${documentTheme}-${preset}-${view}.png`,
            animations: "disabled",
          });
        }
      };
      const menu = page.locator(
        '[data-slot="context-menu-content"][data-state="open"]',
      );
      for (const preset of presets) {
        await setPreset(preset);
        await page
          .locator('[data-sidebar-file-id="README.md"]')
          .click({ button: "right" });
        await expect(menu).toBeVisible();
        const menuStyles = await styleSnapshot(menu, [
          ...menuSurfaceProperties,
          ...paddingProperties,
        ]);
        const item = menu.getByRole("menuitem").first();
        const itemPadding = await styleSnapshot(item, paddingProperties);
        for (const property of paddingProperties) {
          menuStyles[property] =
            `${parseFloat(menuStyles[property]) + parseFloat(itemPadding[property])}px`;
        }
        expected.set(preset, menuStyles);
        await evidence(preset, "menu");
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      }

      await editable(page).click();
      const float = mathPreview(page);
      const pane = livePane(page);
      for (const kind of ["display-math", "inline-math"]) {
        await setPreset("classic");
        await pane
          .locator(`[data-markdown-widget="${kind}"] .katex-html`)
          .first()
          .click();
        await expect(float.locator(".katex")).toBeVisible();
        for (const preset of presets) {
          await setPreset(preset);
          await expect
            .poll(() =>
              styleSnapshot(float, [
                ...menuSurfaceProperties,
                ...paddingProperties,
              ]),
            )
            .toEqual(expected.get(preset));
          await expect(float.locator(".katex")).toHaveCSS(
            "color",
            expected.get(preset)!.color,
          );
          await expect(float).toHaveCSS("animation-name", "none");
          await expect(float).toHaveCSS("transform", "none");
          await expect(float).toHaveCSS("opacity", "1");
          await evidence(preset, kind);
        }
        await pane.getByText("Formula surfaces", { exact: true }).click();
        await expect(float).toHaveCount(0);
      }

      const katexError = pane.locator(
        '[data-markdown-widget="inline-math"] .katex-error',
      );
      await katexError.click();
      await expect(float.locator(".katex-error")).toHaveCSS(
        "color",
        expected.get("modern")!.color,
      );
      await expect(float.locator(".katex-error")).toHaveCSS(
        "text-decoration-style",
        "wavy",
      );

      await settings.click();
      await page
        .getByRole("menuitemradio", {
          name: "MathJax (OpenReview)",
          exact: true,
        })
        .click();
      await page.keyboard.press("Escape");
      const inlineMath = pane.locator('[data-markdown-widget="inline-math"]');
      await inlineMath.locator("mjx-container svg").first().click();
      await expect(float.locator("mjx-container svg > g")).toHaveCSS(
        "fill",
        expected.get("modern")!.color,
      );
      await inlineMath.locator('[data-mml-node="merror"]').click();
      const mathError = float.locator('[data-mml-node="merror"]');
      await expect(mathError.locator("g > text")).toBeVisible();
      await expect(mathError.locator(":scope > g")).toHaveCSS(
        "fill",
        "rgb(127, 29, 29)",
      );
      await expect(mathError.locator("rect[data-background]")).toHaveCSS(
        "fill",
        "rgb(255, 255, 0)",
      );

      if (appearance === "light" && documentTheme === "github-dark") {
        const light = expected.get("modern")!;
        await page.evaluate(() => {
          localStorage.setItem("theme", "dark");
          window.dispatchEvent(
            new StorageEvent("storage", { key: "theme", newValue: "dark" }),
          );
        });
        await expect(page.locator("html")).toHaveClass(/\bdark\b/);
        await expect(float).not.toHaveCSS(
          "background-color",
          light["background-color"],
        );
        await expect(float).not.toHaveCSS("color", light.color);
        await expect(mathError).toBeVisible();
        await expect(liveContent(page)).toBeFocused();

        const session = await page.context().newCDPSession(page);
        try {
          await session.send("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-reduced-transparency", value: "reduce" },
            ],
          });
          await expect(float).toHaveCSS("backdrop-filter", "none");
        } finally {
          await session.detach();
        }
      }
    });
  }
}

for (const [key, theme] of sourcePreviewThemes) {
  test(`${key} swaps source in place and floats formula results`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await unlock(page);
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
      await widget.locator(target).first().click();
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
      await unlock(page);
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
        const frame = await page
          .locator('iframe[title$=" preview"]')
          .boundingBox();
        expect(Math.abs(tint[0].left + frame!.x - x)).toBeLessThan(2);
        const center = frame!.x + (tint[0].left + tint[0].right) / 2;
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
  await unlock(page);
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

  const frame = previewFrame(page);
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
  await editable(page).click();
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
  await unlock(page);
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
    await unlock(page);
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
    await unlock(page);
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
    const preview = previewFrame(page);
    const last = preview.getByText("Last line above the chat drawer.", {
      exact: true,
    });
    const html = preview.locator("html");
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

    await editable(page).click();
    await expect(liveContent(page)).toBeVisible();
    await clearEnd();
    if (bottomRoomEvidence)
      await page.screenshot({
        path: `${bottomRoomEvidence}/drawer-github-${theme.toLowerCase()}-unlocked.png`,
      });

    await page.setViewportSize({ width: 1120, height: 700 });
    await expect.poll(maxDrawerSize).toBeLessThan(2);
    await expect
      .poll(async () => (await room.boundingBox())!.height)
      .toBeLessThan(closedRoom);
    await clearEnd();
    await drawer.getByRole("button", { name: "Mini", exact: true }).click();
    await room.click({ position: { x: 38, y: 25 } });
    await expect
      .poll(() => liveSelection(page))
      .toEqual({ anchor: fixture.length, head: fixture.length });
  });
}

test("honors the theme overrides for open source tint and text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await unlock(page);
  await loadParityFixture(page);
  await pickPreviewOption(page, "themes/academic.css");
  await previewFrame(page)
    .locator("#write")
    .evaluate((root) => {
      const style = root.ownerDocument.createElement("style");
      style.textContent = `#write {
      --md-live-edit-tint: rgb(221, 227, 233);
      --md-live-edit-source: rgb(35, 46, 57);
    }`;
      root.ownerDocument.head.append(style);
    });
  const pane = livePane(page);
  await pane
    .locator('[data-markdown-widget="display-math"] .katex-html')
    .click();
  const source = pane.locator(".md-live-source-start");
  await expect(source).toHaveCSS("background-color", "rgb(221, 227, 233)");
  await expect(source).toHaveCSS("color", "rgb(35, 46, 57)");
  await expect(source).toHaveCSS("border-left-width", "0px");

  await pane
    .locator('[data-markdown-widget="inline-math"] .katex-html')
    .click();
  const pill = pane.locator(".md-live-edit-inline-math");
  await expect(pill).toHaveCSS("background-color", "rgb(221, 227, 233)");
  await expect(pill).toHaveCSS("color", "rgb(35, 46, 57)");
});

test("the formula float updates, follows scroll, flips above, and never takes input", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await unlock(page);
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
  await formula.evaluate((element) =>
    element.scrollIntoView({ block: "center" }),
  );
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
      const doc = element.ownerDocument;
      doc.scrollingElement!.scrollTop +=
        element.getBoundingClientRect().bottom -
        (doc.documentElement.clientHeight - inset);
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
  const frame = await page.locator('iframe[title$=" preview"]').boundingBox();
  expect(tip.x).toBeGreaterThanOrEqual(frame!.x);
  expect(tip.x + tip.width).toBeLessThanOrEqual(frame!.x + frame!.width);
  const underneath = await preview.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = element.ownerDocument.elementFromPoint(rect.x + 4, rect.y + 4);
    return !element.contains(hit);
  });
  expect(underneath).toBe(true);
  await expect(liveContent(page)).toBeFocused();
  await readOnly(page).click();
  await expect(preview).toHaveCount(0);
  await expect(previewFrame(page).locator(".katex")).toBeVisible();
});

test("maps clicks across math and to specific repeated code lines and table cells", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await unlock(page);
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

test("uses the clicked row in a multiline MathJax formula", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await unlock(page);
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
  const rows = pane.locator(
    '[data-markdown-widget="display-math"] [data-mml-node="mtr"]',
  );
  await expect(rows).toHaveCount(2);
  const row = rows.nth(1);
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(mathPreview(page).locator("mjx-container svg")).toBeVisible();
  const { anchor, head } = await liveSelection(page);
  expect(anchor).toBe(head);
  expect(head).toBeGreaterThanOrEqual(fixture.indexOf(lower));
  expect(head).toBeLessThanOrEqual(fixture.indexOf(lower) + lower.length);
});

test("keeps an inline image with its source inside the paragraph", async ({
  page,
}) => {
  await unlock(page);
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

  await editable(page).click();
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
        top: doc.scrollingElement?.scrollTop,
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
  await expect(editable(page)).toHaveAttribute("aria-pressed", "true");
  expect(await state()).toEqual(before);
  const [locked, unlocked] = await exports();
  await expect(
    previewFrame(page).locator("#markdown-scroll-room"),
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
