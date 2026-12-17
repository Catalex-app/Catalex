import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function requests(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { subscriptionUsageRequests: string[] })
        .subscriptionUsageRequests,
  );
}

test("queries on open and provider switch, with only reported bars", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 720, height: 720 });
  await page.goto("/?debug=claude-models");
  const open = page.getByRole("button", { name: /Opus 4.8/ });
  await expect(open).toBeVisible();
  expect(await requests(page)).toEqual([]);
  await open.click();
  const usage = page.getByRole("group", {
    name: "Subscription usage",
    exact: true,
  });
  await expect(usage.getByRole("progressbar")).toHaveCount(2);
  await expect(usage.getByText("82% left")).toBeVisible();
  await expect(usage.getByText("53% left")).toBeVisible();
  await expect(page.locator("[data-model-picker-outgoing]")).toHaveCount(0);
  const providerHeading = await page
    .getByText("Provider", { exact: true })
    .boundingBox();
  const usageHeading = await usage
    .getByText("Subscription usage", { exact: true })
    .boundingBox();
  const modelListLabel = await page
    .getByText("Available models", { exact: true })
    .boundingBox();
  expect(usageHeading!.x).toBe(providerHeading!.x);
  expect(usageHeading!.x).toBe(modelListLabel!.x);
  await saveEvidence(page, testInfo.outputPath("claude-usage.png"));
  await page
    .getByRole("group", { name: "Provider", exact: true })
    .getByRole("button", { name: "Codex", exact: true })
    .click();
  await expect(usage.getByRole("progressbar")).toHaveCount(1);
  await expect(usage.getByText("68% left")).toBeVisible();
  await expect(usage.getByText("5-hour", { exact: true })).toHaveCount(0);
  await saveEvidence(page, testInfo.outputPath("codex-usage.png"));
  const tabs = page.getByRole("group", { name: "Provider", exact: true });
  for (const [provider, text] of [
    ["Claude", "82% left"],
    ["Codex", "68% left"],
  ]) {
    await tabs.getByRole("button", { name: provider, exact: true }).click();
    expect(await usage.getByText(text).isVisible()).toBe(true);
    expect(await usage.getByText("Loading usage...").count()).toBe(0);
  }
  expect(await requests(page)).toEqual(["claude", "codex"]);
  await page
    .getByRole("button", { name: "Show settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Show chat", exact: true }).click();
  await page
    .getByRole("button", { name: /GPT-5.4/ })
    .first()
    .click();
  expect(await usage.getByText("68% left").isVisible()).toBe(true);
  expect(await usage.getByText("Loading usage...").count()).toBe(0);
  expect(await requests(page)).toEqual(["claude", "codex"]);
});

test("refresh queries usage again and stays disabled while loading", async ({
  page,
}) => {
  await page.goto("/?debug=claude-models&usage=slow");
  await page.getByRole("button", { name: /Opus 4.8/ }).click();
  const refresh = page.getByRole("button", {
    name: "Refresh subscription usage",
  });
  await expect(refresh).toBeDisabled();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toBeEnabled();
  expect(await requests(page)).toEqual(["claude", "claude"]);
});

for (const scenario of ["unavailable", "error"]) {
  test(`${scenario} does not create empty bars or block model selection`, async ({
    page,
  }) => {
    await page.goto(`/?debug=claude-models&usage=${scenario}`);
    await page.getByRole("button", { name: /Opus 4.8/ }).click();
    const usage = page.getByRole("group", {
      name: "Subscription usage",
      exact: true,
    });
    await expect(usage.getByText("Usage unavailable")).toBeVisible();
    await expect(usage.getByRole("progressbar")).toHaveCount(0);
    const refresh = page.getByRole("button", {
      name: "Refresh subscription usage",
    });
    await expect(refresh).toBeEnabled();
    await refresh.click();
    await expect(usage.getByText("Usage unavailable")).toBeVisible();
    expect(await requests(page)).toHaveLength(2);
    await expect(page.locator('[data-model-provider="claude"]')).toBeVisible();
  });
}

