import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";

// A folder renamed outside the app is located again from Configure Project,
// and the project keeps its storage ID and history.
const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.realpath(
  await fs.mkdtemp(path.join(os.tmpdir(), "catalex-relocate-")),
);
const project = path.join(profile, "Old paper");
const renamed = path.join(profile, "Renamed paper");
await fs.mkdir(project);
await fs.writeFile(
  path.join(project, "main.tex"),
  "\\documentclass{article}\n\\begin{document}\nMoved project.\n\\end{document}\n",
);
const env = { ...process.env, CATALEX_USER_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.CATALEX_DEV_URL;
const launch = process.env.CATALEX_SMOKE_EXECUTABLE
  ? { executablePath: process.env.CATALEX_SMOKE_EXECUTABLE, args: [] }
  : { args: [desktopRoot] };
const app = await electron.launch({ ...launch, env, timeout: 30_000 });

try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  await page.evaluate(() =>
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    ),
  );
  await page.reload();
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
  const pickFolder = (folder) =>
    app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      });
    }, folder);

  await pickFolder(project);
  await page.getByTestId("welcome-new-project-trigger").click();
  await page
    .getByTestId("new-project-folder-box")
    .getByRole("button", { name: "Add Folder", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "New Project" })
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  await page.locator(".cm-content").first().waitFor();
  const storageId = await invoke("prepare_project_storage", {
    projectRoot: project,
  });
  await invoke("history_init", { projectRoot: project });
  // A snapshot needs a change since the project was opened.
  await fs.writeFile(
    path.join(project, "notes.md"),
    "Written before the move.\n",
  );
  await invoke("history_snapshot", {
    projectRoot: project,
    message: "Before the move",
  });

  const historyBefore = await invoke("history_list", {
    projectRoot: project,
    limit: 10,
    offset: 0,
  });

  // An open project cannot be moved.
  await assert.rejects(
    invoke("desktop:project:relocate", {
      from: project,
      to: profile,
      role: "author",
    }),
    /Close this project in every window/,
  );

  await page.getByRole("button", { name: "Close project" }).click();
  await page.getByTestId("welcome-layout").waitFor();
  await fs.rename(project, renamed);

  const row = page.locator('[data-project-role="author"]');
  await row.getByRole("button", { name: "Configure Old paper" }).click();
  const dialog = page.getByRole("dialog", { name: "Configure Project" });
  await pickFolder(renamed);
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(dialog.getByTestId("project-configure-details")).toContainText(
    renamed,
  );
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText(renamed);
  await expect(row).toContainText("Old paper");

  // The moved project opens with the same storage and its earlier history.
  await row.getByRole("button", { name: "Old paper" }).first().click();
  await page.locator(".cm-content").first().waitFor();
  assert.equal(
    await invoke("prepare_project_storage", { projectRoot: renamed }),
    storageId,
  );
  const history = await invoke("history_list", {
    projectRoot: renamed,
    limit: 10,
    offset: 0,
  });
  assert.ok(history.some((entry) => entry.message === "Before the move"));
  assert.deepEqual(
    history.map((entry) => entry.id),
    historyBefore.map((entry) => entry.id),
  );
  const inventory = await invoke("desktop:storage:list", {
    recentPaths: [renamed],
  });
  const stored = inventory.projects.filter((item) => item.role === "author");
  assert.deepEqual(
    stored.map((item) => [item.id, item.paths]),
    [[storageId, [renamed]]],
  );
  console.log(
    "Project relocation: open project refused; renamed folder located; storage ID and history kept.",
  );
} finally {
  await app.close();
  await fs.rm(profile, { recursive: true, force: true });
}
