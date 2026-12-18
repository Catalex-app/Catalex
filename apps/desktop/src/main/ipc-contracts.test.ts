import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { APP_NAMESPACE, ASSET_PROTOCOL } from "../branding";
import type {
  ChatCheckpoint,
  DesktopCommands,
  DesktopEvents,
  NativeCompileArgs,
} from "../shared/ipc-contracts";
import fixtures from "../shared/ipc-contracts.fixtures.json";
import type { Reply } from "./service";
import { UpdateService } from "./update-service";

// Run the real preload, desktop:invoke handler and NativeService framing. Only
// Electron's transport and the child process are in memory. Rust replays the
// same fixtures over actual stdin/stdout in backend/tests/ipc_contracts.rs.
type Handler = (
  event: unknown,
  command: string,
  args: unknown,
) => Promise<Reply>;
const handlers = new Map<string, Handler>();
const windows: TestWindow[] = [];
const app = new EventEmitter();
const renderer = new EventEmitter();
let api: {
  invoke(command: string, args?: unknown): Promise<Reply>;
  listen(event: string, fn: (payload: unknown) => void): () => void;
};
class TestWindow extends EventEmitter {
  id = windows.push(this);
  webContents = Object.assign(new EventEmitter(), {
    id: this.id,
    mainFrame: { url: "" },
    isDestroyed: () => false,
    setWindowOpenHandler: vi.fn(),
    send: vi.fn((channel: string, data: unknown) => {
      if (this === windows[0])
        renderer.emit(channel, {}, structuredClone(data));
    }),
  });
  loadURL(url: string) {
    this.webContents.mainFrame.url = url;
  }
  isDestroyed = () => false;
  setTitle = vi.fn();
  preventClose = vi.fn();
  close = vi.fn(() =>
    this.emit("close", { preventDefault: this.preventClose }),
  );
}

async function dispatch(
  channel: string,
  command: string,
  args: unknown,
  win = windows[0],
) {
  const sender = win.webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  return structuredClone(
    await handlers.get(channel)!(event, command, structuredClone(args)),
  );
}

async function call<K extends keyof DesktopCommands>(
  command: K,
  args: DesktopCommands[K]["args"],
): Promise<DesktopCommands[K]["result"]> {
  const reply = await api.invoke(command, args);
  if ("error" in reply) throw new Error(JSON.stringify(reply.error));
  expect(Object.keys(reply)).toEqual(["result"]);
  return reply.result as DesktopCommands[K]["result"];
}

let profile: string;
let projectRoot: string;
const projectId = randomUUID();
const child = Object.assign(new EventEmitter(), {
  stdin: new PassThrough(),
  stdout: new PassThrough(),
  stderr: new PassThrough(),
});
const send = (data: unknown) => child.stdout.write(`${JSON.stringify(data)}\n`);
const native = vi.fn(
  ({
    command,
  }: {
    command: string;
    args: unknown;
    windowId: string;
  }): Reply => {
    if (command === "project_session_storage")
      return {
        result: { projectId, sessionsDir: path.join(profile, "sessions") },
      };
    if (
      [
        "shared_session_metadata",
        "__close_window",
        "__release_reviewer_context",
      ].includes(command)
    )
      return { result: null };
    return { error: `Unexpected service call: ${command}` };
  },
);
function expectNative(windowId: string, command: string, args: unknown) {
  expect(native.mock.lastCall).toStrictEqual([
    {
      id: expect.any(Number),
      windowId,
      command,
      args,
      binaryResponse: false,
    },
  ]);
}
const signals = (["SIGINT", "SIGTERM"] as const).map((signal) => ({
  signal,
  previous: process.listeners(signal),
}));

