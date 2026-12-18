import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  invoke,
  openProject,
  ready,
  reopen,
  runPackaged,
} from "./packaged-harness.mjs";

await runPackaged("window-sync", async ({ root, launch, quit }) => {
  const project = path.join(root, "Shared project");
  const alias = path.join(root, "Alias");
  const file = path.join(project, "main.tex");
  await fs.mkdir(project);
  await fs.symlink(project, alias, "dir");
  await fs.writeFile(file, "First paragraph.\n");
  const session = await launch();
  const { app, page } = session;
  await openProject(session, project);
  const content = (page) => page.locator(".cm-content").first();
  await expect(content(page)).toContainText("First paragraph.");
  const created = app.waitForEvent("window", { timeout: 15_000 });
  await invoke(page, "create_new_window");
  const second = await ready(await created);
  const row = second
    .locator("tr[data-project-path]")
    .filter({ hasText: "Shared project" });
  await expect(row).toHaveAttribute("data-occupied", "true");
  await expect(row.getByRole("button", { name: "Go to window" })).toBeEnabled();
  await expect(row.getByRole("button", { name: /Remove/ })).toBeDisabled();
  for (const folder of [project, alias]) {
    await assert.rejects(
      invoke(second, "desktop:project:acquire", { path: folder }),
      /open in another window/,
    );
  }

  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(second.locator("html")).toHaveClass(/\bdark\b/);

  // Use a separate chat record so the open project's own checkpointing cannot
  // mask a lost update. Verify the notification and the revision it exposes.
  const key = `catalex-project-chats:${path.join(root, "Other project")}`;
  await second.evaluate((key) => {
    window.workspaceChanged = false;
    const stop = window.catalex.listen("workspace-state-changed", (event) => {
      if (event.key === key) {
        window.workspaceChanged = true;
        stop();
      }
    });
  }, key);
  const value = JSON.stringify({ tabs: [], activeTabId: null });
  const revision = await invoke(page, "desktop:workspace-state:write", {
    key,
    value,
    revision: null,
  });
  await second.waitForFunction(() => window.workspaceChanged);
  const read = (page) => invoke(page, "desktop:workspace-state:read", { key });
  assert.deepEqual(await read(second), { value, revision });
  await assert.rejects(
    invoke(second, "desktop:workspace-state:write", {
      key,
      value: JSON.stringify({ tabs: [] }),
      revision: null,
    }),
    /changed in another window/,
  );

  await page.getByRole("button", { name: "More Editor view actions" }).click();
  const popped = page.waitForEvent("popup");
  await page
    .getByRole("menuitem", { name: "Pop out Editor", exact: true })
    .click();
  const panel = await ready(await popped);
  assert.equal(app.windows().length, 3);
  await expect(content(panel)).toContainText("First paragraph.");
  for (const [writer, reader, text] of [
    [panel, page, "Panel edit."],
    [page, panel, "Owner edit."],
  ]) {
    await content(writer).focus();
    await expect(content(writer)).toBeFocused();
    await writer.keyboard.press("ControlOrMeta+Home");
    await writer.keyboard.insertText(`${text}\n`);
    await expect(content(writer)).toContainText(text);
    await expect(content(reader)).toContainText(text);
  }
  const closed = panel.waitForEvent("close");
  await (await app.browserWindow(panel)).evaluate((win) => win.close());
  await closed;
  await page
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await expect(row).toHaveAttribute("data-occupied", "false");
  await reopen(second, project);
  await expect(content(second)).toContainText("Panel edit.");
  await quit(app);
  assert.equal(
    await fs.readFile(file, "utf8"),
    "Owner edit.\nPanel edit.\nFirst paragraph.\n",
  );
  const restored = await launch();
  assert.equal(restored.app.windows().length, 1);
  await expect(restored.page.locator("html")).toHaveClass(/\bdark\b/);
  assert.deepEqual(await read(restored.page), { value, revision });
  await reopen(restored.page, project);
  await expect(content(restored.page)).toContainText("Owner edit.");
});
