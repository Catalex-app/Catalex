import { expect, type Locator, type Page } from "@playwright/test";

// Startup visibility recovery cancels in-flight workspace and composer motion.
// Register before navigation so a fast page cannot finish recovery unnoticed.
export async function openWorkspace(page: Page, url: string) {
  await page.addInitScript(() => {
    window.addEventListener(
      "app-visibility-restored",
      () => {
        document.documentElement.dataset.harnessVisibilityReady = "true";
      },
      { once: true },
    );
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute(
    "data-harness-visibility-ready",
    "true",
  );
}

export async function waitForLayout(page: Page) {
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  await expect(
    page.locator(
      '[data-composer-transfer-phase]:not([data-composer-transfer-phase="idle"])',
    ),
  ).toHaveCount(0);
}

export async function waitForMotion(target: Locator) {
  await target.evaluate(async (element) => {
    await new Promise(requestAnimationFrame);
    const animations = element
      .getAnimations({ subtree: true })
      .filter(
        (animation) => animation.effect?.getTiming().iterations !== Infinity,
      );
    await Promise.allSettled(animations.map((animation) => animation.finished));
  });
}
