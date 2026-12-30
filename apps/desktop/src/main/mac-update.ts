import { execFile } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { promisify } from "node:util";
import { app, autoUpdater as nativeUpdater } from "electron";
import {
  autoUpdater,
  CancellationToken,
  type ProgressInfo,
} from "electron-updater";
import { gt, valid } from "semver";
import { RELEASES, macArtifact } from "./release-updates";
import type { ReleaseUpdate } from "../update-types";

let signature: Promise<boolean> | undefined;

export function signedMacBuild() {
  return (signature ??= verifyMacBuild());
}

async function verifyMacBuild() {
  if (
    !app.isPackaged ||
    process.env.CATALEX_DEV_URL ||
    process.platform !== "darwin" ||
    process.arch !== "arm64"
  )
    return false;
  try {
    // Apple's Developer ID intermediate and Developer ID Application leaf.
    await promisify(execFile)(
      "/usr/bin/codesign",
      [
        "--verify",
        "-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
        path.resolve(process.execPath, "../../.."),
      ],
      { timeout: 15_000 },
    );
    return true;
  } catch {
    return false;
  }
}

export async function downloadMacUpdate(
  update: ReleaseUpdate,
  progress: (percent: number, remainingSeconds?: number) => void,
) {
  if (
    update.mode !== "automatic" ||
    !gt(update.version, app.getVersion()) ||
    !update.releaseUrl.startsWith(RELEASES + "tag/")
  )
    throw new Error("Unexpected release");
  const tag = update.releaseUrl.slice((RELEASES + "tag/").length);
  if (valid(decodeURIComponent(tag)) !== update.version)
    throw new Error("Invalid tag");
  autoUpdater.logger = null;
  autoUpdater.autoDownload = false;
  // Let downloadUpdate resolve when the ZIP proxy is ready. Otherwise it
  // holds a shared promise until Squirrel fetches it, blocking retries on stalls.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.setFeedURL({
    provider: "generic",
    url: RELEASES + "download/" + tag + "/",
    channel: "latest",
  });
  const result = await autoUpdater.checkForUpdates();
  const base = macArtifact(update.version);
  const zip = base + ".zip";
  const info = result?.updateInfo;
  if (
    !result?.isUpdateAvailable ||
    info?.version !== update.version ||
    !Array.isArray(info.files) ||
    !info.files.some(
      (file) => file.url === zip && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512),
    )
  )
    throw new Error("Unexpected update metadata");
  // Only the selected release's relative archive may reach the generic provider.
  if (
    info.files.filter((file) => file.url === zip).length !== 1 ||
    info.files.some((file) => file.url !== zip && file.url !== base + ".dmg") ||
    "packages" in info
  )
    throw new Error("Unexpected update files");

  const token = new CancellationToken();
  const started = Date.now();
  let remaining: number | undefined;
  const timer = setTimeout(() => token.cancel(), 60_000);
  const onProgress = ({
    percent,
    total,
    transferred,
    bytesPerSecond,
  }: ProgressInfo) => {
    timer.refresh();
    const estimate = (total - transferred) / bytesPerSecond;
    if (
      Date.now() - started < 1000 ||
      !Number.isFinite(estimate) ||
      estimate <= 0
    )
      remaining = undefined;
    else if (
      remaining === undefined ||
      estimate < remaining ||
      estimate >= remaining + 60
    )
      remaining = estimate;
    progress(percent, remaining);
  };
  autoUpdater.on("download-progress", onProgress);
  try {
    // Bound the wait even if the underlying download is slow to acknowledge cancellation.
    await token.createPromise((resolve, reject) => {
      autoUpdater.downloadUpdate(token).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    autoUpdater.removeListener("download-progress", onProgress);
  }

  // Squirrel has no cancellation token or progress events. Allow five minutes
  // for the local copy, unpack and signature check on slow disks.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5 * 60_000);
  try {
    const verified = once(nativeUpdater, "update-downloaded", {
      signal: controller.signal,
    });
    await Promise.all([
      verified,
      Promise.resolve().then(() => nativeUpdater.checkForUpdates()),
    ]);
    autoUpdater.autoInstallOnAppQuit = true;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export function installAndRestart() {
  autoUpdater.quitAndInstall();
}
