import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

for (const anotherFile of [false, true]) {
  test(`inline acceptance and rejection remain settled after feedback refinement${anotherFile ? " following another file decision" : ""}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto("/?debug=agent-file-review&textReview");
    const chunks = page.locator(".cm-deletedChunk");
    const panel = page.locator("[data-proposed-changes-panel]");
    const counter = panel
      .getByRole("group", { name: "Change navigation" })
      .getByRole("status");
    await expect(counter).toHaveText(/\/6$/);
    await expect(
      page.locator("[data-workspace-layout-animating]"),
    ).toHaveAttribute("data-workspace-layout-animating", "false");
    await chunks.first().locator('button[name="accept"]').click();
    await expect(counter).toHaveText(/\/5$/);
    await chunks.first().locator('button[name="reject"]').click();
    await expect(counter).toHaveText(/\/4$/);
    if (anotherFile) {
      await page.getByText("new-figure.png", { exact: true }).first().click();
      await page
        .locator("[data-agent-file-review]")
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await expect(
        page.getByRole("group", { name: "Review files", exact: true }),
      ).toContainText("/2");
      await page.getByText("manuscript.md", { exact: true }).first().click();
    }
    const input = page
      .locator('[data-chat-drawer-panel="true"] textarea:visible')
      .last();
    await input.fill("Refine the remaining changes and preserve my decisions");
    await input.press("Enter");
    const state = () =>
      page.evaluate(async () => {
        const path = "/src/renderer/lib/desktop/bridge.ts";
        return (await import(path)).browserHarness().invoke("demo_state");
      });
    await expect.poll(async () => (await state()).phase).toBe("revising");
    await expect.poll(async () => (await state()).phase).toBe("review");
    const source = await page.evaluate(async () => {
      const path = "/src/renderer/lib/desktop/bridge.ts";
      return (await import(path))
        .browserHarness()
        .invoke("plugin:fs|read_text_file", {
          path: "/browser-demo/Figure Review/manuscript.md",
        });
    });
    expect(source).toContain("Our revised experiment compares three methods");
    expect(source).toContain("We evaluate a single random seed");
    expect(source).not.toContain("Refinement");
    const remaining = (await chunks.allInnerTexts()).join("\n");
    expect(remaining).not.toContain("Our initial experiment");
    expect(remaining).not.toContain("We evaluate a single random seed");
    await expect(page.locator(".cm-editor")).toContainText("Refinement 1");
    await saveEvidence(
      page,
      test.info().outputPath("inline-decisions-after-refinement.png"),
    );
  });
}

test("review new and replaced figures alongside text; preserve unsent feedback", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/?debug=agent-file-review");
  const review = page.locator("[data-agent-file-review]");
  await expect(review).toBeVisible();
  await expect(
    review.getByRole("region", { name: "Proposed file" }),
  ).toBeVisible();
  await expect(review.locator("img")).toHaveCount(1);
  await expect
    .poll(() =>
      review
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  const readSource = () =>
    page.evaluate(async () => {
      const modulePath = "/src/renderer/lib/desktop/bridge.ts";
      const { browserHarness } = await import(modulePath);
      const bridge = browserHarness();
      return {
        original: Array.from(
          await bridge.invoke("plugin:fs|read_file", {
            path: "/browser-demo/Figure Review/results.png",
          }),
        ),
        added: await bridge.invoke("plugin:fs|exists", {
          path: "/browser-demo/Figure Review/new-figure.png",
        }),
        text: await bridge.invoke("plugin:fs|read_text_file", {
          path: "/browser-demo/Figure Review/manuscript.md",
        }),
      };
    });
  const before = await readSource();
  expect(before.added).toBe(false);
  await saveEvidence(page, test.info().outputPath("new-figure.png"));
  const input = page
    .locator('[data-chat-drawer-panel="true"] textarea:visible')
    .last();
  await expect(input).toBeVisible();
  await input.fill("Keep this message while I review the figures");
  await page.getByText("results.png", { exact: true }).first().click();
  await expect(
    review.getByRole("region", { name: "Current file" }),
  ).toBeVisible();
  await expect(review.locator("img")).toHaveCount(2);
  await expect(review).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  await expect(page.locator('[data-chat-drawer-overlay="true"]')).toHaveCount(
    0,
  );
  await expect(review.locator(":scope > [data-panel-id]")).toHaveCount(4);
  await expect(
    review
      .getByRole("region", { name: "Current file" })
      .getByRole("button", { name: "Reject", exact: true }),
  ).toBeVisible();
  await expect(
    review
      .getByRole("region", { name: "Proposed file" })
      .getByRole("button", { name: "Accept", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      review
        .locator("img")
        .evaluateAll((images) =>
          images.every((img) => (img as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBe(true);
  const divider = review.getByRole("separator", {
    name: "Resize conflict panes",
  });
  const currentPane = review.getByRole("region", { name: "Current file" });
  const proposedPane = review.getByRole("region", { name: "Proposed file" });
  // The two images can load before the single-pane view begins to split.
  const expectEvenSplit = () =>
    expect
      .poll(async () =>
        Math.abs(
          (await currentPane.boundingBox())!.width -
            (await proposedPane.boundingBox())!.width,
        ),
      )
      .toBeLessThan(1);
  await expectEvenSplit();
  const bounds = (await divider.boundingBox())!;
  const originalWidth = (await currentPane.boundingBox())!.width;
  const dragY = bounds.y + bounds.height / 5;
  await divider.hover({
    position: { x: bounds.width / 2, y: bounds.height / 5 },
  });
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 80, dragY, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await currentPane.boundingBox())!.width)
    .toBeGreaterThan(originalWidth + 40);
  await divider.dblclick({ position: { x: 2, y: bounds.height / 5 } });
  await expectEvenSplit();
  await expect(review).toHaveAttribute(
    "data-workspace-layout-animating",
    "false",
  );
  await saveEvidence(page, test.info().outputPath("replacement.png"));
  await review.getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByText("new-figure.png", { exact: true }).first().click();
  await review.getByRole("button", { name: "Accept", exact: true }).click();
  await page.getByText("manuscript.md", { exact: true }).first().click();
  await expect(page.locator("[data-proposed-changes-panel]")).toBeVisible();
  await saveEvidence(page, test.info().outputPath("text-change.png"));
  await expect.poll(readSource).toEqual({ ...before, added: true });
  await page.getByRole("button", { name: "Accept All", exact: false }).click();
  await expect(page.locator("[data-proposed-changes-panel]")).toHaveCount(0);
  // The panel can close before the accepted draft is readable.
  await expect.poll(readSource).toEqual({
    ...before,
    added: true,
    text: expect.stringContaining("revised experiment"),
  });
  await expect(input).toHaveValue(
    "Keep this message while I review the figures",
  );
});

test("deleted and unpreviewable files remain reviewable after refresh", async ({
  page,
}) => {
  await page.goto("/?debug=agent-file-review&extras");
  const review = page.locator("[data-agent-file-review]");
  await expect(review).toBeVisible();
  await page.getByText("removed.png", { exact: true }).first().click();
  await expect(
    review.getByRole("region", { name: "To be deleted file" }),
  ).toBeVisible();
  await expect(review.locator("img")).toHaveCount(1);
  await expect(
    review.getByRole("button", { name: "Accept deletion", exact: true }),
  ).toBeVisible();
  await page
    .locator('[data-sidebar-section="files"]')
    .getByRole("button", { name: "Refresh", exact: true })
    .last()
    .click();
  await expect(
    review.getByRole("button", { name: "Keep file", exact: true }),
  ).toBeVisible();
  await saveEvidence(page, test.info().outputPath("deleted-file.png"));
  await review.getByRole("button", { name: "Keep file", exact: true }).click();
  await page.getByText("archive.zip", { exact: true }).first().click();
  await expect(review).toContainText("No preview available");
  await expect(review).toContainText("6 bytes");
  await saveEvidence(page, test.info().outputPath("binary-file.png"));
  await review.getByRole("button", { name: "Reject", exact: true }).click();
});

test("refine the same draft twice, preserving approvals and manual edits @core", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/?debug=agent-file-review");
  const review = page.locator("[data-agent-file-review]");
  await expect(
    review.getByRole("button", { name: "Accept", exact: true }),
  ).toBeVisible();
  await review.getByRole("button", { name: "Accept", exact: true }).click();
  await page.getByText("manuscript.md", { exact: true }).first().click();
  await expect(page.locator("[data-proposed-changes-panel]")).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/renderer/lib/desktop/bridge.ts";
    const { browserHarness } = await import(path);
    await browserHarness().invoke("demo_edit");
  });
  const input = page
    .locator('[data-chat-drawer-panel="true"] textarea:visible')
    .last();
  const state = () =>
    page.evaluate(async () => {
      const path = "/src/renderer/lib/desktop/bridge.ts";
      const { browserHarness } = await import(path);
      return browserHarness().invoke("demo_state");
    });
  for (let round = 1; round <= 2; round++) {
    await input.fill("Please clarify the evaluation and preserve my sentence");
    await input.press("Enter");
    await expect.poll(async () => (await state()).phase).toBe("revising");
    expect((await state()).readonly).toBe(false);
    await page.getByText("manuscript.md", { exact: true }).first().click();
    await expect(page.locator(".cm-content")).toContainText(
      "Our initial experiment compares two methods.",
    );
    await expect(page.locator(".cm-content")).not.toContainText(
      "User-authored sentence to preserve.",
    );
    await expect(page.locator(".cm-content")).not.toContainText("Refinement");
    await expect(page.locator("[data-proposed-changes-panel]")).toHaveCount(0);
    await expect(input).toHaveValue("");
    await expect.poll(async () => (await state()).phase).toBe("review");
    const after = await state();
    expect(after.id).toBe("figure-review");
    expect(after.count).toBe(1);
    expect(after.readonly).toBe(false);
    expect(after.decisions["figure-change-0"]).toBeUndefined();
    expect(after.text).toContain("User-authored sentence to preserve.");
    expect(after.text).toContain(`Refinement ${round}`);
    const source = await page.evaluate(async () => {
      const path = "/src/renderer/lib/desktop/bridge.ts";
      const { browserHarness } = await import(path);
      return browserHarness().invoke("plugin:fs|read_text_file", {
        path: "/browser-demo/Figure Review/manuscript.md",
      });
    });
    expect(source).toContain("Our initial experiment compares two methods.");
    expect(source).not.toContain("User-authored sentence");
    expect(source).not.toContain("Refinement");
  }
  await page
    .locator(".cm-line")
    .filter({ hasText: "User-authored sentence" })
    .first()
    .dblclick({ position: { x: 25, y: 8 } });
  await expect(
    page
      .getByText("Agent proposed", { exact: false })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const chip = page
        .locator('[data-proposed-draft-context="true"]')
        .filter({ visible: true })
        .first();
      const shell = chip.locator(
        'xpath=ancestor::*[@data-context-row-shell="true"]',
      );
      return (await shell.boundingBox())?.height ?? 0;
    })
    .toBeGreaterThan(20);
  await saveEvidence(page, test.info().outputPath("refined-review.png"));
});

for (const kind of ["markdown", "latex"] as const) {
  test(`${kind} review permits formatting and shows the real applying status`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto("/?debug=agent-file-review&acceptanceDemo");
    await expect(page.locator("[data-proposed-changes-panel]")).toBeVisible();
    await page
      .getByRole("button", {
        name: kind === "latex" ? "main.tex" : "manuscript.md",
        exact: true,
      })
      .first()
      .click();
    await page.getByRole("tab", { name: "Editor", exact: true }).click();
    const editor = page.locator(".cm-content");
    const bold = page
      .getByTestId(`${kind}-editor-toolbar`)
      .getByRole("button", { name: "Bold", exact: true });
    await expect(bold).toBeEnabled();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("User review edit. ");
    await expect(editor).toContainText("User review edit.");
    await bold.click();
    await expect(editor).toContainText(
      kind === "markdown" ? "**text**" : "\\textbf{text}",
    );
    await saveEvidence(page, info.outputPath(`${kind}-editable-review.png`));
    // Hold only the mocked backend response; the app owns its editing lock.
    const applyGate = await page.evaluateHandle(async () => {
      const { browserHarness } = await import(
        "/src/renderer/lib/desktop/bridge.ts"
      );
      const { useAgentChatStore } = await import(
        "/src/renderer/stores/agent-chat-store.ts"
      );
      useAgentChatStore.getState().requestDrawerOpen();
      const bridge = browserHarness()!;
      const original = bridge.invoke;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      bridge.invoke = async (command, args, options) => {
        if (command === "apply_agent_workspace") await pending;
        return original(command, args, options);
      };
      return () => {
        bridge.invoke = original;
        release();
      };
    });
    await page
      .locator("[data-proposed-changes-panel]")
      .getByRole("button", { name: "Accept All", exact: false })
      .click();
    const applyingNotice = page
      .locator("[data-agent-draft-notice]")
      .filter({ hasText: "Applying…" })
      .first();
    await expect(applyingNotice).toBeVisible();
    await expect(
      page.locator("[data-chat-messages]:visible").first(),
    ).toBeVisible();
    await expect(bold).toBeDisabled();
    await saveEvidence(page, info.outputPath(`${kind}-applying.png`));
    await applyGate.evaluate((release) => release());
    await applyGate.dispose();
    await expect(
      page
        .locator("[data-agent-draft-notice]")
        .filter({ hasText: "Applying…" }),
    ).toHaveCount(0);
    // Acceptance advances to the next pending file; reopen the edited file.
    await page
      .getByRole("button", {
        name: kind === "latex" ? "main.tex" : "manuscript.md",
        exact: true,
      })
      .first()
      .click();
    await expect(bold).toBeEnabled();
    await expect(editor).toContainText("User review edit.");
  });
}

test("large file review shows sizes and a single Rewind notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  for (const style of ["modern", "classic"]) {
    for (const theme of ["light", "dark"]) {
      await page.goto(
        `/?debug=agent-file-review&extras&large&style=${style}&theme=${theme}`,
      );
      const review = page.locator("[data-agent-file-review]");
      await expect(
        review.getByRole("note").filter({ hasText: "Outside History" }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute(
        "data-ui-theme",
        style,
      );
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      for (const name of ["results.png", "removed.png"]) {
        await page.getByText(name, { exact: true }).first().click();
        await expect(review).toHaveAttribute(
          "data-workspace-layout-animating",
          "false",
        );
        const warning = review
          .getByRole("note")
          .filter({ hasText: "Cannot undo in Rewind" });
        await expect(warning).toHaveCount(1);
        await expect(review).toContainText("12 MB");
        if (name === "results.png") {
          await expect(review).toContainText("15 MB");
          await expect(
            review
              .getByRole("region", { name: "Proposed file" })
              .getByRole("note")
              .filter({ hasText: "Cannot undo in Rewind" }),
          ).toBeVisible();
        }
        await expect
          .poll(() =>
            review
              .getByRole("region", { name: /file$/ })
              .locator("img:visible")
              .evaluateAll(
                (images) =>
                  images.filter(
                    (img) => (img as HTMLImageElement).naturalWidth > 0,
                  ).length,
              ),
          )
          .toBe(name === "results.png" ? 2 : 1);
        await saveEvidence(
          page,
          test.info().outputPath(`${style}-${theme}-${name}`),
        );
      }
    }
  }
});
