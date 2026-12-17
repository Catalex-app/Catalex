import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "vite";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "catalex-project-preferences-"),
);
const projects = ["One", "Two"].map((name) => path.join(profile, name));
const filesProject = path.join(profile, "Recent files");
const errors = [];
let app;
let vite;

async function launch() {
  const env = {
    ...process.env,
    CATALEX_USER_DATA_DIR: profile,
    CATALEX_DEV_URL: `http://127.0.0.1:${vite.httpServer.address().port}`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [desktopRoot], env });
  return ready(await app.firstWindow());
}
async function ready(page) {
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(
    () => window.catalex && document.querySelector("#root")?.children.length,
  );
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  // Fresh isolated profiles need to finish onboarding before workspace checks.
  await page.evaluate(async () => {
    const { useOnboardingStore } = await import(
      "/src/renderer/stores/onboarding-store.ts"
    );
    useOnboardingStore.getState().finish();
  });
  return page;
}

async function quit() {
  const closed = app.waitForEvent("close");
  await app.evaluate(({ app }) => {
    setImmediate(() => app.quit());
  });
  await closed;
  app = undefined;
}

async function newWindow(page) {
  const opened = app.waitForEvent("window");
  await page.evaluate(() => window.catalex.invoke("create_new_window"));
  return ready(await opened);
}
async function closeProject(page) {
  const closed = await page.evaluate(async () => {
    const { useDocumentStore } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    return useDocumentStore.getState().closeProject();
  });
  assert.equal(closed, true);
}

async function openProject(page, root) {
  await page.evaluate(async (root) => {
    const { useDocumentStore } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    await useDocumentStore.getState().openProject(root);
  }, root);
  await expect(
    page.getByRole("tablist", { name: "Workspace assistant mode" }),
  ).toBeVisible();
}

function mode(page, name) {
  return page
    .getByRole("tablist", { name: "Workspace assistant mode" })
    .getByRole("tab", { name, exact: true });
}

function layout(page) {
  return page.locator("[data-workspace-mode-area]");
}
async function full(page) {
  await page
    .getByRole("button", { name: "Toggle drawer", exact: true })
    .locator("..")
    .hover();
  await page.getByRole("button", { name: "Full", exact: true }).click();
  await expect(layout(page)).toHaveAttribute("data-chat-layout", "workspace");
}
function workspacePreferences(page) {
  return page.evaluate(async (root) => {
    const { useSettingsStore } = await import(
      "/src/renderer/stores/settings-store.ts"
    );
    return useSettingsStore.getState().getWorkspacePreferences(root);
  }, projects[0]);
}
async function select(page, file) {
  await page.evaluate(async (file) => {
    const { useDocumentStore } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    useDocumentStore.getState().setActiveFile(file);
  }, file);
  await expect(page.locator(".cm-content").first()).toBeVisible();
  await expect(page.locator("[data-scroll-sync-muted]")).toBeVisible();
}
const sync = (page, enabled) =>
  page.getByRole("button", {
    name: `${enabled ? "Disable" : "Enable"} synchronized scrolling`,
    exact: true,
  });
async function scrollPreferences(page) {
  return page.evaluate(async () => {
    const { useSettingsStore } = await import(
      "/src/renderer/stores/settings-store.ts"
    );
    return useSettingsStore.getState().scrollSyncByProject;
  });
}

async function openFilePickerProject(page) {
  await page.evaluate(async (root) => {
    (await import("/src/renderer/stores/settings-store.ts")).useSettingsStore
      .getState()
      .setWorkspacePreferences(root, { mode: "duet", chatLayout: "workspace" });
    await (
      await import("/src/renderer/stores/document-store.ts")
    ).useDocumentStore
      .getState()
      .openProject(root);
  }, filesProject);
  await expect(
    page.getByRole("combobox", { name: "Choose file" }),
  ).toBeVisible();
}
async function choose(page, name) {
  await page.getByRole("combobox", { name: "Choose file" }).click();
  await page.getByRole("option", { name: `${name}.md`, exact: true }).click();
}
async function history(page) {
  return page.evaluate(
    async (root) =>
      (
        await import("/src/renderer/stores/project-store.ts")
      ).useProjectStore.getState().recentFilesByProject[root],
    filesProject,
  );
}
async function checkMenu(page) {
  await page.getByRole("combobox", { name: "Choose file" }).click();
  await expect(
    page.getByRole("group", { name: "Recent files" }).getByRole("option"),
  ).toHaveText(["B.md", "D.md", "A.md", "C.md", "F.md"]);
  await expect(
    page.getByRole("group", { name: "Other files" }).getByRole("option"),
  ).toHaveText(["E.md", "G.md", "H.md"]);
  await page.keyboard.press("Escape");
}
async function checkRecentFiles(first, second) {
  await openFilePickerProject(first);
  for (const name of ["E", "B", "D", "A", "C", "B", "F"])
    await choose(first, name);
  await checkMenu(first);
  const expected = await history(first);
  await expect.poll(() => history(second)).toEqual(expected);
  // Reopen in the second native window through real project ownership changes.
  await closeProject(first);
  await openFilePickerProject(second);
  await checkMenu(second);
  await closeProject(second);
  return expected;
}

