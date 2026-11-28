import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

// Real Electron + native service + a local executable found through normal PATH.
// Build electron:build, the sidecar and native service; start Vite separately.
const desktop = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "catalex-had-workflow-"),
);
const source = path.join(profile, "Paper project");
const bin = path.join(profile, "bin");
const fixture = fileURLToPath(
  new URL("./fixtures/reviewer-codex.mjs", import.meta.url),
);
const codex = path.join(bin, "codex");
const fixtureLog = path.join(profile, "provider-calls.jsonl");
const output = path.resolve(
  desktop,
  "../../output/playwright/electron/reviewer-workflow",
);
const exportedReview = path.join(profile, "review.md");
const exportedTrace = path.join(profile, "deliberation-trace.md");
for (const directory of [source, bin, output])
  await fs.mkdir(directory, { recursive: true });
await fs.copyFile(
  path.join(desktop, "public/examples/paper-standard/main.pdf"),
  path.join(source, "paper.pdf"),
);
const original = await fs.readFile(path.join(source, "paper.pdf"));
const quoteShell = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await fs.writeFile(
  codex,
  `#!/bin/sh\nexec ${quoteShell(process.execPath)} ${quoteShell(fixture)} "$@"\n`,
  { mode: 0o755 },
);
await fs.writeFile(fixtureLog, "");
const env = {
  ...process.env,
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  CATALEX_USER_DATA_DIR: profile,
  CATALEX_DEV_URL: process.env.CATALEX_DEV_URL ?? "http://127.0.0.1:5177",
  CATALEX_SERVICE_PATH:
    process.env.CATALEX_SERVICE_PATH ??
    path.join(desktop, "backend/target/release/catalex-desktop"),
  CATALEX_REVIEW_FIXTURE_LOG: fixtureLog,
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let reviewer;
const errors = [];
const ready = async (page) => {
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("Renderer error:", error.message);
  });
  await page.waitForFunction(
    () => window.catalex && document.querySelector("#root")?.children.length,
  );
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  return page;
};
const rpc = async (page, command, args = {}) => {
  const reply = await page.evaluate(
    ({ command, args }) => window.catalex.invoke(command, args),
    { command, args },
  );
  if ("error" in reply) throw new Error(String(reply.error));
  return reply.result;
};
const state = () => rpc(reviewer, "reviewer_workflow_load");
const point = (workflow, step) =>
  workflow.steps.find((item) => item.id === step).points[0];
const button = (name) => reviewer.getByRole("button", { name, exact: true });
const stepVisible = (step) =>
  reviewer
    .locator(`[data-review-step="${step}"]`)
    .waitFor({ state: "visible" });
