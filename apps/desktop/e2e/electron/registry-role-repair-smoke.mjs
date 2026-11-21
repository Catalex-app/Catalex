import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";

// A build without project roles rewrites the registry and drops them. The
// Reviewer project must still be recognised and reopened, not replaced.
const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.realpath(
  await fs.mkdtemp(path.join(os.tmpdir(), "catalex-role-repair-")),
);
const project = path.join(profile, "Reviewed paper");
await fs.mkdir(project);
await fs.copyFile(
  path.join(desktopRoot, "public/examples/paper-standard/main.pdf"),
  path.join(project, "paper.pdf"),
);
const registryPath = path.join(profile, "data", "project-registry.json");
const env = { ...process.env, CATALEX_USER_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.CATALEX_DEV_URL;
const launch = process.env.CATALEX_SMOKE_EXECUTABLE
  ? { executablePath: process.env.CATALEX_SMOKE_EXECUTABLE, args: [] }
  : { args: [desktopRoot] };

async function start() {
  const app = await electron.launch({ ...launch, env, timeout: 30_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  const invoke = (command, args) =>
    page.evaluate(
      async ({ command, args }) => {
        const response = await window.catalex.invoke(command, args);
        if (response.error) throw new Error(response.error);
        return response.result;
      },
      { command, args },
    );
  const reviewers = async () =>
    (await invoke("desktop:storage:list", { recentPaths: [project] })).projects
      .filter((item) => item.role === "reviewer")
      .map((item) => [item.id, item.duplicate]);
  return { app, page, reviewers };
}

let session = await start();
try {
  await session.page.evaluate(() =>
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    ),
  );
  await session.page.reload();
  await session.page.locator("#loading-screen").waitFor({ state: "hidden" });
  await session.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, project);
  await session.page.getByTestId("welcome-new-project-trigger").click();
  const popup = session.page.getByRole("dialog", { name: "New Project" });
  await popup.getByRole("button", { name: "Add Folder", exact: true }).click();
  await popup
    .getByRole("group", { name: "Role" })
    .getByRole("button", { name: /^Reviewer/ })
    .click();
  await popup
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  await session.page.getByTestId("reviewer-project").waitFor();
  // Storage cannot be listed from a Reviewer window, so read the registry.
  const registered = async () =>
    JSON.parse(await fs.readFile(registryPath, "utf8"))
      .projects.filter((entry) => entry.role === "reviewer")
      .map((entry) => entry.id);
  const reviewerIds = await registered();
  assert.equal(reviewerIds.length, 1);
  const before = [[reviewerIds[0], false]];
  await session.app.close();

  // What a build without roles leaves behind: only IDs and paths.
  const registry = JSON.parse(await fs.readFile(registryPath, "utf8"));
  assert.ok(registry.projects.some((entry) => entry.role === "reviewer"));
  for (const entry of registry.projects) delete entry.role;
  await fs.writeFile(registryPath, JSON.stringify(registry));

  session = await start();
  // Storage lists the project as a Reviewer project instead of failing.
  assert.deepEqual(await session.reviewers(), before);
  await session.page
    .locator('[data-project-role="reviewer"]')
    .getByRole("button", { name: "Reviewed paper" })
    .first()
    .click();
  await session.page.getByTestId("reviewer-project").waitFor();
  // The same Reviewer project opened; no new one was created for the folder.
  await expect.poll(registered).toEqual(reviewerIds);
  assert.equal(
    JSON.parse(await fs.readFile(registryPath, "utf8")).projects.length,
    registry.projects.length,
  );
  console.log(
    "Registry role repair: roles dropped from the registry; the Reviewer project was listed, reopened and re-registered.",
  );
} finally {
  await session.app.close().catch(() => {});
  await fs.rm(profile, { recursive: true, force: true });
}
