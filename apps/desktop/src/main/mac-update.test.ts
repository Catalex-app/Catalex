import { EventEmitter } from "node:events";
import { afterEach, beforeEach, it, vi, expect } from "vitest";
import { downloadMacUpdate } from "./mac-update";
import { ReleaseUpdates } from "./release-updates";
import { UpdateService } from "./update-service";

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  check: vi.fn(),
  download: vi.fn(),
  feed: vi.fn(),
}));
vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));
vi.mock("electron", async () => ({
  app: { isPackaged: true, getVersion: () => "1.0.0" },
  autoUpdater: Object.assign(new (await import("node:events")).EventEmitter(), {
    checkForUpdates: vi.fn(),
  }),
}));
vi.mock("electron-updater", async (importOriginal) => ({
  CancellationToken: (await importOriginal<typeof import("electron-updater")>())
    .CancellationToken,
  autoUpdater: Object.assign(new (await import("node:events")).EventEmitter(), {
    checkForUpdates: mocks.check,
    downloadUpdate: mocks.download,
    setFeedURL: mocks.feed,
  }),
}));
import { autoUpdater as native } from "electron";
import { autoUpdater } from "electron-updater";
const release = {
  mode: "automatic" as const,
  version: "1.1.0",
  releaseUrl: "https://github.com/Catalex-app/Catalex/releases/tag/v1.1.0",
};
const file = {
  url: "Catalex-1.1.0-arm64.zip",
  sha512: Buffer.alloc(64).toString("base64"),
};
const events = autoUpdater as unknown as EventEmitter;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.download.mockResolvedValue([]);
  mocks.check.mockResolvedValue({
    isUpdateAvailable: true,
    updateInfo: { version: release.version, files: [file] },
  });
});
function loadMacUpdate(settings = {}) {
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    arch: "arm64",
    env: {},
    ...settings,
  });
  vi.resetModules();
  return import("./mac-update");
}

it.each([
  null,
  new Error("invalid signature"),
])("shares a lazy codesign verdict for %s", async (error) => {
  const { signedMacBuild } = await loadMacUpdate();
  expect(mocks.execFile).not.toHaveBeenCalled();
  const pending = signedMacBuild();
  expect(signedMacBuild()).toBe(pending);
  expect(mocks.execFile).toHaveBeenCalledOnce();
  const [binary, args, options, finish] = mocks.execFile.mock.calls[0];
  expect(binary).toBe("/usr/bin/codesign");
  expect(args[0]).toBe("--verify");
  expect(options.timeout).toBe(15_000);
  finish(error);
  await expect(pending).resolves.toBe(!error);
  await expect(signedMacBuild()).resolves.toBe(!error);
  expect(mocks.execFile).toHaveBeenCalledOnce();
});

it("falls back to manual updates and allows rechecks after codesign times out", async () => {
  const { signedMacBuild } = await loadMacUpdate();
  mocks.execFile.mockImplementationOnce((_file, _args, { timeout }, finish) =>
    setTimeout(() => finish(new Error("codesign timed out")), timeout),
  );
  const assets = [file.url, "Catalex-1.1.0-arm64.dmg", "latest-mac.yml"].map(
    (name) => ({ name, state: "uploaded", size: 1 }),
  );
  const fetcher = vi.fn(async () =>
    Response.json([{ draft: false, tag_name: "v1.1.0", assets }]),
  );
  const releases = new ReleaseUpdates(
    "1.0.0",
    "darwin",
    "arm64",
    fetcher,
    15_000,
    signedMacBuild,
  );
  const service = new UpdateService(() => releases.check(true), vi.fn());
  const pending = service.check();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(service.getState().checking).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await expect(signedMacBuild()).resolves.toBe(false);
  await expect(pending).resolves.toMatchObject({
    checking: false,
    update: { mode: "manual" },
  });
  await service.check();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(mocks.execFile).toHaveBeenCalledOnce();
});

it.each([
  { platform: "linux" },
  { arch: "x64" },
  { env: { CATALEX_DEV_URL: "http://localhost" } },
])("skips codesign outside eligible builds (%j)", async (settings) => {
  const { signedMacBuild } = await loadMacUpdate(settings);
  await expect(signedMacBuild()).resolves.toBe(false);
  expect(mocks.execFile).not.toHaveBeenCalled();
});

