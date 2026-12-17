import { expect, type Locator, type Page, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { saveEvidence } from "./evidence";

async function openStandalonePdf(page: Page) {
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible({
    timeout: 30_000,
  });
  await page.evaluate(async () => {
    const { useDocumentStore: doc, getPdfBytes } = await import(
      /* @vite-ignore */ "/src/renderer/stores/document-store.ts"
    );
    const bytes = getPdfBytes("sample.tex");
    const host = (window as any).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = (command: string, args: any, ...rest: any[]) =>
      command === "plugin:fs|read_file" && args.path.endsWith("/paper.pdf")
        ? Promise.resolve(bytes)
        : invoke(command, args, ...rest);
    const file = {
      ...doc.getState().files.find((file: any) => file.id === "sample.tex"),
      id: "paper.pdf",
      name: "paper.pdf",
      relativePath: "paper.pdf",
      absolutePath: "/demo/paper.pdf",
      type: "pdf",
      content: "",
    };
    doc.setState({ files: [...doc.getState().files, file] });
    doc.getState().setActiveFile(file.id);
  });
  await expect(page.getByTestId("pdf-scroll-container")).toHaveCount(1);
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  await page.waitForTimeout(700);
}

async function selectPdfText(
  page: Page | Locator,
  passage: string,
  selectedText?: string,
) {
  const line = page
    .locator(".mupdf-text-layer text")
    .filter({ hasText: passage })
    .first();
  await line.scrollIntoViewIfNeeded();
  await page.getByTestId("pdf-scroll-container").focus();
  await line.evaluate((el, text) => {
    const range = document.createRange();
    if (text) {
      const node = el.firstChild!;
      const start = node.textContent!.indexOf(text);
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
    } else {
      range.selectNodeContents(el);
    }
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, selectedText ?? null);
}

async function addComment(page: Page, text: string) {
  await selectPdfText(page, "Your abstract here.");
  return saveSelectedPdfComment(page, text);
}

for (const theme of ["modern", "classic"]) {
  for (const appearance of ["light", "dark"]) {
    test(`Reviewer PDF highlights and notes share the palette in ${theme} ${appearance}`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(
        ({ theme, appearance }) => {
          localStorage.setItem("theme", appearance);
          localStorage.setItem("catalex-comment-demo-theme", appearance);
          localStorage.setItem(
            "catalex-settings",
            JSON.stringify({
              state: { modeThemes: { duet: theme, artisan: theme } },
              version: 0,
            }),
          );
        },
        { theme, appearance },
      );
      const capture = async (state: string) => {
        if (!process.env.CATALEX_REVIEWER_COMMENT_SCREENSHOTS) return;
        await saveEvidence(page, {
          path: fileURLToPath(
            new URL(
              `../../../output/playwright/486/${theme}-${appearance}-${state}.png`,
              import.meta.url,
            ),
          ),
          animations: "disabled",
        });
      };

      await page.goto("/?debug=reviewer-workspace&unlocatedSource");
      await page.getByRole("combobox", { name: "Viewed file" }).click();
      await page.getByRole("option", { name: "Configure files" }).click();
      const files = page.getByRole("dialog", { name: "Files to Review" });
      await files.getByRole("combobox", { name: "Add file" }).click();
      await page.getByRole("option", { name: "supplement.pdf" }).click();
      await files.getByRole("button", { name: "Save", exact: true }).click();
      await expect(files).toBeHidden();
      const html = page.locator("html");
      await expect(html).toHaveAttribute("data-ui-theme", theme);
      await expect(html).toHaveClass(new RegExp(appearance));
      const passage = "Your abstract here.";
      await selectPdfText(page, passage, passage);
      const toolbar = page.locator("[data-selection-toolbar]");
      const action = (name: string) =>
        toolbar.getByRole("button", { name, exact: true });
      const swatch = (color: string) => action(`Set color to ${color}`);
      const choose = async (color: string) => {
        await toolbar.hover();
        await swatch(color).press("Space");
        await expect(swatch(color)).toHaveAttribute("aria-pressed", "true");
      };
      const card = page.getByRole("dialog", {
        name: "PDF comment",
        exact: true,
      });
      const input = card.getByRole("textbox", { name: "Comment text" });
      const highlight = page.getByRole("button", {
        name: /^Show highlight H-/,
      });

      await choose("Yellow");
      // The selection is already a live badge in the chat beside the paper.
      await expect(action("Send to chat")).toHaveCount(0);
      for (const color of [
        "Yellow",
        "Orange",
        "Green",
        "Blue",
        "Pink",
        "Graphite",
      ])
        await expect(swatch(color)).toBeVisible();
      await page.mouse.move(5, 5);
      await capture("reviewer-selection-toolbar");
      await action("Highlight").press("Enter");
      await expect(highlight).toBeVisible();
      await expect(toolbar).toBeHidden();
      await expect(card).toHaveCount(0);
      await expect(highlight).toHaveClass(/border-amber-500\/70/);
      await capture("reviewer-note-less-highlight");

      await page
        .getByRole("button", { name: "Show comments: 1 human, 0 agent" })
        .click();
      const bar = page.locator("[data-comments-panel]");
      await expect(
        bar.getByRole("button", { name: "Go to comment H-1" }),
      ).toContainText("Highlight");
      await capture("reviewer-comments-bar");
      await bar.getByRole("button", { name: "Go to comment H-1" }).click();
      await choose("Green");
      await expect(highlight).toHaveCSS("--highlight-stroke", "#32aa7a");
      await action("Add comment").click();
      await input.fill("Check the validation split.");
      await card.getByRole("button", { name: "Save comment" }).click();
      await expect(card).toContainText("Check the validation split.");
      await expect(
        page.getByRole("button", {
          name: "Show human comment: Check the validation split.",
        }),
      ).toHaveCSS("--highlight-stroke", "#32aa7a");

      if (theme === "modern" && appearance === "light") {
        await page.evaluate(async () => {
          const storePath = "/src/renderer/stores/settings-store.ts";
          const { useSettingsStore } = await import(storePath);
          useSettingsStore.getState().setShowPdfComments(false);
        });
        const sidebar = page.getByRole("complementary", {
          name: "Review sidebar",
        });
        await sidebar
          .getByRole("button", { name: "Comments", exact: true })
          .click();
        const toggle = sidebar.getByRole("switch", { name: "Enable comments" });
        const note = page.getByRole("button", {
          name: "Show human comment: Check the validation split.",
        });
        await expect(note).toBeVisible();
        await toggle.click();
        await expect(note).toHaveCount(0);
        await toggle.click();
        await expect(note).toBeVisible();
        await sidebar
          .getByRole("button", { name: "Manage", exact: true })
          .click();
        const manager = page.getByRole("dialog", { name: "Manage comments" });
        await manager
          .getByRole("button", { name: "Expand comments in paper.pdf" })
          .click();
        await expect(
          manager.getByText("Check the validation split."),
        ).toBeVisible();
        await manager
          .getByRole("button", { name: "Close", exact: true })
          .click();
      }

      await page.getByRole("tab", { name: "Artisan", exact: true }).click();
      await page.locator('[data-sidebar-file-id="notes.md"]').click();
      const writing = page.locator('[data-reviewer-workspace="writing"]');
      await expect(writing.locator(".cm-content")).toContainText(
        "Supporting notes",
      );
      await page.locator('[data-sidebar-file-id="supplement.pdf"]').click();
      await expect(card).toHaveCount(0);
      await selectPdfText(page, passage, passage);
      await expect(action("Send to chat")).toHaveCount(0);
      await choose("Pink");
      await action("Highlight").press("Enter");
      await highlight.focus();
      await highlight.press("Enter");
      await action("Remove highlight").click();
      await action("Confirm delete highlight").click();
      await expect(highlight).toHaveCount(0);

      await selectPdfText(page, passage, passage);
      await choose("Blue");
      await action("Comment").press("Enter");
      await input.fill("Check this result against the supplement.");
      await card.getByRole("button", { name: "Save comment" }).click();
      await expect(card).toContainText(
        "Check this result against the supplement.",
      );
      await expect(writing.locator(".cm-content")).toContainText(
        "Supporting notes",
      );
      await expect(card.locator(".cm-inlineCommentCard")).toHaveCSS(
        "background-color",
        "rgb(45, 112, 170)",
      );
      await page.mouse.move(5, 5);
      await capture("reviewer-coloured-note");
      const note = page.getByRole("button", {
        name: "Show human comment: Check this result against the supplement.",
      });
      await note.focus();
      await note.press("Enter");
      const end = page.getByRole("button", { name: "Resize comment end" });
      await expect(end).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Resize comment start" }),
      ).toBeVisible();
      await capture("reviewer-note-resize");
      const handle = (await end.boundingBox())!;
      const destination = await page
        .locator(".mupdf-text-layer text")
        .filter({ hasText: passage })
        .first()
        .evaluate((text) => {
          const svg = text as SVGTextElement;
          const glyph = svg.getExtentOfChar(
            svg.textContent!.indexOf("Your") + 10,
          );
          const point = new DOMPoint(
            glyph.x + glyph.width / 2,
            glyph.y + glyph.height / 2,
          ).matrixTransform(svg.getScreenCTM()!);
          return { x: point.x, y: point.y };
        });
      await page.mouse.move(
        handle.x + handle.width / 2,
        handle.y + handle.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(destination.x, destination.y, { steps: 8 });
      await page.mouse.up();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const saved = JSON.parse(
              localStorage.getItem(
                "catalex-harness-comments:/tmp/reviewer-workspace-harness",
              ) ?? "{}",
            );
            return saved["supplement.pdf"]?.[0]?.pdf.text.length;
          }),
        )
        .toBeLessThan(passage.length);
      await note.focus();
      await note.press("Enter");
      await choose("Yellow");
      await expect(card.locator(".cm-inlineCommentCard")).toHaveCSS(
        "background-color",
        "rgb(234, 179, 8)",
      );

      await page.getByRole("tab", { name: "Duet", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Review point", exact: true })
        .fill("The paper presents and evaluates a document analysis method.");
      await page
        .getByRole("button", { name: "Check my draft", exact: true })
        .click();
      const messages = page.locator("[data-chat-messages]");
      const source = messages.getByRole("button", {
        name: "Show reference 1",
        exact: true,
      });
      const viewed = page.getByRole("combobox", { name: "Viewed file" });
      const temporary = page.locator("[data-pdf-reference-highlight]");
      const commentCount = () =>
        page.evaluate(() => {
          const saved = JSON.parse(
            localStorage.getItem(
              "catalex-harness-comments:/tmp/reviewer-workspace-harness",
            ) ?? "{}",
          ) as Record<string, unknown[]>;
          return Object.values(saved).flat().length;
        });
      const savedCount = await commentCount();
      await source.click();
      await expect(viewed).toContainText("paper.pdf");
      await expect(temporary).toBeInViewport();
      expect(await commentCount()).toBe(savedCount);
      await expect(card).toHaveCount(0);
      await page.mouse.move(5, 5);
      await capture("reviewer-assistant-source");

      await viewed.click();
      await page.getByRole("option", { name: /supplement\.pdf/ }).click();
      await expect(temporary).toHaveCount(0);
      const unlocated = messages.getByRole("button", {
        name: "Show reference 2",
        exact: true,
      });
      await expect(unlocated).toBeVisible();
      await unlocated.click();
      await expect(viewed).toContainText("paper.pdf");
      await expect(
        page.locator('[data-page-number="1"]').first(),
      ).toBeInViewport();
      const toast = page.locator("[data-sonner-toast]").filter({
        hasText: "Could not find this passage on page 1.",
      });
      await expect(toast).toBeVisible();
      await expect(temporary).toHaveCount(0);
      expect(await commentCount()).toBe(savedCount);

      if (theme === "modern" && appearance === "light") {
        await expect(toast).toHaveCSS("opacity", "1");
        await page
          .getByRole("complementary", { name: "Review sidebar" })
          .getByRole("button", { name: "Manage", exact: true })
          .click();
        await expect(
          page.getByRole("dialog", { name: "Manage comments" }),
        ).toBeVisible();
        await expect(toast).toHaveCSS("opacity", "1");
      }
    });
  }
}

