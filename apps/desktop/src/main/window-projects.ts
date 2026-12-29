import type { BrowserWindow } from "electron";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PRODUCT_NAME } from "../branding";
import { projectKey, projectRole } from "../project-role";
import type { FileAccess } from "./file-access";
import type { ProjectOwnership } from "./project-ownership";
import type { NativeService, Reply } from "./service";

export interface ReviewerWindowContext {
  projectRoot: string;
  agentProjectRoot: string;
  projectDataDir: string;
  project: {
    id: string;
    role: "reviewer";
    review: {
      id: string;
      version: 1;
      reviewerProjectId: string;
    };
    reviewFiles: {
      revision: number;
      paths: string[];
    };
  };
  dataDir: string;
  cacheDir: string;
}

export interface WindowSender {
  win: BrowserWindow;
  senderId: string;
  reviewer?: ReviewerWindowContext;
}

interface ProjectDependencies {
  windows: ReadonlyMap<string, BrowserWindow>;
  request: NativeService["request"];
  files: Pick<FileAccess, "check">;
  projectOwnership: ProjectOwnership;
  closeSnapshots: (id: string) => Promise<void>;
  send: (win: BrowserWindow, event: string, payload: unknown) => void;
  trashItem: (file: string) => Promise<void>;
  dialog: Pick<Electron.Dialog, "showSaveDialog">;
}

