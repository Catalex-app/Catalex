import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function prepare(page: Page, hold = false, middleTarget = false) {
  await page.goto(
    `/?debug=project-navigation${middleTarget ? "&returnTarget=middle" : ""}`,
  );
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  await page.evaluate((hold) => {
    const start = document.startViewTransition.bind(document);
    const capture = { hold, directions: [] as string[], ready: false };
    Object.assign(window, { __navigationCapture: capture });
    document.startViewTransition = (update) => {
      capture.ready = false;
      capture.directions.push(
        document.documentElement.dataset.projectNavigation ?? "",
      );
      const transition = start(update);
      void transition.ready
        .then(async () => {
          await Promise.resolve();
          if (capture.hold) {
            for (const animation of document.getAnimations()) {
              if (
                animation.id === "project-navigation-row" ||
                (animation instanceof CSSAnimation &&
                  animation.animationName.startsWith("project-handoff-"))
              ) {
                animation.pause();
                animation.currentTime = 0;
              }
            }
          }
          capture.ready = true;
        })
        .catch(() => {});
      return transition;
    };
  }, hold);
}

async function captureFrame(page: Page, time: number) {
  await page.waitForFunction(() => (window as any).__navigationCapture.ready);
  return page.evaluate((time) => {
    for (const animation of document.getAnimations()) {
      if (
        animation.id === "project-navigation-row" ||
        (animation instanceof CSSAnimation &&
          animation.animationName.startsWith("project-handoff-"))
      )
        animation.currentTime = time;
    }
    const old = getComputedStyle(
      document.documentElement,
      "::view-transition-old(project-screen)",
    );
    const next = getComputedStyle(
      document.documentElement,
      "::view-transition-new(project-screen)",
    );
    return {
      oldScale: new DOMMatrixReadOnly(old.transform).m11,
      newScale: new DOMMatrixReadOnly(next.transform).m11,
      oldY: new DOMMatrixReadOnly(old.transform).m42,
      newY: new DOMMatrixReadOnly(next.transform).m42,
      oldX: new DOMMatrixReadOnly(old.transform).m41,
      newX: new DOMMatrixReadOnly(next.transform).m41,
      oldOpacity: Number(old.opacity),
      newOpacity: Number(next.opacity),
    };
  }, time);
}

async function finishTransition(page: Page) {
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (
        animation.id === "project-navigation-row" ||
        (animation instanceof CSSAnimation &&
          animation.animationName.startsWith("project-handoff-"))
      )
        animation.finish();
    }
  });
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-project-navigation",
  );
}

