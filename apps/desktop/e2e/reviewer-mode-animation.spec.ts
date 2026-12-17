import { expect, type Page, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { saveEvidence } from "./evidence";

const modeButton = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: true });
const pane = (page: Page, id: string) =>
  page.locator(`[data-panel-id="reviewer-${id}"]`);
const title = (page: Page, mode: "guided" | "freeform") =>
  mode === "guided"
    ? page.locator("[data-workspace-titlebar] [data-review-stage-title]")
    : page.getByRole("combobox", { name: "Writing file" });

async function openReviewer(page: Page, demo = false) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`/?debug=reviewer-workspace${demo ? "&demo=all" : ""}`);
  await expect(modeButton(page, "Duet")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  if (!demo) {
    await page
      .getByRole("textbox", { name: "Review point" })
      .fill("The paper evaluates a document analysis method.");
  }
  const drawer = page.locator("[data-chat-drawer-panel]");
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveCSS("opacity", "1");
}

async function selectSupportingFile(page: Page) {
  await page.evaluate(async () => {
    const path = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(path);
    useDocumentStore.getState().setActiveFile("notes.md");
  });
}

test("Reviewer mode applies the shared workspace theme and accent", async ({
  page,
}) => {
  await openReviewer(page);
  const root = page.locator("html");
  for (const [label, mode, theme, accent] of [
    ["Duet", "duet", "modern", "#4f9c45"],
    ["Artisan", "artisan", "classic", "#fb923c"],
    ["Duet", "duet", "modern", "#4f9c45"],
  ]) {
    await modeButton(page, label).click();
    await expect(root).toHaveAttribute("data-workspace-mode", mode);
    await expect(root).toHaveAttribute("data-ui-theme", theme);
    await expect(root).toHaveCSS("--workspace-accent", accent);
    await expect(page.getByTestId("reviewer-project")).toHaveAttribute(
      "data-reviewer-mode-transition",
      "idle",
    );
  }
});

