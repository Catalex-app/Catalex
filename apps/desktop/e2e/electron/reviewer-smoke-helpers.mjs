import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

export const rpc = async (page, command, args = {}) => {
  const reply = await page.evaluate(
    ({ command, args }) => window.catalex.invoke(command, args),
    { command, args },
  );
  if ("error" in reply) throw new Error(String(reply.error));
  return reply.result;
};

export const loadWorkflow = async (reviewer) => {
  const { project } = await rpc(reviewer, "desktop:reviewer:context");
  return rpc(reviewer, "reviewer_workflow_load", {
    expectedReviewId: project.review.id,
  });
};

export const loadSavedChats = async (reviewer) => {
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

export async function selectMainPaper(reviewer) {
  // A project with no chosen files starts on the Files to Review page, and
  // the project's only PDF is already the main paper.
  await reviewer
    .getByRole("button", { name: "Start Review", exact: true })
    .click();
  await reviewer
    .locator('[data-review-step="summary"]')
    .waitFor({ state: "visible" });
}

export async function createReviewerSmoke(name, profilePrefix) {
  // Real Electron + native service + a local executable found through normal PATH.
  // Build electron:build, the sidecar and native service; start Vite separately.
  const desktop = fileURLToPath(new URL("../..", import.meta.url));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), profilePrefix));
  const source = path.join(profile, "Paper project");
  const bin = path.join(profile, "bin");
  const fixture = fileURLToPath(
    new URL("./fixtures/reviewer-codex.mjs", import.meta.url),
  );
  const codex = path.join(bin, "codex");
  const fixtureLog = path.join(profile, "provider-calls.jsonl");
  const output = path.resolve(
    desktop,
    `../../output/playwright/electron/${name}`,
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
  const launch = () =>
    electron.launch({ args: [desktop], env, timeout: 30000 });
  async function openReviewer(app) {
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
    return main;
  }
  async function checkFixture(reviewer) {
    await reviewer.getByTestId("reviewer-project").waitFor();
    const status = await rpc(reviewer, "check_codex_status");
    assert.equal(
      status.binary_path,
      codex,
      "The app must use the local fixture, never a real provider",
    );
  }
  return {
    profile,
    source,
    original,
    fixtureLog,
    output,
    errors,
    ready,
    launch,
    openReviewer,
    checkFixture,
  };
}