function expectRgb(actual: number[], expected: number[]) {
  for (const [i, channel] of actual.entries()) {
    expect(
      Math.abs(channel - expected[i]),
      `${actual} vs ${expected}`,
    ).toBeLessThanOrEqual(2);
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`Solar Mode stays tinted through open and close (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1120, height: 780 });
    await page.emulateMedia({
      colorScheme: theme,
      reducedMotion: "no-preference",
    });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    await prepare(page, true);
    await page.evaluate(async () => {
      const { useSettingsStore } = await import(
        "/src/renderer/stores/settings-store.ts"
      );
      useSettingsStore.getState().setSolarModeLevel(4);
    });
    await expect(page.locator("html.solar-mode")).toHaveCSS(
      "--solar-mode-opacity",
      "0.24",
    );
    await expect(page.locator("#loading-screen")).toHaveCount(0);
    const button = await page
      .getByTestId("welcome-new-project-trigger")
      .boundingBox();

    async function sample(stage: string) {
      const png = await page.screenshot({
        path:
          process.env.CATALEX_SAVE_SHOTS === "1"
            ? test.info().outputPath(`solar-transition-${theme}-${stage}.png`)
            : undefined,
      });
      return page.evaluate(
        async ({ data, button }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext("2d")!;
          ctx.drawImage(image, 0, 0);
          const pixel = (x: number, y: number) =>
            Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
          return {
            frame: pixel(3, 3),
            button: pixel(button.x + 16, button.y + button.height / 2),
          };
        },
        { data: png.toString("base64"), button: button! },
      );
    }

    const before = await sample("before");
    expect(before.frame[0]).toBeGreaterThan(before.frame[2]);
    async function checkFrame(stage: string, welcomeOpacity = 0) {
      const current = await sample(stage);
      expectRgb(current.frame, before.frame);
      // The bright button exposes a lost or doubled tint even on a dark frame.
      if (welcomeOpacity > 0) {
        expectRgb(
          current.button,
          before.button.map(
            (channel, i) =>
              channel * welcomeOpacity + before.frame[i] * (1 - welcomeOpacity),
          ),
        );
      }
    }

    await page.getByRole("button", { name: /^Research notes/ }).click();
    await expect(page.locator(".cm-content").first()).toBeVisible();
    await checkFrame("open-65", (await captureFrame(page, 65)).oldOpacity);
    await captureFrame(page, 180);
    await checkFrame("open-180");
    await captureFrame(page, 245);
    await checkFrame("open-245");
    await finishTransition(page);
    await checkFrame("after-open");
    await page
      .getByRole("button", { name: "Close project", exact: true })
      .click();
    await expect(page.getByTestId("welcome-layout")).toBeVisible();
    await captureFrame(page, 65);
    await checkFrame("close-65");
    await captureFrame(page, 190);
    await checkFrame("close-190");
    await checkFrame("close-280", (await captureFrame(page, 280)).newOpacity);
    await finishTransition(page);
    await checkFrame("after-close", 1);
  });

  test(`hands off right on open and left toward the returning project (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1120, height: 780 });
    await page.emulateMedia({
      colorScheme: theme,
      reducedMotion: "no-preference",
    });
    await page.addInitScript(
      (theme) => localStorage.setItem("theme", theme),
      theme,
    );
    const targetIndex = theme === "dark" ? 1 : 0;
    await prepare(page, true, targetIndex === 1);
    await page.getByRole("button", { name: /^Research notes/ }).click();
    await expect(page.locator(".cm-content").first()).toContainText(
      "Research notes",
    );
    const open = await captureFrame(page, 65);
    await expect(page.locator("html")).toHaveAttribute(
      "data-project-navigation",
      "open",
    );
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-project-navigation-mirrored",
    );
    const outgoingRows = await page.evaluate(() =>
      [0, 1, 2].map((index) => {
        const style = getComputedStyle(
          document.documentElement,
          `::view-transition-old(project-row-${index})`,
        );
        return {
          x: new DOMMatrixReadOnly(style.transform).m41,
          y: new DOMMatrixReadOnly(style.transform).m42,
          opacity: Number(style.opacity),
        };
      }),
    );
    expect(outgoingRows[targetIndex].x).toBeGreaterThan(
      outgoingRows[1 - targetIndex].x,
    );
    expect(outgoingRows[1 - targetIndex].x).toBeGreaterThan(outgoingRows[2].x);
    expect(outgoingRows.every((row) => row.y === 0 && row.x > 0)).toBe(true);
    expect(new Set(outgoingRows.map((row) => row.opacity)).size).toBe(3);
    expect([open.oldScale, open.newScale]).toEqual([1, 1]);
    expect([open.oldY, open.newY]).toEqual([0, 0]);
    expect(open.oldX).toBe(0);
    expect(open.newX).toBe(-28);
    expect(open.oldOpacity).toBeGreaterThan(0.5);
    expect(outgoingRows.every((row) => row.opacity > 0.5)).toBe(true);
    expect(open.newOpacity).toBe(0);
    expect(open.oldOpacity).toBeLessThan(1);
    await saveEvidence(
      page,
      `../../output/playwright/project-handoff-exit-${theme}.png`,
    );
    const entering = await captureFrame(page, 245);
    expect(entering.oldOpacity).toBe(0);
    expect(entering.newOpacity).toBeGreaterThan(0);
    expect(entering.newOpacity).toBeLessThan(1);
    expect(entering.newY).toBe(0);
    expect(entering.newX).toBeLessThan(0);
    expect(entering.newX).toBeGreaterThan(open.newX);
    const outgoingOpacity = await page.evaluate(() =>
      [0, 1, 2].map((index) =>
        Number(
          getComputedStyle(
            document.documentElement,
            `::view-transition-old(project-row-${index})`,
          ).opacity,
        ),
      ),
    );
    expect(outgoingOpacity).toEqual([0, 0, 0]);
    await saveEvidence(
      page,
      `../../output/playwright/project-handoff-open-${theme}.png`,
    );
    await finishTransition(page);
    await page
      .getByRole("button", { name: "Close project", exact: true })
      .click();
    await expect(page.getByTestId("welcome-layout")).toBeVisible();
    const close = await captureFrame(page, 65);
    expect([close.oldScale, close.newScale]).toEqual([1, 1]);
    expect([close.oldY, close.newY]).toEqual([0, 0]);
    expect(close.oldX).toBeLessThan(0);
    expect(close.newX).toBe(0);
    expect(close.oldOpacity).toBeGreaterThan(0);
    expect(close.newOpacity).toBe(0);
    expect(close.oldOpacity).toBeLessThan(1);
    expect(close.newOpacity).toBeLessThan(1);
    // The workspace clears sooner, leaving more time for Welcome to return.
    const departing = await captureFrame(page, 160);
    expect(departing.oldX).toBeLessThan(close.oldX);
    expect(departing.oldOpacity).toBeGreaterThan(0);
    expect(departing.oldOpacity).toBeLessThan(close.oldOpacity);
    expect(departing.newOpacity).toBe(0);
    const returning = await captureFrame(page, 280);
    expect(returning.oldOpacity).toBe(0);
    expect(returning.newOpacity).toBeGreaterThan(0.5);
    expect(returning.newOpacity).toBeLessThan(1);
    const rows = await page.evaluate(() =>
      [0, 1, 2].map((index) => {
        const style = getComputedStyle(
          document.documentElement,
          `::view-transition-new(project-row-${index})`,
        );
        return {
          x: new DOMMatrixReadOnly(style.transform).m41,
          y: new DOMMatrixReadOnly(style.transform).m42,
          opacity: Number(style.opacity),
          outline: style.outlineStyle,
        };
      }),
    );
    for (const [index, row] of rows.entries()) {
      expect(row.x).toBeGreaterThan(0);
      if (index === targetIndex) {
        expect(row.opacity).toBeGreaterThan(0.9);
        expect(row.x).toBeGreaterThan(5);
      } else expect(row.opacity).toBeLessThan(rows[targetIndex].opacity);
      expect(row.y).toBe(0);
      expect(row.outline).toBe("none");
    }
    await saveEvidence(
      page,
      `../../output/playwright/project-handoff-close-${theme}.png`,
    );
    const visible = await captureFrame(page, 350);
    expect(visible.newOpacity).toBe(1);
    const stillMoving = await page.evaluate(() =>
      [0, 1, 2].map((index) => {
        const style = getComputedStyle(
          document.documentElement,
          `::view-transition-new(project-row-${index})`,
        );
        return {
          x: new DOMMatrixReadOnly(style.transform).m41,
          opacity: Number(style.opacity),
        };
      }),
    );
    expect(stillMoving.every((row) => row.opacity > 0.9 && row.x > 0.2)).toBe(
      true,
    );
    await saveEvidence(
      page,
      `../../output/playwright/project-handoff-visible-motion-${theme}.png`,
    );
    await captureFrame(page, 470);
    const landing = await page.evaluate((targetIndex) => {
      const read = (index: number) =>
        getComputedStyle(
          document.documentElement,
          `::view-transition-new(project-row-${index})`,
        );
      return {
        targetX: new DOMMatrixReadOnly(read(targetIndex).transform).m41,
        targetOpacity: Number(read(targetIndex).opacity),
        otherX: new DOMMatrixReadOnly(read(1 - targetIndex).transform).m41,
      };
    }, targetIndex);
    expect(landing.targetX).toBe(0);
    expect(landing.targetOpacity).toBe(1);
    expect(landing.otherX).toBeGreaterThan(0);
    await finishTransition(page);
    expect(
      await page.evaluate(() => (window as any).__navigationCapture.directions),
    ).toEqual(["open", "close"]);
  });
}