test("Split keeps the reading PDF at the same scale in both mode switches", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    // Inspect committed PDF props without adding diagnostic state to the viewer.
    type Fiber = {
      child: Fiber | null;
      sibling: Fiber | null;
      type: { name?: string; type?: { name?: string } } | null;
      memoizedProps: unknown;
      flags: number;
      alternate: Fiber | null;
    };
    const state = {
      preview: {} as {
        layoutTarget?: {
          from: number;
          to: number;
          width: number;
          currentWidth: number;
        };
        layoutAnimating?: boolean;
      },
      zoom: {} as {
        scale?: number;
        displayScale?: number;
        fitDuringLayout?: string | null;
      },
      renders: { preview: 0, viewer: 0, pages: 0, mounts: 0 },
    };
    Object.assign(window, {
      reviewerPdfTrace: state,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        supportsFiber: true,
        renderers: new Map(),
        inject: () => 1,
        onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
          const visit = (fiber: Fiber | null) => {
            for (; fiber; fiber = fiber.sibling) {
              const name = fiber.type?.name ?? fiber.type?.type?.name;
              // React marks components whose render ran with PerformedWork.
              const rendered = !!(fiber.flags & 1);
              if (name === "PdfPreview") {
                state.preview = fiber.memoizedProps as typeof state.preview;
                if (rendered) state.renders.preview++;
                if (!fiber.alternate) state.renders.mounts++;
              } else if (name === "PdfViewer") {
                state.zoom = fiber.memoizedProps as typeof state.zoom;
                if (rendered) state.renders.viewer++;
              } else if (name?.startsWith("MupdfPage") && rendered) {
                state.renders.pages++;
              }
              visit(fiber.child);
            }
          };
          visit(root.current);
        },
      },
    });
  });
  await openReviewer(page);
  await selectSupportingFile(page);
  const firstCanvas = pane(page, "file")
    .locator("canvas[data-pdf-rendered-scale]")
    .first();
  await expect(firstCanvas).toBeVisible();
  const originalWidth = (await firstCanvas.boundingBox())!.width;
  await resizeSplit(page, -30);
  await expect
    .poll(() =>
      firstCanvas.evaluate((canvas, before) => {
        const width = canvas.getBoundingClientRect().width;
        const rasterWidth =
          (canvas as HTMLCanvasElement).width / window.devicePixelRatio;
        return (
          width < before - 20 &&
          Math.abs(width - rasterWidth) <= 1 &&
          canvas
            .getAnimations()
            .every(({ playState }) => playState === "finished")
        );
      }, originalWidth),
    )
    .toBe(true);

  const trace = await page.evaluate(async () => {
    const read = document.querySelector('[data-panel-id="reviewer-file"]')!;
    const canvas = read.querySelector<HTMLCanvasElement>(
      "canvas[data-pdf-rendered-scale]",
    )!;
    const workspace = read.closest<HTMLElement>(
      '[data-testid="reviewer-project"]',
    )!;
    const state = Reflect.get(window, "reviewerPdfTrace");
    const sample = () => ({
      phase: workspace.dataset.reviewerModeTransition,
      paneWidth: read.getBoundingClientRect().width,
      pageWidth: canvas.getBoundingClientRect().width,
      pageHeight: canvas.getBoundingClientRect().height,
      canvasWidth: canvas.style.width,
      canvasHeight: canvas.style.height,
      rasterScale: canvas.dataset.pdfRenderedScale,
      scale: state.zoom.scale as number,
      displayScale: state.zoom.displayScale ?? state.zoom.scale,
      fittingDuringLayout: Boolean(state.zoom.fitDuringLayout),
      layoutAnimating: state.preview.layoutAnimating ?? false,
      target: state.preview.layoutTarget ?? null,
      renders: { ...state.renders },
      connected: canvas.isConnected,
    });
    const capture = async (mode: string) => {
      const option = workspace.querySelector<HTMLButtonElement>(
        `[data-assistant-mode-option="${mode}"]`,
      )!;
      const frames = [sample()];
      option.click();
      const deadline = performance.now() + 10_000;
      do {
        await new Promise(requestAnimationFrame);
        frames.push(sample());
        if (
          workspace.dataset.reviewerModeTransition === "idle" &&
          option.getAttribute("aria-selected") === "true"
        ) {
          // Sample the completed handoff and any final effects on the next paint.
          await new Promise(requestAnimationFrame);
          frames.push(sample());
          return frames;
        }
      } while (performance.now() < deadline);
      throw new Error(`Mode did not settle: ${mode}`);
    };
    return {
      toFreeform: await capture("freeform"),
      toGuided: await capture("guided"),
    };
  });
  const body = JSON.stringify(trace, null, 2);
  await testInfo.attach("reviewer-pdf-frames", {
    body,
    contentType: "application/json",
  });
  if (process.env.CATALEX_CAPTURE_REVIEWER_PDF) {
    const directory = resolve("../../output/worker-reports/515");
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, `${process.env.CATALEX_CAPTURE_REVIEWER_PDF}.json`),
      body,
    );
  }
  for (const [direction, frames] of Object.entries(trace)) {
    const first = frames[0];
    expect(
      frames.some(({ phase }) => phase === "panels"),
      direction,
    ).toBe(true);
    expect(first.scale, direction).toBeGreaterThan(0);
    expect(first.pageWidth, direction).toBeGreaterThan(0);
    expect
      .soft([...new Set(frames.map(({ pageWidth }) => pageWidth))], direction)
      .toEqual([first.pageWidth]);
    expect
      .soft([...new Set(frames.map(({ scale }) => scale))], direction)
      .toEqual([first.scale]);
    expect
      .soft(
        [...new Set(frames.map(({ displayScale }) => displayScale))],
        direction,
      )
      .toEqual([first.displayScale]);
    expect
      .soft(
        frames.some((frame) => frame.fittingDuringLayout),
        direction,
      )
      .toBe(false);
    expect
      .soft(frames.filter(({ target }) => target).length, direction)
      .toBe(0);
    expect
      .soft(
        frames.some(({ layoutAnimating }) => layoutAnimating),
        direction,
      )
      .toBe(false);
    expect
      .soft(
        frames.every(({ connected }) => connected),
        direction,
      )
      .toBe(true);
    const last = frames.at(-1)!;
    expect.soft(last.renders.mounts, direction).toBe(first.renders.mounts);
    // The mode commit updates the selection and comment actions once.
    expect
      .soft(last.renders.preview - first.renders.preview, direction)
      .toBe(1);
    expect
      .soft(
        [...new Set(frames.map(({ rasterScale }) => rasterScale))],
        direction,
      )
      .toEqual([first.rasterScale]);
  }
});

async function resizeSplit(page: Page, delta: number) {
  const handle = page.getByRole("separator", {
    name: "Resize review writing pane",
  });
  const bounds = (await handle.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + 160;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 6 });
  await page.mouse.up();
}

