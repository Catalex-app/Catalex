import { expect, test, type Page, type Locator } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function observeScroll(page: Page, scroller: Locator) {
  await scroller.evaluate((element) => {
    const samples: number[] = [];
    const editor = element.closest(".cm-editor");
    const win = window as unknown as { navigationMaxRenderedLines: number };
    win.navigationMaxRenderedLines = 0;
    const began = performance.now();
    (
      window as unknown as { navigationSamples: Promise<number[]> }
    ).navigationSamples = new Promise((resolve) => {
      const sample = () => {
        samples.push(element.scrollTop);
        if (editor)
          win.navigationMaxRenderedLines = Math.max(
            win.navigationMaxRenderedLines,
            editor.querySelectorAll(".cm-line").length,
          );
        if (performance.now() - began < 650) requestAnimationFrame(sample);
        else resolve(samples);
      };
      sample();
    });
  });
  return async () => {
    const samples = await page.evaluate(
      () =>
        (window as unknown as { navigationSamples: Promise<number[]> })
          .navigationSamples,
    );
    const start = samples[0];
    const end = samples.at(-1)!;
    expect(Math.abs(end - start)).toBeGreaterThan(100);
    const between = samples.filter(
      (value) =>
        value > Math.min(start, end) + 2 && value < Math.max(start, end) - 2,
    );
    expect(new Set(between.map(Math.round)).size).toBeGreaterThan(2);
    return samples;
  };
}

test("delayed Locate highlights the destination once without per-frame native mappings @core", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install();
  await page.goto("/?debug=latex-scroll-sync&slow-native");
  await expect(
    page.getByTestId("latex-scroll-sync-harness-shell"),
  ).toHaveAttribute("data-ready", "true");
  // The harness has bytes before the PDF viewport and initial source map
  // are ready. Let that layout finish before positioning the caret.
  await expect(page.locator(".mupdf-page")).toHaveCount(8);
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  await expect(page.getByTestId("synctex-map-calls")).toHaveText("1");
  await page
    .getByRole("button", {
      name: "Disable synchronized scrolling",
      exact: true,
    })
    .click();
  const editor = page.locator(".cm-scroller");
  const pdf = page.getByTestId("pdf-scroll-container");
  await page.locator(".cm-content").click();
  await page.locator(".cm-content").press("ControlOrMeta+End");
  await expect
    .poll(async () =>
      Number(await page.getByTestId("latex-editor-cursor").textContent()),
    )
    .toBeGreaterThan(10_000);
  await expect
    .poll(() => editor.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(100);
  // The fixture defers SyncTeX for 220 ms. Control the response and glide together.
  await page.clock.pauseAt(new Date(Date.now() + 500));
  await pdf.evaluate((element) => {
    element.scrollTop = 0;
  });
  const callsBefore = Number(
    await page.getByTestId("synctex-view-calls").textContent(),
  );
  await page.evaluate(async () => {
    const clientPath = "/src/renderer/lib/mupdf/mupdf-client.ts";
    const scrollPath = "/src/renderer/lib/navigation-scroll.ts";
    const { getMupdfClient } = await import(clientPath);
    const { isNavigationScrolling } = await import(scrollPath);
    const client = getMupdfClient();
    const original = client.drawPage.bind(client);
    const win = window as unknown as {
      navigationDraws: number;
      navigationObserverAdds: number;
    };
    win.navigationDraws = 0;
    win.navigationObserverAdds = 0;
    const observe = IntersectionObserver.prototype.observe;
    IntersectionObserver.prototype.observe = function (element) {
      if (element.classList.contains("mupdf-page"))
        win.navigationObserverAdds++;
      return observe.call(this, element);
    };
    client.drawPage = (...args: unknown[]) => {
      const scroll = document.querySelector(
        '[data-testid="pdf-scroll-container"]',
      );
      if (scroll && isNavigationScrolling(scroll)) win.navigationDraws++;
      return original(...args);
    };
  });
  const pdfSamples = await observeScroll(page, pdf);
  await page
    .getByRole("button", { name: "Locate PDF position", exact: true })
    .click();
  await page.clock.runFor(100);
  await expect(page.locator("[data-navigation-highlight]")).toHaveCount(0);
  expect(await pdf.evaluate((element) => element.scrollTop)).toBe(0);
  await page.clock.runFor(600);
  await pdfSamples();
  await expect(
    page.locator('[data-navigation-highlight="pdf"]'),
  ).toBeInViewport();
  await expect(
    page.locator('[data-navigation-highlight="editor"]'),
  ).toHaveCount(0);
  await saveEvidence(page, test.info().outputPath("located-pdf.png"));
  expect(
    Number(await page.getByTestId("synctex-view-calls").textContent()) -
      callsBefore,
  ).toBe(1);
  expect(
    await page.evaluate(
      () => (window as unknown as { navigationDraws: number }).navigationDraws,
    ),
  ).toBe(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { navigationObserverAdds: number })
          .navigationObserverAdds,
    ),
  ).toBe(0);
  await editor.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => editor.evaluate((el) => el.scrollTop)).toBe(0);
  const editsBefore = Number(
    await page.getByTestId("synctex-edit-calls").textContent(),
  );
  const editorSamples = await observeScroll(page, editor);
  await page
    .getByRole("button", { name: "Locate editor position", exact: true })
    .click();
  await page.clock.runFor(700);
  await editorSamples();
  await expect(
    page.locator('[data-navigation-highlight="editor"]'),
  ).toBeInViewport();
  expect(
    Number(await page.getByTestId("synctex-edit-calls").textContent()) -
      editsBefore,
  ).toBe(1);
  await saveEvidence(page, test.info().outputPath("located-editor.png"));

  const editorHighlight = page.locator('[data-navigation-highlight="editor"]');
  await page.clock.runFor(1200);
  await expect(editorHighlight).toHaveCount(0);
  await pdf
    .locator('[data-page-number="7"]')
    .dblclick({ position: { x: 110, y: 110 } });
  await expect(page.getByTestId("synctex-edit-calls")).toHaveText(
    String(editsBefore + 2),
  );
  // Advance past the 220 ms delayed SyncTeX call, let React's MessageChannel
  // commit the jump effect, then drive the 180 ms glide and highlight frame.
  await page.clock.runFor(250);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      }),
  );
  await page.clock.runFor(350);
  await expect(editorHighlight).toBeInViewport();
  await saveEvidence(
    page,
    test.info().outputPath("double-click-located-editor.png"),
  );
  await page.clock.resume();
});

