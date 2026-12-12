import { expect, type Locator, type Page, test } from "@playwright/test";

async function openExpandAction(page: Page, label: string) {
  await page
    .getByRole("button", { name: `More ${label} view actions`, exact: true })
    .click();
  return page.getByRole("menuitem", { name: `Expand ${label}`, exact: true });
}

async function expectBalancedSeparator(
  toolbar: Locator,
  previous: Locator,
  beforeFind = false,
) {
  const divider = toolbar.locator(
    beforeFind
      ? "[data-panel-find-separator]"
      : "[data-panel-control-separator]",
  );
  const next = beforeFind
    ? toolbar.getByRole("button", { name: "Find", exact: true })
    : toolbar.getByRole("group", { name: /view actions/ });
  await expectSeparatorSpacing(previous, divider, next);
}

async function expectSeparatorSpacing(
  previous: Locator,
  separator: Locator,
  next: Locator,
) {
  await expect(async () => {
    const before = (await previous.boundingBox())!;
    const divider = (await separator.boundingBox())!;
    const controls = (await next.boundingBox())!;
    expect(divider.x - (before.x + before.width)).toBeCloseTo(8, 1);
    expect(controls.x - (divider.x + divider.width)).toBeCloseTo(8, 1);
  }).toPass();
}

test("window-control separators follow visible right-aligned header content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(
    page.locator("[data-pdf-toolbar] [data-panel-control-separator]"),
  ).toBeVisible();
  await expect(
    page
      .getByTestId("latex-editor-toolbar")
      .locator("[data-panel-control-separator]"),
  ).toBeVisible();
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const pdfToolbar = page.locator("[data-pdf-toolbar]");
  await expectBalancedSeparator(
    pdfToolbar,
    pdfToolbar.getByRole("group", { name: "PDF zoom", exact: true }),
  );
  const editorToolbar = page.getByTestId("latex-editor-toolbar");
  const editorPanel = page.locator("[data-workspace-panel-screen]").filter({
    has: editorToolbar,
  });
  await editorPanel
    .getByRole("button", { name: "Hide comments", exact: true })
    .click();
  const editorSummary = editorToolbar.getByRole("button", {
    name: /Show comments:/,
  });
  await expect(editorSummary).toBeVisible();
  const editorFind = editorToolbar.getByRole("button", {
    name: "Find",
    exact: true,
  });
  await expectBalancedSeparator(editorToolbar, editorSummary, true);
  await expectBalancedSeparator(editorToolbar, editorFind);
  await page.screenshot({
    path: test.info().outputPath("balanced-header-gaps.png"),
  });
  await editorSummary.click();
  await expectBalancedSeparator(
    editorToolbar,
    page.getByTestId("latex-editor-statistics"),
    true,
  );
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-harness-comments:/tmp/markdown-preview-harness",
      JSON.stringify({
        "README.md": [
          {
            id: "header-separator-comment",
            from: 27,
            to: 51,
            line: 3,
            text: "Review this phrase",
          },
        ],
      }),
    );
  });
  await page.goto("/?debug=markdown-workspace");
  const preview = page.getByTestId("markdown-preview");
  const toolbar = page.getByTestId("markdown-preview-toolbar");
  const separator = toolbar.locator("[data-panel-control-separator]");
  await expect(
    toolbar.getByRole("button", {
      name: "More Preview view actions",
      exact: true,
    }),
  ).toBeVisible();
  await expect(separator).toBeHidden();
  const modeSeparator = toolbar.locator("[data-panel-after-find-separator]");
  await expect(modeSeparator).toHaveCount(0);
  await expect(
    page
      .getByTestId("markdown-editor-toolbar")
      .locator("[data-panel-control-separator]"),
  ).toBeVisible();
  await toolbar.screenshot({
    path: test.info().outputPath("preview-controls-alone.png"),
  });
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  const hideComments = preview.getByRole("button", {
    name: "Hide comments",
    exact: true,
  });
  if (await hideComments.isVisible()) await hideComments.click();
  const summary = toolbar.getByRole("button", { name: /Show comments:/ });
  const previewMode = toolbar.getByRole("group", {
    name: "Markdown view",
  });
  await expect(previewMode).toHaveCount(0);
  const previewFind = toolbar.getByRole("button", {
    name: "Find",
    exact: true,
  });

  await expect(summary).toBeVisible();
  await expectBalancedSeparator(toolbar, summary, true);
  await expectBalancedSeparator(toolbar, previewFind);
  const theme = toolbar.getByRole("button", {
    name: "Markdown preview settings",
  });
  await expect(theme).toBeVisible();
  await toolbar.screenshot({
    path: test.info().outputPath("preview-comment-separator.png"),
  });
  const toggleWithoutMovingModeControls = async (toggle: Locator) => {
    const shifted = await toggle.evaluate(async (button) => {
      const header = document.querySelector(
        '[data-testid="markdown-preview-toolbar"]',
      )!;
      const controls = header.querySelectorAll(
        '[aria-label="Markdown preview settings"], [data-panel-expand-control]',
      );
      const edges = () =>
        Array.from(controls, (control) => {
          const { left, right } = control.getBoundingClientRect();
          return [left, right];
        });
      const baseline = JSON.stringify(edges());
      (button as HTMLButtonElement).click();
      const shifted = [];
      const until = performance.now() + 250;
      do {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const sample = edges();
        if (JSON.stringify(sample) !== baseline) shifted.push(sample);
      } while (performance.now() < until);
      return shifted;
    });
    expect(shifted).toEqual([]);
  };

  const search = preview.getByRole("textbox", { name: "Search", exact: true });
  const closeFind = preview.getByRole("button", { name: "Close", exact: true });
  await toggleWithoutMovingModeControls(previewFind);
  await expect(search).toBeFocused();
  await expect(previewFind).toHaveCount(0);
  await expectBalancedSeparator(toolbar, summary);
  await toggleWithoutMovingModeControls(closeFind);
  await expect(previewFind).toBeVisible();

  await toggleWithoutMovingModeControls(summary);
  await expect(hideComments).toBeVisible();
  await expect(toolbar.locator("[data-panel-find-separator]")).toBeVisible();
  await expectBalancedSeparator(toolbar, previewFind);
  await toggleWithoutMovingModeControls(hideComments);
  await expect(separator).toBeVisible();

  await toolbar.evaluate((element) => {
    element.style.width = "410px";
  });
  await expect(
    toolbar.getByRole("button", { name: /^Markdown view:/ }),
  ).toHaveCount(0);
  const themeLabel = toolbar
    .getByRole("button", { name: "Markdown preview settings" })
    .locator("span.truncate");
  await expect
    .poll(() =>
      themeLabel.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    )
    .toBeGreaterThan(0);
  await expect(previewFind).toBeVisible();

  await toolbar.evaluate((element) => {
    element.style.width = "340px";
  });
  await expect(previewFind).toHaveCount(0);
  const actions = toolbar.getByRole("button", {
    name: "More Preview view actions",
  });
  await actions.click();
  await page.getByRole("menuitem", { name: "Find…" }).click();
  await expect(search).toBeFocused();
  await closeFind.click();
  await expect(search).toHaveCount(0);
  await preview.frameLocator("iframe").locator("h1").click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(search).toBeFocused();
});