it("pins the tag, enables install on normal quit, and waits for native verification", async () => {
  const progress = vi.fn();
  const done = vi.fn();
  const pending = downloadMacUpdate(release, progress).then(done);
  await vi.advanceTimersByTimeAsync(0);
  expect(native.checkForUpdates).toHaveBeenCalledOnce();
  expect(mocks.feed).toHaveBeenCalledWith({
    provider: "generic",
    channel: "latest",
    url: "https://github.com/Catalex-app/Catalex/releases/download/v1.1.0/",
  });
  expect(autoUpdater).toMatchObject({
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowDowngrade: false,
  });
  expect(done).not.toHaveBeenCalled();
  native.emit("update-downloaded");
  await pending;
  expect(done).toHaveBeenCalledOnce();
  expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
});
it("rejects native verification failures after transfer", async () => {
  vi.mocked(native.checkForUpdates).mockImplementationOnce(() => {
    native.emit("error", new Error("invalid signature"));
  });
  await expect(downloadMacUpdate(release, vi.fn())).rejects.toThrow(
    "invalid signature",
  );
  expect(native.listenerCount("update-downloaded")).toBe(0);
});
it("cleans up if Squirrel cannot start verification", async () => {
  vi.mocked(native.checkForUpdates).mockImplementationOnce(() => {
    throw new Error("Cannot start");
  });
  await expect(downloadMacUpdate(release, vi.fn())).rejects.toThrow(
    "Cannot start",
  );
  expect(native.listenerCount("update-downloaded")).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
it.each([
  { version: "1.2.0", files: [file] },
  {
    version: "1.1.0",
    files: [{ ...file, url: "https://example.org/other.zip" }],
  },
  { version: "1.1.0", files: [{ ...file, sha512: "" }] },
])("rejects mismatched or unsafe metadata", async (updateInfo) => {
  mocks.check.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo });
  await expect(downloadMacUpdate(release, vi.fn())).rejects.toThrow();
  expect(mocks.download).not.toHaveBeenCalled();
});
it("refuses a downgrade or a foreign release before requesting metadata", async () => {
  for (const change of [
    { version: "0.9.0" },
    { releaseUrl: "https://example.org/v1.1.0" },
  ]) {
    await expect(
      downloadMacUpdate({ ...release, ...change }, vi.fn()),
    ).rejects.toThrow();
  }
  expect(mocks.check).not.toHaveBeenCalled();
});

it("refreshes the stall deadline, cancels a silent transfer and accepts a fresh retry", async () => {
  const progress = vi.fn();
  let finish!: () => void;
  mocks.download.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const failed = expect(downloadMacUpdate(release, progress)).rejects.toThrow(
    "cancelled",
  );
  await vi.advanceTimersByTimeAsync(0);
  const token = mocks.download.mock.calls[0][0];
  const report = (bytesPerSecond: number) =>
    events.emit("download-progress", {
      percent: 42,
      total: 1000,
      transferred: 420,
      bytesPerSecond,
    });
  report(5);
  expect(progress).toHaveBeenLastCalledWith(42, undefined);
  await vi.advanceTimersByTimeAsync(59000);
  report(0);
  expect(progress).toHaveBeenLastCalledWith(42, undefined);
  report(5);
  expect(progress).toHaveBeenLastCalledWith(42, 116);
  report(4);
  expect(progress).toHaveBeenLastCalledWith(42, 116);
  await vi.advanceTimersByTimeAsync(59999);
  expect(token.cancelled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(token.cancelled).toBe(true);
  expect(events.listenerCount("download-progress")).toBe(0);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(native.checkForUpdates).not.toHaveBeenCalled();
  const retry = downloadMacUpdate(release, progress);
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.download.mock.calls[1][0].cancelled).toBe(false);
  native.emit("update-downloaded");
  await retry;
  expect(vi.getTimerCount()).toBe(0);
});
it("bounds native verification independently and ignores late completion", async () => {
  const failed = expect(downloadMacUpdate(release, vi.fn())).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(299999);
  expect(native.listenerCount("update-downloaded")).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(native.listenerCount("update-downloaded")).toBe(0);
  native.emit("update-downloaded");
  expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  const retry = downloadMacUpdate(release, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  native.emit("update-downloaded");
  await retry;
  expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
});
