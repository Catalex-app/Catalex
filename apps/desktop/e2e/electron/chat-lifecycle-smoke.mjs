import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "vite";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "catalex-chat-lifecycle-"),
);
const project = path.join(profile, "Project");
await fs.mkdir(project);
await fs.writeFile(path.join(project, "notes.md"), "Original source\n");
let app;
let vite;
async function launch(projectPath = project) {
  const env = {
    ...process.env,
    CATALEX_USER_DATA_DIR: profile,
    CATALEX_DEV_URL: `http://127.0.0.1:${vite.httpServer.address().port}`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [desktopRoot], env });
  const page = await app.firstWindow();
  await page.locator("#loading-screen").waitFor({ state: "hidden" });
  await page.evaluate(async (root) => {
    const { useOnboardingStore } = await import(
      "/src/renderer/stores/onboarding-store.ts"
    );
    if (!useOnboardingStore.getState().completed) {
      useOnboardingStore.getState().finish();
    }
    const { useDocumentStore } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    await useDocumentStore.getState().openProject(root);
  }, projectPath);
  return page;
}
async function close() {
  const closed = app.waitForEvent("close");
  await app.evaluate(({ app }) => setImmediate(() => app.quit()));
  await closed;
  app = undefined;
}
async function state(page) {
  return page.evaluate(async () => {
    const { useAgentChatStore } = await import(
      "/src/renderer/stores/agent-chat-store.ts"
    );
    const { tabs, activeTabId } = useAgentChatStore.getState();
    return { tabs, activeTabId };
  });
}
// Use idle provider handles. No model turn or external service is needed.
async function archivePausedDraft(page) {
  // Start a fresh project so this scenario has its own native transcript.
  const project = path.join(profile, "Paused draft");
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, "notes.md"), "Original source\n");
  await page.evaluate(async (root) => {
    const { useDocumentStore: docs } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    await docs.getState().closeProject();
    await docs.getState().openProject(root);
  }, project);
  const result = await page.evaluate(async (project) => {
    const { invoke } = await import("/src/renderer/lib/desktop/core.ts");
    const { useAgentChatStore: chat } = await import(
      "/src/renderer/stores/agent-chat-store.ts"
    );
    const { useAgentReviewQueueStore: queue } = await import(
      "/src/renderer/stores/agent-review-queue-store.ts"
    );
    const { usePausedReviewStore: paused } = await import(
      "/src/renderer/stores/paused-review-store.ts"
    );
    const { useDocumentStore: doc } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    const { saveProjectChats } = await import(
      "/src/renderer/lib/project-chat-lifecycle.ts"
    );
    const { flushWorkspaceState } = await import(
      "/src/renderer/lib/workspace-state-storage.ts"
    );
    const id = chat.getState().activeTabId;
    const prepare = (tabId) =>
      invoke("prepare_agent_workspace", {
        projectRoot: project,
        tabId,
        mode: "ask",
        dirtyBuffers: [],
      });
    const current = await prepare(id);
    const backup = await prepare(id);
    const next = await prepare("waiting-chat");
    await invoke("desktop:fs:writeTextFile", {
      path: `${next.candidateRoot}/notes.md`,
      contents: "Waiting draft\n",
    });
    const nextReview = await invoke("reconcile_agent_workspace", {
      projectRoot: project,
      sessionId: next.sessionId,
      outcome: "success",
    });
    const messages = [
      {
        type: "user",
        message: { content: [{ type: "text", text: "Shorten paper" }] },
      },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "Partial answer" }] },
        roundDurationMs: 4000,
        roundCompletedAt: Date.now(),
      },
    ];
    chat.setState((s) => {
      const base = s.tabs.find((tab) => tab.id === id);
      return {
        isStreaming: false,
        messages,
        tabs: [
          {
            ...base,
            messages,
            title: "Interrupted draft",
            isStreaming: false,
            isSettling: false,
            turnPhase: null,
            pauseState: "paused",
            agentWorkspace: current,
            roundTiming: {
              startIndex: 0,
              elapsedMs: 4000,
              runningSince: null,
              waitingFor: [],
              finished: true,
            },
          },
          {
            ...base,
            id: "waiting-chat",
            runtimeSessionKey: "waiting-runtime",
            title: "Waiting draft",
            messages: [],
            agentWorkspace: nextReview.session,
          },
        ],
      };
    });
    paused.setState({ backups: { [id]: [backup] } });
    queue.setState({
      entries: [
        { session: current, phase: "review", conflicts: [] },
        { session: nextReview.session, phase: "queued", conflicts: [] },
      ],
    });
    await chat.getState().archiveTab(id);
    if (chat.getState().tabs.find((tab) => tab.id === id).archived)
      throw new Error("Acceptance must block archive");
    queue.setState((s) => ({
      entries: s.entries.map((entry, index) =>
        index ? entry : { ...entry, phase: "revising" },
      ),
    }));
    await doc
      .getState()
      .activateAgentWorkspace(current.sessionId, current.candidateRoot);
    await chat.getState().archiveTab(id);
    await saveProjectChats();
    await flushWorkspaceState();
    const tab = chat.getState().tabs.find((tab) => tab.id === id);
    return {
      id,
      sharedSessionId: tab.sharedSessionId,
      archived: tab.archived,
      workspace: tab.agentWorkspace,
      pause: tab.pauseState,
      backups: paused.getState().backups[id],
      queue: queue.getState().entries.map((entry) => ({
        id: entry.session.tabId,
        phase: entry.phase,
      })),
      deletedPaths: [current.candidateRoot, backup.candidateRoot],
      nextPath: next.candidateRoot,
    };
  }, project);
  assert.equal(result.archived, true);
  assert.equal(result.workspace, null);
  assert.equal(result.pause, null);
  assert.deepEqual(result.backups, []);
  assert.deepEqual(result.queue, [{ id: "waiting-chat", phase: "review" }]);
  for (const candidate of result.deletedPaths)
    await assert.rejects(fs.access(candidate));
  await fs.access(result.nextPath);
  assert.equal(
    await fs.readFile(path.join(project, "notes.md"), "utf8"),
    "Original source\n",
  );
  await close();
  const restarted = await launch(project);
  const restored = await restarted.evaluate(
    async ({ project, sharedSessionId, id }) => {
      const { invoke } = await import("/src/renderer/lib/desktop/core.ts");
      const { useAgentChatStore: chat } = await import(
        "/src/renderer/stores/agent-chat-store.ts"
      );
      const { useAgentReviewQueueStore: queue } = await import(
        "/src/renderer/stores/agent-review-queue-store.ts"
      );
      const tab = chat.getState().tabs.find((item) => item.id === id);
      const saved = await invoke("load_shared_session", {
        projectPath: project,
        sharedSessionId,
      });
      return {
        archived: saved.archived,
        messages: saved.messages,
        workspace: tab?.agentWorkspace ?? null,
        pause: tab?.pauseState ?? null,
        staleReview: queue
          .getState()
          .entries.some((entry) => entry.session.tabId === id),
      };
    },
    { project, ...result },
  );
  assert.equal(restored.archived, true);
  assert.equal(restored.workspace, null);
  assert.equal(restored.pause, null);
  assert.equal(restored.staleReview, false);
  assert(restored.messages.some((message) => message.roundDurationMs === 4000));
}

