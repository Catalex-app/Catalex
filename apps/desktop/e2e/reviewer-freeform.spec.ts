import { expect, type Locator, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const sidebarScreenshots = resolve("../../output/worker-reports/491");

test("Artisan comments follow text and share the Reviewer comment store", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  // The browser harness has no disk. Supply the saved text before reopening
  // the Artisan editor after reload.
  const loadTextFiles = (savedNotes?: string) =>
    page.evaluate(async (savedNotes) => {
      const storePath = "/src/renderer/stores/document-store.ts";
      const {
        useDocumentStore,
      }: typeof import("../src/renderer/stores/document-store") = await import(
        storePath
      );
      const { projectRoot, files } = useDocumentStore.getState();
      useDocumentStore.setState({
        files: [
          ...files.map((file) =>
            file.id === "notes.md" && savedNotes !== undefined
              ? { ...file, content: savedNotes, diskContent: savedNotes }
              : file,
          ),
          {
            id: "main.tex",
            name: "main.tex",
            relativePath: "main.tex",
            absolutePath: `${projectRoot}/main.tex`,
            type: "tex",
            content: "\\section{Method}\nDescribe the estimator here.",
            isDirty: false,
          },
        ],
      });
    }, savedNotes);
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const project = page.getByTestId("reviewer-project");
  const artisan = project.getByRole("tab", { name: "Artisan", exact: true });
  const duet = project.getByRole("tab", { name: "Duet", exact: true });
  const open = (file: string) =>
    project.locator(`[data-sidebar-file-id="${file}"]`).click();
  const writing = project.locator('[data-reviewer-workspace="writing"]');
  const content = writing.locator(".cm-content");
  const line = (text: string) =>
    content.locator(".cm-line").filter({ hasText: text }).first();
  const card = writing.locator(".cm-inlineCommentCard");
  const mark = writing.locator(".cm-inlineCommentMark");
  const commentAction = page.getByRole("button", {
    name: "Comment",
    exact: true,
  });
  const markdownNote = "Clarify how the supporting notes are used.";
  const latexNote = "Explain the estimator assumptions.";
  const paperNote = "Add a short description of the main result.";
  const readComment = () =>
    page.evaluate(() => {
      const key = "catalex-harness-comments:/tmp/reviewer-workspace-harness";
      return JSON.parse(localStorage.getItem(key) ?? "{}")["notes.md"]?.[0];
    });
  const saveComment = async (surface: Locator, note: string) => {
    await surface.getByRole("textbox", { name: "Comment text" }).fill(note);
    await surface.getByRole("button", { name: "Save comment" }).click();
    await expect(surface.getByText(note, { exact: true })).toBeVisible();
  };
  const addTextComment = async (source: string, note: string) => {
    await line(source).click();
    await content.press("Home");
    await content.press("Shift+End");
    await commentAction.click();
    await saveComment(card, note);
    await expect(card.getByRole("button", { name: /to chat/i })).toHaveCount(0);
  };
  const screenshot = async (name: string) => {
    if (!process.env.CATALEX_REVIEWER_ARTISAN_COMMENT_SCREENSHOTS) return;
    await page.mouse.move(5, 5);
    await page.screenshot({
      path: fileURLToPath(
        new URL(
          `../../../output/worker-reports/540-a/${name}.png`,
          import.meta.url,
        ),
      ),
      animations: "disabled",
    });
  };

  const stageEditor = project.getByRole("textbox", { name: "Review point" });
  await stageEditor.fill("A selection in the Duet stage.");
  await stageEditor.press("Home");
  await stageEditor.press("Shift+End");
  await expect(commentAction).toHaveCount(0);
  await loadTextFiles();
  await artisan.click();
  await open("notes.md");
  await addTextComment("A document with a preview.", markdownNote);
  await expect.poll(async () => (await readComment())?.number).toBe(1);
  const original = await readComment();
  await card.press("ControlOrMeta+z");
  await expect.poll(readComment).toBeUndefined();
  await content.press("ControlOrMeta+Shift+z");
  await expect.poll(readComment).toMatchObject({
    id: original.id,
    number: original.number,
  });

  await line("Supporting notes").click();
  await content.press("Home");
  await page.keyboard.insertText("Context for the review\n");
  await expect(mark).toHaveText("A document with a preview.");
  await content.press("ControlOrMeta+End");
  await content.press("Home");
  await content.press("ArrowRight");
  await content.press("ArrowRight");
  await page.keyboard.insertText("short ");
  const anchoredText = "A short document with a preview.";
  const savedText = `Context for the review\n# Supporting notes\n\n${anchoredText}`;
  await expect(mark).toHaveText(anchoredText);
  await expect.poll(readComment).toMatchObject({
    from: savedText.indexOf(anchoredText),
    to: savedText.length,
    line: 4,
  });

  await writing
    .getByTestId("markdown-editor-toolbar")
    .getByRole("button", {
      name: "Live",
      exact: true,
    })
    .click();
  const preview = writing.getByTestId("markdown-preview");
  const previewHeader = preview.getByTestId("markdown-preview-toolbar");
  const live = writing.locator(".markdown-live-editor .cm-content");
  await live.getByText("Context for the review", { exact: true }).click();
  await live.press("End");
  const insertion = " from Live";
  await page.keyboard.insertText(insertion);
  await expect.poll(readComment).toMatchObject({
    id: original.id,
    from: savedText.indexOf(anchoredText) + insertion.length,
    to: savedText.length + insertion.length,
    line: 4,
  });
  await expect(preview.getByTestId("markdown-comments")).toHaveCount(0);
  await live.press("ControlOrMeta+z");
  await expect.poll(readComment).toMatchObject({
    from: savedText.indexOf(anchoredText),
    to: savedText.length,
  });
  await writing
    .getByTestId("markdown-live-toolbar")
    .getByRole("button", { name: "Reading", exact: true })
    .click();
  await expect(preview.getByTestId("markdown-comments")).toBeVisible();
  await previewHeader
    .getByRole("button", { name: "Source", exact: true })
    .click();
  await expect(mark).toHaveText(anchoredText);

  await content.press("ControlOrMeta+s");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const storePath = "/src/renderer/stores/document-store.ts";
        const {
          useDocumentStore,
        }: typeof import("../src/renderer/stores/document-store") =
          await import(storePath);
        const file = useDocumentStore
          .getState()
          .files.find((f) => f.id === "notes.md");
        if (!file?.isDirty) return file?.diskContent;
      }),
    )
    .toBe(savedText);

  await open("main.tex");
  await addTextComment("Describe the estimator here.", latexNote);
  await expect(writing.getByTestId("latex-editor-toolbar")).toHaveCount(0);
  await expect(
    writing.getByRole("tablist", { name: "Markdown view" }),
  ).toHaveCount(0);
  await expect(
    writing.getByRole("button", { name: /show problems/i }),
  ).toHaveCount(0);
  await screenshot("latex-inline-comment");
  await open("notes.md");
  await expect(mark).toHaveText(anchoredText);
  await expect(card).toContainText(markdownNote);
  await duet.click();
  await page.reload();
  await expect(duet).toHaveAttribute("aria-selected", "true");
  await loadTextFiles(savedText);
  await artisan.click();
  await open("notes.md");
  await expect(mark).toHaveText(anchoredText);
  await expect(card).toContainText(markdownNote);
  await screenshot("markdown-inline-comment");
  await card
    .getByRole("button", { name: "Delete comment", exact: true })
    .click();
  await card.getByRole("button", { name: "Confirm delete comment" }).click();
  await expect.poll(readComment).toBeUndefined();
  await content.press("ControlOrMeta+z");
  await expect(mark).toHaveText(anchoredText);
  await content.press("ControlOrMeta+Shift+z");
  await expect.poll(readComment).toBeUndefined();
  await content.press("ControlOrMeta+z");
  await expect(mark).toHaveText(anchoredText);

  const paper = project.locator('[data-reviewer-workspace="paper"]');
  const passage = paper
    .locator(".mupdf-text-layer text")
    .filter({ hasText: "Your abstract here." })
    .first();
  await passage.scrollIntoViewIfNeeded();
  await paper.getByTestId("pdf-scroll-container").focus();
  await passage.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await commentAction.click();
  await saveComment(
    page.getByRole("dialog", { name: "PDF comment" }),
    paperNote,
  );
  const sidebar = project.getByRole("complementary", {
    name: "Review sidebar",
  });
  await sidebar.getByRole("button", { name: "Comments", exact: true }).click();
  await sidebar.getByRole("button", { name: "Manage", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "Manage comments" });
  for (const [file, note] of [
    ["notes.md", markdownNote],
    ["main.tex", latexNote],
    ["paper.pdf", paperNote],
  ]) {
    await manager
      .getByRole("button", { name: `Expand comments in ${file}` })
      .click();
    await expect(manager.getByText(note, { exact: true })).toBeVisible();
  }
  await manager
    .getByRole("button", { name: "Collapse comments in main.tex" })
    .click();
  await expect(manager.getByText(paperNote, { exact: true })).toBeInViewport();
  await screenshot("manage-reviewer-comments");
});