test("stale refresh keeps rows fixed through a failed read", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 720, height: 720 });
  await page.goto("/?debug=claude-models&usage=stale");
  await page.getByRole("button", { name: /Opus 4.8/ }).click();
  const usage = page.locator("[data-subscription-usage]");
  const row = usage.getByText("82% left");
  await expect(row).toBeVisible();
  await expect(page.locator("[data-model-picker-outgoing]")).toHaveCount(0);
  const before = await row.boundingBox();
  await usage.getByRole("button").click();
  await expect(usage.getByText("Updating…")).toBeVisible();
  await expect(usage.getByText("Loading usage...")).toHaveCount(0);
  expect(await row.boundingBox()).toEqual(before);
  await saveEvidence(page, testInfo.outputPath("updating.png"));
  await expect(usage.getByText("Updating…")).toHaveCount(0);
  expect(await row.boundingBox()).toEqual(before);
  expect(await requests(page)).toEqual(["claude", "claude"]);
});

test("late Claude response cannot overwrite the selected Codex usage", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/?debug=claude-models&usage=slow");
  await page.getByRole("button", { name: /Opus 4.8/ }).click();
  const popup = page.getByRole("dialog", { name: "Model settings" });
  const providers = popup.getByRole("group", { name: "Provider", exact: true });
  const refresh = popup.getByRole("button", {
    name: "Refresh subscription usage",
  });
  await expect(refresh).toBeEnabled();
  await providers.getByRole("button", { name: "Codex", exact: true }).click();
  await expect(refresh).toBeEnabled();
  const usage = page.getByRole("group", {
    name: "Subscription usage",
    exact: true,
  });
  await expect(usage.getByText("68% left")).toBeVisible();
  // Deliver the 1.8 s Claude response while Codex is selected.
  await page.clock.runFor(2000);
  await expect(usage.getByRole("progressbar")).toHaveCount(1);
  await expect(usage.getByText("68% left")).toBeVisible();
  expect(await requests(page)).toHaveLength(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await providers.getByRole("button", { name: "Claude", exact: true }).click();
  await expect(popup.locator('[data-model-provider="claude"]')).toBeVisible();
  await expect(refresh).toBeEnabled();
  expect(
    await popup.evaluate((element) =>
      element
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            !(animation instanceof CSSAnimation) &&
            !(animation instanceof CSSTransition),
        ),
    ),
  ).toHaveLength(0);
});

async function openAntigravity(page: Page, scenario = "ready") {
  await page.setViewportSize({ width: 720, height: 720 });
  await page.goto(`/?debug=claude-models&agyUsage=1&usage=${scenario}`);
  await page.getByRole("button", { name: /Opus 4.8/ }).click();
  await page
    .getByRole("group", { name: "Provider", exact: true })
    .getByRole("button", { name: "Antigravity", exact: true })
    .click();
  return page.getByRole("group", { name: "Subscription usage", exact: true });
}

test("Antigravity shows both quota groups and reuses numbers on reopen", async ({
  page,
}, testInfo) => {
  const usage = await openAntigravity(page);
  // Only the first group starts unfolded; the choice is remembered.
  const first = usage.getByRole("button", { name: "Gemini Models" });
  const second = usage.getByRole("button", { name: "Claude and GPT models" });
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await expect(second).toHaveAttribute("aria-expanded", "false");
  await expect(usage.getByRole("progressbar")).toHaveCount(2);
  await expect(usage.getByText("38%", { exact: true })).toBeVisible();
  await second.click();
  await expect(usage.getByRole("progressbar")).toHaveCount(4);
  await expect(usage.getByText("Weekly Limit Remaining")).toHaveCount(2);
  await expect(usage.getByText("0%", { exact: true })).toBeInViewport();
  await expect(usage.getByText(/^Resets/)).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: "Gemini Fixture", exact: true }),
  ).toBeInViewport();
  await saveEvidence(page, {
    path: testInfo.outputPath("antigravity-usage.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(usage).toHaveCount(0);
  await page
    .getByRole("button", { name: /Gemini Fixture/ })
    .first()
    .click();
  await expect(usage.getByRole("progressbar")).toHaveCount(4);
  await page.setViewportSize({ width: 720, height: 540 });
  await expect(
    page.getByRole("button", { name: "Gemini Fixture", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await usage.getByText("0%", { exact: true }).scrollIntoViewIfNeeded();
  await expect(usage.getByText("0%", { exact: true })).toBeInViewport();
  expect(
    (await requests(page)).filter((cmd) => cmd === "antigravity"),
  ).toHaveLength(1);
});

test("Antigravity usage failure leaves model selection available", async ({
  page,
}) => {
  const usage = await openAntigravity(page, "error");
  await expect(usage.getByText("Usage unavailable")).toBeVisible();
  await expect(usage.getByRole("progressbar")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Gemini Fixture", exact: true })
    .click();
});
