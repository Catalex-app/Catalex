import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expect as playwrightExpect } from "@playwright/test";
import {
  createReviewerSmoke,
  loadSavedChats,
  loadWorkflow,
  rpc,
  selectMainPaper,
} from "./reviewer-smoke-helpers.mjs";

const expect = playwrightExpect.configure({ timeout: 10000 });
const firstSummary = [
  "# Proposal smoke",
  "",
  "Sites: two clinics.",
  "",
  "Participants completed the same intake form.",
  "The methods section describes the recruitment period.",
  "",
  "Calibration: once per day.",
  "",
  "The paper reports uncertainty for the main comparison.",
  "The supplement lists the evaluation settings.",
  "",
  "Estimator: mean.",
].join("\n");
const mixedSummary = firstSummary
  .replace("two clinics", "three clinics")
  .replace("Estimator: mean.", "Estimator: trimmed median.");
const typedParagraph = "\n\nThe appendix also gives the evaluation dates.";
const typedSummary = mixedSummary + typedParagraph;
const finalSummary = typedSummary
  .replace("three clinics", "four clinics")
  .replace("once per day", "after each run")
  .replace("trimmed median", "weighted median");
const firstQuestions = "Which observations were excluded?";
const finalQuestions =
  "How sensitive is the estimator to missing observations?";

const smoke = await createReviewerSmoke(
  "reviewer-proposal",
  "catalex-had-proposal-",
);
const { source, output, profile } = smoke;
let app;
let page;
let round;
let stepName = "01 Start the review";

const button = (name) => page.getByRole("button", { name, exact: true });
const nav = () => page.getByRole("navigation", { name: "Review steps" });
const step = (id) => page.locator(`[data-review-step="${id}"]`);
const row = (label) => nav().getByRole("button", { name: label, exact: true });
const drawer = () => page.locator("[data-chat-drawer-panel]");
const tabStrip = () => drawer().locator("[data-chat-tab-strip]");
const savedSummaryTab = () => tabStrip().locator("button[data-tab-id]");
const pinnedTab = () => drawer().locator("[data-new-chat-tab]");
const newChat = () =>
  pinnedTab().getByRole("button", { name: "New Chat", exact: true });
const composer = (scope) => scope.locator("textarea[data-chat-composer-input]");
const messages = (scope) => scope.locator("[data-chat-messages]");
const editor = () =>
  page.getByRole("textbox", { name: "Review point", exact: true });
const editorLines = () => editor().locator(":scope > .cm-line");
const panel = () => page.locator("[data-proposed-changes-panel]");
const switcher = () => page.getByRole("group", { name: "Markdown view" });
const compactSwitcher = () =>
  page.getByRole("button", { name: /^Markdown view: (Source|Preview)$/ });
const counter = () =>
  page.getByRole("group", { name: "Change navigation" }).getByRole("status");
const chunk = (decision) =>
  page
    .locator(
      `[data-review-card="editor"] .cm-deletedChunk button[name="${decision}"]`,
    )
    .first();
const draftLink = (scope) =>
  scope.getByRole("button", { name: "Review draft (1 change)", exact: true });
const readStage = (file) => fs.readFile(path.join(round, file), "utf8");
const expectStageFile = (file, text) =>
  expect
    .poll(() => readStage(file).catch(() => null), { message: file })
    .toBe(text);
const expectEditor = (text) =>
  expect(editorLines()).toHaveText(text.split("\n"));

async function openStage(id, label) {
  await row(label).click();
  await expect(step(id)).toBeVisible();
}

