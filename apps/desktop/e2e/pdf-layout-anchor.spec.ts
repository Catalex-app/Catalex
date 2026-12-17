import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { saveEvidence } from "./evidence";

const pdf = readFileSync(
  new URL("../public/examples/book-standard/main.pdf", import.meta.url),
).toString("base64");

async function useBook(page: Page) {
  await page.route("**/__demo/compile", (route) =>
    route.fulfill({ json: { pdf, sourceMap: null } }),
  );
}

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
  expect(Number(initial.page)).toBeGreaterThan(1);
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
  await saveEvidence(page, test.info().outputPath("pdf-layout-anchor.png"));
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
    await page.waitForTimeout(350);
    await saveEvidence(
      page,
      test.info().outputPath("pdf-during-divider-drag.png"),
    );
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
    // Dev's existing sync performs a single jump. Its direction depends on
    // the mapping, while the user-controlled pane should stay put.
    expect(Math.abs(total), driver).toBeGreaterThan(20);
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
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await page.waitForTimeout(600);
  const modes = page.getByRole("tablist", { name: "Chat workspace content" });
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
  await saveEvidence(
    page,
    test.info().outputPath("pdf-fit-after-chat-layout.png"),
  );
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
  await expect(viewport.locator('[data-page-number="2"]')).toHaveCSS(
    "transition-property",
    /width/,
  );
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
