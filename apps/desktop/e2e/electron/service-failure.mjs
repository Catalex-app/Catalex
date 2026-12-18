import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  invoke,
  openProject,
  runPackaged,
} from "./packaged-harness.mjs";

function isolatedChild(app, service) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,comm="], {
    encoding: "utf8",
  });
  const matches = [];
  for (const row of rows.split("\n")) {
    const match = row.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (match && Number(match[2]) === app.process().pid && match[3] === service)
      matches.push(Number(match[1]));
  }
  assert.equal(
    matches.length,
    1,
    "Expected a single child running the isolated helper copy",
  );
  return matches[0];
}

await runPackaged("service-failure", async ({ root, bundle, launch, quit }) => {
  const service = path.join(root, "native", path.basename(bundle.service));
  // Include the executable-relative dynamic libraries from this exact bundle.
  await fs.cp(path.dirname(bundle.service), path.dirname(service), {
    recursive: true,
  });
  const project = path.join(root, "Pending changes");
  const file = path.join(project, "main.tex");
  const source = "Saved source.\n";
  const edit = "Unsaved manuscript change.";
  await fs.mkdir(project);
  await fs.writeFile(file, source);
  const session = await launch({ service });
  const { app, page } = session;
  await app.evaluate(({ dialog }) => {
    globalThis.closeTest = { failures: [], prompts: [], response: 0 };
    dialog.showErrorBox = (title, content) =>
      globalThis.closeTest.failures.push({ title, content });
    dialog.showMessageBox = async (_win, options) => {
      globalThis.closeTest.prompts.push(options);
      return {
        response: globalThis.closeTest.response,
        checkboxChecked: false,
      };
    };
  });
  await openProject(session, project);
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText("Saved source.");
  await editor.focus();
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.insertText(`${edit}\n`);
  await expect(editor).toContainText(edit);
  assert.equal(await fs.readFile(file, "utf8"), source);
  process.kill(isolatedChild(app, service), "SIGKILL");
  const status = () => app.evaluate(() => globalThis.closeTest);
  await expect
    .poll(async () => (await status()).failures)
    .toMatchObject([
      {
        title: `${bundle.productName} service stopped`,
        content: expect.stringContaining(
          "Unsaved editor content remains in the window.",
        ),
      },
    ]);
  await assert.rejects(
    invoke(page, "prepare_project_storage", { projectRoot: project }),
    /Native service is unavailable/,
  );

  // Let the real close handler try to save. Stay open must retain the buffer.
  await (await app.browserWindow(page)).evaluate((win) => win.close());
  await expect
    .poll(async () => (await status()).prompts)
    .toMatchObject([
      {
        title: "Close without saving?",
        buttons: ["Stay open", "Close anyway"],
        defaultId: 0,
        cancelId: 0,
        message: expect.stringContaining("unsaved manuscript"),
      },
    ]);
  assert.equal(app.windows().length, 1);
  await expect(editor).toContainText(edit);
  assert.equal(await fs.readFile(file, "utf8"), source);
  await app.evaluate(() => {
    globalThis.closeTest.response = 1;
  });
  await quit(app);
  assert.equal(await fs.readFile(file, "utf8"), source);
});
