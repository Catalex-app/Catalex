import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

for (const kind of ["markdown", "pdf"] as const) {
  for (const mode of ["workspace", "drawer"] as const) {
    test(`Author ${mode} ${kind} preview keeps review actions without change navigation`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 960 });
      if (kind === "pdf") {
        // This test checks preview/review controls, not the optional local
        // compiler service. A background compile must not replace the fixture
        // with a connection error when that service isn't running.
        const bytes = await readFile(
          new URL("../public/examples/blank/main.pdf", import.meta.url),
        );
        await page.route("http://127.0.0.1:4175/compile", (route) =>
          route.fulfill({ json: { result: [...bytes] } }),
        );
      }
      await page.goto(
        `/?debug=agent-file-review&${kind === "pdf" ? "compileCase" : "textReview"}`,
      );
      await expect(page.locator("[data-proposed-changes-panel]")).toBeVisible();
      // Allow the initial workspace mode restoration to finish before interacting.
      await page.waitForTimeout(800);
      await page.getByRole("tab", { name: "Duet", exact: true }).click();
      if (mode === "workspace") {
        await page
          .getByRole("button", { name: "Toggle drawer", exact: true })
          .locator("..")
          .hover();
        await page.getByRole("button", { name: "Full", exact: true }).click();
      }
      await expect(
        page.getByRole("tab", { name: "Duet", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await page.waitForTimeout(800);
      const tabs = page.getByRole("tablist", {
        name:
          mode === "workspace"
            ? "Chat workspace content"
            : "Workspace view mode",
      });
      if (mode === "workspace")
        await expect(
          tabs.getByRole("tab", { name: "Editor", exact: true }),
        ).toHaveAttribute("aria-selected", "true");
      const previewTab = tabs.getByRole("tab", {
        name: kind === "pdf" ? "PDF" : "Preview",
        exact: true,
      });
      await previewTab.click();
      await expect(previewTab).toHaveAttribute("aria-selected", "true");
      await page.waitForTimeout(800);
      // Waiting also catches the old effect forcing the selection back to Editor.
      await expect(previewTab).toHaveAttribute("aria-selected", "true");
      const preview = page.locator('[data-workspace-column="preview"]');
      const bar = preview.locator("[data-proposed-changes-panel]");
      await expect(bar).toBeVisible();
      await expect(page.locator("[data-proposed-changes-panel]")).toHaveCount(
        1,
      );
      await expect(bar).toContainText(/\d+ changes?/);
      await expect(
        bar.getByRole("button", { name: "Next change" }),
      ).toHaveCount(0);
      await expect(
        bar.getByRole("button", { name: "Previous change" }),
      ).toHaveCount(0);
      if (kind === "pdf")
        await expect(preview.locator("canvas").first()).toBeVisible();
      else await expect(preview.getByTestId("markdown-preview")).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("preview-review.png"),
      });
      // Move the same toolbar back when the editor becomes visible.
      await tabs
        .getByRole("tab", {
          name: mode === "workspace" ? "Editor" : "Split",
          exact: true,
        })
        .click();
      await expect(
        preview.locator("[data-proposed-changes-panel]"),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Next change" }),
      ).toBeVisible();
      await previewTab.click();
      await expect(bar).toBeVisible();
      await bar
        .getByRole("button", {
          name: mode === "workspace" ? "Accept All" : "Reject All",
          exact: false,
        })
        .click();
      await expect
        .poll(() =>
          page.evaluate(
            async (filePath) => {
              const path = "/src/renderer/stores/proposed-changes-store.ts";
              const { useProposedChangesStore } = await import(path);
              return useProposedChangesStore
                .getState()
                .changes.some(
                  (change: { filePath: string }) =>
                    change.filePath === filePath,
                );
            },
            kind === "pdf" ? "main.tex" : "manuscript.md",
          ),
        )
        .toBe(false);
    });
  }
}

