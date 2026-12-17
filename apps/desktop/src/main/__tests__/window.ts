import { EventEmitter } from "node:events";
import path from "node:path";
import type { BrowserWindow, WebContents } from "electron";
import { vi } from "vitest";
import { APP_PROTOCOL } from "../../branding";
import type { ReviewerWindowContext } from "../window-projects";

export function testWindow(id = 1) {
  const events = new EventEmitter();
  const preventClose = vi.fn();
  const webContents = Object.assign(new EventEmitter(), {
    id: id + 100,
    mainFrame: { url: `${APP_PROTOCOL}://app/` },
    isDestroyed: vi.fn(() => false),
    getTitle: vi.fn(() => "Page"),
    executeJavaScript: vi.fn<WebContents["executeJavaScript"]>(),
    print: vi.fn<WebContents["print"]>(),
    printToPDF: vi.fn<WebContents["printToPDF"]>(),
  });
  const win = Object.assign(events, {
    id,
    webContents,
    getTitle: vi.fn(() => "Window"),
    setTitle: vi.fn<(title: string) => void>(),
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    focus: vi.fn(),
    restore: vi.fn(),
    show: vi.fn(),
    destroy: vi.fn(),
    preventClose,
    close: vi.fn(() => {
      events.emit("close", { preventDefault: preventClose });
    }),
  });
  // The controllers use only this subset of Electron's native window.
  return win as typeof win & BrowserWindow;
}

export function reviewContext(
  projectRoot: string,
  round = "round",
): ReviewerWindowContext {
  const id = "01234567-89ab-cdef-abcd-0123456789ab";
  const projectDataDir = path.join(
    path.dirname(projectRoot),
    "data",
    "projects",
    id,
  );
  return {
    projectRoot,
    projectDataDir,
    agentProjectRoot: path.join(projectDataDir, "reviews", round, "project"),
    dataDir: path.join(projectDataDir, "data"),
    cacheDir: path.join(projectDataDir, "cache"),
    project: {
      id,
      role: "reviewer",
      review: { id: round, version: 1, reviewerProjectId: id },
      reviewFiles: { revision: 0, paths: [] },
    },
  };
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
