import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { format } from "date-fns";
import { _electron as electron } from "playwright";

// Build the native helper and Electron entry point, then start Vite on 5177.
const desktop = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), "catalex-rounds-"));
const source = path.join(profile, "Paper");
const paperPath = path.join(source, "paper.pdf");
await fs.mkdir(source);
await fs.copyFile(
  path.join(desktop, "public/examples/paper-standard/main.pdf"),
  paperPath,
);
await fs.writeFile(path.join(source, "notes.md"), "# Shared notes\n");
const env = {
  ...process.env,
  CATALEX_USER_DATA_DIR: profile,
  CATALEX_DEV_URL: process.env.CATALEX_DEV_URL ?? "http://127.0.0.1:5177",
  CATALEX_SERVICE_PATH:
    process.env.CATALEX_SERVICE_PATH ??
    path.join(desktop, "backend/target/release/catalex-desktop"),
};
delete env.ELECTRON_RUN_AS_NODE;

let app;
let page;
const errors = [];
const rpc = async (command, args = {}) => {
  const reply = await page.evaluate(
    ({ command, args }) => window.catalex.invoke(command, args),
    { command, args },
  );
  if ("error" in reply) throw new Error(String(reply.error));
  return reply.result;
};
const button = (name) => page.getByRole("button", { name, exact: true });
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const manager = () => dialog("Manage review rounds");
const row = (name) => manager().getByRole("checkbox", { name, exact: true });
const workflow = () => rpc("reviewer_workflow_load");
const review = async () =>
  (await rpc("desktop:reviewer:context")).project.review;
const waitForRound = async (name) => {
  await expect(page.getByTestId("reviewer-project")).toBeVisible();
  await expect
    .poll(async () => (await review().catch(() => null))?.name)
    .toBe(name);
};

async function launch() {
  app = await electron.launch({ args: [desktop], env });
  page = await app.firstWindow();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  await page.evaluate(async (source) => {
    const lookup = (file) =>
      performance
        .getEntriesByType("resource")
        .find((entry) => new URL(entry.name).pathname.endsWith(file))?.name ??
      `/src/renderer${file}`;
    const { useDocumentStore } = await import(
      lookup("/stores/document-store.ts")
    );
    const { useOnboardingStore } = await import(
      lookup("/stores/onboarding-store.ts")
    );
    useOnboardingStore.getState().finish();
    await useDocumentStore.getState().openProject(source, "reviewer");
  }, source);
  await expect(page.getByTestId("reviewer-project")).toBeVisible();
}

async function create(name, carry) {
  await button("New review round").click();
  const form = dialog("New review round");
  await form.getByLabel("Name").fill(name);
  if (!carry) {
    await form.getByRole("checkbox", { name: "Reviewed files" }).uncheck();
    await form.getByRole("checkbox", { name: "Scales" }).uncheck();
  }
  await button("Create").click();
  await expect(form).toBeHidden();
  await waitForRound(name);
}

async function saveSharedData() {
  const fingerprint = createHash("sha1")
    .update(await fs.readFile(paperPath))
    .digest("hex");
  const comment = {
    id: "round-comment",
    text: "Shared paper comment",
    from: 0,
    to: 0,
    line: 1,
    color: "blue",
    pdf: {
      fingerprint,
      text: "Title",
      regions: [{ page: 1, x: 15, y: 20, width: 45, height: 10 }],
    },
  };
  await rpc("update_project_comment", {
    projectRoot: source,
    patch: {
      filePath: "paper.pdf",
      id: comment.id,
      before: null,
      after: comment,
    },
  });
  await rpc("history_init", { projectRoot: source });
  await fs.writeFile(
    path.join(source, "notes.md"),
    "# Shared notes\n\nReviewer checkpoint.\n",
  );
  const snapshot = await rpc("history_snapshot", {
    projectRoot: source,
    message: "[manual] Before switching rounds",
  });
  await page.getByRole("tab", { name: "Freeform" }).click();
  await page.locator('[data-reviewer-workspace="writing"]').waitFor();
  await page.evaluate(async () => {
    const path =
      performance
        .getEntriesByType("resource")
        .find((entry) =>
          new URL(entry.name).pathname.endsWith("/stores/agent-chat-store.ts"),
        )?.name ?? "/src/renderer/stores/agent-chat-store.ts";
    const { useAgentChatStore } = await import(path);
    const chat = useAgentChatStore.getState();
    const tab = chat.activeTabId ?? chat.createTab();
    chat._appendMessage(tab, {
      type: "user",
      uuid: "round-chat-question",
      message: {
        content: [{ type: "text", text: "Freeform chat across rounds." }],
      },
    });
    chat._appendMessage(tab, {
      type: "assistant",
      uuid: "round-chat-answer",
      message: {
        content: [
          { type: "text", text: "Keep this discussion for the next round." },
        ],
      },
    });
  });
  const drawer = page.locator("[data-chat-drawer-panel]");
  if ((await drawer.getAttribute("data-chat-drawer-mode")) === "mini")
    await drawer.getByRole("button", { name: "Toggle drawer" }).press("Enter");
  await expect(
    page.getByText("Freeform chat across rounds.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Guided" }).click();
  await expect(button("Review rounds")).toBeVisible();
  return snapshot.id;
}