test("double-clicking the writing divider animates to an even split and remembers it", async ({
  page,
}) => {
  await openReviewer(page);
  await resizeSplit(page, 65);
  const difference = async (write: string) => {
    const read = (await pane(page, "file").boundingBox())!;
    const right = (await pane(page, write).boundingBox())!;
    return Math.abs(read.width - right.width);
  };
  expect(await difference("discussion")).toBeGreaterThan(80);
  await page
    .getByRole("separator", { name: "Resize review writing pane" })
    .dblclick();
  const layout = page.locator("[data-workspace-layout-animating]");
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "true",
  );
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  expect(await difference("discussion")).toBeLessThan(1);
  await sampleSwitch(page, "freeform");
  expect(await difference("editor")).toBeLessThan(1);
  await sampleSwitch(page, "guided");
  expect(await difference("discussion")).toBeLessThan(1);
});

async function sampleSwitch(
  page: Page,
  mode: "guided" | "freeform",
  tryReversing = false,
) {
  return page.evaluate(
    async ({ mode, tryReversing }) => {
      const workspace = document.querySelector<HTMLElement>(
        '[data-testid="reviewer-project"]',
      )!;
      const drawerSelector = "[data-chat-drawer-panel]";
      const outgoingDrawer = workspace.querySelector(drawerSelector);
      let revealStarted = false;
      let revealOpacity: unknown[] = [];
      const drawerReveal = (drawer: Element | null) =>
        drawer
          ?.getAnimations()
          .find(
            (animation) =>
              animation instanceof CSSAnimation &&
              animation.animationName === "drawer-rise-reveal",
          );
      // A throttled frame callback can miss the middle of the fade.
      const revealObserver = new MutationObserver(() => {
        if (workspace.dataset.reviewerModeTransition !== "reveal") return;
        const effect = drawerReveal(
          workspace.querySelector(drawerSelector),
        )?.effect;
        if (effect instanceof KeyframeEffect) {
          revealOpacity = effect.getKeyframes().map(({ opacity }) => opacity);
        }
      });
      revealObserver.observe(workspace, {
        attributes: true,
        attributeFilter: ["data-reviewer-mode-transition"],
      });
      const option = (name: string) =>
        workspace.querySelector<HTMLButtonElement>(
          `[data-assistant-mode-option="${name}"]`,
        )!;
      const rect = (name: string) =>
        workspace
          .querySelector(`[data-panel-id="reviewer-${name}"]`)!
          .getBoundingClientRect();
      const editor = workspace.querySelector(
        '[data-panel-id="reviewer-editor"]',
      )!;
      const listeners = new AbortController();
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
      const options = { signal: listeners.signal };
      workspace.addEventListener("animationend", recordReveal, options);
      workspace.addEventListener("animationcancel", recordReveal, options);
      workspace.addEventListener(
        "transitionrun",
        (event) => {
          if (
            event.propertyName === "transform" &&
            event.target instanceof Element &&
            event.target.matches(
              '[data-chat-drawer-panel] [data-chat-composer-shell][data-composer-transfer-phase="drawer_enter"]',
            )
          ) {
            events.push("composer-start");
          }
        },
        options,
      );
      const sample = () => {
        const drawer = workspace.querySelector<HTMLElement>(drawerSelector);
        const composer = drawer?.querySelector("[data-chat-composer-shell]");
        const style = drawer ? getComputedStyle(drawer) : null;
        const drawerBounds = drawer?.getBoundingClientRect();
        const paper = rect("file");
        const phase = workspace.dataset.reviewerModeTransition!;
        const selected = option(mode).getAttribute("aria-selected") === "true";
        const rise = drawerReveal(drawer);
        revealStarted ||= Boolean(
          rise && !rise.pending && rise.startTime !== null,
        );
        // The source drawer still paints during its TV-off exit.
        const preparing = Boolean(
          drawer &&
            !revealStarted &&
            (drawer !== outgoingDrawer || (selected && phase !== "exit")),
        );
        const painted =
          drawer && preparing
            ? [drawer, ...drawer.querySelectorAll("*")].find((element) =>
                element.checkVisibility({
                  opacityProperty: true,
                  visibilityProperty: true,
                }),
              )
            : undefined;
        return {
          time: (performance.timeOrigin + performance.now()) / 1000,
          phase,
          selected,
          preparing,
          preRevealPaint: painted?.outerHTML.slice(0, 140),
          disabled: option(mode).disabled,
          drawerAnimation: style?.animationName,
          revealOpacity,
          drawerVisibility: style?.visibility,
          drawerOpacity: Number(style?.opacity),
          drawerY: new DOMMatrixReadOnly(style?.transform).m42,
          drawerLeft: drawerBounds?.left,
          drawerTop: drawerBounds?.top,
          events: [...events],
          composerPhase: composer?.getAttribute("data-composer-transfer-phase"),
          composerY: composer
            ? new DOMMatrixReadOnly(getComputedStyle(composer).transform).m42
            : 0,
          left: paper.left,
          paper: paper.width,
          editor: editor.getBoundingClientRect().width,
          editorContent: editor.querySelector(".cm-content") !== null,
          editorFocused: editor.contains(document.activeElement),
          guided: rect("discussion").width,
        };
      };
      try {
        const frames = [sample()];
        option(mode).click();
        const deadline = performance.now() + 10_000;
        do {
          await new Promise(requestAnimationFrame);
          const frame = sample();
          frames.push(frame);
          if (tryReversing && frame.phase === "reveal")
            option(mode === "guided" ? "freeform" : "guided").click();
          if (frame.phase === "idle" && frame.selected) return frames;
        } while (performance.now() < deadline);
        throw new Error(
          `Mode switch did not settle. ${JSON.stringify(frames.at(-1))}`,
        );
      } finally {
        listeners.abort();
        revealObserver.disconnect();
      }
    },
    { mode, tryReversing },
  );
}

