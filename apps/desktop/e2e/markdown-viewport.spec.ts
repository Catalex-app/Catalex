import { expect, type Page, test } from "@playwright/test";

const target = "Target phrase";
const paragraph = (i: number) =>
  `Paragraph ${i} with **emphasis** and enough additional words to span several lines of the editor when the layout becomes narrower.`;
const fixture = [
  "# Start",
  ...Array.from({ length: 60 }, (_, i) => paragraph(i)),
  "## Middle",
  "$$\nx^2+y^2=z^2\n$$",
  [
    "| Key | Value |",
    "| --- | --- |",
    ...Array.from({ length: 10 }, (_, i) => `| Row ${i} | Value |`),
  ].join("\n"),
  "Target phrase with **strong** text and a [local link](other.md).",
  ...Array.from({ length: 60 }, (_, i) => paragraph(i + 60)),
  "## Destination",
].join("\n\n");

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const scroller = (page: Page) =>
  page.locator(".cm-editor > .cm-scroller").first();
const drawer = (page: Page) => page.locator("[data-chat-drawer-panel]");
const card = (page: Page) => page.locator(".cm-inlineCommentCard");
const input = (page: Page) =>
  page.getByRole("textbox", { name: "Comment text", exact: true });

async function open(page: Page, documentText = fixture, file = "probe.md") {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/?debug=markdown-workspace");
  await expect(button(page, "Live")).toBeVisible();
  await page.evaluate(
    async ({ content, file }) => {
      const path = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore: store } = await import(path);
      const files = [file, "other.md"].map((id, i) => ({
        id,
        name: id,
        relativePath: id,
        absolutePath: `/tmp/markdown-preview-harness/${id}`,
        type: "other",
        content: i ? "# Other file" : content,
        isDirty: false,
      }));
      store.setState({
        files: [...store.getState().files, ...files],
        openFileIds: files.map((file) => file.id),
      });
      store.getState().setActiveFile(file);
    },
    { content: documentText, file },
  );
  if (file.endsWith(".txt")) {
    await expect(button(page, "Live")).toHaveCount(0);
    await scroller(page).evaluate((el) => {
      el.scrollTop = el.scrollHeight * 0.48;
    });
    return;
  }
  await button(page, "Live").click();
  await expect(page.getByTestId("markdown-live-editor")).toBeVisible();
  await page.evaluate(async (position) => {
    const path = "/src/renderer/dev/harnesses/markdown-preview-harness.tsx";
    const { markdownHarnessScrollTo } = await import(path);
    markdownHarnessScrollTo(position);
  }, documentText.indexOf(target));
  await expect
    .poll(async () => (await point(page))?.y ?? -1)
    .toBeGreaterThan(0);
}

// Recreate the Range on every read. Mode switches and cell editing replace DOM nodes.
function point(page: Page, text = target) {
  return scroller(page).evaluate((scroll, text) => {
    const walker = document.createTreeWalker(
      scroll.querySelector(".cm-content")!,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const index = node.data.indexOf(text);
      if (index < 0) continue;
      const range = new Range();
      range.setStart(node, index);
      range.setEnd(node, index + text.length);
      const box = range.getBoundingClientRect();
      if (box.height) return { x: box.left, y: box.top, width: box.width };
    }
    return null;
  }, text);
}

async function place(page: Page, offset: number, text = target) {
  const top = await scroller(page).evaluate(
    (el) => el.getBoundingClientRect().top,
  );
  await expect
    .poll(async () => {
      const box = await point(page, text);
      if (!box) return Infinity;
      const delta = box.y - top - offset;
      if (Math.abs(delta) > 1)
        await scroller(page).evaluate((el, d) => {
          el.scrollTop += d;
        }, delta);
      return Math.abs(delta);
    })
    .toBeLessThanOrEqual(1);
}

async function select(page: Page) {
  const { x, y, width } = (await point(page))!;
  await page.mouse.move(x + 1, y + 7);
  await page.mouse.down();
  await page.mouse.move(x + width - 1, y + 7, { steps: 8 });
  await page.mouse.up();
  await expect(button(page, "Comment")).toBeVisible();
}

async function expectAnchorStable(
  page: Page,
  action: () => Promise<void>,
  text = target,
) {
  const before = (await point(page, text))!.y;
  await action();
  // Include the drawer chip exit, reflow and any delayed correction in the assertion.
  await page.waitForTimeout(700);
  const after = await point(page, text);
  expect(after).not.toBeNull();
  expect(Math.abs(after!.y - before), text).toBeLessThanOrEqual(2);
}

async function comment(page: Page) {
  await button(page, "Comment").click();
  await expect(input(page)).toBeFocused();
}

