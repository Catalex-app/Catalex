import { expect, test, type Page } from "@playwright/test";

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
  { deadline = 600, minimumPositions = 5 } = {},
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
    await page.mouse.wheel(0, 45);
    await page.waitForTimeout(16);
  }
  const motion = await page.evaluate(() => ({
    frames: (window as any).syncFrames as { time: number; top: number }[],
    start: (window as any).syncFrameStart as number,
  }));
  expect(
    motion.frames.filter(
      (frame) =>
        frame.time < deadline && Math.abs(frame.top - motion.start) > 20,
    ).length,
  ).toBeGreaterThan(3);
  expect(
    new Set(
      motion.frames
        .filter((frame) => frame.time < deadline)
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
  await page.screenshot({
    path: test.info().outputPath("continuous-sync.png"),
  });
  await page.getByTestId("simulate-latex-recompile").click();
  await expect(page.getByTestId("synctex-map-calls")).toHaveText("2");
});

for (const driver of ["editor", "pdf"] as const) {
  test(`small ${driver}-led scrolls follow from the top without a jump`, async ({
    page,
  }) => {
    await ready(page, "cached-map&leading-gap");
    const editor = page.locator(".cm-scroller");
    const pdf = page.getByTestId("pdf-scroll-container");
    const [leader, follower] =
      driver === "editor" ? [editor, pdf] : [pdf, editor];
    await leader.hover();
    const followerHeight = await follower.evaluate(
      (element) => element.clientHeight,
    );
    let previous = await follower.evaluate((element) => element.scrollTop);

    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, 28);
      await expect
        .poll(() => follower.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(previous);
      await page.waitForTimeout(280);
      const top = await follower.evaluate((element) => element.scrollTop);
      expect(top - previous).toBeLessThan(followerHeight / 3);
      previous = top;
    }
  });
}

for (const driver of ["editor", "pdf"] as const) {
  test(`a cached ${driver} scroll moves the follower in steps without feedback`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await ready(page, "cached-map");
    const { movement, sourceMovement } = await page.evaluate(async (side) => {
      const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
      const pdf = document.querySelector<HTMLElement>(
        '[data-testid="pdf-scroll-container"]',
      )!;
      const [leader, follower] =
        side === "editor" ? [editor, pdf] : [pdf, editor];
      const initial = follower.scrollTop;
      const movement = [0];
      const led = leader.scrollTop + 600;
      leader.scrollTop = led;
      let sourceMovement = 0;
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        movement.push(follower.scrollTop - initial);
        sourceMovement = Math.max(
          sourceMovement,
          Math.abs(leader.scrollTop - led),
        );
      } while (performance.now() - start < 950);
      return { movement, sourceMovement };
    }, driver);
    const total = movement.at(-1)!;
    expect(total).toBeGreaterThan(50);
    expect(
      movement.some((offset) => offset > total * 0.1 && offset < total * 0.9),
    ).toBe(true);
    expect(sourceMovement).toBeLessThan(2);
  });
}

for (const driver of ["editor", "pdf"] as const) {
  test(`${driver}-led scrolling follows the same reading order past a relocated figure`, async ({
    page,
  }) => {
    // Inspect the mapping directly. The other scroll tests exercise easing.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await ready(page, "float-map");
    const nativeCalls = page.getByTestId(
      driver === "editor" ? "synctex-view-calls" : "synctex-edit-calls",
    );
    const before = await nativeCalls.textContent();
    const { positions, followerHeight, distanceFromEnd } = await page.evaluate(
      async (side) => {
        const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
        const pdf = document.querySelector<HTMLElement>(
          '[data-testid="pdf-scroll-container"]',
        )!;
        const [leader, follower] =
          side === "editor" ? [editor, pdf] : [pdf, editor];
        const line = editor.querySelector(".cm-line")!.getBoundingClientRect();
        const paper = pdf.querySelector(".mupdf-page")!.getBoundingClientRect();
        const start =
          side === "editor"
            ? editor.scrollTop +
              line.top -
              editor.getBoundingClientRect().top -
              editor.clientHeight / 2 +
              line.height * 41
            : pdf.scrollTop +
              paper.bottom -
              pdf.getBoundingClientRect().top -
              pdf.clientHeight / 2 -
              paper.height * 0.19;
        const step = side === "editor" ? line.height / 2 : paper.height / 100;
        const settle = async () => {
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        };
        const positions = [];
        for (let i = 0; i < 38; i++) {
          leader.scrollTop = start + step * i;
          await settle();
          positions.push(follower.scrollTop);
        }
        leader.scrollTop = leader.scrollHeight;
        await settle();
        return {
          positions,
          followerHeight: follower.clientHeight,
          distanceFromEnd:
            follower.scrollHeight - follower.clientHeight - follower.scrollTop,
        };
      },
      driver,
    );
    expect(positions.at(-1)! - positions[0]).toBeGreaterThan(100);
    expect(new Set(positions.slice(10, 28)).size).toBeGreaterThan(12);
    for (let i = 1; i < positions.length; i++) {
      const step = positions[i] - positions[i - 1];
      expect(step).toBeGreaterThanOrEqual(-1);
      expect(step).toBeLessThan(followerHeight / 4);
    }
    expect(distanceFromEnd).toBeLessThan(2);
    await expect(nativeCalls).toHaveText(before!);
  });
}

