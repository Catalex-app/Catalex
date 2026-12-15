import type { ProjectRole } from "../project-role";
import { PromptLibraryFiles } from "./prompt-library";
import type { PromptMode, PromptCatalogChange } from "../prompt-library";
import { Worker } from "node:worker_threads";
import { isApplicationMenuState } from "../application-menu";
import { installApplicationMenu } from "./application-menu";
import {
  PRODUCT_NAME,
  APP_NAMESPACE,
  APP_ID,
  PROFILE_DIRECTORY,
  APP_PROTOCOL,
  ASSET_PROTOCOL,
} from "../branding";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
} from "electron";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FileAccess, filesystemCommand, isWithin } from "./file-access";
import { NativeService, type Reply } from "./service";
import { detectEditors, openInEditor } from "./editors";
import { ManagedStorage, CACHE_CLEANUP_INTERVAL_MS } from "./managed-storage";
import { ProjectOwnership } from "./project-ownership";
import { storeChatAttachment } from "./chat-attachments";
import {
  cancelSavedFork,
  forkSavedChat,
  prepareSavedChatTurn,
  syncSavedChat,
  appendChatReviewDecision,
  includeChatReviewDecisions,
  loadChatCheckpoint,
  loadChatMessages,
  saveChatCheckpoint,
} from "./chat-checkpoints";
import { WorkspaceStateStorage } from "./workspace-state-storage";
import { PdfSnapshots } from "./pdf-snapshots";
import { RENDERER_CSP } from "./security";
import {
  signedMacBuild,
  downloadMacUpdate,
  installAndRestart,
} from "./mac-update";
import { skippedVersions } from "../update-types";
import { ReleaseUpdates } from "./release-updates";
import { UpdateService } from "./update-service";
import { projectKey, projectRole } from "../project-role";
import { GlobalAgentPreferences } from "./agent-preferences";

interface ReviewerWindowContext {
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
const reviewerWindows = new Map<string, ReviewerWindowContext>();
// Project role changes keep the native window and renderer intact. The host
// selects a separate service/storage context for reviewer operations.
const reviewerContexts = new Map<number, { id: string }>();
const switchingWindows = new Set<number>();
const openingReviewers = new Map<string, Promise<string>>();
const closingReviewers = new Map<string, Promise<void>>();
const switchingReviewerRounds = new Set<string>();

const exec = promisify(execFile);
let attemptedLaunchNotes = false;
const releaseUpdates = new ReleaseUpdates(
  app.getVersion(),
  process.platform,
  process.arch,
  (url, init) => net.fetch(url, init),
  undefined,
  signedMacBuild(),
);
function environmentDirectory(value: string | undefined, fallback: string) {
  return value && path.isAbsolute(value) ? value : fallback;
}
const desktopRoot = path.resolve(__dirname, "../..");
const rendererRoot = path.join(desktopRoot, "dist", "renderer");
const developmentUrl = process.env.CATALEX_DEV_URL;
if (
  developmentUrl &&
  !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(developmentUrl)
) {
  throw new Error("The development URL must use a loopback address.");
}
const isolatedProfile = process.env.CATALEX_USER_DATA_DIR;
// Catalex starts with fresh storage; leave previous TexBuddy folders untouched.
if (isolatedProfile) app.setPath("userData", path.resolve(isolatedProfile));
else
  app.setPath("userData", path.join(app.getPath("appData"), PROFILE_DIRECTORY));
const defaultWorkspaceState = new WorkspaceStateStorage(
  path.join(app.getPath("userData"), "workspace-state"),
);
app.setName(PRODUCT_NAME);
// Chromium storage must have one process owner, including dev/installed launches.
// Acquire the lock after selecting userData so isolated profiles remain independent.
const ownsProfile = app.requestSingleInstanceLock();
if (!ownsProfile) app.quit();

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: ASSET_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

const pdfSnapshots = new PdfSnapshots(
  path.join(app.getPath("userData"), "pdf-snapshots"),
);
const windows = new Map<string, BrowserWindow>();
// Child windows start with the owner's native surface before the renderer paints.
const windowBackgrounds = new WeakMap<
  BrowserWindow,
  { color: string; vibrancy: boolean }
>();
let applicationMenu: ReturnType<typeof installApplicationMenu> | undefined;
// Dependent views share the owner's native project context, never another lease.
const panelOwners = new Map<
  number,
  { windowId: string; reviewerId?: string }
>();
const projectOwnership = new ProjectOwnership(() => {
  for (const win of windows.values())
    send(win, "project-ownership-changed", null);
});
const projectCleanup = new Map<string, Promise<void>>();
function cleanupWindowProjects(id: string) {
  for (const child of windows.values()) {
    if (panelOwners.get(child.id)?.reviewerId === id && !child.isDestroyed())
      child.destroy();
  }
  projectOwnership.invalidate(id);
  const cleanup = (projectCleanup.get(id) ?? Promise.resolve())
    .then(async () => {
      await service.request(id, "__close_window", {});
      await pdfSnapshots.closeWindow(id);
    })
    .catch((error) => console.error("Window cleanup failed", error))
    .then(() => projectOwnership.releaseWindow(id));
  projectCleanup.set(id, cleanup);
  void cleanup.then(() => {
    if (projectCleanup.get(id) === cleanup) projectCleanup.delete(id);
  });
}
const chatCheckpointWrites = new Map<string, Promise<unknown>>();
const chatSearchRequests = new Map<string, AbortController>();

function searchChatCheckpoint(
  directory: string,
  tabId: string,
  query: unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  // Regex and Markdown parsing run off the Electron event loop.
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "chat-search-worker.cjs"), {
      workerData: { directory, tabId, query },
    });
    const stop = () => {
      void worker.terminate();
    };
    const timeout = setTimeout(stop, 10_000);
    signal.addEventListener("abort", stop, { once: true });
    worker.once("message", (result) => {
      if ("error" in result) reject(new Error(result.error));
      else resolve(result);
    });
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      reject(new Error("Chat search stopped."));
    });
  });
}
const closeHandlers = new Set<number>();
const approvedClose = new Set<number>();
const files = new FileAccess();
let service: NativeService;
let managedStorage: ManagedStorage;
let quitting = false;
let terminationRequested = false;

function send(win: BrowserWindow, event: string, payload?: unknown) {
  if (!win.isDestroyed() && !activeContents(win).isDestroyed())
    activeContents(win).send("desktop:event", { event, payload });
}

function activeContents(win: BrowserWindow) {
  return win.webContents;
}

