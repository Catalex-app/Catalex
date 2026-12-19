import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

test("automatic history management shows usage, limits, and clearing", async ({
  page,
}) => {
  await page.goto("/?debug=history-management", {
    waitUntil: "domcontentloaded",
  });

  await expect(
    page.getByTestId("history-management-harness-shell"),
  ).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(page.getByText("Submission")).toBeVisible();
  await page.getByRole("button", { name: "Manage automatic history" }).click();

  const dialog = page.getByRole("dialog", { name: "Manage automatic history" });
  await expect(dialog).toContainText("42.0 MB of 250.0 MB");
  await expect(dialog).toContainText("14 snapshots");
  await expect(dialog.getByText("Files over 12.0 MB")).toBeVisible();
  await expect(dialog.getByText("0 files", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "0 files" })).toHaveCount(0);
  await expect(dialog).toContainText(
    "Recent and labeled snapshots may exceed this limit",
  );

  await saveEvidence(page, {
    path: "test-results/automatic-history-management.png",
    fullPage: true,
  });

  await page
    .getByRole("combobox", { name: "Automatic history storage limit" })
    .click();
  await page.getByRole("option", { name: "500 MB" }).click();
  await expect(dialog).toContainText("42.0 MB of 500.0 MB");

  await dialog.getByRole("button", { name: "Clear history" }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Clear history?",
    exact: true,
  });
  await expect(confirmation).toContainText("including labeled versions");
  await expect(confirmation.getByText("Storage used")).toHaveCount(0);
  await confirmation
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(dialog).toContainText("42.0 MB of 500.0 MB");
  await dialog
    .getByRole("button", { name: "Clear history", exact: true })
    .click();

  await saveEvidence(page, {
    path: "test-results/automatic-history-clear-confirmation.png",
    fullPage: true,
  });
  await confirmation.getByRole("button", { name: "Clear history" }).click();

  await expect(confirmation).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Manage automatic history" }).click();
  await expect(dialog).toContainText("12.0 KB of 500.0 MB");
  await expect(dialog).toContainText("1 snapshot");
  await expect(page.getByText("Submission")).toHaveCount(0);
});

test("automatic history cleanup failures remain inside the management dialog", async ({
  page,
}) => {
  await page.goto("/?debug=history-management&clearFailure", {
    waitUntil: "domcontentloaded",
  });

  await page.getByRole("button", { name: "Manage automatic history" }).click();
  const dialog = page.getByRole("dialog", { name: "Manage automatic history" });
  await dialog.getByRole("button", { name: "Clear history" }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Clear history?",
    exact: true,
  });
  await confirmation.getByRole("button", { name: "Clear history" }).click();

  await expect(confirmation.getByRole("alert")).toContainText(
    "Automatic history is currently in use",
  );
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toContainText("42.0 MB of 250.0 MB");
  await expect(page.getByText("Submission")).toBeVisible();
});

test("the history panel keeps intermediate versions visible after a restore", async ({
  page,
}) => {
  await page.goto("/?debug=history-management");
  await expect(page.getByText("Submission")).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await page.evaluate(async () => {
    const path = "/src/renderer/stores/history-store.ts";
    const { useHistoryStore } = await import(path);
    const base = {
      timestamp: Math.floor(Date.now() / 1000),
      labels: [],
      changed_files: ["main.tex"],
    };
    useHistoryStore.setState({
      snapshots: [
        { ...base, id: "dddddddd", message: "[restore] Restored to aaaaaaaa" },
        {
          ...base,
          id: "cccccccc",
          message: "[before-restore] Before restoring history",
        },
        {
          ...base,
          id: "bbbbbbbb",
          message: "[manual] Later work",
          labels: ["Later work"],
        },
        { ...base, id: "aaaaaaaa", message: "[init] Project opened" },
      ],
    });
  });
  await expect(page.getByText("Before restore", { exact: true })).toBeVisible();
  await expect(page.getByText("Later work", { exact: true })).toBeVisible();
  await expect(page.getByText("Initial", { exact: true })).toBeVisible();
  await saveEvidence(page, test.info().outputPath("restored-history.png"));
});

for (const style of ["modern", "classic"]) {
  for (const theme of ["light", "dark"]) {
    test(`outside History storage disclosure in ${style} ${theme}`, async ({
      page,
    }) => {
      await page.goto(
        `/?debug=history-management&outside&style=${style}&theme=${theme}`,
      );
      await expect(page.locator("#loading-screen")).toHaveCount(0);
      await page
        .getByRole("button", { name: "Manage automatic history" })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Manage automatic history",
      });
      await expect(dialog.getByText("Files over 12.0 MB")).toBeVisible();
      await expect(
        dialog.getByText("Not saved in automatic history."),
      ).toBeVisible();
      const disclosure = dialog.getByRole("button", {
        name: "2 files · 61.0 MB",
        exact: true,
      });
      await expect(disclosure).toHaveAttribute(
        "aria-controls",
        "history-excluded-files",
      );
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      const list = dialog.locator("#history-excluded-files");
      await expect(list).toBeHidden();
      await saveEvidence(dialog, {
        path: `test-results/storage-${style}-${theme}-collapsed.png`,
        animations: "disabled",
      });
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await expect(list.getByText("data/results.csv")).toBeVisible();
      await expect(list.getByText("19.0 MB")).toBeVisible();
      await saveEvidence(dialog, {
        path: `test-results/storage-${style}-${theme}-expanded.png`,
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page
        .getByRole("button", { name: "Manage automatic history" })
        .click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(list).toBeHidden();
    });
  }
}