test("Reviewer keeps both PDFs live and scopes selections and comments to each file", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=reviewer-workspace");
  const read = page.locator('[data-panel-id="reviewer-file"]');
  const write = page.locator('[data-panel-id="reviewer-editor"]');
  const passage = "Your abstract here.";
  const layer = (pane: Locator) =>
    pane.locator(".mupdf-text-layer text").filter({ hasText: passage }).first();
  await expect(layer(read)).toBeVisible();
  const original = await page.evaluate(async () => {
    const docPath = "/src/renderer/stores/document-store.ts";
    const cachePath = "/src/renderer/lib/mupdf/pdf-doc-cache.ts";
    const { useDocumentStore } = await import(docPath);
    const { getCachedDocument } = await import(cachePath);
    const state = useDocumentStore.getState();
    const paper = state.files.find((file: any) => file.id === "paper.pdf");
    const bytes = new Uint8Array(
      await (await fetch("/examples/paper-standard/main.pdf")).arrayBuffer(),
    );
    const host = (window as any).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    const pdfs = Array.from(
      { length: 7 },
      (_, index) => `working-${index + 1}.pdf`,
    );
    host.invoke = (command: string, args: any, ...rest: any[]) => {
      const index = pdfs.indexOf(args?.path?.split("/").at(-1));
      if (command === "plugin:fs|read_file" && index !== -1) {
        const distinct = new Uint8Array(bytes.length + index + 1);
        distinct.set(bytes);
        distinct.fill(32, bytes.length);
        return Promise.resolve(distinct);
      }
      return invoke(command, args, ...rest);
    };
    const files = pdfs.map((name) => ({
      ...paper,
      id: name,
      name,
      relativePath: name,
      absolutePath: `${state.projectRoot}/${name}`,
    }));
    const image = {
      ...files[0],
      id: "figure.svg",
      name: "figure.svg",
      relativePath: "figure.svg",
      type: "image",
      dataUrl:
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='60' height='40'%3E%3Crect width='60' height='40' fill='navy'/%3E%3C/svg%3E",
    };
    useDocumentStore.setState({ files: [...state.files, ...files, image] });
    const inspect = {
      paperId: () => getCachedDocument(bytes)?.docId,
      rightId: (index: number) => {
        const data = new Uint8Array(bytes.length + index);
        data.set(bytes);
        data.fill(32, bytes.length);
        return getCachedDocument(data)?.docId;
      },
    };
    (window as any).dualPdf = inspect;
    return inspect.paperId();
  });
  expect(original).toBeDefined();
  await page.getByRole("tab", { name: "Artisan", exact: true }).click();
  const switcher = page.getByRole("combobox", { name: "Writing file" });
  const open = async (name: string) => {
    await switcher.click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await open("figure.svg");
  const image = write.getByRole("img", { name: "figure.svg" });
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(60);
  for (let index = 1; index <= 7; index++) {
    await open(`working-${index}.pdf`);
    await expect(layer(write)).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (index) => !!(window as any).dualPdf.rightId(index),
          index,
        ),
      )
      .toBe(true);
  }
  expect(await page.evaluate(() => (window as any).dualPdf.paperId())).toBe(
    original,
  );
  await expect(layer(read)).toBeVisible();
  await expect(layer(write)).toBeVisible();

  const selection = () =>
    page.evaluate(async () => {
      const path = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(path);
      const state = useDocumentStore.getState();
      return {
        pdf: state.pdfSelectionContext?.pdf?.documentPath,
        comment: state.commentSelectionContext?.filePath,
      };
    });
  for (const [pane, other, path, note] of [
    [read, write, "paper.pdf", "Left note"],
    [write, read, "working-7.pdf", "Right note"],
  ] as const) {
    await selectPdfText(pane, passage);
    await expect.poll(async () => (await selection()).pdf).toBe(path);
    await saveSelectedPdfComment(page, note);
    await expect(
      pane.getByTestId("pdf-scroll-container").getByText(note, { exact: true }),
    ).toBeVisible();
    await expect(other.getByText(note, { exact: true })).toHaveCount(0);
    const highlight = pane.locator("[data-pdf-comment-highlight]").first();
    await highlight.evaluate((element) => (element as HTMLElement).click());
    await expect.poll(async () => (await selection()).comment).toBeUndefined();
    await expect(
      page
        .getByRole("dialog", { name: "PDF comment", exact: true })
        .getByRole("button", { name: /attach/i }),
    ).toHaveCount(0);
  }
  await selectPdfText(read, passage);
  await expect.poll(async () => (await selection()).pdf).toBe("paper.pdf");
  await expect.poll(async () => (await selection()).comment).toBeUndefined();
});