try {
  vite = await createServer({
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  let page = await launch();
  await page.evaluate(async (root) => {
    const { invoke } = await import("/src/renderer/lib/desktop/core.ts");
    for (const [title, archived] of [
      ["Earlier chat", false],
      ["Archived chat", true],
    ]) {
      const saved = await invoke("save_shared_session", {
        projectPath: root,
        title,
        lastProvider: "codex",
        providerSessionIds: {},
        providerSyncCursors: {},
        messages: [
          {
            type: "user",
            message: { content: [{ type: "text", text: title }] },
          },
        ],
      });
      if (archived)
        await invoke("set_shared_session_archived", {
          projectPath: root,
          sharedSessionId: saved.shared_session_id,
          archived: true,
        });
    }
  }, project);
  await close();
  page = await launch();
  let current = await state(page);
  assert(
    current.tabs.some((tab) => tab.title === "Earlier chat" && !tab.archived),
  );
  assert(
    !current.tabs.some((tab) => tab.title === "Archived chat" && !tab.archived),
  );
  assert.equal(
    current.tabs.find((tab) => tab.id === current.activeTabId).title,
    "New Chat",
  );
  // The outgoing full composer can overlap the drawer during startup.
  const drawer = page.locator("[data-chat-drawer-panel]");
  const composer = drawer.locator('[data-chat-composer-input="true"]:visible');
  await expect(composer).toHaveCount(1);
  await expect(composer).toBeVisible();
  await expect(composer).toBeEditable();
  await expect(composer).toHaveValue("");
  await page.evaluate(async () => {
    const { useAgentChatStore } = await import(
      "/src/renderer/stores/agent-chat-store.ts"
    );
    useAgentChatStore.setState({ drawerOpenRequested: true });
  });
  const earlier = current.tabs.find((tab) => tab.title === "Earlier chat");
  const historyTab = drawer.locator(`[data-chat-tab="${earlier.id}"]`);
  await expect(historyTab).toBeVisible();
  // Mounting a composer no longer takes focus. An explicit New tab must
  // accept keyboard input without the user clicking the text area.
  await historyTab.click();
  await drawer.getByRole("button", { name: "New tab", exact: true }).click();
  await expect
    .poll(() => composer.evaluate((el) => document.activeElement === el))
    .toBe(true);
  await page.keyboard.type("draft");
  await expect(composer).toHaveValue("draft");
  await composer.clear();
  await historyTab.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Archive chat", exact: true })
    .click();
  await expect(historyTab).toBeVisible();
  await page.getByRole("menuitem", { name: "Confirm", exact: true }).click();
  await expect(historyTab).toHaveCount(0);
  await page.evaluate(
    async ({ root, id }) => {
      const { invoke } = await import("/src/renderer/lib/desktop/core.ts");
      const sessions = await invoke("list_shared_sessions", {
        projectPath: root,
      });
      if (
        !sessions.find((session) => session.shared_session_id === id)?.archived
      )
        throw new Error("Archive was not persisted");
      await invoke("set_shared_session_archived", {
        projectPath: root,
        sharedSessionId: id,
        archived: false,
      });
      const { updateArchivedChatTab } = await import(
        "/src/renderer/lib/project-chat-lifecycle.ts"
      );
      await updateArchivedChatTab(root, id, false);
    },
    { root: project, id: earlier.sharedSessionId },
  );
  await expect(historyTab).toBeVisible();
  // Restore the state produced by graceful automatic pause; provider cancellation
  // itself is covered by the project lifecycle harness and unit tests.
  await page.evaluate(async () => {
    const { useAgentChatStore } = await import(
      "/src/renderer/stores/agent-chat-store.ts"
    );
    const store = useAgentChatStore.getState();
    useAgentChatStore.setState({
      tabs: store.tabs.map((tab) =>
        tab.title === "Earlier chat"
          ? {
              ...tab,
              pauseState: "paused",
              pausedRequest: { prompt: "Continue later" },
            }
          : tab,
      ),
    });
  });
  await close();
  page = await launch();
  current = await state(page);
  assert.equal(
    current.tabs.find((tab) => tab.id === current.activeTabId).title,
    "Earlier chat",
  );
  assert.equal(
    current.tabs.find((tab) => tab.id === current.activeTabId).pauseState,
    "paused",
  );
  await archivePausedDraft(page);
  console.log(
    "Chat startup, archive, paused draft cleanup and restart passed.",
  );
} finally {
  if (app) await app.close();
  if (vite) await vite.close();
  await fs.rm(profile, { recursive: true, force: true });
}