test("panel actions stay visible while expanded and restore through the same menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const toolbar = page.locator("[data-pdf-toolbar]");
  const control = toolbar.locator(".workspace-panel-control-motion");
  const original = await toolbar
    .getByRole("button", { name: "More PDF view actions", exact: true })
    .elementHandle();
  const fullWidth = (await control.boundingBox())!.width;

  for (const action of ["Expand PDF", "Restore PDF"]) {
    await toolbar
      .getByRole("button", { name: "More PDF view actions", exact: true })
      .click();
    await expect(
      page.getByRole("menuitem", { name: "Pop out PDF", exact: true }),
    ).toBeVisible();
    const button = await page
      .getByRole("menuitem", { name: action, exact: true })
      .elementHandle();
    const samples = await button!.evaluate(async (button) => {
      const panel = document.querySelector(
        '[data-workspace-column="preview"]',
      )!;
      const header = panel.querySelector<HTMLElement>(
        ".workspace-panel-control-motion",
      )!;
      const top = panel.querySelector<HTMLElement>(
        ".fixed .problems-motion-content",
      )!;
      const samples: { width: number; opacity: number }[] = [];
      button.click();
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const sample = () => {
          samples.push({
            width: header.getBoundingClientRect().width,
            opacity: Number(getComputedStyle(top).opacity),
          });
          if (performance.now() - start < 900) requestAnimationFrame(sample);
          else resolve();
        };
        requestAnimationFrame(sample);
      });
      return samples;
    });
    expect(samples.every(({ width }) => Math.abs(width - fullWidth) < 1)).toBe(
      true,
    );
    expect(samples.some(({ opacity }) => opacity > 0 && opacity < 1)).toBe(
      true,
    );
    const last = samples.at(-1)!;
    expect(last.width).toBeCloseTo(fullWidth, 0);
    await expect(
      toolbar.getByRole("button", {
        name: "More PDF view actions",
        exact: true,
      }),
    ).toBeVisible();
    expect(last.opacity).toBe(action === "Expand PDF" ? 1 : 0);
    expect(await original!.evaluate((element) => element.isConnected)).toBe(
      true,
    );
  }
  await expect(page.getByTestId("pdf-scroll-container")).toBeFocused();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(control).toHaveCSS("transition-duration", "0s");
});