beforeAll(async () => {
  profile = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "catalex-ipc-")),
  );
  projectRoot = path.join(profile, "project");
  await fs.mkdir(projectRoot);
  vi.stubEnv("CATALEX_USER_DATA_DIR", profile);
  vi.stubEnv("CATALEX_SERVICE_PATH", process.execPath);
  vi.stubEnv("CATALEX_DEV_URL", undefined);
  vi.stubEnv("CATALEX_TEST_QUERY", undefined);
  let ready: Promise<void> | undefined;
  vi.doMock("electron", () => ({
    app: Object.assign(app, {
      getVersion: () => "1.0.0",
      getPath: () => profile,
      setPath: vi.fn(),
      setName: vi.fn(),
      setAboutPanelOptions: vi.fn(),
      isReady: () => false,
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      whenReady: () => ({
        then: (start: () => Promise<void>) => (ready = start()),
      }),
    }),
    BrowserWindow: TestWindow,
    powerMonitor: new EventEmitter(),
    dialog: { showErrorBox: vi.fn() },
    protocol: { registerSchemesAsPrivileged: vi.fn() },
    session: {
      defaultSession: {
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        protocol: { handle: vi.fn() },
      },
    },
    ipcMain: Object.assign(new EventEmitter(), {
      handle: handlers.set.bind(handlers),
    }),
    ipcRenderer: Object.assign(renderer, { invoke: dispatch }),
    contextBridge: {
      exposeInMainWorld: (key: string, bridge: typeof api) => {
        expect(key).toBe(APP_NAMESPACE);
        api = bridge;
      },
    },
  }));
  vi.doMock("./mac-update", () => ({
    signedMacBuild: () => false,
    downloadMacUpdate: vi.fn(),
  }));
  vi.doMock("./application-menu", () => ({ installApplicationMenu: vi.fn() }));
  vi.spyOn(UpdateService.prototype, "start").mockImplementation(() => {});
  // These tests also run on the Linux job before the bridge has been bundled.
  vi.doMock("node:fs", async (original) => ({
    ...(await original<typeof import("node:fs")>()),
    existsSync: (file: string) =>
      file.endsWith(path.join("desktop-sidecar", "dist", "index.mjs")) ||
      existsSync(file),
  }));
  vi.doMock("node:child_process", async (original) => ({
    ...(await original<typeof import("node:child_process")>()),
    spawn: () => child,
  }));
  child.stdin.on("data", (line) => {
    expect(line.toString().endsWith("\n")).toBe(true);
    const request = JSON.parse(line.toString());
    send({ id: request.id, ...native(request) });
  });
  await import("./index");
  await ready;
  await import("../preload/index");
  await expect(api.invoke("create_new_window")).resolves.toStrictEqual({
    result: null,
  });
  expect(windows).toHaveLength(2);
});

afterAll(async () => {
  app.emit("will-quit", { preventDefault: vi.fn() });
  for (const { signal, previous } of signals)
    for (const listener of process.listeners(signal))
      if (!previous.includes(listener)) process.off(signal, listener);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (profile) await fs.rm(profile, { recursive: true, force: true });
});

it("writes text on the host and forwards guarded saves and atomic renames unchanged", async () => {
  const file = path.join(projectRoot, "initial.tex");
  const { save, rename } = fixtures;
  await expect(
    call("desktop:fs:writeTextFile", {
      path: file,
      contents: save.args.expected,
      options: { exclusive: true },
    }),
  ).resolves.toBeUndefined();
  expect(await fs.readFile(file, "utf8")).toBe(save.args.expected);
  native
    .mockReturnValueOnce({ result: save.result })
    .mockReturnValueOnce({ result: rename.result });
  expect(
    await call("save_file_if_unchanged", { projectRoot, ...save.args }),
  ).toStrictEqual(save.result);
  expectNative("main", save.command, { projectRoot, ...save.args });
  expect(
    await call("rename_project_path", { projectRoot, ...rename.args }),
  ).toStrictEqual(rename.result);
  expectNative("main", rename.command, { projectRoot, ...rename.args });
});

it("preserves revisions, conflicts, migration and cross-window recovery events", async () => {
  const key = "catalex-paused-review";
  const value = JSON.stringify({ state: { pending: {} }, version: 1 });
  const revision = createHash("sha256").update(value).digest("hex");
  expect(await call("desktop:workspace-state:read", { key })).toStrictEqual({
    value: null,
    revision: null,
  });
  expect(
    await call("desktop:workspace-state:write", {
      key,
      value,
      revision: null,
      base: null,
    }),
  ).toBe(revision);
  const event = {
    event: "workspace-state-changed",
    payload: { key } satisfies DesktopEvents["workspace-state-changed"],
  };
  expect(windows[1].webContents.send).toHaveBeenCalledWith(
    "desktop:event",
    event,
  );
  expect(windows[0].webContents.send).not.toHaveBeenCalledWith(
    "desktop:event",
    event,
  );
  await expect(
    api.invoke("desktop:workspace-state:write", {
      key,
      value: "{}",
      revision: null,
    }),
  ).resolves.toStrictEqual({
    error: expect.stringContaining("changed in another window"),
  });
  expect(
    await call("desktop:workspace-state:migrate", { key, value }),
  ).toBeUndefined();
  const backup = await call("desktop:workspace-state:migrate", {
    key,
    value: "broken",
  });
  expect(
    JSON.parse(await fs.readFile(backup!.backupPath, "utf8")),
  ).toStrictEqual({ key, browserValue: "broken", diskValue: value });
  expect(await call("desktop:workspace-state:read", { key })).toStrictEqual({
    value,
    revision,
  });
  expect(await call("desktop:workspace-state:remove", { key })).toBeUndefined();
  expect(await call("desktop:workspace-state:read", { key })).toStrictEqual({
    value: null,
    revision: null,
  });
});

