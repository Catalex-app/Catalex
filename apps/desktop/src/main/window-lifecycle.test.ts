import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "../branding";
import { deferred, testWindow } from "./__tests__/window";
import type { UpdateService } from "./update-service";
import { createWindowLifecycle } from "./window-lifecycle";

const event = () => ({ preventDefault: vi.fn() });

function setup() {
  const main = testWindow();
  const panel = testWindow(2);
  const windows = new Map([
    ["main", main],
    ["panel", panel],
  ]);
  const app = { quit: vi.fn(), isReady: vi.fn(() => true) };
  const signals = new EventEmitter();
  const service = { close: vi.fn(async () => {}) };
  const getService = vi.fn<() => typeof service | undefined>(() => service);
  const finishRestart = vi
    .fn<UpdateService["finishRestart"]>()
    .mockReturnValue(false);
  const send = vi.fn();
  const flushStorage = vi.fn();
  const installAndRestart = vi.fn();
  const showErrorBox = vi.fn();
  const lifecycle = createWindowLifecycle({
    windows,
    send,
    app,
    signals,
    flushStorage,
    getService,
    updateService: { finishRestart },
    installAndRestart,
    showErrorBox,
  });
  for (const win of windows.values()) lifecycle.trackWindow(win);
  return {
    lifecycle,
    main,
    panel,
    windows,
    app,
    signals,
    service,
    getService,
    finishRestart,
    send,
    flushStorage,
    installAndRestart,
    showErrorBox,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("intercepts only registered contents and lets approval close just that window", () => {
  const { lifecycle, main, panel, send } = setup();
  lifecycle.setCloseHandler(main.webContents.id, true);
  main.close();
  panel.close();
  expect(main.preventClose).toHaveBeenCalledOnce();
  expect(panel.preventClose).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledExactlyOnceWith(
    main,
    "desktop:window:close-requested",
  );
  lifecycle.setCloseHandler(panel.webContents.id, true);
  lifecycle.close(main);
  expect(main.close).toHaveBeenCalledTimes(2);
  expect(main.preventClose).toHaveBeenCalledOnce();
  panel.close();
  expect(panel.preventClose).toHaveBeenCalledOnce();
  lifecycle.setCloseHandler(panel.webContents.id, false);
  panel.close();
  expect(panel.preventClose).toHaveBeenCalledOnce();
});

it("defers quit until all renderers can flush and drops the close handler on closed", () => {
  const { lifecycle, main, panel, send, windows } = setup();
  lifecycle.setCloseHandler(panel.webContents.id, true);
  const first = event();
  lifecycle.beforeQuit(first);
  expect(first.preventDefault).toHaveBeenCalledOnce();
  expect(main.close).toHaveBeenCalledOnce();
  expect(panel.close).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(panel, "desktop:window:close-requested");
  panel.emit("closed");
  windows.delete("panel");
  const next = event();
  lifecycle.beforeQuit(next);
  expect(next.preventDefault).not.toHaveBeenCalled();
  lifecycle.setCloseHandler(main.webContents.id, true);
  main.close();
  expect(main.preventClose).not.toHaveBeenCalled();
});

it("clears approval when the native window closes", () => {
  const { lifecycle, main } = setup();
  lifecycle.setCloseHandler(main.webContents.id, true);
  lifecycle.close(main);
  main.emit("closed");
  const replacement = testWindow(main.id);
  lifecycle.trackWindow(replacement);
  replacement.close();
  expect(replacement.preventClose).not.toHaveBeenCalled();
  lifecycle.setCloseHandler(replacement.webContents.id, true);
  replacement.close();
  expect(replacement.preventClose).toHaveBeenCalledOnce();
});

it("flushes before a single asynchronous service shutdown, then schedules a requested restart on the next quit", async () => {
  const {
    lifecycle,
    app,
    service,
    windows,
    flushStorage,
    finishRestart,
    installAndRestart,
  } = setup();
  const closing = deferred();
  const quit = deferred();
  app.quit.mockImplementation(() => quit.resolve());
  service.close.mockReturnValueOnce(closing.promise);
  const first = event();
  const repeated = event();
  lifecycle.willQuit(first);
  lifecycle.willQuit(repeated);
  expect(first.preventDefault).toHaveBeenCalledOnce();
  expect(repeated.preventDefault).toHaveBeenCalledOnce();
  expect(flushStorage).toHaveBeenCalledBefore(service.close);
  expect(service.close).toHaveBeenCalledOnce();
  expect(app.quit).not.toHaveBeenCalled();
  expect(finishRestart).not.toHaveBeenCalled();
  windows.clear();
  closing.resolve();
  await quit.promise;
  expect(app.quit).toHaveBeenCalledOnce();
  finishRestart.mockImplementationOnce((_, install) => {
    install();
    return true;
  });
  const last = event();
  lifecycle.willQuit(last);
  expect(service.close).toHaveBeenCalledOnce();
  expect(finishRestart).toHaveBeenCalledExactlyOnceWith(
    0,
    expect.any(Function),
  );
  expect(last.preventDefault).toHaveBeenCalledOnce();
  expect(installAndRestart).not.toHaveBeenCalled();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(installAndRestart).toHaveBeenCalledOnce();
});

it("avoids storage access before readiness and reports remaining windows if there is no service", () => {
  const {
    lifecycle,
    app,
    getService,
    flushStorage,
    finishRestart,
    windows,
    installAndRestart,
  } = setup();
  app.isReady.mockReturnValue(false);
  getService.mockReturnValue(undefined);
  const quit = event();
  lifecycle.willQuit(quit);
  expect(flushStorage).not.toHaveBeenCalled();
  expect(finishRestart).toHaveBeenCalledWith(
    windows.size,
    expect.any(Function),
  );
  expect(quit.preventDefault).not.toHaveBeenCalled();
  expect(installAndRestart).not.toHaveBeenCalled();
  expect(app.quit).not.toHaveBeenCalled();
});

it("allows the second quit when stopping the service reports an error", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { lifecycle, app, service } = setup();
  const failure = new Error("already gone");
  service.close.mockRejectedValueOnce(failure);
  lifecycle.willQuit(event());
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(log).toHaveBeenCalledWith(failure);
  expect(app.quit).toHaveBeenCalledOnce();
  const next = event();
  lifecycle.willQuit(next);
  expect(next.preventDefault).not.toHaveBeenCalled();
  expect(service.close).toHaveBeenCalledOnce();
});

it.each([
  "SIGTERM",
  "SIGINT",
])("%s suppresses service and startup dialogs even while renderers delay shutdown", (signal) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { lifecycle, app, signals, main, showErrorBox } = setup();
  lifecycle.setCloseHandler(main.webContents.id, true);
  signals.emit(signal);
  expect(lifecycle.terminationRequested).toBe(true);
  expect(app.quit).toHaveBeenCalledOnce();
  lifecycle.beforeQuit(event());
  lifecycle.serviceFailed("stopped");
  lifecycle.startupFailed(new Error("cancelled"));
  expect(showErrorBox).not.toHaveBeenCalled();
});

it("shows errors during normal operation and suppresses them once quitting", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { lifecycle, app, showErrorBox } = setup();
  lifecycle.serviceFailed("service exited");
  expect(showErrorBox).toHaveBeenCalledWith(
    `${PRODUCT_NAME} service stopped`,
    expect.stringContaining("service exited"),
  );
  expect(app.quit).not.toHaveBeenCalled();
  lifecycle.startupFailed(new Error("missing binary"));
  expect(showErrorBox).toHaveBeenCalledWith(
    `${PRODUCT_NAME} could not start`,
    "missing binary",
  );
  expect(app.quit).toHaveBeenCalledOnce();
  lifecycle.beforeQuit(event());
  lifecycle.serviceFailed("stopping");
  lifecycle.startupFailed("already closing");
  expect(showErrorBox).toHaveBeenCalledTimes(2);
});
