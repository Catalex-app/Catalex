import type { BrowserWindow } from "electron";
import { PRODUCT_NAME } from "../branding";
import type { NativeService } from "./service";
import type { UpdateService } from "./update-service";

interface LifecycleDependencies {
  windows: ReadonlyMap<string, BrowserWindow>;
  send: (win: BrowserWindow, event: string) => void;
  app: Pick<Electron.App, "isReady" | "quit">;
  signals: Pick<NodeJS.EventEmitter, "on">;
  flushStorage: () => void;
  getService: () => Pick<NativeService, "close"> | undefined;
  updateService: Pick<UpdateService, "finishRestart">;
  installAndRestart: () => void;
  showErrorBox: (title: string, message: string) => void;
}

type QuitEvent = Pick<Electron.Event, "preventDefault">;

export function createWindowLifecycle({
  windows,
  send,
  app,
  signals,
  flushStorage,
  getService,
  updateService,
  installAndRestart,
  showErrorBox,
}: LifecycleDependencies) {
  const closeHandlers = new Set<number>();
  const approvedClose = new Set<number>();
  let quitting = false;
  let terminationRequested = false;
  let serviceState: "running" | "stopping" | "stopped" = "running";

  function trackWindow(win: BrowserWindow) {
    // WebContents can be gone by the time Electron reports "closed".
    const contentsId = win.webContents.id;
    win.on("close", (event) => {
      if (
        !quitting &&
        closeHandlers.has(contentsId) &&
        !approvedClose.has(win.id)
      ) {
        event.preventDefault();
        send(win, "desktop:window:close-requested");
      }
    });
    win.on("closed", () => {
      closeHandlers.delete(contentsId);
      approvedClose.delete(win.id);
    });
  }

  function setCloseHandler(contentsId: number, enabled: boolean) {
    if (enabled) closeHandlers.add(contentsId);
    else closeHandlers.delete(contentsId);
  }

  function close(win: BrowserWindow) {
    approvedClose.add(win.id);
    win.close();
  }

  function terminate() {
    terminationRequested = true;
    app.quit();
  }
  signals.on("SIGINT", terminate);
  signals.on("SIGTERM", terminate);

  function beforeQuit(event: QuitEvent) {
    // Let each renderer flush pending project/chat writes, including on Cmd+Q.
    if (windows.size > 0 && closeHandlers.size > 0) {
      event.preventDefault();
      for (const win of windows.values()) win.close();
      return;
    }
    quitting = true;
  }

  function willQuit(event: QuitEvent) {
    if (app.isReady()) flushStorage();
    const service = getService();
    if (!service || serviceState === "stopped") {
      updateService.finishRestart(windows.size, () => {
        event.preventDefault();
        setImmediate(installAndRestart);
      });
      return;
    }
    event.preventDefault();
    if (serviceState === "stopping") return;
    serviceState = "stopping";
    void service
      .close()
      .catch(console.error)
      .finally(() => {
        serviceState = "stopped";
        app.quit();
      });
  }

  function serviceFailed(message: string) {
    console.error(message);
    if (!quitting && !terminationRequested)
      showErrorBox(
        `${PRODUCT_NAME} service stopped`,
        `${message}\nRestart ${PRODUCT_NAME} to reconnect. Unsaved editor content remains in the window.`,
      );
  }

  function startupFailed(error: unknown) {
    console.error(error);
    if (!quitting && !terminationRequested)
      showErrorBox(
        `${PRODUCT_NAME} could not start`,
        error instanceof Error ? error.message : String(error),
      );
    app.quit();
  }

  return {
    trackWindow,
    setCloseHandler,
    close,
    beforeQuit,
    willQuit,
    serviceFailed,
    startupFailed,
    get terminationRequested() {
      return terminationRequested;
    },
  };
}
