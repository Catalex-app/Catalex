import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "vite";

// Clones a local repository through the New Project popup's Git source.
const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), "catalex-git-clone-"));
const source = path.join(profile, "source");
const clones = path.join(profile, "clones");
const config = path.join(profile, "gitconfig");
await fs.mkdir(source);
await fs.writeFile(path.join(source, "notes.md"), "Cloned project\n");
await fs.writeFile(config, "");
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: config,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};
for (const args of [
  ["init"],
  ["config", "user.name", "Test"],
  ["config", "user.email", "test@example.invalid"],
  ["add", "."],
  ["commit", "-m", "Initial"],
])
  execFileSync("git", args, { cwd: source, env: gitEnv, stdio: "pipe" });

let app;
let vite;
try {
  vite = await createServer({
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  const env = {
    ...gitEnv,
    CATALEX_USER_DATA_DIR: profile,
    CATALEX_DEV_URL: `http://127.0.0.1:${vite.httpServer.address().port}`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [desktopRoot], env });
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

  await page.getByTestId("welcome-new-project-trigger").click();
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog
    .getByRole("group", { name: "Project source" })
    .getByRole("button", { name: "Clone with Git", exact: true })
    .click();
  const repository = dialog.getByLabel("Repository URL");
  const clone = dialog.getByRole("button", {
    name: "Clone Project",
    exact: true,
  });
  await dialog.getByLabel("Local Path", { exact: true }).fill(clones);

  // A repository that cannot be reached reports Git's error and leaves no folder.
  await repository.fill(`file://${path.join(profile, "missing")}`);
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "missing",
  );
  await clone.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Failed to clone the repository",
  );
  await assert.rejects(fs.stat(path.join(clones, "missing")));

  // A password in the URL is refused before Git runs.
  await repository.fill("https://user:secret@example.invalid/owner/paper.git");
  await clone.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Remove the password or token",
  );

  await repository.fill(`git clone file://${source}`);
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "source",
  );
  await dialog.getByLabel("Name", { exact: true }).fill("paper");
  await clone.click();
  await expect(dialog).toBeHidden({ timeout: 20000 });
  assert.equal(
    await fs.readFile(path.join(clones, "paper", "notes.md"), "utf8"),
    "Cloned project\n",
  );
  await expect(page.locator('[data-sidebar-file-id="notes.md"]')).toBeVisible();
  const recent = await page.evaluate(async () => {
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    const [project] = useProjectStore.getState().recentProjects;
    return { name: project.name, role: project.role };
  });
  assert.deepEqual(recent, { name: "paper", role: "author" });
  console.log(
    "Git clone: unreachable and password URLs rejected; local repository cloned and opened.",
  );
} finally {
  await app?.close();
  await vite?.close();
  await fs.rm(profile, { recursive: true, force: true });
}
