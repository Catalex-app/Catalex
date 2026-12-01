import { expect, type Page, test } from "@playwright/test";

async function openArtisan(
  page: Page,
  viewport: { width: number; height: number },
) {
  await page.setViewportSize(viewport);
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  const drawer = page.locator("[data-chat-drawer-overlay]");
  await expect(drawer).toHaveAttribute("data-composer-transfer-phase", "idle");
  const artisan = page.getByRole("tab", { name: "Artisan", exact: true });
  await artisan.click();
  await expect(artisan).toHaveAttribute("aria-selected", "true");
  await expect(drawer).toHaveCount(0);
}

async function enterDuet(page: Page) {
  const duet = page.getByRole("tab", { name: "Duet", exact: true });
  return duet.evaluate(async (button) => {
    const events: string[] = [];
    const recordReveal = (event: AnimationEvent) => {
      if (
        event.animationName === "drawer-rise-reveal" &&
        event.target instanceof Element &&
        event.target.matches("[data-chat-drawer-panel]")
      ) {
        events.push(event.type);
      }
    };
    const recordComposer = (event: TransitionEvent) => {
      if (
        event.propertyName === "transform" &&
        event.target instanceof HTMLElement &&
        event.target.matches(
          '[data-chat-drawer-panel] [data-chat-composer-shell][data-composer-transfer-phase="drawer_enter"]',
        )
      ) {
        events.push("composer-start");
      }
    };
    document.addEventListener("animationend", recordReveal);
    document.addEventListener("animationcancel", recordReveal);
    document.addEventListener("transitionrun", recordComposer);
    try {
      const samples = [];
      const preRevealPaint = [];
      let revealStarted = false;
      (button as HTMLButtonElement).click();
      const deadline = performance.now() + 10_000;
      do {
        await new Promise(requestAnimationFrame);
        const panel = document.querySelector<HTMLElement>(
          "[data-chat-drawer-panel]",
        );
        const composer = panel?.querySelector<HTMLElement>(
          "[data-chat-composer-shell]",
        );
        if (!panel || !composer) continue;
        const rise = panel
          .getAnimations()
          .find(
            (animation) =>
              animation instanceof CSSAnimation &&
              animation.animationName === "drawer-rise-reveal",
          );
        revealStarted ||= Boolean(
          rise && !rise.pending && rise.startTime !== null,
        );
        if (!revealStarted) {
          const painted = [panel, ...panel.querySelectorAll("*")].find(
            (element) =>
              element.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              }),
          );
          preRevealPaint.push(painted?.outerHTML.slice(0, 140) ?? null);
        }
        const style = getComputedStyle(panel);
        if (style.visibility === "hidden") continue;
        const { top, bottom } = panel.getBoundingClientRect();
        const sample = {
          top,
          bottom,
          opacity: Number(style.opacity),
          drawerY: new DOMMatrixReadOnly(style.transform).m42,
          reveal: Boolean(rise),
          composerY: new DOMMatrixReadOnly(getComputedStyle(composer).transform)
            .m42,
          phase: composer.dataset.composerTransferPhase,
        };
        samples.push(sample);
        if (sample.phase === "idle") return { samples, events, preRevealPaint };
      } while (performance.now() < deadline);
      throw new Error(
        `Drawer did not settle. ${JSON.stringify(samples.at(-1))}`,
      );
    } finally {
      document.removeEventListener("animationend", recordReveal);
      document.removeEventListener("animationcancel", recordReveal);
      document.removeEventListener("transitionrun", recordComposer);
    }
  });
}

function assertRise({
  samples,
  events,
  preRevealPaint,
}: Awaited<ReturnType<typeof enterDuet>>) {
  expect(
    preRevealPaint.length,
    "sampled drawer preparation frames",
  ).toBeGreaterThan(0);
  expect(
    preRevealPaint.filter(Boolean),
    "drawer paint before the rise",
  ).toEqual([]);
  const visible = samples.find(({ opacity }) => opacity > 0)!;
  expect(visible.reveal).toBe(true);
  expect(visible.drawerY).toBeGreaterThan(0);
  expect(visible.opacity).toBeLessThan(1);
  expect(visible.phase).toBe("drawer_enter_prep");
  expect(events).toEqual(["animationend", "composer-start"]);
  const last = samples.at(-1)!;
  expect(last.opacity).toBe(1);
  expect(last.drawerY).toBe(0);
  expect(last.composerY).toBe(0);
  for (const { top, bottom, drawerY, reveal } of samples) {
    if (!reveal) continue;
    expect(top - drawerY).toBeCloseTo(last.top, 0);
    expect(bottom - drawerY).toBeCloseTo(last.bottom, 0);
  }
}

const mediumViewport = { width: 1280, height: 800 };
for (const viewport of [
  { width: 1024, height: 640 },
  mediumViewport,
  { width: 1440, height: 900 },
]) {
  test(`Artisan to Duet rises before the composer at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await openArtisan(page, viewport);
    assertRise(await enterDuet(page));
  });
}

test("Artisan to Duet finishes the reveal at 4x CPU throttle", async ({
  page,
}) => {
  await openArtisan(page, mediumViewport);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    assertRise(await enterDuet(page));
  } finally {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await session.detach();
  }
});

test("Artisan to Duet skips movement with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openArtisan(page, mediumViewport);
  const { samples, events } = await enterDuet(page);
  expect(events).toEqual([]);
  for (const { drawerY, composerY, opacity, reveal } of samples) {
    expect(drawerY).toBe(0);
    expect(composerY).toBe(0);
    expect(opacity).toBe(1);
    expect(reveal).toBe(false);
  }
});