let lastSettingsSource: Electron.WebContents | undefined;
const readCanonicalSettings = async () => {
  const canonical = [
    lastSettingsSource,
    ...[...windows.values()].map((win) => win.webContents),
  ].find((contents) => {
    if (
      !contents ||
      contents.isDestroyed() ||
      contents.session !== session.defaultSession ||
      contents.isLoadingMainFrame()
    )
      return false;
    try {
      const url = new URL(contents.getURL());
      return developmentUrl
        ? url.origin === new URL(developmentUrl).origin
        : url.protocol === `${APP_PROTOCOL}:` && url.host === "app";
    } catch {
      return false;
    }
  });
  if (!canonical)
    throw new Error(
      "Application settings are not ready. Reopen the reviewer workspace.",
    );
  // The key and script are host-owned. No renderer can request arbitrary
  // default-session storage, and only the typed projection leaves the host.
  return canonical.executeJavaScript(
    'localStorage.getItem("catalex-settings")',
  ) as Promise<string | null>;
};
const promptLibraries = new PromptLibraryFiles(
  path.join(app.getPath("userData"), "prompts"),
  async () => {
    const raw = await readCanonicalSettings();
    return raw ? JSON.parse(raw)?.state?.promptLibrary : undefined;
  },
  (snapshot) => {
    for (const win of windows.values())
      send(win, "desktop:prompts:changed", snapshot);
  },
);
const agentPreferences = new GlobalAgentPreferences(
  readCanonicalSettings,
  (snapshot) => {
    for (const win of windows.values())
      send(win, "desktop:agent-preferences:changed", snapshot);
  },
);

const updateService = new UpdateService(
  () => releaseUpdates.check(true),
  (state) => {
    applicationMenu?.setUpdateChecking(state.checking);
    for (const win of windows.values())
      send(win, "desktop:updater:changed", state);
  },
  undefined,
  downloadMacUpdate,
);

async function refreshUpdateSettings() {
  try {
    const raw = await readCanonicalSettings();
    const settings = raw && JSON.parse(raw)?.state;
    updateService.configure(
      settings?.autoDownloadUpdates === true,
      skippedVersions(settings),
    );
    return true;
  } catch {
    // Keep the last known skip list if a window is still loading.
    return false;
  }
}

function trustedSender(
  event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
) {
  const win = [...windows.values()].find(
    (candidate) => activeContents(candidate) === event.sender,
  );
  if (
    !win ||
    switchingWindows.has(win.id) ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new Error("Untrusted desktop request.");
  }
  const url = new URL(event.senderFrame.url);
  const valid = developmentUrl
    ? url.origin === new URL(developmentUrl).origin
    : url.protocol === `${APP_PROTOCOL}:` && url.host === "app";
  if (!valid) throw new Error("Untrusted desktop origin.");
  return win;
}

function windowId(win: BrowserWindow) {
  return (
    reviewerContexts.get(win.id)?.id ??
    panelOwners.get(win.id)?.reviewerId ??
    panelOwners.get(win.id)?.windowId ??
    [...windows].find(([, candidate]) => candidate === win)?.[0] ??
    "main"
  );
}

function findWindow(id: string) {
  return [...windows.values()].find((win) => windowId(win) === id);
}

function currentContentsId(contents: Electron.WebContents, fallback: string) {
  const win = [...windows.values()].find((win) => win.webContents === contents);
  return win ? windowId(win) : fallback;
}

function configureContents(contents: Electron.WebContents, id: string) {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("render-process-gone", (_event, details) => {
    console.error(`Renderer ${id} stopped: ${details.reason}`);
    closeHandlers.delete(contents.id);
    cleanupWindowProjects(currentContentsId(contents, id));
  });
  contents.on(
    "did-start-navigation",
    (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace && contents.getURL()) {
        closeHandlers.delete(contents.id);
        cleanupWindowProjects(currentContentsId(contents, id));
      }
    },
  );
  contents.on("destroyed", () => closeHandlers.delete(contents.id));
}

function releaseReviewer(id: string) {
  const pending = closingReviewers.get(id);
  if (pending) return pending;
  cleanupWindowProjects(id);
  const closing = (projectCleanup.get(id) ?? Promise.resolve()).then(
    async () => {
      const reply = await service.request(id, "__release_reviewer_context", {});
      if ("error" in reply) throw new Error(String(reply.error));
      reviewerWindows.delete(id);
    },
  );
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
  const reviewer = reviewerContexts.get(win.id);
  if (!reviewer) throw new Error("This is not a reviewer workspace.");
  switchingWindows.add(win.id);
  try {
    await releaseReviewer(reviewer.id);
    reviewerContexts.delete(win.id);
    if (!win.isDestroyed()) {
      win.setTitle(PRODUCT_NAME);
      send(win, "project-ownership-changed", null);
    }
  } finally {
    switchingWindows.delete(win.id);
  }
}

function configureWindowOpening(win: BrowserWindow, ownerId: string) {
  const panelToken = (value: string) => {
    const url = new URL(value);
    const origin = new URL(developmentUrl ?? `${APP_PROTOCOL}://app`);
    const token = url.searchParams.get("panel-window");
    const reviewerId = reviewerContexts.get(win.id)?.id;
    return !panelOwners.has(win.id) &&
      !(reviewerId && switchingReviewerRounds.has(reviewerId)) &&
      url.origin === origin.origin &&
      url.protocol === origin.protocol &&
      url.host === origin.host &&
      url.pathname === "/" &&
      !url.hash &&
      [...url.searchParams.keys()].length === 1 &&
      token &&
      /^[a-f0-9-]{36}$/.test(token)
      ? token
      : null;
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    const token = panelToken(url);
    if (token) {
      const background = windowBackgrounds.get(win);
      return {
        action: "allow",
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          title: PRODUCT_NAME,
          width: 960,
          height: 720,
          minWidth: 480,
          minHeight: 360,
          show: false,
          backgroundColor: background?.vibrancy
            ? "#00000000"
            : (background?.color ?? win.getBackgroundColor()),
          ...(process.platform === "darwin"
            ? {
                titleBarStyle: "hidden" as const,
                trafficLightPosition: { x: 14, y: 13 },
                ...(background?.vibrancy
                  ? { vibrancy: "under-window" as const }
                  : {}),
              }
            : {}),
          webPreferences: {
            preload: path.join(__dirname, "../preload/index.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
            additionalArguments: [`--catalex-window=panel-${token}`],
          },
        },
      };
    }
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-create-window", (child, details) => {
    const token = panelToken(details.url);
    if (!token) {
      child.destroy();
      return;
    }
    const id = `panel-${token}`;
    const childContentsId = child.webContents.id;
    windows.set(id, child);
    panelOwners.set(child.id, {
      windowId: ownerId,
      reviewerId: reviewerContexts.get(win.id)?.id,
    });
    configureWindowOpening(child, ownerId);
    child.webContents.on("will-navigate", (event, url) => {
      if (url !== details.url) event.preventDefault();
    });
    child.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    child.on("focus", () => send(child, "window-focus-restored"));
    child.on("resize", () => send(child, "desktop:window:resized"));
    child.on("close", (event) => {
      if (
        !quitting &&
        closeHandlers.has(childContentsId) &&
        !approvedClose.has(child.id)
      ) {
        event.preventDefault();
        send(child, "desktop:window:close-requested");
      }
    });
    child.on("closed", () => {
      windows.delete(id);
      applicationMenu?.remove(child);
      panelOwners.delete(child.id);
      closeHandlers.delete(childContentsId);
      approvedClose.delete(child.id);
    });
    child.once("ready-to-show", () => presentWindow(child));
  });
}

