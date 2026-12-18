import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  invoke,
  openProject,
  reopen,
  runPackaged,
} from "./packaged-harness.mjs";

await runPackaged("comment-rename", async ({ root, launch, quit }) => {
  const projectRoot = path.join(root, "Annotated paper");
  const from = "main.tex";
  const to = "paper.tex";
  const passage = "Evidence";
  const text = "Include the confidence interval.";
  const source = `${passage} for the main result.\nA second sentence.\n`;
  await fs.mkdir(projectRoot);
  await fs.writeFile(path.join(projectRoot, from), source);
  const session = await launch();
  const { app, page } = session;
  await openProject(session, projectRoot);
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText(passage);
  await editor.focus();
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < passage.length; i++)
    await page.keyboard.press("Shift+ArrowRight");
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe(passage);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const input = page.getByRole("textbox", {
    name: "Comment text",
    exact: true,
  });
  await input.fill(text);
  await input.press("Enter");
  const snapshot = (page) =>
    invoke(page, "read_project_comments_anchored", { projectRoot });
  await expect
    .poll(async () => (await snapshot(page)).files[from]?.[0]?.text)
    .toBe(text);
  const [original] = (await snapshot(page)).files[from];
  assert.equal(source.slice(original.from, original.to), passage);
  assert.ok(original.id);

  await page
    .locator('[data-sidebar-file-id="main.tex"]')
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Rename" });
  await dialog.getByRole("textbox").fill(to);
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(
    page.locator('[data-sidebar-file-id="paper.tex"]'),
  ).toBeVisible();

  async function verify(page) {
    await expect(page.locator(".cm-inlineCommentCard")).toContainText(text);
    await assert.rejects(fs.stat(path.join(projectRoot, from)), {
      code: "ENOENT",
    });
    assert.equal(await fs.readFile(path.join(projectRoot, to), "utf8"), source);
    const { files } = await snapshot(page);
    assert.equal(files[from], undefined);
    assert.equal(files[to].length, 1);
    const [comment] = files[to];
    assert.equal(comment.id, original.id);
    assert.equal(comment.text, text);
    assert.equal(source.slice(comment.from, comment.to), passage);
    assert.match(comment.anchorRevision, /^[a-f0-9]{40}$/);
  }
  await verify(page);
  await quit(app);
  const restored = await launch();
  await reopen(restored.page, projectRoot);
  await verify(restored.page);
});
