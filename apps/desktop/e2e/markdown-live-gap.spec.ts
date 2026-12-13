import { expect, test } from "@playwright/test";

const markdown = `Field notes from the river survey.

## Water quality

> Samples were collected at dawn.

- Record the temperature
- Compare both sites

| Site | Temperature |
| --- | --- |
| North | 18 °C |

~~~js
const mean = (a + b) / 2;
~~~

$$
x = (a + b) / 2
$$`;

test("Live keeps the same text gap with and without diagnostics and Git bars", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const gaps: number[] = [];
  const editor = page.getByTestId("markdown-live-editor");
  for (const reviewer of [false, true]) {
    for (const git of [false, true]) {
      const harness = reviewer
        ? "reviewer-workspace&demo=all"
        : "markdown-workspace";
      await page.goto(`/?debug=${harness}${git ? "&gitHead=untracked" : ""}`);
      if (reviewer) {
        await page.getByRole("tab", { name: "Artisan", exact: true }).click();
        await page.locator('[data-sidebar-file-id="notes.md"]').click();
      }
      const live = page.getByRole("button", { name: "Live", exact: true });
      await expect(live).toBeVisible();
      await page.evaluate(async (text) => {
        const path = "/src/renderer/stores/document-store.ts";
        const { useDocumentStore } = await import(path);
        const store = useDocumentStore.getState();
        store.updateFileContent(store.activeFileId, text);
      }, markdown);
      await live.click();
      const line = editor.getByText("Field notes from the river survey.", {
        exact: true,
      });
      await expect(line).toBeVisible();
      await expect(editor.locator(".cm-gutter-lint")).toHaveCount(
        reviewer ? 0 : 1,
      );
      await expect(editor.locator(".cm-gitChangeGutter")).toHaveCount(
        git ? 1 : 0,
      );
      if (git)
        await expect(editor.locator(".cm-gitLineAdd").first()).toBeVisible();
      const gap = await line.evaluate((line) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        return (
          range.getBoundingClientRect().left -
          line.closest(".cm-editor")!.getBoundingClientRect().left
        );
      });
      expect(Math.abs(gap - 28)).toBeLessThanOrEqual(0.5);
      gaps.push(gap);
    }
  }
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(0.5);
});
