import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function ready(page: Page, query: string) {
  await page.goto(`/?debug=latex-scroll-sync&${query}`);
  await expect(
    page.getByTestId("latex-scroll-sync-harness-shell"),
  ).toHaveAttribute("data-ready", "true");
  await expect(page.locator(".mupdf-page")).toHaveCount(8);
  await expect(page.getByTestId("synctex-map-calls")).toHaveText("1");
  await page.waitForTimeout(650);
}

// Keep sending input past the old debounce interval. The follower must move
// during this stream, rather than only after the final event.
async function stream(
  page: Page,
  driver: "editor" | "pdf",
  delta = 45,
  minimumPositions = 5,
) {
  const leader =
    driver === "editor"
      ? page.locator(".cm-scroller")
      : page.getByTestId("pdf-scroll-container");
  await leader.hover();
  await page.evaluate((driver) => {
    const follower = document.querySelector<HTMLElement>(
      driver === "editor"
        ? '[data-testid="pdf-scroll-container"]'
        : ".cm-scroller",
    )!;
    const start = performance.now();
    const frames: { time: number; top: number }[] = [];
    (window as any).syncFrames = frames;
    (window as any).syncFrameStart = follower.scrollTop;
    const sample = () => {
      frames.push({ time: performance.now() - start, top: follower.scrollTop });
      if (performance.now() - start < 1100) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, driver);
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(16);
  }
  const motion = await page.evaluate(() => ({
    frames: (window as any).syncFrames as { time: number; top: number }[],
    start: (window as any).syncFrameStart as number,
  }));
  expect(
    motion.frames.filter(
      (frame) => frame.time < 600 && Math.abs(frame.top - motion.start) > 20,
    ).length,
  ).toBeGreaterThan(3);
  expect(
    new Set(
      motion.frames
        .filter((frame) => frame.time < 600)
        .map((frame) => Math.round(frame.top)),
    ).size,
  ).toBeGreaterThan(minimumPositions);
}

test("cached mapping follows continuous scrolling in both directions without native work per frame", async ({
  page,
}) => {
  await ready(page, "cached-map");
  const viewBefore = Number(
    await page.getByTestId("synctex-view-calls").textContent(),
  );
  await stream(page, "editor");
  const viewAfter = Number(
    await page.getByTestId("synctex-view-calls").textContent(),
  );
  expect(viewAfter - viewBefore).toBeLessThanOrEqual(1);
  await page.waitForTimeout(350);
  const editBefore = Number(
    await page.getByTestId("synctex-edit-calls").textContent(),
  );
  await stream(page, "pdf");
  expect(
    Number(await page.getByTestId("synctex-edit-calls").textContent()) -
      editBefore,
  ).toBeLessThanOrEqual(1);
  await page.waitForTimeout(350);
  await expect(page.getByTestId("latex-editor-cursor")).toHaveText("0");
  await expect(page.getByTestId("synctex-map-calls")).toHaveText("1");
  await saveEvidence(page, test.info().outputPath("continuous-sync.png"));
  await page.getByTestId("simulate-latex-recompile").click();
  await expect(page.getByTestId("synctex-map-calls")).toHaveText("2");
});

test("missing maps use bounded serialized native lookups during continuous input", async ({
  page,
}) => {
  await ready(page, "slow-native");
  await stream(page, "editor", 45, 1);
  await page.waitForTimeout(400);
  await stream(page, "pdf", 45, 1);
  await page.waitForTimeout(400);
  const shell = page.getByTestId("latex-scroll-sync-harness-shell");
  await expect(shell).toHaveAttribute("data-native-concurrency", "1");
  expect(
    Number(await page.getByTestId("synctex-view-calls").textContent()),
  ).toBeLessThan(13);
  expect(
    Number(await page.getByTestId("synctex-edit-calls").textContent()),
  ).toBeLessThan(13);
  await page
    .getByRole("button", { name: "Disable synchronized scrolling" })
    .click();
  const top = await page
    .getByTestId("pdf-scroll-container")
    .evaluate((e) => e.scrollTop);
  await page.locator(".cm-scroller").hover();
  await page.mouse.wheel(0, 1000);
  await page.waitForTimeout(350);
  expect(
    await page.getByTestId("pdf-scroll-container").evaluate((e) => e.scrollTop),
  ).toBe(top);
});

test("changing the scroll driver discards old results and shares one native request budget @core", async ({
  page,
}) => {
  await ready(page, "slow-native");
  const view = page.getByTestId("synctex-view-calls");
  const before = Number(await view.textContent());
  await page.locator(".cm-scroller").hover();
  await page.mouse.wheel(0, 1800);
  await expect
    .poll(async () => Number(await view.textContent()))
    .toBeGreaterThan(before);
  const pdf = page.getByTestId("pdf-scroll-container");
  await pdf.hover();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(35);
  const target = await pdf.evaluate((e) => e.scrollTop);
  await page.waitForTimeout(550);
  expect(await pdf.evaluate((e) => e.scrollTop)).toBeCloseTo(target, 0);
  await expect(
    page.getByTestId("latex-scroll-sync-harness-shell"),
  ).toHaveAttribute("data-native-concurrency", "1");
  await page.locator(".cm-scroller").hover();
  const next = Number(await view.textContent());
  await page.mouse.wheel(0, 900);
  await expect
    .poll(async () => Number(await view.textContent()))
    .toBeGreaterThan(next);
  await page
    .getByRole("button", { name: "Disable synchronized scrolling" })
    .click();
  const disabled = await pdf.evaluate((e) => e.scrollTop);
  await page.waitForTimeout(350);
  expect(await pdf.evaluate((e) => e.scrollTop)).toBe(disabled);
});

for (const driver of ["editor", "pdf"] as const) {
  test(`cached ${driver}-led scrolling stays still after the wheel stops`, async ({
    page,
  }) => {
    await ready(page, "cached-map");
    const nativeCalls = page.getByTestId(
      driver === "editor" ? "synctex-view-calls" : "synctex-edit-calls",
    );
    const before = await nativeCalls.textContent();
    await stream(page, driver);
    // Allow the final wheel frame to propagate, then observe across the old
    // 140 ms native-correction boundary. Neither axis may jump at idle.
    await page.waitForTimeout(60);
    const frames = await page.evaluate(async (driver) => {
      const follower = document.querySelector<HTMLElement>(
        driver === "editor"
          ? '[data-testid="pdf-scroll-container"]'
          : ".cm-scroller",
      )!;
      const samples: { top: number; left: number }[] = [];
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const sample = () => {
          samples.push({ top: follower.scrollTop, left: follower.scrollLeft });
          if (performance.now() - start < 600) requestAnimationFrame(sample);
          else resolve();
        };
        requestAnimationFrame(sample);
      });
      return samples;
    }, driver);
    for (const axis of ["top", "left"] as const) {
      const positions = frames.map((frame) => frame[axis]);
      expect(
        Math.max(...positions) - Math.min(...positions),
      ).toBeLessThanOrEqual(1);
    }
    await expect(nativeCalls).toHaveText(before!);
    await saveEvidence(
      page,
      test.info().outputPath(`idle-${driver}-stable.png`),
    );
  });
}

