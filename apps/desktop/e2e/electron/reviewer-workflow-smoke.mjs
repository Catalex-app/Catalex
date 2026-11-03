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
  CATALEX_SERVICE_PATH: path.join(
    desktop,
    "backend/target/release/catalex-desktop",
  ),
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
    if (!specifier) throw new Error("Document store module not loaded");
    const { useDocumentStore } = await import(specifier);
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
  await reviewer
    .getByRole("textbox", { name: "Review message", exact: true })
    .fill(text);
  await button("Send").click();
}
async function resolve(name, step, status) {
  await button(name).click();
  await waitFor(
    async () => point(await state(), step).status === status,
    `${step}: ${status}`,
  );
}
async function next(step) {
  await button("Continue").click();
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
    await reviewer
      .locator("canvas[data-pdf-page-canvas][data-pdf-rendered-scale]")
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await waitFor(
      async () => await button("Send").isVisible(),
      "review composer",
    );
    assert.equal(
      await fs.readFile(fixtureLog, "utf8"),
      "",
      "Opening a reviewer project must not submit a provider turn",
    );

    await ask("Human summary to refine.");
    await waitFor(
      async () => point(await state(), "summary").status === "aiResponded",
      "summary response",
    );
    await resolve("Accept revision", "summary", "accepted");
    const summary = point(await state(), "summary");
    assert.equal(summary.originalText, "Human summary to refine.");
    assert.equal(
      summary.finalText,
      "Accepted fixture summary grounded in the paper.",
    );
    assert.equal(summary.evidenceIds.length, 1);
    let evidence = await rpc(reviewer, "reviewer_evidence_load");
    assert.equal(evidence.anchors[0].id, summary.evidenceIds[0]);
    assert.equal(evidence.anchors[0].kind, "assistant");
    assert.ok(evidence.anchors[0].quote.length >= 20);
    await reviewer
      .getByRole("button", {
        name: `p.${evidence.anchors[0].page}`,
        exact: true,
      })
      .first()
      .click();
    await waitFor(
      async () =>
        (await rpc(reviewer, "reviewer_evidence_load")).anchors[0].rects
          .length > 0,
      "exact citation geometry",
    );
    await reviewer.screenshot({
      path: path.join(output, "summary-evidence.png"),
    });

    await next("strongPoints");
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
    await button("Find gaps").click();
    await waitFor(
      async () =>
        (await state()).steps.find((item) => item.id === "strongPoints").points
          .length === 2,
      "gap suggestion",
    );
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
      .getByRole("textbox", { name: "Review message", exact: true })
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