test("missing maps use bounded serialized native lookups during continuous input", async ({
  page,
}) => {
  await ready(page, "slow-native");
  const editor = page.locator(".cm-scroller");
  const pdf = page.getByTestId("pdf-scroll-container");
  const viewCalls = page.getByTestId("synctex-view-calls");
  // Start in the document body so the first mapped position can be centered.
  await editor.hover();
  await page.mouse.wheel(0, 750);
  await expect
    .poll(() => pdf.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(100);
  await page.waitForTimeout(450);
  const viewBefore = Number(await viewCalls.textContent());
  const slowLookup = { deadline: 900, minimumPositions: 1 };
  await stream(page, "editor", slowLookup);
  await page.waitForTimeout(400);
  await stream(page, "pdf", slowLookup);
  await page.waitForTimeout(400);
  const shell = page.getByTestId("latex-scroll-sync-harness-shell");
  await expect(shell).toHaveAttribute("data-native-concurrency", "1");
  expect(Number(await viewCalls.textContent()) - viewBefore).toBeLessThan(13);
  expect(
    Number(await page.getByTestId("synctex-edit-calls").textContent()),
  ).toBeLessThan(13);
  await page
    .getByRole("button", { name: "Disable synchronized scrolling" })
    .click();
  const top = await pdf.evaluate((e) => e.scrollTop);
  await editor.hover();
  await page.mouse.wheel(0, 1000);
  await page.waitForTimeout(350);
  expect(await pdf.evaluate((e) => e.scrollTop)).toBe(top);
});

test("a delayed native lookup moves the PDF through intermediate positions", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await ready(page, "slow-native");
  const positions = await page.evaluate(async () => {
    const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
    const pdf = document.querySelector<HTMLElement>(
      '[data-testid="pdf-scroll-container"]',
    )!;
    const initial = pdf.scrollTop;
    const positions = [initial];
    const start = performance.now();
    editor.scrollTop += 500;
    do {
      await new Promise(requestAnimationFrame);
      positions.push(pdf.scrollTop);
    } while (performance.now() - start < 1000);
    return positions;
  });
  const distance = Math.abs(positions.at(-1)! - positions[0]);
  expect(distance).toBeGreaterThan(30);
  expect(
    positions.some((top) => {
      const moved = Math.abs(top - positions[0]);
      return moved > distance * 0.1 && moved < distance * 0.9;
    }),
  ).toBe(true);
  await expect(page.locator("[data-navigation-highlight='pdf']")).toHaveCount(
    0,
  );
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
  test(`cached ${driver}-led scrolling settles without a late jump`, async ({
    page,
  }) => {
    await ready(page, "cached-map");
    const nativeCalls = page.getByTestId(
      driver === "editor" ? "synctex-view-calls" : "synctex-edit-calls",
    );
    const before = await nativeCalls.textContent();
    await stream(page, driver);
    // Observe the end of the follow motion and the old native-correction window.
    await page.waitForTimeout(60);
    const frames = await page.evaluate(async (driver) => {
      const follower = document.querySelector<HTMLElement>(
        driver === "editor"
          ? '[data-testid="pdf-scroll-container"]'
          : ".cm-scroller",
      )!;
      const samples: { top: number; left: number; time: number }[] = [];
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const sample = () => {
          const time = performance.now() - start;
          samples.push({
            top: follower.scrollTop,
            left: follower.scrollLeft,
            time,
          });
          if (time < 600) requestAnimationFrame(sample);
          else resolve();
        };
        requestAnimationFrame(sample);
      });
      return samples;
    }, driver);
    const settled = frames.filter(({ time }) => time >= 350);
    expect(settled.length).toBeGreaterThan(1);
    expect(
      Math.max(...settled.map(({ top }) => top)) -
        Math.min(...settled.map(({ top }) => top)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.max(...frames.map(({ left }) => left)) -
        Math.min(...frames.map(({ left }) => left)),
    ).toBeLessThanOrEqual(1);
    expect(
      frames.every(
        ({ top }, index) => index === 0 || top >= frames[index - 1].top - 1,
      ),
    ).toBe(true);
    await expect(nativeCalls).toHaveText(before!);
    await page.screenshot({
      path: test.info().outputPath(`idle-${driver}-stable.png`),
    });
  });
}