for (const fileType of ["Markdown", "CSV"] as const) {
  for (const control of ["header button", "panel menu"] as const) {
    test(`${fileType} preview pop-out from the ${control} keeps its file and reading position`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/?debug=comment-workspace&pdf");
      await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();

      const fileName = fileType === "Markdown" ? "scroll.md" : "scroll.csv";
      await page.evaluate(async (name) => {
        const documentsPath = "/src/renderer/stores/document-store.ts";
        const settingsPath = "/src/renderer/stores/settings-store.ts";
        const { useDocumentStore } = await import(documentsPath);
        const { useSettingsStore } = await import(settingsPath);
        const { files, projectRoot, setActiveFile } =
          useDocumentStore.getState();
        const tex = files.find((file) => file.id === "sample.tex")!;
        const content = name.endsWith(".md")
          ? Array.from(
              { length: 120 },
              (_, row) => `# Section ${row}\n\nBody ${row}\n`,
            ).join("\n")
          : Array.from({ length: 120 }, (_, row) =>
              Array.from(
                { length: 20 },
                (_, col) => `Row ${row} column ${col}`,
              ).join(","),
            ).join("\n");
        useDocumentStore.setState({
          files: [
            ...files,
            {
              ...tex,
              id: "main.tex",
              name: "main.tex",
              relativePath: "main.tex",
              absolutePath: `${projectRoot}/main.tex`,
            },
            {
              id: name,
              type: name.endsWith(".md") ? "other" : "csv",
              name,
              relativePath: name,
              absolutePath: `${projectRoot}/${name}`,
              content,
              isDirty: false,
            },
          ],
        });
        useSettingsStore.getState().setFileScrollSync(projectRoot, name, false);
        setActiveFile(name);
      }, fileName);

      const label = fileType === "Markdown" ? "Preview" : "Table";
      if (control === "header button") {
        await (await openExpandAction(page, label)).click();
        await expect(
          page.getByRole("dialog", { name: `${label} expanded` }),
        ).toBeVisible();
      }
      const frame = (view: Page) =>
        view.locator('[data-testid="markdown-preview"] iframe');
      const grid = (view: Page) => view.getByTestId("csv-grid");
      const section = "Section 56";
      const markdownPosition = (view: Page) =>
        frame(view).evaluate(async (element: HTMLIFrameElement) => {
          const modulePath =
            "/src/renderer/components/workspace/preview/markdown-preview.tsx";
          const { sourcePositionAtPreviewCenter } = await import(modulePath);
          return sourcePositionAtPreviewCenter(element.contentDocument);
        });
      const csvPosition = (view: Page) =>
        grid(view).evaluate(({ scrollTop, scrollLeft }) => [
          scrollTop,
          scrollLeft,
        ]);

      if (fileType === "Markdown") {
        await page
          .frameLocator('[data-testid="markdown-preview"] iframe')
          .getByRole("heading", { name: section, exact: true })
          .evaluate((element) => element.scrollIntoView({ block: "center" }));
      } else {
        await grid(page).evaluate((element) =>
          element.scrollTo({ top: 950, left: 310 }),
        );
      }
      const position = fileType === "Markdown" ? markdownPosition : csvPosition;
      const before = await position(page);
      expect(before).toBeDefined();
      if (fileType === "CSV") expect(before).toEqual([950, 310]);
      else expect(before).toBeGreaterThan(0);

      const opened = page.waitForEvent("popup");
      if (control === "header button") {
        await page
          .getByRole("button", { name: `Pop out ${label}`, exact: true })
          .click();
      } else {
        await page
          .getByRole("button", {
            name: `More ${label} view actions`,
            exact: true,
          })
          .click();
        await page
          .getByRole("menuitem", { name: `Pop out ${label}`, exact: true })
          .click();
      }
      const child = await opened;
      await expect(child.locator("[data-panel-window-title]")).toHaveText(
        fileName,
      );
      await expect.poll(() => position(child)).toEqual(before);
      if (fileType === "Markdown") {
        await expect(
          child.getByRole("group", { name: "Markdown view" }),
        ).toHaveCount(0);
        await expect(
          child.getByRole("button", { name: /^Markdown view:/ }),
        ).toHaveCount(0);
        await expect(child.locator(".markdown-live-editor")).toHaveCount(0);
      }
      await child.close();
    });
  }
}