async function writingPermission(scope) {
  await scope.getByRole("button", { name: "Permission", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Permission", exact: true });
  for (const name of ["Ask for approval", "Need approval"]) {
    const option = dialog.getByRole("button", { name, exact: true });
    await option.click();
    await expect(option).toHaveAttribute("aria-pressed", "true");
  }
  await dialog.press("Escape");
}

async function switchMarkdownView(current, next) {
  const selected = switcher().getByRole("button", {
    name: current,
    exact: true,
    pressed: true,
  });
  const compact = button(`Markdown view: ${current}`);
  await expect(selected.or(compact).first()).toBeVisible();
  if (await selected.isVisible()) {
    await switcher().getByRole("button", { name: next, exact: true }).click();
  } else {
    await compact.click();
    await page.getByRole("menuitemradio", { name: next, exact: true }).click();
  }
}

async function send(scope, marker) {
  const input = composer(scope);
  await input.fill(`SMOKE_EDIT_${marker}`);
  await input.press("Enter");
}

async function expectProposal() {
  await expect(
    panel().getByText("Review draft", { exact: true }),
  ).toBeVisible();
  await expect(button("Accept All")).toBeEnabled();
  await expect(button("Reject All")).toBeEnabled();
}

async function settle(action, file, text) {
  await button(action).click();
  await expect(panel()).toHaveCount(0);
  await expectStageFile(file, text);
}

async function captureFailure() {
  const target = page ?? app?.windows()[0];
  if (target && !target.isClosed())
    await target
      .screenshot({ path: path.join(output, "failure.png"), timeout: 3000 })
      .catch((error) =>
        console.error("Could not save failure screenshot:", error.message),
      );
}

function progress(name) {
  stepName = name;
  console.log(name);
}

async function chats() {
  const saved = await loadSavedChats(page);
  return saved
    .map(({ shared_session_id, reviewStage, title, messages }) => ({
      id: shared_session_id,
      reviewStage,
      title,
      messages,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function checkTrace() {
  const trace = page.getByRole("article", { name: "Trace disclosure" });
  await expect(trace).toBeVisible();
  const summary = trace.getByRole("listitem").filter({
    has: page.getByRole("button", { name: /^Summary \d/ }),
  });
  const questions = trace.getByRole("listitem").filter({
    has: page.getByRole("button", { name: /^Questions \d/ }),
  });
  for (const section of [summary, questions]) {
    const toggle = section.getByRole("button");
    if ((await toggle.getAttribute("aria-expanded")) !== "true")
      await toggle.click();
  }
  // Trace records one decision per stage proposal. A mixed settlement is accepted.
  const summaryPairs = summary.locator("[data-trace-pair]");
  await expect(
    summaryPairs.filter({ hasText: "Reviewer's wording" }),
  ).toHaveCount(2);
  await expect(
    summaryPairs.filter({ hasText: "Assistant offered" }),
  ).toHaveCount(1);
  await expect(questions.locator("[data-trace-pair]")).toHaveCount(1);
  await expect(
    questions.getByText("Accepted wording · Free Discussion", { exact: true }),
  ).toBeVisible();
  const { trace: data } = (await loadWorkflow(page)).outputs;
  for (const [label, accepted, declined] of [
    ["Summary", 2, 1],
    ["Questions", 1, 0],
  ]) {
    const stage = data.stages.find((stage) => stage.label === label);
    assert.equal(
      stage.accepted.length,
      accepted,
      `${label} accepted suggestions`,
    );
    assert.equal(
      stage.declined.length,
      declined,
      `${label} declined suggestions`,
    );
    assert.equal(stage.pending, undefined, `${label} pending suggestion`);
    if (label === "Questions")
      assert.equal(stage.accepted[0].from_free_discussion, true);
  }
  assert.equal(data.overview[2], "3 of 4");
  return data;
}

try {
  progress("01 Start the review and save the original Summary");
  app = await smoke.launch();
  page = await smoke.openReviewer(app);
  page.setDefaultTimeout(10000);
  await smoke.checkFixture(page);
  await selectMainPaper(page);
  await expect(
    page.getByRole("tablist", {
      name: "Workspace assistant mode",
      exact: true,
    }),
  ).toHaveAttribute("data-active-mode", "guided");
  await expect(
    page.locator("[data-workspace-titlebar] [data-review-stage-title]"),
  ).toHaveText("Summary");
  ({ agentProjectRoot: round } = await rpc(page, "desktop:reviewer:context"));
  assert.equal((await loadWorkflow(page)).mainPdf, "paper.pdf");
  await editor().fill(firstSummary);
  await expectStageFile("summary.md", firstSummary);

  progress("02 Review three Summary chunks without changing the saved text");
  // A fresh Summary has a prompt-only drawer. Start its chat with a text-only check.
  await expect(drawer()).toHaveAttribute("data-chat-drawer-mode", "nano");
  await writingPermission(drawer());
  await drawer()
    .getByRole("button", { name: "Check my draft", exact: true })
    .click();
  const seedReply = "The stated contribution can be made more precise.";
  await expect(drawer()).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(messages(drawer()).getByText(seedReply)).toBeVisible();
  await expect
    .poll(async () =>
      (await chats()).some(
        ({ reviewStage, messages }) =>
          reviewStage === "summary" &&
          messages.some(
            (message) =>
              message.type === "assistant" &&
              message.message?.content?.some(
                (block) =>
                  block.type === "text" && block.text.includes(seedReply),
              ),
          ),
      ),
    )
    .toBe(true);
  await send(drawer(), "SUMMARY");
  await expectProposal();
  await expect(counter()).toHaveText("1/3");
  await expect(chunk("accept")).toBeVisible();
  await expect(chunk("reject")).toBeVisible();
  assert.equal(await readStage("summary.md"), firstSummary);
  await expect(draftLink(drawer())).toBeVisible();
  await expect(switcher()).toHaveCount(0);
  await expect(compactSwitcher()).toHaveCount(0);

  progress("03 Accept, reject, edit and accept the remaining chunks");
  await chunk("accept").click();
  await expect(counter()).toHaveText("1/2");
  await chunk("reject").click();
  await expect(counter()).toHaveText("1/1");
  const found = await editor().evaluate(async (element) => {
    const moduleUrl = performance
      .getEntriesByType("resource")
      .map(({ name }) => name)
      .find((name) => /\/@codemirror_view\.js(?:\?|$)/.test(name));
    const { EditorView } = await import(
      moduleUrl ?? "/node_modules/.vite/deps/@codemirror_view.js"
    );
    const view = EditorView.findFromDOM(element);
    if (!view) throw new Error("Could not find the active CodeMirror view");
    const from = view.state.doc.toString().indexOf("Estimator: median.");
    if (from === -1) return false;
    const start = from + "Estimator: ".length;
    view.dispatch({
      selection: { anchor: start, head: start + "median".length },
    });
    view.focus();
    return true;
  });
  assert.ok(found, "The final proposed chunk must contain Estimator: median.");
  await page.keyboard.insertText("trimmed median");
  await expect(editorLines()).toContainText(["Estimator: trimmed median."]);
  assert.equal(await readStage("summary.md"), firstSummary);
  await chunk("accept").click();
  await expect(panel()).toHaveCount(0);
  await expectStageFile("summary.md", mixedSummary);
  await expectEditor(mixedSummary);
  await switchMarkdownView("Source", "Preview");
  await expect(
    page
      .getByTestId("markdown-preview")
      .frameLocator("iframe")
      .getByRole("heading", { name: "Proposal smoke", exact: true }),
  ).toBeVisible();
  await expect(editor()).toBeHidden();
  await switchMarkdownView("Preview", "Source");
  await expectEditor(mixedSummary);

  progress("04 Type in Summary and verify the normal save");
  await editor().press("ControlOrMeta+End");
  await page.keyboard.insertText(typedParagraph);
  await expectStageFile("summary.md", typedSummary);
  await expectEditor(typedSummary);

  progress("05 Reject All and preserve Summary");
  await send(drawer(), "SUMMARY");
  await expectProposal();
  await expect(counter()).toHaveText("1/3");
  await settle("Reject All", "summary.md", typedSummary);

  progress("06 Drop the outside file and accept the Summary draft");
  const notice = page.getByText(
    "Changes outside the review sections were not applied: notes.md",
    { exact: true },
  );
  await send(drawer(), "OUTSIDE");
  await expect(notice).toBeVisible();
  await expectProposal();
  await assert.rejects(fs.stat(path.join(round, "notes.md")), {
    code: "ENOENT",
  });
  await settle("Accept All", "summary.md", finalSummary);
  await assert.rejects(fs.stat(path.join(round, "notes.md")), {
    code: "ENOENT",
  });

  progress("07 Open a Questions proposal from a new Free Discussion chat");
  await openStage("questions", "Questions");
  await editor().fill(firstQuestions);
  await expectStageFile("questions.md", firstQuestions);
  await nav()
    .locator("[data-review-discussion-row]")
    .getByRole("button", { name: "New tab", exact: true })
    .click();
  const discussion = step("freeDiscussion");
  await expect(discussion).toBeVisible();
  await writingPermission(discussion);
  await send(discussion, "QUESTIONS");
  await expect(row("Questions. Proposal waiting")).toBeVisible();
  assert.equal(await readStage("questions.md"), firstQuestions);
  await draftLink(discussion).click();
  await expect(step("questions")).toBeVisible();
  await expectProposal();
  await settle("Accept All", "questions.md", finalQuestions);

  progress("08 Check the pinned unsent tab and the native chat pop-out");
  await openStage("summary", "Summary");
  await expect(drawer()).toHaveAttribute("data-chat-drawer-mode", "half");
  const sessions = path.join(path.dirname(round), "sessions");
  const sharedSessionFiles = async () =>
    (await fs.readdir(sessions))
      .filter((name) => name.endsWith(".json"))
      .sort();
  const filesBefore = await sharedSessionFiles();
  const newTab = drawer().getByRole("button", { name: "New tab", exact: true });
  await newTab.click();
  await expect(newChat()).toBeVisible();
  await expect(newTab).toBeDisabled();
  assert.ok(
    (await pinnedTab().boundingBox()).x > (await tabStrip().boundingBox()).x,
  );
  const pinnedTabId = await newChat().getAttribute("data-tab-id");
  assert.ok(pinnedTabId, "Pinned New Chat has a tab ID");
  const composerDraft = "Unsent draft for the proposal smoke";
  await composer(drawer()).fill(composerDraft);
  assert.deepEqual(await sharedSessionFiles(), filesBefore);

  const menu = page.getByRole("menu", {
    name: "Chat session actions",
    exact: true,
  });
  // Both roles disable the context menu on the pinned, unsent chat.
  await expect(
    pinnedTab().locator('[data-slot="context-menu-trigger"]'),
  ).toHaveAttribute("data-disabled", "");
  await newChat().click({ button: "right" });
  await expect(menu).toHaveCount(0);

  const savedTitle = (await savedSummaryTab().innerText()).trim();
  await savedSummaryTab().click({ button: "right" });
  const popout = menu.getByRole("menuitem", {
    name: "Open in pop-out",
    exact: true,
  });
  await expect(popout).toBeEnabled();
  await expect(
    menu.getByRole("menuitem", { name: "Archive chat", exact: true }),
  ).toHaveCount(0);
  const [window] = await Promise.all([
    app.waitForEvent("window", { timeout: 10000 }),
    popout.click(),
  ]);
  await smoke.ready(window);
  await expect(window.locator("[data-panel-window-title]")).toHaveText(
    savedTitle,
  );
  await expect(
    messages(window).getByText("SMOKE_EDIT_OUTSIDE", { exact: true }),
  ).toBeVisible();
  const nativeWindow = await app.browserWindow(window);
  await Promise.all([
    window.waitForEvent("close", { timeout: 10000 }),
    nativeWindow.evaluate((native) => native.close()),
  ]);
  assert.deepEqual(await sharedSessionFiles(), filesBefore);

  progress("09 Refuse comments on Summary and save a PDF comment");
  const comment = {
    id: "proposal-smoke-comment",
    text: "PDF comment from proposal smoke",
    from: 0,
    to: 0,
    line: 1,
    color: "blue",
  };
  const saveComment = (projectRoot, filePath, after) =>
    rpc(page, "update_project_comment", {
      projectRoot,
      patch: { filePath, id: after.id, before: null, after },
    });
  await assert.rejects(
    saveComment(round, "summary.md", comment),
    /Duet stage files do not support comments/,
  );
  await saveComment(source, "paper.pdf", {
    ...comment,
    pdf: {
      fingerprint: createHash("sha1").update(smoke.original).digest("hex"),
      text: "Title",
      regions: [{ page: 1, x: 15, y: 20, width: 45, height: 10 }],
    },
  });
  const comments = await rpc(page, "read_project_comments", {
    projectRoot: source,
  });
  assert.equal(
    comments["paper.pdf"].find(({ id }) => id === comment.id)?.text,
    comment.text,
  );

  progress("10 Verify Trace decisions and export");
  // Fill the remaining required fields so the real Trace export becomes enabled.
  for (const [id, label] of [
    ["strongPoints", "Strong Points"],
    ["weakPoints", "Weak Points"],
    ["feedback", "Feedback"],
  ]) {
    await openStage(id, label);
    await editor().fill(`Reviewer text for ${label}.`);
  }
  await openStage("assessment", "Assessment");
  for (const { label } of (await loadWorkflow(page)).dimensions)
    await page
      .getByRole("slider", { name: `${label} score`, exact: true })
      .press("Home");
  await openStage("trace", "Trace");
  const trace = await checkTrace();
  const stepsBefore = (await loadWorkflow(page)).steps;
  const chatsBefore = await chats();
  assert.deepEqual(chatsBefore.map(({ reviewStage }) => reviewStage).sort(), [
    "freeDiscussion",
    "summary",
  ]);
  const exportPath = path.join(source, "proposal-trace.md");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, exportPath);
  await button("Export Trace").click();
  await expect
    .poll(() => fs.readFile(exportPath, "utf8").catch(() => ""))
    .toMatch(/^# Trace\n/);
  assert.match(
    await fs.readFile(exportPath, "utf8"),
    /Suggestions accepted: 3 of 4/,
  );

  progress(
    "11 Reload and confirm the unsent draft, saved chats, stage texts and Trace persisted",
  );
  await openStage("summary", "Summary");
  await newChat().click();
  // Drafts are stored in the checkpoint even before a shared session exists.
  await expect
    .poll(async () => {
      const checkpoint = await rpc(page, "desktop:chat:checkpoint-load", {
        projectRoot: round,
      });
      return {
        activeTabId: checkpoint?.activeTabId,
        input: checkpoint?.tabs.find(({ id }) => id === pinnedTabId)?.draft
          .input,
      };
    })
    .toEqual({ activeTabId: pinnedTabId, input: composerDraft });

  await page.reload();
  await expect(step("summary")).toBeVisible();
  await expect(drawer()).toHaveAttribute("data-chat-drawer-mode", "half");
  await expect(newChat()).toHaveAttribute("data-tab-id", pinnedTabId);
  await expect(pinnedTab().locator("[data-chat-tab]")).toHaveAttribute(
    "data-active",
    "true",
  );
  await expect(composer(drawer())).toHaveValue(composerDraft);
  assert.deepEqual((await loadWorkflow(page)).steps, stepsBefore);
  assert.deepEqual(await chats(), chatsBefore);
  assert.deepEqual(await sharedSessionFiles(), filesBefore);
  await expectEditor(finalSummary);
  assert.equal(await readStage("summary.md"), finalSummary);
  await savedSummaryTab().click();
  await expect(
    messages(drawer()).getByText("SMOKE_EDIT_OUTSIDE", { exact: true }),
  ).toBeVisible();
  await openStage("questions", "Questions");
  await expectEditor(finalQuestions);
  assert.equal(await readStage("questions.md"), finalQuestions);
  await openStage("freeDiscussion", "Free Discussion");
  await expect(
    messages(step("freeDiscussion")).getByText("SMOKE_EDIT_QUESTIONS", {
      exact: true,
    }),
  ).toBeVisible();
  await openStage("trace", "Trace");
  assert.deepEqual(await checkTrace(), trace);
  assert.deepEqual(smoke.errors, []);

  console.log("PASS Reviewer proposal smoke");
} catch (error) {
  await captureFailure();
  console.error(`${stepName} — ${error.message}`);
  console.error(`Profile ${profile}\nArtifacts ${output}`);
  process.exitCode = 1;
} finally {
  await app?.close();
}
