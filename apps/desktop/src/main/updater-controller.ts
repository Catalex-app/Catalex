import type { BrowserWindow, WebContents } from "electron";
import { skippedVersions } from "../update-types";
import type { ReleaseUpdates } from "./release-updates";
import type { Reply } from "./service";
import type { UpdateService } from "./update-service";

interface UpdaterDependencies {
  windows: ReadonlyMap<string, BrowserWindow>;
  updateService: Pick<
    UpdateService,
    | "configure"
    | "download"
    | "requestRestart"
    | "cancelRestart"
    | "getState"
    | "check"
  >;
  releaseUpdates: Pick<ReleaseUpdates, "currentNotes">;
  readCanonicalSettings: () => Promise<string | null>;
  setSettingsSource: (source: WebContents) => void;
  quit: () => void;
  isPackaged: boolean;
  developmentUrl?: string;
  backgroundTestWindows: boolean;
  testQuery?: string;
}

export function createUpdaterController({
  windows,
  updateService,
  releaseUpdates,
  readCanonicalSettings,
  setSettingsSource,
  quit,
  isPackaged,
  developmentUrl,
  backgroundTestWindows,
  testQuery,
}: UpdaterDependencies) {
  let attemptedLaunchNotes = false;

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

  async function command(
    win: BrowserWindow,
    name: string,
  ): Promise<Reply | undefined> {
    switch (name) {
      case "desktop:updater:preferences":
        setSettingsSource(win.webContents);
        await refreshUpdateSettings();
        return { result: null };
      case "desktop:updater:download":
        return {
          result: (await refreshUpdateSettings())
            ? await updateService.download()
            : undefined,
        };
      case "desktop:updater:restart":
        updateService.requestRestart(quit);
        return { result: null };
      case "desktop:window:cancelClose":
        updateService.cancelRestart();
        return { result: null };
      case "desktop:updater:state":
        return { result: updateService.getState() };
      case "desktop:updater:notes":
        if (win !== windows.get("main") || attemptedLaunchNotes)
          return { result: undefined };
        attemptedLaunchNotes = true;
        return {
          result:
            isPackaged &&
            !developmentUrl &&
            !backgroundTestWindows &&
            !testQuery
              ? await releaseUpdates.currentNotes()
              : null,
        };
      case "desktop:updater:check":
        return { result: await updateService.check() };
    }
  }

  return { command, refreshUpdateSettings };
}