test("reduced motion locates the PDF immediately", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?debug=latex-scroll-sync");
  await expect(
    page.getByTestId("latex-scroll-sync-harness-shell"),
  ).toHaveAttribute("data-ready", "true");
  await page
    .getByRole("button", {
      name: "Disable synchronized scrolling",
      exact: true,
    })
    .click();
  await page.locator(".cm-content").click();
  await page.locator(".cm-content").press("ControlOrMeta+End");
  await page
    .getByRole("button", { name: "Locate PDF position", exact: true })
    .click();
  const pdf = page.getByTestId("pdf-scroll-container");
  await expect
    .poll(() => pdf.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(100);
  expect(
    await pdf.evaluate(async (element) => {
      const path = "/src/renderer/lib/navigation-scroll.ts";
      const { isNavigationScrolling } = await import(path);
      return isNavigationScrolling(element);
    }),
  ).toBe(false);
  const highlight = page.locator('[data-navigation-highlight="pdf"]');
  await expect(highlight).toBeVisible();
  await expect(highlight).toHaveCount(0);
  await page.getByRole("button", { name: "Locate PDF position" }).click();
  await expect(highlight).toBeVisible();
});

test("PDF highlight clicks animate the source comment into view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install();
  await page.goto("/?debug=comment-workspace&pdf");
  const highlight = page.locator('[data-pdf-comment-id="A-9"]').first();
  await expect(highlight).toBeAttached();
  await highlight.evaluate((element) =>
    element.scrollIntoView({ block: "center" }),
  );
  const editor = page.locator(".cm-scroller").first();
  await editor.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.clock.pauseAt(new Date(Date.now() + 500));
  const samples = await observeScroll(page, editor);
  const bounds = (await highlight.boundingBox())!;
  await page.mouse.click(bounds.x + 3, bounds.y + bounds.height / 2);
  await expect(highlight).toHaveAttribute("aria-pressed", "true");
  await page.clock.runFor(700);
  await page.clock.resume();
  await samples();
  const card = page.locator(
    '.cm-editor .cm-inlineCommentCard[data-inline-comment-id="A-9"]',
  );
  await expect(card).toBeVisible();
  const target = (await card.boundingBox())!;
  const viewport = (await editor.boundingBox())!;
  expect(
    Math.abs(target.y + target.height / 2 - viewport.y - viewport.height / 2),
  ).toBeLessThan(12);
  await saveEvidence(page, test.info().outputPath("located-comment.png"));
});

test("a 100,000-line editor stays virtualized during navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install();
  await page.goto("/?debug=editor-scroll");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(path);
    const content = Array.from(
      { length: 100_000 },
      (_, i) => `Long editor row ${String(i + 1).padStart(6, "0")}`,
    ).join("\n");
    useDocumentStore.getState().updateFileContent("main.tex", content);
  });
  await expect(page.locator(".cm-content")).toContainText(
    "Long editor row 000001",
  );
  const editor = page.locator(".cm-scroller");
  // Drive the glide and sampler on the same clock so slow frames can't skip steps.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const samples = await observeScroll(page, editor);
  await page.evaluate(async () => {
    const path = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(path);
    const store = useDocumentStore.getState();
    store.requestJumpToPosition(
      store.files[0].content.indexOf("Long editor row 090000"),
    );
  });
  await page.clock.runFor(650);
  await page.clock.resume();
  await samples();
  await expect(page.locator(".cm-content")).toContainText(
    "Long editor row 090000",
  );
  expect(await page.locator(".cm-line").count()).toBeLessThan(300);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { navigationMaxRenderedLines: number })
          .navigationMaxRenderedLines,
    ),
  ).toBeLessThan(300);
});