it("round-trips paged chat, review decisions, shared sync and a cancellable fork", async () => {
  const messages = [
    { type: "user", message: { content: [{ type: "text", text: "Why?" }] } },
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "Because." }] },
    },
  ];
  const tab = {
    id: "a",
    runtimeSessionKey: "key",
    sharedSessionId: "shared",
    provider: "codex",
    lastActivityAt: 42,
  };
  const snapshot: ChatCheckpoint = {
    version: 1,
    activeTabId: tab.id,
    tabs: [{ ...tab, messages }],
  };
  const conversation = {
    projectRoot,
    tabId: tab.id,
    runtimeSessionKey: tab.runtimeSessionKey,
  };
  expect(
    await call("desktop:chat:checkpoint-load", { projectRoot }),
  ).toBeNull();
  expectNative("main", "project_session_storage", { projectRoot });
  expect(
    await call("desktop:chat:checkpoint-save", { projectRoot, snapshot }),
  ).toBeUndefined();
  const history = { start: 2, total: 2 };
  expect(
    await call("desktop:chat:checkpoint-load", { projectRoot }),
  ).toStrictEqual({
    ...snapshot,
    tabs: [{ ...tab, history, messages: [] }],
  });
  expect(
    await call("desktop:chat:messages", {
      projectRoot,
      tabId: tab.id,
      start: 1,
      limit: 1,
    }),
  ).toStrictEqual([messages[1]]);
  const message = {
    uuid: "decision",
    subtype: "draft_review_decisions" as const,
    type: "system",
  };
  for (let attempt = 0; attempt < 2; attempt++)
    expect(
      await call("desktop:chat:append-review", { ...conversation, message }),
    ).toBe(3);
  await expect(
    api.invoke("desktop:chat:append-review", {
      ...conversation,
      message,
      runtimeSessionKey: "stale",
    }),
  ).resolves.toStrictEqual({
    error: "The conversation changed before the decision was saved.",
  });
  expect(
    await call("desktop:chat:prepare-turn", {
      ...conversation,
      cursor: 1,
      retry: false,
    }),
  ).toStrictEqual({
    start: 0,
    total: 3,
    messages: [...messages, message],
    prefixCount: 0,
    latestReview: message,
    transcript: "Assistant: Because.",
  });
  expect(
    await call("desktop:chat:sync-shared", {
      ...conversation,
      sharedSessionId: tab.sharedSessionId,
      pendingQuestion: null,
    }),
  ).toStrictEqual({
    shared_session_id: tab.sharedSessionId,
    last_modified: 42,
  });
  expectNative("main", "shared_session_metadata", {
    projectPath: projectRoot,
    sharedSessionId: tab.sharedSessionId,
  });
  const branch = { id: "b", runtimeSessionKey: "new", title: "Branch" };
  const fork = await call("desktop:chat:fork", {
    ...conversation,
    messageIndex: 1,
    tab: branch,
  });
  expect(fork).toStrictEqual({
    ...branch,
    messages: [],
    history,
    sessionId: null,
    sharedSessionId: expect.any(String),
    providerSessionIds: {},
    providerSyncCursors: {},
  });
  expect(
    await call("desktop:chat:cancel-fork", {
      projectRoot,
      tabId: branch.id,
      sharedSessionId: fork.sharedSessionId,
    }),
  ).toBeUndefined();
  expect(
    (await call("desktop:chat:checkpoint-load", { projectRoot }))?.tabs.map(
      ({ id }) => id,
    ),
  ).toEqual([tab.id]);
});

