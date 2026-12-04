import { expect, type Locator, test } from "@playwright/test";
import { resolve } from "node:path";
const sidebarScreenshots = resolve("../../output/worker-reports/491");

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