for (const mode of ["Live", "Source"]) {
  test(`${mode} keeps the selected line still through comments and highlights`, async ({
    page,
  }) => {
    await open(page);
    if (mode === "Source") await button(page, mode).click();
    await place(page, 175);
    await select(page);
    await expectAnchorStable(page, () => comment(page));
    await expectAnchorStable(page, () =>
      button(page, "Cancel comment").click(),
    );
    await select(page);
    await expectAnchorStable(page, () => button(page, "Highlight").click());
    await page.locator(".cm-inlineCommentMark").first().click();
    await expectAnchorStable(page, () => button(page, "Add comment").click());
    await input(page).fill("Saved text");
    await expectAnchorStable(page, () => button(page, "Save comment").click());
    await expectAnchorStable(page, () => button(page, "Edit comment").click());
  });
}

for (const file of ["probe.md", "probe.txt"]) {
  test(`${file} reveals only the clipped part of a comment above the drawer`, async ({
    page,
  }) => {
    await open(page, fixture, file);
    const top = (await scroller(page).boundingBox())!.y;
    await place(page, (await drawer(page).boundingBox())!.y - top - 78);
    await select(page);
    const y = (await point(page))!.y;
    await comment(page);
    const bottom = (el: Element) => el.getBoundingClientRect().bottom;
    await expect
      .poll(async () =>
        Math.abs(
          (await drawer(page).boundingBox())!.y -
            (await card(page).evaluate(bottom)) -
            8,
        ),
      )
      .toBeLessThanOrEqual(2);
    expect((await point(page))!.y).toBeLessThan(y);
    expect(await input(page).evaluate(bottom)).toBeLessThan(
      (await drawer(page).boundingBox())!.y,
    );
    await expectAnchorStable(page, async () => {
      await button(page, "Toggle drawer").hover();
      await button(page, "Half").click();
      await expect
        .poll(async () => (await drawer(page).boundingBox())!.height)
        .toBeGreaterThan(250);
    });
  });
}

test("editing a tall comment keeps the card top and start of the input visible", async ({
  page,
}) => {
  await open(page);
  await place(page, 280);
  await select(page);
  await comment(page);
  await input(page).fill("Long comment line\n".repeat(70));
  await button(page, "Save comment").click();
  await button(page, "Edit comment").click();
  await expect(input(page)).toBeFocused();
  const top = (await scroller(page).boundingBox())!.y;
  await expect
    .poll(async () => Math.abs((await card(page).boundingBox())!.y - top - 8))
    .toBeLessThanOrEqual(2);
  const box = (await input(page).boundingBox())!;
  expect(box.y).toBeLessThan((await drawer(page).boundingBox())!.y);
  expect(box.y + box.height).toBeGreaterThan(
    (await drawer(page).boundingBox())!.y,
  );
});

test("a nested cell selection and Show table source keep the row still", async ({
  page,
}) => {
  await open(page);
  const row = "Row 6";
  await place(page, 300, row);
  const cell = page.getByRole("cell", { name: row, exact: true });
  await expectAnchorStable(page, () => cell.click(), row);
  await page.keyboard.press("ControlOrMeta+a");
  await expectAnchorStable(page, () => comment(page), row);
  await expectAnchorStable(
    page,
    () => button(page, "Cancel comment").click(),
    row,
  );
  await expectAnchorStable(page, () => page.keyboard.press("Escape"), row);
  await expectAnchorStable(
    page,
    async () => {
      await cell.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Show table source" }).click();
    },
    row,
  );
  // Clicking below the raw table restores the grid above the new caret.
  await expectAnchorStable(page, async () => {
    const pos = (await point(page))!;
    await page.mouse.click(pos.x + 4, pos.y + 6);
    await expect(cell).toBeVisible();
  });
});

test("Live round trips, rewrap, syntax and file restore preserve the visible source point", async ({
  page,
}) => {
  await open(page);
  await place(page, 350);
  const { x, y } = (await point(page))!;
  await page.mouse.click(x + 5, y + 6);
  for (const mode of ["Source", "Live", "Source", "Live"])
    await expectAnchorStable(page, () => button(page, mode).click());
  for (const width of [1280, 1600])
    await expectAnchorStable(page, () =>
      page.setViewportSize({ width, height: 900 }),
    );
  for (const text of ["strong", target])
    await expectAnchorStable(page, async () => {
      const pos = (await point(page, text))!;
      await page.mouse.click(pos.x + 4, pos.y + 6);
    });
  await expectAnchorStable(page, async () => {
    for (const name of ["other.md", "probe.md"]) {
      await page.locator(`[data-sidebar-file-id="${name}"]`).click();
      await expect(scroller(page)).toContainText(
        name === "other.md" ? "Other file" : target,
      );
    }
  });
  await page.locator("[data-outline-line]").last().click();
  await expect(
    scroller(page).getByText("Destination", { exact: false }).first(),
  ).toBeInViewport();
});

