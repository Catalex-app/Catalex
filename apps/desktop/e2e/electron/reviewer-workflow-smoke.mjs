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
const stepVisible = async (step) => {
  await reviewer
    .locator(`[data-review-step="${step}"]`)
    .waitFor({ state: "attached" });
  // In Full + PDF, the workflow remains mounted in the collapsed Review
  // column and renders its chat into the visible third column.
  await reviewer
    .locator(
      `[data-review-step="${step}"]:visible, [data-reviewer-full-chat]:not([inert])`,
    )
    .first()
    .waitFor({ state: "visible" });
};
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
  const handle = button("Toggle drawer");
  if (await handle.count()) await handle.locator("..").hover();
  const control = reviewer.locator(`[data-chat-display="${value}"]`);
  await waitFor(
    async () => control.evaluate((element) => !element.closest("[inert]")),
    "chat display controls revealed",
  );
  const before = await reviewer
    .locator("[data-reviewer-chat-mode]")
    .getAttribute("data-reviewer-chat-mode");
  const expected = { Workspace: "full", Expanded: "half", Collapsed: "mini" }[
    value
  ];
  await reviewer.evaluate(() => {
    window.__reviewMotion = [];
    window.__reviewSampling = true;
    const sample = () => {
      window.__reviewMotion.push({
        phase: document
          .querySelector("[data-composer-transfer-phase]")
          ?.getAttribute("data-composer-transfer-phase"),
        fileWidth: document
          .querySelector('[aria-label="Viewed paper"]')
          ?.getBoundingClientRect().width,
        headerWidth: document
          .querySelector("[data-workspace-header]")
          ?.getBoundingClientRect().width,
        pdfWidth: document
          .querySelector("canvas[data-pdf-page-canvas]")
          ?.getBoundingClientRect().width,
        widths: [
          ...document.querySelectorAll("[data-panel-group] > [data-panel]"),
        ].map((element) => element.getBoundingClientRect().width),
      });
      if (window.__reviewSampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await control.click();
  await waitFor(
    async () =>
      reviewer.evaluate(
        (expected) =>
          document
            .querySelector("[data-reviewer-chat-mode]")
            ?.getAttribute("data-reviewer-chat-mode") === expected &&
          [
            ...document.querySelectorAll("[data-composer-transfer-phase]"),
          ].every(
            (element) =>
              element.getAttribute("data-composer-transfer-phase") === "idle",
          ) &&
          !document.querySelector('[data-workspace-layout-animating="true"]'),
        expected,
      ),
    "chat transfer completes",
  );
  const frames = await reviewer.evaluate(() => {
    window.__reviewSampling = false;
    return window.__reviewMotion;
  });
  if ((before === "full") !== (expected === "full")) {
    const phases = frames.map((frame) => frame.phase);
    for (const phase of expected === "full"
      ? ["drawer_exit", "panel_enter_prep", "panel_enter"]
      : ["panel_exit", "drawer_enter_prep", "drawer_enter"])
      assert.ok(
        phases.includes(phase),
        `Shared transfer renders ${phase}: ${phases}`,
      );
    await fs.writeFile(
      path.join(output, `transfer-${before}-${expected}.json`),
      JSON.stringify(frames, null, 2),
    );
    const first = frames[0];
    const last = frames.at(-1);
    if (
      first.widths[0] > 100 &&
      Math.abs(first.widths[0] - last.widths[0]) < 1
    ) {
      for (const key of ["pdfWidth", "headerWidth", "fileWidth"]) {
        const widths = frames
          .map((frame) => frame[key])
          .filter((value) => typeof value === "number");
        assert.ok(
          Math.max(...widths) - Math.min(...widths) < 1,
          `${key} stays steady when transferring chat beside an unchanged PDF: ${Math.min(...widths)}–${Math.max(...widths)}`,
        );
      }
    }
  }
}
async function assertNano() {
  await reviewer.locator('[data-chat-drawer-mode="nano"]').waitFor();
  assert.equal(
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .count(),
    0,
  );
  assert.equal(await reviewer.locator("[data-chat-display]").count(), 0);
  assert.equal(await button("Toggle drawer").count(), 0);
  const prompt = await reviewer
    .locator("[data-chat-nano] [data-prompt-suggestions]")
    .boundingBox();
  const model = await reviewer
    .locator("[data-chat-nano] > button")
    .boundingBox();
  assert.ok(
    prompt &&
      model &&
      prompt.x + prompt.width <= model.x &&
      Math.abs(prompt.y + prompt.height / 2 - model.y - model.height / 2) < 2,
    "Nano keeps prompts and the model picker on the same row",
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
async function next(step) {
  await button("Next stage").click();
  await stepVisible(step);
}

async function checkPointStageControls(stage, label) {
  assert.equal(await button("Edit point").count(), 0);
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
          editor.getBoundingClientRect().bottom >=
            drawer.getBoundingClientRect().bottom
        );
      }),
    `${stage}: editor background extends behind drawer`,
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

try {
  await launch();
  const legacyCommands = [
    "execute_claude_code",
    "continue_claude_code",
    "resume_claude_code",
    "compact_claude_session",
    "execute_codex_code",
    "resume_codex_code",
    "compact_codex_session",
    "reconnect_codex_session",
    "execute_pi_code",
    "resume_pi_code",
    "compact_pi_session",
  ];
  for (const command of legacyCommands)
    await assert.rejects(
      rpc(reviewer, command),
      /Source editing is unavailable in reviewer mode/,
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
        commands: legacyCommands.length,
        profile,
      }),
    );
  } else {
    await reviewer.getByRole("combobox", { name: "Main PDF" }).click();
    await reviewer
      .getByRole("option", { name: "paper.pdf", exact: true })
      .click();
    await button("Open paper").click();
    await stepVisible("summary");
    const promptBar = reviewer.locator('[data-prompt-suggestions="compact"]');
    await promptBar.waitFor({ state: "visible" });
    assert.equal(
      await promptBar.locator("[data-prompt-scroll] button").count(),
      1,
    );
    assert.equal(await button("Check summary").isDisabled(), true);
    await assertNano();
    // Saved manual modes cannot override a workflow-owned Nano presentation.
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
    await assertNano();
    await reviewer.locator("[data-chat-nano] > button").click();
    await reviewer
      .locator("[data-model-provider]")
      .waitFor({ state: "visible" });
    await reviewer.keyboard.press("Escape");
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
      "Nano does not offer manual chat modes",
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

    await ask("Human summary to refine.");
    await waitFor(
      async () => point(await state(), "summary").status === "aiResponded",
      "summary response",
    );
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
      "mini",
      "Entering discussion automatically selects Mini",
    );
    await reviewer
      .getByRole("tab", { name: "Review only", exact: true })
      .click();
    await displayChat("Workspace");
    await waitFor(async () => {
      const left = await reviewer
        .locator('[data-panel-id="reviewer-paper"]')
        .boundingBox();
      return left && left.width > 200;
    }, "Full mode expands the left workspace from Review-only");
    await displayChat("Expanded");
    await reviewer.getByRole("tab", { name: "Split", exact: true }).click();
    if (process.argv.includes("--layout-only")) {
      await reviewer.waitForTimeout(400);
      for (let index = 0; index < 2; index++) {
        await displayChat("Workspace");
        await reviewer.screenshot({
          path: path.join(output, "layout-full.png"),
        });
        await displayChat("Expanded");
      }
      await quit();
      console.log(
        JSON.stringify({ status: "passed", mode: "layout-only", output }),
      );
      process.exit(0);
    }
    assert.equal(
      point(await state(), "summary").originalText,
      "Human summary to refine.",
    );
    assert.equal(
      point(await state(), "summary").finalText,
      null,
      "The proposal remains separate until accepted",
    );
    const summaryWorkflow = await state();
    const draftRoot = path.join(
      profile,
      "data/projects",
      summaryWorkflow.reviewerProjectId,
      "reviews",
      summaryWorkflow.reviewId,
      "runtime-data/review-assistance",
    );
    const draftDirectories = (
      await fs.readdir(draftRoot, { withFileTypes: true })
    ).filter(
      (entry) => entry.isDirectory() && /^[0-9a-f-]{36}$/.test(entry.name),
    );
    assert.equal(
      draftDirectories.length,
      1,
      "Summary check creates a private agent worktree",
    );
    const candidate = path.join(
      draftRoot,
      draftDirectories[0].name,
      "candidate",
    );
    assert.equal(
      await fs.readFile(path.join(candidate, "summary.md"), "utf8"),
      point(summaryWorkflow, "summary").proposedText,
    );
    assert.deepEqual((await fs.readdir(candidate)).sort(), [
      ".git",
      "summary.md",
    ]);
    await reviewer.locator('[data-proposed-changes-panel="true"]').waitFor();
    assert.equal((await state()).summary.phase, "discussion");
    const callsBeforeSessionChange = await fs.readFile(fixtureLog, "utf8");
    const initialSummary = (await state()).steps[0];
    const firstChat = initialSummary.conversations.find(
      (chat) => chat.id === initialSummary.selectedConversationId,
    );
    const beforeSessionPoint = point(await state(), "summary");
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill("Draft for the first conversation");
    await button("New chat").click();
    await waitFor(
      async () => (await state()).steps[0].conversations.length === 2,
      "second Summary conversation",
    );
    const secondChat = (await state()).steps[0].conversations[1];
    assert.equal(
      await reviewer
        .getByRole("textbox", { name: "Review message", exact: true })
        .inputValue(),
      "",
    );
    assert.deepEqual(point(await state(), "summary"), beforeSessionPoint);
    assert.equal(
      await reviewer
        .locator("[data-chat-messages]")
        .getByText("The stated contribution can be more precise.", {
          exact: true,
        })
        .count(),
      0,
    );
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
    await displayChat("Workspace");
    assert.equal(
      await button("Session history").count(),
      0,
      "Full uses sidebar sessions",
    );
    await reviewer
      .locator('[data-sidebar-section="sessions"]')
      .getByRole("button")
      .filter({ hasText: firstChat.title })
      .click();
    await waitFor(
      async () =>
        (await state()).steps[0].selectedConversationId === firstChat.id,
      "sidebar session selection",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-sessions-full.png"),
    });
    await displayChat("Expanded");
    assert.equal(
      await reviewer.locator('[data-sidebar-section="sessions"]').count(),
      0,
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
      "discussion",
      "Accepting wording does not complete Summary",
    );
    const summary = point(await state(), "summary");
    assert.equal(summary.originalText, "Human summary to refine.");
    assert.equal(
      summary.finalText,
      "Accepted fixture summary grounded in the paper.",
    );
    assert.equal(summary.evidenceIds.length, 1);
    let evidence = await rpc(reviewer, "reviewer_evidence_load");
    const summaryEvidence = evidence.anchors.find(
      (anchor) => anchor.id === summary.evidenceIds[0],
    );
    assert.ok(summaryEvidence);
    assert.equal(summaryEvidence.kind, "assistant");
    assert.ok(summaryEvidence.quote.length >= 20);
    await reviewer
      .getByRole("button", {
        name: `p.${summaryEvidence.page}`,
        exact: true,
      })
      .first()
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
          return Math.abs(input.top - row.bottom - 12) < 1;
        }),
      "settled Mini composer gap matches Author (12px)",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-mini-sessions.png"),
    });
    await reviewer
      .getByRole("textbox", { name: "Review message" })
      .fill("Please reconsider this summary.");
    await displayChat("Workspace");
    const mode = () =>
      reviewer
        .locator("[data-reviewer-chat-mode]")
        .getAttribute("data-reviewer-chat-mode");
    await waitFor(async () => (await mode()) === "full", "Full chat mode");
    const layout = reviewer.getByRole("tablist", {
      name: "Workspace view mode",
    });
    assert.equal(await layout.getByRole("tab").count(), 2);
    await reviewer.evaluate(() => {
      window.__workspaceFrames = [];
      window.__workspaceSampling = true;
      const sample = () => {
        window.__workspaceFrames.push(
          ["reviewer-paper", "reviewer-discussion", "reviewer-chat"].map(
            (id) => {
              const rect = document
                .querySelector(`[data-panel-id="${id}"]`)
                .getBoundingClientRect();
              return { x: rect.x, width: rect.width };
            },
          ),
        );
        if (window.__workspaceSampling) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await layout.getByRole("tab", { name: "Review", exact: true }).click();
    await waitFor(
      async () =>
        reviewer.locator('[data-workspace-layout-animating="false"]').count(),
      "workspace movement completes",
    );
    const frames = await reviewer.evaluate(() => {
      window.__workspaceSampling = false;
      return window.__workspaceFrames;
    });
    assert.ok(
      frames.some(([pdf, review]) => pdf.width > 10 && review.width > 10),
      "PDF and Review move through intermediate column widths",
    );
    const chatWidths = frames.map((frame) => frame[2].width);
    assert.ok(
      Math.max(...chatWidths) - Math.min(...chatWidths) < 4,
      "Full chat width stays fixed during workspace movement",
    );
    await fs.writeFile(
      path.join(output, "workspace-motion.json"),
      JSON.stringify(frames, null, 2),
    );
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
    const left = await editor.boundingBox();
    const right = await reviewer
      .getByRole("textbox", { name: "Review message" })
      .boundingBox();
    assert.ok(
      left && right && left.x + left.width <= right.x,
      "Review stays left of Full chat",
    );
    await waitFor(
      async () =>
        reviewer
          .locator('[data-reviewer-workspace="discussion"]')
          .evaluate((element) => getComputedStyle(element).opacity === "1"),
      "Review transition complete",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-full-review.png"),
    });
    await layout.getByRole("tab", { name: "PDF", exact: true }).click();
    assert.equal(await mode(), "full", "Workspace switch keeps Full chat");
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 0);
    await waitFor(
      async () =>
        (await state()).steps[0].conversations.find(
          (chat) => chat.id === firstChat.id,
        )?.draft === "Please reconsider this summary.",
      "discussion draft saved before mode reload",
    );
    await reviewer.reload();
    await stepVisible("summary");
    await waitFor(async () => (await mode()) === "full", "restored Full mode");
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
      path: path.join(output, "summary-full-chat.png"),
    });
    for (const display of ["Expanded", "Collapsed", "Workspace"]) {
      await displayChat(display);
      assert.equal(
        await reviewer
          .getByRole("textbox", { name: "Review message" })
          .inputValue(),
        "Please reconsider this summary.",
      );
    }
    await button("Send").click();
    await waitFor(
      async () => point(await state(), "summary").status === "aiResponded",
      "continued summary discussion",
    );
    assert.equal(await mode(), "full", "Sending preserves Full mode");
    await displayChat("Collapsed");
    await editor.waitFor({ state: "visible" });
    await resolve("Reject All", "summary", "keptOriginal");
    assert.equal(
      point(await state(), "summary").finalText,
      "Accepted fixture summary grounded in the paper.",
    );

    await next("strongPoints");
    assert.equal((await state()).summary.phase, "completed");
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
    assert.equal(
      (await state()).steps.find((stage) => stage.id === "strongPoints")
        .conversations.length,
      1,
    );
    assert.equal(await button("Edit point").count(), 0);
    assert.equal(await button("Save changes").count(), 0);
    assert.equal(await button("New point").count(), 0);
    await button("New Strong point").click();
    await ask("The evaluation is useful.");
    await waitFor(
      async () => point(await state(), "strongPoints").status === "aiResponded",
      "strength response",
    );
    await reviewer.screenshot({
      path: path.join(output, "strong-points-sidebar.png"),
    });
    await button("Discuss").click();
    await reviewer
      .getByRole("textbox", { name: "Review message", exact: true })
      .fill("I still consider the dataset coverage a strength.");
    await button("Send").click();
    await waitFor(
      async () =>
        point(await state(), "strongPoints").aiResponse.includes(
          "caveat remains",
        ),
      "discussion response",
    );
    await resolve("Keep original", "strongPoints", "keptOriginal");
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
    assert.equal(
      JSON.parse(gapExchange.detail.context).task,
      gapExchange.detail.task,
    );
    assert.ok(
      gapExchange.detail.system.includes("Return exactly one JSON object"),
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
    await next("weakPoints");
    await checkPointStageControls("weakPoints", "Weak point");

    await ask("[fixture-invalid] Check this weak point.");
    await reviewer
      .getByRole("alert")
      .filter({ hasText: "invalid review response" })
      .waitFor({ state: "visible" });
    assert.equal(point(await state(), "weakPoints").status, "drafting");
    await button("Dismiss review error").click();
    await ask("The experimental scope is limited.");
    await waitFor(
      async () => point(await state(), "weakPoints").status === "autoApproved",
      "no-change approval",
    );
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
    await next("questions");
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
    await resolve("Keep original", "questions", "keptOriginal");
    await next("feedback");
    assert.equal(await button("Edit point").count(), 0);
    assert.equal(await button("Save changes").count(), 0);
    await ask("Please clarify the evaluation details.");
    await waitFor(
      async () => point(await state(), "feedback").status === "aiResponded",
      "feedback proposal",
    );
    await button("Accept All").waitFor();
    await reviewer.screenshot({
      path: path.join(output, "feedback-shared-editor.png"),
    });
    await resolve("Reject All", "feedback", "keptOriginal");
    await next("assessment");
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
      .locator("[data-review-assessment]")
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
      await reviewer
        .getByRole("textbox", { name: "Review message", exact: true })
        .count(),
      0,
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
    assert.equal(await button("Next stage").isDisabled(), true);
    await reviewer
      .getByRole("group", { name: "Overall Assessment score", exact: true })
      .getByRole("button", { name: "2", exact: true })
      .click();
    const assessmentSteps = (await state()).dimensions.length;
    for (let index = 0; index < assessmentSteps; index++) {
      await button("Next stage").click();
      await reviewer.waitForTimeout(150);
    }
    await stepVisible("review");
    await button("Generate review").click();
    await reviewer
      .getByRole("textbox", { name: "Review output", exact: true })
      .waitFor({ state: "visible" });
    const generated = (await state()).outputs;
    assert.ok(
      generated.review.includes(
        "Accepted fixture summary grounded in the paper.",
      ),
    );
    assert.ok(generated.review.includes("The evaluation is useful."));
    assert.ok(
      generated.review.includes("Human rationale for Overall Assessment."),
    );
    assert.ok(!generated.review.includes("Discarded fixture suggestion"));
    assert.ok(!generated.review.includes("Discussed fixture alternative"));
    assert.ok(generated.trace.includes("Discussed fixture alternative"));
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
    await displayChat("Workspace");
    const drawerModeBeforeRestart = "full";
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
    assert.equal(
      await reviewer
        .locator("[data-reviewer-chat-mode]")
        .getAttribute("data-reviewer-chat-mode"),
      drawerModeBeforeRestart,
    );
    assert.deepEqual(reopened, beforeRestart);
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