// Automated runs set this so the app's windows do not cover the window the
// person is working in: they open on a secondary display when there is one,
// and without becoming the active application.
const backgroundTestWindows =
  process.env.CATALEX_TEST_BACKGROUND_WINDOWS === "1";

function presentWindow(win: BrowserWindow, maximize = false) {
  if (!backgroundTestWindows) {
    if (maximize) win.maximize();
    win.show();
    return;
  }
  const primary = screen.getPrimaryDisplay().id;
  const area = screen
    .getAllDisplays()
    .find((display) => display.id !== primary)?.workArea;
  if (area && maximize) win.setBounds(area);
  else if (area) {
    const [width, height] = win.getSize();
    win.setPosition(
      area.x + Math.max(0, Math.round((area.width - width) / 2)),
      area.y + Math.max(0, Math.round((area.height - height) / 2)),
    );
  } else if (maximize) win.maximize();
  win.showInactive();
}

async function openExternal(value: unknown) {
  if (typeof value !== "string") throw new Error("A URL or path is required.");
  if (/^(https?:|mailto:)/i.test(value)) return shell.openExternal(value);
  const file = value.startsWith("file:") ? fileURLToPath(value) : value;
  const error = await shell.openPath(await files.check(file));
  if (error) throw new Error(error);
}

async function createWindow(id: string, query = "") {
  const current = windows.get(id);
  if (current && !current.isDestroyed()) {
    current.show();
    current.focus();
    return current;
  }
  const settings = id === "settings";
  const debug = id === "debug";
  const main = windows.get("main");
  const supportsVibrancy = process.platform === "darwin" && !settings && !debug;
  const win = new BrowserWindow({
    title: settings ? "" : debug ? `${PRODUCT_NAME} — Debug` : PRODUCT_NAME,
    width: settings ? 720 : debug ? 560 : 1400,
    height: settings ? 520 : debug ? 700 : 900,
    minWidth: settings ? 720 : debug ? 400 : 800,
    minHeight: settings ? 420 : debug ? 400 : 700,
    ...(settings ? { maxWidth: 720, maxHeight: 900 } : {}),
    show: false,
    backgroundColor:
      settings && main
        ? (windowBackgrounds.get(main)?.color ?? main.getBackgroundColor())
        : supportsVibrancy
          ? "#ffffff"
          : undefined,
    ...(supportsVibrancy ? { vibrancy: "under-window" as const } : {}),
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          // Center the 14-point native buttons in the renderer's 40px toolbar.
          trafficLightPosition: { x: 14, y: 13 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      additionalArguments: [`--catalex-window=${id}`],
    },
  });
  windows.set(id, win);
  const authorContents = win.webContents;
  configureContents(authorContents, id);
  configureWindowOpening(win, id);
  win.on("focus", () => send(win, "window-focus-restored"));
  win.on("resize", () => {
    send(win, "desktop:window:resized");
  });
  win.on("close", (event) => {
    if (
      !quitting &&
      closeHandlers.has(activeContents(win).id) &&
      !approvedClose.has(win.id)
    ) {
      event.preventDefault();
      send(win, "desktop:window:close-requested");
    }
  });
  win.on("closed", () => {
    windows.delete(id);
    applicationMenu?.remove(win);
    closeHandlers.delete(authorContents.id);
    approvedClose.delete(win.id);
    cleanupWindowProjects(id);
    const reviewer = reviewerContexts.get(win.id);
    reviewerContexts.delete(win.id);
    if (reviewer) void releaseReviewer(reviewer.id).catch(console.error);
  });
  win.once("ready-to-show", () => presentWindow(win, !settings && !debug));
  await win.loadURL(`${developmentUrl ?? `${APP_PROTOCOL}://app`}/${query}`);
  return win;
}

async function clipboardFiles() {
  if (process.platform === "darwin") {
    const script =
      'set paths to ""\ntry\nrepeat with f in (the clipboard as list)\ntry\nset paths to paths & POSIX path of (f as alias) & linefeed\nend try\nend repeat\nend try\nreturn paths';
    const { stdout } = await exec("osascript", ["-e", script]);
    return stdout.trim().split("\n").filter(Boolean);
  }
  if (process.platform === "win32") {
    const { stdout } = await exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }",
      ],
      { windowsHide: true },
    );
    return stdout.trim().split(/\r?\n/).filter(Boolean);
  }
  const items = await clipboard.read();
  const item = items.find((entry) => entry.types.includes("text/uri-list"));
  if (!item) return [];
  const data = await item.getType("text/uri-list");
  if (!(data instanceof Blob)) return [];
  const uris = await data.text();
  return uris
    .split(/\r?\n/)
    .filter((line) => line.startsWith("file:"))
    .map((uri) => fileURLToPath(uri));
}

const reviewerGitCommands = new Set([
  "git_conflict_file_content",
  "git_credential_respond",
  "git_head_file_content",
  "git_ignored_paths",
  "git_panel_abort_operation",
  "git_panel_branches",
  "git_panel_changed_files",
  "git_panel_checkout_branch",
  "git_panel_commit_selected",
  "git_panel_conflict_file_bytes",
  "git_panel_conflicts",
  "git_panel_continue_rebase",
  "git_panel_force_push",
  "git_panel_graph",
  "git_panel_history",
  "git_panel_pull",
  "git_panel_pull_flow",
  "git_panel_pull_status",
  "git_panel_push",
  "git_panel_push_recovery_preview",
  "git_panel_rebase_onto",
  "git_panel_reopen_conflict",
  "git_panel_reset_selected",
  "git_panel_resolve_conflict",
  "git_panel_resolve_conflict_side",
  "git_panel_stash_apply",
  "git_panel_stash_drop",
  "git_panel_stash_files",
  "git_panel_stash_list",
  "git_panel_stash_pop",
  "git_panel_status",
  "git_project_complete_setup",
  "git_project_connect_remote",
  "git_project_delete_remote",
  "git_project_remote_configuration",
  "git_project_save_remote",
  "git_remote_inspect",
  "git_worktree_file_line_stats",
]);

function chatProjectRoot(root: unknown, reviewer?: ReviewerWindowContext) {
  if (!reviewer) return files.check(root);
  if (root !== reviewer.agentProjectRoot)
    throw new Error("The active review round has changed.");
  return reviewer.agentProjectRoot;
}

function reviewerDraftWriteRoot(
  reviewer: ReviewerWindowContext,
  destination: unknown,
) {
  if (typeof destination !== "string" || !path.isAbsolute(destination))
    return undefined;
  const drafts = path.join(
    path.dirname(reviewer.agentProjectRoot),
    "agent-workspaces",
  );
  const [session, candidate, file] = path
    .relative(drafts, destination)
    .split(path.sep);
  if (
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(session) &&
    candidate === "candidate" &&
    file
  )
    return path.join(drafts, session, candidate);
  return undefined;
}

