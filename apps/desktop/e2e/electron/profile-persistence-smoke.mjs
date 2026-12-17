import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, ready, runPackaged } from "./packaged-harness.mjs";

await runPackaged("profile", async ({ root, bundle, launch, quit }) => {
  const { app, page, env } = await launch();
  await expect(page).toHaveTitle(
    `${bundle.productName} | LaTeX Writing Workspace`,
  );
  const project = path.join(root, "Remembered project");
  await fs.mkdir(project);
  await page.evaluate((project) => {
    const settings = JSON.parse(
      localStorage.getItem("catalex-settings") ?? '{"state":{},"version":21}',
    );
    settings.state.editorFontSize = 19;
    localStorage.setItem("catalex-settings", JSON.stringify(settings));
    localStorage.setItem(
      "catalex-projects",
      JSON.stringify({
        version: 0,
        state: {
          recentProjects: [
            {
              path: project,
              name: "Remembered project",
              lastOpened: Date.now(),
            },
          ],
          sidebarWidthsByProject: { [project]: 310 },
          lastProjectFolder: project,
        },
      }),
    );
  }, project);
  await page.reload();
  await ready(page);
  await expect(
    page.getByText("Remembered project", { exact: true }),
  ).toBeVisible();
  // The same profile must exit before opening storage. A different one can
  // run concurrently and may not see the remembered project.
  for (const duplicateEnv of [
    env,
    { ...env, CATALEX_DEV_URL: "http://127.0.0.1:1" },
  ]) {
    await promisify(execFile)(bundle.executablePath, [], {
      env: duplicateEnv,
      timeout: 15_000,
      killSignal: "SIGKILL",
    });
    assert.equal(app.windows().length, 1);
  }
  const independent = await launch({
    userData: path.join(root, "independent"),
  });
  await expect(
    independent.page.getByText("Remembered project", { exact: true }),
  ).toHaveCount(0);
  await quit(independent.app);
  await quit(app, true);

  for (let pass = 0; pass < 2; pass++) {
    const { app, page } = await launch();
    await expect(
      page.getByText("Remembered project", { exact: true }),
    ).toBeVisible();
    const saved = await page.evaluate(() => ({
      settings: JSON.parse(localStorage.getItem("catalex-settings")),
      projects: JSON.parse(localStorage.getItem("catalex-projects")),
    }));
    assert.equal(saved.settings.state.editorFontSize, 19);
    assert.equal(saved.projects.state.recentProjects[0].path, project);
    assert.equal(saved.projects.state.sidebarWidthsByProject[project], 310);
    await quit(app);
  }
  console.log(
    "Profile isolation, installed and dev duplicate launches, recents and settings passed.",
  );
});
