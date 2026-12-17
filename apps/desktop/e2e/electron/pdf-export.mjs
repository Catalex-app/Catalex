import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Document } from "mupdf";
import {
  expect,
  dialogs,
  examplePdf,
  invoke,
  openProject,
  runPackaged,
} from "./packaged-harness.mjs";

await runPackaged("pdf-export", async ({ root, launch, bundle }) => {
  const project = path.join(root, "Reference library");
  const pdf = path.join(project, "paper.pdf");
  const markdown = path.join(project, "notes.md");
  const save = path.join(root, "export.pdf");
  const bytes = await fs.readFile(examplePdf);
  await fs.mkdir(project);
  await fs.writeFile(pdf, bytes);
  await fs.writeFile(markdown, "# Research notes\n\nPackaged export marker.\n");
  const session = await launch();
  const { app, page } = session;
  assert.equal(
    await app.evaluate(() => process.resourcesPath),
    bundle.resources,
  );
  await openProject(session, project);
  const source = await invoke(page, "desktop:pdf:open", { path: pdf });
  assert.equal(source.kind, "file");
  assert.equal(source.byteLength, bytes.length);
  assert.equal(
    source.fingerprint,
    createHash("sha1").update(bytes).digest("hex"),
  );
  await invoke(page, "desktop:pdf:release", { id: source.id });
  await page.locator('[data-sidebar-file-id="paper.pdf"]').click();
  const canvas = page.locator("canvas[data-pdf-rendered-scale]").first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(
      () =>
        canvas.evaluate((canvas) => {
          const { width, height } = canvas;
          const { data } = canvas
            .getContext("2d")
            .getImageData(0, 0, width, height);
          for (let i = 0; i < data.length; i += 4) {
            if (
              data[i + 3] &&
              data[i] < 180 &&
              data[i + 1] < 180 &&
              data[i + 2] < 180
            )
              return true;
          }
          return false;
        }),
      { message: "The packaged PDF canvas contains visible ink" },
    )
    .toBe(true);
  await expect(page.locator(".mupdf-text-layer").first()).toContainText(
    "Your abstract here.",
  );
  assert.ok(
    page
      .workers()
      .some((worker) =>
        /^catalex:\/\/app\/assets\/mupdf-worker-.*\.js$/.test(worker.url()),
      ),
    "The packaged MuPDF worker rendered this paper",
  );

  await page.locator('[data-sidebar-file-id="notes.md"]').click();
  const preview = page.frameLocator('iframe[title="notes.md preview"]');
  await expect(preview.locator("#write")).toContainText(
    "Packaged export marker.",
  );
  await dialogs(app, { save });
  // Route through the installed File menu and the real export_markdown_pdf_native
  // handler. A bitmap-only fallback cannot satisfy the text assertion.
  await expect
    .poll(() =>
      app.evaluate(
        ({ Menu }) =>
          Menu.getApplicationMenu()?.getMenuItemById("export-pdf")?.enabled,
      ),
    )
    .toBe(true);
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu().getMenuItemById("export-pdf").click(),
  );
  await expect
    .poll(
      () =>
        fs.stat(save).then(
          (stat) => stat.size,
          () => 0,
        ),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(1000);
  const output = Document.openDocument(
    await fs.readFile(save),
    "application/pdf",
  );
  try {
    assert.equal(output.countPages(), 1);
    const first = output.loadPage(0);
    const text = first.toStructuredText();
    try {
      assert.match(text.asText(), /Packaged export marker/);
    } finally {
      text.destroy();
      first.destroy();
    }
  } finally {
    output.destroy();
  }

  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  const review = path.join(root, "Paper for review");
  await fs.mkdir(review);
  await fs.writeFile(path.join(review, "paper.pdf"), bytes);
  await openProject(session, review, "reviewer");
  await page.getByRole("button", { name: "Start Review", exact: true }).click();
  const {
    project: {
      review: { id },
    },
  } = await invoke(page, "desktop:reviewer:context");
  const [filename] = await invoke(page, "reviewer_rounds", {
    projectRoot: review,
    expectedReviewId: id,
    action: { type: "export", id, trace: true },
  });
  const expectedTitle = path.basename(filename, ".md");
  assert.match(expectedTitle, /^trace-/);
  await page
    .getByRole("textbox", { name: "Review point" })
    .fill("Ready to print.");
  await page
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: "Trace", exact: true })
    .click();
  const print = page.getByRole("button", { name: "Print Trace" });
  await expect(print).toBeEnabled();
  const win = await app.browserWindow(page);
  const titles = () =>
    win.evaluate((win) => [win.getTitle(), win.webContents.getTitle()]);
  const before = await titles();
  // Stub only the OS print dialog. print_review_output_native still has to
  // synchronize the native and Chromium titles, then restore both.
  await win.evaluate((win) => {
    win.printCalls = [];
    win.webContents.print = (options, callback) => {
      win.printCalls.push([
        win.getTitle(),
        win.webContents.getTitle(),
        options.printBackground,
      ]);
      callback(true, "");
    };
  });
  await print.click();
  await expect
    .poll(() => win.evaluate((win) => win.printCalls))
    .toEqual([[expectedTitle, expectedTitle, true]]);
  await expect.poll(titles).toEqual(before);
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-review-output-print",
  );
});
