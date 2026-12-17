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

await runPackaged("draft-review", async ({ root, launch, quit }) => {
  const projectRoot = path.join(root, "Study");
  const manuscript = path.join(projectRoot, "main.tex");
  const notes = path.join(projectRoot, "notes.md");
  const base =
    "Study of 10 samples.\n\nMethods are unchanged.\n\nPreliminary result.\n";
  const human = base.replace("10 samples", "20 samples");
  const edit = (text) =>
    text.replace("Preliminary result", "Replicated result");
  const humanNote = "Do not publish patient identifiers.\n";
  await fs.mkdir(projectRoot);
  await fs.writeFile(manuscript, base);
  await fs.writeFile(notes, "Review identifiers.\n");
  const session = await launch();
  const { app, page } = session;
  await openProject(session, projectRoot);
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText("10 samples");
  const { sessionId, candidateRoot } = await invoke(
    page,
    "prepare_agent_workspace",
    {
      projectRoot,
      tabId: "draft-review",
      sharedSessionId: null,
      mode: "ask",
      dirtyBuffers: [],
    },
  );
  const target = { projectRoot, sessionId };
  // Only the provider's file edits are synthetic. The private Git worktree,
  // three-way preview and revision-checked settlement all use the Rust service.
  assert.ok(candidateRoot.startsWith(root + path.sep));
  assert.notEqual(candidateRoot, projectRoot);
  await fs.writeFile(path.join(candidateRoot, "main.tex"), edit(base));
  await fs.writeFile(
    path.join(candidateRoot, "notes.md"),
    "Publish identifiers.\n",
  );
  await editor.fill(human.trimEnd());
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => fs.readFile(manuscript, "utf8")).toBe(human);
  await fs.writeFile(notes, humanNote);

  await invoke(page, "reconcile_agent_workspace", {
    ...target,
    outcome: "success",
  });
  const plan = await invoke(page, "preview_agent_workspace", {
    ...target,
    decisions: [],
  });
  assert.equal(plan.changes.length, 2);
  const accepted = plan.changes.find(
    (change) => change.filePath === "main.tex",
  );
  const rejected = plan.changes.find(
    (change) => change.filePath === "notes.md",
  );
  assert.equal(plan.currentContents[accepted.id], human);
  assert.equal(plan.mergedContents[accepted.id], edit(human));
  assert.ok(plan.conflicts.some(({ changeId }) => changeId === rejected.id));
  assert.equal(plan.currentContents[rejected.id], humanNote);
  assert.equal(await fs.readFile(manuscript, "utf8"), human);
  const result = await invoke(page, "apply_agent_workspace", {
    ...target,
    expectedSourceRevision: plan.sourceRevision,
    expectedProjectRevision: plan.projectRevision,
    decisions: [accepted, rejected].map((change) => ({
      changeId: change.id,
      proposalRevision: change.proposalRevision,
      accept: change === accepted,
    })),
  });
  assert.equal(result.applied, true);
  assert.deepEqual(result.changedPaths, ["main.tex"]);
  assert.ok(!result.remainingPreview);
  await expect(editor).toContainText("Replicated result.");
  await quit(app);
  const restored = await launch();
  assert.deepEqual(
    await invoke(restored.page, "list_agent_workspaces", { projectRoot }),
    [],
  );
  await assert.rejects(fs.stat(candidateRoot), { code: "ENOENT" });
  assert.equal(await fs.readFile(manuscript, "utf8"), edit(human));
  assert.equal(await fs.readFile(notes, "utf8"), humanNote);
  await reopen(restored.page, projectRoot);
  await expect(restored.page.locator(".cm-content").first()).toContainText(
    "20 samples",
  );
});