test("mirrors the Reviewer workspace handoff in both directions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await prepare(page, true);
  await page.evaluate(async () => {
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    const { browserHarness } = await import(
      "/src/renderer/lib/desktop/bridge.ts"
    );
    const { createReviewerWorkflowFixture } = await import(
      "/src/renderer/dev/harnesses/reviewer-workflow-fixture.ts"
    );
    const fixture = createReviewerWorkflowFixture();
    const { reviewerProjectId, reviewId } = fixture.load();
    const harness = browserHarness()!;
    const invoke = harness.invoke;
    const { path } = useProjectStore.getState().recentProjects[0];
    const response = await fetch("/examples/paper-standard/main.pdf");
    const pdf = new Uint8Array(await response.arrayBuffer());
    useProjectStore.getState().addRecentProject(path, "reviewer");
    harness.invoke = async (command, args, options) => {
      if (command === "reviewer_workflow_load") return fixture.load();
      if (command === "desktop:reviewer:leave") return null;
      if (
        command === "plugin:fs|read_dir" &&
        (args as { path: string }).path === path
      )
        return [
          ...(await invoke(command, args, options)),
          {
            name: "paper.pdf",
            isDirectory: false,
            isFile: true,
            isSymlink: false,
          },
        ];
      if (
        command === "plugin:fs|read_file" &&
        (args as { path: string }).path === `${path}/paper.pdf`
      )
        return pdf;
      if (command === "desktop:reviewer:context") {
        return {
          projectRoot: path,
          project: {
            id: reviewerProjectId,
            role: "reviewer",
            review: {
              version: 1,
              id: reviewId,
              reviewerProjectId,
            },
            reviewFiles: {
              revision: 0,
              paths: ["paper.pdf"],
            },
          },
        };
      }
      return invoke(command, args, options);
    };
  });
  const root = page.locator("html");
  const marker = "data-project-navigation-mirrored";
  const row = page.locator('[data-project-role="reviewer"]');
  await row.getByRole("button", { name: /^Research notes/ }).click();
  await expect(page.getByTestId("reviewer-project")).toBeVisible();
  expect((await captureFrame(page, 65)).newX).toBe(28);
  await expect(root).toHaveAttribute("data-project-navigation", "open");
  await expect(root).toHaveAttribute(marker, "");
  const entering = await captureFrame(page, 245);
  expect(entering.newX).toBeGreaterThan(0);
  expect(entering.newOpacity).toBeGreaterThan(0);
  await saveEvidence(
    page,
    "../../output/playwright/project-handoff-reviewer-open.png",
  );
  await finishTransition(page);
  await expect(root).not.toHaveAttribute(marker);
  await expect(
    page.getByTestId("reviewer-project").locator(".mupdf-text-layer").first(),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  expect((await captureFrame(page, 190)).oldX).toBe(28);
  await expect(root).toHaveAttribute("data-project-navigation", "close");
  await expect(root).toHaveAttribute(marker, "");
  await captureFrame(page, 280);
  await saveEvidence(
    page,
    "../../output/playwright/project-handoff-reviewer-close.png",
  );
  await finishTransition(page);
  await expect(root).not.toHaveAttribute(marker);
});

