import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  DesktopCommands,
  DesktopEvents,
  PdfFileSource,
} from "../../../shared/ipc-contracts";
import fixtures from "../../../shared/ipc-contracts.fixtures.json";
import { useDocumentStore } from "@/stores/document-store";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useSettingsStore } from "@/stores/settings-store";
import { prepareReviewPaper } from "../reviewer-evidence";
import { compileLatex } from "../latex-compiler";
import { exportPdfSource, openPdfSource } from "../mupdf/pdf-source";
import {
  prepareProjectExit,
  restoreProjectChats,
  saveProjectChats,
} from "../project-chat-lifecycle";
import {
  flushWorkspaceState,
  migrateBrowserWorkspaceState,
  workspaceStateKeys,
  workspaceStatePersistence,
} from "../workspace-state-storage";
import { getCurrentWindow } from "./window";
import { listen } from "./event";
import { writeTextFile } from "./fs";

vi.unmock("@/lib/desktop/core");
vi.unmock("@/lib/desktop/event");
vi.unmock("@/lib/desktop/fs");
vi.unmock("@/lib/desktop/path");

// Recovery storage selects its adapter at import time. Keep the renderer
// stores, channel serialization and event wrappers on the real desktop path.
const { bridge, host, listeners } = vi.hoisted(() => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const host = vi.fn();
  const bridge: NonNullable<Window["catalex"]> = {
    windowId: "main",
    platform: "darwin",
    emit: vi.fn(),
    getPathForFile: vi.fn(),
    invoke: async (command, args) =>
      structuredClone(await host(command, structuredClone(args ?? {}))),
    listen(event, fn) {
      listeners.set(event, fn);
      return () => {
        listeners.delete(event);
      };
    },
  };
  window.catalex = bridge;
  return { bridge, host, listeners };
});
const projectRoot = "/project";
const { save, rename, compile } = fixtures;
const pdf: PdfFileSource = {
  kind: "file",
  id: "snapshot",
  url: "catalex-asset://pdf/snapshot",
  byteLength: 12,
};

function expectRequest<K extends keyof DesktopCommands>(
  command: K,
  args: DesktopCommands[K]["args"],
) {
  expect(host).toHaveBeenCalledWith(command, args);
}

function editDraft() {
  const file = {
    name: "main.tex",
    id: save.args.filePath,
    relativePath: save.args.filePath,
    absolutePath: `${projectRoot}/${save.args.filePath}`,
    type: "tex" as const,
    content: save.args.content,
    diskContent: save.args.expected,
    isDirty: true,
  };
  useDocumentStore.setState({
    projectRoot,
    files: [file],
    folders: ["draft"],
    activeFileId: file.id,
    openFileIds: [file.id],
  });
}

beforeEach(() => {
  window.catalex = bridge;
  host.mockReset();
  listeners.clear();
});
afterEach(() => {
  delete window.catalex;
  useDocumentStore.setState(useDocumentStore.getInitialState(), true);
  useAgentChatStore.setState(useAgentChatStore.getInitialState(), true);
  localStorage.clear();
});

it("saves the dirty buffer before the single native folder rename", async () => {
  editDraft();
  host.mockImplementation((command, args) => {
    switch (command) {
      case "desktop:fs:writeTextFile":
        return { result: undefined };
      case "desktop:path:join":
        return { result: args.paths.join("/") };
      case "desktop:fs:exists":
        return { result: false };
      case "read_project_comments_anchored":
        return {
          result: { files: {}, documents: {}, sources: {}, counters: [] },
        };
      case save.command:
        return { result: save.result };
      case rename.command:
        return { result: rename.result };
      default:
        throw new Error(command);
    }
  });
  const path = `${projectRoot}/initial.tex`;
  await writeTextFile(path, save.args.expected, { exclusive: true });
  expectRequest("desktop:fs:writeTextFile", {
    path,
    contents: save.args.expected,
    options: { exclusive: true },
  });
  expect(await useDocumentStore.getState().renameFolder("draft", "paper")).toBe(
    "paper",
  );
  const writes = host.mock.calls.filter(
    ([command]) =>
      ![
        "desktop:path:join",
        "desktop:fs:exists",
        "read_project_comments_anchored",
        "desktop:fs:writeTextFile",
      ].includes(command),
  );
  expect(writes).toStrictEqual([
    [save.command, { projectRoot, ...save.args }],
    [rename.command, { projectRoot, ...rename.args }],
  ]);
  expect(useDocumentStore.getState().files[0]).toMatchObject({
    relativePath: "paper/main.tex",
    diskContent: save.args.content,
    isDirty: false,
  });
});

