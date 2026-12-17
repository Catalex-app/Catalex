import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";
import { openWorkspace } from "./workspace-layout";

test("switches CSV files between raw, split, and editable table views @core", async ({
  page,
}) => {
  await openWorkspace(page, "/?debug=csv-workspace");
  await expect(page.getByTestId("csv-workspace-harness-shell")).toBeVisible();
  const viewModes = page.getByRole("tablist", {
    name: "Workspace view mode",
  });
  await expect(viewModes.getByRole("tab", { name: "Raw" })).toBeVisible();
  await expect(viewModes.getByRole("tab", { name: "Split" })).toBeVisible();
  await expect(viewModes.getByRole("tab", { name: "Table" })).toBeVisible();
  await expect(page.getByTestId("csv-table")).toBeVisible();
  await expect(page.getByTestId("csv-table-size")).toHaveText(
    "4 rows · 4 columns",
  );

  const locationCell = page.getByRole("textbox", {
    name: "Row 2, column C",
  });
  await expect(locationCell).toHaveValue("London");
  await locationCell.fill("Oxford");

  await viewModes.getByRole("tab", { name: "Raw" }).click();
  await expect(page.getByTestId("csv-table")).not.toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("Oxford");

  await viewModes.getByRole("tab", { name: "Table" }).click();
  await expect(locationCell).toHaveValue("Oxford");

  await page.getByRole("button", { name: "Add CSV row" }).click();
  await expect(page.getByTestId("csv-table-size")).toHaveText(
    "5 rows · 4 columns",
  );

  await page.getByRole("button", { name: "Add CSV column" }).click();
  await expect(page.getByTestId("csv-table-size")).toHaveText(
    "5 rows · 5 columns",
  );

  await saveEvidence(page, {
    path: "test-results/csv-workspace-table.png",
    fullPage: true,
  });
});
