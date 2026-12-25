import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

test("Welcome and Agent settings share CLI versions, updates and manual commands", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) =>
          sessionStorage.setItem("copied", text),
      },
    });
  });
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto("/?onboarding-demo&welcome&cli-updates=outdated");
  const sidebar = page.getByTestId("welcome-sidebar-panel");
  const claude = sidebar.getByRole("button", {
    name: "Update Claude Code to 2.1.358",
  });
  const codex = sidebar.getByRole("button", {
    name: "Update Codex to 0.180.0",
  });
  const pi = sidebar.getByRole("button", { name: "Copy Pi update command" });
  await expect(claude).toBeVisible();
  await expect(codex).toBeVisible();
  await expect(pi).toHaveText("1.11.0");
  await expect(sidebar.getByText("Antigravity")).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: /Antigravity/ }),
  ).toHaveCount(0);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await saveEvidence(sidebar, "/tmp/catalex-cli-updates-welcome.png");
  const manual = "npm i -g @earendil-works/pi-coding-agent@latest";
  await pi.click();
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe(
    manual,
  );

  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Agent Settings" }).click();
  const settings = await popup;
  await settings.setViewportSize({ width: 900, height: 760 });
  const tabs = settings.getByRole("tablist", { name: "Agent provider" });
  const panel = settings.getByRole("tabpanel");
  const update = panel.getByRole("button", { name: "Update", exact: true });
  await tabs.getByRole("tab", { name: /Pi/ }).click();
  await expect(
    panel.getByRole("status", { name: "Pi verification" }),
  ).toHaveText("v1.6.0 → v1.11.0");
  await saveEvidence(settings, "/tmp/catalex-cli-updates-settings-pi.png");
  await panel.getByRole("button", { name: "Copy command" }).click();
  await expect(panel.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await settings.evaluate(() => sessionStorage.getItem("copied"))).toBe(
    manual,
  );
  await tabs.getByRole("tab", { name: /Antigravity/ }).click();
  await expect(
    panel.getByRole("button", { name: /Update|Copy command/ }),
  ).toHaveCount(0);

  await tabs.getByRole("tab", { name: /Codex/ }).click();
  const codexStatus = panel.getByRole("status", { name: "Codex CLI" });
  await expect(codexStatus).toHaveText("v0.179.0 → v0.180.0");
  await saveEvidence(settings, "/tmp/catalex-cli-updates-settings-codex.png");
  await update.click();
  await expect(codexStatus).toHaveText("v0.180.0");
  await expect(update).toHaveCount(0);
  await expect(codex).toHaveCount(0);
  await expect(sidebar.getByText(/0\.180\.0 ·/)).toBeVisible();
  await tabs.getByRole("tab", { name: /Claude/ }).click();
  const claudeStatus = panel.getByRole("status", { name: "Claude Code CLI" });
  await expect(claudeStatus).toHaveText("v2.1.355 → v2.1.358");
  await claude.click();
  await expect(claudeStatus).toHaveText("v2.1.358");
  await expect(claude).toHaveCount(0);
  await expect(update).toHaveCount(0);
  await sidebar.getByRole("button", { name: "Check again" }).click();
  await expect(sidebar.getByText(/2\.1\.358 ·/)).toBeVisible();
  await expect(sidebar.getByText(/0\.180\.0 ·/)).toBeVisible();
  await expect(pi).toBeVisible();
});

test("keeps Welcome responsive during registry checks and offers a command after failure", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/?onboarding-demo&welcome");
  const sidebar = page.getByTestId("welcome-sidebar-panel");
  const refresh = sidebar.getByRole("button", { name: "Check again" });
  await expect(refresh).toBeEnabled();
  await expect(sidebar.getByRole("button", { name: /^Update / })).toHaveCount(
    0,
  );
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
    const bridge = (
      window as Window & {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: unknown) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.invoke = async (command, args) => {
      if (
        command === "check_cli_updates" &&
        (args as { force: boolean }).force
      ) {
        document.body.dataset.checkingUpdates = "true";
        await new Promise<void>((resolve) =>
          window.addEventListener("finish-check", () => resolve(), {
            once: true,
          }),
        );
      }
      if (command === "update_cli_provider") {
        await new Promise<void>((resolve) =>
          window.addEventListener("fail-update", () => resolve(), {
            once: true,
          }),
        );
        throw new Error("Could not download the update.");
      }
      return invoke(command, args);
    };
  });
  await page.getByLabel("Dependency scenario").selectOption("outdated");
  await expect(page.locator("body")).toHaveAttribute(
    "data-checking-updates",
    "true",
  );
  await expect(refresh).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-check")));
  const claude = sidebar.getByRole("button", { name: /Update Claude Code/ });
  await expect(claude).toBeVisible();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await saveEvidence(sidebar, "/tmp/catalex-cli-updates-dark.png");
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Agent Settings" }).click();
  const settings = await popup;
  await settings.setViewportSize({ width: 780, height: 680 });
  await settings.getByRole("tab", { name: /Claude/ }).click();
  await settings.evaluate(() => document.documentElement.classList.add("dark"));
  const panel = settings.getByRole("tabpanel");
  await expect(
    panel.getByRole("button", { name: "Update", exact: true }),
  ).toBeEnabled();
  await claude.click();
  await expect(claude).toBeDisabled();
  await expect(claude).toHaveText("Updating…");
  await expect(panel.getByRole("button", { name: "Updating…" })).toBeDisabled();
  await saveEvidence(sidebar, "/tmp/catalex-cli-updates-busy.png");
  await page.evaluate(() => window.dispatchEvent(new Event("fail-update")));
  await expect(claude).toBeEnabled();
  const alert = sidebar.getByRole("alert");
  await expect(alert).toContainText("Could not download the update.");
  await expect(
    alert.getByRole("button", { name: "Copy command" }),
  ).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveText(
    "Could not download the update.",
  );
  await expect(
    panel.getByRole("button", { name: "Copy command" }),
  ).toBeVisible();
  await saveEvidence(sidebar, "/tmp/catalex-cli-updates-error.png");
  await saveEvidence(settings, "/tmp/catalex-cli-updates-settings-error.png");
});
