import assert from "node:assert/strict";
import { once } from "node:events";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import branding from "../../../../branding.json" with { type: "json" };

const desktop = fileURLToPath(new URL("../..", import.meta.url));
const artifacts = path.resolve(desktop, "../../output/playwright/electron");
export const expect = baseExpect.configure({ timeout: 10_000 });
export const examplePdf = path.join(
  desktop,
  "public/examples/paper-standard/main.pdf",
);

export function packagedPaths(env = process.env) {
  const { productName, namespace } = branding;
  const executablePath = path.resolve(
    env.CATALEX_TEST_EXECUTABLE ||
      env.CATALEX_SMOKE_EXECUTABLE ||
      path.join(
        desktop,
        "release",
        process.arch === "arm64" ? "mac-arm64" : "mac",
        `${productName}.app/Contents/MacOS`,
        productName,
      ),
  );
  const resources = path.resolve(path.dirname(executablePath), "../Resources");
  return {
    productName,
    executablePath,
    resources,
    service: path.join(resources, "native", `${namespace}-desktop`),
  };
}

export async function checkBundle(paths = packagedPaths()) {
  await fs.access(paths.executablePath, constants.X_OK);
  await fs.access(paths.service, constants.X_OK);
  for (const resource of [
    "app.asar",
    "claude-bridge/index.mjs",
    `${branding.namespace}/skills/catalex-guide/SKILL.md`,
    `${branding.namespace}/skills/review-document/SKILL.md`,
    `${branding.namespace}/skills/catalex-verify-latex/SKILL.md`,
  ]) {
    const info = await fs.stat(path.join(paths.resources, resource));
    assert.ok(info.isFile() && info.size, resource);
  }
  return paths;
}

export async function ready(page) {
  page.setDefaultTimeout(15_000);
  await page.waitForFunction(
    () => window.catalex && document.querySelector("#root")?.children.length,
  );
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  const url = new URL(page.url());
  assert.equal(url.protocol, "catalex:");
  assert.equal(url.host, "app");
  return page;
}

export async function returningUser(page) {
  const changed = await page.evaluate(() => {
    if (
      JSON.parse(localStorage.getItem("catalex-onboarding") ?? "null")?.state
        ?.completed
    )
      return false;
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({
        state: { completed: true, step: 3 },
        version: 0,
      }),
    );
    // These journeys exercise file and workspace boundaries without invoking
    // a TeX distribution or a provider. Keep all other persisted preferences.
    const settings = JSON.parse(
      localStorage.getItem("catalex-settings") ?? '{"state":{},"version":0}',
    );
    settings.state.defaultAutoCompile = false;
    settings.state.enabledProviders = {
      claude: false,
      codex: false,
      pi: false,
      antigravity: false,
    };
    localStorage.setItem("catalex-settings", JSON.stringify(settings));
    return true;
  });
  if (changed) {
    await page.reload();
    await ready(page);
  }
  await expect(page.getByTestId("welcome-layout")).toBeVisible();
}