test("Reading round trip preserves the editor unless Reading actually scrolls", async ({
  page,
}) => {
  await open(page);
  await place(page, 350);
  const editorWidth = () => scroller(page).evaluate((el) => el.clientWidth);
  const splitWidth = await editorWidth();
  const tabs = page.getByRole("tablist", { name: "Workspace view mode" });
  const reading = page
    .getByTestId("markdown-preview")
    .frameLocator("iframe")
    .locator("html");
  await expectAnchorStable(page, async () => {
    await tabs.getByRole("tab", { name: "Preview", exact: true }).click();
    await expect.poll(editorWidth).toBe(0);
    await tabs.getByRole("tab", { name: "Split", exact: true }).click();
    await expect.poll(editorWidth).toBe(splitWidth);
  });
  // CodeMirror can re-estimate wrapped lines above the viewport without
  // moving the visible text. Follow the phrase through both scrolls.
  const targetY = async () => (await point(page))?.y ?? Number.NaN;
  const initial = await targetY();
  await reading.evaluate((el) => {
    el.scrollTop += 650;
  });
  await expect.poll(targetY).toBeLessThan(initial - 100);
  await reading.evaluate((el) => {
    el.scrollTop -= 650;
  });
  await expect.poll(targetY).toBeGreaterThan(initial - 100);
  await button(page, "Disable synchronized scrolling").click();
  await expectAnchorStable(page, () =>
    reading.evaluate((el) => {
      el.scrollTop = 0;
    }),
  );
  await button(page, "Locate editor position").click();
  await expect
    .poll(() => scroller(page).evaluate((el) => el.scrollTop))
    .toBeLessThan(100);
});

test("a late image above the caret preserves the selected text", async ({
  page,
}) => {
  const image = "/viewport-probe.svg";
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/viewport-probe.svg", async (route) => {
    await ready;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="180"/>',
    });
  });
  await open(
    page,
    fixture.replace(
      target,
      `![probe](http://127.0.0.1:4173${image})\n\n${target}`,
    ),
  );
  await place(page, 470);
  const { x, y } = (await point(page))!;
  await page.mouse.click(x + 5, y + 6);
  await expectAnchorStable(page, async () => {
    release();
    await expect
      .poll(() =>
        scroller(page)
          .locator('[data-markdown-widget="image"] img')
          .evaluate((img) => img.clientHeight),
      )
      .toBe(180);
  });
});

test("Live Find holds visible text on open and close and yields to match navigation", async ({
  page,
}) => {
  await open(page);
  await place(page, 420);
  const { x, y } = (await point(page))!;
  await page.mouse.click(x + 5, y + 6);
  const find = page
    .getByTestId("editor-search-panel")
    .getByPlaceholder("Search...");
  const grid = scroller(page).locator("table");
  await expect(grid).toBeVisible();
  await expectAnchorStable(page, async () => {
    await page.keyboard.press("ControlOrMeta+f");
    await expect(find).toBeFocused();
    await expect(grid).toHaveCount(0);
  });
  await expectAnchorStable(page, async () => {
    await page
      .getByTestId("editor-search-panel")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(grid).toBeVisible();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expectAnchorStable(page, async () => {
    await page.keyboard.press("ControlOrMeta+f");
    await expect(find).toBeFocused();
  });
  await find.fill("## ");
  const activeLine = scroller(page).locator(
    ".cm-line:has(.cm-selectionMatchActive)",
  );
  await expect(activeLine).toContainText("Destination");
  await expect(activeLine).toBeInViewport();
  await find.press("Enter");
  await expect(activeLine).toContainText("Middle");
  await expect(activeLine).toBeInViewport();
});

test("a new keyboard, Find or link destination wins over a pending layout hold", async ({
  page,
}) => {
  await open(page);
  await place(page, 300);
  await button(page, "Source").click();
  const content = scroller(page).locator(".cm-content").first();
  await content.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await expect(
    content.getByText("Destination", { exact: false }).first(),
  ).toBeInViewport();
  await page.keyboard.press("ControlOrMeta+f");
  const search = page
    .getByTestId("editor-search-panel")
    .getByPlaceholder("Search...");
  await search.fill(target);
  await expect(
    content.getByText(target, { exact: false }).first(),
  ).toBeInViewport();
  await search.press("Escape");
  await button(page, "Live").click();
  await scroller(page)
    .locator("[data-markdown-link]")
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(scroller(page)).toContainText("Other file");
});
