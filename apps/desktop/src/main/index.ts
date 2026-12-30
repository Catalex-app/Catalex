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
import { FileAccess, isWithin } from "./file-access";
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
import { isExtensionSettingsSection } from "../builtin-extensions";
import {
  hasAllowedExternalUrlScheme,
  isAllowedExternalUrl,
  RENDERER_CSP,
} from "./security";
import {
  signedMacBuild,
  downloadMacUpdate,
  installAndRestart,
} from "./mac-update";
import { ReleaseUpdates } from "./release-updates";
import { UpdateService } from "./update-service";
import { GlobalAgentPreferences } from "./agent-preferences";
import { createPrintController } from "./printing";
import { createDesktopIpc } from "./ipc-dispatch";
import { createWindowLifecycle } from "./window-lifecycle";
import { createUpdaterController } from "./updater-controller";
import {
  createWindowProjects,
  type ReviewerWindowContext,
  type WindowSender,
} from "./window-projects";

const exec = promisify(execFile);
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
const projectOwnership = new ProjectOwnership(() => {
  managedStorage?.invalidatePendingLists();
  for (const win of windows.values())
    send(win, "project-ownership-changed", null);
});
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
const files = new FileAccess();
let service: NativeService;
let managedStorage: ManagedStorage;
const request: NativeService["request"] = (id, command, args) =>
  service.request(id, command, args);
const printing = createPrintController({ request, files });
const projects = createWindowProjects({
  windows,
  request,
  files,
  projectOwnership,
  closeSnapshots: (id) => pdfSnapshots.closeWindow(id),
  send,
  trashItem: async (file) =>
    shell.trashItem(await files.check(file, undefined, true)),
  dialog,
});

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

const lifecycle = createWindowLifecycle({
  windows,
  send,
  app,
  signals: process,
  flushStorage: () => session.defaultSession.flushStorageData(),
  getService: () => service,
  updateService,
  installAndRestart: () => installAndRestart(),
  showErrorBox: (title, message) => dialog.showErrorBox(title, message),
});

function configureContents(contents: Electron.WebContents, id: string) {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("render-process-gone", (_event, details) => {
    console.error(`Renderer ${id} stopped: ${details.reason}`);
    lifecycle.setCloseHandler(contents.id, false);
    projects.cleanupWindowProjects(projects.currentContentsId(contents, id));
  });
  contents.on(
    "did-start-navigation",
    (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace && contents.getURL()) {
        lifecycle.setCloseHandler(contents.id, false);
        projects.cleanupWindowProjects(
          projects.currentContentsId(contents, id),
        );
      }
    },
  );
  contents.on("destroyed", () => lifecycle.setCloseHandler(contents.id, false));
}

function configureWindowOpening(win: BrowserWindow, ownerId: string) {
  const panelToken = (value: string) => {
    const url = new URL(value);
    const origin = new URL(developmentUrl ?? `${APP_PROTOCOL}://app`);
    const token = url.searchParams.get("panel-window");
    return projects.canOpenPanel(win) &&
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
    windows.set(id, child);
    projects.attachPanel(win, child, ownerId);
    configureWindowOpening(child, ownerId);
    child.webContents.on("will-navigate", (event, url) => {
      if (url !== details.url) event.preventDefault();
    });
    child.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    child.on("focus", () => send(child, "window-focus-restored"));
    child.on("resize", () => send(child, "desktop:window:resized"));
    lifecycle.trackWindow(child);
    child.on("closed", () => {
      windows.delete(id);
      applicationMenu?.remove(child);
    });
    child.once("ready-to-show", () => presentWindow(child));
  });
}

// Automated runs set this so the app's windows do not cover the window the
// person is working in: they open on a secondary display when there is one,
// and without becoming the active application.
const backgroundTestWindows =
  process.env.CATALEX_TEST_BACKGROUND_WINDOWS === "1";

