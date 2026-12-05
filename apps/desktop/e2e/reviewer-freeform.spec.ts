import { expect, type Locator, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const sidebarScreenshots = resolve("../../output/worker-reports/491");

test("Freeform keeps expanded Files folders through a Guided round trip", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all&many");
  const freeform = page.getByRole("tab", { name: "Freeform" });
  const guided = page.getByRole("tab", { name: "Guided" });
  const folder = page.locator('[data-sidebar-folder-id="supplementary"]');
  await freeform.click();
  await folder.click();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await guided.click();
  await expect(guided).toHaveAttribute("aria-selected", "true");
  await expect(folder).toBeHidden();
  await freeform.click();
  await expect(folder).toBeVisible();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
});

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer sidebar shares rows and protects reviewed paths in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all&many");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const row = (id: string) =>
      sidebar.locator(`[data-sidebar-file-id="${encodeURIComponent(id)}"]`);
    const paper = row("paper.pdf");
    await expect(page.locator("html")).toHaveClass(
      new RegExp(`\\b${theme}\\b`),
    );
    await expect(paper).toBeHidden();
    await page.evaluate(async () => {
      const storePath = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(storePath);
      useDocumentStore.setState({ folders: ["drafts", "supplementary"] });
    });
    const navigation = sidebar.getByRole("navigation", {
      name: "Review steps",
    });
    await navigation
      .getByRole("button", { name: "Assessment", exact: true })
      .click();
    const stage = navigation.getByRole("button", {
      name: "Assessment",
      exact: true,
    });
    await expect.poll(async () => (await stage.boundingBox())?.height).toBe(32);
    await expect(stage.locator(".lucide-gauge")).toBeVisible();
    await expect(
      navigation.getByRole("button", {
        name: /Collapse Assessment|Set scales/,
      }),
    ).toHaveCount(0);

    await sidebar
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    await expect(
      sidebar.getByRole("switch", { name: "Enable comments" }),
    ).toBeVisible();
    await expect(
      sidebar.getByRole("switch", { name: "Show in preview" }),
    ).toHaveCount(0);
    await page.mouse.move(5, 5);
    await sidebar.screenshot({
      path: resolve(sidebarScreenshots, `reviewer-guided-${theme}.png`),
      animations: "disabled",
    });

    await sidebar.getByRole("tab", { name: "Freeform", exact: true }).click();
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(paper.getByText("Main", { exact: true })).toBeVisible();
    await expect(paper.locator('[data-slot="badge"]')).toHaveCount(0);
    await row("notes.md").click();
    await expect(row("notes.md")).toHaveAttribute("aria-current", "true");
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(
      page.locator('[data-reviewer-workspace="writing"] .cm-content'),
    ).toContainText("Supporting notes");
    await page.mouse.move(5, 5);
    await sidebar.screenshot({
      path: resolve(sidebarScreenshots, `reviewer-freeform-${theme}.png`),
      animations: "disabled",
    });

    if (theme === "dark") return;
    const menu = page.getByRole("menu");
    await row("notes.md").click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeEnabled();
    await menu.screenshot({
      path: resolve(sidebarScreenshots, "reviewer-menu-normal.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    const folder = sidebar.locator('[data-sidebar-folder-id="supplementary"]');
    for (const [item, name] of [
      [paper, "reviewed"],
      [folder, "ancestor"],
    ] as const) {
      await item.click({ button: "right" });
      const rename = menu.getByRole("menuitem", { name: "Rename" });
      const trash = menu.getByRole("menuitem", { name: "Move to Trash" });
      await expect(rename).toBeDisabled();
      await expect(trash).toBeDisabled();
      await expect(trash).toHaveAttribute("aria-description", "Under review");
      await rename.locator("..").hover();
      await expect(
        page.getByRole("tooltip", { name: "Under review" }),
      ).toBeVisible();
      await menu.screenshot({
        path: resolve(sidebarScreenshots, `reviewer-menu-${name}.png`),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      const box = (await item.boundingBox())!;
      const target = (await sidebar
        .locator('[data-sidebar-folder-id="drafts"]')
        .boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + 60, target.y + target.height / 2, {
        steps: 12,
      });
      await page.mouse.up();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(item).toBeVisible();
      await expect(
        sidebar.locator('[data-sidebar-folder-id="drafts"]'),
      ).toHaveAttribute("aria-expanded", "false");
    }
    await folder.click();
    await expect(
      row(
        "supplementary/extra_ablations_router_sparsity_sweep_and_seed_variance_v1.pdf",
      ).getByText("2", { exact: true }),
    ).toBeVisible();
  });

  test(`Files list tints selected and hovered reviewed rows in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await expect(page.locator("html")).toHaveAttribute(
      "data-ui-theme",
      "modern",
    );
    await page.getByRole("combobox", { name: "Viewed file" }).click();
    await page.getByRole("option", { name: "Configure files" }).click();
    const dialog = page.getByRole("dialog", { name: "Files to Review" });
    await dialog.getByRole("combobox", { name: "Add file" }).click();
    await page
      .getByRole("option", { name: "supplement.pdf", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("tab", { name: "Freeform", exact: true }).click();
    const paper = page.locator('[data-sidebar-file-id="paper.pdf"]');
    const supplement = page.locator('[data-sidebar-file-id="supplement.pdf"]');
    const notes = page.locator('[data-sidebar-file-id="notes.md"]');
    await notes.click();
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(supplement).not.toHaveAttribute("aria-current", "true");
    await expect(notes).toHaveClass(/\bbg-sidebar-accent\b/);

    const [selected, edge, hovered] = await page.evaluate(
      (color) => {
        const sample = document.createElement("span");
        document.body.append(sample);
        const colors = [10, 28, 6].map((alpha) => {
          sample.style.color = `color-mix(in srgb, ${color} ${alpha}%, transparent)`;
          return getComputedStyle(sample).color;
        });
        sample.remove();
        return colors;
      },
      theme === "light" ? "#0369a1" : "#38bdf8",
    );
    const paint = (row: Locator, property: string) =>
      row.evaluate(
        (element, property) =>
          getComputedStyle(element, "::before").getPropertyValue(property),
        property,
      );
    expect(await paint(notes, "background-color")).not.toBe(selected);
    expect(await paint(paper, "border-radius")).toBe(
      await paint(notes, "border-radius"),
    );
    await paper.hover();
    await expect.poll(() => paint(paper, "background-color")).toBe(selected);
    await expect.poll(() => paint(paper, "border-top-color")).toBe(edge);
    expect(await paint(paper, "border-top-width")).toBe("1px");
    await supplement.hover();
    await expect
      .poll(() => paint(supplement, "background-color"))
      .toBe(hovered);
    await expect.poll(() => paint(paper, "background-color")).toBe(selected);
    await page.screenshot({
      path: resolve("../../output/worker-reports/508", `files-${theme}.png`),
      animations: "disabled",
    });
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Freeform edits notes without an assistant in every pane view in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all");
    const project = page.getByTestId("reviewer-project");
    const freeform = project.getByRole("tab", { name: "Freeform" });
    await expect(freeform).toHaveAttribute("title", /No assistant/);
    await freeform.click();
    await expect(freeform).toBeEnabled();
    const notes = project.locator('[data-sidebar-file-id="notes.md"]');
    await notes.click();
    const editor = project.locator(
      '[data-reviewer-workspace="writing"] .cm-content',
    );
    const paper = project.getByTestId("pdf-scroll-container");
    const view = (name: string) =>
      project.getByRole("tab", { name, exact: true });
    const screenshotDir = resolve("../../output/worker-reports/519-b");
    await expect(editor).toBeEditable();
    await editor.fill(
      "Supporting notes\n\nA note written without the assistant.",
    );
    await expect(editor).toContainText("A note written without the assistant.");
    await expect(
      project.getByRole("button", { name: "Outline" }),
    ).toBeVisible();
    await expect(project.getByRole("button", { name: "Rewind" })).toBeVisible();

    for (const layout of ["Split", "Paper", "Review"]) {
      await view(layout).click();
      await expect(
        project.locator("[data-workspace-layout-animating]"),
      ).toHaveAttribute("data-workspace-layout-animating", "false");
      await expect(editor).toBeVisible({ visible: layout !== "Paper" });
      await expect(paper).toBeVisible({ visible: layout !== "Review" });
      if (layout !== "Review") {
        await expect(
          paper.locator("canvas[data-pdf-rendered-scale]").first(),
        ).toBeVisible();
      }
      await expect(
        project.locator(
          "[data-chat-drawer-panel], [data-panel-id='reviewer-chat'], [data-sidebar-section='sessions']",
        ),
      ).toHaveCount(0);
      await expect(
        project.getByRole("button", {
          name: /send.*to chat|agent permissions|writing permissions/i,
        }),
      ).toHaveCount(0);
      await page.mouse.move(5, 5);
      await project.screenshot({
        path: resolve(screenshotDir, `${theme}-${layout.toLowerCase()}.png`),
        animations: "disabled",
      });
    }

    await view("Split").click();
    await notes.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeEnabled();
    await expect(
      menu.getByRole("menuitem", { name: "Send to chat" }),
    ).toHaveCount(0);
    if (theme === "light") {
      await menu.screenshot({
        path: resolve(screenshotDir, "file-context-menu.png"),
        animations: "disabled",
      });
    }
    await page.keyboard.press("Escape");
    await view("Guided").click();
    await expect(
      project.getByRole("button", { name: "Review rounds" }),
    ).toBeVisible();
  });
}

const gitScreenshots = resolve("../../output/worker-reports/516-a");
const modeScreenshots = resolve("../../output/worker-reports/516-c");
const reviewerTitlebarScreenshots = resolve(
  "../../output/worker-reports/526-a",
);

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer titlebar follows sidebar width in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    const bar = page.locator("[data-reviewer-layout-controls]");
    const git = bar.locator("[data-git-actions-control]");
    const gitGroup = bar.locator("[data-workspace-header-git]");
    const rewindLabel = bar.locator(".workspace-history-rewind-label");
    const stage = bar.locator("[data-review-stage-title]");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const resize = page.getByRole("separator", { name: "Resize sidebar" });
    const resolveControl = bar.getByRole("group", {
      name: "Git conflict files",
    });
    const width = async (target: Locator) =>
      (await target.boundingBox())?.width ?? null;
    const screenshot = (target: Locator, name: string) =>
      target.screenshot({
        path: resolve(reviewerTitlebarScreenshots, `${theme}-${name}.png`),
        animations: "disabled",
      });

    for (const [gitState, label] of [
      ["ready", "Commit"],
      ["push", "Push"],
      ["conflict", "Abort merge"],
    ] as const) {
      await page.goto(
        `/?debug=reviewer-workspace&demo=all&many&git=${gitState}`,
      );
      if (gitState === "ready") {
        await sidebar
          .getByRole("button", { name: "Free Discussion", exact: true })
          .click();
        await expect(stage).toHaveText("Free Discussion");
        await page.mouse.move(4, 4);
        await screenshot(sidebar, "free-discussion-sidebar");
        await sidebar.getByRole("tab", { name: "Freeform" }).click();
      }
      await expect(
        git.getByRole("button", { name: label, exact: true }),
      ).toBeEnabled();
      await expect(stage).toHaveCount(0);
      await expect(
        bar.getByRole("button", { name: "Next file", exact: true }),
      ).toBeEnabled();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });

      for (const [size, pixels, key] of [
        ["minimum", 200, "Home"],
        ["default", 240, ""],
        ["wide", 420, "End"],
      ] as const) {
        if (key) await resize.press(key);
        else await resize.dblclick();
        await expect.poll(() => width(sidebar)).toBe(pixels);
        await expect(git).toHaveAttribute(
          "data-git-actions-compact",
          String(size === "minimum"),
        );
        if (size === "wide") await expect(rewindLabel).toBeVisible();
        else await expect(rewindLabel).toBeHidden();
        if (gitState === "conflict") await expect(resolveControl).toBeVisible();

        const measure = async (state: string) => {
          const controls = await width(gitGroup.locator(".."));
          expect(controls).not.toBeNull();
          if (gitState !== "conflict")
            expect(controls!).toBeLessThanOrEqual(pixels);
          console.log(
            "526-a",
            JSON.stringify({
              theme,
              size,
              pixels,
              label: state,
              controls,
              gitCompact: !(await git
                .locator(".git-actions-label")
                .isVisible()),
              rewindCompact: !(await rewindLabel.isVisible()),
            }),
          );
        };
        await measure(
          gitState === "conflict" ? "Abort merge + Resolve 3/3" : label,
        );
        if (gitState !== "push") {
          await page.mouse.move(4, 4);
          await resize.blur();
          await expect(
            page.getByRole("tooltip", {
              name: "Double-click to reset sidebar width",
            }),
          ).toBeHidden();
          await screenshot(bar, `freeform-${size}-${gitState}`);
        }
        if (gitState === "conflict") {
          // Isolate the existing Abort merge control from the Resolve group for measurement.
          const hideResolve = await page.addStyleTag({
            content:
              '[aria-label="Git conflict files"] { display: none !important; }',
          });
          await expect(resolveControl).toBeHidden();
          await page.evaluate(() => new Promise(requestAnimationFrame));
          await measure("Abort merge");
          await hideResolve.evaluate((style) => style.remove());
        }
      }
    }

    await page.goto("/?debug=reviewer-workspace&git=ready&externalEditors");
    await sidebar.getByRole("tab", { name: "Freeform" }).click();
    await expect(
      bar.getByRole("button", { name: "Open in Finder" }),
    ).toBeVisible();
    await resize.dblclick();
    await expect.poll(() => width(sidebar)).toBe(240);
    await expect(git).toHaveAttribute("data-git-actions-compact", "true");
    await resize.press("End");
    await expect(git).toHaveAttribute("data-git-actions-compact", "false");
    await expect(rewindLabel).toBeVisible();
    await resize.press("Home");
    await expect(git).toHaveAttribute("data-git-actions-compact", "true");
    await expect(rewindLabel).toBeHidden();

    await bar.getByRole("button", { name: "Hide right sidebar" }).click();
    await expect(git).toHaveAttribute("data-git-actions-compact", "false");
    await expect(rewindLabel).toBeVisible();
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(git).toHaveAttribute("data-git-actions-compact", "true");
    await expect(rewindLabel).toBeHidden();
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer compacts before clipping title-bar text in ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    const bar = page.locator("[data-reviewer-layout-controls]");
    const git = bar.locator("[data-git-actions-control]");
    const rewind = bar.locator(".workspace-history-rewind-label");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const widths = [800, 1000, 1200, 1440] as const;

    const check = async (
      name: string,
      expected: "both" | "rewind" | "none",
      conflict: boolean,
    ) => {
      await expect(git).toHaveAttribute(
        "data-git-actions-compact",
        String(expected === "both"),
      );
      await expect(rewind).toBeVisible({ visible: expected === "none" });
      await expect(git.locator(".git-actions-label")).toBeVisible({
        visible: conflict || expected !== "both",
      });
      const sizes = await bar.evaluate((element) => {
        const width = (selector: string) =>
          element.querySelector(selector)?.getBoundingClientRect().width ??
          null;
        const text = Array.from(
          element.querySelectorAll(":scope > :not([inert]) .truncate"),
        ).map((node) => ({
          text: node.textContent,
          width: node.getBoundingClientRect().width,
          clipped: node.scrollWidth > node.clientWidth,
        }));
        return {
          title: width("[data-review-stage-title]"),
          status: width("[data-review-stage-status]"),
          text,
        };
      });
      if (expected !== "both")
        expect(sizes.text.every(({ clipped }) => !clipped)).toBe(true);
      console.log(
        "526-b",
        JSON.stringify({ theme, name, compact: expected, ...sizes }),
      );
      await page.mouse.move(4, 4);
      await bar.screenshot({
        path: resolve(
          "../../output/worker-reports/526-b",
          `${theme}-${name}.png`,
        ),
        animations: "disabled",
      });
    };

    for (const [state, expected] of [
      ["ready", ["rewind", "none", "none", "none"]],
      ["conflict", ["both", "both", "both", "rewind"]],
    ] as const) {
      const conflict = state === "conflict";
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/?debug=reviewer-workspace&demo=all&many&git=${state}`);
      if (!conflict)
        await sidebar.getByRole("tab", { name: "Freeform" }).click();
      await expect(
        git.getByRole("button", {
          name: conflict ? "Abort merge" : "Commit",
          exact: true,
        }),
      ).toBeEnabled();
      await bar.getByRole("button", { name: "Hide right sidebar" }).click();
      await expect(sidebar).toBeHidden();
      for (const [index, width] of widths.entries()) {
        await page.setViewportSize({ width, height: 900 });
        await check(
          `folded-freeform-${state}-${width}`,
          expected[index],
          conflict,
        );
      }
    }
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer uses shared Git actions and file marks in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      "/?debug=reviewer-workspace&demo=all&many&git=ready&externalEditors",
    );
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    const titlebar = page.locator("[data-workspace-titlebar]");
    const control = titlebar.locator("[data-git-actions-control]");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const screenshot = (name: string, target: Locator) =>
      target.screenshot({
        path: resolve(gitScreenshots, `${theme}-${name}.png`),
        animations: "disabled",
      });

    const guided = sidebar.getByRole("tab", { name: "Guided" });
    const freeform = sidebar.getByRole("tab", { name: "Freeform" });
    const checkpoint = titlebar.getByRole("button", {
      name: "Save checkpoint",
    });
    const rewind = titlebar.getByRole("button", { name: "Rewind" });
    const conflictViews = page.locator(
      "[data-git-conflict-panel], [aria-label='File conflict versions']",
    );
    await expect(guided).toHaveAttribute("aria-selected", "true");
    await expect(titlebar.getByText("Summary", { exact: true })).toBeVisible();
    await expect(control).toHaveCount(0);
    await expect(checkpoint).toHaveCount(0);
    await expect(rewind).toHaveCount(0);
    await expect(
      titlebar.getByRole("group", { name: "Git conflict files" }),
    ).toHaveCount(0);
    await expect(titlebar.getByLabel("Conflicted file")).toHaveCount(0);
    await expect(conflictViews).toHaveCount(0);
    await expect(
      titlebar.getByRole("button", { name: "Open in Finder" }),
    ).toBeVisible();
    await titlebar.screenshot({
      path: resolve(modeScreenshots, `${theme}-guided.png`),
      animations: "disabled",
    });

    await freeform.click();
    await expect(
      control.getByRole("button", { name: "Commit", exact: true }),
    ).toBeEnabled();
    await expect(checkpoint).toBeVisible();
    await expect(rewind).toBeVisible();
    await page.getByRole("separator", { name: "Resize sidebar" }).press("End");
    const notes = sidebar.locator('[data-sidebar-file-id="notes.md"]');
    await expect(notes.getByText("+3", { exact: true })).toBeVisible();
    await expect(notes.getByText("-1", { exact: true })).toBeVisible();
    await notes.click();
    await expect(
      page.locator('[data-reviewer-workspace="writing"] .cm-gitChangeGutter'),
    ).toBeVisible();
    await expect(
      titlebar.locator(".workspace-history-rewind-label"),
    ).toBeVisible();
    await page.mouse.move(4, 4);
    await titlebar.screenshot({
      path: resolve(modeScreenshots, `${theme}-freeform.png`),
      animations: "disabled",
    });
    await screenshot(
      "freeform-files",
      sidebar.locator('[data-sidebar-section="files"]'),
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await control.getByRole("button", { name: "More git actions" }).click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Git history…" }),
    ).toBeVisible();
    await screenshot("menu", menu);
    await menu.getByRole("menuitem", { name: "Git history…" }).click();
    const history = page.getByRole("dialog", { name: "Git history" });
    await expect(
      history.getByText("Import paper and supporting notes"),
    ).toBeVisible();
    await expect(history.getByRole("combobox", { name: "Branch" })).toHaveText(
      "main",
    );
    await screenshot("history", history);

    await page.evaluate(() =>
      localStorage.setItem(
        "catalex-reviewer-workspace:reviewer-project-fixture",
        "guided",
      ),
    );
    await page.goto(
      "/?debug=reviewer-workspace&demo=all&many&git=conflict&externalEditors",
    );
    await expect(freeform).toHaveAttribute("aria-selected", "true");
    await expect(guided).toBeDisabled();
    await expect(
      control.getByRole("button", { name: "Abort merge" }),
    ).toBeEnabled();
    await expect(
      titlebar.getByRole("group", { name: "Git conflict files" }),
    ).toBeVisible();
    await guided.hover();
    const hint = page.getByRole("tooltip", {
      name: "Finish or abort the merge first",
    });
    await expect(hint).toBeVisible();
    await page.screenshot({
      path: resolve(modeScreenshots, `${theme}-merge.png`),
      clip: { x: 0, y: 0, width: 1440, height: 140 },
      animations: "disabled",
    });

    await page.goto("/?debug=git-actions&workspace");
    const author = page.locator("[data-workspace-titlebar]");
    await expect(
      author.getByRole("button", { name: "Commit", exact: true }),
    ).toBeEnabled();
    await page.locator("html").evaluate((root, appearance) => {
      root.classList.toggle("dark", appearance === "dark");
    }, theme);
    await page.mouse.move(4, 4);
    await screenshot("author-titlebar", author);
  });
}