for (const mode of ["Guided", "Freeform"] as const) {
  test(`Reviewer ${mode} opens Markdown, LaTeX and CSV as plain text`, async ({
    page,
  }) => {
    const latex =
      "\\documentclass{article}\n\\begin{document}\nPlain LaTeX.\n\\end{document}";
    const csv = "label,value\nexample,2";
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/?debug=reviewer-workspace&demo=all");
    await page.getByTestId("reviewer-project").waitFor();
    await page.evaluate(
      async ({ latex, csv }) => {
        const documentPath = "/src/renderer/stores/document-store.ts";
        const bridgePath = "/src/renderer/lib/desktop/bridge.ts";
        const { useDocumentStore } = await import(documentPath);
        const { browserHarness } = await import(bridgePath);
        const harness = browserHarness();
        const invoke = harness.invoke;
        const testWindow = window as Window & { reviewerCompileCalls: number };
        testWindow.reviewerCompileCalls = 0;
        harness.invoke = (command: string, args: unknown, options: unknown) => {
          if (command === "compile_latex") {
            testWindow.reviewerCompileCalls++;
            throw new Error("Unexpected Reviewer compilation");
          }
          return invoke(command, args, options);
        };
        const { projectRoot, files } = useDocumentStore.getState();
        useDocumentStore.setState({
          files: [
            ...files,
            ...[
              { name: "main.tex", type: "tex", content: latex },
              { name: "results.csv", type: "csv", content: csv },
            ].map((file) => ({
              ...file,
              id: file.name,
              relativePath: file.name,
              absolutePath: `${projectRoot}/${file.name}`,
              isDirty: false,
            })),
          ],
          compileErrorCache: new Map([["main.tex", "Old compile error"]]),
        });
      },
      { latex, csv },
    );
    if (mode === "Freeform")
      await page.getByRole("tab", { name: mode, exact: true }).click();

    const files = page.locator('[data-sidebar-section="files"]');
    const source = page.locator('[data-workspace-column="editor"]');
    const editor = source.locator(".cm-content");
    const paper = page.getByTestId("pdf-scroll-container");
    for (const [file, rawText] of [
      ["notes.md", "# Supporting notes"],
      ["main.tex", "\\documentclass{article}"],
      ["results.csv", "label,value"],
    ]) {
      await files.getByRole("button", { name: file, exact: true }).click();
      await expect(editor).toBeVisible();
      await expect(editor).toContainText(rawText);
      await expect(editor).toHaveAttribute(
        "contenteditable",
        mode === "Freeform" ? "true" : "false",
      );
      await expect(page.getByTestId("markdown-preview")).toHaveCount(0);
      await expect(page.getByTestId("csv-table")).toHaveCount(0);
      await expect(source.getByTestId("pdf-scroll-container")).toHaveCount(0);
      await expect(source.getByTestId("latex-editor-toolbar")).toHaveCount(0);
      await expect(source.getByTestId("markdown-editor-toolbar")).toHaveCount(
        0,
      );
      await expect(
        page.locator("[data-reviewer-layout-controls]").getByRole("tablist"),
      ).toHaveCount(0);
      await expect(
        source.getByRole("button", { name: /show problems/i }),
      ).toHaveCount(0);
      if (file === "main.tex") {
        await editor.press("ControlOrMeta+Enter");
        expect(
          await page.evaluate(async () => {
            const compilePath = "/src/renderer/lib/workspace-compile.ts";
            const { compileWorkspace } = await import(compilePath);
            await compileWorkspace({ force: true });
            return (window as Window & { reviewerCompileCalls: number })
              .reviewerCompileCalls;
          }),
        ).toBe(0);
      }
      const capture =
        (mode === "Guided" && file === "notes.md") ||
        (mode === "Freeform" && file === "main.tex");
      if (capture) {
        await expect(
          page.locator("[data-workspace-layout-animating]"),
        ).toHaveAttribute("data-workspace-layout-animating", "false");
        await page.mouse.move(5, 5);
        await page.screenshot({
          path: fileURLToPath(
            new URL(
              `../../../output/worker-reports/499/${mode.toLowerCase()}-${file}.png`,
              import.meta.url,
            ),
          ),
          animations: "disabled",
        });
      }
    }
    await files.getByRole("button", { name: "paper.pdf", exact: true }).click();
    await expect(paper.locator("canvas").first()).toBeVisible();
    await expect(paper.locator('[contenteditable="true"]')).toHaveCount(0);
    if (mode === "Freeform") await expect(editor).toContainText("label,value");
    else await expect(editor).toHaveCount(0);
  });
}
