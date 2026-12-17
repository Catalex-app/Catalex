import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

for (const width of [1440, 1024]) {
  test(`Half drawer smoothly follows all workspace view changes at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?onboarding-demo&project");
    await page
      .locator('[data-sidebar-section="files"]')
      .getByText("demo-paper.tex", { exact: true })
      .click();
    const compiled = page.waitForResponse(
      (response) =>
        response.url().endsWith("/__demo/compile") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Recompile", exact: true }).click();
    await compiled;
    await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
    const panel = page.locator('[data-chat-drawer-panel="true"]');
    const input = panel.locator('textarea[data-chat-composer-input="true"]');
    await input.fill("Keep this draft while switching views.");
    await page.waitForTimeout(400);
    const modes = page.getByRole("tablist", { name: "Workspace view mode" });
    for (const name of ["PDF", "Split", "Editor", "Split"]) {
      const recording = panel.evaluate(
        (element) =>
          new Promise<{ width: number; left: number; height: number }[]>(
            (resolve) => {
              const frames: { width: number; left: number; height: number }[] =
                [];
              const start = performance.now();
              const sample = () => {
                const rect = element.getBoundingClientRect();
                frames.push({
                  width: rect.width,
                  left: rect.left,
                  height: rect.height,
                });
                if (performance.now() - start < 1100)
                  requestAnimationFrame(() => setTimeout(sample, 0));
                else resolve(frames);
              };
              sample();
            },
          ),
      );
      await modes.getByRole("tab", { name, exact: true }).click();
      const frames = await recording;
      const widths = frames.map((frame) => frame.width);
      const range = Math.max(...widths) - Math.min(...widths);
      const steps = widths
        .slice(1)
        .map((value, index) => Math.abs(value - widths[index]));
      expect(range, name).toBeGreaterThan(100);
      expect(new Set(widths.map(Math.round)).size, name).toBeGreaterThan(4);
      expect(Math.max(...steps), name).toBeLessThan(range * 0.72);
      expect(
        Math.max(...frames.map((frame) => frame.height)) -
          Math.min(...frames.map((frame) => frame.height)),
        name,
      ).toBeLessThan(2);
      await expect(input).toHaveValue("Keep this draft while switching views.");
      await expect(
        modes.getByRole("tab", { name, exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await saveEvidence(
        page,
        test.info().outputPath(`${name.toLowerCase()}-${width}.png`),
      );
    }
  });
}

test("sidebar toggles never pull the drawer back to its previous pane width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  const drawer = page.locator("[data-chat-drawer-transition-shell]");
  await expect(drawer).toBeVisible();

  for (const mode of ["Split", "Editor", "PDF"] as const) {
    await page.getByRole("tab", { name: mode, exact: true }).click();
    await expect(
      page.locator("[data-workspace-layout-animating]"),
    ).toHaveAttribute("data-workspace-layout-animating", "false");
    const pane =
      mode === "Split"
        ? "[data-drawer-shell]"
        : mode === "PDF"
          ? '[data-workspace-column="preview"]'
          : "[data-workspace-mode-area]";
    await expect
      .poll(() =>
        drawer.evaluate(
          (shell, selector) =>
            Math.abs(
              shell.getBoundingClientRect().width -
                document.querySelector(selector)!.getBoundingClientRect().width,
            ),
          pane,
        ),
      )
      .toBeLessThan(1);
    for (const hide of [true, false]) {
      const result = await drawer.evaluate(
        async (shell, { pane, hide }) => {
          const host = document.querySelector(pane)!;
          const sidebar = document.querySelector("#project-sidebar")!;
          const button = document.querySelector<HTMLButtonElement>(
            'button[aria-controls="project-sidebar"]',
          )!;
          const initial = host.getBoundingClientRect().width;
          let previous = initial;
          let reversal = 0;
          let edgeError = 0;
          let settledError: number | undefined;
          let ended = 0;
          const finish = (event: Event) => {
            if (event.target === sidebar) ended = performance.now();
          };
          sidebar.addEventListener("transitionend", finish);
          const start = performance.now();
          button.click();
          // Read in rAF, before ResizeObserver can conceal a one-frame fallback.
          // A measured drawer may trail its pane but must never move backwards.
          do {
            // transitionend precedes rAF and the pane's final ResizeObserver
            // delivery. Check settled width starting with the following frame.
            const settled = ended > 0;
            await new Promise(requestAnimationFrame);
            const target = host.getBoundingClientRect();
            const rect = shell.getBoundingClientRect();
            reversal = Math.max(
              reversal,
              (previous - rect.width) * (hide ? 1 : -1),
            );
            previous = rect.width;
            edgeError = Math.max(
              edgeError,
              Math.abs(rect.left - target.left),
              Math.abs(rect.top - target.top),
              Math.abs(rect.height - target.height),
            );
            if (settled)
              settledError = Math.max(
                settledError ?? 0,
                Math.abs(rect.width - target.width),
              );
          } while (
            performance.now() - start < 3000 &&
            (!ended || performance.now() - ended < 500)
          );
          sidebar.removeEventListener("transitionend", finish);
          return {
            reversal,
            edgeError,
            settledError,
            ended,
            travel: Math.abs(previous - initial),
          };
        },
        { pane, hide },
      );
      expect(result.ended, mode).toBeGreaterThan(0);
      expect(result.travel, mode).toBeGreaterThan(100);
      expect(result.edgeError, mode).toBeLessThanOrEqual(1);
      expect(result.reversal, mode).toBeLessThanOrEqual(1);
      expect(result.settledError, mode).toBeLessThanOrEqual(1);
    }
  }
});
