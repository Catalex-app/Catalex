import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

// Uses a disposable profile and never starts an agent turn.
const desktop = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "catalex-reviewer-prefs-"),
);
const source = path.join(profile, "Paper");
await fs.mkdir(source);
await fs.copyFile(
  path.join(desktop, "public/examples/paper-standard/main.pdf"),
  path.join(source, "paper.pdf"),
);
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
  await page.evaluate(async () => {
    // Match the application's Vite URL including its HMR version. Importing
    // the unversioned store can create a second Zustand instance in dev.
    const bootstrap = await (await fetch("/src/renderer/main.tsx")).text();
    const specifier = bootstrap.match(
      /import\(\s*["']([^"']*\/stores\/settings-store\.ts(?:\?[^"']*)?)["']/,
    )?.[1];
    if (!specifier)
      throw new Error(
        "The application settings module was not found in bootstrap",
      );
    window.__agentPreferencesTestStore = (
      await import(specifier)
    ).useSettingsStore;
  });
  return page;
}
async function launch() {
  app = await electron.launch({ args: [desktop], env, timeout: 30000 });
  const main = await ready(await app.firstWindow());
  await main.evaluate(() => {
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    );
  });
  await main.reload();
  await ready(main);
  await app.evaluate(({ dialog }, source) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [source],
    });
  }, source);
  return main;
}
async function rpc(page, command, args = {}) {
  const reply = await page.evaluate(
    ({ command, args }) => window.catalex.invoke(command, args),
    { command, args },
  );
  if ("error" in reply) throw new Error(String(reply.error));
  return reply.result;
}
async function settings(page) {
  return page.evaluate(() => {
    return JSON.parse(
      JSON.stringify(window.__agentPreferencesTestStore.getState()),
    );
  });
}
async function openReviewer(main, beforeOpen) {
  await main.getByTestId("welcome-new-project-trigger").click();
  await main
    .getByTestId("new-project-folder-box")
    .getByRole("button", { name: "Add Folder", exact: true })
    .click();
  if (beforeOpen) await beforeOpen();
  await main
    .getByRole("dialog", { name: "New Project" })
    .getByRole("group", { name: "Role" })
    .getByRole("button", { name: /^Reviewer/ })
    .click();
  await main
    .getByRole("dialog", { name: "New Project" })
    .getByRole("button", { name: "Open Project", exact: true })
    .click();
  await main.getByTestId("reviewer-project").waitFor();
  return main;
}
const save = (title) => ({
  projectPath: source,
  sharedSessionId: "prefs-isolation",
  title,
  lastProvider: "claude",
  providerSessionIds: {},
  messages: [],
});
try {
  let main = await launch();
  await main.evaluate(async (source) => {
    const useSettingsStore = window.__agentPreferencesTestStore;
    useSettingsStore.setState({
      enabledProviders: { claude: false, codex: true, pi: true },
      defaultAgent: "pi",
      piBinaryPath: "/fixture/pi",
      piBinaryPaths: ["/fixture/pi"],
      piConfigDirectory: "/fixture/pi-config",
      piConfigDirectories: ["/fixture/pi-config"],
      defaultPiModel: "fixture/provider-model",
      defaultPiReasoningEffort: "high",
      defaultCodexModel: "fixture-codex",
      defaultCodexReasoningEffort: "high",
      customModels: [
        {
          provider: "codex",
          id: "fixture-codex",
          effort: "high",
          displayName: "Fixture custom model",
        },
      ],
      workspacePreferencesByProject: {
        [source]: { mode: "artisan", chatLayout: "drawer" },
      },
      globalAgentPrompt: "author-only instructions",
    });
    // Changing the configured installation intentionally clears Pi's old
    // model. Select the matching model afterward, as the Settings UI does.
    useSettingsStore.getState().setDefaultPiModel("fixture/provider-model");
    localStorage.setItem("role-isolation-probe", "author-private");
  }, source);
  let reviewer = await openReviewer(main, () =>
    rpc(main, "save_shared_session", save("Author discussion")),
  );
  let state = await settings(reviewer);
  if (state.defaultAgent !== "pi") {
    console.log("Preference startup diagnostics", {
      state: state.defaultAgent,
      bridge: await rpc(reviewer, "desktop:agent-preferences:read"),
      stored: await reviewer.evaluate(
        () =>
          JSON.parse(localStorage.getItem("catalex-settings") ?? "{}").state
            ?.defaultAgent,
      ),
      role: (await rpc(reviewer, "desktop:project:context")).role,
    });
  }
  assert.equal(state.defaultAgent, "pi");
  assert.deepEqual(state.enabledProviders, {
    claude: false,
    codex: true,
    pi: true,
  });
  assert.equal(state.defaultPiModel, "fixture/provider-model");
  assert.deepEqual(state.piBinaryPaths, ["/fixture/pi"]);
  assert.deepEqual(state.piConfigDirectories, ["/fixture/pi-config"]);
  assert.equal(state.customModels[0].displayName, "Fixture custom model");
  assert.deepEqual(state.workspacePreferencesByProject[source], {
    mode: "artisan",
    chatLayout: "drawer",
  });
  assert.equal(state.globalAgentPrompt, "author-only instructions");
  assert.equal(
    await reviewer.evaluate(() => localStorage.getItem("role-isolation-probe")),
    "author-private",
  );
  await assert.rejects(
    rpc(reviewer, "save_shared_session", save("Reviewer discussion")),
    /^Error: Chat storage requires the registered review round$/,
  );
  await reviewer.evaluate(async (source) => {
    const useSettingsStore = window.__agentPreferencesTestStore;
    useSettingsStore.getState().setWorkspacePreferences(source, {
      mode: "duet",
      chatLayout: "workspace",
    });
    localStorage.setItem("role-isolation-probe", "review-private");
  }, source);

  const popup = app.waitForEvent("window");
  await rpc(reviewer, "open_settings_window", {
    section: "agent",
    provider: "pi",
  });
  const preferences = await ready(await popup);
  assert.equal(
    (await rpc(preferences, "list_shared_sessions", { projectPath: source }))[0]
      .title,
    "Author discussion",
  );
  await preferences.evaluate(async () => {
    const useSettingsStore = window.__agentPreferencesTestStore;
    useSettingsStore.getState().setPiBinaryPath("/fixture/changed-pi");
    useSettingsStore.getState().setDefaultPiModel("fixture/new-model");
    useSettingsStore.getState().setProviderEnabled("claude", true);
    useSettingsStore.getState().setDefaultCodexReasoningEffort("xhigh");
  });
  await reviewer.waitForFunction(async () => {
    const useSettingsStore = window.__agentPreferencesTestStore;
    const state = useSettingsStore.getState();
    return (
      state.defaultPiModel === "fixture/new-model" &&
      state.piBinaryPath === "/fixture/changed-pi" &&
      state.enabledProviders.claude &&
      state.defaultCodexReasoningEffort === "xhigh"
    );
  });
  state = await settings(reviewer);
  assert.deepEqual(state.workspacePreferencesByProject[source], {
    mode: "duet",
    chatLayout: "workspace",
  });
  assert.deepEqual(
    (await settings(preferences)).workspacePreferencesByProject[source],
    { mode: "duet", chatLayout: "workspace" },
  );
  const snapshot = await rpc(reviewer, "desktop:agent-preferences:read", {
    key: "catalex-project-chats",
  });
  assert.equal(snapshot.preferences.workspacePreferencesByProject, undefined);
  assert.equal(snapshot.preferences.globalAgentPrompt, undefined);
  assert.equal(snapshot.preferences.chats, undefined);

  await reviewer.reload();
  await ready(reviewer);
  assert.equal((await settings(reviewer)).defaultPiModel, "fixture/new-model");
  assert.deepEqual(
    (await settings(reviewer)).workspacePreferencesByProject[source],
    { mode: "duet", chatLayout: "workspace" },
  );
  await assert.rejects(
    rpc(reviewer, "list_shared_sessions", { projectPath: source }),
    /^Error: Chat storage requires the registered review round$/,
  );
  await app.close();
  app = undefined;
  main = await launch();
  reviewer = await openReviewer(main);
  assert.equal((await settings(reviewer)).defaultPiModel, "fixture/new-model");
  assert.deepEqual(
    (await settings(reviewer)).workspacePreferencesByProject[source],
    { mode: "duet", chatLayout: "workspace" },
  );
  assert.equal(
    await reviewer.evaluate(() => localStorage.getItem("role-isolation-probe")),
    "review-private",
  );
  await assert.rejects(
    rpc(reviewer, "list_shared_sessions", { projectPath: source }),
    /^Error: Chat storage requires the registered review round$/,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: same-renderer shared application preferences, Settings live sync/reload/restart; Reviewer cannot access regular chat sessions.",
  );
} finally {
  if (app) await app.close();
  await fs.rm(profile, { recursive: true, force: true });
}
