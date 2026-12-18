import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

import {
  openStandalonePdf,
  settleLayout,
  settleScroller,
} from "./pdf-workspace";

const pdf = readFileSync(
  new URL("../public/examples/book-standard/main.pdf", import.meta.url),
).toString("base64");

async function useBook(page: Page) {
  await page.route("**/__demo/compile", (route) =>
    route.fulfill({ json: { pdf, sourceMap: null } }),
  );
}

async function expectFit(scroller: Locator, fit: "Fit width" | "Fit height") {
  await expect
    .poll(() =>
      scroller.evaluate((el, fit) => {
        const rect = el.querySelector(".mupdf-page")!.getBoundingClientRect();
        const content = getComputedStyle(
          el.querySelector("[data-pdf-scroll-content]")!,
        );
        const horizontalPadding =
          Number.parseFloat(content.paddingLeft) +
          Number.parseFloat(content.paddingRight);
        return Math.abs(
          fit === "Fit width"
            ? rect.width - el.clientWidth + horizontalPadding
            : rect.height - el.clientHeight + 32,
        );
      }, fit),
    )
    .toBeLessThan(1);
}

async function setManualZoom(page: Page) {
  const zoom = page.getByRole("textbox", { name: "Zoom percentage" });
  await zoom.fill("125%");
  await zoom.press("Enter");
  await expect(zoom).toHaveValue("125%");
  const scroller = page.getByTestId("pdf-scroll-container");
  await settleScroller(scroller);
  const paper = scroller.locator(".mupdf-page").first();
  const initialWidth = (await paper.boundingBox())!.width;
  return async () => {
    await settleScroller(scroller);
    await expect(zoom).toHaveValue("125%");
    expect((await paper.boundingBox())!.width).toBeCloseTo(initialWidth, 0);
  };
}

// The center can fall in a page gap. Measure against the closest sheet,
// in page fractions by default or PDF points when a source map is involved.
function readingPoint(scroller: Locator, height = 1) {
  return scroller.evaluate((container, height) => {
    const center =
      container.getBoundingClientRect().top + container.clientHeight / 2;
    const pages = [...container.querySelectorAll<HTMLElement>(".mupdf-page")];
    const distance = (page: HTMLElement) => {
      const rect = page.getBoundingClientRect();
      return Math.max(rect.top - center, center - rect.bottom, 0);
    };
    const paper = pages.reduce((best, next) =>
      distance(next) < distance(best) ? next : best,
    );
    const rect = paper.getBoundingClientRect();
    return {
      page: Number(paper.dataset.pageNumber),
      y: ((center - rect.top) / rect.height) * height,
      width: rect.width,
    };
  }, height);
}

async function expectSamePoint(
  scroller: Locator,
  expected: { page: number; y: number },
) {
  await settleScroller(scroller);
  const after = await readingPoint(scroller);
  expect(after.page).toBe(expected.page);
  expect(Math.abs(after.y - expected.y)).toBeLessThan(0.025);
  return after;
}

test("Duet preserves the PDF reading point through Split reopen and resize @core", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const scroller = page.getByTestId("pdf-scroll-container");
  await settleLayout(page);
  const editor = page.locator(".cm-scroller");
  // Initial compilation suppresses reverse sync while aligning the PDF.
  // Scroll until the source follows, then set the reading point under test.
  await scroller.hover();
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 180);
      return editor.evaluate((el) => el.scrollTop);
    })
    .toBeGreaterThan(0);
  await settleScroller(scroller);
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight * 0.55;
  });
  await settleScroller(scroller);
  await settleScroller(editor);
  const sourceLine = await centerLine(editor);
  expect(sourceLine).toBeTruthy();
  const initial = await readingPoint(scroller);
  expect(initial.page).toBeGreaterThan(1);
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  for (const name of ["PDF", "Split", "PDF", "Split"]) {
    await modes.getByRole("tab", { name, exact: true }).click();
    await settleLayout(page);
    await expectFit(scroller, "Fit width");
    const after = await expectSamePoint(scroller, initial);
    if (name === "PDF")
      expect(after.width).toBeGreaterThan(initial.width * 1.5);
    else {
      expect(after.width).toBeCloseTo(initial.width, 0);
      await expect.poll(() => centerLine(editor)).toBe(sourceLine);
    }
  }
  // Resize the PDF pane without changing the selected workspace view.
  await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
  await expect
    .poll(async () => (await readingPoint(scroller)).width)
    .toBeGreaterThan(initial.width + 50);
  await settleLayout(page);
  await expectFit(scroller, "Fit width");
  await expectSamePoint(scroller, initial);
  await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await expect
    .poll(async () => (await readingPoint(scroller)).width)
    .toBeCloseTo(initial.width, 0);
  await expectSamePoint(scroller, initial);
});

