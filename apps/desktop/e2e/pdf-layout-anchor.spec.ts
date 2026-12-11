import { expect, test, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";

const pdf = readFileSync(
  new URL("../public/examples/book-standard/main.pdf", import.meta.url),
).toString("base64");

test.beforeEach(async ({ page }) => {
  await page.route("**/__demo/compile", (route) =>
    route.fulfill({ json: { pdf, sourceMap: null } }),
  );
});

function recordMotion(scroller: Locator) {
  return scroller.evaluate(
    (el) =>
      new Promise<
        {
          width: number;
          declaredWidth: string;
          viewport: number;
          gutter: number;
          moving: boolean;
          fade: boolean;
        }[]
      >((resolve) => {
        const samples: {
          width: number;
          declaredWidth: string;
          viewport: number;
          gutter: number;
          moving: boolean;
          fade: boolean;
        }[] = [];
        const start = performance.now();
        const sample = () => {
          const paper = el.querySelector<HTMLElement>(".mupdf-page")!;
          samples.push({
            viewport: el.clientWidth,
            gutter:
              Number.parseFloat(
                getComputedStyle(el.querySelector("[data-pdf-scroll-content]")!)
                  .paddingLeft,
              ) +
              Number.parseFloat(
                getComputedStyle(el.querySelector("[data-pdf-scroll-content]")!)
                  .paddingRight,
              ),
            moving:
              document
                .querySelector("[data-workspace-layout-animating]")
                ?.getAttribute("data-workspace-layout-animating") === "true",
            width: paper.getBoundingClientRect().width,
            declaredWidth: paper.style.width,
            fade: Boolean(
              el.parentElement!.querySelector("[data-pdf-fit-crossfade]"),
            ),
          });
          if (performance.now() - start < 900)
            requestAnimationFrame(() => setTimeout(sample, 0));
          else resolve(samples);
        };
        sample();
      }),
  );
}

test("Duet preserves the PDF center through split and preview-only resizing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const scroller = page.getByTestId("pdf-scroll-container");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight * 0.55;
  });
  await page.waitForTimeout(700);
  const point = () =>
    scroller.evaluate((el) => {
      const viewport = el.getBoundingClientRect();
      const y = viewport.top + el.clientHeight / 2;
      const page = Array.from(
        el.querySelectorAll<HTMLElement>(".mupdf-page"),
      ).find((page) => {
        const r = page.getBoundingClientRect();
        return r.top <= y && r.bottom >= y;
      })!;
      const rect = page.getBoundingClientRect();
      return {
        page: page.dataset.pageNumber,
        y: (y - rect.top) / rect.height,
        width: rect.width,
      };
    });
  const initial = await point();
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  for (const name of ["PDF", "Split", "PDF", "Split"]) {
    const widths = recordMotion(scroller);
    await modes.getByRole("tab", { name, exact: true }).click();
    await expect(
      page.locator("[data-workspace-layout-animating]"),
    ).toHaveAttribute("data-workspace-layout-animating", "false");
    await page.waitForTimeout(500);
    const samples = await widths;
    const min = Math.min(...samples.map((sample) => sample.width));
    const max = Math.max(...samples.map((sample) => sample.width));
    const moving = samples.filter(
      ({ moving, width }) => moving && width > min + 2 && width < max - 2,
    );
    expect(new Set(moving.map(({ declaredWidth }) => declaredWidth)).size).toBe(
      1,
    );
    expect(
      Math.max(
        ...moving.map(({ width, viewport, gutter }) =>
          Math.abs(width - (viewport - gutter)),
        ),
      ),
    ).toBeLessThan(2);
    expect(
      new Set(
        samples
          .filter(({ width }) => width > min + 1 && width < max - 1)
          .map(({ width }) => Math.round(width)),
      ).size,
    ).toBeGreaterThan(3);
    expect(samples.some((sample) => sample.fade)).toBe(false);
    await expect(page.locator("[data-pdf-fit-crossfade]")).toHaveCount(0);
    const after = await point();
    expect(after.page).toBe(initial.page);
    expect(Math.abs(after.y - initial.y)).toBeLessThan(0.025);
    if (name === "PDF")
      expect(after.width).toBeGreaterThan(initial.width * 1.5);
  }
  await page.screenshot({
    path: test.info().outputPath("pdf-layout-anchor.png"),
  });
});

