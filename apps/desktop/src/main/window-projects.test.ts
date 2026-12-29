import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "../branding";
import { deferred, reviewContext, testWindow } from "./__tests__/window";
import { FileAccess } from "./file-access";
import { ProjectOwnership } from "./project-ownership";
import type { NativeService, Reply } from "./service";
import { createWindowProjects } from "./window-projects";

let directory: string;
let root: string;
let destination: string;
beforeEach(async () => {
  directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "window-projects-")),
  );
  root = path.join(directory, "project");
  destination = path.join(directory, "next");
  await Promise.all([fs.mkdir(root), fs.mkdir(destination)]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

async function setup() {
  const main = testWindow();
  const other = testWindow(2);
  const windows = new Map([
    ["main", main],
    ["other", other],
  ]);
  const reviewer = reviewContext(root);
  const id = `reviewer-${reviewer.project.id}`;
  const files = new FileAccess();
  await files.grant(directory);
  const ownership = new ProjectOwnership();
  const request = vi.fn<NativeService["request"]>(async (_, command) => {
    switch (command) {
      case "open_reviewer_project":
        return { result: reviewer.project };
      case "__register_reviewer_context":
        return { result: reviewer };
      case "__close_window":
      case "__release_reviewer_context":
        return { result: null };
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });
  const closeSnapshots = vi.fn(async (_id: string) => {});
  const send = vi.fn();
  const trashItem = vi.fn(async (_path: string) => {});
  const dialog = { showSaveDialog: vi.fn<Electron.Dialog["showSaveDialog"]>() };
  const projects = createWindowProjects({
    windows,
    request,
    files,
    projectOwnership: ownership,
    closeSnapshots,
    send,
    trashItem,
    dialog,
  });
  const run = (name: string, args = {}, win = main) =>
    projects.command(projects.captureSender(win), name, args);
  const open = (win = main, folder = root) =>
    run("desktop:reviewer:open", { path: folder }, win);
  function panel(owner = main, token = "child") {
    const child = testWindow(windows.size + 1);
    windows.set(`panel-${token}`, child);
    projects.attachPanel(owner, child, owner === main ? "main" : "other");
    return child;
  }
  return {
    main,
    other,
    windows,
    files,
    ownership,
    projects,
    request,
    closeSnapshots,
    send,
    trashItem,
    dialog,
    reviewer,
    id,
    run,
    open,
    panel,
  };
}

it("routes author and reviewer panels through their owner without changing a previously captured sender", async () => {
  const { projects, reviewer, main, other, id, open, panel, run } =
    await setup();
  const original = projects.captureSender(main);
  const authorPanel = panel(other, "author");
  expect(projects.windowId(authorPanel)).toBe("other");
  expect(projects.canOpenPanel(authorPanel)).toBe(false);
  expect(projects.currentContentsId(authorPanel.webContents, "fallback")).toBe(
    "other",
  );
  expect(
    projects.currentContentsId(testWindow(99).webContents, "fallback"),
  ).toBe("fallback");
  await open();
  const child = panel();
  expect(projects.canOpenPanel(main)).toBe(true);
  expect(projects.windowId(main)).toBe(id);
  expect(projects.windowId(child)).toBe(id);
  expect(projects.storageDirectory(id)).toBe(reviewer.projectDataDir);
  expect(original.senderId).toBe("main");
  expect(original.reviewer).toBeUndefined();
  expect(await run("desktop:project:context", {}, child)).toEqual({
    result: {
      role: "reviewer",
      projectRoot: root,
      agentProjectRoot: reviewer.agentProjectRoot,
    },
  });
  expect(
    await run("desktop:window:focusPanel", { token: "child" }, other),
  ).toEqual({ result: false });
  expect(await run("desktop:window:focusPanel", { token: "child" })).toEqual({
    result: true,
  });
  expect(child.focus).toHaveBeenCalledOnce();
  expect(await run("desktop:window:focusOwner", {}, child)).toEqual({
    result: true,
  });
  expect(main.focus).toHaveBeenCalledOnce();
  child.emit("closed");
  expect(projects.windowId(child)).toBe("panel-child");
});

it("joins simultaneous reviewer opens through a symlink and registers exactly one context", async () => {
  const { main, other, open, files, request, projects, id } = await setup();
  const alias = path.join(directory, "link");
  await fs.symlink(root, alias, "junction");
  // Resolve the two real paths in lockstep so neither request can finish first.
  vi.spyOn(files, "check").mockImplementation(async (file) => String(file));
  vi.spyOn(fs, "realpath").mockImplementation(async (file) =>
    realpathSync(file),
  );
  const results = await Promise.all([open(main), open(other, alias)]);
  expect(results).toEqual([{ result: id }, { result: id }]);
  expect(request.mock.calls).toEqual([
    ["main", "open_reviewer_project", { projectRoot: root }],
    [id, "__register_reviewer_context", { projectRoot: root }],
  ]);
  expect(main.focus).toHaveBeenCalledOnce();
  expect(projects.windowId(other)).toBe("other");
  expect(projects.isSwitching(main)).toBe(false);
});

it("focuses an existing reviewer and permits only the project picker to open one", async () => {
  const { main, other, open, request } = await setup();
  await open();
  await expect(open()).rejects.toThrow("project picker");
  main.isMinimized.mockReturnValue(true);
  await open(other);
  expect(main.restore).toHaveBeenCalledBefore(main.focus);
  expect(
    request.mock.calls.filter(
      ([, name]) => name === "__register_reviewer_context",
    ),
  ).toHaveLength(1);
});

it("blocks reviewer entry while the sender holds a lease", async () => {
  const { run, open, request } = await setup();
  await run("desktop:project:acquire", { path: root });
  await expect(open()).rejects.toThrow("Close the current project");
  expect(request).not.toHaveBeenCalled();
});

it("clears the switching guard after invalid reviewer identities and failed registration", async () => {
  const { main, open, projects, request, reviewer, id } = await setup();
  request.mockResolvedValueOnce({ result: { id: "../bad" } });
  await expect(open()).rejects.toThrow("Invalid reviewer project identity");
  expect(projects.isSwitching(main)).toBe(false);
  request
    .mockResolvedValueOnce({ result: reviewer.project })
    .mockResolvedValueOnce({ error: "registration failed" });
  await expect(open()).rejects.toThrow("registration failed");
  expect(projects.captureSender(main).reviewer).toBeUndefined();
  expect(projects.isSwitching(main)).toBe(false);
  await expect(open()).resolves.toEqual({ result: id });
});

it("releases a newly registered context if its window closes during registration", async () => {
  const { main, id, open, projects, request, reviewer, closeSnapshots } =
    await setup();
  const registering = deferred();
  const registered = deferred<Reply>();
  request
    .mockResolvedValueOnce({ result: reviewer.project })
    .mockImplementationOnce(() => {
      registering.resolve();
      return registered.promise;
    });
  const pending = open();
  await registering.promise;
  expect(projects.isSwitching(main)).toBe(true);
  await expect(open(main, destination)).rejects.toThrow("already opening");
  main.isDestroyed.mockReturnValue(true);
  registered.resolve({ result: reviewer });
  await expect(pending).rejects.toThrow("window has closed");
  expect(request.mock.calls.slice(-2)).toEqual([
    [id, "__close_window", {}],
    [id, "__release_reviewer_context", {}],
  ]);
  expect(closeSnapshots).toHaveBeenCalledWith(id);
  expect(projects.storageDirectory(id)).toBeUndefined();
  expect(projects.isSwitching(main)).toBe(false);
});

it("invalidates leases and destroys dependent panels immediately, then releases reviewer storage in order", async () => {
  const {
    main,
    other,
    id,
    projects,
    request,
    open,
    run,
    ownership,
    panel,
    closeSnapshots,
    send,
  } = await setup();
  await open();
  await run("desktop:project:acquire", { path: root });
  const generation = ownership.generation(id);
  const child = panel();
  const unrelated = panel(other, "other");
  const started = deferred();
  const closed = deferred<Reply>();
  request.mockImplementationOnce(() => {
    started.resolve();
    return closed.promise;
  });
  const leaving = run("desktop:reviewer:leave");
  expect(projects.isSwitching(main)).toBe(true);
  expect(child.destroy).toHaveBeenCalledOnce();
  expect(unrelated.destroy).not.toHaveBeenCalled();
  expect(ownership.generation(id)).toBeGreaterThan(generation);
  await started.promise;
  expect(request).toHaveBeenLastCalledWith(id, "__close_window", {});
  expect(closeSnapshots).not.toHaveBeenCalled();
  expect(ownership.hasWindowProjects(id)).toBe(true);
  closed.resolve({ result: null });
  await leaving;
  expect(closeSnapshots).toHaveBeenCalledExactlyOnceWith(id);
  expect(request).toHaveBeenLastCalledWith(
    id,
    "__release_reviewer_context",
    {},
  );
  expect(ownership.hasWindowProjects(id)).toBe(false);
  expect(projects.windowId(main)).toBe("main");
  expect(main.setTitle).toHaveBeenCalledWith(PRODUCT_NAME);
  expect(send).toHaveBeenCalledWith(main, "project-ownership-changed", null);
  expect(() => projects.captureSender(child)).toThrow("no longer available");
});

it("serializes window cleanup and waits for snapshots and lease release before reacquiring", async () => {
  const { projects, run, request, ownership, closeSnapshots } = await setup();
  await run("desktop:project:acquire", { path: root });
  const closing = deferred();
  const closed = deferred();
  closeSnapshots.mockImplementationOnce(() => {
    closing.resolve();
    return closed.promise;
  });
  const first = projects.cleanupWindowProjects("main");
  const second = projects.cleanupWindowProjects("main");
  const acquire = vi.spyOn(ownership, "acquire");
  const next = run("desktop:project:acquire", { path: root });
  await closing.promise;
  expect(request).toHaveBeenCalledOnce();
  expect(acquire).not.toHaveBeenCalled();
  expect(ownership.hasWindowProjects("main")).toBe(true);
  closed.resolve();
  await Promise.all([first, second, next]);
  expect(request.mock.calls).toEqual([
    ["main", "__close_window", {}],
    ["main", "__close_window", {}],
  ]);
  expect(closeSnapshots).toHaveBeenCalledTimes(2);
  expect(acquire).toHaveBeenCalledOnce();
  expect(ownership.hasWindowProjects("main")).toBe(true);
});

it.each([
  "service",
  "snapshots",
])("releases leases even after %s cleanup fails", async (failure) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { projects, request, ownership, closeSnapshots } = await setup();
  await ownership.acquire(root, "main");
  const error = new Error("cleanup failed");
  if (failure === "service") request.mockRejectedValueOnce(error);
  else closeSnapshots.mockRejectedValueOnce(error);
  await projects.cleanupWindowProjects("main");
  expect(log).toHaveBeenCalledWith("Window cleanup failed", error);
  expect(closeSnapshots).toHaveBeenCalledExactlyOnceWith("main");
  expect(ownership.hasWindowProjects("main")).toBe(false);
});

it("releases the new token if the requesting window closes during acquisition", async () => {
  const { main, ownership, run } = await setup();
  const acquire = ownership.acquire.bind(ownership);
  const release = vi.spyOn(ownership, "release");
  vi.spyOn(ownership, "acquire").mockImplementationOnce(async (...args) => {
    const token = await acquire(...args);
    main.isDestroyed.mockReturnValue(true);
    return token;
  });
  await expect(run("desktop:project:acquire", { path: root })).rejects.toThrow(
    "window has closed",
  );
  expect(release).toHaveBeenCalledWith(expect.any(String), "main");
  expect(ownership.hasWindowProjects("main")).toBe(false);
});

it("permits only one owner round switch, keeping panels until success", async () => {
  const { main, id, projects, request, open, run, panel, reviewer } =
    await setup();
  const args = { expectedReviewId: "round", action: { type: "create" } };
  const name = "desktop:reviewer:switch-round";
  await open();
  const child = panel();
  await expect(run(name, args, child)).rejects.toThrow(
    "Reviewer project window",
  );
  request.mockResolvedValueOnce({ error: "stale" });
  expect(await run(name, args)).toEqual({ error: "stale" });
  expect(projects.captureSender(main).reviewer).toBe(reviewer);
  expect(projects.canOpenPanel(main)).toBe(true);
  const gate = deferred<Reply>();
  request.mockReturnValueOnce(gate.promise);
  const changing = run(name, args);
  expect(projects.canOpenPanel(main)).toBe(false);
  expect(request).toHaveBeenLastCalledWith(id, "__switch_reviewer_round", args);
  await expect(run(name, args)).rejects.toThrow("already switching");
  expect(child.destroy).not.toHaveBeenCalled();
  const next = reviewContext(root, "next");
  gate.resolve({ result: next });
  expect(await changing).toEqual({ result: next.project });
  expect(projects.captureSender(main).reviewer).toBe(next);
  expect(child.destroy).toHaveBeenCalledOnce();
  expect(projects.canOpenPanel(main)).toBe(true);
});

it("refuses both filesystem root and home, including a symlink alias, before invoking Trash", async () => {
  const { files, run, trashItem } = await setup();
  const home = os.homedir();
  const filesystemRoot = path.parse(home).root;
  await files.grant(filesystemRoot);
  const alias = path.join(directory, "home-link");
  await fs.symlink(home, alias, "junction");
  for (const folder of [home, filesystemRoot, alias]) {
    await expect(
      run("desktop:project:trash", { path: folder }),
    ).rejects.toThrow("cannot be moved to Trash");
  }
  expect(trashItem).not.toHaveBeenCalled();
  await run("desktop:project:trash", { path: root });
  expect(trashItem).toHaveBeenCalledExactlyOnceWith(root);
});

it("rejects invalid, non-directory, open and reviewer relocation requests before touching project data", async () => {
  const { ownership, run, open, request } = await setup();
  const file = path.join(directory, "document.tex");
  await fs.writeFile(file, "");
  const move = (from: unknown, to: unknown) =>
    run("desktop:project:relocate", { from, to });
  for (const from of [null, "relative", `${root}\0`])
    await expect(move(from, destination)).rejects.toThrow(
      "absolute project folder",
    );
  await expect(move(root, "relative")).rejects.toThrow("absolute file path");
  await expect(move(root, file)).rejects.toThrow("not a directory");
  for (const folder of [root, destination]) {
    const token = await ownership.acquire(folder, "other");
    await expect(move(root, destination)).rejects.toThrow("in every window");
    ownership.release(token, "other");
  }
  expect(request).not.toHaveBeenCalled();
  await open();
  await expect(move(root, destination)).rejects.toThrow("project picker");
  expect(request).toHaveBeenCalledTimes(2);
});

it("relocates from a missing path, retaining role and strict force semantics", async () => {
  const { run, request } = await setup();
  const from = path.join(directory, "missing");
  request
    .mockResolvedValueOnce({ result: "mismatch" })
    .mockResolvedValueOnce({ error: "conflict" });
  const args = { from, to: destination, role: "reviewer" };
  await expect(
    run("desktop:project:relocate", { ...args, force: 1 }),
  ).resolves.toEqual({ result: { status: "mismatch" } });
  expect(request).toHaveBeenCalledWith("main", "__relocate_project", {
    ...args,
    force: false,
  });
  await expect(
    run("desktop:project:relocate", { ...args, force: true }),
  ).rejects.toThrow("conflict");
  expect(request).toHaveBeenLastCalledWith("main", "__relocate_project", {
    ...args,
    force: true,
  });
});

it("restores and focuses the matching role and ignores a destroyed or absent owner", async () => {
  const { main, other, open, run } = await setup();
  await open();
  await run("desktop:project:acquire", { path: root });
  main.isMinimized.mockReturnValue(true);
  const focus = (role: string) =>
    run("desktop:project:focus", { path: root, role }, other);
  expect(await focus("author")).toEqual({ result: false });
  expect(await focus("reviewer")).toEqual({ result: true });
  expect(main.restore).toHaveBeenCalledBefore(main.show);
  expect(main.show).toHaveBeenCalledBefore(main.focus);
  main.isDestroyed.mockReturnValue(true);
  expect(await focus("reviewer")).toEqual({ result: false });
  expect(main.focus).toHaveBeenCalledOnce();
});

it("shares reviewer cleanup when the window closes while leaving the project", async () => {
  const { main, open, projects, request, id, run, send, closeSnapshots } =
    await setup();
  await open();
  const leaving = run("desktop:reviewer:leave");
  main.isDestroyed.mockReturnValue(true);
  projects.closeWindow(main, "main");
  await leaving;
  expect(request.mock.calls.filter(([owner]) => owner === id)).toEqual([
    [id, "__register_reviewer_context", { projectRoot: root }],
    [id, "__close_window", {}],
    [id, "__release_reviewer_context", {}],
  ]);
  expect(request).toHaveBeenCalledWith("main", "__close_window", {});
  expect(closeSnapshots).toHaveBeenCalledTimes(2);
  expect(projects.storageDirectory(id)).toBeUndefined();
  expect(projects.isSwitching(main)).toBe(false);
  expect(main.setTitle).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("exports the requested round only after a save destination is chosen", async () => {
  const { open, run, request, main, id, dialog } = await setup();
  await open();
  const args = {
    kind: "trace",
    expectedReviewId: "round",
    roundId: "previous",
  };
  const filename = "Trace.md";
  const selected = path.join(destination, "chosen.md");
  const progress = { exported: true };
  request.mockResolvedValue({ result: [filename, "trace text", progress] });
  dialog.showSaveDialog
    .mockResolvedValueOnce({ canceled: true, filePath: "" })
    .mockResolvedValueOnce({ canceled: false, filePath: selected });
  expect(await run("desktop:reviewer:export", args)).toEqual({ result: false });
  expect(await fs.readdir(destination)).toEqual([]);
  expect(request).toHaveBeenLastCalledWith(id, "reviewer_rounds", {
    projectRoot: root,
    expectedReviewId: "round",
    action: { type: "export", id: "previous", trace: true },
  });
  expect(dialog.showSaveDialog).toHaveBeenCalledWith(main, {
    title: "Export Trace",
    defaultPath: path.join(root, filename),
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  expect(await run("desktop:reviewer:export", args)).toEqual({
    result: progress,
  });
  expect(await fs.readdir(destination)).toEqual(["chosen.md"]);
  expect(await fs.readFile(selected, "utf8")).toBe("trace text");
});

it("reports missing folders and separate owners for each role, including after release", async () => {
  const { run, open, other, id } = await setup();
  const missing = path.join(directory, "missing");
  const file = path.join(directory, "paper.tex");
  await fs.writeFile(file, "");
  expect(
    await run("desktop:project:missing", { paths: [root, missing, file] }),
  ).toEqual({ result: [missing, file] });
  await expect(
    run("desktop:project:missing", { paths: ["../relative"] }),
  ).rejects.toThrow("Project paths");
  await open();
  const reply = await run("desktop:project:acquire", { path: root });
  if (!reply || "error" in reply) throw new Error("Missing lease");
  const owners = () =>
    run("desktop:project:owners", { paths: [root, root] }, other);
  const key = `reviewer:${root}`;
  expect(await owners()).toEqual({ result: { [root]: null, [key]: id } });
  await run("desktop:project:release", { token: reply.result }, other);
  expect(await owners()).toEqual({ result: { [root]: null, [key]: id } });
  await run("desktop:project:release", { token: reply.result });
  expect(await owners()).toEqual({ result: { [root]: null, [key]: null } });
});
