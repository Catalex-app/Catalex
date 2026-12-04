import { expect, test, type Page } from "@playwright/test";

const shots = "../../output/playwright/review-files";

async function open(page: Page, query = "") {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/?debug=reviewer-workspace${query}`);
  await page.locator("#loading-screen").waitFor({ state: "detached" });
}

function dialogOf(page: Page) {
  return page.getByRole("dialog", { name: "Files to Review" });
}

/** The files under review in order: the main paper, then the others. */
function reviewFiles(page: Page) {
  return dialogOf(page)
    .locator("[data-review-file]")
    .evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-review-file")),
    );
}

/** The file carrying the Main tag. */
function mainFile(page: Page) {
  return dialogOf(page)
    .locator("[data-review-file]")
    .filter({ hasText: "Main" })
    .evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-review-file")),
    );
}

async function add(page: Page, file: string) {
  await dialogOf(page).getByRole("combobox", { name: "Add file" }).click();
  await page.getByRole("option", { name: file }).click();
}

test("a new review adds and orders its files in one popup", async ({
  page,
}) => {
  await open(page, "&choose");
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  const save = dialog.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await page.screenshot({ path: `${shots}/first-open.png` });

  // Files join at the end in the order they are added; nothing else moves.
  await add(page, "supplement.pdf");
  await add(page, "paper.pdf");
  await page.screenshot({ path: `${shots}/adding.png` });

  // The hovered chevron must leave the keyboard outline visible behind it.
  await dialog.getByRole("button", { name: "Remove paper.pdf" }).focus();
  await page.keyboard.press("Tab");
  const chevron = dialog.getByRole("button", { name: "Show Add file" });
  await chevron.hover();
  const { x, width } = (await chevron.boundingBox())!;
  const picker = dialog.getByRole("combobox", { name: "Add file" });
  expect(
    await picker.evaluate(
      (input, centerX) => {
        const { top, bottom } = input.getBoundingClientRect();
        const style = getComputedStyle(input);
        const inset =
          -parseFloat(style.outlineOffset) - parseFloat(style.outlineWidth) / 2;
        return (
          style.outlineStyle === "solid" &&
          [top + inset, bottom - inset].every(
            (y) => document.elementFromPoint(centerX, y) === input,
          )
        );
      },
      x + width / 2,
    ),
  ).toBe(true);

  await add(page, "proofs.pdf");
  expect(await reviewFiles(page)).toEqual([
    "supplement.pdf",
    "paper.pdf",
    "proofs.pdf",
  ]);
  // Every PDF is under review, so there is nothing left to add.
  await expect(dialog.getByRole("combobox", { name: "Add file" })).toHaveCount(
    0,
  );

  // The keyboard moves a file one place; the first is the main paper.
  await dialog
    .getByRole("button", { name: "Move paper.pdf", exact: true })
    .focus();
  await page.keyboard.press("ArrowUp");
  expect(await reviewFiles(page)).toEqual([
    "paper.pdf",
    "supplement.pdf",
    "proofs.pdf",
  ]);
  expect(await mainFile(page)).toEqual(["paper.pdf"]);
  const expectOrderNumbers = async () => {
    const cards = dialog.getByRole("listitem");
    for (const [index, card] of (await cards.all()).entries()) {
      await expect(
        card.getByText(String(index + 1), { exact: true }),
      ).toBeVisible();
    }
  };
  await expectOrderNumbers();

  // Dragging reorders as well, including onto the main paper's row.
  const drag = async (file: string, onto: string) => {
    const handle = dialog.getByRole("button", {
      name: `Move ${file}`,
      exact: true,
    });
    const from = (await handle.boundingBox())!;
    const to = (await dialog
      .getByRole("button", { name: `Move ${onto}`, exact: true })
      .boundingBox())!;
    const position = (await reviewFiles(page)).indexOf(onto) + 1;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2 - 4, {
      steps: 8,
    });
    await expect(
      handle.locator("..").getByText(String(position), { exact: true }),
    ).toBeVisible();
    await page.mouse.up();
    // The drag sensor ignores a click in the instant after a drop.
    await page.waitForTimeout(150);
  };
  await drag("proofs.pdf", "supplement.pdf");
  expect(await reviewFiles(page)).toEqual([
    "paper.pdf",
    "proofs.pdf",
    "supplement.pdf",
  ]);
  await expectOrderNumbers();
  await drag("supplement.pdf", "paper.pdf");
  expect(await mainFile(page)).toEqual(["supplement.pdf"]);
  await drag("paper.pdf", "supplement.pdf");
  expect(await reviewFiles(page)).toEqual([
    "paper.pdf",
    "supplement.pdf",
    "proofs.pdf",
  ]);

  // Removing takes a file out of the review and offers it again.
  await dialog.getByRole("button", { name: "Remove supplement.pdf" }).click();
  expect(await reviewFiles(page)).toEqual(["paper.pdf", "proofs.pdf"]);
  await expect(
    dialog.getByRole("combobox", { name: "Add file" }),
  ).toBeVisible();
  await page.screenshot({ path: `${shots}/chosen.png` });
  await save.click();
  await expect(dialog).toBeHidden();

  // Guided lists only the files under review, above the configure row.
  const switcher = page.getByRole("combobox", { name: "Viewed file" });
  await expect(switcher).toContainText("paper.pdf");
  await switcher.click();
  const options = page.getByRole("option");
  await expect(options).toHaveText([
    "paper.pdfMain",
    "proofs.pdf2",
    "Configure files",
  ]);
  await expect(page.getByRole("listbox")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: `${shots}/guided-list.png` });
  await options.filter({ hasText: "proofs.pdf" }).click();
  await expect(switcher).toContainText("proofs.pdf");

  // The configure row reopens the popup with the saved order.
  await switcher.click();
  await page.getByRole("option", { name: "Configure files" }).click();
  await expect(dialog).toBeVisible();
  expect(await reviewFiles(page)).toEqual(["paper.pdf", "proofs.pdf"]);

  // Removing the viewed file returns to the main paper.
  await dialog.getByRole("button", { name: "Remove proofs.pdf" }).click();
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(switcher).toContainText("paper.pdf");
});

test("closing the first popup leaves a way back to it", async ({ page }) => {
  await open(page, "&choose");
  const dialog = page.getByRole("dialog", { name: "Files to Review" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.screenshot({ path: `${shots}/no-files.png` });
  await page.getByRole("button", { name: "Choose files" }).click();
  await expect(dialog).toBeVisible();
});

test("opening supporting material from Freeform Files opens the editor", async ({
  page,
}) => {
  await open(page);
  const freeform = page.getByRole("tab", { name: "Freeform", exact: true });
  await freeform.click();
  await expect(freeform).toBeEnabled();
  const paper = page.getByRole("tab", { name: "Paper", exact: true });
  await paper.click();
  await expect(paper).toHaveAttribute("aria-selected", "true");
  await page
    .locator('[data-sidebar-section="files"]')
    .getByRole("button", { name: "notes.md", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Freeform", selected: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Split", selected: true }),
  ).toBeVisible();
  const read = page.getByRole("combobox", { name: "Viewed file" });
  await expect(read).toContainText("paper.pdf");
  await expect(page.getByRole("combobox", { name: "Writing file" })).toHaveText(
    "notes.md",
  );
  await expect(
    page.locator('[data-reviewer-workspace="writing"] .cm-content'),
  ).toHaveAttribute("contenteditable", "true");
});

test("a long file name is cut short instead of widening the popup", async ({
  page,
}) => {
  await open(page, "&choose");
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const name =
    "supplementary/extra_ablations_router_sparsity_sweep_and_seed_variance_camera_ready_v3.pdf";
  await page.evaluate(async (name) => {
    const { useDocumentStore } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    const state = useDocumentStore.getState();
    useDocumentStore.setState({
      files: [
        ...state.files,
        { ...state.files[0], id: name, name, relativePath: name },
      ],
    });
  }, name);
  await page.getByRole("button", { name: "Choose files" }).click();
  // Typing narrows the files that can be added, by name or folder.
  const picker = dialog.getByRole("combobox", { name: "Add file" });
  await picker.fill("ablations supp");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.screenshot({ path: `${shots}/search.png` });
  await page.getByRole("option").click();
  await expect(picker).toHaveValue("");
  const row = dialog.locator(`[data-review-file="${name}"]`);
  await expect(row).toBeVisible();
  const box = (await dialog.boundingBox())!;
  const rowBox = (await row.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(420);
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(box.x + box.width);
  // Let the file list close before the picture.
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/long-name.png` });
});

test("the Guided file list has a width limit and keeps Configure files in view", async ({
  page,
}) => {
  // Many long-named files under review, in a short window.
  await open(page, "&many");
  await page.setViewportSize({ width: 1280, height: 480 });
  const switcher = page.getByRole("combobox", { name: "Viewed file" });
  await switcher.click();
  const list = page.getByRole("listbox");
  const configure = page.getByRole("option", { name: "Configure files" });
  await expect(configure).toBeVisible();
  const box = (await list.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(360);
  expect(box.y + box.height).toBeLessThanOrEqual(480);
  // The files scroll; the configure row stays at the bottom of the list.
  const last = page.getByRole("option").nth(-2);
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(configure).toBeInViewport();
  const row = (await configure.boundingBox())!;
  expect(row.y + row.height).toBeLessThanOrEqual(box.y + box.height);
  await page.screenshot({ path: `${shots}/guided-list-long.png` });
});