async function waitFor(test, description) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${description}`);
}
async function launch() {
  app = await electron.launch({ args: [desktop], env, timeout: 30000 });
  await app.context().addInitScript(() => {
    if (!location.href.startsWith("http://")) return;
    if (localStorage.getItem("catalex-settings")) return;
    // Author and reviewer use the normal application session and settings.
    localStorage.setItem(
      "catalex-settings",
      JSON.stringify({
        version: 26,
        state: {
          defaultAgent: "codex",
          defaultCodexModel: "default",
          enabledProviders: { claude: false, codex: true, pi: false },
        },
      }),
    );
  });
  const main = await ready(await app.firstWindow());
  await main.evaluate(async () => {
    // Use the same Vite module instance as bootstrap, including its HMR query.
    const bootstrap = await (await fetch("/src/renderer/main.tsx")).text();
    const specifier = bootstrap.match(
      /import\(\s*["']([^"']*\/stores\/settings-store\.ts(?:\?[^"']*)?)["']/,
    )?.[1];
    if (!specifier) throw new Error("Settings bootstrap module not found");
    const { useSettingsStore } = await import(specifier);
    useSettingsStore.setState({
      defaultAgent: "codex",
      defaultCodexModel: "default",
      enabledProviders: { claude: false, codex: true, pi: false },
      globalAgentPrompt: "AUTHOR-ONLY-PROMPT",
      reviewerAgentPrompt: `${useSettingsStore.getState().reviewerAgentPrompt}\nREVIEWER-SAVED-PROMPT`,
    });
    const { useOnboardingStore } = await import(
      "/src/renderer/stores/onboarding-store.ts"
    );
    useOnboardingStore.getState().finish();
  });
  await main.evaluate(async (source) => {
    const specifier = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => /\/stores\/document-store\.ts(?:\?|$)/.test(name));
    const { useDocumentStore } = await import(
      specifier ?? "/src/renderer/stores/document-store.ts"
    );
    await useDocumentStore.getState().openProject(source, "reviewer");
  }, source);
  reviewer = main;
  await reviewer.getByTestId("reviewer-project").waitFor();
  const status = await rpc(reviewer, "check_codex_status");
  assert.equal(
    status.binary_path,
    codex,
    "The app must use the local fixture, never a real provider",
  );
  return reviewer;
}
async function quit() {
  const closed = app.waitForEvent("close");
  await app.evaluate(({ app }) => {
    setImmediate(() => app.quit());
  });
  await closed;
  app = undefined;
}
async function displayChat(value) {
  await reviewer
    .locator('[data-workspace-layout-animating="true"]')
    .waitFor({ state: "hidden" });
  const expected = value === "Expanded" ? "half" : "mini";
  const drawer = reviewer.locator("[data-chat-drawer-panel]");
  const current = await drawer.getAttribute("data-chat-drawer-mode");
  // The docked handle sits in the gap above the chat card and toggles its size.
  if (current !== expected)
    await reviewer
      .getByRole("button", { name: "Toggle drawer" })
      .press("Space");
  await waitFor(
    async () =>
      (await reviewer
        .locator("[data-reviewer-chat-mode]")
        .getAttribute("data-reviewer-chat-mode")) === expected,
    "drawer mode changes",
  );
}
async function ask(text) {
  for (const label of ["Show prompt cards", "Show prompts"]) {
    if (await button(label).isVisible()) await button(label).click();
  }
  await reviewer
    .getByRole("textbox", { name: "Review point", exact: true })
    .fill(text);
  await button(
    (await state()).viewingStep === "summary"
      ? "Check summary"
      : "Get feedback",
  ).click();
}
async function resolve(name, step, status) {
  await button(name).click();
  await waitFor(
    async () => point(await state(), step).status === status,
    `${step}: ${status}`,
  );
}
async function openStage(step, label) {
  await reviewer
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: label, exact: true })
    .click();
  await stepVisible(step);
}

async function checkPointStageControls(stage, label) {
  assert.equal(await button("Edit").count(), 0);
  assert.equal(await button("Save changes").count(), 0);
  const add = button(`New ${label}`);
  await add.click();
  assert.equal(await add.getAttribute("aria-current"), "true");
  const text = `Disposable ${label.toLowerCase()}`;
  await reviewer
    .getByRole("textbox", { name: "Review point", exact: true })
    .fill(text);
  await waitFor(
    async () =>
      (await state()).steps.find((item) => item.id === stage).points.length ===
      1,
    `${stage}: new point autosaved`,
  );
  const row = reviewer
    .getByRole("navigation", { name: "Review steps" })
    .getByRole("button", { name: text, exact: true });
  assert.equal(await row.getAttribute("aria-current"), "true");
  assert.equal(
    await row.evaluate((element) => getComputedStyle(element).fontSize),
    await add.evaluate((element) => getComputedStyle(element).fontSize),
  );
  const container = row.locator("..");
  await container
    .getByRole("button", { name: `Delete ${label.toLowerCase()}`, exact: true })
    .click();
  await waitFor(
    async () =>
      row.evaluate(
        (element) =>
          getComputedStyle(element).transform === "matrix(1, 0, 0, 1, -100, 0)",
      ),
    `${stage}: confirmation slides`,
  );
  await waitFor(
    async () =>
      reviewer.evaluate(() => {
        const editor = document.querySelector(".cm-editor");
        const drawer = document.querySelector("[data-chat-drawer-panel]");
        return (
          !!editor &&
          !!drawer &&
          editor.getBoundingClientRect().bottom <=
            drawer.getBoundingClientRect().top
        );
      }),
    `${stage}: editor card sits above the chat card`,
  );
  await reviewer.screenshot({
    path: path.join(output, `${stage}-controls.png`),
  });
  await container
    .getByRole("button", { name: "Cancel delete", exact: true })
    .click();
  assert.equal(
    (await state()).steps.find((item) => item.id === stage).points.length,
    1,
  );
  await container
    .getByRole("button", { name: `Delete ${label.toLowerCase()}`, exact: true })
    .click();
  await container
    .getByRole("button", { name: "Confirm delete", exact: true })
    .click();
  await waitFor(
    async () =>
      (await state()).steps.find((item) => item.id === stage).points.length ===
      0,
    `${stage}: deletion saved`,
  );
  assert.equal(await add.getAttribute("aria-current"), "true");
}

async function selectMainPaper() {
  const reviewFiles = reviewer.getByRole("dialog", { name: "Files to Review" });
  // The project's only PDF is already the main paper.
  await reviewFiles.getByRole("button", { name: "Save", exact: true }).click();
  await stepVisible("summary");
}

try {
  await launch();
  if (process.argv.includes("--layout-only")) {
    await selectMainPaper();
    const title = reviewer.locator(
      "[data-workspace-titlebar] [data-review-stage-title]",
    );
    assert.equal(await title.textContent(), "Summary");
    assert.equal(
      await reviewer.locator('[data-chat-display="Workspace"]').count(),
      0,
    );
    assert.equal(
      await reviewer.locator('[data-sidebar-section="sessions"]').isVisible(),
      false,
    );
    await displayChat("Expanded");
    await reviewer.screenshot({ path: path.join(output, "layout-guided.png") });
    await quit();
    console.log(
      JSON.stringify({ status: "passed", mode: "layout-only", output }),
    );
    process.exit(0);
  }
  const scopedCommands = [
    "execute_claude_code",
    "continue_claude_code",
    "resume_claude_code",
    "execute_codex_code",
    "resume_codex_code",
    "execute_pi_code",
    "resume_pi_code",
  ];
  for (const command of scopedCommands)
    await assert.rejects(
      rpc(reviewer, command),
      /Missing source project/,
      command,
    );
  const blockedCommands = [
    "compact_claude_session",
    "compact_codex_session",
    "reconnect_codex_session",
    "compact_pi_session",
  ];
  for (const command of blockedCommands)
    await assert.rejects(
      rpc(reviewer, command),
      /unavailable in (reviewer chats|reviewer mode)/i,
      command,
    );
  if (process.argv.includes("--guard-only")) {
    assert.equal(await fs.readFile(fixtureLog, "utf8"), "");
    assert.deepEqual(errors, []);
    await quit();
    console.log(
      JSON.stringify({
        status: "passed",
        mode: "guard-only",
        commands: scopedCommands.length + blockedCommands.length,
        profile,
      }),
    );
  } else {
    await selectMainPaper();
    const promptBar = reviewer.locator('[data-prompt-suggestions="compact"]');
    await promptBar.waitFor({ state: "visible" });
    assert.equal(
      await promptBar.locator("[data-prompt-scroll] button").count(),
      2,
    );
    assert.equal(await button("Check summary").isDisabled(), true);
    assert.equal(await button("Suggest wording").isDisabled(), true);
    await reviewer.locator('[data-chat-drawer-mode="nano"]').waitFor();
    await reviewer.evaluate(
      (reviewId) =>
        localStorage.setItem(
          `catalex-reviewer-drawer:${reviewId}`,
          JSON.stringify({ mode: "full" }),
        ),
      (await state()).reviewId,
    );
    await reviewer.reload();
    await stepVisible("summary");
    await reviewer.locator('[data-chat-drawer-mode="nano"]').waitFor();
    await reviewer.screenshot({
      path: path.join(output, "summary-prompt-bar.png"),
    });
    for (const label of ["PDF", "Review"]) {
      await button(`More ${label} view actions`).click();
      await reviewer
        .getByRole("menuitem", { name: `Expand ${label}`, exact: true })
        .click();
      const expanded = reviewer.getByRole("dialog", {
        name: `${label} expanded`,
        exact: true,
      });
      await expanded.waitFor();
      await reviewer.keyboard.press("Escape");
      await expanded.waitFor({ state: "hidden" });

      await button(`More ${label} view actions`).click();
      const opened = app.waitForEvent("window");
      await reviewer
        .getByRole("menuitem", { name: `Pop out ${label}`, exact: true })
        .click();
      const panel = await ready(await opened);
      assert.equal(
        (await rpc(panel, "desktop:project:context")).role,
        "reviewer",
      );
      if (label === "PDF") {
        await panel
          .locator("canvas[data-pdf-rendered-scale]")
          .first()
          .waitFor();
        await assert.rejects(
          rpc(panel, "save_file_if_unchanged"),
          /Source editing is unavailable in reviewer mode/,
        );
        const passage = panel
          .locator(".mupdf-text-layer text")
          .filter({ hasText: "Your abstract here." })
          .first();
        await passage.scrollIntoViewIfNeeded();
        await panel.getByTestId("pdf-scroll-container").focus();
        await passage.evaluate((element) => {
          const selection = window.getSelection();
          selection.removeAllRanges();
          const range = document.createRange();
          range.selectNodeContents(element);
          selection.addRange(range);
          element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
        await panel
          .getByRole("button", { name: "Add comment", exact: true })
          .click();
        await panel
          .getByRole("textbox", { name: "Comment text", exact: true })
          .fill("Note entered from the PDF pop-out.");
      } else {
        assert.equal(
          await panel.locator("[data-panel-window-title]").innerText(),
          "Summary",
        );
        assert.equal(
          await panel
            .getByRole("button", { name: "Previous stage", exact: true })
            .count(),
          0,
        );
        assert.equal(
          await panel
            .getByRole("button", { name: "Next stage", exact: true })
            .count(),
          0,
        );
        assert.equal(
          await panel.locator("[data-review-stage-title]").count(),
          0,
        );
        const point = panel.getByRole("textbox", {
          name: "Review point",
          exact: true,
        });
        await point.fill("Draft entered from the reviewer pop-out.");
        await reviewer
          .getByRole("textbox", { name: "Review point", exact: true })
          .getByText("Draft entered from the reviewer pop-out.")
          .waitFor();
      }
      await panel.screenshot({
        path: path.join(output, `reviewer-panel-${label.toLowerCase()}.png`),
      });
      const closed = panel.waitForEvent("close");
      await app.evaluate(({ BrowserWindow }, url) => {
        BrowserWindow.getAllWindows()
          .find((win) => win.webContents.getURL() === url)
          ?.close();
      }, panel.url());
      await closed;
      if (label === "PDF") {
        assert.ok(
          (await rpc(reviewer, "reviewer_evidence_load")).anchors.some(
            (anchor) => anchor.text === "Note entered from the PDF pop-out.",
          ),
        );
      }
    }
    await reviewer
      .locator("canvas[data-pdf-page-canvas][data-pdf-rendered-scale]")
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    assert.equal(
      await reviewer.locator("[data-chat-drawer-panel]").count(),
      1,
      "The prompt drawer remains visible while the reviewer writes",
    );
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      "",
      "Opening a reviewer project must not submit a provider turn",
    );

    const editor = reviewer.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    await editor.waitFor({ state: "visible" });
    const reviewNavigation = reviewer.getByRole("navigation", {
      name: "Review steps",
    });
    assert.equal(
      await reviewNavigation
        .getByRole("button", { name: "Writing", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await reviewNavigation
        .getByRole("button", { name: "Discussion & refinement", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await reviewer.locator('[data-chat-display="Workspace"]').count(),
      0,
      "Guided offers Mini and Half",
    );
    await editor.fill("A locally saved draft, before requesting assistance.");
    await waitFor(
      async () =>
        point(await state(), "summary")?.originalText ===
        "A locally saved draft, before requesting assistance.",
      "editor autosave",
    );
    assert.equal(
      await editor.evaluate((element) => element === document.activeElement),
      true,
      "Assigning the first saved point ID must not remount the focused editor",
    );
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      "",
      "Editor autosave must not send a provider turn",
    );

    const originalSummary = "The paper introduces a document analysis method.";
    const rewrittenSummary =
      "The paper presents a method for document analysis.";
    const rewriteRequest =
      "Suggest improved wording for this point. Keep my position and my voice.";
    await ask(originalSummary);
    await waitFor(
      async () => point(await state(), "summary").status === "aiResponded",
      "summary response",
    );
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
      "half",
      "Requesting critique opens the shared drawer",
    );
    const titlebar = reviewer.locator("[data-workspace-titlebar]");
    assert.equal(
      await titlebar.locator("[data-review-stage-title]").textContent(),
      "Summary",
    );
    await displayChat("Expanded");
    assert.equal(point(await state(), "summary").originalText, originalSummary);
    assert.equal(
      point(await state(), "summary").finalText,
      null,
      "The check leaves the wording decision to the reviewer",
    );
    await reviewer
      .getByText("The stated contribution can be made more precise.", {
        exact: true,
      })
      .waitFor();
    assert.equal(point(await state(), "summary").proposedText, null);
    const diff = reviewer.locator('[data-proposed-changes-panel="true"]');
    assert.equal(await diff.count(), 0);
    const summaryWorkflow = await state();
    const draftRoot = path.join(
      profile,
      "data/projects",
      summaryWorkflow.reviewerProjectId,
      "reviews",
      summaryWorkflow.reviewId,
      "runtime-data/review-assistance",
    );
    await waitFor(
      async () => (await fs.readdir(draftRoot)).length === 0,
      "Summary removes its temporary working directory",
    );
    assert.equal((await state()).summary.phase, "discussion");
    const callsBeforeNewChat = await fs.readFile(fixtureLog, "utf8");
    const initialSummary = (await state()).steps[0];
    const firstChat = initialSummary.conversations.find(
      (chat) => chat.id === initialSummary.selectedConversationId,
    );
    const beforeSessionPoint = point(await state(), "summary");
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill("Draft for the first conversation");
    await reviewer
      .locator("[data-chat-drawer-panel]")
      .getByRole("button", { name: "New chat", exact: true })
      .click();
    await waitFor(
      async () => (await state()).steps[0].conversations.length === 2,
      "second Summary conversation",
    );
    const secondChat = (await state()).steps[0].conversations[1];
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
      "nano",
    );
    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Review message", exact: true })
        .count(),
      0,
    );
    assert.deepEqual(point(await state(), "summary"), beforeSessionPoint);
    assert.equal(await fs.readFile(fixtureLog, "utf8"), callsBeforeNewChat);
    await button("Suggest wording").click();
    await waitFor(
      async () =>
        (await state()).events.some(
          (event) =>
            event.kind === "agentExchange" &&
            event.detail.conversationId === secondChat.id &&
            event.detail.task === rewriteRequest &&
            event.detail.proposedText === rewrittenSummary,
        ),
      "Suggest wording initializes the second conversation with a proposal",
    );
    await diff.waitFor({ state: "visible" });
    assert.equal(point(await state(), "summary").originalText, originalSummary);
    const callsBeforeSessionChange = await fs.readFile(fixtureLog, "utf8");
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill("Draft for the second conversation");
    await button("Session history").click();
    await reviewer
      .getByRole("menuitem")
      .filter({ hasText: firstChat.title })
      .click();
    await waitFor(
      async () =>
        (await state()).steps[0].selectedConversationId === firstChat.id,
      "restore first conversation",
    );
    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Review message", exact: true })
        .inputValue(),
      "Draft for the first conversation",
    );
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill("");
    await button("Session history").click();
    await reviewer
      .getByRole("menuitem")
      .filter({ hasText: secondChat.title })
      .click();
    await waitFor(
      async () =>
        (await state()).steps[0].selectedConversationId === secondChat.id,
      "restore second conversation",
    );
    await reviewer.reload();
    await stepVisible("summary");
    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Review message", exact: true })
        .inputValue(),
      "Draft for the second conversation",
    );
    await displayChat("Expanded");
    assert.equal(
      await reviewer.locator('[data-sidebar-section="sessions"]').isVisible(),
      false,
      "Half uses drawer sessions",
    );
    const halfTabs = reviewer.locator("[data-chat-tab-strip]");
    assert.equal(await halfTabs.locator("[data-tab-id]").count(), 2);
    await halfTabs
      .getByRole("button", { name: secondChat.title, exact: true })
      .click();
    await waitFor(
      async () =>
        (await state()).steps[0].selectedConversationId === secondChat.id,
      "Half tab selects stage conversation",
    );
    await halfTabs
      .getByRole("button", { name: firstChat.title, exact: true })
      .click();
    await waitFor(
      async () =>
        (await state()).steps[0].selectedConversationId === firstChat.id,
      "Half tab restores conversation",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-half-sessions.png"),
    });

    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      callsBeforeSessionChange,
      "Session navigation never sends a provider turn",
    );
    await resolve("Accept All", "summary", "accepted");
    assert.equal(
      (await state()).summary.phase,
      "completed",
      "Accepting wording completes Summary without changing stages",
    );
    await stepVisible("summary");
    assert.equal((await state()).unlockedSteps.length, 7);
    const summary = point(await state(), "summary");
    assert.equal(summary.originalText, originalSummary);
    assert.equal(summary.finalText, rewrittenSummary);
    assert.equal(summary.evidenceIds.length, 1);
    let evidence = await rpc(reviewer, "reviewer_evidence_load");
    const summaryEvidence = evidence.anchors.find(
      (anchor) => anchor.id === summary.evidenceIds[0],
    );
    assert.ok(summaryEvidence);
    assert.equal(summaryEvidence.kind, "assistant");
    assert.ok(summaryEvidence.quote.length >= 20);
    await reviewer
      .locator("[data-chat-messages]")
      .getByRole("button", {
        name: `p.${summaryEvidence.page}`,
        exact: true,
      })
      .last()
      .click();
    await waitFor(
      async () =>
        (await rpc(reviewer, "reviewer_evidence_load")).anchors.find(
          (anchor) => anchor.id === summaryEvidence.id,
        ).rects.length > 0,
      "exact citation geometry",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-evidence.png"),
    });
    await displayChat("Collapsed");
    await reviewer.locator("[data-chat-composer-mini]").waitFor();
    const miniBar = reviewer.locator("[data-mini-chat-bar]");
    await miniBar.waitFor();
    assert.equal(
      await miniBar
        .getByRole("button", { name: "New chat", exact: true })
        .count(),
      1,
    );
    assert.equal(await miniBar.locator("[data-prompt-suggestions]").count(), 1);
    await waitFor(
      async () =>
        reviewer.evaluate(() => {
          const row = document
            .querySelector("[data-mini-chat-bar]")
            .getBoundingClientRect();
          const input = document
            .querySelector("[data-chat-composer-surface]")
            .getBoundingClientRect();
          return Math.abs(input.top - row.bottom) < 1;
        }),
      "settled Mini composer sits directly under the session row",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-mini-sessions.png"),
    });
    await reviewer
      .getByRole("textbox", { name: "Review message" })
      .fill("Please reconsider this summary.");
    await displayChat("Expanded");
    const mode = () =>
      reviewer
        .locator("[data-reviewer-chat-mode]")
        .getAttribute("data-reviewer-chat-mode");
    await editor.waitFor({ state: "visible" });
    await button("More Review view actions").click();
    await reviewer
      .getByRole("menuitem", { name: "Expand Review", exact: true })
      .click();
    const expandedReview = reviewer.getByRole("dialog", {
      name: "Review expanded",
      exact: true,
    });
    await expandedReview.waitFor({ state: "visible" });
    assert.equal(
      await expandedReview
        .getByRole("textbox", { name: "Review point", exact: true })
        .count(),
      1,
    );
    await expandedReview
      .getByRole("button", { name: "Restore Review", exact: true })
      .click();
    await expandedReview.waitFor({ state: "hidden" });
    assert.equal(
      await reviewer.locator('[data-sidebar-section="sessions"]').isVisible(),
      false,
    );
    await waitFor(
      async () =>
        (await state()).steps[0].conversations.find(
          (chat) => chat.id === firstChat.id,
        )?.draft === "Please reconsider this summary.",
      "discussion draft saved before mode reload",
    );
    await reviewer.reload();
    await stepVisible("summary");
    await waitFor(async () => (await mode()) === "half", "restored Half mode");
    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Review message" })
        .inputValue(),
      "Please reconsider this summary.",
    );
    await reviewer
      .locator("canvas[data-pdf-page-canvas][data-pdf-rendered-scale]")
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await reviewer.screenshot({
      path: path.join(output, "summary-half-chat.png"),
    });
    for (const display of ["Collapsed", "Expanded"]) {
      await displayChat(display);
      assert.equal(
        await reviewer
          .getByRole("textbox", { name: "Review message" })
          .inputValue(),
        "Please reconsider this summary.",
      );
    }
    await button("Send").click();
    await waitFor(async () => {
      const exchange = (await state()).events.findLast(
        (event) => event.kind === "agentExchange",
      );
      return (
        exchange?.detail.task === "Please reconsider this summary." &&
        exchange.detail.response ===
          "The paper compares the method across several datasets." &&
        exchange.pointId === null &&
        exchange.detail.proposedText === null &&
        exchange.detail.points.length === 0 &&
        exchange.detail.evidenceIds.length === 1 &&
        exchange.detail.droppedEvidence === 1
      );
    }, "stage discussion of a resolved summary");
    await reviewer
      .getByText("1 source could not be found in the paper and was removed.", {
        exact: true,
      })
      .waitFor({ state: "visible" });
    assert.equal(await mode(), "half", "Sending preserves Half mode");
    assert.equal(point(await state(), "summary").status, "accepted");
    assert.equal(point(await state(), "summary").finalText, rewrittenSummary);
    await displayChat("Collapsed");

    await openStage("strongPoints", "Strong Points");
    assert.equal((await state()).summary.phase, "completed");
    assert.equal(await mode(), "nano");
    assert.equal(
      (await state()).steps.find((stage) => stage.id === "strongPoints")
        .conversations.length,
      1,
    );
    assert.equal(await button("Edit").count(), 0);
    assert.equal(await button("Save changes").count(), 0);
    assert.equal(await button("New point").count(), 0);
    await button("New Strong point").click();
    await ask("The evaluation is useful.");
    await waitFor(
      async () => point(await state(), "strongPoints").status === "aiResponded",
      "strength response",
    );
    await reviewer
      .getByText("Consider narrowing the strength to the evaluated setting.", {
        exact: true,
      })
      .waitFor();
    assert.equal(await diff.count(), 0);
    assert.equal(point(await state(), "strongPoints").proposedText, null);
    await reviewer.screenshot({
      path: path.join(output, "strong-points-sidebar.png"),
    });
    await button("Session history").click();
    assert.equal(
      await reviewer
        .getByRole("menuitem")
        .filter({ hasText: firstChat.title })
        .count(),
      0,
      "Strong Points cannot select Summary conversations",
    );
    await reviewer.keyboard.press("Escape");
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill(
        "Please reword this strength. I still consider the dataset coverage a strength.",
      );
    await button("Send").click();
    await waitFor(
      async () =>
        point(await state(), "strongPoints").proposedText ===
        "The evaluation adds value.",
      "typed rewriting request receives a proposal",
    );
    await resolve("Reject All", "strongPoints", "keptOriginal");
    const savedStrength = point(await state(), "strongPoints");
    await button("New Strong point").click();
    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Review point", exact: true })
        .locator(".cm-placeholder")
        .isVisible(),
      true,
    );
    await reviewer
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name: savedStrength.originalText, exact: true })
      .click();
    assert.equal(point(await state(), "strongPoints").status, "keptOriginal");
    await button("New Strong point").click();
    await reviewer
      .getByRole("textbox", { name: "Review point", exact: true })
      .fill("Disposable strong point");
    await waitFor(
      async () => (await state()).steps[1].points.length === 2,
      "autosaved point to delete",
    );
    const deleteRow = reviewer
      .getByRole("navigation", { name: "Review steps" })
      .getByRole("button", { name: "Disposable strong point", exact: true })
      .locator("..");
    await deleteRow
      .getByRole("button", { name: "Delete strong point", exact: true })
      .click();
    await waitFor(
      async () =>
        deleteRow
          .getByRole("button", { name: "Disposable strong point", exact: true })
          .evaluate(
            (el) =>
              getComputedStyle(el).transform === "matrix(1, 0, 0, 1, -100, 0)",
          ),
      "shared delete slide",
    );
    await reviewer.screenshot({
      path: path.join(output, "strong-point-delete-confirmation.png"),
    });
    await deleteRow
      .getByRole("button", { name: "Cancel delete", exact: true })
      .click();
    assert.equal((await state()).steps[1].points.length, 2);
    await deleteRow
      .getByRole("button", { name: "Delete strong point", exact: true })
      .click();
    await deleteRow
      .getByRole("button", { name: "Confirm delete", exact: true })
      .click();
    await waitFor(
      async () => (await state()).steps[1].points.length === 1,
      "confirmed point deletion",
    );
    assert.equal((await state()).viewingPointId, savedStrength.id);
    assert.equal(point(await state(), "strongPoints").status, "keptOriginal");

    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill("UNSENT PRIVATE DRAFT");
    if (await button("Show prompt cards").isVisible())
      await button("Show prompt cards").click();
    await button("Find gaps").click();
    await waitFor(
      async () =>
        (await state()).steps.find((item) => item.id === "strongPoints").points
          .length === 2,
      "gap suggestion",
    );
    await waitFor(
      async () =>
        (await state()).events.some(
          (event) =>
            event.kind === "agentExchange" &&
            event.step === "strongPoints" &&
            event.detail.response ===
              "One additional point may be worth considering.",
        ),
      "saved gap exchange",
    );
    const gapExchange = (await state()).events
      .filter((event) => event.kind === "agentExchange")
      .slice(-1)[0];
    assert.equal(
      gapExchange.detail.response,
      "One additional point may be worth considering.",
    );
    assert.equal("context" in gapExchange.detail, false);
    assert.equal("system" in gapExchange.detail, false);
    assert.equal(
      await reviewer.getByText("Sent context", { exact: true }).count(),
      0,
    );
    await reviewer
      .getByText(gapExchange.detail.response, { exact: true })
      .waitFor();
    await button("Reject All").click();
    await waitFor(
      async () =>
        (await state()).steps.find((item) => item.id === "strongPoints")
          .points[1].status === "skipped",
      "declined suggestion",
    );
    await openStage("weakPoints", "Weak Points");
    await checkPointStageControls("weakPoints", "Weak point");

    await ask("[fixture-invalid] Check this weak point.");
    await reviewer
      .getByRole("alert")
      .filter({ hasText: "invalid review response" })
      .waitFor({ state: "visible" });
    assert.equal(point(await state(), "weakPoints").status, "drafting");
    await button("Dismiss review error").click();
    await editor.fill("The experimental scope is limited.");
    if (await button("Show prompt cards").isVisible())
      await button("Show prompt cards").click();
    await button("Retry response").click();
    await waitFor(
      async () => point(await state(), "weakPoints").status === "aiResponded",
      "no-change reply awaiting the reviewer",
    );
    assert.equal(point(await state(), "weakPoints").finalText, null);
    assert.equal(point(await state(), "weakPoints").proposedText, null);
    assert.equal(await diff.count(), 0);
    assert.equal(
      point(await state(), "weakPoints").aiResponse,
      "This is a fair limitation supported by the paper; I have no changes to suggest.",
    );
    await reviewer
      .getByText(
        "This is a fair limitation supported by the paper; I have no changes to suggest.",
        { exact: true },
      )
      .waitFor();
    await resolve("Mark done", "weakPoints", "keptOriginal");
    assert.equal(
      point(await state(), "weakPoints").finalText,
      "The experimental scope is limited.",
    );
    await openStage("questions", "Questions");
    await checkPointStageControls("questions", "Question");

    await ask("[fixture-cancel] Can the method generalize?");
    await waitFor(
      async () =>
        (await fs.readFile(fixtureLog, "utf8")).includes('"cancel":true'),
      "local cancellable provider started",
    );
    await button("Stop").click();
    await reviewer
      .getByRole("alert")
      .filter({ hasText: "cancelled" })
      .waitFor({ state: "visible" });
    assert.equal(point(await state(), "questions").status, "drafting");
    assert.equal(point(await state(), "questions").aiResponse, "");
    await button("Dismiss review error").click();
    await ask("How does the method generalize?");
    await waitFor(
      async () => point(await state(), "questions").status === "aiResponded",
      "question answer",
    );
    await resolve("Mark done", "questions", "keptOriginal");
    await openStage("feedback", "Feedback");
    assert.equal(await button("Edit").count(), 0);
    assert.equal(await button("Save changes").count(), 0);
    await ask("Please clarify the evaluation details.");
    await waitFor(
      async () => point(await state(), "feedback").status === "aiResponded",
      "feedback check response",
    );
    await reviewer
      .getByText(
        "The feedback would be more actionable with a specific request.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await diff.count(), 0);
    await button("Suggest wording").click();
    await button("Accept All").waitFor();
    await reviewer.screenshot({
      path: path.join(output, "feedback-shared-editor.png"),
    });
    await resolve("Discard feedback", "feedback", "discarded");
    await displayChat("Expanded");
    await openStage("assessment", "Assessment");
    assert.equal(
      (await state()).assessment.length,
      0,
      "The agent must not fill human assessment",
    );
    await reviewer
      .locator("nav")
      .getByRole("button", { name: "Set scales", exact: true })
      .click();
    await button("Apply scales").click();
    for (const dimension of (await state()).dimensions) {
      await reviewer
        .locator("nav")
        .getByRole("button", { name: dimension.label, exact: true })
        .click();
      await reviewer
        .getByRole("group", { name: `${dimension.label} score`, exact: true })
        .getByRole("button", { name: "3", exact: true })
        .click();
      await reviewer
        .getByRole("textbox", {
          name: `${dimension.label} rationale`,
          exact: true,
        })
        .fill(`Human rationale for ${dimension.label}.`);
    }
    assert.equal(await button("Save assessment").count(), 0);
    await reviewer
      .locator('[data-review-card="rationale"]')
      .getByRole("textbox")
      .blur();
    await waitFor(
      async () =>
        (await state()).assessment.every((score) =>
          score.rationale.startsWith("Human rationale"),
        ) &&
        (await state()).assessment.length === (await state()).dimensions.length,
    );
    assert.equal(
      await reviewer.locator("[data-chat-drawer-panel]").count(),
      0,
      "Assessment gives its cards the full pane",
    );
    await reviewer.screenshot({
      path: path.join(output, "assessment-sheet.png"),
    });
    const overallBefore = (await state()).assessment.find(
      (score) => score.dimensionId === "overall",
    );
    await reviewer
      .locator("nav")
      .getByRole("button", { name: "Set scales", exact: true })
      .click();
    await reviewer
      .getByRole("spinbutton", {
        name: "Overall Assessment maximum",
        exact: true,
      })
      .fill("2");
    await button("Apply scales").click();
    assert.equal(
      (await state()).assessment.find(
        (score) => score.dimensionId === "overall",
      ).value,
      null,
    );
    assert.equal(
      (await state()).assessment.find(
        (score) => score.dimensionId === "overall",
      ).rationale,
      overallBefore.rationale,
    );
    assert.equal(
      await reviewer
        .getByRole("navigation", { name: "Review steps" })
        .getByRole("button", { name: "Assessment", exact: true })
        .getAttribute("aria-description"),
      "In progress",
    );
    await reviewer
      .getByRole("group", { name: "Overall Assessment score", exact: true })
      .getByRole("button", { name: "2", exact: true })
      .click();
    await openStage("review", "Review");
    await button("Generate review").click();
    await reviewer
      .getByRole("textbox", { name: "Review output", exact: true })
      .waitFor({ state: "visible" });
    const generated = (await state()).outputs;
    assert.ok(generated.review.includes(rewrittenSummary));
    assert.ok(generated.review.includes("The evaluation is useful."));
    assert.ok(
      generated.review.includes("Human rationale for Overall Assessment."),
    );
    assert.ok(!generated.review.includes("Discarded fixture suggestion"));
    assert.ok(!generated.review.includes("The evaluation adds value."));
    assert.ok(generated.trace.includes("The evaluation adds value."));
    assert.ok(
      generated.trace.includes(
        "I still consider the dataset coverage a strength.",
      ),
    );
    assert.ok(generated.trace.includes("KeptOriginal"));
    assert.ok(generated.trace.includes(summary.evidenceIds[0]));
    assert.ok(!generated.trace.includes("UNSENT PRIVATE DRAFT"));

    const edited = `${generated.review}\n\nHuman final edit survives restart.\n`;
    await reviewer
      .getByRole("textbox", { name: "Review output", exact: true })
      .fill(edited);
    assert.equal(await button("Save changes").count(), 0);
    await reviewer
      .getByRole("textbox", { name: "Review output", exact: true })
      .blur();
    await waitFor(
      async () => (await state()).outputs.review === edited,
      "edited review save",
    );
    const savedWorkflow = await state();
    const reviewDirectory = path.join(
      profile,
      "data/projects",
      savedWorkflow.reviewerProjectId,
      "reviews",
      savedWorkflow.reviewId,
    );
    const diskWorkflow = JSON.parse(
      await fs.readFile(path.join(reviewDirectory, "workflow.json"), "utf8"),
    );
    assert.equal(diskWorkflow.version, 2);
    assert.equal(
      diskWorkflow.steps[0].points[0].originalText.document,
      "summary.md",
    );
    assert.equal(diskWorkflow.outputs.review.document, "review.md");
    assert.equal(
      await fs.readFile(path.join(reviewDirectory, "review.md"), "utf8"),
      edited,
    );
    assert.equal(
      await fs.readFile(path.join(reviewDirectory, "trace.md"), "utf8"),
      generated.trace,
    );
    const assessmentDocument = JSON.parse(
      await fs.readFile(path.join(reviewDirectory, "assessment.json"), "utf8"),
    );
    assert.deepEqual(assessmentDocument.scores, savedWorkflow.assessment);
    await app.evaluate(
      ({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      },
      path.join(source, "forbidden.md"),
    );
    await assert.rejects(
      rpc(reviewer, "desktop:reviewer:export", { kind: "review" }),
      /outside the source project/,
    );
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, exportedReview);
    await button("Export review").click();
    await waitFor(
      async () =>
        fs
          .readFile(exportedReview, "utf8")
          .then((value) => value === edited)
          .catch(() => false),
      "review export",
    );
    await reviewer
      .locator("nav")
      .getByRole("button", { name: "Deliberation trace", exact: true })
      .click();
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, exportedTrace);
    await button("Export trace").click();
    await waitFor(
      async () =>
        fs
          .readFile(exportedTrace, "utf8")
          .then((value) => value === generated.trace)
          .catch(() => false),
      "trace export",
    );
    await reviewer.screenshot({
      path: path.join(output, "completed-deliberation.png"),
    });
    const beforeRestart = await state();
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 0);
    evidence = await rpc(reviewer, "reviewer_evidence_load");
    const callsBeforeRestart = await fs.readFile(fixtureLog, "utf8");
    const turns = callsBeforeRestart
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(
      turns.every((turn) => turn.model === "gpt-5.4"),
      "The shared picker must resolve the default placeholder to a discovered model",
    );
    await quit();
    await launch();
    await stepVisible("review");
    const reopened = await state();
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 0);
    assert.deepEqual(reopened, beforeRestart);
    await openStage("summary", "Summary");
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
      "half",
      "The saved drawer size is restored when returning to a prompted stage",
    );
    assert.deepEqual(
      (await rpc(reviewer, "reviewer_evidence_load")).anchors,
      evidence.anchors,
    );
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      callsBeforeRestart,
      "Restart must not replay paid/provider turns",
    );
    assert.deepEqual(
      await fs.readFile(path.join(source, "paper.pdf")),
      original,
    );
    assert.deepEqual(await fs.readdir(source), ["paper.pdf"]);
    assert.deepEqual(errors, []);
    await quit();
    console.log(
      JSON.stringify({
        status: "passed",
        profile,
        output,
        providerCalls: callsBeforeRestart.trim().split("\n").length,
        reviewId: reopened.reviewId,
      }),
    );
  }
} catch (error) {
  await reviewer
    ?.screenshot({ path: path.join(output, "failure.png") })
    .catch(() => {});
  if (reviewer && !reviewer.isClosed())
    console.error((await reviewer.locator("body").innerText()).slice(-16000));
  console.error("Workflow smoke profile:", profile);
  throw error;
} finally {
  await app?.close().catch(() => {});
}