const updater = createUpdaterController({
  windows,
  updateService,
  releaseUpdates,
  readCanonicalSettings,
  setSettingsSource: (contents) => {
    lastSettingsSource = contents;
  },
  quit: () => app.quit(),
  isPackaged: app.isPackaged,
  developmentUrl,
  backgroundTestWindows,
  testQuery: process.env.CATALEX_TEST_QUERY,
});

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
  if (hasAllowedExternalUrlScheme(value)) {
    if (!isAllowedExternalUrl(value)) throw new Error("Invalid external URL.");
    return shell.openExternal(value);
  }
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
  lifecycle.trackWindow(win);
  win.on("closed", () => {
    windows.delete(id);
    applicationMenu?.remove(win);
    projects.closeWindow(win, id);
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

function chatProjectRoot(root: unknown, reviewer?: ReviewerWindowContext) {
  if (!reviewer) return files.check(root);
  if (root !== reviewer.agentProjectRoot)
    throw new Error("The active review round has changed.");
  return reviewer.agentProjectRoot;
}

async function hostCommand(
  sender: WindowSender,
  command: string,
  args: Record<string, any>,
): Promise<Reply | undefined> {
  const { win, senderId, reviewer } = sender;
  const contents = activeContents(win);
  // Application draft queues remain in the same store across project roles.
  // Review workflow drafts and comments use their own service-owned review files.
  const workspaceState = defaultWorkspaceState;
  if (
    command.startsWith("desktop:project:") ||
    command.startsWith("desktop:reviewer:") ||
    command === "desktop:window:focusPanel" ||
    command === "desktop:window:focusOwner"
  )
    return projects.command(sender, command, args);
  if (
    command.startsWith("desktop:updater:") ||
    command === "desktop:window:cancelClose"
  )
    return updater.command(win, command);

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
    case "get_compiled_pdf_snapshot":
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
            if (
              command === "get_compiled_pdf_snapshot" &&
              reply.result === null
            ) {
              // Let create() clean up even a partially written destination.
              failure = reply;
              throw new Error("PDF no longer available");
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

    case "desktop:shell:trash": {
      await shell.trashItem(
        await files.check(args.path, reviewer?.projectRoot, true),
      );
      return { result: null };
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
    case "desktop:window:close":
      lifecycle.close(win);
      return { result: null };
    case "desktop:window:isFullscreen":
      return { result: win.isFullScreen() };
    case "desktop:window:setTitle":
      win.setTitle(String(args.title));
      return { result: null };
    case "desktop:window:setCloseHandler":
      lifecycle.setCloseHandler(contents.id, !!args.enabled);
      return { result: null };
    case "desktop:process:relaunch":
      app.relaunch();
      app.quit();
      return { result: null };
    case "rerun_setup": {
      const main = await createWindow("main");
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
      if (win !== main) lifecycle.close(win);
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
      const section =
        ["agent", "storage", "about"].includes(args.section) ||
        isExtensionSettingsSection(args.section)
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
      try {
        await session.defaultSession.clearCache();
        await session.defaultSession.clearCodeCaches({});
      } finally {
        managedStorage.invalidatePendingLists();
      }
      return { result: null };
    case "desktop:storage:project":
      return {
        result: await managedStorage.projectSummary(args.path, args.role),
      };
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
    case "print_review_output_native":
      return printing.printReview(sender, args.expectedReviewId);
    case "export_markdown_pdf_native":
      return printing.exportMarkdownPdf(contents, args.filePath);
  }
}

async function start() {
  app.setAboutPanelOptions({
    applicationName: PRODUCT_NAME,
    applicationVersion: `${app.getVersion()}${app.isPackaged ? "" : " (Development)"}`,
    // Do not inherit Electron's bundle build number in unpackaged runs.
    version: "",
  });
  if (lifecycle.terminationRequested) return;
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
  await files.deny(path.join(data, "extensions"));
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
  if (lifecycle.terminationRequested) return;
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
        const id = projects.windowId(win);
        if (
          (!event.windowId || event.windowId === id) &&
          (!event.storageContext ||
            event.storageContext === (projects.storageDirectory(id) ?? data))
        )
          send(win, event.event, event.payload);
      }
    },
    lifecycle.serviceFailed,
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
  const ipc = createDesktopIpc({
    windows,
    projects,
    developmentUrl,
    files,
    hostCommand,
    request,
    send,
  });
  ipcMain.handle("desktop:invoke", ipc.invoke);
  ipcMain.handle("desktop:emit", ipc.emit);
  ipcMain.on("desktop:grant-file", (event, file) => {
    try {
      ipc.trustedSender(event);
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
  await updater.refreshUpdateSettings();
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
app.on("before-quit", lifecycle.beforeQuit);
app.on("will-quit", lifecycle.willQuit);
app.on("second-instance", () => {
  const win = windows.get("main") ?? windows.values().next().value;
  if (!win || win.isDestroyed()) return; // Initial startup will show its window.
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

if (ownsProfile) app.whenReady().then(start).catch(lifecycle.startupFailed);
