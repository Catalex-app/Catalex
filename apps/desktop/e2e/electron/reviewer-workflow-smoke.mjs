import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "date-fns";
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
const state = async () => {
  const { project } = await rpc(reviewer, "desktop:reviewer:context");
  return rpc(reviewer, "reviewer_workflow_load", {
    expectedReviewId: project.review.id,
  });
};
const composer = () =>
  reviewer.locator(
    "[data-chat-drawer-panel] textarea[data-chat-composer-input]",
  );
const savedChats = async () => {
  const { agentProjectRoot } = await rpc(reviewer, "desktop:reviewer:context");
  const args = { projectPath: agentProjectRoot };
  const sessions = await rpc(reviewer, "list_shared_sessions", args);
  return Promise.all(
    sessions.map(({ shared_session_id }) =>
      rpc(reviewer, "load_shared_session", {
        ...args,
        sharedSessionId: shared_session_id,
      }),
    ),
  );
};
const waitForSavedTurn = (reviewStage, text) =>
  waitFor(
    async () =>
      (await savedChats()).some(
        (chat) =>
          chat.reviewStage === reviewStage &&
          chat.messages.some(
            (message) =>
              message.type === "assistant" &&
              message.message?.content?.some(
                (block) => block.type === "text" && block.text.includes(text),
              ),
          ),
      ),
    `saved ${reviewStage} reply`,
  );
const comments = () =>
  rpc(reviewer, "read_project_comments", { projectRoot: source });
const allNotes = (files) => Object.values(files).flat();
const stageData = (workflow, step) =>
  workflow.steps.find((item) => item.id === step);
const button = (name) => reviewer.getByRole("button", { name, exact: true });
const stepVisible = (step) =>
  reviewer
    .locator(`[data-review-step="${step}"]`)
    .waitFor({ state: "visible" });
