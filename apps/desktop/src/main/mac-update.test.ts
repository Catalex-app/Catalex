import { EventEmitter } from "node:events";
import { beforeEach, it, vi, expect } from "vitest";
import { downloadMacUpdate } from "./mac-update";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  download: vi.fn(),
  feed: vi.fn(),
}));
vi.mock("electron", async () => ({
  app: { getVersion: () => "1.0.0" },
  autoUpdater: new (await import("node:events")).EventEmitter(),
}));
vi.mock("electron-updater", async () => ({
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
beforeEach(() => {
  vi.clearAllMocks();
  mocks.check.mockResolvedValue({
    isUpdateAvailable: true,
    updateInfo: { version: release.version, files: [file] },
  });
});
it("pins the tag, enables install on normal quit, and waits for native verification", async () => {
  const progress = vi.fn();
  const done = vi.fn();
  const pending = downloadMacUpdate(release, progress).then(done);
  await vi.waitFor(() => expect(mocks.download).toHaveBeenCalledOnce());
  expect(mocks.feed).toHaveBeenCalledWith({
    provider: "generic",
    channel: "latest",
    url: "https://github.com/Catalex-app/Catalex/releases/download/v1.1.0/",
  });
  expect(autoUpdater).toMatchObject({
    autoDownload: false,
    autoInstallOnAppQuit: true,
    allowDowngrade: false,
  });
  (autoUpdater as unknown as EventEmitter).emit("download-progress", {
    percent: 77,
  });
  expect(progress).toHaveBeenCalledWith(77);
  expect(done).not.toHaveBeenCalled();
  native.emit("update-downloaded");
  await pending;
  expect(done).toHaveBeenCalledOnce();
});
it("rejects native verification failures after transfer", async () => {
  mocks.download.mockImplementationOnce(() =>
    native.emit("error", new Error("invalid signature")),
  );
  await expect(downloadMacUpdate(release, vi.fn())).rejects.toThrow(
    "invalid signature",
  );
  expect(native.listenerCount("update-downloaded")).toBe(0);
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