test("Freeform keeps expanded Files folders through a Guided round trip", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all&many");
  const freeform = page.getByRole("tab", { name: "Artisan" });
  const guided = page.getByRole("tab", { name: "Duet" });
  const folder = page.locator('[data-sidebar-folder-id="supplementary"]');
  await freeform.click();
  await folder.click();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await guided.click();
  await expect(guided).toHaveAttribute("aria-selected", "true");
  await expect(folder).toBeHidden();
  await freeform.click();
  await expect(folder).toBeVisible();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
});

test("Artisan switches Markdown views and remembers each file", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace&demo=all");
  const project = page.getByTestId("reviewer-project");
  await project.waitFor();
  await expect(project.locator(".mupdf-text-layer").first()).toBeVisible();
  await page.evaluate(async () => {
    const storePath = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(storePath);
    const { projectRoot, files } = useDocumentStore.getState();
    useDocumentStore.setState({
      files: [
        ...files,
        {
          id: "main.tex",
          name: "main.tex",
          relativePath: "main.tex",
          absolutePath: `${projectRoot}/main.tex`,
          type: "tex",
          content: "\\documentclass{article}",
          isDirty: false,
        },
      ],
    });
  });
  await page.getByRole("tab", { name: "Artisan" }).click();
  await expect(project).toHaveAttribute(
    "data-reviewer-mode-transition",
    "idle",
  );

  const openFile = (file: string) =>
    page.locator(`[data-sidebar-file-id="${file}"]`).click();
  const writing = page.locator('[data-reviewer-workspace="writing"]');
  const editor = writing.locator(".cm-content");
  const toolbar = writing.getByTestId("markdown-editor-toolbar");
  // The inert editor keeps its own copy under the preview; the last is on top.
  const view = writing
    .locator('[role="group"][aria-label="Markdown view"]:visible')
    .last();
  const source = view.getByRole("button", { name: "Source" });
  const live = view.getByRole("button", { name: "Live" });
  const reading = view.getByRole("button", { name: "Reading" });
  const rendered = writing.getByTestId("markdown-preview");
  const frame = rendered.frameLocator("iframe");
  const liveEditor = writing.locator(".markdown-live-editor .cm-content");
  const appendixText = () =>
    page.evaluate(async () => {
      const modulePath = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(modulePath);
      return useDocumentStore
        .getState()
        .files.find(({ id }) => id === "appendix.md")?.content;
    });

  await openFile("main.tex");
  await expect(editor).toContainText("\\documentclass{article}");
  await expect(view).toHaveCount(0);

  await openFile("appendix.md");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  const firstLine = editor.locator(".cm-line").first();
  await firstLine.click();
  await editor.press("End");
  await page.keyboard.insertText(" draft");
  await expect(firstLine).toHaveText("# Appendix draft");
  const originalBox = await view.boundingBox();
  expect(originalBox).not.toBeNull();
  await live.focus();
  await live.press("Enter");
  await expect(rendered).toBeHidden();
  await expect(liveEditor).toBeVisible();
  await expect(live).toHaveAttribute("aria-pressed", "true");
  await expect(live).toBeFocused();
  expect(await view.boundingBox()).toEqual(originalBox);
  await liveEditor.locator(".md-live-h1").click();
  await expect(liveEditor).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" revised");
  await expect.poll(appendixText).toContain("# Appendix draft revised");
  await expect(firstLine).toHaveText("# Appendix draft revised");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(firstLine).toHaveText("# Appendix draft");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(firstLine).toHaveText("# Appendix draft revised");

  const selectedSource = () =>
    page.evaluate(async () => {
      const modulePath = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(modulePath);
      const { files, activeFileId, selectionRange } =
        useDocumentStore.getState();
      return selectionRange
        ? files
            .find((f) => f.id === activeFileId)
            ?.content.slice(selectionRange.start, selectionRange.end)
        : null;
    });
  await liveEditor.press("Home");
  await liveEditor.press("Shift+End");
  await expect.poll(selectedSource).toBe("# Appendix draft revised");
  await expect(
    project.locator("[data-chat-composer-input]:visible"),
  ).toHaveCount(0);
  await reading.click();
  await expect(liveEditor).toHaveCount(0);
  await expect(reading).toHaveAttribute("aria-pressed", "true");
  await expect(
    frame.getByRole("heading", { name: "Appendix draft revised" }),
  ).toBeVisible();

  await source.press("Enter");
  await expect(toolbar).toBeVisible();
  await expect(source).toBeFocused();
  await expect(firstLine).toHaveText("# Appendix draft revised");
  await editor.press("ControlOrMeta+z");
  await expect(firstLine).toHaveText("# Appendix draft");
  await editor.focus();
  await editor.press("End");
  await page.keyboard.insertText("!");
  await expect(firstLine).toHaveText("# Appendix draft!");

  await reading.click();
  await openFile("notes.md");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toContainText("# Supporting notes");
  await openFile("appendix.md");
  await expect(reading).toHaveAttribute("aria-pressed", "true");
  await expect(rendered).toBeVisible();

  await live.click();
  const setReadOnly = (value: boolean) =>
    page.evaluate(async (value) => {
      const modulePath = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(modulePath);
      useDocumentStore.setState({ isAgentWorkspaceReadOnly: value });
    }, value);
  await setReadOnly(true);
  await expect(live).toHaveCount(0);
  await expect(reading).toHaveAttribute("aria-pressed", "true");
  await expect(liveEditor).toHaveCount(0);
  await setReadOnly(false);
  await expect(liveEditor).toBeVisible();

  const divider = page.getByRole("separator", {
    name: "Resize review writing pane",
  });
  const bounds = (await divider.boundingBox())!;
  const y = bounds.y + 160;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(1380, y, { steps: 12 });
  await page.mouse.up();
  // A narrow header shows the button group's own compact menu.
  await expect(view).toBeHidden();
  const compact = writing
    .locator('button[aria-label^="Markdown view:"]:visible')
    .last();
  await compact.press("Enter");
  await page.getByRole("menuitemradio", { name: "Source" }).click();
  await expect(toolbar).toBeVisible();
  await expect(view).toBeHidden();
  await expect(compact).toBeFocused();
  await compact.click();
  await expect(page.getByRole("menuitemradio")).toHaveText([
    "Source",
    "Live",
    "Reading",
  ]);
  await page.getByRole("menuitemradio", { name: "Live" }).click();
  await expect(rendered).toBeHidden();
  await expect(view).toBeHidden();
  await expect(liveEditor).toBeVisible();

  const author = await page.context().newPage();
  await author.setViewportSize({ width: 1440, height: 900 });
  await author.goto("/?debug=markdown-workspace");
  const authorHeader = author.getByTestId("markdown-live-toolbar");
  await expect(
    authorHeader.getByRole("button", { name: "Live", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await authorHeader
    .getByRole("button", { name: "Source", exact: true })
    .click();
  await expect(compact).toHaveAccessibleName("Markdown view: Reading");
  await expect(
    frame.getByRole("heading", { name: "Appendix draft!" }),
  ).toBeVisible();
  await author.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer Markdown headers keep the leading switch at both widths in ${theme}`, async ({
    page,
  }) => {
    const evidence = process.env.CATALEX_MARKDOWN_MODE_SCREENSHOTS;
    const writing = page.locator('[data-reviewer-workspace="writing"]');
    const divider = page.getByRole("separator", {
      name: "Resize review writing pane",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
    await page.getByRole("tab", { name: "Artisan" }).click();
    await page.locator('[data-sidebar-file-id="appendix.md"]').click();
    await expect(page.locator("html")).toHaveClass(
      new RegExp(`\\b${theme}\\b`),
    );

    for (const size of ["wide", "narrow"]) {
      if (size === "narrow") {
        const { x, y, width } = (await divider.boundingBox())!;
        await page.mouse.move(x + width / 2, y + 160);
        await page.mouse.down();
        await page.mouse.move(1380, y + 160, { steps: 12 });
        await page.mouse.up();
      }
      for (const mode of ["Source", "Reading"] as const) {
        const header = writing.getByTestId(
          mode === "Source"
            ? "markdown-editor-toolbar"
            : "markdown-preview-toolbar",
        );
        const control =
          size === "wide"
            ? header.getByRole("group", { name: "Markdown view" })
            : header.getByRole("button", { name: `Markdown view: ${mode}` });
        await expect(control).toBeVisible();
        await expect(async () => {
          const headerBox = (await header.boundingBox())!;
          const controlBox = (await control.boundingBox())!;
          expect(controlBox.x - headerBox.x).toBeCloseTo(8, 0);
        }).toPass();
        if (evidence) {
          await page.mouse.move(0, 0);
          await header.screenshot({
            path: `${evidence}/reviewer-${theme}-${size}-${mode.toLowerCase()}.png`,
            animations: "disabled",
          });
        }
        const next = mode === "Source" ? "Reading" : "Source";
        if (size === "wide") {
          await expect(control.getByRole("button")).toHaveText(["", "", ""]);
          await control
            .getByRole("button", { name: next, exact: true })
            .click();
        } else {
          await control.click();
          await expect(page.getByRole("menuitemradio")).toHaveText([
            "Source",
            "Live",
            "Reading",
          ]);
          await page
            .getByRole("menuitemradio", { name: next, exact: true })
            .click();
        }
      }
    }
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer sidebar shares rows and protects reviewed paths in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all&many");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const row = (id: string) =>
      sidebar.locator(`[data-sidebar-file-id="${encodeURIComponent(id)}"]`);
    const paper = row("paper.pdf");
    await expect(page.locator("html")).toHaveClass(
      new RegExp(`\\b${theme}\\b`),
    );
    await expect(paper).toBeHidden();
    await page.evaluate(async () => {
      const storePath = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(storePath);
      useDocumentStore.setState({ folders: ["drafts", "supplementary"] });
    });
    const navigation = sidebar.getByRole("navigation", {
      name: "Review steps",
    });
    await navigation
      .getByRole("button", { name: "Assessment", exact: true })
      .click();
    const stage = navigation.getByRole("button", {
      name: "Assessment",
      exact: true,
    });
    await expect.poll(async () => (await stage.boundingBox())?.height).toBe(32);
    await expect(stage.locator(".lucide-gauge")).toBeVisible();
    await expect(
      navigation.getByRole("button", {
        name: /Collapse Assessment|Set scales/,
      }),
    ).toHaveCount(0);

    await sidebar
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    await expect(
      sidebar.getByRole("switch", { name: "Enable comments" }),
    ).toBeVisible();
    await expect(
      sidebar.getByRole("switch", { name: "Show in preview" }),
    ).toHaveCount(0);
    await page.mouse.move(5, 5);
    await sidebar.screenshot({
      path: resolve(sidebarScreenshots, `reviewer-guided-${theme}.png`),
      animations: "disabled",
    });

    await sidebar.getByRole("tab", { name: "Artisan", exact: true }).click();
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(paper.getByText("Main", { exact: true })).toBeVisible();
    await expect(paper.locator('[data-slot="badge"]')).toHaveCount(0);
    await row("notes.md").click();
    await expect(row("notes.md")).toHaveAttribute("aria-current", "true");
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(
      page.locator('[data-reviewer-workspace="writing"] .cm-content'),
    ).toContainText("Supporting notes");
    await page.mouse.move(5, 5);
    await sidebar.screenshot({
      path: resolve(sidebarScreenshots, `reviewer-freeform-${theme}.png`),
      animations: "disabled",
    });

    if (theme === "dark") return;
    const menu = page.getByRole("menu");
    await row("notes.md").click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeEnabled();
    await menu.screenshot({
      path: resolve(sidebarScreenshots, "reviewer-menu-normal.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    const folder = sidebar.locator('[data-sidebar-folder-id="supplementary"]');
    for (const [item, name] of [
      [paper, "reviewed"],
      [folder, "ancestor"],
    ] as const) {
      await item.click({ button: "right" });
      const rename = menu.getByRole("menuitem", { name: "Rename" });
      const trash = menu.getByRole("menuitem", { name: "Move to Trash" });
      await expect(rename).toBeDisabled();
      await expect(trash).toBeDisabled();
      await expect(trash).toHaveAttribute("aria-description", "Under review");
      await rename.locator("..").hover();
      await expect(
        page.getByRole("tooltip", { name: "Under review" }),
      ).toBeVisible();
      await menu.screenshot({
        path: resolve(sidebarScreenshots, `reviewer-menu-${name}.png`),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      const box = (await item.boundingBox())!;
      const target = (await sidebar
        .locator('[data-sidebar-folder-id="drafts"]')
        .boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + 60, target.y + target.height / 2, {
        steps: 12,
      });
      await page.mouse.up();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(item).toBeVisible();
      await expect(
        sidebar.locator('[data-sidebar-folder-id="drafts"]'),
      ).toHaveAttribute("aria-expanded", "false");
    }
    await folder.click();
    await expect(
      row(
        "supplementary/extra_ablations_router_sparsity_sweep_and_seed_variance_v1.pdf",
      ).getByText("2", { exact: true }),
    ).toBeVisible();
  });

  test(`Files list tints selected and hovered reviewed rows in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await expect(page.locator("html")).toHaveAttribute(
      "data-ui-theme",
      "modern",
    );
    await page.getByRole("combobox", { name: "Viewed file" }).click();
    await page.getByRole("option", { name: "Configure files" }).click();
    const dialog = page.getByRole("dialog", { name: "Files to Review" });
    await dialog.getByRole("combobox", { name: "Add file" }).click();
    await page
      .getByRole("option", { name: "supplement.pdf", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("tab", { name: "Artisan", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-ui-theme",
      "classic",
    );
    const paper = page.locator('[data-sidebar-file-id="paper.pdf"]');
    const supplement = page.locator('[data-sidebar-file-id="supplement.pdf"]');
    const notes = page.locator('[data-sidebar-file-id="notes.md"]');
    await notes.click();
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(supplement).not.toHaveAttribute("aria-current", "true");
    await expect(notes).toHaveClass(/\bbg-sidebar-accent\b/);

    const [selected, edge, hovered] = await page.evaluate(
      (color) => {
        const sample = document.createElement("span");
        document.body.append(sample);
        const colors = [10, 28, 6].map((alpha) => {
          sample.style.color = `color-mix(in srgb, ${color} ${alpha}%, transparent)`;
          return getComputedStyle(sample).color;
        });
        sample.remove();
        return colors;
      },
      theme === "light" ? "#0369a1" : "#38bdf8",
    );
    const paint = (row: Locator, property: string) =>
      row.evaluate(
        (element, property) =>
          getComputedStyle(element).getPropertyValue(property),
        property,
      );
    expect(await paint(notes, "background-color")).not.toBe(selected);
    expect(await paint(paper, "border-radius")).toBe(
      await paint(notes, "border-radius"),
    );
    await paper.hover();
    await expect.poll(() => paint(paper, "background-color")).toBe(selected);
    await expect
      .poll(() => paint(paper, "box-shadow"))
      .toBe(`${edge} 0px 0px 0px 1px inset`);
    await supplement.hover();
    await expect
      .poll(() => paint(supplement, "background-color"))
      .toBe(hovered);
    await expect.poll(() => paint(paper, "background-color")).toBe(selected);
    await page.screenshot({
      path: resolve("../../output/worker-reports/508", `files-${theme}.png`),
      animations: "disabled",
    });
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Freeform edits notes without an assistant in every pane view in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    const project = page.getByTestId("reviewer-project");
    const freeform = project.getByRole("tab", { name: "Artisan" });
    await expect(freeform).toHaveAttribute("title", /No assistant/);
    await freeform.click();
    await expect(freeform).toBeEnabled();
    const notes = project.locator('[data-sidebar-file-id="notes.md"]');
    await notes.click();
    const editor = project.locator(
      '[data-reviewer-workspace="writing"] .cm-content',
    );
    const paper = project.getByTestId("pdf-scroll-container");
    const view = (name: string) =>
      project.getByRole("tab", { name, exact: true });
    const screenshotDir = resolve("../../output/worker-reports/519-b");
    await expect(editor).toBeEditable();
    await editor.fill(
      "Supporting notes\n\nA note written without the assistant.",
    );
    await expect(editor).toContainText("A note written without the assistant.");
    await expect(
      project.getByRole("button", { name: "Outline" }),
    ).toBeVisible();
    await expect(project.getByRole("button", { name: "Rewind" })).toHaveCount(
      0,
    );

    for (const layout of ["Split", "Paper", "Review"]) {
      await view(layout).click();
      await expect(
        project.locator("[data-workspace-layout-animating]"),
      ).toHaveAttribute("data-workspace-layout-animating", "false");
      await expect(editor).toBeVisible({ visible: layout !== "Paper" });
      await expect(paper).toBeVisible({ visible: layout !== "Review" });
      if (layout !== "Review") {
        await expect(
          paper.locator("canvas[data-pdf-rendered-scale]").first(),
        ).toBeVisible();
      }
      await expect(
        project.locator(
          "[data-chat-drawer-panel], [data-panel-id='reviewer-chat'], [data-sidebar-section='sessions']",
        ),
      ).toHaveCount(0);
      await expect(
        project.getByRole("button", {
          name: /send.*to chat|agent permissions|writing permissions/i,
        }),
      ).toHaveCount(0);
      await page.mouse.move(5, 5);
      await project.screenshot({
        path: resolve(screenshotDir, `${theme}-${layout.toLowerCase()}.png`),
        animations: "disabled",
      });
    }

    await view("Split").click();
    await notes.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeEnabled();
    await expect(
      menu.getByRole("menuitem", { name: "Send to chat" }),
    ).toHaveCount(0);
    if (theme === "light") {
      await menu.screenshot({
        path: resolve(screenshotDir, "file-context-menu.png"),
        animations: "disabled",
      });
    }
    await page.keyboard.press("Escape");
    await view("Duet").click();
    await expect(
      project.getByRole("button", { name: "Review rounds" }),
    ).toBeVisible();
  });
}

const gitScreenshots = resolve("../../output/worker-reports/516-a");
const modeScreenshots = resolve("../../output/worker-reports/516-c");
const reviewerTitlebarScreenshots = resolve(
  "../../output/worker-reports/526-a",
);

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer titlebar follows sidebar width in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    const bar = page.locator("[data-workspace-titlebar]");
    const git = bar.locator("[data-git-actions-control]");
    const gitGroup = bar.locator("[data-workspace-header-git]");
    const stage = bar.locator("[data-review-stage-title]");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const resize = page.getByRole("separator", { name: "Resize sidebar" });
    const resolveControl = bar.getByRole("group", {
      name: "Git conflict files",
    });
    const width = async (target: Locator) =>
      (await target.boundingBox())?.width ?? null;
    const screenshot = (target: Locator, name: string) =>
      target.screenshot({
        path: resolve(reviewerTitlebarScreenshots, `${theme}-${name}.png`),
        animations: "disabled",
      });

    for (const [gitState, label] of [
      ["ready", "Commit"],
      ["push", "Push"],
      ["conflict", "Abort merge"],
    ] as const) {
      await page.goto(
        `/?debug=reviewer-workspace&demo=all&many&git=${gitState}`,
      );
      if (gitState === "ready") {
        await sidebar
          .getByRole("button", { name: "Free Discussion", exact: true })
          .click();
        await expect(stage).toHaveText("Free Discussion");
        await page.mouse.move(4, 4);
        await screenshot(sidebar, "free-discussion-sidebar");
        await sidebar.getByRole("tab", { name: "Artisan" }).click();
      }
      await expect(
        git.getByRole("button", { name: label, exact: true }),
      ).toBeEnabled();
      await expect(stage).toHaveCount(0);
      const nextFile = bar.getByRole("button", {
        name: "Next file",
        exact: true,
      });
      if (gitState === "conflict") await expect(nextFile).toBeHidden();
      else await expect(nextFile).toBeEnabled();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });

      for (const [size, pixels, key] of [
        ["minimum", 200, "Home"],
        ["default", 240, ""],
        ["wide", 420, "End"],
      ] as const) {
        if (key) await resize.press(key);
        else await resize.dblclick();
        await expect.poll(() => width(sidebar)).toBe(pixels);
        await expect(git).toHaveAttribute(
          "data-git-actions-compact",
          String(size === "minimum"),
        );
        if (gitState === "conflict") await expect(resolveControl).toBeVisible();

        const measure = async (state: string) => {
          const controls = await width(gitGroup.locator(".."));
          expect(controls).not.toBeNull();
          if (gitState !== "conflict")
            expect(controls!).toBeLessThanOrEqual(pixels);
          console.log(
            "526-a",
            JSON.stringify({
              theme,
              size,
              pixels,
              label: state,
              controls,
              gitCompact: !(await git
                .locator(".git-actions-label")
                .isVisible()),
            }),
          );
        };
        await measure(label);
        if (gitState !== "push") {
          await page.mouse.move(4, 4);
          await resize.blur();
          await expect(
            page.getByRole("tooltip", {
              name: "Double-click to reset sidebar width",
            }),
          ).toBeHidden();
          await screenshot(bar, `freeform-${size}-${gitState}`);
        }
      }
    }

    await page.goto("/?debug=reviewer-workspace&git=ready&externalEditors");
    await sidebar.getByRole("tab", { name: "Artisan" }).click();
    await expect(
      bar.getByRole("button", { name: "Open in Finder" }),
    ).toBeVisible();
    await resize.dblclick();
    await expect.poll(() => width(sidebar)).toBe(240);
    await expect(git).toHaveAttribute("data-git-actions-compact", "true");
    await resize.press("End");
    await expect(git).toHaveAttribute("data-git-actions-compact", "false");
    await resize.press("Home");
    await expect(git).toHaveAttribute("data-git-actions-compact", "true");

    await bar.getByRole("button", { name: "Hide right sidebar" }).click();
    await expect(git).toHaveAttribute("data-git-actions-compact", "false");
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(git).toHaveAttribute("data-git-actions-compact", "false");
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer compacts before clipping title-bar text in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    const bar = page.locator("[data-workspace-titlebar]");
    const git = bar.locator("[data-git-actions-control]");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const widths = [800, 1000, 1200, 1440] as const;

    const check = async (name: string, width: number, conflict: boolean) => {
      const compact =
        (await git.getAttribute("data-git-actions-compact")) === "true";
      if (width === 1440) expect(compact).toBe(false);
      await expect(git.locator(".git-actions-label")).toBeVisible({
        visible: conflict || !compact,
      });
      const sizes = await bar.evaluate((element) => {
        const width = (selector: string) =>
          element.querySelector(selector)?.getBoundingClientRect().width ??
          null;
        const text = Array.from(
          element.querySelectorAll(":scope > :not([inert]) .truncate"),
        ).map((node) => ({
          text: node.textContent,
          width: node.getBoundingClientRect().width,
          clipped: node.scrollWidth > node.clientWidth,
        }));
        return {
          title: width("[data-review-stage-title]"),
          status: width("[data-review-stage-status]"),
          text,
        };
      });
      if (!compact)
        expect(sizes.text.every(({ clipped }) => !clipped)).toBe(true);
      console.log("526-b", JSON.stringify({ theme, name, compact, ...sizes }));
      await page.mouse.move(4, 4);
      await bar.screenshot({
        path: resolve(
          "../../output/worker-reports/526-b",
          `${theme}-${name}.png`,
        ),
        animations: "disabled",
      });
    };

    for (const state of ["ready", "conflict"] as const) {
      const conflict = state === "conflict";
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/?debug=reviewer-workspace&demo=all&many&git=${state}`);
      if (!conflict)
        await sidebar.getByRole("tab", { name: "Artisan" }).click();
      await expect(
        git.getByRole("button", {
          name: conflict ? "Abort merge" : "Commit",
          exact: true,
        }),
      ).toBeEnabled();
      await bar.getByRole("button", { name: "Hide right sidebar" }).click();
      await expect(sidebar).toBeHidden();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await check(`folded-freeform-${state}-${width}`, width, conflict);
      }
    }
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer uses shared Git actions and file marks in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      "/?debug=reviewer-workspace&demo=all&many&git=ready&externalEditors",
    );
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const titlebar = page.locator("[data-workspace-titlebar]");
    const control = titlebar.locator("[data-git-actions-control]");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const screenshot = (name: string, target: Locator) =>
      target.screenshot({
        path: resolve(gitScreenshots, `${theme}-${name}.png`),
        animations: "disabled",
      });

    const guided = sidebar.getByRole("tab", { name: "Duet" });
    const freeform = sidebar.getByRole("tab", { name: "Artisan" });
    const checkpoint = titlebar.getByRole("button", {
      name: "Save checkpoint",
    });
    const rewind = titlebar.getByRole("button", { name: "Rewind" });
    const conflictViews = page.locator(
      "[data-git-conflict-panel], [aria-label='File conflict versions']",
    );
    await expect(guided).toHaveAttribute("aria-selected", "true");
    await expect(titlebar.getByText("Summary", { exact: true })).toBeVisible();
    await expect(control).toHaveCount(0);
    await expect(checkpoint).toHaveCount(0);
    await expect(rewind).toHaveCount(0);
    await expect(
      titlebar.getByRole("group", { name: "Git conflict files" }),
    ).toHaveCount(0);
    await expect(titlebar.getByLabel("Conflicted file")).toHaveCount(0);
    await expect(conflictViews).toHaveCount(0);
    await expect(
      titlebar.getByRole("button", { name: "Open in Finder" }),
    ).toBeVisible();
    await titlebar.screenshot({
      path: resolve("../../output/worker-reports/533-a", `guided-${theme}.png`),
      animations: "disabled",
    });

    await freeform.click();
    await expect(
      control.getByRole("button", { name: "Commit", exact: true }),
    ).toBeEnabled();
    await expect(checkpoint).toHaveCount(0);
    await expect(rewind).toHaveCount(0);
    await page.getByRole("separator", { name: "Resize sidebar" }).press("End");
    const notes = sidebar.locator('[data-sidebar-file-id="notes.md"]');
    await expect(notes.getByText("+3", { exact: true })).toBeVisible();
    await expect(notes.getByText("-1", { exact: true })).toBeVisible();
    await notes.click();
    await expect(
      page.locator('[data-reviewer-workspace="writing"] .cm-gitChangeGutter'),
    ).toBeVisible();
    await page.mouse.move(4, 4);
    await titlebar.screenshot({
      path: resolve(
        "../../output/worker-reports/533-a",
        `freeform-${theme}.png`,
      ),
      animations: "disabled",
    });
    await screenshot(
      "freeform-files",
      sidebar.locator('[data-sidebar-section="files"]'),
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await control.getByRole("button", { name: "More git actions" }).click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Git history…" }),
    ).toBeVisible();
    await screenshot("menu", menu);
    await menu.getByRole("menuitem", { name: "Git history…" }).click();
    const history = page.getByRole("dialog", { name: "Git history" });
    await expect(
      history.getByText("Import paper and supporting notes"),
    ).toBeVisible();
    await expect(history.getByRole("combobox", { name: "Branch" })).toHaveText(
      "main",
    );
    await screenshot("history", history);

    await page.evaluate(() =>
      localStorage.setItem(
        "catalex-reviewer-workspace:reviewer-project-fixture",
        "guided",
      ),
    );
    await page.goto(
      "/?debug=reviewer-workspace&demo=all&many&git=conflict&externalEditors",
    );
    await expect(freeform).toHaveAttribute("aria-selected", "true");
    await expect(guided).toBeDisabled();
    await expect(
      control.getByRole("button", { name: "Abort merge" }),
    ).toBeEnabled();
    await expect(
      titlebar.getByRole("group", { name: "Git conflict files" }),
    ).toBeVisible();
    await guided.hover();
    const hint = page.getByRole("tooltip", {
      name: "Finish or abort the merge first",
    });
    await expect(hint).toBeVisible();
    await page.screenshot({
      path: resolve(modeScreenshots, `${theme}-merge.png`),
      clip: { x: 0, y: 0, width: 1440, height: 140 },
      animations: "disabled",
    });

    await page.goto("/?debug=git-actions&workspace");
    const author = page.locator("[data-workspace-titlebar]");
    await expect(
      author.getByRole("button", { name: "Commit", exact: true }),
    ).toBeEnabled();
    await page.locator("html").evaluate((root, appearance) => {
      root.classList.toggle("dark", appearance === "dark");
    }, theme);
    await page.mouse.move(4, 4);
    await screenshot("author-titlebar", author);
  });
}

test("Reviewer shows the shared merge state with conflict marks in Files", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&git=conflict");
  const control = page.locator("[data-git-actions-control]");
  await expect(
    control.getByRole("button", { name: "Abort merge" }),
  ).toBeEnabled();
  await expect(page.getByRole("tab", { name: "Artisan" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const notes = page.locator('[data-sidebar-file-id="notes.md"]');
  await expect(notes).toHaveAttribute("data-git-conflicted", "true");
  await notes.click();
  const writing = page.locator('[data-reviewer-workspace="writing"]');
  await expect(
    writing.locator('[data-git-conflict-panel="true"]'),
  ).toBeVisible();
  await expect(writing.locator(".cm-gitConflictMerge")).toBeVisible();
});

for (const [operation, theme] of [
  ["merge", "light"],
  ["rebase", "dark"],
] as const) {
  test(`Files uses ordinary row colors during a ${operation} and restores reviewed colors afterward`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto(
      `/?debug=reviewer-workspace&demo=all&git=external${operation === "rebase" ? "&rebase" : ""}`,
    );
    await page.getByRole("combobox", { name: "Viewed file" }).click();
    await page.getByRole("option", { name: "Configure files" }).click();
    const filesDialog = page.getByRole("dialog", { name: "Files to Review" });
    await filesDialog.getByRole("combobox", { name: "Add file" }).click();
    await page.getByRole("option", { name: "proofs.pdf", exact: true }).click();
    await filesDialog
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await page.getByRole("tab", { name: "Artisan", exact: true }).click();

    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const row = (path: string) =>
      sidebar.locator(`[data-sidebar-file-id="${path}"]`);
    const paper = row("paper.pdf");
    const notes = row("notes.md");
    const proofs = row("proofs.pdf");
    const supplement = row("supplement.pdf");
    const main = paper.getByText("Main", { exact: true });
    const colors = (file: Locator) =>
      file.evaluate((element) => ({
        filename: getComputedStyle(
          element.querySelector("[data-sidebar-row-icon] + span")!,
        ).color,
        icon: getComputedStyle(
          element.querySelector("[data-sidebar-row-icon] svg")!,
        ).color,
      }));
    await expect(main).toBeVisible();
    const reviewed = await colors(paper);
    await expect.poll(() => colors(proofs)).toEqual(reviewed);
    expect(reviewed).not.toEqual(await colors(supplement));

    await page.evaluate(() =>
      window.__reviewerRoundHarness!.startGitOperation(),
    );
    const abort = page.getByRole("button", {
      name: `Abort ${operation}`,
      exact: true,
    });
    await expect(abort).toBeEnabled();
    await expect(paper).toHaveAttribute("data-git-conflicted", "true");
    await expect(notes).toHaveAttribute("data-git-conflicted", "true");
    await expect(proofs).not.toHaveAttribute("data-git-conflicted", "true");
    await expect.poll(() => colors(paper)).toEqual(await colors(notes));
    await expect.poll(() => colors(proofs)).toEqual(await colors(supplement));
    await expect(main).toHaveCount(0);

    await proofs.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Rename" })).toBeDisabled();
    await page.keyboard.press("Escape");
    page.once("dialog", (dialog) => dialog.accept());
    await abort.click();
    await expect(abort).toHaveCount(0);
    await expect(main).toBeVisible();
    await expect.poll(() => colors(paper)).toEqual(reviewed);
    await expect.poll(() => colors(proofs)).toEqual(reviewed);
  });
}

for (const operation of ["merge", "rebase"] as const) {
  test(`Freeform resolves text, add/add, and reviewed PDF conflicts during a ${operation}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem(
        "catalex-reviewer-workspace:reviewer-project-fixture",
        "freeform",
      );
    });
    const rebasing = operation === "rebase";
    await page.goto(
      `/?debug=reviewer-workspace&demo=all&git=conflict${rebasing ? "&rebase" : ""}`,
    );
    const guided = page.getByRole("tab", { name: "Duet" });
    await expect(guided).toBeDisabled();
    await expect(guided).toHaveAttribute(
      "title",
      `Finish or abort the ${operation} first`,
    );
    const writing = page.locator('[data-reviewer-workspace="writing"]');
    const reading = page.locator('[data-reviewer-workspace="paper"]');
    const pages = reading.getByRole("group", { name: "PDF pages" });
    const navigation = page.getByRole("group", { name: "Git conflict files" });
    const next = navigation.getByRole("button", {
      name: "Next conflicted file",
    });
    const previous = navigation.getByRole("button", {
      name: "Previous conflicted file",
    });
    const textConflict = writing.locator('[data-git-conflict-panel="true"]');
    const wholeFile = page.getByRole("region", {
      name: "File conflict versions",
    });
    const ancestor = wholeFile.getByRole("region", {
      name: "Common ancestor version",
    });
    const current = wholeFile.getByRole("region", { name: "Current version" });
    const incoming = wholeFile.getByRole("region", {
      name: "Incoming version",
    });
    const title = page.getByRole("combobox", { name: "Writing file" });
    const home = page.getByRole("button", { name: "Close project" });
    const viewSwitch = page.getByRole("tablist", {
      name: "Workspace view mode",
    });
    const expectFullWidthEditor = async () =>
      expect
        .poll(() =>
          writing.evaluate(
            (panel) =>
              panel.getBoundingClientRect().width /
              panel.closest("[data-panel-group]")!.getBoundingClientRect()
                .width,
          ),
        )
        .toBeGreaterThan(0.99);

    await expect(navigation.getByRole("status")).toHaveAttribute(
      "aria-label",
      /3 unresolved Git files/,
    );
    await next.click();
    await expect(textConflict).toBeVisible();
    await expect(reading).toBeHidden();
    await expectFullWidthEditor();
    await expect(viewSwitch).toBeHidden();
    await expect(
      page.getByRole("combobox", { name: "Viewed file" }),
    ).toBeHidden();
    const homeBox = (await home.boundingBox())!;
    expect(
      (await navigation.boundingBox())!.x - homeBox.x - homeBox.width,
    ).toBeCloseTo(8, 0);
    await expect(wholeFile).toHaveCount(0);
    await textConflict
      .getByRole("button", { name: "Use All Incoming" })
      .click();
    await expect(textConflict).toBeHidden();

    await expect(current).toContainText("Current appendix.md");
    await expect(incoming).toContainText("Incoming appendix.md");
    await expect(ancestor).toHaveCount(0);
    await expect(reading).toBeHidden();
    const group = wholeFile.locator(":scope > [data-panel-group]");
    await expect(group).toHaveCount(1);
    await expect(group.locator("[data-panel-group]")).toHaveCount(0);
    await expect
      .poll(async () => {
        const [left, right, workspace] = await Promise.all([
          current.boundingBox(),
          incoming.boundingBox(),
          group.boundingBox(),
        ]);
        if (!left || !right || !workspace) return 0;
        return (left.width + right.width) / workspace.width;
      })
      .toBeGreaterThan(0.97);
    await expect
      .poll(async () =>
        Math.abs(
          (await current.boundingBox())!.width -
            (await incoming.boundingBox())!.width,
        ),
      )
      .toBeLessThanOrEqual(2);
    await expect(
      group.locator("[data-panel-resize-handle-enabled='true']"),
    ).toHaveCount(0);
    await current
      .getByRole("button", { name: "Accept current", exact: true })
      .click();

    await expect(title).toContainText("paper.pdf");
    await expect(
      page.getByLabel("Conflicted file", { exact: true }),
    ).toHaveCount(0);
    const resolveBounds = (await navigation.boundingBox())!;
    expect(resolveBounds.x + resolveBounds.width).toBeLessThanOrEqual(
      (await title.boundingBox())!.x,
    );
    await expect(current).toContainText("PDF file");
    await expect(incoming).toContainText("PDF file");
    for (const pane of [ancestor, current, incoming])
      await expect(
        pane.locator('[data-page-number="1"] [data-pdf-page-canvas]'),
      ).toBeVisible();
    const cards = [ancestor, current, incoming].map((pane) =>
      pane.locator("xpath=ancestor::*[@data-workspace-panel-screen][1]"),
    );
    await expect(async () => {
      const [left, middle, right, workspace] = await Promise.all([
        ...cards.map((card) => card.boundingBox()),
        group.boundingBox(),
      ]);
      if (!left || !middle || !right || !workspace)
        throw new Error("Expected three visible workspace cards");
      expect(Math.abs(middle.x - left.x - left.width - 8)).toBeLessThanOrEqual(
        1,
      );
      expect(
        Math.abs(right.x - middle.x - middle.width - 8),
      ).toBeLessThanOrEqual(1);
      for (const card of [left, middle, right]) {
        expect(Math.abs(card.width - middle.width)).toBeLessThanOrEqual(2);
        expect(Math.abs(card.y - workspace.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(card.height - workspace.height)).toBeLessThanOrEqual(2);
      }
    }).toPass();
    await expect(cards[0]).toHaveCSS("outline-style", "none");
    await expect(reading).toBeHidden();
    await expect(previous).toBeDisabled();
    await expect(next).toBeDisabled();
    await incoming
      .getByRole("button", { name: "Accept incoming", exact: true })
      .click();
    await expect(wholeFile).toBeHidden();
    await expect(title).toContainText("paper.pdf");
    await expect(
      writing.getByRole("group", { name: "PDF pages" }),
    ).toContainText("1/8");
    await expectFullWidthEditor();
    await expect(reading).toBeHidden();
    await expect(viewSwitch).toBeHidden();
    await expect(navigation).toBeHidden();

    const finishAction = page.getByRole("button", {
      name: rebasing ? "Continue rebase" : "Finish merge",
      exact: true,
    });
    await expect(guided).toBeDisabled();
    await finishAction.click();
    if (!rebasing) {
      const finish = page.getByRole("dialog", { name: "Finish merge" });
      await expect(finish).toBeVisible();
      await expect(finish.getByText("3 files included")).toBeVisible();
      await finish.getByTestId("git-commit-submit").click();
      await expect(finish).toBeHidden();
    }
    await expect(finishAction).toBeHidden();
    await expect(guided).toBeEnabled();
    await expect(reading).toBeVisible();
    await expect(pages).toContainText("1/8");
    await expect(
      viewSwitch.getByRole("tab", { name: "Split" }),
    ).toHaveAttribute("aria-selected", "true");
  });
}