test("a standalone PDF highlight can be resized and retains color when its note is removed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openStandalonePdf(page);
  await selectPdfText(page, "Your abstract here.", "Your abstract here.");
  const toolbar = page.locator("[data-selection-toolbar]");
  await toolbar.hover();
  const orange = toolbar.getByRole("button", { name: "Set color to Orange" });
  await orange.press("Space");
  await expect(orange).toHaveAttribute("aria-pressed", "true");
  const viewport = page.getByTestId("pdf-scroll-container");
  const highlight = viewport.getByRole("button", {
    name: /^Show highlight H-/,
  });
  await expect(highlight).toHaveCount(0);
  await toolbar
    .getByRole("button", { name: "Highlight", exact: true })
    .press("Enter");
  await expect(highlight).toBeVisible();
  const label = await highlight.getAttribute("aria-label");
  const id = await highlight.getAttribute("data-pdf-comment-id");
  const line = page
    .locator(".mupdf-text-layer text")
    .filter({ hasText: "Your abstract here." })
    .first();
  await line.evaluate((element) =>
    element.scrollIntoView({ block: "center", inline: "nearest" }),
  );
  const pointAt = (offset: number) =>
    line.evaluate((element, offset) => {
      const text = element as SVGTextElement;
      const index = text.textContent!.indexOf("Your") + offset;
      const glyph = text.getExtentOfChar(index);
      const point = new DOMPoint(
        glyph.x + glyph.width / 2,
        glyph.y + glyph.height / 2,
      ).matrixTransform(text.getScreenCTM()!);
      return { x: point.x, y: point.y };
    }, offset);
  await highlight.focus();
  await highlight.press("Enter");
  await toolbar.hover();
  await expect(
    toolbar.getByRole("button", { name: "Set color to Orange" }),
  ).toHaveAttribute("aria-pressed", "true");
  const end = viewport.getByRole("button", { name: "Resize comment end" });
  await expect(end).toBeVisible();
  await expect(end).toHaveCSS("color", "rgb(237, 117, 63)");
  const box = (await end.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const destination = await pointAt(10);
  await page.mouse.move(destination.x, destination.y, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          Object.entries(localStorage)
            .filter(([key]) => key.startsWith("catalex-harness-comments:"))
            .flatMap(([, value]) => JSON.parse(value)["paper.pdf"] ?? [])
            .find((comment) => comment.id === id)?.pdf.text.length,
        id,
      ),
    )
    .toBeLessThan("Your abstract here.".length);
  await highlight.focus();
  await highlight.press("Enter");
  await toolbar
    .getByRole("button", { name: "Add comment", exact: true })
    .click();
  const card = page.getByRole("dialog", { name: "PDF comment", exact: true });
  const input = card.getByRole("textbox", { name: "Comment text" });
  const save = card.getByRole("button", { name: "Save comment", exact: true });
  await input.fill("PDF annotation");
  await save.click();
  await expect(card).toContainText("PDF annotation");
  await card.getByRole("button", { name: "Edit comment", exact: true }).click();
  await input.fill("");
  await save.click();
  await expect(highlight).toHaveAttribute("aria-label", label!);
  await expect(card).toHaveCount(0);
  const readHighlight = () =>
    page.evaluate(
      (id) =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith("catalex-harness-comments:"))
          .flatMap(([, value]) => JSON.parse(value)["paper.pdf"] ?? [])
          .find((comment) => comment.id === id),
      id,
    );
  await expect.poll(readHighlight).toMatchObject({ color: "orange", text: "" });
  const original = await readHighlight();
  await highlight.focus();
  await highlight.press("Enter");
  await toolbar
    .getByRole("button", { name: "Remove highlight", exact: true })
    .click();
  await expect(highlight).toBeVisible();
  expect(await readHighlight()).toMatchObject(original);
  await toolbar
    .getByRole("button", { name: "Confirm delete highlight", exact: true })
    .click();
  await expect(highlight).toHaveCount(0);
  await expect.poll(readHighlight).toBeUndefined();
  await viewport.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(highlight).toHaveAttribute("aria-label", label!);
  await expect.poll(readHighlight).toMatchObject(original);
});

