import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

// Start Vite separately and build electron:build plus the native service first.
const desktop = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "catalex-reviewer-opening-"),
);
const source = path.join(profile, "Paper project");
const output = path.resolve(
  desktop,
  "../../output/playwright/electron/reviewer-opening",
);
await fs.mkdir(source);
await fs.mkdir(output, { recursive: true });
await fs.copyFile(
  path.join(desktop, "public/examples/paper-standard/main.pdf"),
  path.join(source, "paper.pdf"),
);
await fs.copyFile(
  path.join(source, "paper.pdf"),
  path.join(source, "supplement.pdf"),
);
await fs.writeFile(path.join(source, "notes.md"), "# Supporting notes\n");
const original = await fs.readFile(path.join(source, "paper.pdf"));
const env = {
  ...process.env,
  CATALEX_USER_DATA_DIR: profile,
  CATALEX_DEV_URL: process.env.CATALEX_DEV_URL ?? "http://127.0.0.1:5173",
  CATALEX_SERVICE_PATH: path.join(
    desktop,
    "backend/target/release/catalex-desktop",
  ),
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
async function ready(page) {
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(
    () => window.catalex && document.querySelector("#root")?.children.length,
  );
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  return page;
}
async function launch() {
  app = await electron.launch({ args: [desktop], env, timeout: 30000 });
  return ready(await app.firstWindow());
}
async function rpc(page, command, args = {}) {
  const reply = await page.evaluate(
    ({ command, args }) => window.catalex.invoke(command, args),
    { command, args },
  );
  if ("error" in reply) throw new Error(String(reply.error));
  return reply.result;
}
async function openReviewer(page) {
  const next = app.waitForEvent("window");
  await rpc(page, "desktop:reviewer:open", { path: source });
  return ready(await next);
}
try {
  let main = await launch();
  await main.evaluate(() => {
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    );
  });
  await main.reload();
  await ready(main);
  await main
    .getByTestId("welcome-new-project-menu-trigger")
    .waitFor({ state: "visible" });
  await app.evaluate(({ dialog }, source) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [source],
    });
  }, source);
  await main.getByTestId("welcome-new-project-menu-trigger").click();
  await main.getByRole("menuitem", { name: "Open Folder" }).click();
  await main
    .getByRole("dialog", { name: "Open project as" })
    .waitFor({ state: "visible" });
  await main.screenshot({ path: path.join(output, "role-dialog.png") });
  const next = app.waitForEvent("window");
  await main.getByRole("button", { name: "Reviewer", exact: true }).click();
  let reviewer = await ready(await next);
  await reviewer
    .getByRole("heading", { name: "Choose the main paper" })
    .waitFor({ state: "visible" });
  await reviewer.screenshot({
    path: path.join(output, "choose-main-paper.png"),
  });
  await reviewer.getByRole("combobox", { name: "Main PDF" }).click();
  await reviewer
    .getByRole("option", { name: "paper.pdf", exact: true })
    .click();
  await reviewer
    .getByRole("button", { name: "Open paper", exact: true })
    .click();
  await reviewer
    .getByRole("combobox", { name: "View PDF" })
    .waitFor({ state: "visible" });
  assert.equal(
    await reviewer.getByRole("combobox", { name: "View PDF" }).innerText(),
    "paper.pdf",
  );
  await reviewer
    .locator("canvas[data-pdf-page-canvas][data-pdf-rendered-scale]")
    .first()
    .waitFor({ state: "visible", timeout: 30000 });
  await reviewer.screenshot({ path: path.join(output, "reviewer-pdf.png") });
  const firstContext = await rpc(reviewer, "desktop:reviewer:context");
  const authorToken = await rpc(main, "desktop:project:acquire", {
    path: source,
  });
  const owners = await rpc(main, "desktop:project:owners", {
    paths: [source],
    projects: [{ path: source }, { path: source, role: "reviewer" }],
  });
  assert.equal(
    owners[source],
    await main.evaluate(() => window.catalex.windowId),
  );
  assert.equal(
    owners[`reviewer:${source}`],
    await reviewer.evaluate(() => window.catalex.windowId),
  );
  const save = (title) => ({
    projectPath: source,
    sharedSessionId: "same-id",
    title,
    lastProvider: "claude",
    providerSessionIds: {},
    messages: [],
  });
  await rpc(main, "save_shared_session", save("Author discussion"));
  await rpc(reviewer, "save_shared_session", save("Review discussion"));
  for (const page of [main, reviewer])
    await page.evaluate(() => {
      window.__reviewerCommentEvents = [];
      window.catalex.listen("catalex-comments-changed", (payload) =>
        window.__reviewerCommentEvents.push(payload.patch.after?.text),
      );
    });
  const comment = (text) => ({
    projectRoot: source,
    patch: {
      filePath: "notes.md",
      id: "comment-shared-id",
      before: null,
      after: { id: "comment-shared-id", from: 0, to: 1, line: 1, text },
    },
  });
  await rpc(main, "update_project_comment", comment("Author annotation"));
  await rpc(reviewer, "update_project_comment", comment("Reviewer annotation"));
  await main.waitForFunction(() =>
    window.__reviewerCommentEvents.includes("Author annotation"),
  );
  await reviewer.waitForFunction(() =>
    window.__reviewerCommentEvents.includes("Reviewer annotation"),
  );
  assert.deepEqual(await main.evaluate(() => window.__reviewerCommentEvents), [
    "Author annotation",
  ]);
  assert.deepEqual(
    await reviewer.evaluate(() => window.__reviewerCommentEvents),
    ["Reviewer annotation"],
  );
  assert.equal(
    (await rpc(main, "read_project_comments", { projectRoot: source }))[
      "notes.md"
    ][0].text,
    "Author annotation",
  );
  assert.equal(
    (await rpc(reviewer, "read_project_comments", { projectRoot: source }))[
      "notes.md"
    ][0].text,
    "Reviewer annotation",
  );
  const checkpoint = (label) => ({ version: 1, tabs: [], activeTabId: label });
  await rpc(main, "desktop:chat:checkpoint-save", {
    projectRoot: source,
    snapshot: checkpoint("author"),
  });
  // Session directories also own the host's transcript checkpoints.
  assert.notEqual(
    (await rpc(main, "project_session_storage", { projectRoot: source }))
      .sessionsDir,
    (await rpc(reviewer, "project_session_storage", { projectRoot: source }))
      .sessionsDir,
  );
  assert.equal(
    (await rpc(main, "list_shared_sessions", { projectPath: source }))[0].title,
    "Author discussion",
  );
  assert.equal(
    (await rpc(reviewer, "list_shared_sessions", { projectPath: source }))[0]
      .title,
    "Review discussion",
  );
  await main.evaluate(() =>
    localStorage.setItem("role-isolation-probe", "author"),
  );
  assert.equal(
    await reviewer.evaluate(() => localStorage.getItem("role-isolation-probe")),
    null,
  );
  const denied = await reviewer.evaluate(() =>
    window.catalex.invoke("__register_reviewer_context", { projectRoot: "/" }),
  );
  assert.match(String(denied.error), /Unknown desktop operation/);
  const sourceWrite = await reviewer.evaluate(
    (source) =>
      window.catalex.invoke("desktop:fs:writeTextFile", {
        path: `${source}/notes.md`,
        contents: "overwrite",
      }),
    source,
  );
  assert.match(String(sourceWrite.error), /read-only/);
  await reviewer.getByRole("combobox", { name: "View PDF" }).click();
  await reviewer
    .getByRole("option", { name: "supplement.pdf", exact: true })
    .click();
  assert.equal(
    (await rpc(reviewer, "desktop:reviewer:context")).project.review.mainPdf,
    "paper.pdf",
  );
  const closed = reviewer.waitForEvent("close");
  await reviewer
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await closed;
  reviewer = await openReviewer(main);
  await reviewer
    .getByRole("combobox", { name: "View PDF" })
    .waitFor({ state: "visible" });
  assert.deepEqual(
    (await rpc(reviewer, "desktop:reviewer:context")).project.review,
    firstContext.project.review,
  );
  await rpc(main, "desktop:project:release", { token: authorToken });
  await app.close();
  main = await launch();
  reviewer = await openReviewer(main);
  await reviewer
    .getByRole("combobox", { name: "View PDF" })
    .waitFor({ state: "visible" });
  assert.equal(
    await reviewer.getByRole("combobox", { name: "View PDF" }).innerText(),
    "paper.pdf",
  );
  assert.deepEqual(
    (await rpc(reviewer, "desktop:reviewer:context")).project.review,
    firstContext.project.review,
  );
  assert.equal(
    (await rpc(reviewer, "list_shared_sessions", { projectPath: source }))[0]
      .title,
    "Review discussion",
  );
  assert.equal(
    (await rpc(main, "list_shared_sessions", { projectPath: source }))[0].title,
    "Author discussion",
  );
  assert.equal(
    (await rpc(main, "read_project_comments", { projectRoot: source }))[
      "notes.md"
    ][0].text,
    "Author annotation",
  );
  assert.equal(
    (await rpc(reviewer, "read_project_comments", { projectRoot: source }))[
      "notes.md"
    ][0].text,
    "Reviewer annotation",
  );
  assert.deepEqual(await fs.readFile(path.join(source, "paper.pdf")), original);
  assert.equal(
    await fs.readFile(path.join(source, "notes.md"), "utf8"),
    "# Supporting notes\n",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: role picker, main PDF, supporting PDF, separate windows/browser/native sessions, internal-command denial, source-write denial, and full app restart.",
  );
} finally {
  if (app) await app.close();
  await fs.rm(profile, { recursive: true, force: true });
}
