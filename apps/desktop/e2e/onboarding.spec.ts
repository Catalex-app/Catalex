import { expect, test } from "@playwright/test";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";
import { saveEvidence } from "./evidence";

const demo = process.env.CATALEX_ONBOARDING_DEMO_URL ?? "/?onboarding-demo";
test("fullscreen onboarding persists choices and enters the full app @core", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(demo);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Welcome to Catalex." }),
  ).toBeVisible();
  await saveEvidence(page, {
    path: "test-results/onboarding-welcome.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Let’s get started" }).click();
  await page.getByRole("combobox", { name: "Appearance", exact: true }).click();
  await page.getByRole("option", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await saveEvidence(page, {
    path: "test-results/onboarding-theme.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(
    page.getByText("pdfTeX 3.141592653 (TeX Live 2025)", { exact: true }),
  ).toBeVisible();
  // Compare against the simulated installation, independent of the host OS.
  const folder = await page.evaluate(async () => {
    const path = "/src/renderer/lib/desktop/bridge.ts";
    const { browserHarness } = await import(path);
    const { installations } = await browserHarness().invoke("detect_texlive");
    return installations[0].id;
  });
  expect(folder).toBeTruthy();
  await page.getByRole("button", { name: "Installation folder" }).hover();
  await expect(page.getByRole("tooltip")).toContainText(folder);
  await saveEvidence(page, {
    path: "test-results/onboarding-installation.png",
    fullPage: true,
  });
  await page.getByRole("combobox", { name: "LaTeX installation" }).click();
  await page.getByRole("option", { name: /MiKTeX/ }).click();
  await expect(page.getByText("MiKTeX demo", { exact: true })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "LaTeX installation" }),
  ).toContainText("MiKTeX");
  await page.getByRole("combobox", { name: "LaTeX installation" }).click();
  await page.getByRole("option", { name: /MacTeX/ }).click();
  await page.getByRole("tab", { name: /Tectonic/ }).click();
  await page.getByRole("switch", { name: "Default backend" }).click();
  const switches = page
    .getByRole("tabpanel", { name: /Codex/ })
    .getByRole("switch");
  await expect(switches).toHaveCount(2);
  const [enableRight, defaultRight] = await switches.evaluateAll((controls) =>
    controls.map((control) => control.getBoundingClientRect().right),
  );
  expect(enableRight).toBe(defaultRight);
  await page.getByRole("tab", { name: /Claude/ }).click();
  await page.getByRole("switch", { name: "Default provider" }).click();
  await page
    .getByRole("combobox", { name: "Default model", exact: true })
    .click();
  await page.getByRole("option", { name: "Sonnet", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Thinking level" })
    .getByRole("radio", { name: "High", exact: true })
    .check();
  await saveEvidence(page, {
    path: "test-results/onboarding-dependencies.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Cat display", exact: true })
    .click();
  await page.getByRole("option", { name: "Static", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Cat’s message", exact: true })
    .click();
  await page.getByRole("option", { name: "Custom", exact: true }).click();
  await page
    .getByLabel("Your message", { exact: true })
    .pressSequentially("One idea at a time.");
  await expect(page.getByLabel("Your message", { exact: true })).toHaveValue(
    "One idea at a time.",
  );
  await page.reload();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Ah, almost forgot." }),
  ).toBeVisible();
  await expect(page.getByLabel("Your message", { exact: true })).toHaveValue(
    "One idea at a time.",
  );
  await saveEvidence(page, {
    path: "test-results/onboarding-cat.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Start writing", exact: true })
    .click();
  await expect(page.getByTestId("onboarding")).toHaveCount(0);
  await page.getByRole("button", { name: "Open sample project" }).click();
  await expect(page.locator(".cm-editor").first()).toBeVisible();
  await saveEvidence(page, {
    path: "test-results/onboarding-workspace.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
  await expect(page.getByTestId("onboarding")).toHaveCount(0);
  await page.getByRole("button", { name: "Open sample project" }).click();
  await expect(page.locator(".cm-editor").first()).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(errors).toEqual([]);
});

test("missing dependencies can be skipped and compact screens remain usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 700 });
  await page.goto(demo);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await page.getByLabel("Dependency scenario").selectOption("missing");
  await page.getByRole("button", { name: "Let’s get started" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page
    .getByRole("button", { name: /^(Recheck|Check again)$/ })
    .first()
    .click();
  await expect(
    page.getByText(/Install LaTeX for broad package support/),
  ).toBeVisible();
  await expect(
    page.getByRole("switch", { name: "Default backend" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Preferred engine" }),
  ).toHaveCount(0);
  await saveEvidence(page, {
    path: "test-results/onboarding-missing.png",
    fullPage: true,
  });
  await page.getByRole("tab", { name: /Claude Code/ }).click();
  await expect(
    page.getByText("Claude CLI not found", { exact: true }),
  ).toBeVisible();
  await saveEvidence(page, {
    path: "test-results/onboarding-claude-missing.png",
    fullPage: true,
  });
  await expect(
    page.getByRole("link", { name: "Install Claude CLI" }),
  ).toHaveAttribute("href", "https://code.claude.com/docs/en/setup");
  await page.getByRole("tab", { name: /Codex/ }).click();
  await expect(
    page.getByRole("link", { name: "Install Codex CLI" }),
  ).toHaveAttribute("href", "https://developers.openai.com/codex/cli/");
  const continueWithoutAgent = page.getByRole("button", {
    name: "Continue (no agent available)",
    exact: true,
  });
  await continueWithoutAgent.scrollIntoViewIfNeeded();
  await expect(continueWithoutAgent).toHaveAttribute("data-variant", "outline");
  await saveEvidence(page, {
    path: "test-results/onboarding-no-agent-footer.png",
    fullPage: true,
  });
  const installLink = page.getByRole("link", { name: /Install MacTeX/ });
  await page.route("https://tug.org/mactex/mactex-download.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Download destination</h1>",
    }),
  );
  await installLink.click();
  await expect(page).toHaveURL("https://tug.org/mactex/mactex-download.html");
  await page.goBack();
  await page.getByRole("button", { name: "Skip for now", exact: true }).click();
  await page.reload();
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(page.getByTestId("onboarding")).toHaveCount(0);
});

test("Antigravity works in onboarding when the other CLIs are missing", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: false, step: 2 }, version: 0 }),
    );
  });
  await page.goto(`${demo}&scenario=missing-providers`);
  const tabs = page.getByRole("tablist", { name: "Agent provider" });
  await expect(tabs.getByRole("tab")).toHaveText([
    "Codex",
    "Claude Code",
    "Antigravity",
    "Pi",
  ]);
  const tab = tabs.getByRole("tab", { name: /Antigravity/ });
  await tab.click();
  await page.evaluate(() => {
    const bridge = (window as Window & { __TAURI_INTERNALS__: BrowserHarness })
      .__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    let missing = true;
    bridge.invoke = async (command, args) => {
      if (command !== "check_antigravity_status") return invoke(command, args);
      if (missing) {
        missing = false;
        return { installed: false };
      }
      return {
        installed: true,
        models: [
          { value: "gemini-fixture-high", label: "Gemini Fixture (High)" },
          { value: "gemini-fixture-medium", label: "Gemini Fixture (Medium)" },
          { value: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
        ],
      };
    };
  });
  await page.getByRole("switch", { name: "Enable Antigravity" }).click();
  const panel = page.locator("#onboarding-agent-panel");
  await expect(panel.getByText("Antigravity CLI not found")).toBeVisible();
  await expect(panel.getByText("Use Antigravity by default")).toHaveCount(0);
  await expect(
    panel.getByRole("combobox", { name: "Agent permission" }),
  ).toHaveCount(0);
  await panel.getByRole("button", { name: "Retry" }).click();
  const ready = { name: "Ready", exact: true };
  await expect(tab.getByRole("img", ready)).toBeVisible();
  await expect(tabs.getByRole("img", ready)).toHaveCount(1);
  await expect(panel).not.toContainText(/Codex|GPT/);
  await expect(panel.getByText("Use Antigravity by default")).toBeVisible();
  const model = panel.getByRole("combobox", { name: "Default model" });
  await expect(model).toHaveText("CLI default");
  await model.click();
  await page.getByRole("option", { name: "Gemini Fixture" }).click();
  const level = panel.getByRole("radiogroup", { name: "Thinking level" });
  await expect(
    level.getByRole("radio", { name: "Medium", exact: true }),
  ).toBeChecked();
  await level.getByRole("radio", { name: "High", exact: true }).check();
  await expect(
    level.getByRole("radio", { name: "High", exact: true }),
  ).toBeChecked();
  await model.click();
  await page.getByRole("option", { name: "Orchestrator (Carbon)" }).click();
  await expect(level.getByRole("radio")).toHaveCount(1);
  await expect(level.getByRole("radio", { name: "Default" })).toBeChecked();
  const permission = panel.getByRole("combobox", { name: "Agent permission" });
  await expect(permission).toHaveText("Approve for me");
  await permission.click();
  await expect(page.getByRole("option")).toHaveText([
    "Ask for approval",
    "Allow edits",
    "Approve for me",
    "Same as CLI setting",
  ]);
  await page
    .getByRole("option", { name: "Ask for approval", exact: true })
    .click();
  await expect(permission).toHaveText("Ask for approval");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("catalex-settings") ?? "{}").state
            ?.agentPermissions?.antigravity,
      ),
    )
    .toBe("default");
  await expect(page.getByText("Continue (no agent available)")).toHaveCount(0);
});