it("serializes a compilation channel, leaves snapshotPath to Main and exports the opened PDF by ID", async () => {
  useSettingsStore.setState({ latexInstallation: null });
  const diagnostics: DesktopEvents["__channel:12"] = [
    { severity: "warning", message: "Overfull box", line: 3 },
  ];
  host.mockImplementationOnce((command, args) => {
    const id = args.diagnostics.__channel;
    expect(Number.isSafeInteger(id)).toBe(true);
    expect([command, args]).toStrictEqual([
      compile.command,
      {
        ...compile.args,
        projectDir: projectRoot,
        diagnostics: { __channel: id },
      },
    ]);
    listeners.get(`__channel:${id}`)!(diagnostics);
    return { result: pdf };
  });
  const run = (rootFolder: string) =>
    compileLatex(
      projectRoot,
      "paper/main.tex",
      "latexmk",
      "pdflatex",
      true,
      "build-1",
      rootFolder,
    );
  await expect(run("paper")).resolves.toStrictEqual({
    pdfData: pdf,
    diagnostics,
  });
  expect(listeners.size).toBe(0);
  host.mockResolvedValueOnce({ error: compile.error });
  await expect(run("..")).rejects.toStrictEqual(compile.error);
  expect(listeners.size).toBe(0);
  host
    .mockResolvedValueOnce({ result: pdf })
    .mockResolvedValueOnce({ result: null });
  const source = await openPdfSource("/project/source.pdf");
  await exportPdfSource(source, "/project/export.pdf");
  host.mockResolvedValueOnce({ error: "PDF snapshot unavailable" });
  await expect(
    prepareReviewPaper(projectRoot, "source.pdf", source),
  ).rejects.toBe("PDF snapshot unavailable");
  expectRequest("desktop:pdf:fingerprint", { id: pdf.id });
  expectRequest("desktop:pdf:open", { path: "/project/source.pdf" });
  expectRequest("desktop:pdf:export", {
    id: pdf.id,
    path: "/project/export.pdf",
  });
});

it("releases the canonical reviewer lease and leaves the round if storage fails", async () => {
  host
    .mockResolvedValueOnce({ result: { role: "author" } })
    .mockResolvedValueOnce({ result: "reviewer-id" })
    .mockResolvedValueOnce({
      result: {
        role: "reviewer",
        projectRoot,
        agentProjectRoot: "/round/project",
      },
    })
    .mockResolvedValueOnce({ result: "lease" })
    .mockResolvedValueOnce({ error: "Storage unavailable" })
    .mockResolvedValue({ result: null });
  await expect(
    useDocumentStore.getState().openProject("/alias", "reviewer"),
  ).rejects.toBe("Storage unavailable");
  expect(host.mock.calls).toStrictEqual([
    ["desktop:project:context", {}],
    ["desktop:reviewer:open", { path: "/alias" }],
    ["desktop:project:context", {}],
    ["desktop:project:acquire", { path: projectRoot }],
    ["prepare_project_storage", { projectRoot }],
    ["desktop:project:release", { token: "lease" }],
    ["desktop:reviewer:leave", {}],
  ]);
});