for (const mode of ["Split", "PDF"] as const) {
  test(`sidebar motion preserves the visible PDF position in ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?debug=comment-workspace&pdf");
    await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
    await page.getByRole("tab", { name: mode, exact: true }).click();
    await expect(
      page.locator("[data-workspace-layout-animating]"),
    ).toHaveAttribute("data-workspace-layout-animating", "false");
    // Let the reading anchor finish settling from the mode switch before scrolling.
    await page.waitForTimeout(250);
    const viewport = page.getByTestId("pdf-scroll-container");
    await viewport.evaluate((element) => {
      element.scrollTop = element.scrollHeight * 0.43;
    });
    await page.waitForTimeout(650);
    expect(
      await viewport.evaluate((element) => element.scrollTop),
    ).toBeGreaterThan(1);
    for (const action of ["Hide sidebar", "Show sidebar"]) {
      const motion = await page
        .getByRole("button", { name: action, exact: true })
        .evaluate(async (button) => {
          const el = document.querySelector<HTMLElement>(
            '[data-testid="pdf-scroll-container"]',
          )!;
          const center = el.getBoundingClientRect().top + el.clientHeight / 2;
          const paper = [
            ...el.querySelectorAll<HTMLElement>(".mupdf-page"),
          ].find((page) => {
            const rect = page.getBoundingClientRect();
            return rect.top < center && rect.bottom > center;
          })!;
          const canvas = paper.querySelector<HTMLCanvasElement>(
            "[data-pdf-page-canvas]",
          )!;
          const start = paper.getBoundingClientRect();
          const point = (center - start.top) / start.height;
          let verticalError = 0;
          let canvasError = 0;
          const began = performance.now();
          button.click();
          do {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => setTimeout(resolve, 0)),
            );
            const rect = paper.getBoundingClientRect();
            const middle = el.getBoundingClientRect().top + el.clientHeight / 2;
            verticalError = Math.max(
              verticalError,
              Math.abs(rect.top + rect.height * point - middle),
            );
            canvasError = Math.max(
              canvasError,
              Math.abs(canvas.getBoundingClientRect().width - rect.width),
            );
          } while (performance.now() - began < 675);
          return {
            verticalError,
            canvasError,
            sizeChange: Math.abs(
              paper.getBoundingClientRect().width - start.width,
            ),
          };
        });
      expect(motion.sizeChange, action).toBeGreaterThan(50);
      expect(motion.verticalError, action).toBeLessThan(3);
      expect(motion.canvasError, action).toBeLessThan(2);
    }
  });
}

test("dragging the split divider keeps the PDF anchored and resumes sync immediately", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route("**/__demo/compile", (route) =>
    route.fulfill({
      json: {
        pdf,
        sourceMap: {
          inputs: { 1: "sample.tex" },
          boxes: [1, 2, 3].map((page) => ({
            page,
            x: 100,
            y: 300,
            width: 200,
            height: 10,
            sources: [{ tag: 1, line: 12 + (page - 1) * 40 }],
          })),
        },
      },
    }),
  );
  await page.goto("/?debug=comment-workspace&pdf");
  const viewport = page.getByTestId("pdf-scroll-container");
  const canvas = viewport.locator(
    '[data-page-number="2"] [data-pdf-page-canvas]',
  );
  await expect(viewport.locator(".mupdf-text-layer").first()).toBeVisible();
  await viewport.evaluate((element) => {
    const paper = element
      .querySelector('[data-page-number="2"]')!
      .getBoundingClientRect();
    element.scrollTop +=
      paper.top +
      paper.height * 0.45 -
      element.getBoundingClientRect().top -
      element.clientHeight / 2;
  });
  await expect(canvas).toHaveAttribute("data-pdf-rendered-scale", /\d/);
  const initialRaster = (await canvas.getAttribute("data-pdf-rendered-scale"))!;
  const divider = page.locator('[data-workspace-resize-seam="true"]:visible');
  const bounds = (await divider.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + 100;
  await page.mouse.move(x, y);

  const trace = await viewport.evaluateHandle((element) => {
    const paper = element.querySelector('[data-page-number="2"]')!;
    const canvas = paper.querySelector("[data-pdf-page-canvas]")!;
    const center = () =>
      element.getBoundingClientRect().top + element.clientHeight / 2;
    const initial = paper.getBoundingClientRect();
    const fraction = (center() - initial.top) / initial.height;
    const inset =
      Number.parseFloat(
        getComputedStyle(element).getPropertyValue("--pdf-minimap-inset"),
      ) || 0;
    const samples: {
      pane: number;
      paperError: number;
      canvasError: number;
      readingError: number;
      raster: string | null;
    }[] = [];
    let frame = 0;
    let timer = 0;
    const sample = () => {
      const rect = paper.getBoundingClientRect();
      const pane = element.clientWidth;
      samples.push({
        pane,
        paperError: Math.abs(pane - 32 - inset - rect.width),
        canvasError: Math.abs(
          canvas.getBoundingClientRect().width - rect.width,
        ),
        readingError: Math.abs(rect.top + rect.height * fraction - center()),
        raster: canvas.getAttribute("data-pdf-rendered-scale"),
      });
      frame = requestAnimationFrame(() => {
        timer = window.setTimeout(sample, 0);
      });
    };
    sample();
    return {
      samples,
      stop() {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      },
    };
  });
  let rastersDuringDrag: (string | null)[];
  await page.mouse.down();
  try {
    await page.mouse.move(x - 160, y, { steps: 10 });
    await page.waitForTimeout(350);
    await page.screenshot({
      path: test.info().outputPath("pdf-during-divider-drag.png"),
    });
    await page.mouse.move(x + 130, y, { steps: 12 });
    await page.mouse.move(x - 90, y, { steps: 10 });
    rastersDuringDrag = await trace.evaluate(({ samples }) => [
      ...new Set(samples.map(({ raster }) => raster)),
    ]);
  } finally {
    await page.mouse.up();
  }
  await expect(canvas).not.toHaveAttribute(
    "data-pdf-rendered-scale",
    initialRaster,
  );
  const samples = await trace.evaluate(({ samples, stop }) => {
    stop();
    return samples;
  });
  await trace.dispose();
  const paneWidths = samples.map(({ pane }) => pane);
  expect(Math.max(...paneWidths) - Math.min(...paneWidths)).toBeGreaterThan(
    200,
  );
  expect(rastersDuringDrag).toEqual([initialRaster]);
  expect(Math.max(...samples.map(({ paperError }) => paperError))).toBeLessThan(
    2,
  );
  expect(
    Math.max(...samples.map(({ canvasError }) => canvasError)),
  ).toBeLessThan(2);
  expect(
    Math.max(...samples.map(({ readingError }) => readingError)),
  ).toBeLessThan(3);

  for (const driver of ["pdf", "editor"] as const) {
    const bounds = (await divider.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + 100;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (driver === "pdf" ? 60 : -60), y, { steps: 5 });
    const afterRelease = await page.evaluateHandle((side) => {
      const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
      const pdf = document.querySelector<HTMLElement>(
        '[data-testid="pdf-scroll-container"]',
      )!;
      const [leader, follower] = side === "pdf" ? [pdf, editor] : [editor, pdf];
      const done = new Promise<{
        leaderError: number;
        followerOffsets: number[];
      }>((resolve) => {
        window.addEventListener(
          "pointerup",
          () => {
            // Send one scroll in the first frame, before the resize has settled.
            requestAnimationFrame(async () => {
              const start = follower.scrollTop;
              leader.dispatchEvent(
                new WheelEvent("wheel", { deltaY: 210, bubbles: true }),
              );
              leader.scrollTop += 210;
              const intended = leader.scrollTop;
              const began = performance.now();
              const followerOffsets = [0];
              do {
                await new Promise(requestAnimationFrame);
                followerOffsets.push(follower.scrollTop - start);
              } while (performance.now() - began < 700);
              resolve({
                leaderError: Math.abs(leader.scrollTop - intended),
                followerOffsets,
              });
            });
          },
          { capture: true, once: true },
        );
      });
      return { done };
    }, driver);
    await page.mouse.up();
    const { leaderError, followerOffsets } = await afterRelease.evaluate(
      ({ done }) => done,
    );
    await afterRelease.dispose();
    const total = followerOffsets.at(-1)!;
    expect(leaderError, driver).toBeLessThan(3);
    expect(total, driver).toBeGreaterThan(20);
    expect(
      followerOffsets.some(
        (offset) => offset > total * 0.1 && offset < total * 0.9,
      ),
      driver,
    ).toBe(true);
  }
});

test("fit buttons keep their zoom animation and manual scale does not crossfade on layout changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  const scroller = page.getByTestId("pdf-scroll-container");
  await expect(scroller.locator(".mupdf-text-layer").first()).toBeVisible();
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  await page.waitForTimeout(650);
  for (const name of ["Fit height", "Fit width"]) {
    const motion = recordMotion(scroller);
    await page.getByRole("button", { name, exact: true }).click();
    const samples = await motion;
    const min = Math.min(...samples.map(({ width }) => width));
    const max = Math.max(...samples.map(({ width }) => width));
    expect(
      new Set(
        samples
          .filter(({ width }) => width > min + 1 && width < max - 1)
          .map(({ width }) => Math.round(width)),
      ).size,
    ).toBeGreaterThan(3);
    expect(samples.some(({ fade }) => fade)).toBe(false);
  }
  const input = page.getByRole("textbox", { name: "Zoom percentage" });
  await input.fill("125%");
  await input.press("Enter");
  await page.waitForTimeout(250);
  const motion = recordMotion(scroller);
  await modes.getByRole("tab", { name: "Split", exact: true }).click();
  const samples = await motion;
  expect(
    Math.max(...samples.map(({ width }) => width)) -
      Math.min(...samples.map(({ width }) => width)),
  ).toBeLessThan(1);
  expect(samples.some(({ fade }) => fade)).toBe(false);
  await expect(input).toHaveValue("125%");
});

test("a closing PDF keeps its zoom and reopening starts at the destination zoom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf&chat-status");
  await expect(page.locator("[data-workspace-mode-area]")).toHaveAttribute(
    "data-chat-layout",
    "workspace",
  );
  const modes = page.getByRole("tablist", { name: "Chat workspace content" });
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  await page.waitForTimeout(600);
  const scroller = page.getByTestId("pdf-scroll-container");
  const initial = await scroller
    .locator(".mupdf-page")
    .first()
    .evaluate((el) => el.getBoundingClientRect().width);
  const closing = recordMotion(scroller);
  await modes.getByRole("tab", { name: "Editor", exact: true }).click();
  const closed = await closing;
  expect(
    Math.max(...closed.map((frame) => frame.width)) -
      Math.min(...closed.map((frame) => frame.width)),
  ).toBeLessThan(1);
  // Reopen into a different destination size, rather than reusing the old zoom.
  await page.setViewportSize({ width: 1200, height: 900 });
  const opening = recordMotion(scroller);
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  const opened = await opening;
  const visibleOpening = opened.filter(
    (frame) => frame.moving && frame.viewport > 10,
  );
  expect(visibleOpening.length).toBeGreaterThan(3);
  expect(
    Math.max(...visibleOpening.map((frame) => frame.width)) -
      Math.min(...visibleOpening.map((frame) => frame.width)),
  ).toBeLessThan(1);
  const final = opened.at(-1)!;
  expect(Math.abs(final.width - (final.viewport - final.gutter))).toBeLessThan(
    1,
  );
  expect(final.width).toBeLessThan(initial - 50);
  await page.getByRole("button", { name: "Half", exact: true }).click();
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  await expect(page.locator("[data-pdf-fit-crossfade]")).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath("pdf-fit-after-chat-layout.png"),
  });
});

test("fit controls and rapid panel switches leave no visual effects", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  await expect(
    page.getByRole("button", { name: "Fit height", exact: true }),
  ).toBeVisible();
  const changedWhileMoving = await modes
    .getByRole("tab", { name: "PDF", exact: true })
    .evaluate(async (tab) => {
      const group = document.querySelector(
        "[data-workspace-layout-animating]",
      )!;
      const deadline = performance.now() + 2500;
      tab.click();
      do {
        await new Promise(requestAnimationFrame);
        if (group.getAttribute("data-workspace-layout-animating") === "true") {
          const fit = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Fit height"]',
          )!;
          fit.click();
          return true;
        }
      } while (performance.now() < deadline);
      return false;
    });
  expect(changedWhileMoving).toBe(true);
  await expect(
    page.getByRole("button", { name: "Fit height", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-pdf-fit-crossfade]")).toHaveCount(0);
  await page.getByRole("button", { name: "Fit width", exact: true }).click();
  for (const name of ["Split", "PDF", "Split", "PDF"])
    await modes.getByRole("tab", { name, exact: true }).click();
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  await expect(page.locator("[data-pdf-fit-crossfade]")).toHaveCount(0);
  await expect(page.locator("[data-pdf-fit-concealed]")).toHaveCount(0);
  await expect(page.locator("[data-pdf-scroll-content]")).toHaveCSS(
    "filter",
    "none",
  );
  await expect(page.locator("[data-pdf-scroll-content]")).toHaveCSS(
    "opacity",
    "1",
  );
});

test("reduced motion still fits the final panel without visual effects", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto("/?debug=comment-workspace&pdf");
  const scroller = page.getByTestId("pdf-scroll-container");
  await expect(scroller.locator(".mupdf-text-layer").first()).toBeVisible();
  const motion = recordMotion(scroller);
  await page
    .getByRole("tablist", { name: "Workspace view mode" })
    .getByRole("tab", { name: "PDF", exact: true })
    .click();
  expect((await motion).some(({ fade }) => fade)).toBe(false);
  await expect(page.locator("[data-pdf-fit-concealed]")).toHaveCount(0);
  const fitError = await scroller.evaluate((el) => {
    const content = getComputedStyle(
      el.querySelector("[data-pdf-scroll-content]")!,
    );
    return (
      el.clientWidth -
      el.querySelector(".mupdf-page")!.getBoundingClientRect().width -
      Number.parseFloat(content.paddingLeft) -
      Number.parseFloat(content.paddingRight)
    );
  });
  expect(Math.abs(fitError)).toBeLessThan(1);
});
