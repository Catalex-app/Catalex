import { expect, type Page, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

type EnabledProviders = {
  claude: boolean;
  codex: boolean;
  antigravity: boolean;
  pi: boolean;
};

type WelcomeTestWindow = Window & {
  __welcomeTest?: {
    setEnabledProviders: (enabledProviders: EnabledProviders) => void;
    browserHarness: () => {
      invoke: (
        command: string,
        args?: unknown,
        options?: unknown,
      ) => Promise<unknown>;
    } | null;
  };
  environmentRequests?: string[];
  failPiCheck?: () => void;
};

async function setEnabledProviders(
  page: Page,
  enabledProviders: EnabledProviders,
) {
  await page.evaluate((next) => {
    (window as WelcomeTestWindow).__welcomeTest!.setEnabledProviders(next);
  }, enabledProviders);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-settings",
      JSON.stringify({
        state: {
          enabledProviders: {
            claude: false,
            codex: false,
            antigravity: false,
            pi: true,
          },
        },
        version: 25,
      }),
    );
  });
  await page.goto("/?onboarding-demo&welcome");
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  await page.addScriptTag({
    type: "module",
    content: `
      import { useSettingsStore } from "/src/renderer/stores/settings-store.ts";
      import { browserHarness } from "/src/renderer/lib/desktop/bridge.ts";
      window.__welcomeTest = {
        setEnabledProviders: (enabledProviders) =>
          useSettingsStore.setState({ enabledProviders }),
        browserHarness,
      };
    `,
  });
  await expect
    .poll(() =>
      page.evaluate(() => Boolean((window as WelcomeTestWindow).__welcomeTest)),
    )
    .toBe(true);
});

test("shows and refreshes only enabled agents, including Antigravity and Pi", async ({
  page,
}) => {
  const sidebar = page.getByTestId("welcome-sidebar-panel");
  const refresh = sidebar.getByRole("button", {
    name: "Check again",
    exact: true,
  });
  await expect(sidebar.getByText("1.2.0", { exact: true })).toBeVisible();
  await expect(refresh).toBeEnabled();
  await page.evaluate(() => {
    const win = window as WelcomeTestWindow;
    const harness = win.__welcomeTest!.browserHarness()!;
    const invoke = harness.invoke;
    const requests: string[] = [];
    win.environmentRequests = requests;
    harness.invoke = async (command, args, options) => {
      if (
        [
          "detect_texlive",
          "check_pi_status",
          "check_claude_status",
          "check_codex_status",
          "check_antigravity_status",
        ].includes(command)
      )
        requests.push(command);
      return invoke(command, args, options);
    };
  });

  const labels = {
    claude: "Claude Code",
    codex: "Codex",
    antigravity: "Antigravity",
    pi: "Pi",
  };
  for (const enabled of [
    ["pi"],
    ["claude"],
    ["codex"],
    ["antigravity"],
    [],
    ["claude", "codex", "antigravity", "pi"],
  ]) {
    await setEnabledProviders(page, {
      claude: enabled.includes("claude"),
      codex: enabled.includes("codex"),
      antigravity: enabled.includes("antigravity"),
      pi: enabled.includes("pi"),
    });
    for (const [provider, label] of Object.entries(labels)) {
      const rowLabel = sidebar.getByText(label, { exact: true });
      if (enabled.includes(provider)) await expect(rowLabel).toBeVisible();
      else await expect(rowLabel).toHaveCount(0);
    }
    await expect(refresh).toBeEnabled();
    await page.evaluate(() => {
      (window as WelcomeTestWindow).environmentRequests!.length = 0;
    });
    await refresh.click();
    await expect(refresh).toBeEnabled();
    const requests = await page.evaluate(
      () => (window as WelcomeTestWindow).environmentRequests!,
    );
    expect(requests.sort()).toEqual(
      [
        "detect_texlive",
        ...enabled.map((provider) => `check_${provider}_status`),
      ].sort(),
    );
    if (enabled.includes("antigravity")) {
      await expect(sidebar.getByText("1.6.4", { exact: true })).toBeVisible();
    }
    await expect(sidebar.getByText("LaTeXmk", { exact: true })).toBeVisible();
    if (enabled.length === 1 && enabled[0] === "pi")
      await saveEvidence(page, {
        path: "/tmp/catalex-welcome-pi-only.png",
        animations: "disabled",
      });
    if (enabled.length === 0)
      await saveEvidence(sidebar, {
        path: "/tmp/catalex-welcome-agents-off.png",
        animations: "disabled",
      });
  }
  await saveEvidence(page, {
    path: "/tmp/catalex-welcome-all-agents.png",
    animations: "disabled",
  });
});

test("shows Pi checking and unavailable states, and recovers on refresh", async ({
  page,
}) => {
  const sidebar = page.getByTestId("welcome-sidebar-panel");
  const refresh = sidebar.getByRole("button", {
    name: "Check again",
    exact: true,
  });
  const piRow = sidebar.getByText("Pi", { exact: true }).locator("..");
  await expect(piRow).toContainText("1.2.0");
  await expect(refresh).toBeEnabled();
  await page.evaluate(() => {
    const win = window as WelcomeTestWindow;
    const harness = win.__welcomeTest!.browserHarness()!;
    const invoke = harness.invoke;
    harness.invoke = async (command, args, options) => {
      if (command === "check_pi_status") {
        harness.invoke = invoke;
        return new Promise((_resolve, reject) => {
          win.failPiCheck = () => reject(new Error("Pi check failed"));
        });
      }
      return invoke(command, args, options);
    };
  });
  await refresh.click();
  await expect(piRow).toContainText("Checking");
  await expect(refresh).toBeDisabled();
  await page.evaluate(() => (window as WelcomeTestWindow).failPiCheck!());
  await expect(piRow).toContainText("Unavailable");
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(piRow).toContainText("1.2.0");
  await expect(refresh).toBeEnabled();

  await page
    .getByRole("combobox", { name: "Dependency scenario" })
    .selectOption("missing-providers");
  await setEnabledProviders(page, {
    claude: true,
    codex: true,
    antigravity: false,
    pi: true,
  });
  await expect(
    sidebar.getByRole("link", { name: "Install Claude CLI" }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: "Install Codex CLI" }),
  ).toBeVisible();
  await setEnabledProviders(page, {
    claude: false,
    codex: false,
    antigravity: false,
    pi: true,
  });
  await expect(
    sidebar.getByRole("link", { name: "Install Claude CLI" }),
  ).toHaveCount(0);
  await expect(
    sidebar.getByRole("link", { name: "Install Codex CLI" }),
  ).toHaveCount(0);
  await expect(sidebar.getByText("Claude Code", { exact: true })).toHaveCount(
    0,
  );
  await expect(sidebar.getByText("Codex", { exact: true })).toHaveCount(0);
  await expect(piRow).toContainText("Unavailable");
});