it("saves chat metadata, appends decisions once and reloads a page from the checkpoint", async () => {
  const decision = {
    uuid: "decision",
    subtype: "draft_review_decisions" as const,
    type: "system" as const,
  };
  const messages = [
    {
      type: "user" as const,
      message: { content: [{ type: "text" as const, text: "Why?" }] },
    },
    {
      type: "assistant" as const,
      message: { content: [{ type: "text" as const, text: "Because." }] },
    },
  ];
  const tab = {
    ...useAgentChatStore.getState().tabs[0],
    id: "a",
    runtimeSessionKey: "key",
    sharedSessionId: "shared",
    messages,
    pauseState: "paused" as const,
    pendingReviewDecisions: [decision],
  };
  useAgentChatStore.setState({
    chatProjectRoot: projectRoot,
    activeTabId: tab.id,
    tabs: [tab],
  });
  host
    .mockResolvedValueOnce({ result: undefined })
    .mockResolvedValueOnce({ result: 3 });
  await saveProjectChats();
  expect(host.mock.calls[0][0]).toBe("desktop:chat:checkpoint-save");
  const saved = host.mock.calls[0][1];
  expect(saved).toMatchObject({
    projectRoot,
    snapshot: { version: 1, activeTabId: tab.id, tabs: [tab] },
  });
  expectRequest("desktop:chat:append-review", {
    projectRoot,
    tabId: tab.id,
    runtimeSessionKey: tab.runtimeSessionKey,
    message: decision,
  });
  expect(useAgentChatStore.getState().tabs[0].pendingReviewDecisions).toEqual(
    [],
  );
  const loaded = {
    ...tab,
    pendingReviewDecisions: [],
    messages: [],
    history: { start: 3, total: 3 },
  };
  host.mockImplementation((command) => {
    switch (command) {
      case "desktop:workspace-state:read":
        return { result: { value: null, revision: null } };
      case "desktop:chat:checkpoint-load":
        return { result: { ...saved.snapshot, tabs: [loaded] } };
      case "list_shared_sessions":
        return { result: [] };
      case "desktop:chat:messages":
        return { result: [...messages, decision] };
      default:
        throw new Error(command);
    }
  });
  await restoreProjectChats(projectRoot);
  expectRequest("desktop:chat:checkpoint-load", { projectRoot });
  expectRequest("desktop:chat:messages", {
    projectRoot,
    tabId: tab.id,
    start: 0,
    limit: 200,
  });
  expect(useAgentChatStore.getState().tabs[0].messages).toEqual([
    ...messages,
    decision,
  ]);
});

it("keeps paged turns and forks on the same conversation and cancels an unreadable fork", async () => {
  const store = useAgentChatStore;
  const tab = {
    ...store.getState().tabs[0],
    sessionId: "provider-thread",
    sharedSessionId: "shared",
    provider: "codex" as const,
    providerSyncCursors: { codex: 1 },
    history: { start: 2, total: 2 },
  };
  useDocumentStore.setState({ projectRoot });
  store.setState({
    chatProjectRoot: projectRoot,
    tabs: [tab],
    activeTabId: tab.id,
  });
  const conversation = {
    projectRoot,
    tabId: tab.id,
    runtimeSessionKey: tab.runtimeSessionKey,
  };
  host.mockImplementation((command, args) => {
    switch (command) {
      case "desktop:chat:checkpoint-save":
      case "desktop:chat:cancel-fork":
        return { result: undefined };
      case "desktop:chat:sync-shared":
        return {
          result: { shared_session_id: tab.sharedSessionId, last_modified: 42 },
        };
      case "desktop:chat:fork":
        return {
          result: {
            ...args.tab,
            sharedSessionId: "forked",
            history: tab.history,
          },
        };
      case "desktop:chat:messages":
        return { error: "Missing page" };
      case "desktop:chat:prepare-turn":
        return { error: "The conversation changed." };
      default:
        throw new Error(command);
    }
  });
  await store.getState()._syncSharedSession(tab.id);
  expectRequest("desktop:chat:sync-shared", {
    ...conversation,
    sharedSessionId: tab.sharedSessionId,
    pendingQuestion: null,
  });
  await expect(store.getState().forkSessionAtMessage(1)).rejects.toBe(
    "Missing page",
  );
  const fork = host.mock.calls.find(
    ([command]) => command === "desktop:chat:fork",
  )![1];
  expect(fork.tab).toMatchObject({
    id: expect.any(String),
    runtimeSessionKey: expect.any(String),
    provider: "codex",
  });
  expectRequest("desktop:chat:fork", {
    ...conversation,
    messageIndex: 1,
    tab: fork.tab,
  });
  expectRequest("desktop:chat:cancel-fork", {
    projectRoot,
    tabId: fork.tab.id,
    sharedSessionId: "forked",
  });
  await store.getState().sendPrompt("Continue", []);
  expectRequest("desktop:chat:prepare-turn", {
    ...conversation,
    cursor: 1,
    retry: false,
  });
  expect(store.getState().tabs[0].error).toContain("The conversation changed.");
});