for (const [mode, role] of [
  ["Split", "Duet"],
  ["PDF", "Duet"],
  ["Split", "Artisan"],
  ["PDF", "Artisan"],
] as const) {
  test(`sidebar motion preserves the visible PDF position in ${mode} (${role})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.route("**/workspace-layout.tsx*", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "function ProjectWorkspaceLayout() {",
        "$& useLayoutEffect(() => { window.workspaceCommits = (window.workspaceCommits ?? 0) + 1; });",
      );
      await route.fulfill({ response, body });
    });
    await useBook(page);
    await page.goto("/?debug=comment-workspace&pdf");
    await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
    await page.getByRole("tab", { name: role, exact: true }).click();
    if (role === "Artisan")
      await expect(page.locator("[data-chat-drawer-overlay]")).toHaveCount(0);
    await page.getByRole("tab", { name: mode, exact: true }).click();
    await settleLayout(page);
    const viewport = page.getByTestId("pdf-scroll-container");
    await viewport.evaluate((element) => {
      element.scrollTop = element.scrollHeight * 0.43;
    });
    await settleScroller(viewport);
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
          const commits = () =>
            (window as Window & { workspaceCommits: number }).workspaceCommits;
          const before = commits();
          const sidebar = document.querySelector("#project-sidebar")!;
          let startCommits = -1;
          let end = -1;
          const track = (event: Event) => {
            if (event.target !== sidebar) return;
            if (event.type === "transitionstart") startCommits = commits();
            else end = commits();
          };
          sidebar.addEventListener("transitionstart", track);
          sidebar.addEventListener("transitionend", track);
          let corrections = 0;
          let frames = 0;
          const scrollTo = el.scrollTo.bind(el);
          el.scrollTo = (options?: ScrollToOptions | number, y?: number) => {
            corrections++;
            if (typeof options === "number") scrollTo(options, y ?? 0);
            else scrollTo(options);
          };
          const began = performance.now();
          button.click();
          do {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => {
                frames++;
                setTimeout(resolve, 0);
              }),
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
          sidebar.removeEventListener("transitionstart", track);
          sidebar.removeEventListener("transitionend", track);
          el.scrollTo = scrollTo;
          return {
            total: commits() - before,
            start: startCommits,
            end,
            corrections,
            frames,
            verticalError,
            canvasError,
            sizeChange: Math.abs(
              paper.getBoundingClientRect().width - start.width,
            ),
          };
        });
      expect(motion.sizeChange, action).toBeGreaterThan(50);
      expect(motion.start, action).toBeGreaterThan(0);
      // Duet publishes measured drawer geometry as the pane resizes.
      if (role === "Artisan") {
        // Only toggle and settle should commit, never the intermediate widths.
        expect(motion.end, action).toBe(motion.start);
        expect(motion.total, action).toBeLessThanOrEqual(2);
      }
      expect(motion.corrections, action).toBeGreaterThan(0);
      expect(motion.corrections, action).toBeLessThanOrEqual(motion.frames + 2);
      expect(motion.verticalError, action).toBeLessThan(1);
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
          // Dev's inverse map interpolates within a page. Give the wheel
          // gesture distinct source lines on both sides of its destination.
          boxes: [1, 2, 3].flatMap((page) =>
            [100, 300, 500, 700].map((y, index) => ({
              page,
              x: 100,
              y,
              width: 200,
              height: 10,
              sources: [{ tag: 1, line: 2 + (page - 1) * 40 + index * 10 }],
            })),
          ),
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
    // Hold the mouse past the viewer’s 200 ms raster debounce. The bitmap
    // must stay cached for the entire drag, including when the user pauses.
    await page.waitForTimeout(350);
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
    // Let CodeMirror finish wrapping at the new width while the pointer is
    // still down. The first frame after release is reserved for user input.
    await settleScroller(page.locator(".cm-scroller"));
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
    // Dev's existing sync performs a single jump. Its direction depends on
    // the mapping, while the user-controlled pane should stay put.
    expect(Math.abs(total), driver).toBeGreaterThan(20);
  }
});

test("fit buttons resize the PDF and manual zoom survives reopening Split", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  const scroller = page.getByTestId("pdf-scroll-container");
  await expect(scroller.locator(".mupdf-text-layer").first()).toBeVisible();
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  await settleLayout(page);
  for (const fit of ["Fit height", "Fit width"] as const) {
    await page.getByRole("button", { name: fit, exact: true }).click();
    await expectFit(scroller, fit);
  }
  const checkZoom = await setManualZoom(page);
  await modes.getByRole("tab", { name: "Split", exact: true }).click();
  await settleLayout(page);
  await checkZoom();
});

test("a PDF reopened in full chat fits its new viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await settleLayout(page);
  const modes = page.getByRole("tablist", { name: "Chat workspace content" });
  const scroller = page.getByTestId("pdf-scroll-container");
  const initial = await scroller
    .locator(".mupdf-page")
    .first()
    .evaluate((el) => el.getBoundingClientRect().width);
  await modes.getByRole("tab", { name: "Editor", exact: true }).click();
  await settleLayout(page);
  await page.setViewportSize({ width: 1200, height: 900 });
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  await settleLayout(page);
  await expectFit(scroller, "Fit width");
  const final = (await scroller.locator(".mupdf-page").first().boundingBox())!;
  expect(final.width).toBeLessThan(initial - 50);
  await page.getByRole("button", { name: "Half", exact: true }).click();
  await settleLayout(page);
  await expectFit(scroller, "Fit width");
});

test("fit controls and rapid panel switches leave no visual effects", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "true");
  await page.getByRole("button", { name: "Fit height", exact: true }).click();
  await page.getByRole("button", { name: "Fit width", exact: true }).click();
  for (const name of ["Split", "PDF", "Split", "PDF"])
    await modes.getByRole("tab", { name, exact: true }).click();
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  await expectFit(page.getByTestId("pdf-scroll-container"), "Fit width");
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
  await page
    .getByRole("tablist", { name: "Workspace view mode" })
    .getByRole("tab", { name: "PDF", exact: true })
    .click();
  await settleLayout(page);
  await expectFit(scroller, "Fit width");
});

test("reduced motion keeps the chosen split and paper point through layout changes", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await useBook(page);
  await page.goto("/?debug=comment-workspace&pdf");
  const viewport = page.getByTestId("pdf-scroll-container");
  await expect(viewport.locator(".mupdf-text-layer").first()).toBeVisible();
  const divider = page.locator('[data-workspace-resize-seam="true"]:visible');
  const bounds = (await divider.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 80, bounds.y + 100, { steps: 6 });
  await page.mouse.up();
  const measure = () =>
    viewport.evaluate((el) => {
      const panel = el.closest<HTMLElement>("[data-panel]")!;
      const paper = el
        .querySelector('[data-page-number="2"]')!
        .getBoundingClientRect();
      return {
        ratio: Number(panel.style.flexGrow),
        width: paper.width,
        error:
          paper.top +
          paper.height * 0.45 -
          el.getBoundingClientRect().top -
          el.clientHeight / 2,
      };
    });
  await expect.poll(async () => (await measure()).ratio).toBeGreaterThan(55);
  const initial = await measure();
  await viewport.evaluate((el, delta) => {
    el.scrollTop += delta;
  }, initial.error);
  const check = async (width: number, ratio: number) => {
    await expect
      .poll(async () => (await measure()).width)
      .toBeCloseTo(width, 0);
    const after = await measure();
    expect(after.ratio).toBeCloseTo(ratio, 3);
    expect(Math.abs(after.error)).toBeLessThan(2);
  };
  await check(initial.width, initial.ratio);
  const modes = page.getByRole("tablist", { name: "Workspace view mode" });
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  await expect
    .poll(async () => (await measure()).width)
    .toBeGreaterThan(initial.width * 1.5);
  const full = await measure();
  expect(full.ratio).toBe(100);
  expect(Math.abs(full.error)).toBeLessThan(2);
  await modes.getByRole("tab", { name: "Split", exact: true }).click();
  await check(initial.width, initial.ratio);
  await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
  await expect
    .poll(async () => (await measure()).width)
    .toBeGreaterThan(initial.width + 100);
  expect(Math.abs((await measure()).error)).toBeLessThan(2);
  await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await check(initial.width, initial.ratio);
});

type AnchorProbeWindow = Window & {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  __anchorCalls: { view: number; edit: number };
};

async function prepareAnchorProbe(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?debug=comment-workspace&pdf");
  const layer = page.locator(".mupdf-text-layer").first();
  await expect(layer).toBeVisible();
  const size = await layer.evaluate((element) => {
    const box = (element as SVGSVGElement).viewBox.baseVal;
    return { width: box.width, height: box.height };
  });
  await settleLayout(page);
  await page.evaluate(({ width }) => {
    const win = window as AnchorProbeWindow;
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__anchorCalls = { view: 0, edit: 0 };
    win.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "synctex_view") {
        win.__anchorCalls.view++;
        return { page: 3, x: width / 2, y: 350 };
      }
      if (cmd === "synctex_edit") {
        win.__anchorCalls.edit++;
        return { file: "sample.tex", line: 90, column: 1 };
      }
      return invoke(cmd, args);
    };
  }, size);
  return size;
}

function centerLine(editor: Locator) {
  return editor.evaluate((el) => {
    const middle = el.getBoundingClientRect().top + el.clientHeight / 2;
    return Array.from(
      el.querySelectorAll(".cm-lineNumbers .cm-gutterElement"),
    ).find((line) => {
      const box = line.getBoundingClientRect();
      return box.top <= middle && box.bottom > middle;
    })?.textContent;
  });
}

for (const [sync, motion, source] of [
  [true, "normal", "paper"],
  [false, "normal", "paper"],
  [false, "normal", "short lines"],
  [false, "reduced", "paper"],
] as const) {
  test(`resizing preserves the PDF reading point with sync ${sync ? "on" : "off"} (${source}, ${motion} motion)`, async ({
    page,
  }) => {
    if (motion === "reduced")
      await page.emulateMedia({ reducedMotion: "reduce" });
    const size = await prepareAnchorProbe(page);
    const editor = page.locator(".cm-scroller");
    const pdf = page.getByTestId("pdf-scroll-container");
    if (!sync) {
      await page
        .getByRole("button", {
          name: "Disable synchronized scrolling",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("button", {
          name: "Enable synchronized scrolling",
          exact: true,
        }),
      ).toBeVisible();
      if (source === "short lines") {
        // Isolate editor scrolling from CodeMirror's reflow at the narrowest
        // animation frames. The compiled paper stays fixed in this case.
        await page.evaluate(async () => {
          const docs = "/src/renderer/stores/document-store.ts";
          const settings = "/src/renderer/stores/settings-store.ts";
          const { useDocumentStore } = await import(docs);
          const { useSettingsStore } = await import(settings);
          const state = useDocumentStore.getState();
          useSettingsStore
            .getState()
            .setProjectAutoCompile(state.projectRoot, false);
          const lines = Array.from({ length: 230 }, (_, index) =>
            String.fromCharCode(65 + (index % 26)),
          );
          state.updateFileContent(
            "sample.tex",
            [
              "\\documentclass{article}",
              "\\begin{document}",
              ...lines,
              "\\end{document}",
            ].join("\n"),
          );
        });
        await expect(editor.locator(".cm-line").nth(2)).toHaveText("A");
        await settleLayout(page);
      }
      await pdf.evaluate((container, height) => {
        const paper = container
          .querySelector<HTMLElement>('[data-page-number="3"]')!
          .getBoundingClientRect();
        container.scrollTop +=
          paper.top -
          container.getBoundingClientRect().top +
          (350 / height) * paper.height -
          container.clientHeight / 2;
      }, size.height);
    }
    const pdfBefore = await pdf.evaluate((element) => element.scrollTop);
    await editor.evaluate((element) => {
      element.scrollTop = 900;
    });
    if (sync) {
      // A cached map can align without a native lookup. Observe the reading
      // position itself, including the absence of a trailing idle correction.
      await expect
        .poll(() => pdf.evaluate((element) => element.scrollTop))
        .not.toBe(pdfBefore);
    }
    await settleScroller(pdf);
    const expected = await readingPoint(pdf, size.height);
    if (!sync) {
      await expect
        .poll(() => editor.evaluate((element) => element.scrollTop))
        .toBe(900);
      expect(expected.page).toBe(3);
      expect(Math.abs(expected.y - 350)).toBeLessThan(2);
    }
    const stableSource = motion === "reduced" || source === "short lines";
    if (stableSource) await expect.poll(() => centerLine(editor)).toBeTruthy();
    const sourceLine = await centerLine(editor);
    const before = await page.evaluate(() => ({
      ...(window as AnchorProbeWindow).__anchorCalls,
    }));
    const modes = page.getByRole("tablist", { name: "Workspace view mode" });
    for (const name of ["PDF", "Split", "PDF", "Split"]) {
      await modes.getByRole("tab", { name, exact: true }).click();
      await settleLayout(page);
      const point = await readingPoint(pdf, size.height);
      expect(point.page).toBe(expected.page);
      expect(Math.abs(point.y - expected.y)).toBeLessThan(2);
      if (stableSource && name === "Split") {
        await expect.poll(() => centerLine(editor)).toBe(sourceLine);
      }
    }
    const after = await page.evaluate(
      () => (window as AnchorProbeWindow).__anchorCalls,
    );
    if (sync) expect(after).toEqual(before);
    else {
      // Outline updates can use inverse mappings in PDF-only mode. They must
      // never relink the panes or make a new forward SyncTeX request.
      expect(after.view).toBe(0);
      await expect(
        page.getByRole("button", {
          name: "Enable synchronized scrolling",
          exact: true,
        }),
      ).toBeVisible();
      if (stableSource)
        await expect
          .poll(async () =>
            Math.abs((await editor.evaluate((el) => el.scrollTop)) - 900),
          )
          .toBeLessThanOrEqual(2);
      const independentTop = await editor.evaluate((el) => el.scrollTop);
      await pdf.hover();
      await page.mouse.wheel(0, -350);
      await expect
        .poll(async () => (await readingPoint(pdf, size.height)).y)
        .not.toBeCloseTo(expected.y, 0);
      await settleScroller(pdf);
      expect(await editor.evaluate((el) => el.scrollTop)).toBe(independentTop);
    }
  });
}

test("a hidden PDF resolves its reading anchor before opening and holds it throughout motion", async ({
  page,
}) => {
  const size = await prepareAnchorProbe(page);
  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  await page.getByRole("button", { name: "Full", exact: true }).click();
  const modes = page.getByRole("tablist", { name: "Chat workspace content" });
  await modes.getByRole("tab", { name: "Editor", exact: true }).click();
  await settleLayout(page);
  const pdf = page.getByTestId("pdf-scroll-container");
  const before = await pdf.evaluate((element) => element.scrollTop);
  const editor = page.locator(".cm-scroller");
  await editor.hover();
  await page.mouse.wheel(0, 900);
  await expect
    .poll(() => editor.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(100);
  await expect
    .poll(() => pdf.evaluate((element) => element.scrollTop))
    .not.toBe(before);
  await settleScroller(pdf);
  const expected = await readingPoint(pdf, size.height);
  const callsBeforeOpen = await page.evaluate(() => ({
    ...(window as AnchorProbeWindow).__anchorCalls,
  }));
  const motion = page.getByTestId("pdf-scroll-container").evaluate(
    (container, { height, expected }) =>
      new Promise<number[]>((resolve) => {
        const errors: number[] = [];
        const start = performance.now();
        const sample = () => {
          const moving =
            document
              .querySelector("[data-workspace-layout-animating]")
              ?.getAttribute("data-workspace-layout-animating") === "true";
          if (moving && container.clientWidth > 100) {
            const paper = container
              .querySelector<HTMLElement>(
                `[data-page-number="${expected.page}"]`,
              )!
              .getBoundingClientRect();
            const y =
              ((container.getBoundingClientRect().top +
                container.clientHeight / 2 -
                paper.top) /
                paper.height) *
              height;
            errors.push(Math.abs(y - expected.y));
          }
          if (performance.now() - start < 900)
            requestAnimationFrame(() => setTimeout(sample, 0));
          else resolve(errors);
        };
        requestAnimationFrame(() => setTimeout(sample, 0));
      }),
    { height: size.height, expected },
  );
  await modes.getByRole("tab", { name: "PDF", exact: true }).click();
  const errors = await motion;
  await settleLayout(page);
  expect(errors.length).toBeGreaterThan(3);
  expect(Math.max(...errors)).toBeLessThan(3);
  const after = await readingPoint(pdf, size.height);
  expect(after.page).toBe(expected.page);
  expect(Math.abs(after.y - expected.y)).toBeLessThan(2);
  expect(
    await page.evaluate(() => (window as AnchorProbeWindow).__anchorCalls),
  ).toEqual(callsBeforeOpen);
});

for (const width of [1440, 1024]) {
  for (const fit of ["Fit width", "Fit height"] as const) {
    test(`standalone PDF ${fit} retains its reading point across drawer and panel changes at ${width}px`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 900 });
      await openStandalonePdf(page);
      const scroller = page.getByTestId("pdf-scroll-container");
      await page.getByRole("button", { name: fit, exact: true }).click();
      await expectFit(scroller, fit);
      await settleScroller(scroller);
      await scroller.evaluate((el) => {
        const page = el.querySelectorAll<HTMLElement>(".mupdf-page")[1];
        el.scrollTop +=
          page.getBoundingClientRect().top +
          page.getBoundingClientRect().height / 2 -
          el.getBoundingClientRect().top -
          el.clientHeight / 2;
      });
      await settleScroller(scroller);
      const initial = await readingPoint(scroller);
      expect(initial.page).toBe(2);
      expect(initial.y).toBeCloseTo(0.5, 2);
      const checkReadingPoint = async () => {
        await settleLayout(page);
        await expectFit(scroller, fit);
        await expectSamePoint(scroller, initial);
      };
      for (const drawer of ["Full", "Half"]) {
        if (drawer === "Full")
          await page
            .getByRole("button", { name: "Toggle drawer", exact: true })
            .locator("..")
            .hover();
        await page.getByRole("button", { name: drawer, exact: true }).click();
        await expect(
          page.locator("[data-workspace-mode-area]"),
        ).toHaveAttribute(
          "data-chat-layout",
          drawer === "Full" ? "workspace" : "drawer",
        );
        await checkReadingPoint();
      }
      await page
        .getByRole("button", { name: "More Editor view actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Expand Editor", exact: true })
        .click();
      const expanded = page.getByRole("dialog", { name: "Editor expanded" });
      await expect(expanded).toBeVisible();
      await expect(expanded).not.toHaveAttribute("data-panel-expansion-motion");
      await checkReadingPoint();
      await page
        .getByRole("button", { name: "Restore Editor", exact: true })
        .click();
      await expect(expanded).toHaveCount(0);
      await checkReadingPoint();
      for (const mode of ["Artisan", "Duet"]) {
        await page.getByRole("tab", { name: mode, exact: true }).click();
        await expect(
          page.locator("[data-workspace-mode-area]"),
        ).toHaveAttribute("data-assistant-mode", mode.toLowerCase());
        await checkReadingPoint();
      }
      const checkZoom = await setManualZoom(page);
      await page
        .getByRole("button", { name: "Toggle drawer", exact: true })
        .locator("..")
        .hover();
      await page.getByRole("button", { name: "Full", exact: true }).click();
      await expect(page.locator("[data-workspace-mode-area]")).toHaveAttribute(
        "data-chat-layout",
        "workspace",
      );
      await settleLayout(page);
      await checkZoom();
    });
  }
}

test("standalone PDF pop-outs retain fit and manual zoom on resize", async ({
  page,
}) => {
  await openStandalonePdf(page);
  const opened = page.waitForEvent("popup");
  await page
    .getByRole("button", { name: "More Editor view actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Pop out Editor", exact: true })
    .click();
  const child = await opened;
  const scroller = child.getByTestId("pdf-scroll-container");
  await expect(scroller.locator(".mupdf-text-layer").first()).toBeVisible();
  for (const fit of ["Fit height", "Fit width"] as const) {
    await child.getByRole("button", { name: fit, exact: true }).click();
    for (const width of [800, 1200]) {
      await child.setViewportSize({ width, height: width === 800 ? 700 : 900 });
      await expectFit(scroller, fit);
    }
  }
  const checkZoom = await setManualZoom(child);
  await child.setViewportSize({ width: 800, height: 700 });
  await checkZoom();
  await child.close();
});
