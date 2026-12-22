import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { APP_PROTOCOL } from "../branding";
import { deferred, reviewContext, testWindow } from "./__tests__/window";
import { FileAccess } from "./file-access";
import { createDesktopIpc } from "./ipc-dispatch";
import type { NativeService } from "./service";
import type { WindowSender } from "./window-projects";

let temporary: string | undefined;
afterEach(async () => {
  if (temporary) await fs.rm(temporary, { recursive: true, force: true });
  temporary = undefined;
});

function setup(developmentUrl?: string) {
  const win = testWindow();
  const other = testWindow(2);
  const event = {
    sender: win.webContents,
    senderFrame: win.webContents.mainFrame,
  };
  const projects = {
    isSwitching: vi.fn(() => false),
    captureSender: vi.fn(
      (win: BrowserWindow): WindowSender => ({ win, senderId: "main" }),
    ),
  };
  const files = new FileAccess();
  const hostCommand = vi
    .fn<Parameters<typeof createDesktopIpc>[0]["hostCommand"]>()
    .mockResolvedValue(undefined);
  const request = vi
    .fn<NativeService["request"]>()
    .mockResolvedValue({ result: "native" });
  const send = vi.fn();
  const windows = new Map([
    ["main", win],
    ["other", other],
  ]);
  const ipc = createDesktopIpc({
    windows,
    projects,
    developmentUrl,
    files,
    hostCommand,
    request,
    send,
  });
  const invoke = (command: unknown, args: unknown = {}) =>
    ipc.invoke(event, command, args);
  function enterReview(projectRoot = "/review") {
    const reviewer = reviewContext(projectRoot);
    projects.captureSender.mockReturnValue({
      win,
      senderId: "reviewer-1",
      reviewer,
    });
    return reviewer;
  }
  return {
    windows,
    win,
    other,
    projects,
    event,
    files,
    hostCommand,
    request,
    send,
    ipc,
    invoke,
    enterReview,
  };
}

it.each([
  "unknown window",
  "switching",
  "subframe",
  "missing frame",
])("rejects invokes and emits from a %s before dispatch", async (source) => {
  const { ipc, projects, event, hostCommand, request, send } = setup();
  const untrusted: {
    sender: Electron.WebContents;
    senderFrame: Electron.WebFrameMain | null;
  } = { ...event };
  if (source === "unknown window") {
    const stranger = testWindow(3);
    untrusted.sender = stranger.webContents;
    untrusted.senderFrame = stranger.webContents.mainFrame;
  }
  if (source === "switching") projects.isSwitching.mockReturnValue(true);
  if (source === "subframe")
    untrusted.senderFrame = testWindow(4).webContents.mainFrame;
  if (source === "missing frame") untrusted.senderFrame = null;
  expect(await ipc.invoke(untrusted, "get_system_info", {})).toEqual({
    error: "Untrusted desktop request.",
  });
  expect(() => ipc.emit(untrusted, "debug-log-sync", {})).toThrow(
    "Untrusted desktop request",
  );
  expect(projects.captureSender).not.toHaveBeenCalled();
  expect(hostCommand).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  "https://app/",
  `${APP_PROTOCOL}://app.example.org/`,
  "http://localhost:14220",
  "file:///tmp/app.html",
])("refuses an untrusted packaged origin %s", async (url) => {
  const { event, invoke, ipc, request } = setup();
  event.senderFrame.url = url;
  expect(await invoke("read")).toEqual({ error: "Untrusted desktop origin." });
  expect(() => ipc.emit(event, "debug-log-entry", {})).toThrow(
    "Untrusted desktop origin",
  );
  expect(request).not.toHaveBeenCalled();
});

it("requires the configured loopback origin in development, including the port", async () => {
  const { event, invoke, request } = setup("http://127.0.0.1:14220/");
  event.senderFrame.url = "http://127.0.0.1:14221/";
  expect(await invoke("read")).toEqual({ error: "Untrusted desktop origin." });
  event.senderFrame.url = "http://127.0.0.1:14220/?settings=1";
  expect(await invoke("read")).toEqual({ result: "native" });
  expect(request).toHaveBeenCalledOnce();
});