test("browser demo opens synchronized editor and PDF pop-outs", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const opened = page.waitForEvent("popup");
  await page
    .getByRole("button", { name: "More Editor view actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", {
      name: "Pop out Editor",
      exact: true,
    })
    .click();
  const editor = await opened;
  editor.on("pageerror", (error) => errors.push(error.message));
  const content = editor.locator(".cm-content");
  await expect(content).toBeVisible();
  await expect(
    editor.getByRole("button", {
      name: "More Editor view actions",
      exact: true,
    }),
  ).toBeVisible();
  await expect(editor.getByTestId("latex-editor-statistics")).toBeVisible();
  await expect(
    editor.getByRole("button", {
      name: "More Editor view actions",
      exact: true,
    }),
  ).toBeDisabled();
  await content.focus();
  await editor.keyboard.press("ControlOrMeta+Home");
  await editor.keyboard.insertText("% Browser pop-out edit\n");
  await expect(page.locator(".cm-content")).toContainText(
    "Browser pop-out edit",
  );
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.insertText("% Main browser edit\n");
  await expect(content).toContainText("Main browser edit");
  await expect(editor.locator("[data-panel-window-title]")).toBeInViewport();
  await expect(
    editor.getByRole("button", {
      name: "More Editor view actions",
      exact: true,
    }),
  ).toBeInViewport();
  await editor.screenshot({
    path: test.info().outputPath("browser-editor-popout.png"),
  });
  const pdfOpened = page.waitForEvent("popup");
  await page
    .getByRole("button", { name: "More PDF view actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Pop out PDF", exact: true })
    .click();
  const pdf = await pdfOpened;
  pdf.on("pageerror", (error) => errors.push(error.message));
  await expect(pdf.locator(".mupdf-text-layer").first()).toBeVisible();
  await expect(
    pdf.getByRole("button", { name: "More PDF view actions", exact: true }),
  ).toBeVisible();
  await expect(
    pdf.getByRole("button", { name: "Recompile", exact: true }),
  ).toBeVisible();
  await expect(pdf.locator("[data-panel-window-title]")).toBeInViewport();
  await expect(
    pdf.getByRole("button", { name: "More PDF view actions", exact: true }),
  ).toBeInViewport();
  await pdf.screenshot({
    path: test.info().outputPath("browser-pdf-popout.png"),
  });
  await pdf.setViewportSize({ width: 320, height: 720 });
  const pdfActions = pdf.getByRole("button", {
    name: "More PDF view actions",
    exact: true,
  });
  await expect(pdfActions).toBeEnabled();
  await pdfActions.click();
  await expect(pdf.getByRole("menu")).toBeVisible();
  await expect(
    pdf.getByRole("menuitem", { name: /Expand|Restore|Pop out/ }),
  ).toHaveCount(0);
  await expect(
    pdf.getByRole("menuitem", { name: "Fit height", exact: true }),
  ).toBeVisible();
  await pdf.screenshot({
    path: test.info().outputPath("browser-pdf-popout-overflow.png"),
  });
  await pdf.keyboard.press("Escape");
  await pdf.setViewportSize({ width: 1440, height: 900 });
  await expect(pdfActions).toBeDisabled();
  await page.screenshot({
    path: test.info().outputPath("browser-popout-controls.png"),
  });
  expect(errors).toEqual([]);
  await editor.close();
  await pdf.close();
});