async function saveSelectedPdfComment(page: Page, text: string) {
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const card = page.getByRole("dialog", { name: "PDF comment", exact: true });
  await card
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill(text);
  await card.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(card.getByText(text, { exact: true })).toBeVisible();
  return card;
}

test("standalone PDF handles resize a multiline highlight and keep its comment", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openStandalonePdf(page);
  const first = page
    .locator(".mupdf-text-layer text")
    .filter({ hasText: "Your abstract here." })
    .first();
  const second = page
    .locator(".mupdf-text-layer text")
    .filter({ hasText: "can compare learning methods" })
    .first();
  await first.scrollIntoViewIfNeeded();
  await page.getByTestId("pdf-scroll-container").focus();
  await first.evaluate((element) => {
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(
      element.firstChild!,
      5,
      element.nextElementSibling!.firstChild!,
      24,
    );
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await saveSelectedPdfComment(page, "Resize this passage");
  const start = page.getByRole("button", { name: "Resize comment start" });
  const end = page.getByRole("button", { name: "Resize comment end" });
  await expect(start).toBeVisible();
  await expect(end).toBeVisible();

  const read = () =>
    page.evaluate(() =>
      Object.entries(localStorage)
        .filter(([key]) => key.startsWith("catalex-harness-comments:"))
        .flatMap(([, value]) => JSON.parse(value)["paper.pdf"] ?? []),
    );
  await expect.poll(async () => (await read()).length).toBe(1);
  const [original] = await read();
  expect(original.pdf.regions).toHaveLength(2);
  const grab = async (handle: typeof start) => {
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    return box;
  };
  const dragTo = async (line: typeof first, index: number) => {
    const point = await line.evaluate((element, i) => {
      const text = element as SVGTextElement;
      const x = text.getStartPositionOfChar(i).x;
      const glyph = text.getExtentOfChar(i);
      const point = new DOMPoint(x, glyph.y + glyph.height / 2).matrixTransform(
        text.getScreenCTM()!,
      );
      return { x: point.x, y: point.y };
    }, index);
    await page.mouse.move(point.x, point.y, { steps: 8 });
  };
  const initialStart = await grab(start);
  await dragTo(first, 0);
  await expect
    .poll(async () => (await start.boundingBox())!.x)
    .toBeLessThan(initialStart.x - 2);
  expect((await read())[0].pdf).toEqual(original.pdf);
  await saveEvidence(page, {
    path: info.outputPath("standalone-pdf-resize-preview.png"),
    animations: "disabled",
  });
  await page.mouse.up();
  await expect
    .poll(async () => (await read())[0].pdf.text)
    .toMatch(/^Your abstract/);
  await expect(end).toBeVisible();

  const initialEnd = await grab(end);
  await dragTo(second, 11);
  await expect
    .poll(async () => (await end.boundingBox())!.x)
    .toBeLessThan(initialEnd.x - 2);
  await page.mouse.up();
  await expect
    .poll(async () => (await read())[0].pdf.text)
    .toMatch(/\ncan compare$/);
  const [resized] = await read();
  expect(resized).toMatchObject({
    id: original.id,
    text: original.text,
    number: original.number,
  });
  expect(resized.pdf.regions).toHaveLength(2);
  expect(resized.pdf.fingerprint).toBe(original.pdf.fingerprint);

  await expect(end).toBeVisible();
  await grab(end);
  await dragTo(second, 20);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect((await read())[0].pdf).toEqual(resized.pdf);

  await page.evaluate(async () => {
    const { useDocumentStore } = await import(
      /* @vite-ignore */ "/src/renderer/stores/document-store.ts"
    );
    useDocumentStore.getState().setActiveFile("sample.tex");
  });
  await page
    .getByRole("button", { name: "paper.pdf", exact: true })
    .first()
    .click();
  const highlights = page.locator(
    `[data-pdf-comment-highlight][data-pdf-comment-id="${original.id}"]`,
  );
  await expect(highlights).toHaveCount(2);
  await highlights
    .first()
    .evaluate((element) => (element as HTMLElement).click());
  await expect(start).toBeVisible();
  await expect(end).toBeVisible();
  expect(await read()).toEqual([resized]);

  await grab(end);
  const nextPage = page.locator('.mupdf-page[data-page-number="2"]');
  await nextPage.evaluate((element) =>
    element.scrollIntoView({ block: "start" }),
  );
  const nextLine = nextPage
    .locator(".mupdf-text-layer text")
    .filter({ hasText: "Small-data learning" })
    .first();
  await expect(nextLine).toBeVisible();
  await dragTo(nextLine, 10);
  await expect(
    nextPage.getByRole("button", { name: "Resize comment end" }),
  ).toBeVisible();
  expect(await read()).toEqual([resized]);
  await page.mouse.up();
  await expect
    .poll(async () => (await read())[0].pdf.regions.at(-1).page)
    .toBe(2);
  expect((await read())[0].id).toBe(original.id);
});

test("standalone PDF text selection shows overlapping comment badges and preserves pins", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStandalonePdf(page);
  await addComment(page, "Clarify this PDF passage");
  const scroller = page.getByTestId("pdf-scroll-container");
  const clearSelection = () => scroller.press("Escape");
  const drawer = page.locator('[data-chat-drawer-panel="true"]');
  const excerpt = drawer.locator('[data-selection-chip="true"]');
  const comment = drawer.locator('[data-comment-chip="true"]');

  await expect(excerpt).toHaveCount(0);
  await expect(comment).toHaveCount(0);
  await scroller.click({ position: { x: 10, y: 10 } });
  await selectPdfText(page, "Introduction");
  await expect(excerpt).toHaveCount(1);
  await expect(comment).toHaveCount(0);

  await selectPdfText(page, "Your abstract here.", "abstract");
  await expect(excerpt).toHaveCount(1);
  await expect(comment).toHaveCount(1);
  await expect(comment).toContainText(/H-\d+ · paper\.pdf/);
  await saveEvidence(page, {
    path: info.outputPath("pdf-selection-with-comment-badge.png"),
    animations: "disabled",
  });
  const outline = page.getByTestId("pdf-comment-focus-box");
  const originalOutline = await outline.elementHandle();
  await selectPdfText(page, "Your abstract here.", "Your abstract");
  await expect(excerpt).toContainText("Your abstract");
  await expect(comment).toHaveCount(1);
  expect(
    await outline.evaluate(
      (element, original) => element === original,
      originalOutline,
    ),
  ).toBe(true);

  await clearSelection();
  await expect(excerpt).toHaveCount(0);
  await expect(comment).toHaveCount(0);

  await selectPdfText(page, "Your abstract here.");
  await comment
    .getByRole("button", { name: "Pin comment", exact: true })
    .click();
  await clearSelection();
  await expect(excerpt).toHaveCount(0);
  await expect(comment).toHaveAttribute("data-selection-pinned", "true");
  await selectPdfText(page, "Your abstract here.");
  await expect(excerpt).toHaveCount(1);
  await expect(comment).toHaveCount(1);
});

