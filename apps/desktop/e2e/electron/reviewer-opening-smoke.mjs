import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { expect } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";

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
const rewindOutput = path.resolve(desktop, "../../output/worker-reports/507");
await fs.mkdir(source);
await fs.mkdir(output, { recursive: true });
await fs.mkdir(rewindOutput, { recursive: true });
await fs.copyFile(
  path.join(desktop, "public/examples/paper-standard/main.pdf"),
  path.join(source, "paper.pdf"),
);
await fs.copyFile(
  path.join(source, "paper.pdf"),
  path.join(source, "supplement.pdf"),
);
await fs.copyFile(
  path.join(source, "paper.pdf"),
  path.join(source, "reference.pdf"),
);
await fs.writeFile(path.join(source, "notes.md"), "# Supporting notes\n");
const original = await fs.readFile(path.join(source, "paper.pdf"));
// An existing installation has no role field and already owns durable data.
const legacyAuthorId = randomUUID();
const legacyAuthorData = path.join(profile, "data/projects", legacyAuthorId);
await fs.mkdir(legacyAuthorData, { recursive: true });
await fs.writeFile(
  path.join(profile, "data/project-registry.json"),
  JSON.stringify({
    version: 1,
    projects: [{ id: legacyAuthorId, paths: [await fs.realpath(source)] }],
  }),
);
await fs.writeFile(
  path.join(legacyAuthorData, "keep-existing-data"),
  "legacy author data",
);
const env = {
  ...process.env,
  CATALEX_USER_DATA_DIR: profile,
  CATALEX_DEV_URL: process.env.CATALEX_DEV_URL ?? "http://127.0.0.1:5173",
  CATALEX_SERVICE_PATH:
    process.env.CATALEX_SERVICE_PATH ??
    path.join(desktop, "backend/target/release/catalex-desktop"),
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
async function ready(page) {
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("Renderer error:", error.message);
  });
  await page.waitForFunction(
    () => window.catalex && document.querySelector("#root")?.children.length,
  );
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  return page;
}
async function launch() {
  app = await electron.launch({ args: [desktop], env, timeout: 30000 });
  await app
    .context()
    .addInitScript(() => performance.setResourceTimingBufferSize(3000));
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
  await page.evaluate(async (source) => {
    const specifier = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => /\/stores\/document-store\.ts(?:\?|$)/.test(name));
    if (!specifier) throw new Error("Document store module not loaded");
    const { useDocumentStore } = await import(specifier);
    await useDocumentStore.getState().openProject(source, "reviewer");
  }, source);
  await page.getByTestId("reviewer-project").waitFor({ state: "visible" });
  return page;
}
async function rendererIdentity(page) {
  const win = await app.browserWindow(page);
  return win.evaluate((window) => window.webContents.id);
}
async function newAuthorWindow(page) {
  const next = app.waitForEvent("window");
  await rpc(page, "create_new_window");
  return ready(await next);
}
async function closeWindow(page) {
  const closed = page.waitForEvent("close");
  const native = await app.browserWindow(page);
  await native.evaluate((window) => window.close());
  await closed;
}
async function chooseProjectFolder(page, role) {
  await page.getByTestId("welcome-new-project-trigger").click();
  await page
    .getByTestId("new-project-folder-box")
    .getByRole("button", { name: "Add Folder", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog
    .getByRole("group", { name: "Role" })
    .getByRole("button", { name: new RegExp(`^${role}`) })
    .click();
  return dialog;
}
const projectRow = (page, role) =>
  page.locator(`tr[data-project-role="${role}"]`).filter({ hasText: source });
async function nativeWindows() {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => ({
      id: win.id,
      bounds: win.getBounds(),
    })),
  );
}
async function paperVisible(page, name = "paper.pdf") {
  await page
    .getByRole("combobox", { name: "Viewed file", exact: true })
    .getByText(name, { exact: true })
    .waitFor({ state: "visible" });
}
const filesSection = (page) => page.locator('[data-sidebar-section="files"]');
const treeItem = (page, kind, file) =>
  filesSection(page).locator(
    `[data-sidebar-${kind}-id="${encodeURIComponent(file)}"]`,
  );