test("Reviewer shows the shared merge state with conflict marks in Files", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&git=conflict");
  const control = page.locator("[data-git-actions-control]");
  await expect(
    control.getByRole("button", { name: "Abort merge" }),
  ).toBeEnabled();
  await expect(page.getByRole("tab", { name: "Freeform" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const notes = page.locator('[data-sidebar-file-id="notes.md"]');
  await expect(notes).toHaveAttribute("data-git-conflicted", "true");
  await notes.click();
  const writing = page.locator('[data-reviewer-workspace="writing"]');
  await expect(
    writing.locator('[data-git-conflict-panel="true"]'),
  ).toBeVisible();
  await expect(writing.locator(".cm-gitConflictMerge")).toBeVisible();
});

for (const operation of ["merge", "rebase"] as const) {
  test(`Freeform resolves text, add/add, and reviewed PDF conflicts during a ${operation}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const rebasing = operation === "rebase";
    await page.goto(
      `/?debug=reviewer-workspace&demo=all&git=conflict${rebasing ? "&rebase" : ""}`,
    );
    const guided = page.getByRole("tab", { name: "Guided" });
    await expect(guided).toBeDisabled();
    await expect(guided).toHaveAttribute(
      "title",
      `Finish or abort the ${operation} first`,
    );
    const writing = page.locator('[data-reviewer-workspace="writing"]');
    const reading = page.locator('[data-reviewer-workspace="paper"]');
    const pages = reading.getByRole("group", { name: "PDF pages" });
    const navigation = page.getByRole("group", { name: "Git conflict files" });
    const next = navigation.getByRole("button", {
      name: "Next conflicted file",
    });
    const previous = navigation.getByRole("button", {
      name: "Previous conflicted file",
    });
    const textConflict = writing.locator('[data-git-conflict-panel="true"]');
    const wholeFile = writing.getByRole("region", {
      name: "File conflict versions",
    });
    const current = wholeFile.getByRole("region", { name: "Current version" });
    const incoming = wholeFile.getByRole("region", {
      name: "Incoming version",
    });

    await expect(pages).toContainText("1/1");
    await expect(navigation.getByRole("status")).toHaveAttribute(
      "aria-label",
      /3 unresolved Git files/,
    );
    await next.click();
    await expect(textConflict).toBeVisible();
    await textConflict
      .getByRole("button", { name: "Use All Incoming" })
      .click();
    await expect(textConflict).toBeHidden();

    await expect(current).toContainText("Current appendix.md");
    await expect(incoming).toContainText("Incoming appendix.md");
    await current
      .getByRole("button", { name: "Accept current", exact: true })
      .click();

    await expect(
      page.getByLabel("Conflicted file", { exact: true }),
    ).toContainText("paper.pdf");
    await expect(current).toContainText("PDF file");
    await expect(incoming).toContainText("PDF file");
    await expect(pages).toContainText("1/1");
    await expect(previous).toBeDisabled();
    await expect(next).toBeDisabled();
    await incoming
      .getByRole("button", { name: "Accept incoming", exact: true })
      .click();
    await expect(wholeFile).toBeHidden();
    await expect(pages).toContainText("1/8");
    await expect(navigation).toBeHidden();

    const finishAction = page.getByRole("button", {
      name: rebasing ? "Continue rebase" : "Finish merge",
      exact: true,
    });
    await expect(guided).toBeDisabled();
    await finishAction.click();
    if (!rebasing) {
      const finish = page.getByRole("dialog", { name: "Finish merge" });
      await expect(finish).toBeVisible();
      await expect(finish.getByText("3 files included")).toBeVisible();
      await finish.getByTestId("git-commit-submit").click();
      await expect(finish).toBeHidden();
    }
    await expect(finishAction).toBeHidden();
    await expect(guided).toBeEnabled();
  });
}

test("A merge started outside Reviewer switches Guided to Freeform and can be aborted", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace&demo=all&git=external");
  const guided = page.getByRole("tab", { name: "Guided" });
  const freeform = page.getByRole("tab", { name: "Freeform" });
  await expect(guided).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByText("Summary", { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => window.__reviewerRoundHarness!.startGitOperation());
  await expect(freeform).toHaveAttribute("aria-selected", "true");
  await expect(guided).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem(
          "catalex-reviewer-workspace:reviewer-project-fixture",
        ),
      ),
    )
    .toBe("freeform");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Abort merge", exact: true }).click();
  await expect(guided).toBeEnabled();
  await guided.click();
  await expect(guided).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-git-actions-control]")).toHaveCount(0);
});

test("Git refresh alone reloads the reviewed PDF after checkout and reset", async ({
  page,
}, testInfo) => {
  const source = testInfo.outputPath("review-repo");
  const pdf = resolve(source, "paper.pdf");
  const example = (name: string) =>
    fileURLToPath(
      new URL(`../public/examples/${name}/main.pdf`, import.meta.url),
    );
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      source,
      "-c",
      "user.name=Review Test",
      "-c",
      "user.email=review@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]);
  await mkdir(source, { recursive: true });
  git("init", "-b", "main");
  await copyFile(example("paper-standard"), pdf);
  git("add", "paper.pdf");
  git("commit", "-m", "Original paper");
  git("checkout", "-b", "revision");
  await copyFile(example("book-standard"), pdf);
  git("commit", "-am", "Revised paper");
  git("checkout", "main");

  let missing = false;
  await page.route("**/examples/paper-standard/main.pdf", (route) =>
    missing
      ? route.abort()
      : route.fulfill({ path: pdf, contentType: "application/pdf" }),
  );
  await page.goto("/?debug=reviewer-workspace");
  const pages = page.getByRole("group", { name: "PDF pages" });
  const refresh = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event("catalex:git-stats-refresh")),
    );
  await expect(pages).toContainText("1/1");
  git("checkout", "revision");
  await refresh();
  await expect(pages).toContainText("1/8");
  await copyFile(example("paper-standard"), pdf);
  await refresh();
  await expect(pages).toContainText("1/1");
  git("restore", "--source=HEAD", "--staged", "--worktree", "--", "paper.pdf");
  await refresh();
  await expect(pages).toContainText("1/8");

  git("checkout", "-b", "without-paper");
  git("rm", "paper.pdf");
  git("commit", "-m", "Remove paper");
  git("checkout", "revision");
  git("checkout", "without-paper");
  missing = true;
  await refresh();
  await expect(page.getByRole("alert")).toContainText(
    "Could not open paper.pdf",
  );
  await expect(pages).toBeHidden();
});