type Frames = Awaited<ReturnType<typeof sampleSwitch>>;

function assertOutgoingEditor(frames: Frames) {
  expect(
    frames.some(({ phase, editor }) => phase === "panels" && editor > 1),
  ).toBe(true);
  expect(
    frames
      .filter(({ editor, editorContent }) => editor > 1 && !editorContent)
      .map(({ editor }) => editor),
    "editor widths sampled without writing content",
  ).toEqual([]);
  expect(
    frames.some(({ selected, editorFocused }) => selected && editorFocused),
  ).toBe(false);
  expect(frames.at(-1)!.editorContent).toBe(false);
}

function assertRise(frames: Frames, direction: "editor" | "guided") {
  expect(
    frames.some(({ preparing }) => preparing),
    "sampled drawer preparation frames",
  ).toBe(true);
  expect
    .soft(
      frames.flatMap(({ preRevealPaint }) =>
        preRevealPaint ? [preRevealPaint] : [],
      ),
      `incoming ${direction} drawer paint before the rise`,
    )
    .toEqual([]);
  const revealFrames = frames.filter(({ phase }) => phase === "reveal");
  const settled = frames.at(-1)!;
  expect(settled.revealOpacity).toEqual(["0", "1"]);
  expect(settled.events).toEqual(["animationend", "composer-start"]);
  expect(settled.drawerY).toBe(0);
  expect(settled.drawerOpacity).toBe(1);
  for (const frame of revealFrames) {
    expect(frame.drawerAnimation).toBe("drawer-rise-reveal");
    expect(frame.composerPhase).toBe("drawer_enter_prep");
    // The drawer wrapper can still have its animated width before the reveal paints.
    if (frame.drawerOpacity === 0) continue;
    expect(Math.abs(frame.drawerLeft! - settled.drawerLeft!)).toBeLessThan(1);
    expect(
      Math.abs(frame.drawerTop! - frame.drawerY - settled.drawerTop!),
    ).toBeLessThan(1);
  }
}

