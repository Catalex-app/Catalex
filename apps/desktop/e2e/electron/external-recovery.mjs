import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  openProject,
  reopen,
  runPackaged,
} from "./packaged-harness.mjs";

await runPackaged("external-recovery", async ({ root, launch, quit }) => {
  const project = path.join(root, "Manuscript");
  const file = path.join(project, "main.tex");
  const read = () => fs.readFile(file, "utf8");
  await fs.mkdir(project);
  await fs.writeFile(file, "First version.\n");
  const session = await launch();
  const { app, page } = session;
  await openProject(session, project);
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText("First version.");

  // Observe a real watcher round trip before making two edits to the same file.
  await page.evaluate((root) => {
    window.watchedFile = false;
    const stop = window.catalex.listen("project-files-changed", (change) => {
      if (
        change.projectRoot !== root ||
        !(change.rescan || change.paths.includes("main.tex"))
      )
        return;
      window.watchedFile = true;
      stop();
    });
  }, project);
  const clean = "External correction.\n";
  await fs.writeFile(file, clean);
  await expect(editor).toContainText("External correction.");
  await page.waitForFunction(() => window.watchedFile);

  async function prepend(text) {
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await editor.focus();
    await expect(editor).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.insertText(text);
    await expect(editor).toContainText(text.trimEnd());
  }
  const human = "Keep my contribution.\n";
  const external = "Conflicting disk version.\n";
  await prepend(human);
  assert.equal(await read(), clean);
  await fs.writeFile(file, external);
  const conflict = page.locator("[data-external-file-review]");
  await expect(conflict).toContainText("File changed on disk");
  assert.equal(await read(), external);
  await conflict.getByRole("button", { name: "Keep my version" }).click();
  await expect(conflict).toBeHidden();
  // The merge view also displays our text in a deleted chunk.
  await expect(editor.locator(".cm-deletedChunk")).toHaveCount(0);
  await expect(editor).not.toContainText(external.trimEnd());
  await expect(editor).toContainText("Keep my contribution.");
  assert.equal(await read(), human + clean);

  // No explicit Save. Quitting must flush the still-dirty editor.
  const final = "Last unsaved sentence.\n";
  await prepend(final);
  assert.equal(await read(), human + clean);
  await quit(app);
  assert.equal(await read(), final + human + clean);
  const restored = await launch();
  await reopen(restored.page, project);
  const recovered = restored.page.locator(".cm-content").first();
  await expect(recovered).toContainText("Last unsaved sentence.");
  await expect(recovered).toContainText("Keep my contribution.");
  await expect(
    restored.page.locator("[data-external-file-review]"),
  ).toHaveCount(0);
});
