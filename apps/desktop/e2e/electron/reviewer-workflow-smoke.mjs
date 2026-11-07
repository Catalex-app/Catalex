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
        .getAttribute("aria-current"),
      "true",
    );
    assert.equal(
      await reviewNavigation
        .getByRole("button", { name: "Discussion & refinement", exact: true })
        .isDisabled(),
      true,
    );
    await reviewNavigation
      .getByRole("button", { name: "Collapse Summary", exact: true })
      .click();
    assert.equal(
      await reviewNavigation
        .getByRole("button", { name: "Writing", exact: true })
        .count(),
      0,
    );
    await reviewNavigation
      .getByRole("button", { name: "Expand Summary", exact: true })
      .click();
    assert.equal(
      await reviewer.locator('[data-chat-display="Workspace"]').count(),
      0,
      "Reviewer chat has no Full mode",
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
      "half",
    );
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
    await reviewNavigation.getByText("1/2", { exact: true }).waitFor();
    const callsBeforeViewChange = await fs.readFile(fixtureLog, "utf8");
    await reviewNavigation
      .getByRole("button", { name: "Writing", exact: true })
      .click();
    await waitFor(
      async () => (await state()).summary.view === "writing",
      "saved Summary writing view",
    );
    await reviewer
      .locator("[data-chat-drawer-panel]")
      .waitFor({ state: "visible" });
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 1);
    assert.equal(
      await reviewer.locator("[data-proposed-changes-panel]").count(),
      0,
    );
    assert.equal(await editor.textContent(), "Human summary to refine.");
    await reviewer.reload();
    await stepVisible("summary");
    await reviewNavigation
      .getByRole("button", { name: "Writing", exact: true })
      .waitFor();
    assert.equal(
      await reviewNavigation
        .getByRole("button", { name: "Writing", exact: true })
        .getAttribute("aria-current"),
      "true",
    );
    assert.equal(await reviewer.locator("[data-chat-drawer-panel]").count(), 1);
    await reviewNavigation
      .getByRole("button", { name: "Discussion & refinement", exact: true })
      .click();
    await reviewer.locator('[data-proposed-changes-panel="true"]').waitFor();
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      callsBeforeViewChange,
      "Substep navigation must not request another provider turn",
    );
    await resolve("Accept All", "summary", "accepted");
    assert.equal(
      (await state()).summary.phase,
      "discussion",
      "Accepting wording does not complete Summary",
    );
    await reviewNavigation.getByText("1/2", { exact: true }).waitFor();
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
    await reviewer.locator('[data-chat-display="Collapsed"]').click();
    await reviewer.locator("[data-chat-composer-mini]").waitFor();
    await reviewer
      .getByRole("textbox", { name: "Review message" })
      .fill("Please reconsider this summary.");
    await button("Send").click();
    await waitFor(
      async () => point(await state(), "summary").status === "aiResponded",
      "continued summary discussion",
    );
    assert.equal(
      await reviewer
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
      "mini",
    );
    await resolve("Reject All", "summary", "keptOriginal");
    assert.equal(
      point(await state(), "summary").finalText,
      "Accepted fixture summary grounded in the paper.",
    );

    await next("strongPoints");
    assert.equal((await state()).summary.phase, "completed");
    await reviewNavigation.getByText("2/2", { exact: true }).waitFor();
    await ask("The evaluation is useful.");
    await waitFor(
      async () => point(await state(), "strongPoints").status === "aiResponded",
      "strength response",
    );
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
    await button("Skip suggestion").click();
    await waitFor(
      async () =>
        (await state()).steps.find((item) => item.id === "strongPoints")
          .points[1].status === "skipped",
      "declined suggestion",
    );
    await next("weakPoints");

    await ask("[fixture-invalid] Check this weak point.");
    await reviewer
      .getByRole("alert")
      .filter({ hasText: "invalid review response" })
      .waitFor({ state: "visible" });
    assert.equal(point(await state(), "weakPoints").status, "drafting");
    await button("Dismiss review error").click();
    await button("Edit point").click();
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
    await button("Edit point").click();
    await ask("How does the method generalize?");
    await waitFor(
      async () => point(await state(), "questions").status === "aiResponded",
      "question answer",
    );
    await resolve("Keep original", "questions", "keptOriginal");
    await next("feedback");
    await reviewer
      .getByRole("textbox", { name: "Review point", exact: true })
      .fill("Please clarify the evaluation details.");
    await resolve("Keep original", "feedback", "keptOriginal");
    await next("assessment");
    assert.equal(
      (await state()).assessment.length,
      0,
      "The agent must not fill human assessment",
    );
    for (const dimension of (await state()).dimensions) {
      await reviewer
        .getByRole("combobox", {
          name: `${dimension.label} score`,
          exact: true,
        })
        .click();
      await reviewer.getByRole("option", { name: "3", exact: true }).click();
      await reviewer
        .getByRole("textbox", {
          name: `${dimension.label} rationale`,
          exact: true,
        })
        .fill(`Human rationale for ${dimension.label}.`);
    }
    await button("Save assessment").click();
    await next("review");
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
    await button("Save changes").click();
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
      .getByRole("tab", { name: "Deliberation trace", exact: true })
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
    const drawerModeBeforeRestart = await reviewer
      .locator("[data-chat-drawer-panel]")
      .getAttribute("data-chat-drawer-mode");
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
        .locator("[data-chat-drawer-panel]")
        .getAttribute("data-chat-drawer-mode"),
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
