import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

for (const kind of ["file", "folder"] as const) {
  test(
    `${kind} Trash requires confirmation and resets after dismissal`,
    { tag: kind === "folder" ? ["@core"] : [] },
    async ({ page }) => {
      await page.goto("/?debug=sidebar-animation&trash-confirmation");
      await expect(
        page.locator('[data-sidebar-file-id="main.tex"]'),
      ).toBeVisible();
      const target =
        kind === "file"
          ? page.locator('[data-sidebar-file-id="main.tex"]')
          : page.getByRole("button", { name: "chapters", exact: true });
      const requests = () =>
        page.evaluate(() => window.__sidebarTrashRequests ?? []);
      await target.click({ button: "right" });
      await saveEvidence(page, {
        animations: "disabled",
        path: `test-results/trash-initial-${kind}.png`,
      });
      await page
        .getByRole("menuitem", { name: "Move to Trash", exact: true })
        .click();
      await expect(
        page.getByRole("menuitem", {
          name: "Confirm",
          exact: true,
        }),
      ).toBeVisible();
      expect(await requests()).toEqual([]);
      await page.keyboard.press("Escape");
      if (kind === "file") {
        await page.emulateMedia({
          reducedMotion: "reduce",
          colorScheme: "dark",
        });
        await page.evaluate(() =>
          document.documentElement.classList.add("dark"),
        );
      }
      await target.click({ button: "right" });
      const action = page.getByRole("menuitem", {
        name: "Move to Trash",
        exact: true,
      });
      await expect(action).toBeVisible();
      const width = await action.evaluate(
        (el) => (el as HTMLElement).offsetWidth,
      );
      await expect(
        page.getByRole("menuitem", {
          name: "Confirm",
          exact: true,
        }),
      ).toHaveCount(0);
      await page
        .getByRole("menuitem", { name: "Move to Trash", exact: true })
        .click();
      await saveEvidence(page, {
        animations: "disabled",
        path: `test-results/trash-confirmation-${kind}.png`,
      });
      const confirm = page.getByRole("menuitem", {
        name: "Confirm",
        exact: true,
      });
      await expect(confirm).toBeVisible();
      expect(
        await confirm.evaluate((el) => (el as HTMLElement).offsetWidth),
      ).toBe(width);
      if (kind === "file")
        await expect(confirm.locator(".trash-menu-confirmation")).toHaveCSS(
          "transition-duration",
          "0s",
        );
      await confirm.click();
      await expect
        .poll(requests)
        .toEqual([kind === "file" ? "file:main.tex" : "folder:chapters"]);
      await expect(page.getByRole("menu")).toHaveCount(0);
    },
  );
}