const pdf = "%PDF-fixture";
const fingerprint = createHash("sha1").update(pdf).digest("hex");
function source(id: string) {
  return {
    kind: "file",
    id,
    url: `${ASSET_PROTOCOL}://pdf/${id}`,
    fingerprint,
    byteLength: pdf.length,
  };
}

it("overrides a supplied snapshot path, streams diagnostics and preserves native failures", async () => {
  const { compile } = fixtures;
  const args = {
    ...compile.args,
    backend: "latexmk" as const,
    projectDir: projectRoot,
  };
  const spoofed = path.join(profile, "spoofed.pdf");
  const received = vi.fn();
  const unlisten = api.listen("__channel:12", received);
  native.mockImplementationOnce(({ args, windowId }) => {
    const { snapshotPath } = args as NativeCompileArgs;
    writeFileSync(snapshotPath, pdf);
    send({ event: "__channel:12", windowId, payload: [] });
    return { result: [] };
  });
  const request = { ...args, snapshotPath: spoofed };
  const result = await call("compile_latex_snapshot", request);
  unlisten();
  expect(received).toHaveBeenCalledWith([]);
  expect(result).toStrictEqual(source(result.id));
  const snapshotPath = path.join(profile, "pdf-snapshots", `${result.id}.pdf`);
  expectNative("main", compile.command, {
    projectDir: projectRoot,
    ...compile.args,
    snapshotPath,
  });
  expect(existsSync(spoofed)).toBe(false);
  expect(await call("desktop:pdf:release", { id: result.id })).toBeNull();
  native.mockImplementationOnce(({ args }) => {
    writeFileSync((args as NativeCompileArgs).snapshotPath, "partial output");
    return { error: compile.error };
  });
  await expect(
    api.invoke(compile.command, { ...args, rootFolder: ".." }),
  ).resolves.toStrictEqual({ error: compile.error });
  expect(await fs.readdir(path.dirname(snapshotPath))).toEqual([]);
});

it("isolates verification snapshots and removes partial files on a missing result", async () => {
  const { compiledPdf } = fixtures;
  const args = { projectDir: projectRoot, ...compiledPdf.args };
  const spoofed = path.join(profile, "spoofed.pdf");
  native.mockImplementationOnce(({ args }) => {
    writeFileSync((args as { snapshotPath: string }).snapshotPath, pdf);
    return { result: true };
  });
  const request = { ...args, snapshotPath: spoofed };
  const result = await call("get_compiled_pdf_snapshot", request);
  expect(result).not.toBeNull();
  const id = result!.id;
  expect(result).toStrictEqual(source(id));
  const directory = path.join(profile, "pdf-snapshots");
  expectNative("main", compiledPdf.command, {
    ...args,
    snapshotPath: path.join(directory, `${id}.pdf`),
  });
  expect(existsSync(spoofed)).toBe(false);
  await expect(
    dispatch("desktop:invoke", "desktop:pdf:fingerprint", { id }, windows[1]),
  ).resolves.toStrictEqual({ error: "PDF snapshot unavailable" });
  await call("desktop:pdf:release", { id });
  native.mockImplementationOnce(({ args }) => {
    writeFileSync((args as { snapshotPath: string }).snapshotPath, "partial");
    return { result: null };
  });
  expect(await call("get_compiled_pdf_snapshot", args)).toBeNull();
  expect(await fs.readdir(directory)).toEqual([]);
});

it("opens, fingerprints, exports and releases immutable PDFs for the owning window only", async () => {
  const original = path.join(projectRoot, "paper.pdf");
  const copy = path.join(profile, "copy.pdf");
  await fs.writeFile(original, pdf);
  const opened = await call("desktop:pdf:open", { path: original });
  const { id } = opened;
  expect(opened).toStrictEqual(source(id));
  await fs.writeFile(original, "%PDF-new");
  const unavailable = { error: "PDF snapshot unavailable" };
  await expect(
    dispatch("desktop:invoke", "desktop:pdf:fingerprint", { id }, windows[1]),
  ).resolves.toStrictEqual(unavailable);
  expect(await call("desktop:pdf:fingerprint", { id })).toBe(fingerprint);
  expect(await call("desktop:pdf:export", { id, path: copy })).toBeNull();
  expect(await fs.readFile(copy, "utf8")).toBe(pdf);
  expect(await call("desktop:pdf:release", { id })).toBeNull();
  await expect(
    api.invoke("desktop:pdf:fingerprint", { id }),
  ).resolves.toStrictEqual(unavailable);
});