export function createWindowProjects({
  windows,
  request,
  files,
  projectOwnership,
  closeSnapshots,
  send,
  trashItem,
  dialog,
}: ProjectDependencies) {
  const reviewerWindows = new Map<string, ReviewerWindowContext>();
  // Project role changes keep the native window and renderer intact. The host
  // selects a separate service/storage context for reviewer operations.
  const reviewerContexts = new Map<number, string>();
  const switchingWindows = new Set<number>();
  const openingReviewers = new Map<string, Promise<string>>();
  const closingReviewers = new Map<string, Promise<void>>();
  const switchingReviewerRounds = new Set<string>();

  // Dependent views share the owner's native project context, never another lease.
  const panelOwners = new Map<
    number,
    { windowId: string; reviewerId?: string }
  >();
  const projectCleanup = new Map<string, Promise<void>>();

  function destroyReviewerPanels(id: string) {
    for (const child of windows.values()) {
      if (panelOwners.get(child.id)?.reviewerId === id && !child.isDestroyed())
        child.destroy();
    }
  }

  function cleanupWindowProjects(id: string) {
    destroyReviewerPanels(id);
    projectOwnership.invalidate(id);
    const cleanup = (projectCleanup.get(id) ?? Promise.resolve())
      .then(async () => {
        try {
          await request(id, "__close_window", {});
        } finally {
          await closeSnapshots(id);
        }
      })
      .catch((error) => console.error("Window cleanup failed", error))
      .then(() => projectOwnership.releaseWindow(id));
    projectCleanup.set(id, cleanup);
    void cleanup.then(() => {
      if (projectCleanup.get(id) === cleanup) projectCleanup.delete(id);
    });
    return cleanup;
  }

  function windowId(win: BrowserWindow) {
    const panel = panelOwners.get(win.id);
    return (
      reviewerContexts.get(win.id) ??
      panel?.reviewerId ??
      panel?.windowId ??
      [...windows].find(([, candidate]) => candidate === win)?.[0] ??
      "main"
    );
  }

  function findWindow(id: string) {
    return [...windows.values()].find((win) => windowId(win) === id);
  }

  function currentContentsId(contents: Electron.WebContents, fallback: string) {
    const win = [...windows.values()].find(
      (win) => win.webContents === contents,
    );
    return win ? windowId(win) : fallback;
  }

  function releaseReviewer(id: string) {
    const pending = closingReviewers.get(id);
    if (pending) return pending;
    const closing = cleanupWindowProjects(id).then(async () => {
      const reply = await request(id, "__release_reviewer_context", {});
      if ("error" in reply) throw new Error(String(reply.error));
      reviewerWindows.delete(id);
    });
    closingReviewers.set(id, closing);
    void closing.then(
      () => {
        if (closingReviewers.get(id) === closing) closingReviewers.delete(id);
      },
      (error) => console.error("Reviewer cleanup failed", error),
    );
    return closing;
  }

  async function leaveReviewer(win: BrowserWindow) {
    const reviewerId = reviewerContexts.get(win.id);
    if (!reviewerId) throw new Error("This is not a reviewer workspace.");
    switchingWindows.add(win.id);
    try {
      await releaseReviewer(reviewerId);
      reviewerContexts.delete(win.id);
      if (!win.isDestroyed()) {
        win.setTitle(PRODUCT_NAME);
        send(win, "project-ownership-changed", null);
      }
    } finally {
      switchingWindows.delete(win.id);
    }
  }

  function captureSender(win: BrowserWindow): WindowSender {
    // An author request must retain its original storage context across awaits.
    const senderId = windowId(win);
    const reviewer = reviewerWindows.get(senderId);
    if (panelOwners.get(win.id)?.reviewerId && !reviewer)
      throw new Error("The owning review is no longer available.");
    return { win, senderId, reviewer };
  }

  function canOpenPanel(win: BrowserWindow) {
    const reviewerId = reviewerContexts.get(win.id);
    return (
      !panelOwners.has(win.id) &&
      !(reviewerId && switchingReviewerRounds.has(reviewerId))
    );
  }

  function attachPanel(
    owner: BrowserWindow,
    child: BrowserWindow,
    ownerId: string,
  ) {
    panelOwners.set(child.id, {
      windowId: ownerId,
      reviewerId: reviewerContexts.get(owner.id),
    });
    child.on("closed", () => panelOwners.delete(child.id));
  }

  function closeWindow(win: BrowserWindow, id: string) {
    cleanupWindowProjects(id);
    const reviewerId = reviewerContexts.get(win.id);
    reviewerContexts.delete(win.id);
    if (reviewerId) void releaseReviewer(reviewerId).catch(console.error);
  }

  async function registerReviewer(
    { win, senderId }: WindowSender,
    root: string,
  ) {
    const opened = await request(senderId, "open_reviewer_project", {
      projectRoot: root,
    });
    if ("error" in opened) throw new Error(String(opened.error));
    const project = opened.result as ReviewerWindowContext["project"];
    if (!/^[0-9a-f-]{36}$/i.test(project?.id ?? ""))
      throw new Error("Invalid reviewer project identity.");
    const id = `reviewer-${project.id}`;
    await closingReviewers.get(id);
    const existing = findWindow(id);
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return id;
    }
    // Welcome has no project lease. In-flight setup/status requests retain
    // their captured author identity while the project role changes.
    projectOwnership.invalidate(senderId);
    if (win.isDestroyed()) throw new Error("The window has closed.");
    const registered = await request(id, "__register_reviewer_context", {
      projectRoot: root,
    });
    if ("error" in registered) throw new Error(String(registered.error));
    const context = registered.result as ReviewerWindowContext;
    reviewerWindows.set(id, context);
    if (win.isDestroyed()) {
      await releaseReviewer(id);
      throw new Error("The window has closed.");
    }
    reviewerContexts.set(win.id, id);
    return id;
  }

  async function openReviewer(
    sender: WindowSender,
    folder: unknown,
  ): Promise<Reply> {
    const { win, senderId, reviewer } = sender;
    if (reviewer)
      throw new Error("Open reviewer projects from the project picker.");
    const root = await fs.realpath(await files.check(folder));
    const pending = openingReviewers.get(root);
    if (pending) {
      const id = await pending;
      findWindow(id)?.focus();
      return { result: id };
    }
    if (projectOwnership.hasWindowProjects(senderId))
      throw new Error(
        "Close the current project before opening a reviewer project.",
      );
    if (windowId(win) !== senderId || switchingWindows.has(win.id))
      throw new Error("A workspace is already opening in this window.");
    switchingWindows.add(win.id);
    const opening = registerReviewer(sender, root);
    openingReviewers.set(root, opening);
    try {
      return { result: await opening };
    } finally {
      switchingWindows.delete(win.id);
      if (openingReviewers.get(root) === opening) openingReviewers.delete(root);
    }
  }

  async function switchRound(
    { win, senderId, reviewer }: WindowSender,
    args: Record<string, unknown>,
  ): Promise<Reply> {
    if (!reviewer || reviewerContexts.get(win.id) !== senderId)
      throw new Error("Switch rounds from the Reviewer project window.");
    if (switchingReviewerRounds.has(senderId) || closingReviewers.has(senderId))
      throw new Error("The review round is already switching or closing.");
    switchingReviewerRounds.add(senderId);
    try {
      const reply = await request(senderId, "__switch_reviewer_round", {
        expectedReviewId: args.expectedReviewId,
        action: args.action,
      });
      if ("error" in reply) return reply;
      const next = reply.result as ReviewerWindowContext;
      reviewerWindows.set(senderId, next);
      destroyReviewerPanels(senderId);
      return { result: next.project };
    } finally {
      switchingReviewerRounds.delete(senderId);
    }
  }

  async function exportReview(
    { win, senderId, reviewer }: WindowSender,
    args: Record<string, unknown>,
  ): Promise<Reply> {
    if (!reviewer) throw new Error("This is not a reviewer workspace.");
    if (args.kind !== "review" && args.kind !== "trace")
      throw new Error("Choose Full Review or Trace to export.");
    const loaded = await request(senderId, "reviewer_rounds", {
      projectRoot: reviewer.projectRoot,
      expectedReviewId: args.expectedReviewId,
      action: {
        type: "export",
        id: args.roundId ?? args.expectedReviewId,
        trace: args.kind === "trace",
      },
    });
    if ("error" in loaded) return loaded;
    const [filename, markdown, progress] = loaded.result as [
      string,
      string,
      unknown,
    ];
    const selected = await dialog.showSaveDialog(win, {
      title: args.kind === "review" ? "Export Full Review" : "Export Trace",
      defaultPath: path.join(reviewer.projectRoot, filename),
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (selected.canceled || !selected.filePath) return { result: false };
    const parent = await fs.realpath(path.dirname(selected.filePath));
    const target = path.join(parent, path.basename(selected.filePath));
    const temporary = path.join(
      parent,
      `.${path.basename(target)}.${crypto.randomUUID()}.tmp`,
    );
    try {
      await fs.writeFile(temporary, markdown, { flag: "wx" });
      await fs.rename(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true });
    }
    return { result: progress ?? true };
  }

  async function acquireProject(
    { win, senderId: id, reviewer }: WindowSender,
    folder: unknown,
  ): Promise<Reply> {
    await projectCleanup.get(id);
    const generation = projectOwnership.generation(id);
    const projectPath = await files.check(folder);
    if (win.isDestroyed()) throw new Error("The requesting window has closed.");
    const token = await projectOwnership.acquire(
      projectPath,
      id,
      generation,
      reviewer ? "reviewer" : "author",
    );
    if (win.isDestroyed()) {
      projectOwnership.release(token, id);
      throw new Error("The requesting window has closed.");
    }
    return { result: token };
  }

  async function relocateProject(
    { senderId, reviewer }: WindowSender,
    args: Record<string, unknown>,
  ): Promise<Reply> {
    // Stored data follows the project's storage ID to its new folder.
    if (reviewer)
      throw new Error("Change a project's folder from the project picker.");
    const from = args.from;
    if (
      typeof from !== "string" ||
      !path.isAbsolute(from) ||
      from.includes("\0")
    )
      throw new Error("An absolute project folder is required.");
    const to = await fs.realpath(await files.check(args.to));
    if (!(await fs.stat(to)).isDirectory())
      throw new Error("The new project folder is not a directory.");
    // The old folder may be gone, so it is compared as written too.
    const previous = await fs.realpath(from).catch(() => path.resolve(from));
    if (projectOwnership.hasOpenPaths([from, previous, to]))
      throw new Error(
        "Close this project in every window before changing its folder.",
      );
    // Unless forced, a folder with none of the project's files is reported
    // back as a mismatch and nothing is changed.
    const moved = await request(senderId, "__relocate_project", {
      from: previous,
      to,
      role: projectRole(args.role),
      force: args.force === true,
    });
    if ("error" in moved) throw new Error(String(moved.error));
    return { result: { status: String(moved.result) } };
  }

  async function trashProject(folder: unknown): Promise<Reply> {
    const projectPath = await files.check(folder);
    const canonical = await fs.realpath(projectPath);
    if (
      canonical === path.parse(canonical).root ||
      canonical === (await fs.realpath(os.homedir()))
    )
      throw new Error(
        "The home folder and filesystem root cannot be moved to Trash.",
      );
    await projectOwnership.trash(projectPath, trashItem);
    return { result: null };
  }

  async function missingProjects(paths: unknown): Promise<Reply> {
    // Welcome marks projects whose folder is gone. Only existence is
    // checked, so this needs no file access grant.
    if (
      !Array.isArray(paths) ||
      paths.length > 1000 ||
      !paths.every(
        (p: unknown) =>
          typeof p === "string" && path.isAbsolute(p) && !p.includes("\0"),
      )
    )
      throw new Error("Project paths are required.");
    const missing = await Promise.all(
      paths.map(async (folder: string) =>
        (await fs
          .stat(folder)
          .then((info) => info.isDirectory())
          .catch(() => false))
          ? null
          : folder,
      ),
    );
    return { result: missing.filter((folder) => folder !== null) };
  }

  async function projectOwners(args: Record<string, unknown>): Promise<Reply> {
    if (
      !Array.isArray(args.paths) ||
      args.paths.length > 1000 ||
      !args.paths.every((p: unknown) => typeof p === "string")
    )
      throw new Error("Project paths are required.");
    if (
      args.projects !== undefined &&
      (!Array.isArray(args.projects) ||
        args.projects.length > 1000 ||
        !args.projects.every(
          (entry) => entry && typeof entry.path === "string",
        ))
    )
      throw new Error("Project identities are required.");
    for (const { role } of args.projects ?? []) projectRole(role);
    const paths = args.projects
      ? args.projects.map((entry: { path: string }) => entry.path)
      : args.paths;
    const owners = await Promise.all(
      Array.from(new Set<string>(paths), async (path) => {
        const checked = await files.check(path).catch(() => null);
        return Promise.all(
          (["author", "reviewer"] as const).map(async (role) => [
            projectKey(path, role),
            checked ? await projectOwnership.owner(checked, role) : null,
          ]),
        );
      }),
    );
    return { result: Object.fromEntries(owners.flat()) };
  }

  function focusWindow(target?: BrowserWindow) {
    if (!target || target.isDestroyed()) return { result: false };
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
    return { result: true };
  }

  async function command(
    sender: WindowSender,
    name: string,
    args: Record<string, unknown>,
  ): Promise<Reply | undefined> {
    const { win, senderId, reviewer } = sender;
    switch (name) {
      case "desktop:project:context":
        return {
          result: reviewer
            ? {
                role: "reviewer",
                projectRoot: reviewer.projectRoot,
                agentProjectRoot: reviewer.agentProjectRoot,
              }
            : { role: "author" },
        };
      case "desktop:reviewer:context": {
        if (!reviewer) throw new Error("This is not a reviewer window.");
        const reply = await request(senderId, "open_reviewer_project", {
          projectRoot: reviewer.projectRoot,
        });
        if ("error" in reply) return reply;
        return {
          result: {
            projectRoot: reviewer.projectRoot,
            agentProjectRoot: reviewer.agentProjectRoot,
            project: reply.result,
          },
        };
      }
      case "desktop:reviewer:open":
        return openReviewer(sender, args.path);
      case "desktop:reviewer:leave":
        await leaveReviewer(win);
        return { result: null };
      case "desktop:reviewer:switch-round":
        return switchRound(sender, args);
      case "desktop:reviewer:export":
        return exportReview(sender, args);
      case "desktop:project:acquire":
        return acquireProject(sender, args.path);
      case "desktop:project:relocate":
        return relocateProject(sender, args);
      case "desktop:project:trash":
        return trashProject(args.path);
      case "desktop:project:release":
        projectOwnership.release(String(args.token), senderId);
        return { result: null };
      case "desktop:project:missing":
        return missingProjects(args.paths);
      case "desktop:project:owners":
        return projectOwners(args);
      case "desktop:project:focus": {
        const owner = await projectOwnership.owner(
          await files.check(args.path),
          projectRole(args.role),
        );
        const target = owner ? findWindow(owner) : undefined;
        return focusWindow(target);
      }
      case "desktop:window:focusOwner": {
        const owner = panelOwners.get(win.id)?.windowId;
        const target = owner ? windows.get(owner) : undefined;
        return focusWindow(target);
      }
      case "desktop:window:focusPanel": {
        const target = windows.get(`panel-${String(args.token)}`);
        if (
          !target ||
          target.isDestroyed() ||
          panelOwners.has(win.id) ||
          windows.get(panelOwners.get(target.id)?.windowId ?? "") !== win ||
          windowId(target) !== windowId(win)
        )
          return { result: false };
        return focusWindow(target);
      }
    }
  }

  return {
    windowId,
    currentContentsId,
    captureSender,
    canOpenPanel,
    attachPanel,
    isSwitching: (win: BrowserWindow) => switchingWindows.has(win.id),
    storageDirectory: (id: string) => reviewerWindows.get(id)?.projectDataDir,
    command,
    cleanupWindowProjects,
    closeWindow,
  };
}
