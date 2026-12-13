import { expect, type Locator, type Page, test } from "@playwright/test";

const top = (node: Locator) =>
  node.evaluate((el) => el.getBoundingClientRect().top);
const bottom = (node: Locator) =>
  node.evaluate((el) => el.getBoundingClientRect().bottom);
const drawer = (page: Page) => page.locator("[data-chat-drawer-panel]");
const card = (page: Page) => page.locator(".cm-inlineCommentCard");
const input = (page: Page) =>
  page.getByRole("textbox", { name: "Comment text" });
const scroller = (page: Page) => page.locator(".cm-scroller");

async function selectLine(page: Page, offset: number, tex = false) {
  await page.goto("/?debug=markdown-workspace");
  await expect(page.getByTestId("markdown-preview")).toBeVisible();
  if (tex)
    await page.evaluate(async () => {
      const path = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(path);
      const id = "draft.tex";
      const content = Array.from({ length: 80 }, (_, i) =>
        i === 30 ? "Latex keeps source visible" : `Line ${i}`,
      ).join("\n");
      useDocumentStore.setState({
        files: [
          {
            id,
            name: id,
            relativePath: id,
            absolutePath: `/tmp/${id}`,
            type: "tex",
            content,
            isDirty: false,
          },
        ],
        activeFileId: id,
        openFileIds: [id],
      });
    });
  await page.getByRole("tab", { name: "Duet", exact: true }).click();
  await expect(drawer(page)).toBeVisible();
  await expect
    .poll(() =>
      scroller(page).evaluate((el) => parseFloat(el.style.scrollPaddingBottom)),
    )
    .toBeGreaterThan(0);
  const line = page.locator(".cm-line").filter({ hasText: "keeps source" });
  await line.evaluate((el, offset) => {
    const scroll = el.closest(".cm-scroller")!;
    scroll.scrollTop +=
      el.getBoundingClientRect().top -
      scroll.getBoundingClientRect().top -
      offset;
  }, offset);
  // Let synchronized Reading navigation finish before measuring the selection.
  await page.waitForTimeout(450);
  await line.dblclick({ position: { x: 35, y: 10 } });
  await expect(
    page.getByRole("button", { name: "Comment", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(400);
  return line;
}

async function comment(page: Page) {
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(input(page)).toBeFocused();
}

for (const offset of [55, 220]) {
  test(`opening and cancelling a visible comment keeps the line at ${offset} px`, async ({
    page,
  }) => {
    const line = await selectLine(page, offset);
    const before = await top(line);
    const textBottom = await bottom(line);
    await comment(page);
    await page.waitForTimeout(700);
    expect(Math.abs((await top(line)) - before)).toBeLessThanOrEqual(2);
    expect(await top(card(page))).toBeGreaterThanOrEqual(textBottom);
    await page.getByRole("button", { name: "Cancel comment" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Comment", exact: true }),
    ).toBeVisible();
    expect(Math.abs((await top(line)) - before)).toBeLessThanOrEqual(2);
  });
}

for (const tex of [false, true]) {
  test(`${tex ? "LaTeX" : "Markdown"} reveals only the clipped part above chat`, async ({
    page,
  }) => {
    const line = await selectLine(page, 410, tex);
    const reading = () =>
      page
        .frameLocator("iframe[title$=' preview']")
        .locator("html")
        .evaluate((el) => el.scrollTop);
    const before = await top(line);
    const preview = tex ? 0 : await reading();
    await comment(page);
    await expect
      .poll(async () =>
        Math.abs((await top(drawer(page))) - (await bottom(card(page))) - 8),
      )
      .toBeLessThanOrEqual(2);
    expect(await bottom(input(page))).toBeLessThan(await top(drawer(page)));
    expect(await top(line)).toBeLessThan(before);
    await page.waitForTimeout(450);
    if (!tex) expect(await reading()).toBe(preview);
    const after = await top(line);
    const oldTop = await top(drawer(page));
    await page.getByRole("button", { name: "Toggle drawer" }).click();
    await expect.poll(() => top(drawer(page))).toBeLessThan(oldTop - 40);
    await page.waitForTimeout(400);
    expect(Math.abs((await top(line)) - after)).toBeLessThanOrEqual(2);
  });
}

test("an oversized card shows its top and textarea", async ({ page }) => {
  await selectLine(page, 220);
  await page.addStyleTag({
    content: ".cm-inlineCommentCard { min-height: 800px !important; }",
  });
  await comment(page);
  await expect
    .poll(async () =>
      Math.abs((await top(card(page))) - (await top(scroller(page))) - 8),
    )
    .toBeLessThanOrEqual(2);
  expect(await bottom(input(page))).toBeLessThan(await top(drawer(page)));
  expect(await bottom(card(page))).toBeGreaterThan(await top(drawer(page)));
});

test("wheel input immediately takes over from comment reveal", async ({
  page,
}) => {
  const line = await selectLine(page, 410);
  const before = await top(line);
  await comment(page);
  await page.mouse.move(400, 200);
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(750);
  expect(await top(line)).toBeGreaterThan(before + 40);
});

test("the existing source marker still centers its card", async ({ page }) => {
  await selectLine(page, 55);
  await comment(page);
  await input(page).fill("Check this");
  await page.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(input(page)).toHaveCount(0);
  await page.locator(".cm-inlineCommentSuperscript").click();
  await expect
    .poll(async () => {
      const center = async (node: Locator) =>
        ((await top(node)) + (await bottom(node))) / 2;
      return Math.abs(
        (await center(card(page))) - (await center(scroller(page))),
      );
    })
    .toBeLessThanOrEqual(4);
});

test("adding a comment to a visible highlight and editing it keeps the line still", async ({
  page,
}) => {
  const line = await selectLine(page, 55);
  const toolbar = page.locator("[data-selection-toolbar]");
  await toolbar.getByRole("button", { name: "Highlight", exact: true }).click();
  await line.locator(".cm-inlineCommentMark").click();
  const before = await top(line);
  await toolbar
    .getByRole("button", { name: "Add comment", exact: true })
    .click();
  await expect(input(page)).toBeFocused();
  await page.waitForTimeout(450);
  expect(Math.abs((await top(line)) - before)).toBeLessThanOrEqual(2);
  await input(page).fill("Check this");
  await page.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(input(page)).toHaveCount(0);
  await expect(card(page)).not.toHaveClass(/cm-inlineCommentCardTransitioning/);
  const beforeEdit = await top(line);
  await card(page)
    .getByRole("button", { name: "Edit comment", exact: true })
    .click();
  await expect(input(page)).toBeFocused();
  await page.waitForTimeout(450);
  expect(Math.abs((await top(line)) - beforeEdit)).toBeLessThanOrEqual(2);
});

test("the reveal glides, and a key press completes it at once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  for (const typing of [false, true]) {
    const line = await selectLine(page, 640, true);
    const before = await top(line);
    await line.evaluate((el) => {
      const tops: number[] = [];
      Object.assign(window, { commentRevealTops: tops });
      const sample = () => {
        tops.push(Math.round(el.getBoundingClientRect().top));
        if (tops.length < 900) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await comment(page);
    const moving = () =>
      page.waitForFunction(() => {
        const tops = (window as unknown as { commentRevealTops: number[] })
          .commentRevealTops;
        return tops.at(-1) !== tops[0];
      });
    await moving();
    if (typing) await page.keyboard.type("a");
    await expect
      .poll(async () => (await bottom(input(page))) - (await top(drawer(page))))
      .toBeCloseTo(-8, 0);
    const steps = await page.evaluate(
      () =>
        new Set(
          (window as unknown as { commentRevealTops: number[] })
            .commentRevealTops,
        ).size,
    );
    expect(before - (await top(line))).toBeGreaterThan(50);
    if (typing) {
      expect(steps).toBeLessThanOrEqual(4);
      await expect(input(page)).toHaveValue("a");
    } else expect(steps).toBeGreaterThan(5);
  }
});