it("ties leases to the sender and routes reviewer chat only to the registered round", async () => {
  const args = { path: projectRoot };
  const token = await call("desktop:project:acquire", args);
  expect(token).toMatch(/^[0-9a-f-]{36}$/);
  await dispatch(
    "desktop:invoke",
    "desktop:project:release",
    { token },
    windows[1],
  );
  await expect(
    dispatch("desktop:invoke", "desktop:project:acquire", args, windows[1]),
  ).resolves.toStrictEqual({
    error: expect.stringContaining("open in another window"),
  });
  expect(await call("desktop:project:release", { token })).toBeNull();
  const id = randomUUID();
  const project = {
    id,
    role: "reviewer",
    review: { id: randomUUID(), version: 1, reviewerProjectId: id },
    reviewFiles: { revision: 0, paths: [] },
  };
  const projectDataDir = path.join(profile, "data", "projects", id);
  const round = path.join(projectDataDir, "reviews", project.review.id);
  const agentProjectRoot = path.join(round, "project");
  native.mockReturnValueOnce({ result: project }).mockReturnValueOnce({
    result: {
      project,
      projectRoot,
      projectDataDir,
      agentProjectRoot,
      dataDir: path.join(profile, "data"),
      cacheDir: path.join(profile, "project-cache"),
    },
  });
  const windowId = await call("desktop:reviewer:open", args);
  expect(windowId).toBe(`reviewer-${id}`);
  expectNative(windowId, "__register_reviewer_context", { projectRoot });
  expect(await call("desktop:project:context", {})).toStrictEqual({
    role: "reviewer",
    projectRoot,
    agentProjectRoot,
  });
  const reviewerToken = await call("desktop:project:acquire", args);
  await expect(
    dispatch("desktop:invoke", "desktop:project:acquire", args, windows[1]),
  ).resolves.toStrictEqual({
    error: expect.stringContaining("a Reviewer project"),
  });
  await expect(
    api.invoke("desktop:chat:checkpoint-load", { projectRoot }),
  ).resolves.toStrictEqual({ error: "The active review round has changed." });
  native.mockReturnValueOnce({
    result: { projectId: id, sessionsDir: path.join(round, "sessions") },
  });
  expect(
    await call("desktop:chat:checkpoint-load", {
      projectRoot: agentProjectRoot,
    }),
  ).toBeNull();
  expectNative(windowId, "project_session_storage", {
    projectRoot: agentProjectRoot,
  });
  expect(
    await call("desktop:project:release", { token: reviewerToken }),
  ).toBeNull();
  expect(await call("desktop:reviewer:leave", {})).toBeNull();
  expect(await call("desktop:project:context", {})).toStrictEqual({
    role: "author",
  });
});

it("routes file events by window and storage context and blocks close until the renderer approves", async () => {
  const win = windows[0];
  const changes = vi.fn();
  const close = vi.fn();
  const unlisten = api.listen("project-files-changed", changes);
  const unclose = api.listen("desktop:window:close-requested", close);
  const payload: DesktopEvents["project-files-changed"] = {
    projectRoot,
    watchId: "watch-1",
    paths: ["notes.md"],
    rescan: false,
  };
  const event = { event: "project-files-changed", payload, windowId: "main" };
  send({ ...event, windowId: "elsewhere" });
  send({ ...event, storageContext: path.join(profile, "other") });
  send(event);
  expect(changes.mock.calls).toStrictEqual([[payload]]);
  expect(windows[1].webContents.send).not.toHaveBeenCalledWith(
    "desktop:event",
    { event: event.event, payload },
  );
  expect(
    await call("desktop:window:setCloseHandler", { enabled: true }),
  ).toBeNull();
  win.close();
  expect(win.preventClose).toHaveBeenCalledOnce();
  expect(close.mock.calls).toStrictEqual([[undefined]]);
  expect(await call("desktop:window:cancelClose", {})).toBeNull();
  win.close();
  expect(close).toHaveBeenCalledTimes(2);
  expect(await call("desktop:window:close", {})).toBeNull();
  expect(win.close).toHaveBeenCalledTimes(3);
  expect(win.preventClose).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  unlisten();
  unclose();
});