test("a saved PDF highlight with overlapping rectangles requires shared text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStandalonePdf(page);
  await addComment(page, "Saved PDF comment");
  await expect
    .poll(() =>
      page.evaluate(() => {
        for (const [key, value] of Object.entries(localStorage)) {
          if (!key.startsWith("catalex-harness-comments:")) continue;
          const snapshot = JSON.parse(value);
          const comment = snapshot["paper.pdf"]?.find(
            (item: { text: string }) => item.text === "Saved PDF comment",
          );
          if (!comment?.pdf?.regions?.length) continue;
          // Reproduce a highlight whose stored box reaches into later text.
          comment.pdf.text = "Your abstract";
          localStorage.setItem(key, JSON.stringify(snapshot));
          return true;
        }
        return false;
      }),
    )
    .toBe(true);
  await page.evaluate(async () => {
    const { useDocumentStore } = await import(
      /* @vite-ignore */ "/src/renderer/stores/document-store.ts"
    );
    const { PROJECT_COMMENTS_REFRESH_EVENT } = await import(
      /* @vite-ignore */ "/src/renderer/lib/workspace-events.ts"
    );
    window.dispatchEvent(
      new CustomEvent(PROJECT_COMMENTS_REFRESH_EVENT, {
        detail: { projectRoot: useDocumentStore.getState().projectRoot },
      }),
    );
  });
  const drawer = page.locator('[data-chat-drawer-panel="true"]');
  const excerpt = drawer.locator('[data-selection-chip="true"]');
  const comment = drawer.locator('[data-comment-chip="true"]');
  await selectPdfText(page, "Your abstract here.", "abstract");
  await expect(comment).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { useAgentChatStore } = await import(
          /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
        );
        const state = useAgentChatStore.getState();
        return state.tabs
          .find((tab) => tab.id === state.activeTabId)
          ?.draft.pinnedContexts.find((context) => context.comment)
          ?.selectedText;
      }),
    )
    .toBe("Your abstract");
  await selectPdfText(page, "Your abstract here.", "here.");
  await expect(excerpt).toHaveCount(1);
  await expect(comment).toHaveCount(0);
});