async function checkWorkspace(first, second) {
  await expect(mode(first, "Duet")).toHaveAttribute("aria-selected", "true");
  await full(first);
  await expect(mode(first, "Duet")).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(() => workspacePreferences(second))
    .toEqual({ mode: "duet", chatLayout: "workspace" });
  await first.getByRole("button", { name: "Half", exact: true }).click();
  await expect
    .poll(() => workspacePreferences(second))
    .toEqual({ mode: "duet", chatLayout: "drawer" });
  await full(first);
}

async function checkScrollSync(first, second) {
  await select(first, "main.tex");
  await expect(sync(first, true)).toHaveAttribute("aria-pressed", "true");
  await sync(first, true).click();
  await expect(sync(first, false)).toHaveAttribute("aria-pressed", "false");
  await select(first, "other.tex");
  await expect(sync(first, true)).toBeVisible();
  await sync(first, true).click();
  await sync(first, false).click();
  await select(first, "README.md");
  await expect(sync(first, true)).toBeVisible();
  await sync(first, true).click();
  await select(first, "main.tex");
  await expect(sync(first, false)).toBeVisible();
  await closeProject(first);
  await openProject(first, projects[0]);
  await select(first, "main.tex");
  await expect(sync(first, false)).toBeVisible();

  await openProject(second, projects[1]);
  await select(second, "main.tex");
  await expect(sync(second, true)).toBeVisible();
  await sync(second, true).click();
  await expect
    .poll(
      async () => (await scrollPreferences(first))[projects[1]]?.["main.tex"],
    )
    .toBe(false);
  await select(first, "other.tex");
  await expect(sync(first, true)).toBeVisible();
  const expected = {
    [projects[0]]: { "main.tex": false, "other.tex": true, "README.md": false },
    [projects[1]]: { "main.tex": false },
  };
  assert.deepEqual(await scrollPreferences(first), expected);
  return expected;
}

try {
  for (const project of projects) {
    await fs.mkdir(project);
    for (const file of ["main.tex", "other.tex", "README.md"]) {
      await fs.writeFile(
        path.join(project, file),
        file.endsWith(".tex")
          ? "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n"
          : "# Notes\n\nHello\n",
      );
    }
  }
  await fs.mkdir(filesProject);
  for (const name of "ABCDEFGH") {
    await fs.writeFile(path.join(filesProject, `${name}.md`), `# ${name}\n`);
  }
  vite = await createServer({
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  const first = await launch();
  await first.evaluate(async () => {
    const { useSettingsStore } = await import(
      "/src/renderer/stores/settings-store.ts"
    );
    useSettingsStore.getState().setDefaultAutoCompile(false);
  });
  const second = await newWindow(first);
  const recentFiles = await checkRecentFiles(first, second);
  await openProject(first, projects[0]);
  const syncChoices = await checkScrollSync(first, second);
  await checkWorkspace(first, second);
  await expect(mode(second, "Duet")).toHaveAttribute("aria-selected", "true");
  await mode(second, "Artisan").click();
  await expect(mode(second, "Artisan")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await quit();

  const restarted = await launch();
  assert.deepEqual(await scrollPreferences(restarted), syncChoices);
  await expect.poll(() => history(restarted)).toEqual(recentFiles);
  await openFilePickerProject(restarted);
  await checkMenu(restarted);
  // Recency, as well as row order, must survive a complete application restart.
  await choose(restarted, "G");
  await restarted.getByRole("combobox", { name: "Choose file" }).click();
  await expect(
    restarted.getByRole("group", { name: "Recent files" }).getByRole("option"),
  ).toHaveText(["B.md", "A.md", "C.md", "F.md", "G.md"]);
  await restarted.keyboard.press("Escape");
  await closeProject(restarted);
  await openProject(restarted, projects[0]);
  await expect(mode(restarted, "Duet")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(layout(restarted)).toHaveAttribute(
    "data-chat-layout",
    "workspace",
  );
  await restarted.getByRole("button", { name: "Half", exact: true }).click();
  await expect(layout(restarted)).toHaveAttribute("data-chat-layout", "drawer");
  await select(restarted, "main.tex");
  await expect(sync(restarted, false)).toBeVisible();
  await select(restarted, "other.tex");
  await expect(sync(restarted, true)).toBeVisible();
  await select(restarted, "README.md");
  await expect(sync(restarted, false)).toBeVisible();
  await closeProject(restarted);
  await openProject(restarted, projects[1]);
  await expect(mode(restarted, "Artisan")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await select(restarted, "main.tex");
  await expect(sync(restarted, false)).toBeVisible();
  assert.deepEqual(errors, []);
  await quit();
  console.log(
    "Project modes, per-file scroll sync and recent file order survived window transfers and restart.",
  );
} finally {
  await app?.close();
  await vite?.close();
  await fs.rm(profile, { recursive: true, force: true });
}