test("appearance preview follows settings and switches example files", async ({
  page,
}) => {
  await page.goto(demo);
  await page.getByRole("button", { name: "Let’s get started" }).click();
  const editor = page.getByTestId("onboarding-preview-editor");
  await expect(editor).toContainText("documentclass");
  await page.getByRole("button", { name: "notes.md", exact: true }).click();
  await expect(editor).toContainText("Notes for our next paper");
  await expect(editor.locator(".cm-content")).toHaveAttribute(
    "aria-readonly",
    "true",
  );
  await page.getByRole("button", { name: "paper.tex", exact: true }).click();
  await expect(editor).toContainText("documentclass");
  await page.getByRole("combobox", { name: "Editor color scheme" }).click();
  await page.getByRole("option", { name: "Ocean", exact: true }).click();
  await page
    .locator('[data-settings-row-id="onboarding-font-size"]')
    .getByRole("combobox")
    .click();
  await page.getByRole("option", { name: "18px", exact: true }).click();
  await expect(editor.locator(".cm-editor")).toHaveCSS("font-size", "18px");
  await page
    .locator('[data-settings-row-id="onboarding-solarize"] label[title="Med"]')
    .click();
  await expect(page.getByRole("radio", { name: "Med" })).toBeChecked();
  await expect(page.locator("html")).toHaveClass(/solar-mode/);
  await page.getByRole("button", { name: "paper.tex", exact: true }).click();
  await saveEvidence(page, "test-results/onboarding-preview-light.png");
  await page.getByRole("combobox", { name: "Appearance", exact: true }).click();
  await page.getByRole("option", { name: "Dark", exact: true }).click();
  await saveEvidence(page, "test-results/onboarding-preview-dark.png");
});

