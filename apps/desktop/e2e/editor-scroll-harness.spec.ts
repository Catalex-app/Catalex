import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

// Headless Chromium hides the native scrollbar unless it is explicitly enabled.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

test("a click after dragging the editor scrollbar leaves a single caret", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "catalex-settings",
      JSON.stringify({ version: 0, state: { showEditorMinimap: false } }),
    ),
  );
  await page.goto("/?debug=editor-scroll", {
    waitUntil: "domcontentloaded",
  });

  await expect(page.getByTestId("editor-scroll-harness-shell")).toBeVisible();
  await page.waitForFunction(() => {
    const win = window as Window & {
      __editorScrollHarness?: { ready?: boolean };
    };
    return !!win.__editorScrollHarness?.ready;
  });

  const scroller = page.locator(".cm-scroller");
  await expect(scroller).toBeVisible();

  // Use the editor’s own WebKit scrollbar on hosts with overlay scrollbars.
  await page.addStyleTag({
    content:
      ".cm-scroller { scrollbar-width: auto !important; scrollbar-color: auto !important; }",
  });
  const barWidth = await scroller.evaluate(
    (el) => (el as HTMLElement).offsetWidth - el.clientWidth,
  );
  expect(barWidth).toBeGreaterThan(0);
  const scrollerBox = await scroller.boundingBox();
  if (!scrollerBox) throw new Error("Scroller bounding box not available");

  await page.mouse.click(scrollerBox.x + 180, scrollerBox.y + 120);
  await expect(page.locator(".cm-content")).toBeFocused();

  const x = scrollerBox.x + scrollerBox.width - barWidth / 2;
  await page.mouse.move(x, scrollerBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(x, scrollerBox.y + 480, {
    steps: 12,
  });
  await page.mouse.up();
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);

  await page.mouse.click(scrollerBox.x + 220, scrollerBox.y + 280);
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const harness = (
          window as Window & {
            __editorScrollHarness?: {
              getState: () => {
                cmSelection: { from: number; to: number };
                domSelection: { text: string };
              };
            };
          }
        ).__editorScrollHarness!;
        const { cmSelection, domSelection } = harness.getState();
        return (
          cmSelection != null &&
          cmSelection.from === cmSelection.to &&
          domSelection?.text === ""
        );
      }),
    )
    .toBe(true);

  await saveEvidence(page, {
    path: "test-results/editor-scroll-harness.png",
    fullPage: true,
  });
});