test("a wheel on the following PDF immediately reverses sync", async ({
  page,
}) => {
  await ready(page, "cached-map");
  const pdf = page.getByTestId("pdf-scroll-container");
  await pdf.hover();
  await page.evaluate(async () => {
    const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
    const pdf = document.querySelector('[data-testid="pdf-scroll-container"]')!;
    editor.scrollTop = 1200;
    while (pdf.scrollTop < 80) await new Promise(requestAnimationFrame);
  });
  await page.mouse.wheel(0, -1200);
  await expect.poll(() => pdf.evaluate((el) => el.scrollTop)).toBe(0);
  await expect
    .poll(() => page.locator(".cm-scroller").evaluate((el) => el.scrollTop))
    .toBeLessThan(100);
  await page.waitForTimeout(300);
  expect(await pdf.evaluate((el) => el.scrollTop)).toBe(0);
});

for (const driver of ["editor", "pdf"] as const) {
  test(`${driver} follows small and scrollbar-sized steps across page breaks within two frames`, async ({
    page,
  }) => {
    await ready(page, "cached-map");
    const leader =
      driver === "editor"
        ? page.locator(".cm-scroller")
        : page.getByTestId("pdf-scroll-container");
    await leader.hover();
    await page.mouse.wheel(0, 850);
    await page.waitForTimeout(350);
    // Sample after the wheel reaches the leader, independently of input delivery.
    const samples = await leader.evaluateHandle((el) => {
      const follower = document.querySelector(
        el.matches(".cm-scroller")
          ? '[data-testid="pdf-scroll-container"]'
          : ".cm-scroller",
      )!;
      const changes: number[] = [];
      el.addEventListener("scroll", () => {
        const start = follower.scrollTop;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => changes.push(follower.scrollTop - start)),
        );
      });
      return changes;
    });
    for (let i = 0; i < 16; i++) await page.mouse.wheel(0, 3);
    await page.waitForTimeout(100);
    const updates = await samples.jsonValue();
    expect(updates.length).toBeGreaterThan(8);
    expect(Math.min(...updates)).toBeGreaterThan(0);
    await samples.dispose();
    for (const step of [3, 72]) {
      const result = await page.evaluate(
        async ({ driver, step }) => {
          const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
          const pdf = document.querySelector<HTMLElement>(
            '[data-testid="pdf-scroll-container"]',
          )!;
          const [leader, follower] =
            driver === "editor" ? [editor, pdf] : [pdf, editor];
          const page = pdf
            .querySelector(".mupdf-page")!
            .getBoundingClientRect();
          const seam =
            page.bottom -
            pdf.getBoundingClientRect().top -
            pdf.clientHeight / 2 +
            pdf.scrollTop;
          const start = driver === "pdf" ? Math.round(seam) - 90 : 600;
          leader.dispatchEvent(
            new WheelEvent("wheel", { deltaY: step, bubbles: true }),
          );
          leader.scrollTop = start;
          await new Promise((resolve) => setTimeout(resolve, 350));
          const positions = [follower.scrollTop];
          const count = step === 3 ? 60 : 32;
          let drift = 0;
          for (let i = 1; i <= count + 10; i++) {
            const top = start + Math.min(i, count) * step;
            if (i <= count) leader.scrollTop = top;
            await new Promise(requestAnimationFrame);
            drift = Math.max(drift, Math.abs(leader.scrollTop - top));
            positions.push(follower.scrollTop);
          }
          return { positions, count, drift };
        },
        { driver, step },
      );
      const { positions, count, drift } = result;
      expect(drift).toBe(0);
      expect(new Set(positions.slice(count + 2)).size).toBe(1);
      const deltas = positions.slice(1).map((top, i) => top - positions[i]);
      expect(Math.min(...deltas)).toBeGreaterThanOrEqual(0);
      // Each input must show progress within two frames, including the paper gap.
      for (let i = 0; i < count; i++)
        expect(positions[i + 3]).toBeGreaterThan(positions[i]);
      expect(new Set(positions).size).toBeGreaterThan(count * 0.8);
      if (step === 3) {
        expect(Math.max(...deltas)).toBeLessThanOrEqual(12);
        expect(positions.at(-1)! - positions[0]).toBeGreaterThan(120);
        expect(positions.at(-1)! - positions[0]).toBeLessThan(250);
      }
    }
  });
}