test("ellipsis opens panel actions without expanding and supports keyboard navigation", async ({
  page,
}) => {
  await page.goto("/?debug=comment-workspace&pdf");
  const primary = page.getByRole("button", {
    name: "More Editor view actions",
    exact: true,
  });
  await expect(primary).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Expand Editor", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Pop out Editor", exact: true }),
  ).toHaveCount(0);
  await primary.click();
  await expect(
    page.getByRole("dialog", { name: "Editor expanded", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "Expand Editor", exact: true }),
  ).toContainText("Expand panel");
  await expect(
    page.getByRole("menuitem", { name: "Pop out Editor", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("panel-actions-menu.png"),
  });
  await page.keyboard.press("Escape");
  await expect(primary).toBeFocused();
  await primary.press("Enter");
  await page
    .getByRole("menuitem", { name: "Expand Editor", exact: true })
    .press("Enter");
  const panel = page.getByRole("dialog", {
    name: "Editor expanded",
    exact: true,
  });
  await expect(panel).not.toHaveAttribute("data-panel-expansion-motion");
  const actions = panel.locator("[data-expanded-panel-actions]");
  const restore = actions.getByRole("button", {
    name: "Restore Editor",
    exact: true,
  });
  const popout = actions.getByRole("button", {
    name: "Pop out Editor",
    exact: true,
  });
  await expect(restore).toBeVisible();
  await expect(popout).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Expand Editor", exact: true }),
  ).toHaveCount(0);
  const bounds = await panel.boundingBox();
  for (const button of [restore, popout]) {
    const rect = await button.boundingBox();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(bounds!.y);
    await button.click({ trial: true });
  }
  await page.screenshot({
    path: test.info().outputPath("expanded-top-actions.png"),
  });
  await restore.focus();
  if (await page.getByRole("tooltip").isVisible()) {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  await (await openExpandAction(page, "Editor")).click();
  await expect(panel).not.toHaveAttribute("data-panel-expansion-motion");
  const opened = page.waitForEvent("popup");
  await popout.click();
  const child = await opened;
  await expect(child.locator(".cm-content")).toBeVisible();
  await expect(panel).toHaveCount(0);
  await child.close();
});

test("header separators keep 8px spacing across toolbar widths", async ({
  page,
}) => {
  await page.goto("/?debug=comment-workspace&pdf");
  const toolbar = page.getByTestId("latex-editor-toolbar");
  const formatting = toolbar.locator("[data-formatting-collapsed]");
  const statistics = page.getByTestId("latex-editor-statistics");
  for (const width of [2200, 1200, 2200]) {
    await page.setViewportSize({ width, height: 900 });
    await expectBalancedSeparator(toolbar, statistics, true);
    await expect(formatting).toHaveAttribute(
      "data-formatting-collapsed",
      width === 1200 ? "true" : "false",
    );
    await toolbar.screenshot({
      path: test.info().outputPath(`fixed-spacing-${width}.png`),
    });
  }
});