const drawerIsInsideEditor = (page) =>
  page.locator('[data-review-card="editor"]').evaluate((editor) => {
    const drawer = editor.querySelector("[data-chat-drawer-panel]");
    if (!drawer) return false;
    const outer = editor.getBoundingClientRect();
    const inner = drawer.getBoundingClientRect();
    return (
      inner.left > outer.left &&
      inner.right < outer.right &&
      inner.top > outer.top &&
      inner.bottom < outer.bottom
    );
  });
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
  if (current === "mini" && expected === "half") {
    await drawer.getByRole("button", { name: "Toggle drawer" }).press("Enter");
  } else if (current !== expected) {
    await drawer.locator(`[data-chat-display="${value}"]`).click();
  }
  await waitFor(
    async () =>
      (await reviewer
        .locator("[data-reviewer-chat-mode]")
        .getAttribute("data-reviewer-chat-mode")) === expected,
    "drawer mode changes",
  );
}
async function showPrompts() {
  for (const label of ["Show prompt cards", "Show prompts"]) {
    if (await button(label).isVisible()) await button(label).click();
  }
}
async function ask(text) {
  await showPrompts();
  await reviewer
    .getByRole("textbox", { name: "Review point", exact: true })
    .fill(text);
  await button("Check my draft").click();
}
async function markDone(step) {
  await reviewer.locator("[data-review-stage-status]").click();
  await reviewer
    .getByRole("menuitemradio", { name: "Done", exact: true })
    .click();
  await waitFor(
    async () => stageData(await state(), step)?.done,
    `${step}: Done`,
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
  const nav = reviewer.getByRole("navigation", { name: "Review steps" });
  assert.equal(
    await nav.getByRole("button", { name: `Expand ${label}` }).count(),
    0,
  );
  assert.equal(
    await nav.getByRole("button", { name: `Collapse ${label}` }).count(),
    0,
  );
  const editor = reviewer.getByRole("textbox", {
    name: "Review point",
    exact: true,
  });
  const text = "Disposable draft text";
  await editor.fill(text);
  await waitFor(
    async () => stageData(await state(), stage)?.text === text,
    `${stage}: text autosaved`,
  );
  assert.equal(
    await nav.getByRole("button", { name: text, exact: true }).count(),
    0,
  );
  await waitFor(
    () => drawerIsInsideEditor(reviewer),
    `${stage}: drawer floats inside the editor card`,
  );
  await reviewer.screenshot({
    path: path.join(output, `${stage}-controls.png`),
  });
  await editor.fill("");
  await waitFor(
    async () => stageData(await state(), stage)?.text === "",
    `${stage}: emptied text autosaved`,
  );
  await openStage(stage, label);
  await editor.locator(".cm-placeholder").waitFor({ state: "visible" });
  await reviewer
    .locator("[data-chat-drawer-panel]")
    .waitFor({ state: "detached" });
}

async function selectMainPaper() {
  // A project with no chosen files starts on the Files to Review page, and
  // the project's only PDF is already the main paper.
  await reviewer
    .getByRole("button", { name: "Start Review", exact: true })
    .click();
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
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 0);
    await reviewer.screenshot({ path: path.join(output, "layout-guided.png") });
    await quit();
    console.log(
      JSON.stringify({ status: "passed", mode: "layout-only", output }),
    );
    process.exit(0);
  }
  if (process.env.CATALEX_501_SCREENSHOTS) {
    const opening = app.waitForEvent("window");
    await rpc(reviewer, "open_settings_window", {
      section: "agent",
      provider: "codex",
    });
    const settings = await ready(await opening);
    await settings
      .getByRole("tablist", { name: "Instructions role" })
      .getByRole("tab", { name: "Reviewer", exact: true })
      .click();
    await settings
      .getByRole("button", { name: "Show app instructions" })
      .click();
    const fixed = settings.getByLabel("App instructions", { exact: true });
    await settings.waitForFunction(() =>
      document
        .querySelector('[aria-label="App instructions"]')
        ?.value.includes("You are in a Catalex Reviewer project"),
    );
    assert.match(
      await fixed.inputValue(),
      /^You are in a Catalex Reviewer project/,
    );
    const native = await app.browserWindow(settings);
    await native.evaluate((window) => window.setSize(960, 940));
    await fixed.evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    await settings.mouse.move(5, 5);
    await settings.screenshot({
      path: path.join(
        process.env.CATALEX_501_SCREENSHOTS,
        "settings-reviewer.png",
      ),
      animations: "disabled",
    });
    await fixed.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await settings.screenshot({
      path: path.join(
        process.env.CATALEX_501_SCREENSHOTS,
        "settings-reviewer-citations.png",
      ),
      animations: "disabled",
    });
    await settings.close();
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
    await assert.rejects(rpc(reviewer, command), /Missing draft path/, command);
  const unavailableCommands = [
    "compact_claude_session",
    "compact_codex_session",
    "compact_pi_session",
  ];
  for (const command of unavailableCommands)
    await assert.rejects(
      rpc(reviewer, command),
      /unavailable in Reviewer mode/,
      command,
    );
  const validatedCommands = [
    ["reconnect_codex_session", "tabId"],
    ["apply_agent_workspace", "sessionId"],
  ];
  for (const [command, argument] of validatedCommands)
    await assert.rejects(
      rpc(reviewer, command),
      new RegExp(`Invalid argument ${argument}`),
      command,
    );
  const { agentProjectRoot } = await rpc(reviewer, "desktop:reviewer:context");
  await rpc(reviewer, "desktop:chat:checkpoint-load", {
    projectRoot: agentProjectRoot,
  });
  assert.deepEqual(
    await rpc(reviewer, "list_shared_sessions", {
      projectPath: agentProjectRoot,
    }),
    [],
  );
  if (process.argv.includes("--guard-only")) {
    assert.equal(await fs.readFile(fixtureLog, "utf8"), "");
    assert.deepEqual(errors, []);
    await quit();
    console.log(
      JSON.stringify({
        status: "passed",
        mode: "guard-only",
        commands:
          scopedCommands.length +
          unavailableCommands.length +
          validatedCommands.length +
          2,
        profile,
      }),
    );
  } else {
    await selectMainPaper();
    const findEditor = reviewer.getByRole("textbox", {
      name: "Review point",
      exact: true,
    });
    await findEditor.focus();
    await app.evaluate(({ app, BrowserWindow }, url) => {
      // The smoke keeps native windows in the background.
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.webContents.getURL() === url,
      );
      app.emit("browser-window-focus", {}, window);
    }, reviewer.url());
    await waitFor(
      () =>
        app.evaluate(({ Menu }) => {
          const find = Menu.getApplicationMenu().getMenuItemById("find");
          return find?.enabled && /\+F$/i.test(find.accelerator ?? "");
        }),
      "Guided editor's native Find accelerator",
    );
    await app.evaluate(({ Menu, BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.webContents.getURL() === url,
      );
      Menu.getApplicationMenu()
        .getMenuItemById("find")
        .click(undefined, window);
    }, reviewer.url());
    const findBar = reviewer
      .locator('[data-review-card="editor"]')
      .getByTestId("editor-search-panel");
    await findBar.waitFor({ state: "visible" });
    await findBar.getByRole("button", { name: "Close", exact: true }).click();
    await findBar.waitFor({ state: "hidden" });
    assert.equal(
      await findEditor.evaluate((node) => node === document.activeElement),
      true,
    );

    const summaryDrawer = reviewer.locator("[data-chat-drawer-panel]");
    assert.equal(await summaryDrawer.count(), 0);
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
    assert.equal(await summaryDrawer.count(), 0);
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
        assert.equal(await panel.locator(".cm-content").count(), 0);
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
          .locator("[data-selection-toolbar]")
          .getByRole("button", { name: "Comment", exact: true })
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
        const floatingDrawer = panel
          .locator('[data-review-card="editor"]')
          .locator("[data-chat-drawer-panel]");
        const floatingEditor = panel.getByRole("textbox", {
          name: "Review point",
          exact: true,
        });
        await floatingEditor.waitFor();
        await floatingEditor.fill("Draft entered from the reviewer pop-out.");
        // As in Author, a popped-out panel has no chat drawer.
        assert.equal(await floatingDrawer.count(), 0);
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
          allNotes(await comments()).some(
            (anchor) => anchor.text === "Note entered from the PDF pop-out.",
          ),
        );
      }
    }
    await reviewer
      .locator("canvas[data-pdf-page-canvas][data-pdf-rendered-scale]")
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await summaryDrawer.waitFor();
    assert.equal(
      await summaryDrawer.getAttribute("data-chat-drawer-mode"),
      "nano",
    );
    assert.equal(await composer().count(), 0);
    assert.equal(await button("Check my draft").isEnabled(), true);
    assert.equal(await button("Suggest wording").isEnabled(), true);
    await reviewer.screenshot({
      path: path.join(output, "summary-prompt-bar.png"),
    });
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
        stageData(await state(), "summary")?.text ===
        "A locally saved draft, before requesting assistance.",
      "editor autosave",
    );
    assert.equal(
      await editor.evaluate((element) => element === document.activeElement),
      true,
      "The first save must not remount the focused editor",
    );
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      "",
      "Editor autosave must not send a provider turn",
    );

    const originalSummary = "The paper introduces a document analysis method.";
    const checkTitle = "Check my draft against the paper and exp...";
    const rewriteRequest =
      "Suggest improved wording for this point. Keep my position and my voice.";
    const rewriteTitle = "Suggest improved wording for this point....";
    const checkReply = "The stated contribution can be made more precise.";
    await ask(originalSummary);
    await reviewer.getByText(checkReply).waitFor();
    await waitForSavedTurn("summary", checkReply);
    assert.equal(
      await summaryDrawer.getAttribute("data-chat-drawer-mode"),
      "half",
    );
    assert.equal(
      await reviewer
        .locator("[data-workspace-titlebar] [data-review-stage-title]")
        .textContent(),
      "Summary",
    );
    assert.equal(stageData(await state(), "summary").text, originalSummary);
    const diff = reviewer.locator('[data-proposed-changes-panel="true"]');
    assert.equal(await diff.count(), 0);

    const callsBeforeNewChat = await fs.readFile(fixtureLog, "utf8");
    await composer().fill("Draft for the first chat");
    await summaryDrawer
      .getByRole("button", { name: "New chat", exact: true })
      .click();
    await waitFor(
      async () => (await composer().inputValue()) === "",
      "new Summary chat",
    );
    await summaryDrawer
      .getByRole("button", { name: "New Chat", exact: true })
      .waitFor();
    assert.equal(await fs.readFile(fixtureLog, "utf8"), callsBeforeNewChat);
    await showPrompts();
    await button("Suggest wording").click();
    await summaryDrawer.getByText(rewriteRequest, { exact: true }).waitFor();
    await waitForSavedTurn("summary", "Here is a wording suggestion");
    assert.equal(await diff.count(), 0);
    await composer().fill("Draft for the second chat");

    const callsBeforeSessionChange = await fs.readFile(fixtureLog, "utf8");
    const chooseChat = async (title) => {
      await button("Session history").click();
      await reviewer.getByRole("menuitem").filter({ hasText: title }).click();
    };
    await chooseChat(checkTitle);
    await waitFor(
      async () =>
        (await composer().inputValue()) === "Draft for the first chat",
      "restored first draft",
    );
    await chooseChat(rewriteTitle);
    await waitFor(
      async () =>
        (await composer().inputValue()) === "Draft for the second chat",
      "restored second draft",
    );
    // As in Author, unsent composer text is not kept across a reload.
    await reviewer.reload();
    await stepVisible("summary");
    await displayChat("Expanded");
    assert.equal(
      await reviewer.locator('[data-sidebar-section="sessions"]').isVisible(),
      false,
    );
    const halfTabs = summaryDrawer.locator("[data-chat-tab-strip]");
    assert.equal(await halfTabs.locator("[data-tab-id]").count(), 2);
    await halfTabs
      .getByRole("button", { name: checkTitle, exact: true })
      .click();
    await reviewer.getByText(checkReply).waitFor();
    await reviewer.screenshot({
      path: path.join(output, "summary-half-sessions.png"),
    });
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      callsBeforeSessionChange,
    );
    assert.equal(stageData(await state(), "summary").done, false);
    await markDone("summary");
    assert.equal(stageData(await state(), "summary").text, originalSummary);
    const savedComments = await comments();
    const messages = reviewer.locator("[data-chat-messages]");
    assert.equal(
      await messages.getByText("Sources", { exact: true }).count(),
      0,
    );
    await messages
      .getByRole("button", { name: "Show reference 1", exact: true })
      .click();
    const highlight = reviewer
      .locator("[data-pdf-reference-highlight]")
      .first();
    await highlight.waitFor({ state: "visible" });
    assert.deepEqual(await comments(), savedComments);
    assert.equal(
      await reviewer
        .getByRole("dialog", { name: "PDF comment", exact: true })
        .count(),
      0,
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-evidence.png"),
    });
    await reviewer
      .getByTestId("pdf-scroll-container")
      .click({ position: { x: 8, y: 12 } });
    await highlight.waitFor({ state: "detached" });
    await displayChat("Collapsed");
    await composer().waitFor();
    const miniBar = reviewer.locator("[data-mini-chat-bar]");
    await miniBar.waitFor();
    assert.equal(
      await miniBar
        .getByRole("button", { name: "New chat", exact: true })
        .count(),
      1,
    );
    assert.equal(await miniBar.locator("[data-prompt-suggestions]").count(), 1);
    assert.equal(await drawerIsInsideEditor(reviewer), true);
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel] [data-chat-composer-surface]")
        .evaluate((input) => getComputedStyle(input).borderTopWidth),
      "1px",
      "Mini uses the outlined composer",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-mini-sessions.png"),
    });
    await composer().fill("Please reconsider this summary.");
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
    await reviewer.reload();
    await stepVisible("summary");
    await waitFor(async () => (await mode()) === "half", "restored Half mode");
    assert.equal(
      await composer().inputValue(),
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
        await composer().inputValue(),
        "Please reconsider this summary.",
      );
    }
    await button("Send").click();
    await waitForSavedTurn(
      "summary",
      "The paper compares the method across several datasets.",
    );
    assert.equal(await mode(), "half", "Sending preserves Half mode");
    assert.equal(stageData(await state(), "summary").text, originalSummary);
    await displayChat("Collapsed");

    await openStage("strongPoints", "Strong Points");
    assert.equal(await summaryDrawer.count(), 0);
    assert.equal(await button("Edit").count(), 0);
    assert.equal(await button("Save changes").count(), 0);
    assert.equal(await button("New point").count(), 0);
    await ask("The evaluation is useful.");
    await waitForSavedTurn(
      "strongPoints",
      "Consider narrowing the strength to the evaluated setting.",
    );
    const strengthQuestion =
      "I still consider the dataset coverage a strength.";
    await composer().fill(strengthQuestion);
    await composer().press("Enter");
    await waitForSavedTurn("strongPoints", "The caveat remains");
    assert.equal(await editor.textContent(), "The evaluation is useful.");
    assert.equal(await button("Split").count(), 0);
    await button("Session history").click();
    assert.equal(
      await reviewer
        .getByRole("menuitem")
        .filter({ hasText: rewriteTitle })
        .count(),
      0,
    );
    await reviewer.keyboard.press("Escape");

    await openStage("weakPoints", "Weak Points");
    await checkPointStageControls("weakPoints", "Weak Points");
    await ask("The experimental scope is limited.");
    await waitForSavedTurn(
      "weakPoints",
      "This is a fair limitation supported by the paper",
    );
    await markDone("weakPoints");
    assert.equal(
      stageData(await state(), "weakPoints").text,
      "The experimental scope is limited.",
    );
    await openStage("questions", "Questions");
    await checkPointStageControls("questions", "Questions");
    await ask("How does the method generalize?");
    await waitForSavedTurn("questions", "Here is my reply to your question.");
    await composer().fill("[fixture-cancel] Can the method generalize?");
    await composer().press("Enter");
    await waitFor(
      async () =>
        (await fs.readFile(fixtureLog, "utf8")).includes('"cancel":true'),
      "local cancellable provider started",
    );
    await button("Stop").click();
    // As in Author, a stopped turn leaves the chat idle and ready to send.
    // The button reads "Stopping…" until then; a prompt sent earlier is queued.
    await button("Send").waitFor();
    await composer().fill("How does the method generalize?");
    await composer().press("Enter");
    // While the stopped turn is still settling, the shared chat queues the
    // prompt in a paused queue; resume it as a user would.
    await button("Resume queue")
      .click({ timeout: 3000 })
      .catch(() => {});
    await waitForSavedTurn(
      "questions",
      "The paper partially addresses the question",
    );
    await markDone("questions");
    await openStage("feedback", "Feedback");
    await ask("Please clarify the evaluation details.");
    await waitForSavedTurn("feedback", "The feedback would be more actionable");
    await showPrompts();
    await button("Suggest wording").click();
    await waitForSavedTurn(
      "feedback",
      "Please describe the evaluation in more detail.",
    );
    assert.equal(await diff.count(), 0);
    assert.equal(
      await editor.textContent(),
      "Please clarify the evaluation details.",
    );
    await openStage("assessment", "Assessment");
    assert.equal(
      (await state()).assessment.length,
      0,
      "The agent must not fill human assessment",
    );
    const scale = (label) =>
      reviewer.getByRole("group", { name: label, exact: true });
    const score = (label) =>
      reviewer.getByRole("slider", { name: `${label} score`, exact: true });
    for (const dimension of (await state()).dimensions) {
      await score(dimension.label).press("Home");
      await score(dimension.label).press("ArrowRight");
      await score(dimension.label).press("ArrowRight");
      await scale(dimension.label)
        .getByRole("button", { name: "Add justification" })
        .click();
      await reviewer
        .getByRole("textbox", {
          name: `${dimension.label} justification`,
          exact: true,
        })
        .fill(`Human rationale for ${dimension.label}.`);
    }
    assert.equal(await button("Save assessment").count(), 0);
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
    const overallScale = scale("Overall Assessment");
    const assessment = reviewer.locator("[data-review-assessment]");
    await assessment.getByRole("button", { name: "Edit scales" }).click();
    await overallScale.getByRole("spinbutton", { name: "To" }).fill("9");
    await assessment.getByRole("button", { name: "Save", exact: true }).click();
    await score("Overall Assessment").waitFor({ state: "visible" });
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
    await score("Overall Assessment").press("End");
    await openStage("review", "Full Review");
    assert.equal(await button("Generate review").count(), 0);
    await reviewer
      .getByRole("textbox", { name: "Full Review output", exact: true })
      .waitFor({ state: "visible" });
    const live = (await state()).outputs;
    assert.ok(live.review.includes(originalSummary));
    assert.ok(live.review.includes("The evaluation is useful."));
    assert.ok(live.review.includes("Human rationale for Overall Assessment."));
    assert.ok(!live.review.includes("The evaluation adds value."));
    assert.equal(
      live.trace.stages.find(({ label }) => label === "Summary").chats,
      2,
    );
    assert.equal(
      live.trace.stages.find(({ label }) => label === "Strong Points").chats,
      1,
    );
    const record = live.trace.record.flat().join("\n");
    assert.ok(
      record.includes("I still consider the dataset coverage a strength."),
    );
    assert.ok(record.includes(`Summary · ${checkTitle}`));
    assert.ok(record.includes(`Strong Points · ${checkTitle}`));
    assert.ok(!record.includes("UNSENT PRIVATE DRAFT"));

    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Full Review output", exact: true })
        .getAttribute("contenteditable"),
      "false",
    );
    assert.equal(
      await reviewer.locator("[data-review-stage-status]").textContent(),
      "Complete",
    );
    const savedWorkflow = await state();
    const reviewerProjectDirectory = path.join(
      profile,
      "data/projects",
      savedWorkflow.reviewerProjectId,
    );
    const reviewDirectory = path.join(
      reviewerProjectDirectory,
      "reviews",
      savedWorkflow.reviewId,
    );
    assert.ok(
      (
        await fs.stat(
          path.join(reviewerProjectDirectory, "comments/comments.polodb"),
        )
      ).isDirectory(),
    );
    // The round's own history and agent drafts open a comments store beside
    // it; the reviewer's notes stay in the project's store checked above.
    const diskWorkflow = JSON.parse(
      await fs.readFile(path.join(reviewDirectory, "workflow.json"), "utf8"),
    );
    assert.equal(diskWorkflow.version, 1);
    const sessionFiles = (
      await fs.readdir(path.join(reviewDirectory, "sessions"))
    ).filter((name) => name.endsWith(".json"));
    const marks = new Set(
      await Promise.all(
        sessionFiles.map(
          async (name) =>
            JSON.parse(
              await fs.readFile(
                path.join(reviewDirectory, "sessions", name),
                "utf8",
              ),
            ).reviewStage,
        ),
      ),
    );
    assert.ok(marks.has("summary") && marks.has("strongPoints"));
    // Stage text lives only in the round's project folder.
    assert.deepEqual(
      Object.keys(diskWorkflow.steps.find((step) => step.id === "summary")),
      ["id", "done"],
    );
    assert.equal(
      await fs.readFile(
        path.join(reviewDirectory, "project", "summary.md"),
        "utf8",
      ),
      stageData(await state(), "summary").text,
    );
    await assert.rejects(fs.stat(path.join(reviewDirectory, "summary.md")), {
      code: "ENOENT",
    });
    assert.equal(diskWorkflow.outputs, undefined);
    const { name } = (await rpc(reviewer, "desktop:reviewer:context")).project
      .review;
    const roundSlug = name
      .replaceAll("-", "")
      .replace(":", "")
      .replace(" ", "-");
    const exportName = (kind) =>
      `${kind}-${roundSlug}-${format(new Date(), "yyyyMMdd")}.md`;
    const reviewFilename = exportName("full-review");
    const traceFilename = exportName("trace");
    const exportedReview = path.join(source, reviewFilename);
    const exportedTrace = path.join(source, traceFilename);
    for (const filename of [reviewFilename, traceFilename])
      await assert.rejects(fs.stat(path.join(reviewDirectory, filename)), {
        code: "ENOENT",
      });
    // The scores are saved in the round's workflow file.
    assert.deepEqual(diskWorkflow.assessment, savedWorkflow.assessment);
    await assert.rejects(
      fs.stat(path.join(reviewDirectory, "assessment.json")),
      { code: "ENOENT" },
    );
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = (_window, { defaultPath }) =>
        Promise.resolve({ canceled: false, filePath: defaultPath });
    });
    // The Files list is collapsed while a Duet stage is open; the exported
    // file is listed in it all the same.
    const files = reviewer.locator('[data-sidebar-section="files"]');
    await button("Export Full Review").click();
    await waitFor(
      async () =>
        fs
          .readFile(exportedReview, "utf8")
          .then((value) => value === live.review)
          .catch(() => false),
      "review export",
    );
    await files
      .getByLabel(reviewFilename, { exact: true })
      .waitFor({ state: "attached" });
    await reviewer
      .locator("nav")
      .getByRole("button", { name: "Trace", exact: true })
      .click();
    await reviewer
      .getByRole("article", { name: "Trace disclosure" })
      .getByLabel("Free Discussion: 0 chats · 0 exchanges", { exact: true })
      .waitFor();
    await button("Export Trace").click();
    await waitFor(
      async () =>
        fs
          .readFile(exportedTrace, "utf8")
          .then(
            (value) =>
              value.includes(live.trace.statement) &&
              value.includes("## Full record") &&
              !value.includes("KeptOriginal"),
          )
          .catch(() => false),
      "trace export",
    );
    await files
      .getByLabel(traceFilename, { exact: true })
      .waitFor({ state: "attached" });
    await reviewer.screenshot({
      path: path.join(output, "completed-deliberation.png"),
    });
    await openStage("review", "Full Review");
    const beforeRestart = await state();
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 0);
    const beforeComments = await comments();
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
    await openStage("trace", "Trace");
    assert.deepEqual((await state()).outputs.trace, live.trace);
    await reviewer
      .getByRole("article", { name: "Trace disclosure" })
      .getByText(live.trace.statement, { exact: true })
      .waitFor();
    await openStage("summary", "Summary");
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
      "half",
      "The saved drawer size is restored when returning to a prompted stage",
    );
    assert.deepEqual(await comments(), beforeComments);
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      callsBeforeRestart,
      "Restart must not replay paid/provider turns",
    );
    assert.deepEqual(
      await fs.readFile(path.join(source, "paper.pdf")),
      original,
    );
    const sourceNames = (await fs.readdir(source)).sort().join(", ");
    assert.equal(sourceNames, `${reviewFilename}, paper.pdf, ${traceFilename}`);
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
