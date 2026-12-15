import { execFileSync } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { app, autoUpdater as nativeUpdater } from "electron";
import { autoUpdater } from "electron-updater";
import { gt, valid } from "semver";
import { RELEASES, macArtifact } from "./release-updates";
import type { ReleaseUpdate } from "../update-types";

export function signedMacBuild() {
  if (
    !app.isPackaged ||
    process.env.CATALEX_DEV_URL ||
    process.platform !== "darwin" ||
    process.arch !== "arm64"
  )
    return false;
  try {
    // Apple's Developer ID intermediate and Developer ID Application leaf.
    execFileSync(
      "/usr/bin/codesign",
      [
        "--verify",
        "-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
        path.resolve(process.execPath, "../../.."),
      ],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}

export async function downloadMacUpdate(
  update: ReleaseUpdate,
  progress: (percent: number) => void,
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
  autoUpdater.autoInstallOnAppQuit = true;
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

  const onProgress = ({ percent }: { percent: number }) => progress(percent);
  autoUpdater.on("download-progress", onProgress);
  // electron-updater emits update-downloaded when its proxy is ready.
  // Squirrel still has to fetch and verify the signed application.
  const controller = new AbortController();
  const verified = once(nativeUpdater, "update-downloaded", {
    signal: controller.signal,
  });
  try {
    await Promise.all([autoUpdater.downloadUpdate(), verified]);
  } finally {
    autoUpdater.removeListener("download-progress", onProgress);
    controller.abort();
  }
}

export function installAndRestart() {
  autoUpdater.quitAndInstall();
}