for (const outcome of [
  "same files",
  "missing files",
  "no reviewed files",
] as const) {
  test(`finishing a merge restores Reviewer with ${outcome}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const remove =
      outcome === "same files" ? "" : "&removeAfterMerge=paper.pdf,notes.md";
    await page.goto(
      `/?debug=reviewer-workspace&demo=all&git=external${remove}`,
    );
    const viewed = page.getByRole("combobox", { name: "Viewed file" });
    const writing = page.getByRole("combobox", { name: "Writing file" });
    const view = page.getByRole("tablist", { name: "Workspace view mode" });
    const filesDialog = page.getByRole("dialog", { name: "Files to Review" });
    if (outcome !== "no reviewed files") {
      await viewed.click();
      await page.getByRole("option", { name: "Configure files" }).click();
      await filesDialog.getByRole("combobox", { name: "Add file" }).click();
      await page
        .getByRole("option", { name: "supplement.pdf", exact: true })
        .click();
      await filesDialog
        .getByRole("button", { name: "Save", exact: true })
        .click();
    }
    await page.getByRole("tab", { name: "Artisan", exact: true }).click();
    await page.locator('[data-sidebar-file-id="notes.md"]').click();
    await expect(writing).toContainText("notes.md");
    if (outcome === "same files") {
      await page
        .getByRole("button", { name: "Next file", exact: true })
        .click();
      await expect(viewed).toContainText("supplement.pdf");
      await view.getByRole("tab", { name: "Review", exact: true }).click();
    } else {
      await expect(viewed).toContainText("paper.pdf");
    }
    const setupHeading = page.getByRole("heading", { name: "Files to Review" });
    const showSidebar = page.getByRole("button", {
      name: "Show right sidebar",
    });
    if (outcome === "no reviewed files") {
      await page.getByRole("button", { name: "Hide right sidebar" }).click();
      await expect(showSidebar).toHaveAttribute("aria-expanded", "false");
    }
    await page.evaluate(() =>
      window.__reviewerRoundHarness!.startGitOperation(),
    );
    await page.getByRole("button", { name: "Use All Incoming" }).click();
    await page
      .getByRole("button", { name: "Accept current", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Accept incoming", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Finish merge", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Finish merge" })
      .getByTestId("git-commit-submit")
      .click();

    if (outcome === "no reviewed files") {
      await expect(setupHeading).toBeVisible();
      await expect(filesDialog).toHaveCount(0);
      await expect(showSidebar).toHaveCount(0);
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
      await expect(page.getByText(/Could not open paper.pdf/)).toHaveCount(0);
      await page.getByRole("combobox", { name: "Add file" }).click();
      await page
        .getByRole("option", { name: "supplement.pdf", exact: true })
        .click();
      await page.getByRole("button", { name: "Start Review" }).click();
      await expect(setupHeading).toBeHidden();
      await expect(viewed).toContainText("supplement.pdf");
      await expect(showSidebar).toHaveAttribute("aria-expanded", "false");
    } else if (outcome === "missing files") {
      await expect(viewed).toContainText("supplement.pdf");
      await expect(writing).toContainText("proofs.pdf");
      await writing.click();
      await expect(page.getByRole("option").first()).toContainText(
        "proofs.pdf",
      );
      await page.keyboard.press("Escape");
      await expect(filesDialog).toBeHidden();
    } else {
      await expect(
        view.getByRole("tab", { name: "Review", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(writing).toContainText("notes.md");
      await view.getByRole("tab", { name: "Split", exact: true }).click();
      await expect(viewed).toContainText("supplement.pdf");
    }
  });
}

test("A merge started outside Reviewer switches Guided to Freeform and can be aborted", async ({
  page,
}, testInfo) => {
  const projectId = "reviewer-project-fixture";
  await page.goto("/?debug=reviewer-workspace&demo=all&git=external");
  const guided = page.getByRole("tab", { name: "Duet" });
  const freeform = page.getByRole("tab", { name: "Artisan" });
  const savedMode = () =>
    page.evaluate((id) => {
      const settings = JSON.parse(
        localStorage.getItem("catalex-settings") ?? "{}",
      );
      return settings.state?.workspacePreferencesByProject[id]?.mode;
    }, projectId);
  await freeform.click();
  await expect.poll(savedMode).toBe("artisan");
  await guided.click();
  await expect.poll(savedMode).toBe("duet");
  await page.reload();
  await expect(guided).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByText("Summary", { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => window.__reviewerRoundHarness!.startGitOperation());
  await expect(freeform).toHaveAttribute("aria-selected", "true");
  await expect(guided).toBeDisabled();
  await expect.poll(savedMode).toBe("duet");
  await page
    .getByRole("tablist", { name: "Workspace assistant mode" })
    .screenshot({
      path: testInfo.outputPath("forced-artisan.png"),
    });
  const calls = await page.evaluateHandle(async () => {
    const path = "/src/renderer/lib/desktop/bridge.ts";
    const { browserHarness } = await import(path);
    const harness = browserHarness();
    const invoke = harness.invoke.bind(harness);
    const commands: string[] = [];
    harness.invoke = (
      command: string,
      args: unknown,
      options: Record<string, unknown>,
    ) => {
      commands.push(command);
      return invoke(command, args, options);
    };
    return commands;
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Abort merge", exact: true }).click();
  await expect(guided).toBeEnabled();
  const gitCommands = await calls.jsonValue();
  expect(gitCommands).toContain("git_panel_abort_operation");
  expect(
    gitCommands.filter((command) => command.startsWith("history_")),
  ).toEqual([]);
  await expect(guided).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-git-actions-control]")).toHaveCount(0);
});

test("Git refresh alone reloads the reviewed PDF after checkout and reset", async ({
  page,
}, testInfo) => {
  const source = testInfo.outputPath("review-repo");
  const pdf = resolve(source, "paper.pdf");
  const example = (name: string) =>
    fileURLToPath(
      new URL(`../public/examples/${name}/main.pdf`, import.meta.url),
    );
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      source,
      "-c",
      "user.name=Review Test",
      "-c",
      "user.email=review@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]);
  await mkdir(source, { recursive: true });
  git("init", "-b", "main");
  await copyFile(example("paper-standard"), pdf);
  git("add", "paper.pdf");
  git("commit", "-m", "Original paper");
  git("checkout", "-b", "revision");
  await copyFile(example("book-standard"), pdf);
  git("commit", "-am", "Revised paper");
  git("checkout", "main");

  let missing = false;
  await page.route("**/examples/paper-standard/main.pdf", (route) =>
    missing
      ? route.abort()
      : route.fulfill({ path: pdf, contentType: "application/pdf" }),
  );
  await page.goto("/?debug=reviewer-workspace");
  const pages = page.getByRole("group", { name: "PDF pages" });
  const refresh = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event("catalex:git-stats-refresh")),
    );
  await expect(pages).toContainText("1/1");
  git("checkout", "revision");
  await refresh();
  await expect(pages).toContainText("1/8");
  await copyFile(example("paper-standard"), pdf);
  await refresh();
  await expect(pages).toContainText("1/1");
  git("restore", "--source=HEAD", "--staged", "--worktree", "--", "paper.pdf");
  await refresh();
  await expect(pages).toContainText("1/8");

  git("checkout", "-b", "without-paper");
  git("rm", "paper.pdf");
  git("commit", "-m", "Remove paper");
  git("checkout", "revision");
  git("checkout", "without-paper");
  missing = true;
  await refresh();
  await expect(page.getByRole("alert")).toContainText(
    "Could not open paper.pdf",
  );
  await expect(pages).toBeHidden();
});