async function assertSharedData(snapshotId) {
  const comments = await rpc("read_project_comments", { projectRoot: source });
  assert.equal(comments["paper.pdf"][0].text, "Shared paper comment");
  assert.match(
    await fs.readFile(path.join(source, "notes.md"), "utf8"),
    /Reviewer checkpoint/,
  );
  const history = await rpc("history_list", {
    projectRoot: source,
    limit: 10,
    offset: 0,
  });
  assert.ok(history.some(({ id }) => id === snapshotId));
  await page.getByRole("tab", { name: "Freeform" }).click();
  await expect(
    page.getByText("Freeform chat across rounds.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Keep this discussion for the next round.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Guided" }).click();
  await expect(button("Review rounds")).toBeVisible();
}

try {
  await launch();
  const chooser = () => dialog("Files to Review");
  await chooser().getByRole("button", { name: "Save", exact: true }).click();
  await expect(chooser()).toBeHidden();
  const first = await review();
  const update = async (action) =>
    rpc("reviewer_workflow_update", {
      expectedRevision: (await workflow()).revision,
      action,
    });
  const added = await update({
    type: "addPoint",
    step: "summary",
    text: "The original round's summary.",
  });
  const pointId = added.viewingPointId;
  const submitted = await update({ type: "submitPoint", pointId });
  await update({
    type: "recordAgentResult",
    pointId,
    pointRevision: submitted.steps[0].points[0].revision,
    response: "Fixture feedback.",
    verdict: "answer",
  });
  await update({ type: "resolvePoint", pointId, resolution: "keptOriginal" });
  await update({ type: "setStageDone", pointId, done: true });
  await update({ type: "view", step: "assessment" });
  const customScale = {
    id: "overall",
    label: "Round-specific scale",
    min: 1,
    max: 3,
    step: 0.5,
  };
  await update({ type: "configureAssessment", dimensions: [customScale] });
  await update({
    type: "setAssessment",
    scores: [
      { dimensionId: "overall", value: 2.5, rationale: "Fixture rationale." },
    ],
  });
  await update({ type: "setAssessmentDone", done: true });
  for (const step of ["strongPoints", "weakPoints", "questions", "feedback"]) {
    await update({ type: "addPoint", step, text: "Draft wording." });
  }
  const original = await update({ type: "view", step: "review" });
  const snapshotId = await saveSharedData();

  await create("Carried", true);
  assert.deepEqual((await review()).files, ["paper.pdf"]);
  const carried = await workflow();
  assert.deepEqual(carried.dimensions, [customScale]);
  assert.equal(carried.viewingStep, "summary");
  assert.deepEqual(carried.events, []);
  assert.deepEqual(carried.assessment, []);
  assert.equal(carried.assessmentDone, false);
  await assertSharedData(snapshotId);

  await app.close();
  app = undefined;
  await launch();
  assert.notEqual(carried.reviewId, first.id);
  assert.equal((await review()).id, carried.reviewId);
  assert.deepEqual(await workflow(), carried);
  await assertSharedData(snapshotId);

  await button("Review rounds").click();
  await row(first.name).check();
  await expect(
    dialog("Manage review rounds").getByText(/2 of 6 done/),
  ).toBeVisible();
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async (_window, options) => ({
      canceled: false,
      filePath: options.defaultPath,
    });
  });
  await button("Export").click();
  const roundSlug = first.name
    .replaceAll("-", "")
    .replace(":", "")
    .replace(" ", "-");
  const exportName = `full-review-${roundSlug}-${format(new Date(), "yyyyMMdd")}.md`;
  await button("Continue").click();
  await expect
    .poll(() =>
      fs.readFile(path.join(source, exportName), "utf8").catch(() => ""),
    )
    .toBe(original.outputs.review);
  assert.equal((await review()).name, "Carried");
  await button("Close").click();

  await create("Empty", false);
  assert.deepEqual((await review()).files, []);
  await expect(chooser()).toBeVisible();
  await chooser().getByRole("button", { name: "Save", exact: true }).click();
  await expect(chooser()).toBeHidden();
  const empty = await workflow();
  assert.deepEqual(
    empty.dimensions.map(({ id }) => id),
    ["overall", "confidence", "novelty", "soundness", "clarity"],
  );
  assert.deepEqual(empty.events, []);
  assert.equal(empty.viewingStep, "summary");

  await button("Review rounds").click();
  await row(first.name).check();
  await button("Open").click();
  await button("Continue").click();
  await expect(manager()).toBeHidden();
  await waitForRound(first.name);
  assert.deepEqual(await workflow(), original);

  await button("Review rounds").click();
  await row("Carried").check();
  await button("Rename").click();
  await manager().getByLabel("Name").fill("Second round");
  await button("Continue").click();
  await expect(row("Second round")).toBeVisible();
  await row("Empty").check();
  await button("Delete").click();
  await button("Continue").click();
  await button("Delete rounds").click();
  await expect(manager().getByRole("checkbox")).toHaveCount(1);
  await button("Close").click();

  assert.deepEqual(errors, []);
  console.log(
    "PASS: round create/open/rename/delete/export/restart and shared comments, chat, files, and Rewind.",
  );
} catch (error) {
  if (page && !page.isClosed())
    console.error((await page.locator("body").innerText()).slice(-2400));
  console.error("Reviewer rounds smoke profile", profile);
  throw error;
} finally {
  await app?.close();
}