it("validates the command and argument object before host or service work", async () => {
  const { event, ipc, hostCommand, request } = setup();
  for (const [command, args] of [
    [42, {}],
    [null, {}],
    [{}, {}],
    ["read", null],
    ["read", undefined],
    ["read", []],
    ["read", "string"],
    ["read", true],
  ]) {
    expect(await ipc.invoke(event, command, args)).toEqual({
      error: "Invalid desktop request.",
    });
  }
  expect(hostCommand).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("broadcasts only the debug events and rejects attempts to forge host events", () => {
  const { ipc, event, send, win, other } = setup();
  for (const name of [
    "project-files-changed",
    "desktop:window:close-requested",
    "__channel:1",
    null,
  ])
    expect(() => ipc.emit(event, name, {})).toThrow(
      "Unknown application event",
    );
  expect(send).not.toHaveBeenCalled();
  const payload = { cursor: 3 };
  for (const name of [
    "debug-log-entry",
    "debug-log-sync",
    "debug-log-sync-request",
  ]) {
    ipc.emit(event, name, payload);
    expect(send).toHaveBeenCalledWith(win, name, payload);
    expect(send).toHaveBeenCalledWith(other, name, payload);
  }
  expect(send).toHaveBeenCalledTimes(6);
});

it("never forwards unknown reserved operations or host failures to the native service", async () => {
  const { invoke, request, hostCommand } = setup();
  for (const name of [
    "desktop:unknown",
    "__close_window",
    "__register_reviewer_context",
    "__anything",
  ]) {
    expect(await invoke(name)).toEqual({
      error: `Unknown desktop operation: ${name}`,
    });
  }
  hostCommand.mockResolvedValueOnce({ result: undefined });
  expect(await invoke("desktop:updater:download")).toStrictEqual({
    result: undefined,
  });
  hostCommand.mockRejectedValueOnce(new Error("host failed"));
  expect(await invoke("known")).toEqual({ error: "host failed" });
  expect(request).not.toHaveBeenCalled();
});

it("captures the logical sender before awaiting a host operation across a role change", async () => {
  const { invoke, enterReview, hostCommand, request, projects } = setup();
  const gate = deferred<undefined>();
  hostCommand.mockReturnValueOnce(gate.promise);
  const pending = invoke("read", { windowId: "spoof" });
  expect(projects.captureSender).toHaveBeenCalledOnce();
  enterReview();
  gate.resolve(undefined);
  await pending;
  expect(request).toHaveBeenCalledWith("main", "read", { windowId: "spoof" });
  await invoke("git_panel_status");
  expect(request).toHaveBeenLastCalledWith(
    "reviewer-1",
    "git_panel_status",
    {},
  );
});

it("binds reviewer synchronization to the registered project, rejecting author requests", async () => {
  const { invoke, enterReview, request } = setup();
  const command = "reviewer_agent_sync_papers";
  expect(await invoke(command)).toEqual({
    error: "This action requires a reviewer workspace.",
  });
  enterReview();
  await invoke(command, { projectRoot: "/wrong", count: 1 });
  expect(request).toHaveBeenCalledExactlyOnceWith("reviewer-1", command, {
    projectRoot: "/review",
    count: 1,
  });
});

it("blocks reviewer storage, history, project trash and non-approved source edits before invoking the host", async () => {
  const { invoke, enterReview, request, hostCommand } = setup();
  enterReview();
  for (const name of [
    "desktop:storage:list",
    "desktop:storage:clear",
    "desktop:storage:future",
    "history_restore",
    "desktop:project:trash",
  ])
    expect(await invoke(name)).toEqual({
      error: "This action is unavailable in reviewer mode.",
    });
  for (const name of [
    "git_other",
    "git_panel_status_extra",
    "export_markdown_pdf_native",
  ])
    expect(await invoke(name)).toEqual({
      error: "Source editing is unavailable in reviewer mode.",
    });
  expect(hostCommand).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(await invoke("git_head_file_content")).toEqual({ result: "native" });
});

async function reviewerFiles() {
  temporary = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ipc-review-")),
  );
  const app = setup();
  const reviewer = app.enterReview(path.join(temporary, "source"));
  const drafts = path.join(
    path.dirname(reviewer.agentProjectRoot),
    "agent-workspaces",
  );
  const session = path.join(drafts, "01234567-89ab-cdef-abcd-0123456789ab");
  const candidate = path.join(session, "candidate");
  await fs.mkdir(candidate, { recursive: true });
  await fs.mkdir(reviewer.projectRoot);
  await app.files.grant(reviewer.projectRoot);
  return {
    ...app,
    drafts,
    session,
    candidate,
    source: reviewer.projectRoot,
    directory: temporary,
  };
}

it("permits granted reads but refuses destructive reviewer mutations before any filesystem effects", async () => {
  const { invoke, source, hostCommand, request } = await reviewerFiles();
  const file = path.join(source, "paper.tex");
  await fs.writeFile(file, "original");
  expect(await invoke("desktop:fs:readTextFile", { path: file })).toEqual({
    result: "original",
  });
  for (const action of ["remove", "rename", "writeFile", "unknown"]) {
    const reply = await invoke(`desktop:fs:${action}`, {
      path: file,
      fromPath: file,
      toPath: `${file}.bak`,
      contents: "changed",
    });
    expect(reply).toEqual({
      error: "This file operation is unavailable in Reviewer mode.",
    });
  }
  expect(await fs.readFile(file, "utf8")).toBe("original");
  expect(hostCommand).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("gives writeTextFile a one-command grant only for a valid reviewer draft", async () => {
  const { invoke, files, candidate } = await reviewerFiles();
  const file = path.join(candidate, "paper.tex");
  await expect(files.check(file)).rejects.toThrow("not been granted");
  expect(
    await invoke("desktop:fs:writeTextFile", {
      path: file,
      contents: "revision",
    }),
  ).toStrictEqual({ result: undefined });
  expect(await fs.readFile(file, "utf8")).toBe("revision");
  await expect(files.check(file)).rejects.toThrow("not been granted");
  expect(
    await invoke("desktop:fs:mkdir", { path: path.join(candidate, "nested") }),
  ).toEqual({ error: expect.stringContaining("not been granted") });
});

it("rejects malformed, sibling, traversal and symlink draft destinations even under a broader grant", async () => {
  const { invoke, files, drafts, session, candidate, directory } =
    await reviewerFiles();
  await files.grant(directory);
  const malformed = path.join(drafts, "not-a-uuid", "candidate");
  await fs.mkdir(malformed, { recursive: true });
  await fs.symlink(directory, path.join(candidate, "escape"), "junction");
  for (const file of [
    path.join(malformed, "out.tex"),
    path.join(session, "out.tex"),
    path.join(directory, "out.tex"),
    path.join(candidate, "escape", "out.tex"),
    `${candidate}${path.sep}..${path.sep}out.tex`,
    "relative.tex",
  ]) {
    const reply = await invoke("desktop:fs:writeTextFile", {
      path: file,
      contents: "blocked",
    });
    expect(reply).toEqual({
      error: expect.stringMatching(
        /Reviewer project|absolute file path|not been granted/,
      ),
    });
    if (path.isAbsolute(file))
      await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

it("restricts extension administration to the registered Settings window", async () => {
  const { win, windows, projects, invoke, enterReview, request } = setup();
  for (const senderId of ["main", "popout", "reviewer-1", "settings"]) {
    if (senderId === "reviewer-1") enterReview();
    else projects.captureSender.mockReturnValue({ win, senderId });
    expect(await invoke("zotero_set_connector_settings")).toEqual({
      error: expect.stringContaining("Settings"),
    });
    for (const op of [
      "install",
      "refresh_mcp_tools",
      "get_settings",
      "set_enabled",
      "export_starter",
      "set_secret",
      "remove",
    ]) {
      expect(
        await invoke(`extensions_${op}`, { senderId: "settings" }),
      ).toEqual({ error: expect.stringContaining("Settings") });
    }
    expect(await invoke("extensions_invoke_sidebar_action")).toEqual({
      result: "native",
    });
    request.mockResolvedValueOnce({
      result: {
        sidebarOrder: {
          author: ["a", "zotero", "private"],
          reviewer: ["private", "a", "zotero"],
        },
        extensions: [
          { id: "home", manifest: { roles: ["welcome"] } },
          {
            id: "a",
            manifest: { roles: ["author", "reviewer"] },
            sourcePathHint: "private",
            lastStderr: "private",
          },
        ],
      },
    });
    const reply = await invoke("extensions_list");
    expect(reply).toMatchObject({ result: { extensions: [{ id: "a" }] } });
    expect(JSON.stringify(reply)).not.toContain("private");
    expect(reply).toHaveProperty(
      "result.sidebarOrder",
      senderId === "reviewer-1"
        ? { author: [], reviewer: ["a"] }
        : { author: ["a", "zotero"], reviewer: [] },
    );
  }
  windows.set("settings", win);
  expect(await invoke("zotero_set_connector_settings")).toEqual({
    result: "native",
  });
  expect(await invoke("extensions_install")).toEqual({ result: "native" });
});

it("checks the save root and target before conflict reads or writes", async () => {
  const { source, files, invoke, request, projects, win, enterReview } =
    await reviewerFiles();
  const storage = path.join(source, "extensions");
  await fs.mkdir(storage);
  await files.deny(storage);
  await fs.writeFile(path.join(storage, "token"), "secret");
  await fs.symlink(storage, path.join(source, "alias"));
  const save = (
    projectRoot: string,
    filePath: string,
    expected: string | null,
  ) =>
    invoke("save_file_if_unchanged", {
      projectRoot,
      filePath,
      expected,
      content: "changed",
    });
  for (const reviewer of [false, true]) {
    if (reviewer) enterReview(source);
    else projects.captureSender.mockReturnValue({ win, senderId: "main" });
    for (const expected of [null, "secret"]) {
      for (const file of [
        "extensions/token",
        "alias/token",
        "alias/missing",
        "../token",
      ]) {
        expect(await save(source, file, expected)).toEqual({
          error: expect.any(String),
        });
      }
      expect(await save(storage, "token", expected)).toEqual({
        error: expect.any(String),
      });
    }
  }
  await fs.mkdir(path.join(source, "other"));
  expect(await save(path.join(source, "other"), "ok", null)).toHaveProperty(
    "error",
  );
  expect(request).not.toHaveBeenCalled();
  expect(await save(source, "ok", null)).toEqual({ result: "native" });
  expect(await fs.readFile(path.join(storage, "token"), "utf8")).toBe("secret");
});