test("reduced motion and missing browser support keep navigation immediate", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await prepare(page);
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await expect(page.locator(".cm-content").first()).toBeVisible();
  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).__navigationCapture.directions),
  ).toEqual([]);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() =>
    Object.defineProperty(document, "startViewTransition", {
      value: undefined,
    }),
  );
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await expect(page.locator(".cm-content").first()).toBeVisible();
  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
});

test("failed loading or saving stays on the current screen without animating", async ({
  page,
}) => {
  await prepare(page);
  await page.evaluate(() => {
    window.__projectNavigationHarness!.failOpen = true;
  });
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await expect(
    page.getByText("The project could not be read.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).__navigationCapture.directions),
  ).toEqual([]);
  await page.evaluate(() => {
    window.__projectNavigationHarness!.failOpen = false;
  });
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await expect(page.locator(".cm-content").first()).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-project-navigation",
  );
  await page.evaluate(() => {
    window.__projectNavigationHarness!.failSave = true;
  });
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText("Research notes");
  await editor.click();
  await editor.press("ControlOrMeta+A");
  await page.keyboard.insertText("# Unsaved notes\n");
  await expect(editor).toContainText("Unsaved notes");
  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await expect(page.getByText(/Could not close the project:/)).toBeVisible();
  await expect(page.locator(".cm-content").first()).toContainText(
    "Unsaved notes",
  );
  expect(
    await page.evaluate(() => (window as any).__navigationCapture.directions),
  ).toEqual(["open"]);
});