export async function invoke(page, command, args = {}) {
  const reply = await bounded(
    page.evaluate(({ command, args }) => window.catalex.invoke(command, args), {
      command,
      args,
    }),
    command,
  );
  if ("error" in reply)
    throw new Error(`${command}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

export async function dialogs(app, { folder, save }) {
  await app.evaluate(
    ({ dialog }, { folder, save }) => {
      if (folder)
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [folder],
        });
      if (save)
        dialog.showSaveDialog = async () => ({
          canceled: false,
          filePath: save,
        });
    },
    { folder, save },
  );
}

export async function openProject({ app, page }, project, role = "author") {
  await dialogs(app, { folder: project });
  await page.getByTestId("welcome-new-project-trigger").click();
  const dialog = page.getByTestId("new-project-dialog");
  await dialog.getByRole("button", { name: "Add Folder", exact: true }).click();
  await expect(dialog.getByTestId("new-project-folder-box")).toContainText(
    project,
  );
  if (role === "reviewer")
    await dialog
      .getByRole("group", { name: "Role" })
      .getByRole("button", { name: /^Reviewer/ })
      .click();
  await dialog
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  if (role === "reviewer") await page.getByTestId("reviewer-project").waitFor();
}

export async function reopen(page, project) {
  await page
    .getByTestId("welcome-layout")
    .getByText(path.basename(project), { exact: true })
    .first()
    .click();
}

async function bounded(promise, label, ms = 20_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function closeAfterFailure(app) {
  const child = app.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  try {
    await bounded(Promise.all([app.close(), exited]), "Failure cleanup", 5000);
  } catch {
    // Restrict the fallback to the exact Electron instance we launched.
    child.kill("SIGKILL");
    await bounded(exited, "Electron exit", 5000);
  }
}

async function capture(app, name) {
  await fs.mkdir(artifacts, { recursive: true });
  await Promise.all(
    app.windows().map((page, index) =>
      page
        .screenshot({
          path: path.join(artifacts, `${name}-${index}.png`),
          timeout: 3000,
        })
        .catch((error) =>
          console.warn("Could not capture window:", error.message),
        ),
    ),
  );
}

export async function runPackaged(name, journey) {
  const bundle = await checkBundle();
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), `catalex-${name}-`)),
  );
  const profile = path.join(root, "profile");
  const apps = new Set();
  const errors = [];
  async function launch({
    userData = profile,
    firstRun = false,
    service,
  } = {}) {
    await fs.mkdir(userData, { recursive: true });
    const env = {
      ...process.env,
      HOME: root,
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      XDG_DATA_HOME: path.join(root, "data"),
      CATALEX_USER_DATA_DIR: userData,
      CATALEX_TEST_BACKGROUND_WINDOWS: "1",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.CATALEX_DEV_URL;
    delete env.CATALEX_TEST_QUERY;
    delete env.CATALEX_SERVICE_PATH;
    delete env.CODEX_HOME;
    delete env.CLAUDE_CONFIG_DIR;
    delete env.PI_CODING_AGENT_DIR;
    if (service) env.CATALEX_SERVICE_PATH = service;
    const app = await electron.launch({
      executablePath: bundle.executablePath,
      args: [],
      env,
      colorScheme: null,
      timeout: 30_000,
    });
    apps.add(app);
    app.context().on("weberror", (event) => errors.push(event.error().message));
    const page = await ready(await app.firstWindow({ timeout: 30_000 }));
    assert.deepEqual(
      await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        profile: app.getPath("userData"),
        name: app.getName(),
      })),
      { packaged: true, profile: userData, name: branding.productName },
    );
    if (!firstRun) await returningUser(page);
    return { app, page, env };
  }
  async function quit(app, windowOnly = false) {
    assert.deepEqual(errors, [], "No uncaught renderer exceptions");
    if (process.env.CATALEX_SAVE_SHOTS === "1") await capture(app, name);
    const child = app.process();
    const closed = app.waitForEvent("close", { timeout: 20_000 });
    await bounded(
      Promise.all([
        closed,
        app.evaluate(({ app, BrowserWindow }, windowOnly) => {
          setImmediate(() =>
            windowOnly ? BrowserWindow.getAllWindows()[0].close() : app.quit(),
          );
        }, windowOnly),
      ]),
      "Electron quit",
    );
    apps.delete(app);
    assert.equal(child.exitCode, 0, "Electron exited normally");
  }
  try {
    await journey({ root, profile, bundle, launch, quit });
    for (const app of apps) await quit(app);
    assert.deepEqual(errors, [], "No uncaught renderer exceptions");
  } catch (error) {
    for (const app of apps)
      await capture(app, `${name}-failure`).catch(console.warn);
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([...apps].map(closeAfterFailure));
    for (const result of cleanup)
      if (result.status === "rejected") console.error(result.reason);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