test("standalone PDF comments share saved geometry and edits across main and pop-out views", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStandalonePdf(page);
  await addComment(page, "Clarify this PDF passage");
  await saveEvidence(page, {
    path: test.info().outputPath("pdf-file-comment-main.png"),
    animations: "disabled",
  });
  const opened = page.waitForEvent("popup");
  await page
    .getByRole("button", { name: "More Editor view actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Pop out Editor", exact: true })
    .click();
  const child = await opened;
  await expect(child.locator(".mupdf-text-layer").first()).toBeVisible();
  const childCard = await addComment(child, "Added from the PDF pop-out");
  await saveEvidence(child, {
    path: test.info().outputPath("pdf-file-comment-popout.png"),
    animations: "disabled",
  });
  await childCard
    .getByRole("button", { name: "Edit comment", exact: true })
    .click();
  await childCard
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill("Updated in pop-out");
  await childCard
    .getByRole("button", { name: "Save comment", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.stringify(
          Object.entries(localStorage).filter(([key]) =>
            key.startsWith("catalex-harness-comments:"),
          ),
        ),
      ),
    )
    .toContain("Updated in pop-out");
  await childCard
    .getByRole("button", { name: "Resolve comment", exact: true })
    .click();
  await childCard
    .getByRole("button", { name: "Confirm resolve comment", exact: true })
    .click();
  await expect(
    childCard.getByText("Updated in pop-out", { exact: true }),
  ).toHaveCount(0);
  await child.getByTestId("pdf-scroll-container").focus();
  await child.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const all = Object.entries(localStorage).filter(([key]) =>
          key.startsWith("catalex-harness-comments:"),
        );
        return all.some(([, value]) => {
          try {
            return Object.values(JSON.parse(value))
              .flat()
              .some(
                (comment: any) =>
                  comment.text === "Updated in pop-out" && !comment.resolved,
              );
          } catch {
            return false;
          }
        });
      }),
    )
    .toBe(true);
  await child.close();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fit height", exact: true }).click();
  await page.getByRole("button", { name: "Fit width", exact: true }).click();
  await expect(page.getByTestId("pdf-comment-layer").first()).toBeVisible();
  for (const mode of [
    "Fit height",
    "Fit width",
    "manual",
    "expanded",
    "restored",
  ]) {
    if (mode === "manual") {
      const zoom = page.getByRole("textbox", { name: "Zoom percentage" });
      await zoom.fill("125%");
      await zoom.press("Enter");
    } else if (mode === "expanded") {
      await page
        .getByRole("button", { name: "More Editor view actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Expand Editor", exact: true })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Editor expanded" }),
      ).not.toHaveAttribute("data-panel-expansion-motion");
    } else if (mode === "restored") {
      await page
        .getByRole("button", { name: "Restore Editor", exact: true })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Editor expanded" }),
      ).toHaveCount(0);
    } else {
      await page.getByRole("button", { name: mode, exact: true }).click();
    }
    await page.getByRole("button", { name: /Go to comment/ }).click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const text = [
            ...document.querySelectorAll(".mupdf-text-layer text"),
          ].find((el) => el.textContent?.startsWith("Your abstract here."));
          const highlight = document.querySelector(
            "[data-pdf-comment-highlight]",
          );
          if (!text || !highlight) return 1000;
          const a = text.getBoundingClientRect(),
            b = highlight.getBoundingClientRect();
          return Math.max(
            Math.abs(a.left - b.left),
            Math.abs(a.right - b.right),
            Math.abs(a.top - b.top),
            Math.abs(a.bottom - b.bottom),
          );
        });
      })
      .toBeLessThan(2);
  }
  await saveEvidence(page, {
    path: test.info().outputPath("pdf-file-comments-scaled.png"),
    animations: "disabled",
  });
});

test("standalone PDF search reveals the matching comment card with its info bar folded", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStandalonePdf(page);
  const card = await addComment(page, "Review this standalone PDF passage");
  const scroller = page.getByTestId("pdf-scroll-container");
  await scroller.click({ position: { x: 10, y: 10 } });
  await expect(card).toBeHidden();
  const find = page.getByRole("button", { name: "Find", exact: true });
  await find.click();
  const search = page.getByTestId("preview-search-panel");
  const input = search.getByRole("textbox", { name: "Search", exact: true });
  await input.fill("standalone PDF passage");
  await expect(search.getByRole("status")).toHaveText("0/1");
  await input.press("Enter");
  await expect(card).toContainText("Review this standalone PDF passage");
  await expect(input).toBeFocused();
  await expect(page.locator("[data-comments-panel]:visible")).toHaveCount(0);
  await search.getByRole("button", { name: "Close", exact: true }).click();
  await expect(find).toBeVisible();
});