function assertHandoff(frames: Frames, direction: "editor" | "guided") {
  const source = direction === "editor" ? "guided" : "editor";
  if (direction === "guided") {
    assertRise(frames, direction);
    assertOutgoingEditor(frames);
  }
  const phases = [...new Set(frames.map(({ phase }) => phase))];
  if (direction === "guided") {
    expect(phases).toEqual(["idle", "panels", "reveal", "composer"]);
  } else {
    expect(phases.filter((phase) => phase !== "reveal")).toEqual([
      "idle",
      "exit",
      "panels",
    ]);
    expect(frames.at(-1)!.drawerLeft).toBeUndefined();
  }
  expect(
    frames
      .filter(({ phase }) => phase !== "idle")
      .every(({ disabled }) => disabled),
  ).toBe(true);
  if (direction === "editor") {
    expect(
      frames.some(
        ({ phase, drawerAnimation }) =>
          phase === "exit" && drawerAnimation === "workspace-drawer-tv-off",
      ),
    ).toBe(true);
  } else {
    expect(
      frames.some(
        ({ phase, drawerOpacity, drawerY }) =>
          phase === "reveal" &&
          drawerOpacity > 0 &&
          drawerOpacity < 1 &&
          drawerY > 0,
      ),
    ).toBe(true);
    expect(
      frames.some(
        ({ composerPhase, composerY }) =>
          composerPhase === "drawer_enter" && composerY > 1,
      ),
    ).toBe(true);
  }
  expect(
    frames.some(
      ({ phase, ...frame }) =>
        phase === "panels" && frame[source] > 1 && frame[direction] > 1,
    ),
  ).toBe(true);
  for (const frame of frames) {
    expect(Math.abs(frame.left - frames[0].left)).toBeLessThan(1);
    expect(Math.abs(frame.paper - frames[0].paper)).toBeLessThan(1);
    if (frame.phase === "exit") expect(frame.selected).toBe(false);
    if (frame.phase === "panels") expect(frame.selected).toBe(true);
  }
  expect(frames.at(-1)![source]).toBeLessThan(1);
  expect(frames.at(-1)![direction]).toBeCloseTo(frames[0][source], 0);
}

async function assertTitle(page: Page, mode: "guided" | "freeform") {
  const label = title(page, mode);
  const header = mode === "guided" ? label.locator("..") : label;
  const panel = pane(page, mode === "guided" ? "discussion" : "editor");
  const home = page.getByRole("button", { name: "Close project" });
  await expect(header).toBeVisible();
  await expect
    .poll(async () => {
      const [heading, bounds, homeBounds] = await Promise.all([
        header.boundingBox(),
        panel.boundingBox(),
        home.boundingBox(),
      ]);
      const left = Math.max(bounds!.x, homeBounds!.x + homeBounds!.width + 8);
      return Math.abs(heading!.x - left);
    })
    .toBeLessThanOrEqual(1);
}

async function captureSplit(page: Page) {
  if (!process.env.CATALEX_CAPTURE_REVIEWER_MODE)
    return sampleSwitch(page, "freeform", true);
  const cdp = await page.context().newCDPSession(page);
  const images: { time: number; data: string }[] = [];
  cdp.on("Page.screencastFrame", ({ metadata, data, sessionId }) => {
    if (metadata.timestamp) images.push({ time: metadata.timestamp, data });
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 96 });
  const frames = await sampleSwitch(page, "freeform", true);
  await cdp.send("Page.stopScreencast");
  await cdp.detach();
  const directory = resolve("../../output/worker-reports/509");
  await mkdir(directory, { recursive: true });
  const targets = [
    ["01-guided", frames[0]],
    [
      "02-drawer-exit",
      frames.find(
        (frame) =>
          frame.phase === "exit" &&
          frame.drawerOpacity < 0.85 &&
          frame.drawerOpacity > 0.3,
      ),
    ],
    [
      "03-panels-start",
      frames.find((frame) => frame.phase === "panels" && frame.editor > 45),
    ],
    [
      "04-panels-expand",
      frames.find(
        (frame) =>
          frame.phase === "panels" &&
          frame.editor > frame.guided &&
          frame.guided > 20,
      ),
    ],
  ] as const;
  for (const [name, target] of targets) {
    expect(target, name).toBeDefined();
    const nearest = images.reduce((closest, frame) =>
      Math.abs(frame.time - target!.time) <
      Math.abs(closest.time - target!.time)
        ? frame
        : closest,
    );
    await writeFile(
      resolve(directory, `${name}.jpg`),
      Buffer.from(nearest.data, "base64"),
    );
  }
  await saveEvidence(page, resolve(directory, "05-freeform.png"));
  return frames;
}

test("Split closes Guided chat on entry to Freeform and restores it on return", async ({
  page,
}) => {
  await openReviewer(page);
  await expect(page.locator('[data-chat-drawer-mode="nano"]')).toBeVisible();
  await expect(
    page
      .locator(".mupdf-text-layer text")
      .filter({
        hasText: "Your abstract here.",
      })
      .first(),
  ).toBeVisible();
  await selectSupportingFile(page);
  const before = (await pane(page, "file").boundingBox())!.width;
  await resizeSplit(page, -30);
  const resized = (await pane(page, "file").boundingBox())!.width;
  expect(resized).toBeLessThan(before - 20);
  assertHandoff(await captureSplit(page), "editor");
  await assertTitle(page, "freeform");
  await expect(title(page, "freeform")).toContainText("notes.md");
  await pane(page, "editor").locator(".cm-content").focus();
  assertHandoff(await sampleSwitch(page, "guided"), "guided");
  await assertTitle(page, "guided");
  expect((await pane(page, "file").boundingBox())!.width).toBeCloseTo(
    resized,
    0,
  );
});