test("blank headers toggle focus, ignore controls and support Alt double-click pop-out @core", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  const header = page.getByTestId("latex-editor-toolbar");
  const space = header.locator("[data-panel-header-space]");
  await expect(space).toBeVisible();
  await space.hover();
  await expect(space).toHaveCSS("cursor", "pointer");
  const expandHint = page
    .getByRole("tooltip")
    .filter({ hasText: "Double-click to expand" });
  await expect(expandHint).toBeVisible();
  await expect(expandHint).toContainText("Double-click to pop out");
  await page.screenshot({
    path: test.info().outputPath("panel-header-hint.png"),
    animations: "disabled",
  });
  const statistics = page.getByTestId("latex-editor-statistics");
  await statistics.hover();
  await expect(header).not.toHaveCSS("cursor", "pointer");
  await expect(expandHint).toHaveCount(0);
  await page.getByTestId("latex-editor-statistics").dblclick();
  await expect(
    page.getByRole("dialog", { name: "Editor expanded" }),
  ).toHaveCount(0);
  await space.dblclick();
  const expanded = page.getByRole("dialog", { name: "Editor expanded" });
  await expect(expanded).toBeVisible();
  const expandedActions = expanded.locator("[data-expanded-panel-actions]");
  await expect(
    expandedActions.getByRole("button", { name: "Pop out Editor" }),
  ).toHaveText("Pop out");
  await expect(
    expandedActions.getByRole("button", { name: "Restore Editor" }),
  ).toHaveText("Restore");
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: test.info().outputPath("expanded-panel-labels.png"),
    animations: "disabled",
  });
  await space.hover();
  await expect(space).toHaveCSS("cursor", "pointer");
  await expect(
    page.getByRole("tooltip").filter({ hasText: "Double-click to restore" }),
  ).toBeVisible();
  await expect(
    header.getByRole("button", { name: "More Editor view actions" }),
  ).toBeVisible();
  await space.dblclick();
  await expect(expanded).toHaveCount(0);
  const opened = page.waitForEvent("popup");
  await space.dblclick({ modifiers: ["Alt"] });
  const child = await opened;
  await expect(child.locator(".cm-content")).toBeVisible();
  const childSpace = child.locator("[data-panel-header-space]");
  await childSpace.hover();
  await expect(childSpace).not.toHaveCSS("cursor", "pointer");
  await expect(
    child.getByRole("tooltip").filter({ hasText: "Double-click to" }),
  ).toHaveCount(0);
  await expect(expanded).toHaveCount(0);
  await child.close();
  const pdfHeader = page.locator("[data-pdf-toolbar]");
  const pdfSpace = pdfHeader.locator("[data-panel-header-space]");
  await pdfSpace.hover();
  await expect(pdfSpace).toHaveCSS("cursor", "pointer");
  await page.screenshot({
    path: test.info().outputPath("panel-header-pointer.png"),
    animations: "disabled",
  });
  await pdfSpace.dblclick();
  await expect(
    page.getByRole("dialog", { name: "PDF expanded" }),
  ).toBeVisible();
  await pdfSpace.dblclick();
  await expect(page.getByRole("dialog", { name: "PDF expanded" })).toHaveCount(
    0,
  );
});

