import { expect, test } from "@playwright/test";
import * as mupdf from "mupdf";
import { saveEvidence } from "./evidence";
import { settleScroller } from "./pdf-workspace";

test("joined zoom input and fit buttons work in wide and narrow panels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(
    page.locator('[data-page-number="1"] .mupdf-text-layer').first(),
  ).toBeVisible();
  const input = page.getByRole("textbox", { name: "Zoom percentage" });
  const width = page.getByRole("button", { name: "Fit width", exact: true });
  const height = page.getByRole("button", { name: "Fit height", exact: true });
  await expect(width).toHaveAttribute("aria-pressed", "true");
  await input.fill("125%");
  await input.press("Enter");
  await expect(input).toHaveValue("125%");
  await expect(width).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(input).toHaveValue("135%");
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  await expect(input).toHaveValue("125%");
  await input.fill("200");
  await input.press("Escape");
  await expect(input).toHaveValue("125%");
  await input.fill("invalid");
  await input.press("Enter");
  await expect(input).toHaveValue("125%");
  await input.fill("400");
  await input.press("Enter");
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(input).toHaveValue("410%");
  await input.fill("999");
  await input.press("Enter");
  await expect(input).toHaveValue("999%");
  await input.fill("9999");
  await input.press("Enter");
  await expect(input).toHaveValue("1200%");
  await expect(
    page.getByRole("button", { name: "Zoom in", exact: true }),
  ).toBeDisabled();
  const scroller = page.getByTestId("pdf-scroll-container").first();
  await scroller.press("Control+-");
  await expect(input).toHaveValue("1175%");
  await scroller.press("Control+=");
  await expect(input).toHaveValue("1200%");
  await input.fill("10");
  await input.press("Tab");
  await expect(input).toHaveValue("25%");
  await expect(
    page.getByRole("button", { name: "Zoom out", exact: true }),
  ).toBeDisabled();
  await height.click();
  await expect(height).toHaveAttribute("aria-pressed", "true");
  await width.click();
  await expect(width).toHaveAttribute("aria-pressed", "true");
  await saveEvidence(page, test.info().outputPath("zoom-controls-wide.png"));
  await page.setViewportSize({ width: 1000, height: 800 });
  for (const control of [
    page.getByRole("button", { name: "Export PDF", exact: true }),
    width,
    height,
    input,
    page.getByRole("button", { name: "Zoom out", exact: true }),
    page.getByRole("button", { name: "Zoom in", exact: true }),
  ]) {
    await expect(control).toBeVisible();
    await expect
      .poll(async () => {
        const bounds = await control.boundingBox();
        return bounds!.x + bounds!.width;
      })
      .toBeLessThanOrEqual(1000);
  }
  await height.click();
  await expect(height).toHaveAttribute("aria-pressed", "true");
  await saveEvidence(page, test.info().outputPath("zoom-controls-narrow.png"));
});

test("page gaps and shadows scale with zoom and stay consistent when a pinch settles", async ({
  page,
}) => {
  await page.goto("/?debug=pdf-comments&multipage");
  const pages = page.locator(".mupdf-page");
  await expect(pages.nth(1)).toBeAttached();
  const content = page.locator("[data-pdf-scroll-content]").first();
  const input = page.getByRole("textbox", { name: "Zoom percentage" });
  const settle = () =>
    content.evaluate(async (element) => {
      await Promise.allSettled(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      );
    });
  const pageGap = () =>
    pages
      .first()
      .evaluate(
        (element) =>
          element.nextElementSibling!.getBoundingClientRect().top -
          element.getBoundingClientRect().bottom,
      );
  const pageShadow = () =>
    pages.first().evaluate((element) => {
      const content = element.parentElement!;
      const previewScale = new DOMMatrix(getComputedStyle(content).transform).a;
      return (
        getComputedStyle(element).boxShadow.match(/-?[\d.]+px/g) ?? []
      ).map((length) => parseFloat(length) * previewScale);
    });
  for (const percent of [25, 50, 100, 200, 400, 1200, 100]) {
    await input.fill(String(percent));
    await input.press("Enter");
    await settle();
    await expect.poll(pageGap).toBeCloseTo((12 * percent) / 100, 0);
    const shadow = await pageShadow();
    expect(shadow).toHaveLength(8);
    for (const [index, length] of [0, 10, 15, -3, 0, 4, 6, -4].entries())
      expect(shadow[index]).toBeCloseTo((length * percent) / 100, 1);
  }
  await pages.first().evaluate((element) => {
    const viewport = element.closest<HTMLElement>(
      '[data-testid="pdf-scroll-container"]',
    )!;
    viewport.scrollTop +=
      element.getBoundingClientRect().bottom -
      viewport.getBoundingClientRect().top -
      viewport.clientHeight / 2;
  });
  await saveEvidence(
    page,
    test.info().outputPath("page-shadow-100-percent.png"),
  );
  await content.evaluate(async (element) => {
    const viewport = element.parentElement!;
    const frame = viewport.getBoundingClientRect();
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        ctrlKey: true,
        deltaY: -Math.log(2) / 0.005,
        clientX: frame.left + viewport.clientWidth / 2,
        clientY: frame.top + viewport.clientHeight / 2,
        bubbles: true,
        cancelable: true,
      }),
    );
    await new Promise(requestAnimationFrame);
  });
  const previewGap = await pageGap();
  const previewShadow = await pageShadow();
  expect(previewGap).toBeCloseTo(24, 0);
  await expect(input).toHaveValue("200%");
  await expect
    .poll(() => content.evaluate((element) => element.style.transform))
    .toBe("");
  await settle();
  expect(await pageGap()).toBeCloseTo(previewGap, 0);
  const settledShadow = await pageShadow();
  for (const [index, length] of previewShadow.entries())
    expect(settledShadow[index]).toBeCloseTo(length, 1);
  await saveEvidence(page, test.info().outputPath("scaled-page-gap.png"));
});

