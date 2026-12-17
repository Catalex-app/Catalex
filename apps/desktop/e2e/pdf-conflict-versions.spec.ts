import { expect, type Page, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

const firstPage = '[data-page-number="1"]';
const startingTitle = "Quantum Computing Research Laboratory";
const acceptStarting = "Use starting version of entire file";

async function openPdfConflict(page: Page) {
  await page.goto("/?debug=reviewer-workspace&demo=all&git=conflict", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "paper.pdf", exact: true }).click();
  return page.getByRole("region", { name: "File conflict versions" });
}

test("three conflict PDFs render their own pages and keep independent zoom and scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const comparison = await openPdfConflict(page);
  const panes = [
    ["Common ancestor version", startingTitle],
    ["Current version", "Your abstract here."],
    ["Incoming version", "Book Title"],
  ].map(([name, pageText]) => ({
    pane: comparison.getByRole("region", { name, exact: true }),
    pageText,
  }));
  for (const { pane, pageText } of panes) {
    await expect(
      pane.locator(`${firstPage} [data-pdf-page-canvas]`),
    ).toBeVisible();
    await expect(pane.locator(`${firstPage} .mupdf-text-layer`)).toContainText(
      pageText,
    );
  }

  const zooms = panes.map(({ pane }) =>
    pane.getByRole("textbox", { name: "Zoom percentage" }),
  );
  const startingZoom = await zooms[0].inputValue();
  const incomingZoom = await zooms[2].inputValue();
  await zooms[1].fill("150%");
  await zooms[1].press("Enter");
  await expect(zooms[1]).toHaveValue("150%");
  await expect(zooms[0]).toHaveValue(startingZoom);
  await expect(zooms[2]).toHaveValue(incomingZoom);

  const scrollers = panes.map(({ pane }) =>
    pane.getByTestId("pdf-scroll-container"),
  );
  const scrollTop = (index: number) =>
    scrollers[index].evaluate((el) => el.scrollTop);
  // The input updates before the zoom transition and rerasterization finish.
  await expect(
    scrollers[1].locator(`${firstPage} [data-pdf-page-canvas]`),
  ).toHaveAttribute("data-pdf-rendered-scale", "1.5");
  await scrollers[1].hover();
  await page.mouse.wheel(0, 360);
  await expect.poll(() => scrollTop(1)).toBeGreaterThan(0);
  expect(await scrollTop(0)).toBe(0);
  expect(await scrollTop(2)).toBe(0);

  await panes[1].pane.getByRole("button", { name: "Accept current" }).click();
  await expect(comparison).toBeHidden();
});

test("narrow PDF conflict headers keep decisions inline and move zoom to the panel menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const comparison = await openPdfConflict(page);
  await page.setViewportSize({ width: 800, height: 700 });
  for (const [name, decision, label] of [
    ["Common ancestor version", acceptStarting, "Starting"],
    ["Current version", "Accept current", "Current"],
    ["Incoming version", "Accept incoming", "Incoming"],
  ]) {
    const pane = comparison.getByRole("region", { name, exact: true });
    await expect(pane.locator(`${firstPage} .mupdf-text-layer`)).toBeVisible();
    const canvas = pane.locator(
      `${firstPage} [data-pdf-page-canvas][data-pdf-rendered-scale]`,
    );
    await expect(canvas).toBeVisible();
    await expect
      .poll(async () => {
        const pageBox = (await canvas.boundingBox())!;
        const minimap = (await pane
          .locator("[data-pdf-minimap]")
          .boundingBox())!;
        return pageBox.x + pageBox.width - minimap.x;
      })
      .toBeLessThan(0);
    const toolbar = pane.locator("[data-workspace-panel-header]");
    await expect(toolbar).toHaveCount(1);
    await expect(pane.locator("[data-pdf-toolbar]")).toHaveCount(1);
    const accept = toolbar.getByRole("button", { name: decision, exact: true });
    const more = toolbar.getByRole("button", {
      name: `More ${label} view actions`,
    });
    await expect(accept).toBeVisible();
    await expect(more).toBeVisible();
    await expect(toolbar.getByRole("group", { name: "PDF zoom" })).toHaveCount(
      0,
    );
    const acceptBox = (await accept.boundingBox())!;
    const moreBox = (await more.boundingBox())!;
    const paneBox = (await pane.boundingBox())!;
    expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(
      paneBox.x + paneBox.width,
    );
    expect(Math.abs(acceptBox.y - moreBox.y)).toBeLessThanOrEqual(3);
    await more.click();
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("PDF file");
    await expect(menu.getByRole("menuitem", { name: "Zoom in" })).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "Zoom out" }),
    ).toBeVisible();
    const resetZoom = menu.getByRole("menuitem", { name: /Reset zoom.*\d+%/ });
    await expect(resetZoom).toBeVisible();
    if (label === "Current") {
      const fitZoom = (await resetZoom.textContent())!;
      expect(Number(fitZoom.match(/(\d+)%/)?.[1])).toBeLessThan(25);
      await page.keyboard.press("Escape");
      await pane.getByTestId("pdf-scroll-container").press("Control+-");
      await more.click();
      await expect(resetZoom).toHaveText(fitZoom);
    }
    await page.keyboard.press("Escape");
  }
});

test("a failed conflict PDF read keeps decisions available and retries in place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const failedRead = Promise.withResolvers<void>();
  await page.route(
    "**/examples/letter-formal/main.pdf",
    async (route) => {
      await failedRead.promise;
      await route.abort();
    },
    { times: 1 },
  );
  const comparison = await openPdfConflict(page);
  const starting = comparison.getByRole("region", {
    name: "Common ancestor version",
  });
  const accept = starting.getByRole("button", { name: acceptStarting });
  try {
    await expect(starting.getByText(/Loading PDF/)).toBeVisible();
    await expect(accept).toBeEnabled();
    await expect(
      comparison
        .getByRole("region", { name: /^(Current|Incoming) version$/ })
        .locator(`${firstPage} .mupdf-text-layer`),
    ).toHaveCount(2);
    await saveEvidence(page, test.info().outputPath("loading.png"));
  } finally {
    failedRead.resolve();
  }

  await expect(starting.getByText("Could not load this PDF")).toBeVisible();
  await expect(accept).toBeEnabled();
  await saveEvidence(page, test.info().outputPath("error.png"));
  await starting.getByRole("button", { name: "Retry" }).click();
  await expect(
    starting.locator(`${firstPage} .mupdf-text-layer`),
  ).toContainText(startingTitle);
  await accept.click();
  await expect(comparison).toBeHidden();
});