test("a new navigation can interrupt a transition and leave one usable screen", async ({
  page,
}) => {
  await prepare(page, true);
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await captureFrame(page, 40);
  await page.evaluate(() => {
    (window as any).__navigationCapture.hold = false;
  });
  // Invoke the mounted screen's action while its snapshot still covers it.
  await page
    .getByRole("button", { name: "Close project", exact: true })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-project-navigation",
  );
  await expect(page.locator("[data-project-screen]")).toHaveCount(1);
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await expect(page.locator(".cm-content").first()).toBeVisible();
});

test("rows stay still until loading finishes and remain usable after failure", async ({
  page,
}) => {
  await prepare(page);
  await page.evaluate(() => {
    window.__projectNavigationHarness!.holdOpen = true;
    window.__projectNavigationHarness!.failOpen = true;
  });
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await page.waitForFunction(
    () => !!window.__projectNavigationHarness!.releaseOpen,
  );
  const welcome = page.getByTestId("welcome-layout");
  await expect(welcome).toHaveAttribute("aria-busy", "true");
  await expect(
    page.locator("[data-project-opening-label]").first(),
  ).toBeVisible();
  expect(await welcome.evaluate((element) => element.inert)).toBe(true);
  const rows = await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation.id !== "project-navigation-row") continue;
      animation.pause();
      animation.currentTime = 110;
    }
    return [...document.querySelectorAll("[data-project-path]")].map(
      (element) => {
        const style = getComputedStyle(element);
        return {
          x: new DOMMatrixReadOnly(style.transform).m41,
          y: new DOMMatrixReadOnly(style.transform).m42,
          opacity: Number(style.opacity),
        };
      },
    );
  });
  expect(rows).toEqual(
    Array.from({ length: 3 }, () => ({ x: 0, y: 0, opacity: 1 })),
  );
  expect(
    await page.evaluate(() => (window as any).__navigationCapture.directions),
  ).toEqual([]);
  await saveEvidence(
    page,
    "../../output/playwright/project-handoff-loading.png",
  );
  // A second activation cannot start another open while the first is pending.
  await page
    .getByRole("button", { name: /^Research notes/ })
    .evaluate((button: HTMLButtonElement) => button.click());
  expect(
    await page.evaluate(() => window.__projectNavigationHarness!.openAttempts),
  ).toBe(1);
  await page.evaluate(() => window.__projectNavigationHarness!.releaseOpen!());
  await expect(
    page.getByText("The project could not be read.", { exact: true }),
  ).toBeVisible();
  await expect(welcome).not.toHaveAttribute("aria-busy");
  expect(await welcome.evaluate((element) => element.inert)).toBe(false);
  for (const row of await page.locator("[data-project-path]").all()) {
    await expect(row).toHaveCSS("transform", "none");
    await expect(row).toHaveCSS("opacity", "1");
  }
  await page.evaluate(() => {
    window.__projectNavigationHarness!.failOpen = false;
  });
  await page.getByRole("button", { name: /^Research notes/ }).click();
  await expect(page.locator(".cm-content").first()).toContainText(
    "Research notes",
  );
});