it("uses the last acknowledged recovery revision, flushes writes and unwraps change events", async () => {
  const key = "catalex-paused-review";
  const value = JSON.stringify({ state: {}, version: 1 });
  localStorage.setItem(key, value);
  const storage = workspaceStatePersistence.storage!;
  host
    .mockResolvedValueOnce({ result: undefined })
    .mockResolvedValueOnce({ result: { value, revision: "first" } })
    .mockResolvedValueOnce({ result: "next" })
    .mockResolvedValueOnce({ result: undefined });
  await migrateBrowserWorkspaceState();
  expect(localStorage.getItem(key)).toBeNull();
  expect(await storage.getItem(key)).toStrictEqual(JSON.parse(value));
  const next = { state: { pending: {} }, version: 1 };
  await storage.setItem(key, next);
  await flushWorkspaceState();
  await storage.removeItem(key);
  expect(host.mock.calls).toStrictEqual([
    ["desktop:workspace-state:migrate", { key, value }],
    ["desktop:workspace-state:read", { key }],
    [
      "desktop:workspace-state:write",
      { key, value: JSON.stringify(next), revision: "first", base: value },
    ],
    ["desktop:workspace-state:remove", { key }],
  ]);
  const events = {
    "workspace-state-changed": { key },
    "project-files-changed": {
      projectRoot,
      watchId: "watch-1",
      paths: ["notes.md"],
      rescan: false,
    },
  } satisfies Partial<DesktopEvents>;
  for (const [event, payload] of Object.entries(events)) {
    const callback = vi.fn();
    const unlisten = await listen(event, callback);
    listeners.get(event)!(structuredClone(payload));
    expect(callback).toHaveBeenCalledWith({
      event,
      payload,
      id: expect.any(Number),
    });
    unlisten();
    expect(listeners.has(event)).toBe(false);
  }
});

it("keeps the close gate armed on a failed dirty save and only closes after a successful retry", async () => {
  editDraft();
  let fail = true;
  let acknowledge!: () => void;
  host.mockImplementation(async (command) => {
    if (command === "desktop:workspace-state:read")
      return { result: { value: null, revision: null } };
    if (command === "desktop:workspace-state:write") return { result: "saved" };
    if (command === save.command) {
      if (fail) return { error: "Disk full" };
      await new Promise<void>((resolve) => {
        acknowledge = resolve;
      });
      return { result: save.result };
    }
    if (
      command === "js_log" ||
      command === "desktop:window:setCloseHandler" ||
      command === "desktop:window:close"
    )
      return { result: null };
    if (command === "read_project_comments_anchored")
      return {
        result: { files: {}, sources: {}, documents: {}, counters: [] },
      };
    throw new Error(command);
  });
  for (const key of workspaceStateKeys)
    await workspaceStatePersistence.storage!.getItem(key);
  const errors: unknown[] = [];
  const unlisten = await getCurrentWindow().onCloseRequested(async (event) => {
    try {
      await prepareProjectExit();
    } catch (error) {
      if (!fail) throw error;
      event.preventDefault();
      errors.push(error);
    }
  });
  expectRequest("desktop:window:setCloseHandler", { enabled: true });
  const close = listeners.get("desktop:window:close-requested")!;
  await close(undefined);
  expectRequest("save_file_if_unchanged", { projectRoot, ...save.args });
  expect(errors).toEqual([
    expect.objectContaining({ message: expect.stringContaining("Disk full") }),
  ]);
  expect(useDocumentStore.getState().files[0].isDirty).toBe(true);
  fail = false;
  const pending = close(undefined);
  await vi.waitFor(() => expect(acknowledge).toBeTypeOf("function"));
  expect(host).not.toHaveBeenCalledWith("desktop:window:close", {});
  acknowledge();
  await pending;
  expect(errors).toHaveLength(1);
  expect(useDocumentStore.getState().files[0].isDirty).toBe(false);
  expectRequest("desktop:window:close", {});
  unlisten();
  expectRequest("desktop:window:setCloseHandler", { enabled: false });
});