test("Split keeps the incoming Duet drawer hidden before rising at 4x CPU throttle", async ({
  page,
}) => {
  await openReviewer(page);
  await selectSupportingFile(page);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const freeform = await sampleSwitch(page, "freeform");
    expect(freeform.at(-1)!.drawerLeft).toBeUndefined();
    assertRise(await sampleSwitch(page, "guided"), "guided");
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
});

test("Split keeps the reading pane fixed in a narrow window after resizing", async ({
  page,
}) => {
  await openReviewer(page);
  await resizeSplit(page, 90);
  const readWidth = async () => (await pane(page, "file").boundingBox())!.width;
  const wideWidth = await readWidth();
  await page.setViewportSize({ width: 800, height: 800 });
  await expect.poll(readWidth).toBeLessThan(wideWidth - 100);
  assertHandoff(await sampleSwitch(page, "freeform"), "editor");
});

test("opening a supporting file during Guided entry survives the mode lock", async ({
  page,
}) => {
  await openReviewer(page);
  await sampleSwitch(page, "freeform");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const workspace = document.querySelector<HTMLElement>(
          '[data-testid="reviewer-project"]',
        )!;
        const observer = new MutationObserver(() => {
          if (workspace.dataset.reviewerModeTransition !== "reveal") return;
          observer.disconnect();
          workspace
            .querySelector<HTMLElement>('[data-sidebar-file-id="notes.md"]')!
            .click();
          resolve();
        });
        observer.observe(workspace, {
          attributes: true,
          attributeFilter: ["data-reviewer-mode-transition"],
        });
        workspace
          .querySelector<HTMLButtonElement>(
            '[data-assistant-mode-option="guided"]',
          )!
          .click();
      }),
  );
  await expect(title(page, "freeform")).toContainText("notes.md");
  await expect(page.getByTestId("reviewer-project")).toHaveAttribute(
    "data-reviewer-mode-transition",
    "idle",
  );
});

test("Review animates the write panels and skips a missing drawer", async ({
  page,
}) => {
  await openReviewer(page, true);
  await selectSupportingFile(page);
  await modeButton(page, "Review").click();
  await expect(
    page.locator("[data-workspace-layout-animating]"),
  ).toHaveAttribute("data-workspace-layout-animating", "false");
  assertHandoff(await sampleSwitch(page, "freeform"), "editor");
  assertHandoff(await sampleSwitch(page, "guided"), "guided");
  await page.getByRole("button", { name: /^Assessment/ }).click();
  await expect(page.locator("[data-chat-drawer-panel]")).toHaveCount(0);
  const frames = await sampleSwitch(page, "freeform");
  expect(
    [...new Set(frames.map(({ phase }) => phase))].filter(
      (phase) => phase !== "reveal",
    ),
  ).toEqual(["idle", "panels"]);
  expect(frames.at(-1)!.drawerLeft).toBeUndefined();
  expect(
    frames.some(
      ({ phase, editor, guided }) =>
        phase === "panels" && editor > 1 && guided > 1,
    ),
  ).toBe(true);
  await assertTitle(page, "freeform");
  assertOutgoingEditor(await sampleSwitch(page, "guided"));
});

test("Paper and reduced motion commit without animating", async ({ page }) => {
  await openReviewer(page);
  await modeButton(page, "Paper").click();
  const layout = page.locator("[data-workspace-layout-animating]");
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  let frames = await sampleSwitch(page, "freeform");
  expect(
    frames.every(
      ({ phase, editor, guided }) =>
        phase === "idle" && editor < 1 && guided < 1,
    ),
  ).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await modeButton(page, "Split").click();
  frames = await sampleSwitch(page, "guided");
  expect(frames.every(({ phase }) => phase === "idle")).toBe(true);
  expect(
    frames.every(
      ({ drawerY, composerY, events }) =>
        drawerY === 0 && composerY === 0 && events.length === 0,
    ),
  ).toBe(true);
  expect(frames.at(-1)!.guided).toBeGreaterThan(1);
  expect(frames.at(-1)!.editor).toBeLessThan(1);
  await expect(layout).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
});