async function hostCommand(
  win: BrowserWindow,
  command: string,
  args: Record<string, any>,
): Promise<Reply> {
  // Capture the sender's logical identity before any await. Entering a reviewer
  // view must not reroute an already-running author request into review storage.
  const senderId = windowId(win);
  const contents = activeContents(win);
  const reviewer = reviewerWindows.get(senderId);
  if (panelOwners.get(win.id)?.reviewerId && !reviewer)
    throw new Error("The owning review is no longer available.");
  // Application draft queues remain in the same store across project roles.
  // Review workflow drafts and comments use their own service-owned review files.
  const workspaceState = defaultWorkspaceState;
  if (
    reviewer &&
    (command.startsWith("desktop:storage:") ||
      command.startsWith("history_") ||
      command === "desktop:project:trash")
  )
    throw new Error("This action is unavailable in reviewer mode.");
  if (
    reviewer &&
    ((command.startsWith("git_") && !reviewerGitCommands.has(command)) ||
      command === "export_markdown_pdf_native")
  )
    throw new Error("Source editing is unavailable in reviewer mode.");
  if (command.startsWith("desktop:fs:")) {
    const action = command.slice(11);
    const read = [
      "readTextFile",
      "readFile",
      "readDir",
      "exists",
      "stat",
    ].includes(action);
    if (
      reviewer &&
      !read &&
      !["writeTextFile", "mkdir", "copyFile"].includes(action)
    )
      throw new Error("This file operation is unavailable in Reviewer mode.");
    const draftRoot =
      reviewer && action === "writeTextFile"
        ? reviewerDraftWriteRoot(reviewer, args.path)
        : undefined;
    const access = draftRoot ? new FileAccess() : files;
    if (draftRoot) await access.grant(draftRoot);
    return {
      result: await filesystemCommand(
        access,
        action,
        args,
        read ? undefined : (draftRoot ?? reviewer?.projectRoot),
      ),
    };
  }
  switch (command) {
    case "desktop:menu:update": {
      const state = args.state;
      if (!isApplicationMenuState(state))
        throw new Error("Invalid menu state.");
      applicationMenu?.update(win, state);
      win.webContents.setIgnoreMenuShortcuts(
        state.recordingShortcut || !!state.contextMenuOpen,
      );
      return { result: null };
    }
    case "desktop:prompts:read":
      return { result: await promptLibraries.request(args.mode as PromptMode) };
    case "desktop:prompts:update":
      if (!args.change || typeof args.change !== "object")
        throw new Error("Invalid prompt change.");
      return {
        result: await promptLibraries.request(
          args.mode as PromptMode,
          args.change as PromptCatalogChange,
        ),
      };
    case "desktop:agent-preferences:read":
      return { result: await agentPreferences.read() };
    case "desktop:agent-preferences:changed":
      // Read the writer's synchronous storage view before another renderer's
      // asynchronous Chromium storage notification has necessarily arrived.
      lastSettingsSource = contents;
      await agentPreferences.read();
      return { result: null };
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
      const reply = await service.request(senderId, "open_reviewer_project", {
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
    case "desktop:reviewer:open": {
      if (reviewer)
        throw new Error("Open reviewer projects from the project picker.");
      const root = await fs.realpath(await files.check(args.path));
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
      const opening = (async () => {
        const opened = await service.request(
          senderId,
          "open_reviewer_project",
          { projectRoot: root },
        );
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
        const registered = await service.request(
          id,
          "__register_reviewer_context",
          { projectRoot: root },
        );
        if ("error" in registered) throw new Error(String(registered.error));
        const context = registered.result as ReviewerWindowContext;
        reviewerWindows.set(id, context);
        if (win.isDestroyed()) {
          await releaseReviewer(id);
          throw new Error("The window has closed.");
        }
        reviewerContexts.set(win.id, { id });
        return id;
      })();
      openingReviewers.set(root, opening);
      try {
        return { result: await opening };
      } finally {
        switchingWindows.delete(win.id);
        if (openingReviewers.get(root) === opening)
          openingReviewers.delete(root);
      }
    }
    case "desktop:reviewer:leave":
      await leaveReviewer(win);
      return { result: null };
    case "desktop:reviewer:switch-round": {
      if (!reviewer || reviewerContexts.get(win.id)?.id !== senderId)
        throw new Error("Switch rounds from the Reviewer project window.");
      if (
        switchingReviewerRounds.has(senderId) ||
        closingReviewers.has(senderId)
      )
        throw new Error("The review round is already switching or closing.");
      switchingReviewerRounds.add(senderId);
      try {
        const reply = await service.request(
          senderId,
          "__switch_reviewer_round",
          {
            expectedReviewId: args.expectedReviewId,
            action: args.action,
          },
        );
        if ("error" in reply) return reply;
        const next = reply.result as ReviewerWindowContext;
        reviewerWindows.set(senderId, next);
        for (const child of windows.values()) {
          if (
            panelOwners.get(child.id)?.reviewerId === senderId &&
            !child.isDestroyed()
          )
            child.destroy();
        }
        return { result: next.project };
      } finally {
        switchingReviewerRounds.delete(senderId);
      }
    }
    case "desktop:reviewer:export": {
      if (!reviewer) throw new Error("This is not a reviewer workspace.");
      if (args.kind !== "review" && args.kind !== "trace")
        throw new Error("Choose Full Review or Trace to export.");
      const loaded = await service.request(senderId, "reviewer_rounds", {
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
    case "desktop:pdf:fingerprint":
      return { result: await pdfSnapshots.fingerprint(senderId, args.id) };
    case "desktop:pdf:open":
      return {
        result: await pdfSnapshots.copy(senderId, await files.check(args.path)),
      };
    case "desktop:pdf:release":
      await pdfSnapshots.release(senderId, args.id);
      return { result: null };
    case "desktop:pdf:export":
      if (
        reviewer &&
        isWithin(
          reviewer.projectRoot,
          path.join(
            await fs.realpath(path.dirname(await files.check(args.path))),
            path.basename(args.path),
          ),
        )
      )
        throw new Error(
          "Reviewer source files are read-only. Export outside the source folder.",
        );
      await pdfSnapshots.export(
        senderId,
        args.id,
        await files.check(args.path),
      );
      return { result: null };
    case "compile_latex_snapshot": {
      let failure: Reply | undefined;
      try {
        const result = await pdfSnapshots.create(
          senderId,
          async (snapshotPath) => {
            const reply = await service.request(senderId, command, {
              ...args,
              snapshotPath,
            });
            if ("error" in reply) {
              failure = reply;
              throw new Error("Compilation failed");
            }
            if (win.isDestroyed())
              throw new Error("Window closed during compilation");
          },
        );
        return { result };
      } catch (error) {
        if (failure) return failure;
        throw error;
      }
    }

    case "desktop:workspace-state:read":
    case "desktop:workspace-state:write":
    case "desktop:workspace-state:migrate":
    case "desktop:workspace-state:remove": {
      if (typeof args.key !== "string")
        throw new Error("Invalid recovery key.");
      const result = await workspaceState.run(async () => {
        if (command.endsWith(":read")) return workspaceState.read(args.key);
        if (command.endsWith(":migrate"))
          return workspaceState.migrate(args.key, args.value);
        if (command.endsWith(":remove")) return workspaceState.remove(args.key);
        return workspaceState.write(
          args.key,
          args.value,
          args.revision,
          args.base,
        );
      });
      if (command.endsWith(":write")) {
        for (const other of windows.values()) {
          if (other !== win && !other.isDestroyed())
            send(other, "workspace-state-changed", { key: args.key });
        }
      }
      return { result };
    }
    case "load_shared_session":
    case "desktop:chat:cancel-fork":
    case "desktop:chat:fork":
    case "desktop:chat:prepare-turn":
    case "desktop:chat:sync-shared":
    case "desktop:chat:append-review":
    case "desktop:chat:messages":
    case "desktop:chat:search":
    case "desktop:chat:checkpoint-load":
    case "desktop:chat:checkpoint-save": {
      const projectRoot = await chatProjectRoot(
        args.projectRoot ?? args.projectPath,
        reviewer,
      );
      const reply = await service.request(senderId, "project_session_storage", {
        projectRoot,
      });
      if ("error" in reply) throw new Error(String(reply.error));
      const storage = reply.result as { sessionsDir?: string };
      if (
        typeof storage?.sessionsDir !== "string" ||
        !path.isAbsolute(storage.sessionsDir)
      )
        throw new Error("Invalid project storage ID.");
      const directory = path.join(storage.sessionsDir, "checkpoints");
      const searchKey =
        command === "desktop:chat:search"
          ? JSON.stringify([win.id, directory, args.tabId])
          : null;
      const searchRequest = searchKey === null ? null : new AbortController();
      if (searchKey !== null && searchRequest) {
        chatSearchRequests.get(searchKey)?.abort();
        chatSearchRequests.set(searchKey, searchRequest);
      }
      const previous = chatCheckpointWrites.get(directory) ?? Promise.resolve();
      const operation = previous
        .catch(() => {})
        .then<unknown>(async () => {
          if (command === "load_shared_session") {
            const reply = await service.request(senderId, command, args);
            if ("error" in reply) throw new Error(String(reply.error));
            const session = reply.result as {
              messages: Array<{ uuid?: string }>;
            };
            return {
              ...session,
              messages: await includeChatReviewDecisions(
                directory,
                args.sharedSessionId,
                session.messages,
              ),
            };
          }
          if (command === "desktop:chat:cancel-fork")
            return cancelSavedFork(directory, args.tabId, args.sharedSessionId);
          if (command === "desktop:chat:fork")
            return forkSavedChat(
              directory,
              args.tabId,
              args.runtimeSessionKey,
              args.messageIndex,
              args.tab,
            );
          if (command === "desktop:chat:prepare-turn")
            return prepareSavedChatTurn(
              directory,
              args.tabId,
              args.runtimeSessionKey,
              args.cursor,
              args.retry,
            );
          if (command === "desktop:chat:sync-shared") {
            const previous = await service.request(
              senderId,
              "shared_session_metadata",
              {
                projectPath: projectRoot,
                sharedSessionId: args.sharedSessionId,
              },
            );
            if ("error" in previous) throw new Error(String(previous.error));
            return syncSavedChat(
              directory,
              args.tabId,
              args.runtimeSessionKey,
              previous.result as any,
              args.pendingQuestion,
            );
          }
          if (command === "desktop:chat:append-review")
            return appendChatReviewDecision(
              directory,
              args.tabId,
              args.runtimeSessionKey,
              args.message,
            );
          if (searchRequest)
            return searchChatCheckpoint(
              directory,
              args.tabId,
              args.query,
              searchRequest.signal,
            );
          return command === "desktop:chat:checkpoint-save"
            ? saveChatCheckpoint(directory, args.snapshot)
            : command === "desktop:chat:messages"
              ? loadChatMessages(directory, args.tabId, args.start, args.limit)
              : loadChatCheckpoint(directory);
        });
      chatCheckpointWrites.set(directory, operation);
      try {
        return { result: await operation };
      } finally {
        if (chatCheckpointWrites.get(directory) === operation)
          chatCheckpointWrites.delete(directory);
        if (
          searchKey !== null &&
          chatSearchRequests.get(searchKey) === searchRequest
        )
          chatSearchRequests.delete(searchKey);
      }
    }
    case "desktop:chat:attachment": {
      const projectRoot = await chatProjectRoot(args.projectRoot, reviewer);
      const sourcePath = args.sourcePath
        ? await files.check(args.sourcePath)
        : undefined;
      const result = await storeChatAttachment(
        async () => {
          const reply = await service.request(
            senderId,
            "project_session_storage",
            { projectRoot },
          );
          if ("error" in reply) throw new Error(String(reply.error));
          const storage = reply.result as { sessionsDir?: string };
          if (
            typeof storage?.sessionsDir !== "string" ||
            !path.isAbsolute(storage.sessionsDir)
          )
            throw new Error("Invalid project storage ID.");
          const directory = path.join(storage.sessionsDir, "media");
          await fs.mkdir(directory, { recursive: true });
          return directory;
        },
        { sourcePath, name: args.name, bytes: args.bytes },
      );
      return { result };
    }

    case "desktop:project:acquire": {
      const id = senderId;
      await projectCleanup.get(id);
      const generation = projectOwnership.generation(id);
      const projectPath = await files.check(args.path);
      if (win.isDestroyed())
        throw new Error("The requesting window has closed.");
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
    case "desktop:shell:trash": {
      await shell.trashItem(
        await files.check(args.path, reviewer?.projectRoot),
      );
      return { result: null };
    }
    case "desktop:project:relocate": {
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
      const moved = await service.request(senderId, "__relocate_project", {
        from: previous,
        to,
        role: projectRole(args.role),
        force: args.force === true,
      });
      if ("error" in moved) throw new Error(String(moved.error));
      return { result: { status: String(moved.result) } };
    }
    case "desktop:project:trash": {
      const projectPath = await files.check(args.path);
      const canonical = await fs.realpath(projectPath);
      if (
        canonical === path.parse(canonical).root ||
        canonical === (await fs.realpath(os.homedir()))
      )
        throw new Error(
          "The home folder and filesystem root cannot be moved to Trash.",
        );
      await projectOwnership.trash(projectPath, (target) =>
        shell.trashItem(target),
      );
      return { result: null };
    }
    case "desktop:project:release":
      projectOwnership.release(String(args.token), senderId);
      return { result: null };
    case "desktop:project:missing": {
      // Welcome marks projects whose folder is gone. Only existence is
      // checked, so this needs no file access grant.
      if (
        !Array.isArray(args.paths) ||
        args.paths.length > 1000 ||
        !args.paths.every(
          (p: unknown) =>
            typeof p === "string" && path.isAbsolute(p) && !p.includes("\0"),
        )
      )
        throw new Error("Project paths are required.");
      const missing = await Promise.all(
        args.paths.map(async (folder: string) =>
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
    case "desktop:project:owners": {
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
            (entry: any) => entry && typeof entry.path === "string",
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
    case "desktop:project:focus": {
      const owner = await projectOwnership.owner(
        await files.check(args.path),
        projectRole(args.role),
      );
      const target = owner ? findWindow(owner) : undefined;
      if (!target || target.isDestroyed()) return { result: false };
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      return { result: true };
    }
    case "desktop:path:homeDir":
      return { result: os.homedir() + path.sep };
    case "desktop:path:configDir":
      return { result: app.getPath("appData") + path.sep };
    case "desktop:path:join":
      if (
        !Array.isArray(args.paths) ||
        !args.paths.every((part: unknown) => typeof part === "string")
      )
        throw new Error("Invalid path components.");
      return { result: path.join(...args.paths) };
    case "desktop:dialog:open": {
      const options = args.options ?? {};
      const result = await dialog.showOpenDialog(win, {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
        properties: [
          options.directory ? "openDirectory" : "openFile",
          ...(options.multiple ? ["multiSelections" as const] : []),
          ...(options.noResolveAliases ? ["noResolveAliases" as const] : []),
        ],
      });
      for (const file of result.filePaths) await files.grant(file);
      return {
        result: result.canceled
          ? null
          : options.multiple
            ? result.filePaths
            : result.filePaths[0],
      };
    }
    case "desktop:dialog:save": {
      const options = args.options ?? {};
      const result = await dialog.showSaveDialog(win, {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
      });
      if (result.filePath) await files.grant(result.filePath);
      return { result: result.canceled ? null : result.filePath };
    }
    case "desktop:dialog:ask": {
      const options = args.options ?? {};
      const result = await dialog.showMessageBox(win, {
        message: String(args.message),
        title: options.title,
        type: options.kind ?? "question",
        buttons: [options.cancelLabel ?? "Cancel", options.okLabel ?? "OK"],
        cancelId: 0,
        defaultId: options.defaultButton === "cancel" ? 0 : 1,
      });
      return { result: result.response === 1 };
    }
    case "desktop:shell:open":
      await openExternal(args.path);
      return { result: null };
    case "desktop:app:getVersion":
      return { result: app.getVersion() };
    case "desktop:appearance:setThemeSource": {
      const { theme } = args;
      if (theme !== "light" && theme !== "dark" && theme !== "system")
        throw new Error("Invalid appearance preference.");
      nativeTheme.themeSource = theme;
      return { result: null };
    }
    case "desktop:webview:setZoom":
      if (
        typeof args.scaleFactor !== "number" ||
        !Number.isFinite(args.scaleFactor) ||
        args.scaleFactor < 0.5 ||
        args.scaleFactor > 3
      )
        throw new Error("Invalid zoom level.");
      contents.setZoomFactor(args.scaleFactor);
      if (process.platform === "darwin") {
        win.setWindowButtonPosition({
          x: 14,
          y: Math.round(20 * args.scaleFactor - 7),
        });
      }
      return { result: null };
    case "desktop:window:show":
      // The renderer asks for this once it has started.
      if (backgroundTestWindows) win.showInactive();
      else win.show();
      return { result: null };
    case "desktop:window:setBackgroundColor": {
      if (
        typeof args.color !== "string" ||
        !/^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(args.color)
      )
        throw new Error("Invalid window background color.");
      const supportsVibrancy =
        process.platform === "darwin" &&
        win !== windows.get("settings") &&
        win !== windows.get("debug");
      const vibrancy = supportsVibrancy && args.vibrancy === true;
      if (supportsVibrancy) win.setVibrancy(vibrancy ? "under-window" : null);
      win.setBackgroundColor(vibrancy ? "#00000000" : args.color);
      windowBackgrounds.set(win, { color: args.color, vibrancy });
      return { result: vibrancy };
    }
    case "desktop:window:focusOwner": {
      const owner = panelOwners.get(win.id)?.windowId;
      const target = owner ? windows.get(owner) : undefined;
      if (!target || target.isDestroyed()) return { result: false };
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      return { result: true };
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
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      return { result: true };
    }
    case "desktop:window:close":
      approvedClose.add(win.id);
      win.close();
      return { result: null };
    case "desktop:window:isFullscreen":
      return { result: win.isFullScreen() };
    case "desktop:window:setTitle":
      win.setTitle(String(args.title));
      return { result: null };
    case "desktop:window:setCloseHandler":
      if (args.enabled) closeHandlers.add(contents.id);
      else closeHandlers.delete(contents.id);
      return { result: null };
    case "desktop:process:relaunch":
      app.relaunch();
      app.quit();
      return { result: null };
    case "desktop:updater:preferences":
      lastSettingsSource = contents;
      await refreshUpdateSettings();
      return { result: null };
    case "desktop:updater:download":
      return {
        result: (await refreshUpdateSettings())
          ? await updateService.download()
          : undefined,
      };
    case "desktop:updater:restart":
      updateService.requestRestart(() => app.quit());
      return { result: null };
    case "desktop:window:cancelClose":
      updateService.cancelRestart();
      return { result: null };
    case "desktop:updater:state":
      return { result: updateService.getState() };
    case "desktop:updater:notes":
      // One attempt per launch, from the main window only.
      if (win !== windows.get("main") || attemptedLaunchNotes)
        return { result: undefined };
      attemptedLaunchNotes = true;
      return {
        result:
          app.isPackaged &&
          !developmentUrl &&
          !backgroundTestWindows &&
          !process.env.CATALEX_TEST_QUERY
            ? await releaseUpdates.currentNotes()
            : null,
      };
    case "desktop:updater:check":
      return { result: await updateService.check() };
    case "rerun_setup": {
      const main = await createWindow("main");
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
      if (win !== main) {
        approvedClose.add(win.id);
        win.close();
      }
      return { result: null };
    }
    case "create_new_window":
      await createWindow(`window-${crypto.randomUUID()}`);
      return { result: null };
    case "open_debug_window":
      await createWindow("debug", "?debug=1");
      return { result: null };
    case "open_settings_window": {
      const provider = ["codex", "claude", "pi", "antigravity"].includes(
        args.provider,
      )
        ? args.provider
        : "";
      const section = ["agent", "storage", "about"].includes(args.section)
        ? args.section
        : null;
      const query = new URLSearchParams({ settings: "1" });
      // Storage can open on one stored project, named by its storage ID.
      const storedProject =
        section === "storage" &&
        typeof args.project === "string" &&
        /^[0-9a-f-]{36}$/i.test(args.project)
          ? args.project
          : null;
      if (section) {
        query.set("section", section);
        if (section === "agent" && provider) query.set("provider", provider);
        if (storedProject) query.set("project", storedProject);
      }
      const existing = windows.has("settings");
      const settings = await createWindow("settings", `?${query}`);
      if (existing && storedProject)
        send(settings, "settings-storage-project", storedProject);
      if (existing && section)
        send(
          settings,
          "settings-navigate",
          section === "agent" ? provider || "agent" : section,
        );
      return { result: null };
    }
    case "desktop:storage:clear-browser-cache":
      await session.defaultSession.clearCache();
      await session.defaultSession.clearCodeCaches({});
      return { result: null };
    case "desktop:storage:list":
      return { result: await managedStorage.list(args.recentPaths ?? []) };
    case "desktop:storage:clear":
      const clearRecovery = async (paths: string[], role: ProjectRole) => {
        await workspaceState.run(() =>
          workspaceState.clearProjects(paths, role),
        );
        for (const window of windows.values()) {
          if (!window.isDestroyed()) {
            for (const key of [
              "catalex-agent-review-queue",
              "catalex-proposed-changes",
              "catalex-paused-review",
            ])
              send(window, "workspace-state-changed", { key });
          }
        }
      };
      await managedStorage.clear(args.projectId, args.action, clearRecovery);
      return { result: null };
    case "desktop:storage:limit":
      await managedStorage.setHistoryLimit(args.projectId, args.bytes);
      return { result: null };
    case "desktop:storage:reveal": {
      const error = await shell.openPath(
        await managedStorage.revealPath(args.projectId),
      );
      if (error) throw new Error(error);
      return { result: null };
    }
    case "get_system_info":
      return {
        result: {
          os:
            process.platform === "darwin"
              ? "macos"
              : process.platform === "win32"
                ? "windows"
                : process.platform,
          os_version: os.release(),
          arch: process.arch,
          app_version: app.getVersion(),
        },
      };
    case "js_log":
      console.log(String(args.msg));
      return { result: null };
    case "restore_current_webview":
      send(win, "window-focus-restored");
      return { result: null };
    case "webview_repaint_probe_ack":
      return { result: null };
    case "desktop:clipboard:readText":
      return { result: await clipboard.readText() };
    case "read_clipboard_file_paths": {
      const paths = await clipboardFiles();
      for (const file of paths) await files.grant(file);
      return { result: paths };
    }
    case "detect_editors":
      return { result: await detectEditors() };
    case "open_in_editor":
      await openInEditor(args, await files.check(args.projectPath));
      return { result: null };
    case "print_review_output_native": {
      // The print dialog names a saved PDF after the window and page title, so
      // both carry the Trace export's file name while the dialog is open.
      let name: string | undefined;
      if (reviewer && typeof args.expectedReviewId === "string") {
        const loaded = await service.request(senderId, "reviewer_rounds", {
          projectRoot: reviewer.projectRoot,
          expectedReviewId: args.expectedReviewId,
          action: { type: "export", id: args.expectedReviewId, trace: true },
        });
        if (!("error" in loaded))
          name = String((loaded.result as unknown[])[0]).replace(/\.md$/, "");
      }
      const windowTitle = win.getTitle();
      const setTitle = (title: string) =>
        contents.executeJavaScript(
          `(() => { const old = document.title; document.title = ${JSON.stringify(title)}; return old; })()`,
        ) as Promise<string>;
      let previous: string | undefined;
      try {
        if (name) {
          previous = await setTitle(name);
          win.setTitle(name);
          // The print job reads the title the main process holds, which
          // arrives a moment after the page changed it.
          for (
            let tries = 0;
            tries < 50 && contents.getTitle() !== name;
            tries++
          )
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return await new Promise<Reply>((resolve, reject) => {
          contents.print({ printBackground: true }, (success, reason) => {
            if (success || /cancel/i.test(reason ?? "")) {
              resolve({ result: null });
            } else {
              reject(new Error(reason || "Print job failed"));
            }
          });
        });
      } finally {
        if (previous !== undefined) await setTitle(previous).catch(() => {});
        if (!win.isDestroyed()) win.setTitle(windowTitle);
      }
    }
    case "export_markdown_pdf_native": {
      const destination = await files.check(args.filePath);
      const bytes = await contents.printToPDF({
        pageSize: "A4",
        printBackground: true,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        preferCSSPageSize: true,
      });
      const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, bytes);
        await fs.rename(temporary, destination);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      return { result: true };
    }
    default:
      if (command.startsWith("desktop:") || command.startsWith("__"))
        throw new Error(`Unknown desktop operation: ${command}`);
      if (command === "reviewer_agent_sync_papers") {
        if (!reviewer)
          throw new Error("This action requires a reviewer workspace.");
        return service.request(senderId, command, {
          ...args,
          projectRoot: reviewer.projectRoot,
        });
      }
      return service.request(senderId, command, args);
  }
}

async function start() {
  app.setAboutPanelOptions({
    applicationName: PRODUCT_NAME,
    applicationVersion: `${app.getVersion()}${app.isPackaged ? "" : " (Development)"}`,
    // Do not inherit Electron's bundle build number in unpackaged runs.
    version: "",
  });
  if (terminationRequested) return;
  session.defaultSession.setPermissionRequestHandler(
    (contents, permission, callback) => {
      const trusted =
        contents &&
        [...windows.values()].some((win) => activeContents(win) === contents);
      callback(!!trusted && permission === "clipboard-sanitized-write");
    },
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission) => {
    return (
      !!contents &&
      [...windows.values()].some((win) => activeContents(win) === contents) &&
      permission === "clipboard-sanitized-write"
    );
  });
  const resources = app.isPackaged
    ? process.resourcesPath
    : path.join(desktopRoot, "backend", "resources");
  const nativeRoot = app.isPackaged
    ? path.join(process.resourcesPath, "native")
    : path.join(desktopRoot, "dist", "native");
  const binary =
    process.env.CATALEX_SERVICE_PATH ??
    path.join(
      nativeRoot,
      `${APP_NAMESPACE}-desktop${process.platform === "win32" ? ".exe" : ""}`,
    );
  const bridge = app.isPackaged
    ? path.join(process.resourcesPath, "claude-bridge", "index.mjs")
    : path.resolve(desktopRoot, "../desktop-sidecar/dist/index.mjs");
  const domainData = path.join(
    process.platform === "linux"
      ? environmentDirectory(
          process.env.XDG_DATA_HOME,
          path.join(os.homedir(), ".local", "share"),
        )
      : app.getPath("appData"),
    APP_ID,
  );
  const domainCache =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Caches", APP_ID)
      : process.platform === "win32"
        ? path.join(process.env.LOCALAPPDATA ?? app.getPath("appData"), APP_ID)
        : path.join(
            environmentDirectory(
              process.env.XDG_CACHE_HOME,
              path.join(os.homedir(), ".cache"),
            ),
            APP_ID,
          );
  const data = isolatedProfile
    ? path.join(app.getPath("userData"), "data")
    : domainData;
  const cache = isolatedProfile
    ? path.join(app.getPath("userData"), "project-cache")
    : domainCache;
  managedStorage = new ManagedStorage(
    data,
    cache,
    app.getPath("userData"),
    projectOwnership,
  );
  for (const directory of [data, cache])
    await fs.mkdir(directory, { recursive: true });
  for (const directory of [
    os.homedir(),
    os.tmpdir(),
    resources,
    app.getPath("userData"),
  ])
    await files.grant(directory);
  if (!existsSync(binary))
    throw new Error(
      "Native helper is missing. Run pnpm build:desktop before launching Electron.",
    );
  if (!existsSync(bridge))
    throw new Error("Claude bridge is missing. Run pnpm build:claude-sidecar.");
  if (terminationRequested) return;
  service = new NativeService(
    binary,
    {
      ...process.env,
      CATALEX_DATA_DIR: data,
      CATALEX_CACHE_DIR: cache,
      CATALEX_RESOURCE_DIR: resources,
      CATALEX_NODE_EXECUTABLE: process.execPath,
      CATALEX_CLAUDE_BRIDGE: bridge,
    },
    (event) => {
      for (const win of windows.values()) {
        const id = windowId(win);
        if (
          (!event.windowId || event.windowId === id) &&
          (!event.storageContext ||
            event.storageContext ===
              (reviewerWindows.get(id)?.projectDataDir ?? data))
        )
          send(win, event.event, event.payload);
      }
    },
    (message) => {
      console.error(message);
      if (!quitting && !terminationRequested)
        dialog.showErrorBox(
          PRODUCT_NAME + " service stopped",
          `${message}\nRestart ${PRODUCT_NAME} to reconnect. Unsaved editor content remains in the window.`,
        );
    },
  );
  const initializeSession = (target: Electron.Session) => {
    target.setPermissionRequestHandler((contents, permission, callback) =>
      callback(
        !!contents &&
          [...windows.values()].some(
            (win) => activeContents(win) === contents,
          ) &&
          permission === "clipboard-sanitized-write",
      ),
    );
    target.setPermissionCheckHandler(
      (contents, permission) =>
        !!contents &&
        [...windows.values()].some((win) => activeContents(win) === contents) &&
        permission === "clipboard-sanitized-write",
    );
    const protocol = target.protocol;
    protocol.handle(APP_PROTOCOL, async (request) => {
      const url = new URL(request.url);
      const filename = path.resolve(
        rendererRoot,
        `.${decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)}`,
      );
      if (url.host !== "app" || !isWithin(rendererRoot, filename))
        return new Response("Not found", { status: 404 });
      const response = await net.fetch(pathToFileURL(filename).toString());
      response.headers.set("Content-Security-Policy", RENDERER_CSP);
      return response;
    });
    protocol.handle(ASSET_PROTOCOL, async (request) => {
      try {
        const url = new URL(request.url);
        if (url.host === "pdf") {
          const origin = developmentUrl
            ? new URL(developmentUrl).origin
            : `${APP_PROTOCOL}://app`;
          const response =
            request.method === "OPTIONS"
              ? new Response(null, { status: 204 })
              : await pdfSnapshots.respond(request);
          response.headers.set("Access-Control-Allow-Origin", origin);
          response.headers.set(
            "Access-Control-Allow-Methods",
            "GET, POST, DELETE, OPTIONS",
          );
          return response;
        }
        if (url.host !== "local") throw new Error("Invalid asset host");
        const filename = await files.check(
          decodeURIComponent(url.pathname.slice(1)),
        );
        const response = await net.fetch(pathToFileURL(filename).toString());
        response.headers.set(
          "Access-Control-Allow-Origin",
          developmentUrl
            ? new URL(developmentUrl).origin
            : `${APP_PROTOCOL}://app`,
        );
        response.headers.set(
          "Content-Security-Policy",
          "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        );
        return response;
      } catch {
        return new Response("Not found", { status: 404 });
      }
    });
  };
  initializeSession(session.defaultSession);
  ipcMain.handle("desktop:invoke", async (event, command, args) => {
    try {
      const win = trustedSender(event);
      if (
        typeof command !== "string" ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args)
      )
        throw new Error("Invalid desktop request.");
      return await hostCommand(win, command, args);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("desktop:emit", (event, name, payload) => {
    trustedSender(event);
    if (
      !["debug-log-entry", "debug-log-sync-request", "debug-log-sync"].includes(
        name,
      )
    )
      throw new Error("Unknown application event.");
    for (const win of windows.values()) send(win, name, payload);
  });
  ipcMain.on("desktop:grant-file", (event, file) => {
    try {
      trustedSender(event);
      if (typeof file === "string" && path.isAbsolute(file))
        void files.grant(file).catch(console.error);
    } catch (error) {
      console.error(error);
    }
  });
  applicationMenu = installApplicationMenu((win, action) => {
    if (action.command === "new-window") {
      void createWindow(`window-${crypto.randomUUID()}`).catch(console.error);
    } else if (action.command === "open-settings") {
      void createWindow("settings", "?settings=1").catch(console.error);
    } else if (action.command === "check-for-updates") {
      void updateService.check();
      void createWindow("settings", "?settings=1&section=about")
        .then((settings) => send(settings, "settings-navigate", "about"))
        .catch(console.error);
    } else if (win) {
      send(win, "application-menu", action);
    }
  });
  powerMonitor.on("resume", () => {
    void updateService.checkIfDue();
    for (const win of windows.values()) send(win, "window-focus-restored");
  });

  app.once("will-quit", () => updateService.stop());
  await createWindow("main", process.env.CATALEX_TEST_QUERY ?? "");
  await refreshUpdateSettings();
  updateService.start();
  const cleanupCaches = () => {
    void managedStorage
      .cleanupUnusedCaches()
      .catch((error) => console.warn("Project cache cleanup failed", error));
  };
  cleanupCaches();
  const cacheCleanupTimer = setInterval(
    cleanupCaches,
    CACHE_CLEANUP_INTERVAL_MS,
  );
  cacheCleanupTimer.unref();
  app.once("will-quit", () => clearInterval(cacheCleanupTimer));
}

app.on("window-all-closed", () => app.quit());
function handleTermination() {
  terminationRequested = true;
  app.quit();
}
process.on("SIGINT", handleTermination);
process.on("SIGTERM", handleTermination);
app.on("before-quit", (event) => {
  // Let each renderer flush pending project/chat writes, including on Cmd+Q.
  if (windows.size > 0 && closeHandlers.size > 0) {
    event.preventDefault();
    for (const win of windows.values()) win.close();
    return;
  }
  quitting = true;
});
let serviceStopped = false;
app.on("will-quit", (event) => {
  // Renderer close handlers have finished their final chat/settings writes.
  if (app.isReady()) session.defaultSession.flushStorageData();
  if (!service || serviceStopped) {
    updateService.finishRestart(windows.size, () => {
      event.preventDefault();
      setImmediate(installAndRestart);
    });
    return;
  }
  event.preventDefault();
  void service.close().finally(() => {
    serviceStopped = true;
    app.quit();
  });
});
app.on("second-instance", () => {
  const win = windows.get("main") ?? windows.values().next().value;
  if (!win || win.isDestroyed()) return; // Initial startup will show its window.
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

if (ownsProfile)
  app
    .whenReady()
    .then(start)
    .catch((error) => {
      console.error(error);
      if (!quitting && !terminationRequested)
        dialog.showErrorBox(
          PRODUCT_NAME + " could not start",
          error instanceof Error ? error.message : String(error),
        );
      app.quit();
    });
