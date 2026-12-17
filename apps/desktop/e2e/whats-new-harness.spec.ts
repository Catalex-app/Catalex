import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

const entry = readFileSync("../../CHANGELOG.md", "utf8")
  .split("## [0.5.0]")[1]
  .split("\n## [")[0]
  .trim();
const action = "What's new";
const command = "desktop:updater:notes";
const calls = (page: Page) =>
  page.evaluate(
    (c) => window.__updaterHarness?.calls.filter((value) => value === c).length,
    command,
  );
const seen = (page: Page) =>
  page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("catalex-settings") ?? "{}").state
        ?.lastSeenVersion,
  );

async function visit(page: Page, scenario: string, theme = "light") {
  await page.addInitScript(
    ({ scenario, theme, entry }) => {
      localStorage.setItem("theme", theme);
      if (scenario !== "fresh" && !localStorage.getItem("catalex-settings")) {
        localStorage.setItem(
          "catalex-settings",
          JSON.stringify({ version: 27, state: { lastSeenVersion: "0.4.0" } }),
        );
      }
      if (scenario !== "missing") sessionStorage.setItem("releaseBody", entry);
    },
    { scenario, theme, entry },
  );
  await page.goto(`/?debug=updater&scenario=current&notes=${scenario}`);
}

for (const theme of ["light", "dark"]) {
  test(`installed release toast and dialog in ${theme}`, async ({ page }) => {
    await visit(page, "found", theme);
    await expect(page.getByText("Catalex updated to 0.5.0")).toHaveCount(1);
    await saveEvidence(page, {
      path: `../../output/whats-new-toast-${theme}.png`,
      animations: "disabled",
    });
    await page.getByRole("button", { name: action }).click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "What's new", exact: true }),
    ).toBeVisible();
    await expect(dialog).toContainText("0.5.0");
    await expect(dialog.getByRole("heading", { name: "TL;DR" })).toBeVisible();
    await expect(dialog.locator("li strong").first()).toHaveText("Reviewer");
    expect(await calls(page)).toBe(1);
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await page.mouse.move(0, 0);
    await saveEvidence(page, {
      path: `../../output/whats-new-${theme}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("link", { name: /Sustaining Peer Review/ }).click();
    await dialog.getByText("All releases").click();
    expect(
      await page.evaluate(() => window.__updaterHarness!.openedUrls),
    ).toEqual([
      "https://openreview.net/forum?id=6gp5uCR2S5",
      "https://github.com/Catalex-app/Catalex/releases",
    ]);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(
      page.getByText("Projects", { exact: true }).first(),
    ).toBeVisible();
    expect(await seen(page)).toBe("0.5.0");
    expect(await calls(page)).toBe(0);
    await expect(page.getByText("Catalex updated to 0.5.0")).toHaveCount(0);
  });
}

for (const scenario of ["fresh", "missing", "error"]) {
  test(`silent launch for ${scenario}`, async ({ page }) => {
    await visit(page, scenario);
    await expect
      .poll(() => seen(page))
      .toBe(scenario === "error" ? "0.4.0" : "0.5.0");
    await expect.poll(() => calls(page)).toBe(scenario === "fresh" ? 0 : 1);
    await expect(page.getByText("Catalex updated to 0.5.0")).toHaveCount(0);
  });
}

test("remote notes render as plain Markdown and close on Escape and outside click", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-settings",
      JSON.stringify({ version: 27, state: { lastSeenVersion: "0.4.0" } }),
    );
    sessionStorage.setItem(
      "releaseBody",
      `### Safe

<script>document.title="injected"</script>

<iframe src="https://example.org"></iframe>

<b>markup</b>

![image](https://example.org/img) [file](file:///tmp) [email](mailto:test@example.org) [local](/test)`,
    );
  });
  await page.goto("/?debug=updater&scenario=current&notes=found");
  const button = page.getByRole("button", { name: action });
  await button.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Safe" })).toBeVisible();
  await expect(dialog.locator("img,iframe,script,b,a")).toHaveCount(0);
  expect(await page.title()).not.toBe("injected");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("About links the installed version to its release page", async ({
  page,
}) => {
  await page.goto("/?debug=updater&view=settings&section=about&notes=found");
  await page.getByRole("button", { name: "Catalex 0.5.0 on GitHub" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__updaterHarness!.openedUrls))
    .toEqual(["https://github.com/Catalex-app/Catalex/releases/tag/v0.5.0"]);
  expect(await calls(page)).toBe(0);
});