test("large screens cap the preview without a breakpoint width jump", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(demo);
  await page.getByRole("button", { name: "Let’s get started" }).click();
  const preview = page.getByRole("region", {
    name: "Workspace preview",
    exact: true,
  });
  await expect(page.getByTestId("onboarding-frame")).toHaveCSS(
    "width",
    "1536px",
  );
  await expect(page.getByTestId("onboarding-frame")).toHaveCSS(
    "height",
    "720px",
  );
  await expect(preview).toHaveCSS("width", "1036px");
  await expect(preview).toHaveCSS("justify-self", "center");
  await saveEvidence(page, "test-results/onboarding-large.png");
  await page.setViewportSize({ width: 1535, height: 900 });
  await expect(preview).toHaveCSS("width", "1035px");
  await page.setViewportSize({ width: 1536, height: 900 });
  await expect(preview).toHaveCSS("width", "1036px");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(preview).toHaveCSS("width", "780px");
});

test("preview waits for page entry and uses choices made while waiting", async ({
  page,
}) => {
  await page.goto(demo);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await page.addStyleTag({
    content: ".onboarding-page-enter { animation-duration: 10s !important; }",
  });
  await page.evaluate(() => {
    const mounts: boolean[] = [];
    (window as unknown as { previewMounts: boolean[] }).previewMounts = mounts;
    const seen = new WeakSet<Element>();
    new MutationObserver(() => {
      const editor = document.querySelector(
        '[data-testid="onboarding-preview-editor"] .cm-editor',
      );
      if (!editor || seen.has(editor)) return;
      seen.add(editor);
      mounts.push(
        editor
          .closest(".onboarding-page-enter")!
          .getAnimations()
          .some((animation) => animation.playState === "running"),
      );
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page
    .getByRole("button", { name: "Let’s get started" })
    .click({ force: true });
  const preview = page.getByTestId("onboarding-preview-editor");
  await expect(preview.getByRole("status")).toHaveText("Loading preview…");
  await expect(preview.locator(".cm-editor")).toHaveCount(0);
  await preview.evaluate((element) => {
    for (const animation of element
      .closest(".onboarding-page-enter")!
      .getAnimations())
      animation.currentTime = 8_000;
  });
  await saveEvidence(page, "test-results/onboarding-preview-loading.png");
  await page
    .getByRole("button", { name: "notes.md", exact: true })
    .click({ force: true });
  await expect(preview.getByRole("toolbar")).toHaveAttribute(
    "aria-label",
    "notes.md",
  );
  await expect(preview.locator(".cm-editor")).toHaveCount(0);
  await preview.evaluate((element) => {
    for (const animation of element
      .closest(".onboarding-page-enter")!
      .getAnimations())
      animation.finish();
  });
  await expect(preview.locator(".cm-content")).toContainText(
    "Notes for our next paper",
  );
  await expect(preview.locator(".cm-editor")).toHaveCount(1);
  expect(
    await page.evaluate(
      () => (window as unknown as { previewMounts: boolean[] }).previewMounts,
    ),
  ).toEqual([false]);
});

test("leaving during entry cancels preview setup and returning waits again", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(demo);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await page.addStyleTag({
    content: ".onboarding-page-enter { animation-duration: 10s !important; }",
  });
  await page
    .getByRole("button", { name: "Let’s get started" })
    .click({ force: true });
  await expect(
    page.getByTestId("onboarding-preview-editor").getByRole("status"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Continue", exact: true })
    .click({ force: true });
  await expect(page.getByTestId("onboarding-preview-editor")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Back", exact: true })
    .click({ force: true });
  const preview = page.getByTestId("onboarding-preview-editor");
  await expect(preview.locator(".cm-editor")).toHaveCount(0);
  await preview.evaluate((element) => {
    for (const animation of element
      .closest(".onboarding-page-enter")!
      .getAnimations())
      animation.finish();
  });
  await expect(preview.locator(".cm-editor")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("reduced motion initializes the preview without an entrance wait", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(demo);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await page.getByRole("button", { name: "Let’s get started" }).click();
  const preview = page.getByTestId("onboarding-preview-editor");
  await expect(preview.locator(".cm-content")).toContainText("documentclass");
  expect(
    await preview.evaluate(
      (element) =>
        element.closest(".onboarding-page-enter")!.getAnimations().length,
    ),
  ).toBe(0);
});