async function newTreeItem(page, kind, name) {
  await filesSection(page)
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: `New ${kind}`, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: `New ${kind}` });
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  return dialog;
}
async function assertCollision(page) {
  const before = await fs.readFile(path.join(source, "notes.md"));
  const dialog = await newTreeItem(page, "File", "notes.md");
  await expect(
    dialog.getByText("A file or folder with this name already exists"),
  ).toBeVisible();
  assert.deepEqual(await fs.readFile(path.join(source, "notes.md")), before);
  await dialog.getByRole("button", { name: "Cancel" }).click();
}
async function renameTreeItem(page, item, name) {
  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Rename/ });
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: "Rename", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}
async function dragTreeItem(page, from, to) {
  await from.click({ trial: true });
  await to.click({ trial: true });
  const source = await from.boundingBox();
  const target = await to.boundingBox();
  await page.mouse.move(source.x + 60, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + 70, source.y + source.height / 2, {
    steps: 3,
  });
  await page.mouse.move(target.x + 65, target.y + target.height / 2, {
    steps: 15,
  });
  await page.mouse.up();
}
async function trashTreeItem(page, item) {
  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to Trash" }).click();
  await page.getByRole("menuitem", { name: "Confirm", exact: true }).click();
  await item.waitFor({ state: "detached" });
}
try {
  let main = await launch();
  let welcome = main;
  await main.evaluate(() => {
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    );
  });
  await main.reload();
  await ready(main);
  await main
    .getByTestId("welcome-new-project-trigger")
    .waitFor({ state: "visible" });
  await app.evaluate(({ dialog }, source) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [source],
    });
  }, source);
  await main.getByTestId("welcome-new-project-trigger").click();
  await main
    .getByTestId("new-project-folder-box")
    .getByRole("button", { name: "Add Folder", exact: true })
    .click();
  await main
    .getByRole("dialog", { name: "New Project" })
    .getByRole("button", { name: "Open Project", exact: true })
    .waitFor({ state: "visible" });
  await main.screenshot({ path: path.join(output, "new-project-dialog.png") });
  // Seed a valid, empty author draft queue through its real persisted store.
  // Its CAS revision belongs to this application renderer across both roles.
  await main.evaluate(async () => {
    const exactModule = (name) => {
      const resource = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find((url) => new URL(url).pathname.endsWith(`/${name}.ts`));
      if (!resource) throw new Error(`${name} module not loaded`);
      return resource;
    };
    const { useAgentReviewQueueStore } = await import(
      exactModule("agent-review-queue-store")
    );
    useAgentReviewQueueStore.setState({ entries: [] });
    const { flushWorkspaceState } = await import(
      exactModule("workspace-state-storage")
    );
    await flushWorkspaceState();
  });
  const recoveryKey = "catalex-agent-review-queue";
  const appRecovery = await rpc(main, "desktop:workspace-state:read", {
    key: recoveryKey,
  });
  assert.ok(
    appRecovery.value,
    "Welcome must have a persisted recovery snapshot",
  );
  const initialWindows = await nativeWindows();
  const initialRenderer = await rendererIdentity(main);
  await main
    .getByRole("dialog", { name: "New Project" })
    .getByRole("group", { name: "Role" })
    .getByRole("button", { name: /^Reviewer/ })
    .click();
  await main
    .getByRole("dialog", { name: "New Project" })
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  let reviewer = main;
  await reviewer.getByTestId("reviewer-project").waitFor({ state: "visible" });
  assert.equal(await rendererIdentity(reviewer), initialRenderer);
  assert.equal(
    await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].contentView.children.length,
    ),
    0,
    "Opening reviewer must not add a native child view",
  );
  await reviewer.getByTestId("welcome-layout").waitFor({ state: "detached" });
  assert.equal(
    await reviewer.getByTestId("welcome-layout").count(),
    0,
    "Welcome must unmount when the project opens",
  );
  const canonicalRoot = await reviewer.evaluate(async () => {
    const specifier = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => /\/stores\/document-store\.ts(?:\?|$)/.test(name));
    const { useDocumentStore } = await import(specifier);
    return useDocumentStore.getState().projectRoot;
  });
  assert.equal(
    canonicalRoot,
    (await rpc(reviewer, "desktop:project:context")).projectRoot,
    "The renderer must keep the host's canonical root, including when opened through a symlink alias",
  );
  assert.deepEqual(await nativeWindows(), initialWindows);
  assert.deepEqual(
    await rpc(reviewer, "desktop:workspace-state:read", { key: recoveryKey }),
    appRecovery,
    "Reviewer must use the application's existing recovery value and CAS revision",
  );
  assert.equal(
    await reviewer
      .getByRole("button", { name: /^(Show|Hide) sidebar$/ })
      .count(),
    0,
  );
  const appInstructions = await rpc(reviewer, "agent_app_instructions", {
    provider: "codex",
    role: "reviewer",
  });
  assert.match(appInstructions, /Reviewer project/);
  assert.match(appInstructions, /Read the cited page with read_pdf/);
  assert.ok(
    appInstructions.includes(
      "Write a complete sentence and put the tag directly after its final punctuation as a paper citation.",
    ),
  );
  assert.ok(
    appInstructions.includes(
      'The evaluation used three datasets.<ref file="paper.pdf" page="4">We evaluated the method on three datasets.</ref>',
    ),
  );
  assert.match(appInstructions, /Drafts:/);
  assert.match(appInstructions, /create_comment/);
  assert.doesNotMatch(appInstructions, /You have read-only access/);
  // A new review opens the Files to Review popup.
  const reviewFiles = reviewer.getByRole("dialog", { name: "Files to Review" });
  await reviewFiles.waitFor({ state: "visible" });
  await reviewer.screenshot({
    path: path.join(output, "choose-review-files.png"),
  });
  await reviewFiles.getByRole("combobox", { name: "Add file" }).click();
  await reviewer.getByRole("option", { name: /paper\.pdf/ }).click();
  await reviewFiles.getByRole("button", { name: "Save", exact: true }).click();
  await reviewFiles.waitFor({ state: "hidden" });
  await paperVisible(reviewer);
  await expect(reviewer.getByRole("button", { name: "Rewind" })).toBeVisible();
  await reviewer
    .locator("canvas[data-pdf-page-canvas][data-pdf-rendered-scale]")
    .first()
    .waitFor({ state: "visible", timeout: 30000 });
  await reviewer.screenshot({ path: path.join(output, "reviewer-pdf.png") });
  assert.equal(
    await reviewer.getByRole("button", { name: /Paper notes/ }).count(),
    0,
    "Reviewer must use shared PDF comments rather than a separate notes sidebar",
  );
  const commentPopup = () =>
    reviewer.getByRole("dialog", { name: "PDF comment", exact: true });
  const reviewComments = (page = reviewer) =>
    rpc(page, "read_project_comments", { projectRoot: source });
  const allNotes = (files) => Object.values(files).flat();
  const activeNotes = (files) =>
    allNotes(files).filter((note) => !note.resolved);
  const waitForNotes = async (predicate, description) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const value = await reviewComments();
      if (predicate(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for ${description}`);
  };
  const addPdfComment = async () => {
    const passage = reviewer
      .locator(".mupdf-text-layer text")
      .filter({ hasText: "Your abstract here." })
      .first();
    await passage.scrollIntoViewIfNeeded();
    await reviewer.getByTestId("pdf-scroll-container").focus();
    await passage.evaluate((element) => {
      const selection = window.getSelection();
      selection.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.addRange(range);
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    const toolbar = reviewer.locator("[data-selection-toolbar]");
    await toolbar.hover();
    await toolbar
      .getByRole("button", { name: "Set color to Green", exact: true })
      .press("Space");
    await toolbar.getByRole("button", { name: "Comment", exact: true }).click();
    await commentPopup()
      .getByRole("textbox", { name: "Comment text", exact: true })
      .waitFor();
  };
  await addPdfComment();
  await commentPopup()
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill("Check the abstract against the contribution.");
  await commentPopup()
    .getByRole("button", { name: "Save comment", exact: true })
    .click();
  let savedComments = await waitForNotes(
    (value) =>
      activeNotes(value).some(
        (anchor) =>
          anchor.text === "Check the abstract against the contribution.",
      ),
    "saved shared PDF comment",
  );
  const mainCommentId = activeNotes(savedComments)[0].id;
  assert.equal(activeNotes(savedComments)[0].color, "green");
  const cardStyle = await commentPopup()
    .locator(".cm-inlineCommentCard")
    .evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      color: getComputedStyle(element).color,
    }));
  assert.equal(cardStyle.background, "rgb(33, 123, 89)");
  assert.equal(cardStyle.color, "rgb(255, 247, 237)");
  await commentPopup()
    .getByRole("button", { name: "Edit comment", exact: true })
    .click();
  await commentPopup()
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill("Check the revised abstract against the contribution.");
  await commentPopup()
    .getByRole("button", { name: "Save comment", exact: true })
    .click();
  savedComments = await waitForNotes(
    (value) =>
      allNotes(value).some(
        (anchor) =>
          anchor.id === mainCommentId &&
          anchor.text ===
            "Check the revised abstract against the contribution.",
      ),
    "edited shared PDF comment",
  );
  const commentContext = await rpc(reviewer, "desktop:reviewer:context");
  const commentPreferenceScope = JSON.stringify([
    "reviewer",
    commentContext.project.id,
  ]);
  const authorPreferenceScope = JSON.stringify(commentContext.projectRoot);
  const commentPreferences = () =>
    reviewer.evaluate(
      async ({ reviewerKey, authorKey }) => {
        const bootstrap = await (await fetch("/src/renderer/main.tsx")).text();
        const specifier = bootstrap.match(
          /import\(\s*["']([^"']*\/stores\/settings-store\.ts(?:\?[^"']*)?)["']/,
        )?.[1];
        if (!specifier) throw new Error("Settings bootstrap module not found");
        const { useSettingsStore } = await import(specifier);
        const state = useSettingsStore.getState();
        return {
          reviewerOpen: state.editorCommentsPanelOpenByProject[reviewerKey],
          reviewerFilter: state.editorCommentFilterByProject[reviewerKey],
          authorOpen: state.editorCommentsPanelOpenByProject[authorKey],
          authorFilter: state.editorCommentFilterByProject[authorKey],
        };
      },
      { reviewerKey: commentPreferenceScope, authorKey: authorPreferenceScope },
    );
  const beforeCommentPreferences = await commentPreferences();
  const summary = reviewer.getByRole("button", {
    name: "Show comments: 1 human, 0 agent",
    exact: true,
  });
  await summary.click();
  const commentsPanel = reviewer.locator("[data-comments-panel=true]");
  await commentsPanel
    .getByRole("status", { name: "Comment 1 of 1", exact: true })
    .waitFor();
  await commentsPanel
    .getByRole("button", { name: "Human comments", exact: true })
    .click();
  const scopedPreferences = await commentPreferences();
  assert.equal(scopedPreferences.reviewerOpen, true);
  assert.equal(scopedPreferences.reviewerFilter, "human");
  assert.equal(
    scopedPreferences.authorOpen,
    beforeCommentPreferences.authorOpen,
    "Reviewer comments panel must not change the author panel preference",
  );
  assert.equal(
    scopedPreferences.authorFilter,
    beforeCommentPreferences.authorFilter,
    "Reviewer comments filter must not change the author filter preference",
  );
  await commentsPanel
    .getByRole("button", { name: "All comments", exact: true })
    .click();
  await commentsPanel
    .getByRole("button", { name: "Go to comment H-1", exact: true })
    .click();
  await commentPopup()
    .getByText("Check the revised abstract against the contribution.", {
      exact: true,
    })
    .waitFor();
  await commentsPanel
    .getByRole("button", { name: "Hide comments", exact: true })
    .click();
  await summary.waitFor();

  // Cancelling an empty draft leaves the saved comment and count unchanged.
  await addPdfComment();
  await commentPopup()
    .getByRole("button", { name: "Cancel comment", exact: true })
    .click();
  await waitForNotes(
    (value) => activeNotes(value).length === 1,
    "empty comment cancellation",
  );
  await summary.waitFor();

  // Shared navigation and resolution hide resolved comments and keep their saved state.
  await addPdfComment();
  await commentPopup()
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill("Resolved review concern.");
  await commentPopup()
    .getByRole("button", { name: "Save comment", exact: true })
    .click();
  const twoComments = await waitForNotes(
    (value) => activeNotes(value).length === 2,
    "second comment",
  );
  const resolvedId = activeNotes(twoComments).find(
    (anchor) => anchor.text === "Resolved review concern.",
  ).id;
  await reviewer
    .getByRole("button", {
      name: "Show comments: 2 human, 0 agent",
      exact: true,
    })
    .click();
  const navigationCounter = commentsPanel.getByRole("status", {
    name: /^Comment [12] of 2$/,
  });
  const initialPosition = await navigationCounter.getAttribute("aria-label");
  const nextPosition =
    initialPosition === "Comment 1 of 2" ? "Comment 2 of 2" : "Comment 1 of 2";
  await commentsPanel
    .getByRole("button", { name: "Next comment", exact: true })
    .click();
  await commentsPanel
    .getByRole("status", { name: nextPosition, exact: true })
    .waitFor();
  await commentsPanel
    .getByRole("button", { name: "Previous comment", exact: true })
    .click();
  await commentsPanel
    .getByRole("status", { name: initialPosition, exact: true })
    .waitFor();
  if (initialPosition === "Comment 1 of 2")
    await commentsPanel
      .getByRole("button", { name: "Next comment", exact: true })
      .click();
  await commentPopup()
    .getByText("Resolved review concern.", { exact: true })
    .waitFor();
  await commentPopup()
    .getByRole("button", { name: "Resolve comment", exact: true })
    .click();
  await commentPopup()
    .getByRole("button", { name: "Confirm resolve comment", exact: true })
    .click();
  await waitForNotes(
    (value) =>
      allNotes(value).some(
        (anchor) => anchor.id === resolvedId && anchor.resolved,
      ),
    "resolved comment archive",
  );
  await commentsPanel
    .getByRole("status", { name: "Comment 1 of 1", exact: true })
    .waitFor();
  await commentsPanel
    .getByRole("button", { name: "Hide comments", exact: true })
    .click();

  await addPdfComment();
  await commentPopup()
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill("Disposable review comment.");
  await commentPopup()
    .getByRole("button", { name: "Save comment", exact: true })
    .click();
  const beforeDelete = await waitForNotes(
    (value) =>
      activeNotes(value).some(
        (anchor) => anchor.text === "Disposable review comment.",
      ),
    "deletable comment",
  );
  const deletedId = activeNotes(beforeDelete).find(
    (anchor) => anchor.text === "Disposable review comment.",
  ).id;
  await commentPopup()
    .getByRole("button", { name: "Delete comment", exact: true })
    .click();
  await commentPopup()
    .getByRole("button", { name: "Cancel delete", exact: true })
    .click();
  assert.equal(
    activeNotes(await reviewComments()).length,
    2,
    "Cancelling delete keeps the comment",
  );
  await commentPopup()
    .getByRole("button", { name: "Delete comment", exact: true })
    .click();
  await commentPopup()
    .getByRole("button", { name: "Confirm delete comment", exact: true })
    .click();
  const pdfNotes = await waitForNotes(
    (value) => !allNotes(value).some((note) => note.id === deletedId),
    "deleted PDF comment",
  );
  assert.equal(activeNotes(pdfNotes).length, 1);
  const savedComment = allNotes(pdfNotes).find(
    (anchor) => anchor.id === mainCommentId,
  );
  assert.equal(savedComment.origin, undefined);
  assert.equal(savedComment.pdf.text, "Your abstract here.");
  assert.equal(
    savedComment.text,
    "Check the revised abstract against the contribution.",
  );
  assert.ok(savedComment.pdf.regions.length);
  await summary.waitFor();
  await summary.click();
  await commentsPanel
    .getByRole("button", { name: "Go to comment H-1", exact: true })
    .click();
  await commentPopup()
    .getByText("Check the revised abstract against the contribution.", {
      exact: true,
    })
    .waitFor();
  await commentPopup().evaluate(async (node) => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    await Promise.all(
      node
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  await reviewer.screenshot({
    path: path.join(output, "reviewer-annotation.png"),
  });
  const firstContext = await rpc(reviewer, "desktop:reviewer:context");
  assert.equal(firstContext.project.role, "reviewer");
  assert.notEqual(firstContext.project.id, legacyAuthorId);
  const registryPath = path.join(profile, "data/project-registry.json");
  const registry = JSON.parse(await fs.readFile(registryPath, "utf8"));
  assert.equal(registry.projects.length, 2);
  assert.equal(
    registry.projects.find((project) => project.id === legacyAuthorId).role,
    "author",
  );
  assert.equal(
    registry.projects.find((project) => project.id === firstContext.project.id)
      .role,
    "reviewer",
  );
  const reviewData = path.join(
    profile,
    "data/projects",
    firstContext.project.id,
  );
  assert.equal(
    JSON.parse(await fs.readFile(path.join(reviewData, "project.json"), "utf8"))
      .role,
    "reviewer",
  );
  assert.equal(
    JSON.parse(
      await fs.readFile(
        path.join(
          reviewData,
          "reviews",
          firstContext.project.review.id,
          "review.json",
        ),
        "utf8",
      ),
    ).id,
    firstContext.project.review.id,
  );
  assert.equal(
    await fs.readFile(
      path.join(legacyAuthorData, "keep-existing-data"),
      "utf8",
    ),
    "legacy author data",
  );
  const reviewerHome = await reviewer
    .getByRole("button", { name: "Close project", exact: true })
    .boundingBox();
  main = await newAuthorWindow(reviewer);
  await reviewer
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await welcome.getByTestId("welcome-layout").waitFor();
  const authorDialog = await chooseProjectFolder(main, "Author");
  await authorDialog
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  const authorHomeControl = main.getByRole("button", {
    name: "Close project",
    exact: true,
  });
  await authorHomeControl.waitFor({ state: "visible" });
  assert.deepEqual(await authorHomeControl.boundingBox(), reviewerHome);
  await assertCollision(main);
  assert.equal((await rpc(main, "desktop:project:context")).role, "author");
  const reviewerRow = projectRow(welcome, "reviewer");
  await expect(reviewerRow).toHaveAttribute("data-occupied", "true");
  await expect(
    reviewerRow.getByText("Currently open as Author", { exact: true }),
  ).toBeVisible();
  const reviewerDialog = await chooseProjectFolder(welcome, "Reviewer");
  await reviewerDialog
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  await expect(
    reviewerDialog.getByText(
      "This folder is open as an Author project in another window. Use Go to window in Projects.",
      { exact: true },
    ),
  ).toBeVisible();
  assert.equal((await rpc(welcome, "desktop:project:context")).role, "author");
  await welcome.keyboard.press("Escape");
  await expect(reviewerDialog).toBeHidden();
  await closeWindow(main);
  await expect(reviewerRow).toHaveAttribute("data-occupied", "false");
  await reviewerRow.getByRole("button").first().click();
  await expect(reviewer.getByTestId("reviewer-project")).toBeVisible();
  await paperVisible(reviewer);
  main = await newAuthorWindow(reviewer);
  // Rendering and opening use the same missing-role fallback for old recents.
  await main.evaluate(async () => {
    const specifier = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => /\/stores\/project-store\.ts(?:\?|$)/.test(name));
    const { useProjectStore } = await import(specifier);
    useProjectStore.setState((state) => ({
      recentProjects: state.recentProjects.map((project) => {
        if (project.role === "reviewer") return project;
        const { role, ...legacy } = project;
        return legacy;
      }),
    }));
  });
  const recentAuthor = projectRow(main, "author");
  await recentAuthor.getByText("Author", { exact: true }).waitFor();
  await expect(
    recentAuthor.getByText("Currently open as Reviewer", { exact: true }),
  ).toBeVisible();
  await expect(recentAuthor).toHaveAttribute("data-occupied", "true");
  await expect(
    projectRow(main, "reviewer").getByText("Currently open"),
  ).toBeVisible();
  await main.screenshot({
    path: path.join(output, "project-roles.png"),
    animations: "disabled",
  });
  const authorPdfComments = await rpc(main, "read_project_comments", {
    projectRoot: source,
  });
  assert.deepEqual(
    authorPdfComments["paper.pdf"] ?? [],
    [],
    "Shared PDF comment cards must persist inside reviewer storage, never author comments",
  );
  const owners = await rpc(main, "desktop:project:owners", {
    paths: [source],
    projects: [{ path: source }],
  });
  assert.equal(owners[source], null);
  assert.equal(
    owners[`reviewer:${source}`],
    `reviewer-${firstContext.project.id}`,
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
  const authorId = randomUUID();
  const authorNote = {
    ...savedComment,
    id: authorId,
    number: undefined,
    text: "Author annotation",
    pdf: {
      ...savedComment.pdf,
      fingerprint: createHash("sha1").update(original).digest("hex"),
    },
  };
  await rpc(main, "update_project_comment", {
    projectRoot: source,
    patch: {
      filePath: "paper.pdf",
      id: authorId,
      before: null,
      after: authorNote,
    },
  });
  await main.waitForFunction(() =>
    window.__reviewerCommentEvents.includes("Author annotation"),
  );
  assert.deepEqual(await main.evaluate(() => window.__reviewerCommentEvents), [
    "Author annotation",
  ]);
  assert.deepEqual(
    await reviewer.evaluate(() => window.__reviewerCommentEvents),
    [],
  );
  assert.deepEqual(
    allNotes(await reviewComments(main)).map((note) => note.text),
    ["Author annotation"],
  );
  assert.deepEqual(await reviewComments(), pdfNotes);
  for (const project of [reviewData, legacyAuthorData])
    assert.ok(
      (
        await fs.stat(path.join(project, "comments/comments.polodb"))
      ).isDirectory(),
    );
  const reviewRoot = path.join(
    reviewData,
    "reviews",
    firstContext.project.review.id,
  );
  const runtimeProjects = path.join(reviewRoot, "runtime-data", "projects");
  // Project history and comments belong to the registered project directory.
  for (const project of await fs.readdir(runtimeProjects).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })) {
    for (const directory of ["comments", "history.git"])
      await assert.rejects(
        fs.stat(path.join(runtimeProjects, project, directory)),
        {
          code: "ENOENT",
        },
      );
  }
  for (const directory of [
    path.join(reviewRoot, "comments"),
    path.join(reviewRoot, "history.git"),
  ])
    await assert.rejects(fs.stat(directory), { code: "ENOENT" });
  assert.ok(
    (await fs.stat(path.join(reviewData, "history.git"))).isDirectory(),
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
  const freeformSessions = path.join(
    profile,
    "data/projects",
    firstContext.project.id,
    "sessions",
  );
  const reviewerStorage = await rpc(reviewer, "project_session_storage", {
    projectRoot: source,
  });
  assert.equal(
    await fs.realpath(reviewerStorage.sessionsDir),
    await fs.realpath(freeformSessions),
  );
  assert.equal(
    JSON.parse(
      await fs.readFile(path.join(freeformSessions, "same-id.json"), "utf8"),
    ).title,
    "Review discussion",
  );
  await reviewer.getByRole("tab", { name: "Freeform", exact: true }).click();
  await reviewer.locator('[data-sidebar-content-stack="files"]').waitFor();
  assert.equal(
    await reviewer.locator('[data-reviewer-workspace="discussion"]').count(),
    0,
  );
  await reviewer
    .getByRole("complementary", { name: "Review sidebar" })
    .getByRole("button", { name: "paper.pdf", exact: true })
    .click();
  const freeformDraft = "Keep this reviewer chat draft across restart";
  await reviewer.getByRole("textbox", { name: "Message…" }).fill(freeformDraft);
  await reviewer.waitForFunction(
    async ({ source, draft }) => {
      const reply = await window.catalex.invoke(
        "desktop:chat:checkpoint-load",
        {
          projectRoot: source,
        },
      );
      return reply.result?.tabs.some((tab) =>
        JSON.stringify(tab).includes(draft),
      );
    },
    { source, draft: freeformDraft },
  );
  const deniedTurn = await reviewer.evaluate(
    (source) =>
      window.catalex.invoke("execute_codex_code", {
        projectPath: source,
        sourceProjectPath: source,
        tabId: "outside-draft",
      }),
    source,
  );
  assert.ok(
    deniedTurn.error,
    "Reviewer agent turns require an isolated workspace",
  );
  const denied = await reviewer.evaluate(() =>
    window.catalex.invoke("__register_reviewer_context", { projectRoot: "/" }),
  );
  assert.match(String(denied.error), /Unknown desktop operation/);
  const outsideWrite = await reviewer.evaluate(
    (outside) =>
      window.catalex.invoke("desktop:fs:writeTextFile", {
        path: outside,
        contents: "overwrite",
      }),
    path.join(profile, "outside-project.txt"),
  );
  assert.match(String(outsideWrite.error), /registered Reviewer project/);
  await assertCollision(reviewer);
  const exclusiveCreate = await reviewer.evaluate(
    (file) =>
      window.catalex.invoke("desktop:fs:writeTextFile", {
        path: file,
        contents: "overwrite",
        options: { exclusive: true },
      }),
    path.join(canonicalRoot, "notes.md"),
  );
  assert.match(String(exclusiveCreate.error), /already exists/);
  assert.equal(
    await fs.readFile(path.join(source, "notes.md"), "utf8"),
    "# Supporting notes\n",
  );

  await (await newTreeItem(reviewer, "Folder", "scratch")).waitFor({
    state: "hidden",
  });
  await fs.access(path.join(source, "scratch"));
  await renameTreeItem(
    reviewer,
    treeItem(reviewer, "folder", "scratch"),
    "archive",
  );
  await fs.access(path.join(source, "archive"));
  await (await newTreeItem(reviewer, "Folder", "drafts")).waitFor({
    state: "hidden",
  });
  await (await newTreeItem(reviewer, "File", "idea.md")).waitFor({
    state: "hidden",
  });
  assert.equal(await fs.readFile(path.join(source, "idea.md"), "utf8"), "");
  await renameTreeItem(
    reviewer,
    treeItem(reviewer, "file", "idea.md"),
    "draft.md",
  );
  await fs.access(path.join(source, "draft.md"));
  await dragTreeItem(
    reviewer,
    treeItem(reviewer, "file", "draft.md"),
    treeItem(reviewer, "folder", "drafts"),
  );
  await reviewer
    .getByRole("dialog")
    .getByRole("button", { name: "Move", exact: true })
    .click();
  await expect(treeItem(reviewer, "file", "drafts/draft.md")).toBeVisible();
  await fs.access(path.join(source, "drafts", "draft.md"));
  await dragTreeItem(
    reviewer,
    treeItem(reviewer, "folder", "drafts"),
    treeItem(reviewer, "folder", "archive"),
  );
  const movedFolder = treeItem(reviewer, "folder", "archive/drafts");
  await expect(movedFolder).toBeVisible();
  await fs.access(path.join(source, "archive", "drafts", "draft.md"));
  await trashTreeItem(reviewer, treeItem(reviewer, "folder", "archive"));
  await assert.rejects(fs.access(path.join(source, "archive")), {
    code: "ENOENT",
  });

  const reference = treeItem(reviewer, "file", "reference.pdf");
  await reference.click();
  await expect(reference).toHaveAttribute("aria-current", "true");
  await expect(treeItem(reviewer, "file", "paper.pdf")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(
    reviewer.getByRole("combobox", { name: "Writing file" }),
  ).toHaveText("reference.pdf");
  await renameTreeItem(reviewer, reference, "renamed-reference.pdf");
  const renamedReference = treeItem(reviewer, "file", "renamed-reference.pdf");
  await expect(renamedReference).toHaveAttribute("aria-current", "true");
  await expect(
    reviewer.getByRole("combobox", { name: "Writing file" }),
  ).toHaveText("renamed-reference.pdf");
  await fs.access(path.join(source, "renamed-reference.pdf"));
  await trashTreeItem(reviewer, renamedReference);
  await assert.rejects(fs.access(path.join(source, "renamed-reference.pdf")), {
    code: "ENOENT",
  });
  await expect(treeItem(reviewer, "file", "paper.pdf")).toHaveAttribute(
    "aria-current",
    "true",
  );
  const notesPath = path.join(source, "notes.md");
  assert.equal(canonicalRoot, await fs.realpath(source));
  const writingPane = () =>
    reviewer.locator('[data-reviewer-workspace="writing"]');
  const notesEditor = () => writingPane().locator(".cm-content");
  const notesDirty = () =>
    reviewer.evaluate(async () => {
      const specifier = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find((name) => /\/stores\/document-store\.ts(?:\?|$)/.test(name));
      const { useDocumentStore } = await import(specifier);
      return useDocumentStore
        .getState()
        .files.find((file) => file.id === "notes.md")?.isDirty;
    });
  const selectNotes = () =>
    reviewer
      .getByRole("complementary", { name: "Review sidebar" })
      .getByRole("button", { name: "notes.md", exact: true })
      .click();
  const paperPane = reviewer.getByTestId("pdf-scroll-container");
  await paperPane.waitFor({ state: "visible" });
  assert.equal(await paperPane.locator('[contenteditable="true"]').count(), 0);
  const historyArgs = { projectRoot: canonicalRoot, limit: 10, offset: 0 };
  const authorBeforeSave = await rpc(main, "history_list", historyArgs);
  await selectNotes();
  assert.equal(await notesEditor().getAttribute("contenteditable"), "true");
  const manualText = "Reviewer manual checkpoint";
  await notesEditor().fill(manualText);
  await expect.poll(notesDirty).toBe(true);
  await reviewer.screenshot({ path: path.join(output, "freeform-dirty.png") });
  const saveCheckpoint = async (content) => {
    await notesEditor().press(
      process.platform === "darwin" ? "Meta+s" : "Control+s",
    );
    let snapshotId;
    await expect
      .poll(
        async () => {
          const [snapshot] = await rpc(reviewer, "history_list", historyArgs);
          if (snapshot?.message !== "[manual] Save") return null;
          snapshotId = snapshot.id;
          return rpc(reviewer, "history_file_at", {
            projectRoot: canonicalRoot,
            snapshotId,
            filePath: "notes.md",
          });
        },
        { timeout: 8000 },
      )
      .toBe(content);
    return snapshotId;
  };
  const firstCheckpoint = await saveCheckpoint(manualText);
  assert.equal(await fs.readFile(notesPath, "utf8"), manualText);
  assert.deepEqual(
    await rpc(main, "history_list", historyArgs),
    authorBeforeSave,
  );

  const managedFiles = async () =>
    Object.fromEntries(
      await Promise.all(
        (await fs.readdir(reviewRoot, { withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map(async ({ name }) => [
            name,
            await fs.readFile(path.join(reviewRoot, name)),
          ]),
      ),
    );
  const beforeRestore = await managedFiles();
  assert.ok(beforeRestore["workflow.json"]);
  assert.ok(beforeRestore["summary.md"]);
  const paperPath = path.join(source, "paper.pdf");
  await fs.copyFile(
    path.join(desktop, "src/renderer/dev/fixtures/pdf-comments/hyperlinks.pdf"),
    paperPath,
  );
  await expect(
    paperPane.locator(".mupdf-text-layer text", {
      hasText: "First page comment target.",
    }),
  ).toBeVisible();
  await waitForNotes((value) => !allNotes(value).length, "disconnected note");
  const secondText = "Reviewer second checkpoint";
  await notesEditor().fill(secondText);
  assert.notEqual(await saveCheckpoint(secondText), firstCheckpoint);
  const rewind = reviewer.getByRole("button", { name: "Rewind", exact: true });
  await rewind.waitFor();
  await reviewer.mouse.move(5, 5);
  await reviewer.locator("[data-workspace-titlebar]").screenshot({
    path: path.join(rewindOutput, "reviewer-title-bar.png"),
    animations: "disabled",
  });
  await rewind.click();
  const history = reviewer.getByRole("dialog", { name: "Project rewind" });
  await history.getByTestId(`history-snapshot-${firstCheckpoint}`).click();
  const historyCard = history.getByTestId("history-front-card");
  await historyCard.getByTestId("history-file-notes.md").click();
  await expect(historyCard.locator(".cm-content").first()).toContainText(
    manualText,
  );
  await reviewer.mouse.move(5, 5);
  await reviewer.screenshot({
    path: path.join(rewindOutput, "reviewer-history.png"),
    animations: "disabled",
  });
  await historyCard.getByTestId("history-file-paper.pdf").click();
  const savedPaper = historyCard.getByTestId("history-recorded-asset");
  await expect(savedPaper.locator(".mupdf-text-layer").first()).toContainText(
    "Your abstract here.",
    { timeout: 15000 },
  );
  await historyCard
    .getByRole("button", { name: "Restore project version" })
    .click();
  await historyCard
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await history.waitFor({ state: "hidden" });
  assert.equal(await fs.readFile(notesPath, "utf8"), manualText);
  assert.deepEqual(await fs.readFile(paperPath), original);
  await expect(notesEditor()).toHaveText(manualText);
  await expect(
    paperPane
      .locator(".mupdf-text-layer text", { hasText: "Your abstract here." })
      .first(),
  ).toBeVisible();
  await expect(
    reviewer.getByRole("button", {
      name: /Show human comment: Check the revised abstract/,
    }),
  ).toBeVisible();
  assert.deepEqual(await reviewComments(), pdfNotes);
  assert.deepEqual(await managedFiles(), beforeRestore);

  const dirtyText = "Reviewer edit to preserve during a conflict";
  const externalText = "External disk change";
  await notesEditor().fill(dirtyText);
  await fs.writeFile(notesPath, externalText);
  const conflict = writingPane().locator('[data-external-file-review="true"]');
  await conflict.getByText("File changed on disk", { exact: true }).waitFor();
  await expect.poll(notesDirty).toBe(true);
  const failedSave = await reviewer.evaluate(async () => {
    const specifier = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => /\/stores\/document-store\.ts(?:\?|$)/.test(name));
    const { useDocumentStore } = await import(specifier);
    try {
      await useDocumentStore.getState().saveCurrentFile();
      throw new Error("Expected the save to reject");
    } catch (error) {
      const file = useDocumentStore
        .getState()
        .files.find((item) => item.id === "notes.md");
      return { message: String(error), content: file?.content };
    }
  });
  assert.match(failedSave.message, /Resolve the file's disk changes/);
  assert.equal(failedSave.content, dirtyText);
  assert.equal(await fs.readFile(notesPath, "utf8"), externalText);
  await reviewer.screenshot({
    path: path.join(output, "freeform-conflict.png"),
  });
  await conflict.getByRole("button", { name: "Use disk version" }).click();
  await conflict.waitFor({ state: "detached" });
  let expectedNotes = "Reviewer autosave";
  await notesEditor().fill(expectedNotes);
  await expect.poll(() => fs.readFile(notesPath, "utf8")).toBe(expectedNotes);
  await expect.poll(notesDirty).toBe(false);

  const beforeReload = await nativeWindows();
  await reviewer.reload();
  await ready(reviewer);
  await reviewer.getByRole("combobox", { name: "Viewed file" }).waitFor();
  assert.deepEqual(await nativeWindows(), beforeReload);
  await reviewer
    .getByRole("tab", { name: "Freeform", selected: true })
    .waitFor();
  await reviewer.locator('[data-sidebar-content-stack="files"]').waitFor();
  assert.match(
    await reviewer.getByRole("textbox", { name: "Message…" }).inputValue(),
    /Keep this reviewer chat draft across restart/,
  );
  await fs.access(path.join(freeformSessions, "checkpoints", "manifest.json"));
  await reviewer.getByRole("tab", { name: "Guided", exact: true }).click();
  await reviewer.locator('[data-reviewer-workspace="discussion"]').waitFor();
  assert.equal(
    (await rpc(reviewer, "list_shared_sessions", { projectPath: source }))[0]
      .title,
    "Review discussion",
  );
  // Guided lists only the files under review; supporting files open from
  // the sidebar without joining the review.
  await reviewer
    .getByRole("combobox", { name: "Viewed file", exact: true })
    .click();
  await reviewer
    .getByRole("option", { name: /paper\.pdf/ })
    .waitFor({ state: "visible" });
  assert.equal(
    await reviewer
      .getByRole("option", { name: "supplement.pdf", exact: true })
      .count(),
    0,
  );
  await reviewer.keyboard.press("Escape");
  await reviewer
    .getByRole("complementary", { name: "Review sidebar" })
    .getByRole("button", { name: "supplement.pdf", exact: true })
    .click();
  assert.deepEqual(
    (await rpc(reviewer, "desktop:reviewer:context")).project.review.files,
    ["paper.pdf"],
  );
  await expect(
    reviewer.getByRole("tab", { name: "Freeform", selected: true }),
  ).toBeVisible();
  await expect(
    reviewer.getByRole("combobox", { name: "Writing file" }),
  ).toHaveText("supplement.pdf");
  await selectNotes();
  expectedNotes = "Reviewer project close flush";
  await notesEditor().fill(expectedNotes);
  await expect.poll(notesDirty).toBe(true);
  await reviewer.getByRole("tab", { name: "Guided", exact: true }).click();
  const beforeHome = await nativeWindows();
  assert.notEqual(await fs.readFile(notesPath, "utf8"), expectedNotes);
  await reviewer
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  assert.deepEqual(await nativeWindows(), beforeHome);
  assert.equal(await rendererIdentity(reviewer), initialRenderer);
  await welcome
    .getByTestId("welcome-new-project-trigger")
    .waitFor({ state: "visible" });
  assert.equal(await fs.readFile(notesPath, "utf8"), expectedNotes);
  assert.deepEqual(
    await rpc(welcome, "desktop:workspace-state:read", { key: recoveryKey }),
    appRecovery,
    "Home must preserve the application's recovery scope",
  );
  reviewer = await openReviewer(welcome);
  await paperVisible(reviewer);
  assert.deepEqual(
    (await rpc(reviewer, "desktop:reviewer:context")).project.review,
    firstContext.project.review,
  );
  assert.deepEqual(await reviewComments(), pdfNotes);
  await reviewer
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await welcome.getByTestId("welcome-new-project-trigger").waitFor();
  await welcome.getByTestId("welcome-new-project-trigger").click();
  await welcome
    .getByTestId("new-project-folder-box")
    .getByRole("button", { name: "Add Folder", exact: true })
    .click();
  await welcome
    .getByRole("dialog", { name: "New Project" })
    .getByRole("group", { name: "Role" })
    .getByRole("button", { name: /^Author/ })
    .click();
  await welcome
    .getByRole("dialog", { name: "New Project" })
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  await welcome
    .getByRole("button", { name: "Close project", exact: true })
    .waitFor();
  assert.equal(await rendererIdentity(welcome), initialRenderer);
  assert.equal(await welcome.getByTestId("reviewer-project").count(), 0);
  await expect(welcome.getByRole("button", { name: "Rewind" })).toBeVisible();
  assert.deepEqual(
    await rpc(welcome, "desktop:workspace-state:read", { key: recoveryKey }),
    appRecovery,
    "Opening author after reviewer must keep the same recovery value and CAS revision",
  );
  await welcome
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await welcome.getByTestId("welcome-new-project-trigger").waitFor();
  reviewer = await openReviewer(welcome);
  await reviewer.getByRole("tab", { name: "Freeform", exact: true }).click();
  await selectNotes();
  expectedNotes = "Reviewer window quit flush";
  await notesEditor().fill(expectedNotes);
  await expect.poll(notesDirty).toBe(true);
  await reviewer.getByRole("tab", { name: "Guided", exact: true }).click();
  assert.notEqual(await fs.readFile(notesPath, "utf8"), expectedNotes);
  await app.close();
  assert.equal(await fs.readFile(notesPath, "utf8"), expectedNotes);
  main = await launch();
  welcome = main;
  reviewer = await openReviewer(main);
  await paperVisible(reviewer);
  main = await newAuthorWindow(reviewer);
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
  assert.deepEqual(
    allNotes(await reviewComments(main)).map((note) => note.id),
    [authorId],
  );
  assert.deepEqual(await reviewComments(), pdfNotes);
  const beforeCrash = await nativeWindows();
  const crashedContentsId = await rendererIdentity(reviewer);
  const crashed = reviewer.waitForEvent("crash");
  await app.evaluate(
    ({ webContents }, id) => webContents.fromId(id).forcefullyCrashRenderer(),
    crashedContentsId,
  );
  await crashed;
  const recovered = reviewer.waitForEvent("domcontentloaded");
  await app.evaluate(
    ({ webContents }, id) => webContents.fromId(id).reload(),
    crashedContentsId,
  );
  await recovered;
  const restoredNotes = await app.evaluate(async ({ webContents }, id) => {
    return webContents.fromId(id).executeJavaScript(`(async () => {
      const deadline = Date.now() + 30000;
      while (!document.querySelector('canvas[data-pdf-rendered-scale]')) {
        if (Date.now() > deadline) throw new Error('Recovered PDF did not render');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const context = await window.catalex.invoke('desktop:reviewer:context', {});
      return window.catalex.invoke('read_project_comments', { projectRoot: context.result.projectRoot });
    })()`);
  }, crashedContentsId);
  const afterCrash = await nativeWindows();
  assert.deepEqual(
    afterCrash.map((win) => win.id),
    beforeCrash.map((win) => win.id),
  );
  for (const [index, win] of afterCrash.entries()) {
    const expected = beforeCrash[index].bounds;
    for (const key of ["x", "y", "width", "height"])
      assert.ok(
        Math.abs(win.bounds[key] - expected[key]) <= 1,
        `Crash recovery changed window ${win.id} ${key} beyond native pixel rounding`,
      );
  }
  assert.deepEqual(restoredNotes.result, pdfNotes);
  await app.evaluate(async ({ webContents }, id) => {
    const contents = webContents.fromId(id);
    await contents.executeJavaScript(
      `document.querySelector('button[aria-label="Close project"]').click()`,
    );
    await contents.executeJavaScript(`(async () => {
      const deadline = Date.now() + 30000;
      while (!document.querySelector('[data-testid="welcome-layout"]')) {
        if (Date.now() > deadline) throw new Error('Home did not restore Welcome');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    })()`);
  }, crashedContentsId);
  assert.deepEqual((await fs.readdir(source)).sort(), [
    "notes.md",
    "paper.pdf",
    "supplement.pdf",
  ]);
  assert.deepEqual(await fs.readFile(path.join(source, "paper.pdf")), original);
  assert.deepEqual(
    await fs.readFile(path.join(source, "supplement.pdf")),
    original,
  );
  assert.equal(
    await fs.readFile(path.join(source, "notes.md"), "utf8"),
    expectedNotes,
  );
  assert.deepEqual(errors, []);
  const finalRegistry = JSON.parse(await fs.readFile(registryPath, "utf8"));
  assert.equal(
    finalRegistry.projects.length,
    2,
    "Reopening either role must reuse its registry identity",
  );
  assert.equal(
    finalRegistry.projects.find((project) => project.role === "author").id,
    legacyAuthorId,
  );
  assert.equal(
    finalRegistry.projects.find((project) => project.role === "reviewer").id,
    firstContext.project.id,
  );
  // Settings removal resets only this reviewer's private storage. Keep the
  // registry identity so opening the source again creates a fresh default review.
  // Playwright retains a crashed Page after the intentional renderer crash
  // above; use a fresh app/page for the settings-removal IPC checks.
  await app.close();
  app = null;
  const resetWindow = await launch();
  reviewer = await openReviewer(resetWindow);
  await paperVisible(reviewer);
  await reviewer.locator(".mupdf-text-layer").first().waitFor();
  assert.deepEqual(
    await reviewComments(),
    pdfNotes,
    "Review notes survive a full application restart",
  );
  await reviewer.getByRole("combobox", { name: "Viewed file" }).click();
  await reviewer.getByRole("option", { name: /paper\.pdf/ }).click();
  await reviewer
    .getByRole("button", {
      name: /Show human comment: Check the revised abstract/,
    })
    .waitFor();
  assert.equal(
    await reviewer
      .getByRole("button", {
        name: "Show human comment: Author annotation",
        exact: true,
      })
      .count(),
    0,
  );
  await reviewer
    .getByRole("button", { name: "Close project", exact: true })
    .click();
  await resetWindow.getByTestId("welcome-layout").waitFor();
  const authorWindow = await newAuthorWindow(reviewer);
  await authorWindow.evaluate(async (root) => {
    const module = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => /\/stores\/document-store\.ts(?:\?|$)/.test(name));
    const { useDocumentStore } = await import(module);
    await useDocumentStore.getState().openProject(root, "author");
    const file = useDocumentStore
      .getState()
      .files.find((item) => item.relativePath === "paper.pdf");
    useDocumentStore.getState().setActiveFile(file.id);
  }, source);
  await authorWindow
    .getByRole("button", {
      name: "Show human comment: Author annotation",
      exact: true,
    })
    .waitFor();
  assert.equal(
    await authorWindow
      .getByRole("button", {
        name: /Show human comment: Check the revised abstract/,
      })
      .count(),
    0,
  );
  await closeWindow(authorWindow);
  assert.deepEqual(
    allNotes(await reviewComments(resetWindow)).map((note) => note.id),
    [authorId],
  );
  const beforeResetRecovery = await rpc(
    resetWindow,
    "desktop:workspace-state:read",
    { key: recoveryKey },
  );
  const reviewCache = path.join(
    profile,
    "project-cache/projects",
    firstContext.project.id,
  );
  await fs.mkdir(path.join(reviewData, "reviews/another-review"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(reviewData, "reviews/another-review/summary.md"),
    "Another private review",
  );
  await fs.mkdir(reviewCache, { recursive: true });
  await fs.writeFile(path.join(reviewCache, "preview"), "Review cache");
  await rpc(resetWindow, "desktop:storage:clear", {
    projectId: firstContext.project.id,
    action: "all",
  });
  await assert.rejects(fs.stat(reviewData), { code: "ENOENT" });
  await assert.rejects(fs.stat(reviewCache), { code: "ENOENT" });
  assert.deepEqual(
    JSON.parse(await fs.readFile(registryPath, "utf8")),
    finalRegistry,
  );
  assert.equal(
    await fs.readFile(
      path.join(legacyAuthorData, "keep-existing-data"),
      "utf8",
    ),
    "legacy author data",
  );
  assert.deepEqual(await fs.readFile(path.join(source, "paper.pdf")), original);
  assert.deepEqual(
    await rpc(resetWindow, "desktop:workspace-state:read", {
      key: recoveryKey,
    }),
    beforeResetRecovery,
  );
  reviewer = await openReviewer(resetWindow);
  const freshContext = await rpc(reviewer, "desktop:reviewer:context");
  assert.equal(freshContext.project.id, firstContext.project.id);
  assert.notEqual(
    freshContext.project.review.id,
    firstContext.project.review.id,
  );
  assert.equal(freshContext.project.review.mainPdf, null);
  await app.close();
  app = null;
  reviewer = await openReviewer(await launch());
  const afterResetRestart = await rpc(reviewer, "desktop:reviewer:context");
  assert.deepEqual(
    afterResetRestart.project.review,
    freshContext.project.review,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: folder ownership across roles, role navigation, PDF annotations and source protection, Freeform editing, dirty state, autosave, isolated Cmd+S checkpoint, external conflict, project close and window quit saves, session isolation, and restart recovery.",
  );
} catch (error) {
  for (const [index, page] of (app?.windows() ?? []).entries()) {
    await page
      .screenshot({ path: path.join(output, `failure-${index}.png`) })
      .catch(() => {});
    console.error(
      `Page ${index}:`,
      await page
        .locator("body")
        .innerText()
        .catch(() => "unavailable"),
    );
  }
  throw error;
} finally {
  if (app) await app.close();
  await fs.rm(profile, { recursive: true, force: true });
}