test("repeated editor to PDF round trips keep the same reading point", async ({
  page,
}) => {
  await ready(page, "cached-map");
  const points = await page.evaluate(async () => {
    const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
    const pdf = document.querySelector<HTMLElement>(
      '[data-testid="pdf-scroll-container"]',
    )!;
    const points = [];
    editor.scrollTop = 945;
    await new Promise((resolve) => setTimeout(resolve, 350));
    for (let i = 0; i < 6; i++) {
      const leader = i % 2 === 0 ? pdf : editor;
      leader.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 3, bubbles: true }),
      );
      leader.scrollTop += 3;
      await new Promise((resolve) => setTimeout(resolve, 75));
      leader.scrollTop -= 3;
      await new Promise((resolve) => setTimeout(resolve, 100));
      points.push([editor.scrollTop, pdf.scrollTop]);
    }
    await new Promise((resolve) => setTimeout(resolve, 550));
    points.push([editor.scrollTop, pdf.scrollTop]);
    return points;
  });
  for (const [editor, pdf] of points) {
    expect(Math.abs(editor - 945)).toBeLessThanOrEqual(1);
    expect(Math.abs(pdf - points[0][1])).toBeLessThanOrEqual(1);
  }
});

for (const pane of ["editor", "pdf", "markdown"] as const) {
  test(`a sync target cannot interrupt explicit ${pane} navigation or remove its highlight`, async ({
    page,
  }) => {
    if (pane === "markdown") {
      await page.goto("/?debug=markdown-preview");
      await expect(
        page
          .frameLocator("iframe")
          .getByRole("heading", { name: "Sync destination" }),
      ).toBeAttached();
      await page.waitForTimeout(600);
    } else await ready(page, "cached-map");
    const result = await page.evaluate(async (pane) => {
      const path = "/src/renderer/lib/navigation-scroll.ts";
      const {
        scrollForNavigation,
        highlightNavigationTarget,
        NAVIGATION_SCROLL_END,
      } = await import(path);
      const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
      const preview =
        pane === "markdown"
          ? (document.querySelector("iframe")!.contentDocument!
              .scrollingElement as HTMLElement)
          : document.querySelector<HTMLElement>(
              '[data-testid="pdf-scroll-container"]',
            )!;
      const [leader, follower] =
        pane === "editor" ? [preview, editor] : [editor, preview];
      let arrivals = 0;
      let ends = 0;
      follower.addEventListener(NAVIGATION_SCROLL_END, () => ends++);
      scrollForNavigation(follower, { top: 300 }, () => {
        arrivals++;
        highlightNavigationTarget(
          follower,
          pane,
          () =>
            new DOMRect(
              follower.getBoundingClientRect().left + 30,
              pane === "markdown"
                ? 60
                : follower.getBoundingClientRect().top + 60,
              30,
              20,
            ),
        );
      });
      leader.scrollTop = 900;
      await new Promise((resolve) => setTimeout(resolve, 400));
      return {
        arrivals,
        ends,
        top: follower.scrollTop,
        highlight: !!follower.querySelector("[data-navigation-highlight]"),
      };
    }, pane);
    expect(result).toEqual({ arrivals: 1, ends: 1, top: 300, highlight: true });
  });
}