for (const kind of ["latex", "markdown"] as const) {
  test(`${kind} editor overflows statistics only after formatting collapses`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1800, height: 900 });
    await page.goto(
      kind === "latex"
        ? "/?debug=comment-workspace&pdf"
        : "/?debug=markdown-workspace",
    );
    const header = page.getByTestId(`${kind}-editor-toolbar`);
    const statistics = page.getByTestId(`${kind}-editor-statistics`);
    const formatting = header.locator("[data-formatting-collapsed]");
    await expect(statistics).toBeVisible();
    const stages = new Set<string>();
    for (const width of [1800, 1400, 1200, 1000, 900, 800, 700]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(200);
      const collapsed =
        (await formatting.getAttribute("data-formatting-collapsed")) === "true";
      const overflow =
        (await header.getAttribute("data-editor-statistics-overflow")) ===
        "true";
      if (overflow) expect(collapsed).toBe(true);
      stages.add(overflow ? "overflow" : collapsed ? "compact" : "full");
      expect(
        await header
          .locator("[data-panel-header-space]")
          .evaluate((el) => el.getBoundingClientRect().width),
      ).toBe(56);
      expect(
        await header.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    expect([...stages]).toEqual(["full", "compact", "overflow"]);
    await expect(statistics).not.toBeVisible();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("ControlOrMeta+a");
    const words = (
      await page.getByTestId(`${kind}-word-count`).innerText()
    ).replace(" words", "");
    const characters = (
      await page.getByTestId(`${kind}-character-count`).innerText()
    ).replace(" chars", "");
    await header
      .getByRole("button", { name: "More Editor view actions", exact: true })
      .click();
    const menuStatistics = page.locator("[data-editor-statistics-menu]");
    await expect(menuStatistics).toContainText(words);
    await expect(menuStatistics).toContainText(characters);
    await page.getByRole("menu").screenshot({
      path: testInfo.outputPath(`${kind}-statistics-menu.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1800, height: 900 });
    await expect(statistics).toBeVisible();
    await expect(header).toHaveAttribute(
      "data-editor-statistics-overflow",
      "false",
    );
    await header
      .getByRole("button", { name: "More Editor view actions", exact: true })
      .click();
    await expect(menuStatistics).toHaveCount(0);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Author Live uses app colors independently of Reading (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (value) => localStorage.setItem("theme", value),
      theme,
    );
    await page.goto("/?debug=markdown-workspace");
    const right = page.getByTestId("markdown-preview");
    await expect(right.locator('[aria-label^="Markdown view"]')).toHaveCount(0);
    await page
      .getByTestId("markdown-editor-toolbar")
      .getByRole("button", { name: "Live", exact: true })
      .click();
    const left = page
      .locator("[data-workspace-editor-shell]")
      .filter({ has: page.locator(".markdown-live-editor") });
    const body = left.locator(".markdown-live-editor .cm-content");
    await expect(body).toBeVisible();
    const settings = { name: "Markdown preview settings" };
    // Reading stays mounted at zero width when the editor fills the window.
    const menu = left
      .or(right)
      .filter({ visible: true })
      .getByRole("button", settings);
    await expect(menu).toHaveCount(1);
    await expect(right.getByRole("button", settings)).toBeVisible();
    const viewSwitch = left.getByRole("group", { name: "Markdown view" });
    const splitBox = await viewSwitch.boundingBox();
    const evidence = process.env.CATALEX_LEFT_PANEL_SCREENSHOTS;
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    if (evidence) {
      await page.setViewportSize({ width: 1800, height: 900 });
      await expect(
        left.getByRole("button", { name: "Bold", exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: `${evidence}/split-wide-${theme}.png`,
        animations: "disabled",
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(
        left.getByRole("button", { name: "Formatting options" }),
      ).toBeVisible();
      await page.screenshot({
        path: `${evidence}/split-${theme}.png`,
        animations: "disabled",
      });
    }
    await page.getByRole("tab", { name: "Editor", exact: true }).click();
    await expect(right).toBeHidden();
    await expect(left.getByRole("button", settings)).toHaveCount(0);
    expect(await viewSwitch.boundingBox()).toEqual(splitBox);
    if (evidence)
      await page.screenshot({
        path: `${evidence}/alone-${theme}.png`,
        animations: "disabled",
      });
    const header = left.getByTestId("markdown-live-toolbar");
    await expect(
      header.getByRole("button", { name: "Bold", exact: true }),
    ).toBeVisible();
    await header.evaluate((el) => {
      el.style.width = "320px";
    });
    await expect(
      header.getByRole("button", { name: "Formatting options" }),
    ).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect
      .poll(() => header.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await header.evaluate((el) => {
      el.style.removeProperty("width");
    });
    const color = theme === "dark" ? "rgb(230, 237, 243)" : "rgb(31, 35, 40)";
    await expect(body).toHaveCSS("color", color);
    await page.getByRole("tab", { name: "Split", exact: true }).click();
    const next = theme === "light" ? "dark" : "light";
    await menu.click();
    await page
      .getByRole("menuitemradio", {
        name: theme === "dark" ? "GitHub Light" : "GitHub Dark",
        exact: true,
      })
      .click();
    await page.keyboard.press("Escape");

    await expect(menu).toHaveCount(1);
    await expect(right.getByRole("button", settings)).toContainText(
      next === "dark" ? "GitHub Dark" : "GitHub Light",
    );
    await expect(body).toHaveCSS("color", color);
    await expect(right.frameLocator("iframe").locator("body")).toHaveAttribute(
      "data-color-scheme",
      next,
    );
  });
}