test.describe("Retina high zoom", () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 1200, height: 800 } });
  test("renders and pans a 1200% PDF without allocating an unbounded page bitmap @core", async ({
    page,
  }, testInfo) => {
    await page.goto("/?debug=pdf-comments&performance");
    const paper = page.locator(".mupdf-page").first();
    await expect(paper.locator(".mupdf-text-layer")).toBeVisible();
    const input = page.getByRole("textbox", { name: "Zoom percentage" });
    await input.fill("1200");
    await input.press("Enter");
    await expect(input).toHaveValue("1200%");
    await expect
      .poll(() =>
        paper
          .locator("[data-pdf-page-canvas]")
          .evaluate((canvas) => Number(canvas.dataset.pdfRenderedScale)),
      )
      .toBeGreaterThan(2);
    await paper.evaluate(async (element) => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      );
    });
    const geometry = await paper.evaluate((element) => {
      const canvas = element.querySelector<HTMLCanvasElement>(
        "[data-pdf-page-canvas]",
      )!;
      const text = element.querySelector<SVGSVGElement>(".mupdf-text-layer")!;
      return {
        width: element.getBoundingClientRect().width,
        pageWidth: text.viewBox.baseVal.width,
        pixels: canvas.width * canvas.height,
        longestSide: Math.max(canvas.width, canvas.height),
      };
    });
    expect(geometry.width).toBeCloseTo(geometry.pageWidth * 12, 0);
    expect(geometry.pixels).toBeLessThan(8_500_000);
    expect(geometry.longestSide).toBeLessThanOrEqual(16384);
    const scroller = page.getByTestId("pdf-scroll-container").first();
    await scroller.evaluate((element) =>
      element.scrollTo({ left: 800, top: 700 }),
    );
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollLeft))
      .toBe(800);
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(700);
    await paper.evaluate((element) => {
      const line = element.querySelector(".mupdf-text-layer text")!;
      const viewport = element.closest<HTMLElement>(
        '[data-testid="pdf-scroll-container"]',
      )!;
      const text = line.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      viewport.scrollBy(
        text.left - bounds.left - 30,
        text.top - bounds.top - 30,
      );
    });
    await saveEvidence(
      scroller,
      testInfo.outputPath("retina-1200-percent.png"),
    );
    await page.getByRole("button", { name: "Fit width", exact: true }).click();
    await expect(input).not.toHaveValue("1200%");
    await expect(paper.locator(".mupdf-text-layer")).toBeVisible();
    await scroller.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      element.dispatchEvent(
        new WheelEvent("wheel", {
          ctrlKey: true,
          deltaY: -10000,
          clientX: bounds.left + 100,
          clientY: bounds.top + 100,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(input).toHaveValue("1200%");
    await scroller.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      element.dispatchEvent(
        new WheelEvent("wheel", {
          ctrlKey: true,
          deltaY: 10000,
          clientX: bounds.left + 100,
          clientY: bounds.top + 100,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(input).toHaveValue("25%");
  });
});

function pageNavigationPdf(count: number) {
  const doc = new mupdf.PDFDocument();
  const font = new mupdf.Font("Helvetica");
  const fontRef = doc.addSimpleFont(font);
  try {
    for (let n = 1; n <= count; n++) {
      const page = doc.addPage(
        [0, 0, 612, 792],
        0,
        { Font: { F1: fontRef } },
        `BT /F1 16 Tf 50 730 Td (Page navigation test page ${n}) Tj 0 -24 Td (Counter sizing and navigation.) Tj 0 -24 Td (A paragraph for the comment harness.) Tj ET`,
      );
      doc.insertPage(-1, page);
      page.destroy();
    }
    const bytes = doc.saveToBuffer("compress");
    try {
      return Buffer.from(bytes.asUint8Array());
    } finally {
      bytes.destroy();
    }
  } finally {
    fontRef.destroy();
    font.destroy();
    doc.destroy();
  }
}

test("PDF controls overflow in priority order and retain keyboard navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const pdf = pageNavigationPdf(123);
  await page.route("**/examples/paper-standard/main.pdf", (route) =>
    route.fulfill({ contentType: "application/pdf", body: pdf }),
  );
  await page.goto("/?debug=pdf-comments");
  const toolbar = page.locator("[data-pdf-toolbar]");
  const navigation = toolbar.getByRole("group", {
    name: "PDF pages",
    exact: true,
  });
  const counter = navigation.getByRole("button", {
    name: "Click to jump to page",
  });
  const previous = navigation.getByRole("button", {
    name: "Page Up",
    exact: true,
  });
  const next = navigation.getByRole("button", {
    name: "Page Down",
    exact: true,
  });
  await expect(counter).toHaveText("1/123");
  // The counter is ready before the initial fit-width transition ends.
  // A jump across 123 pages needs the final page heights and gaps.
  const scroller = page.getByTestId("pdf-scroll-container");
  await expect(scroller.locator(".mupdf-text-layer").first()).toBeVisible();
  await settleScroller(scroller);
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(counter).toHaveText("2/123");
  await counter.click();
  const inlineInput = navigation.getByRole("textbox", {
    name: "Page number",
  });
  await inlineInput.fill("123");
  expect(
    await inlineInput.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await inlineInput.press("Enter");
  await expect(counter).toHaveText("123/123");
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(counter).toHaveText("122/123");

  const stages = new Set<number>();
  let compactBeforeOverflow = false;
  for (let width = 1200; width >= 560; width -= 20) {
    await page.setViewportSize({ width, height: 900 });
    // Let ResizeObserver update the toolbar and React render its overflow menu.
    await toolbar.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    const hidden = await Promise.all([
      counter.isVisible(),
      toolbar
        .getByRole("button", { name: "Fit height", exact: true })
        .isVisible(),
      toolbar
        .getByRole("button", { name: "Fit width", exact: true })
        .isVisible(),
      toolbar
        .getByRole("button", { name: "Export PDF", exact: true })
        .isVisible(),
    ]).then((visible) => visible.map((value) => !value));
    const stage = hidden.filter(Boolean).length;
    const compact =
      (await toolbar
        .getByRole("button", { name: "Recompile", exact: true })
        .getAttribute("data-compact")) === "true";
    if (!stage && compact) compactBeforeOverflow = true;
    if (stage) expect(compact).toBe(true);
    stages.add(stage);
    expect(hidden).toEqual([0, 1, 2, 3].map((index) => index < stage));
    expect(
      await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await expect(
      toolbar.getByRole("button", { name: "Recompile", exact: true }),
    ).toBeVisible();
    await expect(
      toolbar.getByRole("group", { name: "PDF zoom", exact: true }),
    ).toBeVisible();
  }
  expect(compactBeforeOverflow).toBe(true);
  expect([...stages].sort()).toEqual([0, 1, 2, 3, 4]);
  await expect(navigation).toHaveCount(0);
  await expect(toolbar.locator("[data-pdf-page-separator]")).toHaveCount(0);
  await toolbar.getByRole("button", { name: "More PDF view actions" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  const pageItem = page.getByRole("menuitem", {
    name: /^Page \d+ \/ 123$/,
    exact: true,
  });
  const currentLabel = (await pageItem.getAttribute("aria-label"))!;
  await pageItem.click();
  const input = page.getByRole("textbox", { name: "Page number" });
  await expect(input).toBeFocused();
  await input.fill("1");
  await input.press("Escape");
  await expect(pageItem).toHaveAttribute("aria-label", currentLabel);
  await pageItem.click();
  await input.fill("1");
  await input.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Previous page", exact: true }),
  ).toBeDisabled();
  await page.getByRole("menuitem", { name: "Next page", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Page 2 / 123", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(counter).toHaveText("2/123");
  await expect(
    toolbar.getByRole("button", { name: "Fit height", exact: true }),
  ).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: "Export PDF", exact: true }),
  ).toBeVisible();
});
