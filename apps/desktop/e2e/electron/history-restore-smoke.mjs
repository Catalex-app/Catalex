import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";
import { createServer } from "vite";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "catalex-history-restore-"),
);
const project = path.join(profile, "Project");
await fs.mkdir(project);
await fs.writeFile(path.join(project, "notes.md"), "Original version\n");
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
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.catalex));
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  return page;
}

async function checkLabels(page, first, second) {
  async function invoke(command, args = {}) {
    return page.evaluate(
      async ({ command, args }) => {
        const response = await window.catalex.invoke(command, args);
        if ("error" in response)
          throw new Error(JSON.stringify(response.error));
        return response.result;
      },
      { command, args },
    );
  }
  const projectArgs = { projectRoot: project };
  async function listHistory() {
    return invoke("history_list", { ...projectArgs, limit: 100, offset: 0 });
  }
  const label = "First draft / 初稿 ✨";
  for (const snapshotId of [first, second, second])
    await invoke("history_add_label", { ...projectArgs, snapshotId, label });
  assert.deepEqual(await invoke("history_label_counts", projectArgs), {
    [label]: 2,
  });
  await assert.rejects(
    invoke("history_add_label", {
      ...projectArgs,
      snapshotId: first,
      label: " Agent ",
    }),
  );
  const other = path.join(profile, "Other project");
  await fs.mkdir(other);
  await fs.writeFile(path.join(other, "main.tex"), "other");
  await invoke("history_init", { projectRoot: other });
  assert.deepEqual(
    await invoke("history_label_counts", { projectRoot: other }),
    {},
  );
  await app.close();
  app = undefined;
  page = await launch();
  assert.deepEqual(await invoke("history_label_counts", projectArgs), {
    [label]: 2,
  });
  await invoke("history_remove_label", {
    ...projectArgs,
    snapshotId: first,
    label,
  });
  assert.deepEqual(await invoke("history_label_counts", projectArgs), {
    [label]: 1,
  });
  assert.deepEqual(
    (await listHistory()).find((item) => item.id === second).labels,
    [label],
  );
  await invoke("history_remove_label", {
    ...projectArgs,
    snapshotId: second,
    label,
  });
  assert.deepEqual(await invoke("history_label_counts", projectArgs), {});
}

try {
  vite = await createServer({
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  const page = await launch();
  const result = await page.evaluate(async (root) => {
    const { useDocumentStore: docs } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    const { useHistoryStore: history } = await import(
      "/src/renderer/stores/history-store.ts"
    );
    const { invoke } = await import("/src/renderer/lib/desktop/core.ts");
    await docs.getState().openProject(root);
    await history.getState().init(root);
    await history.getState().loadSnapshots(root);
    const original = history.getState().snapshots[0];
    const file = docs
      .getState()
      .files.find((file) => file.relativePath === "notes.md");
    docs.getState().setActiveFile(file.id);
    docs.getState().updateFileContent("notes.md", "Later saved version\n");
    await docs.getState().saveCurrentFile();
    const later = history.getState().snapshots[0];
    docs
      .getState()
      .updateFileContent("notes.md", "Unsaved work before restore\n");
    await history.getState().restoreSnapshot(root, original.id);
    const snapshots = history.getState().snapshots;
    const before = snapshots.find((item) =>
      item.message.startsWith("[before-restore]"),
    );
    const captured =
      before &&
      (await invoke("history_file_at", {
        projectRoot: root,
        snapshotId: before.id,
        filePath: "notes.md",
      }));
    const restored = docs
      .getState()
      .files.find((file) => file.relativePath === "notes.md")?.content;
    if (before) await history.getState().restoreSnapshot(root, before.id);
    const recovered = docs
      .getState()
      .files.find((file) => file.relativePath === "notes.md")?.content;
    return {
      snapshots,
      original: original.id,
      later: later.id,
      captured,
      restored,
      recovered,
    };
  }, project);
  assert.equal(result.snapshots.length, 4);
  assert.equal(result.snapshots[2].id, result.later);
  assert.equal(result.snapshots[3].id, result.original);
  assert.equal(result.captured, "Unsaved work before restore\n");
  assert.equal(result.restored, "Original version\n");
  assert.equal(result.recovered, "Unsaved work before restore\n");
  assert.equal(
    await fs.readFile(path.join(project, "notes.md"), "utf8"),
    result.recovered,
  );
  await checkLabels(page, result.original, result.later);
  console.log(
    "History restoration, unsaved recovery and project labels across restart passed.",
  );
} finally {
  if (app) await app.close();
  if (vite) await vite.close();
  await fs.rm(profile, { recursive: true, force: true });
}
