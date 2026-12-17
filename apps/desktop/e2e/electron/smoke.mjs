import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  invoke,
  ready,
  reopen,
  returningUser,
  runPackaged,
} from "./packaged-harness.mjs";

function readBackgroundToken(page) {
  return page.locator("html").evaluate((html) =>
    getComputedStyle(html)
      .getPropertyValue("--background")
      .trim()
      .replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3")
      .toUpperCase(),
  );
}

await runPackaged("launch", async ({ root, launch, quit }) => {
  const { app, page } = await launch({ firstRun: true });
  const window = await app.browserWindow(page);
  await window.evaluate((win) => {
    win.unmaximize();
    win.setSize(1440, 1000);
  });
  const readNativeThemeSource = () =>
    app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  await expect(page.getByTestId("onboarding")).toBeVisible();
  assert.equal(
    await window.evaluate(
      (win) => win.webContents.getLastWebPreferences().contextIsolation,
    ),
    true,
  );
  assert.deepEqual(
    await page.evaluate(() => [typeof window.require, typeof window.process]),
    ["undefined", "undefined"],
  );
  assert.ok((await invoke(page, "get_system_info")).app_version);
  await expect.poll(readNativeThemeSource).toBe("light");
  await returningUser(page);

  const name = "Smoke project";
  const project = path.join(root, name);
  const file = path.join(project, "main.tex");
  await page.getByTestId("welcome-new-project-trigger").click();
  const dialog = page.getByTestId("new-project-dialog");
  await dialog
    .getByRole("button", { name: "Blank Document", exact: true })
    .click();
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Local Path").fill(root);
  await dialog
    .getByRole("button", { name: "Create Project", exact: true })
    .click();
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText("documentclass");
  const initial = await fs.readFile(file, "utf8");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.insertText("% Saved through the editor\n");
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(() => fs.readFile(file, "utf8"))
    .toBe(`% Saved through the editor\n${initial}`);
  const note = path.join(project, "notes.md");
  const noteContents = "Saved by Electron";
  await invoke(page, "desktop:fs:writeTextFile", {
    path: note,
    contents: noteContents,
  });
  assert.equal(
    await invoke(page, "desktop:fs:readTextFile", { path: note }),
    noteContents,
  );
  const expectNotesActive = async (page) => {
    await expect(
      page.locator('[data-editor-file-tab][data-active="true"]'),
    ).toContainText("notes.md");
    await expect(page.locator(".cm-content").first()).toContainText(
      noteContents,
    );
  };
  await page.locator('[data-sidebar-file-id="notes.md"]').click();
  await expectNotesActive(page);
  const id = await invoke(page, "prepare_project_storage", {
    projectRoot: project,
  });
  assert.ok(id);
  const settingsReady = app.waitForEvent("window", { timeout: 15_000 });
  await invoke(page, "open_settings_window");
  const settings = await ready(await settingsReady);
  assert.equal(app.windows().length, 2);

  const settingsWindow = await app.browserWindow(settings);
  const workspace = page.locator("html");
  const mode = await workspace.getAttribute("data-workspace-mode");
  assert.ok(mode === "artisan" || mode === "duet");
  const workspaceThemePicker = settings
    .locator(`[data-settings-row-id="appearance-mode-theme-${mode}"]`)
    .getByRole("combobox");
  const chooseWorkspaceTheme = async (name) => {
    await workspaceThemePicker.click();
    await settings.getByRole("option", { name, exact: true }).click();
    await expect(workspace).toHaveAttribute(
      "data-ui-theme",
      name.toLowerCase(),
    );
  };
  const prefersReducedTransparency = await page.evaluate(
    () => matchMedia("(prefers-reduced-transparency: reduce)").matches,
  );
  const expectsVibrancy =
    process.platform === "darwin" && !prefersReducedTransparency;
  await chooseWorkspaceTheme("Modern");
  const vibrancy = page.locator("html[data-workspace-vibrancy]");
  await expect(vibrancy).toHaveCount(expectsVibrancy ? 1 : 0);
  // Check native opaque backgrounds in Classic.
  await chooseWorkspaceTheme("Classic");
  await expect(vibrancy).toHaveCount(0);
  const lightBackground = await readBackgroundToken(page);
  await expect
    .poll(() => window.evaluate((win) => win.getBackgroundColor()))
    .toBe(lightBackground);
  await settings
    .locator('[data-settings-row-id="appearance-editor-font-size"] button')
    .click();
  await settings.getByRole("option", { name: "18px", exact: true }).click();
  const appearancePicker = settings
    .locator('[data-settings-row-id="appearance-theme"]')
    .getByRole("combobox");
  const chooseAppearance = async (name) => {
    await appearancePicker.click();
    await settings.getByRole("option", { name, exact: true }).click();
  };
  await chooseAppearance("Dark");
  await expect.poll(readNativeThemeSource).toBe("dark");
  await expect(page.locator("html")).toHaveClass(/dark/);
  const darkBackground = await readBackgroundToken(page);
  assert.notEqual(darkBackground, lightBackground);
  await expect
    .poll(() => window.evaluate((win) => win.getBackgroundColor()))
    .toBe(darkBackground);
  await expect
    .poll(() => settingsWindow.evaluate((win) => win.getBackgroundColor()))
    .toBe(await readBackgroundToken(settings));

  const override = await page.addStyleTag({
    content: ":root.dark.test-background { --background: #18232e; }",
  });
  await page
    .locator("html")
    .evaluate((html) => html.classList.add("test-background"));
  await expect
    .poll(() => window.evaluate((win) => win.getBackgroundColor()))
    .toBe("#18232E");
  await page
    .locator("html")
    .evaluate((html) => html.classList.remove("test-background"));
  await override.evaluate((style) => style.remove());
  await expect
    .poll(() => window.evaluate((win) => win.getBackgroundColor()))
    .toBe(darkBackground);
  for (const width of [1280, 1120, 960, 800]) {
    await window.evaluate((win, width) => win.setSize(width, 750), width);
    await expect
      .poll(() =>
        window.evaluate((win) => [win.getSize()[0], win.getBackgroundColor()]),
      )
      .toEqual([width, darkBackground]);
  }
  await window.evaluate((win) => win.setSize(1440, 1000));

  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "Light", exact: true }).click();
  await expect.poll(readNativeThemeSource).toBe("light");
  await expect(settings.locator("html")).toHaveClass(/\blight\b/);
  await chooseAppearance("System");
  await expect.poll(readNativeThemeSource).toBe("system");
  const osIsDark = await app.evaluate(
    ({ nativeTheme }) => nativeTheme.shouldUseDarkColors,
  );
  await expect(page.locator("html")).toHaveClass(
    osIsDark ? /\bdark\b/ : /\blight\b/,
  );
  await chooseAppearance("Dark");
  await expect.poll(readNativeThemeSource).toBe("dark");

  await expect
    .poll(() =>
      page
        .locator(".cm-content")
        .first()
        .evaluate((element) => getComputedStyle(element).fontSize),
    )
    .toBe("18px");
  await quit(app);
  const { app: restarted, page: restored } = await launch();
  await expect(restored.locator("html")).toHaveClass(/dark/);
  await expect
    .poll(() =>
      restarted.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    )
    .toBe("dark");
  const restoredWindow = await restarted.browserWindow(restored);
  const restoredVibrancy = restored.locator("html[data-workspace-vibrancy]");
  await expect(restoredVibrancy).toHaveCount(expectsVibrancy ? 1 : 0);
  await reopen(restored, project);
  await expectNotesActive(restored);
  await restored.locator('[data-sidebar-file-id="main.tex"]').click();
  await expect(restored.locator(".cm-content").first()).toContainText(
    "Saved through the editor",
  );
  await expect(restored.locator(".cm-content").first()).toHaveCSS(
    "font-size",
    "18px",
  );
  await expect(restored.locator("html")).toHaveAttribute(
    "data-ui-theme",
    "classic",
  );
  await expect(restoredVibrancy).toHaveCount(0);
  await expect
    .poll(() => restoredWindow.evaluate((win) => win.getBackgroundColor()))
    .toBe(await readBackgroundToken(restored));
  assert.equal(
    await invoke(restored, "prepare_project_storage", { projectRoot: project }),
    id,
  );
  console.log(
    "First launch, isolation, native themes, project creation, editor save and active file restoration passed.",
  );
});
