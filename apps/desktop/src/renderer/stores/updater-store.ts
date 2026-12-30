import { toast } from "sonner";
import { create } from "zustand";
import { useSettingsStore } from "./settings-store";
import {
  check,
  UpdateUnavailableError,
  type Update,
  getUpdateState,
  requestUpdateCheck,
  downloadUpdate,
  restartForUpdate,
} from "@/lib/desktop/updater";
import { open } from "@/lib/desktop/shell";

import { shallow } from "zustand/shallow";
import {
  skippedVersions,
  type DownloadProgress,
  type UpdateSnapshot,
} from "../../update-types";

export type UpdateStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "up-to-date" }
  | { state: "skipped"; version: string }
  | { state: "unavailable"; message: string }
  | {
      state: "available";
      mode: Update["mode"];
      version: string;
      notes?: string;
      error?: string;
    }
  | ({ state: "downloading" } & DownloadProgress)
  | { state: "ready" }
  | { state: "error"; message: string };

interface UpdaterState {
  status: UpdateStatus;
  update: Update | null;
  checking: boolean;
  expiresAt: number;
  generation: number;
  revision: number;
  acceptSnapshot: (snapshot: UpdateSnapshot) => void;
  checkForUpdate: (force?: boolean) => Promise<void>;
  skipUpdate: () => void;
  openRelease: () => Promise<void>;
  installUpdate: () => Promise<void>;
}

let downloadToast: ReturnType<typeof toast.info> | undefined;

// Renderer mirror of the main-process service. Views only observe this state.
export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  status: { state: "idle" },
  update: null,
  checking: false,
  expiresAt: 0,
  generation: 0,
  revision: -1,
  acceptSnapshot(snapshot) {
    if (snapshot.revision < get().revision) return;
    const update = snapshot.update;
    const status: UpdateStatus =
      snapshot.download === "downloaded"
        ? { state: "ready" }
        : snapshot.download
          ? { state: "downloading", ...snapshot.download }
          : snapshot.status === "ready"
            ? update
              ? {
                  state: "available",
                  mode: update.mode,
                  version: update.version,
                  notes: update.body,
                  error: snapshot.downloadError,
                }
              : { state: "up-to-date" }
            : snapshot.status === "idle"
              ? { state: snapshot.checking ? "checking" : "idle" }
              : {
                  state: snapshot.status,
                  message: snapshot.message ?? "Could not check for updates.",
                };
    set({
      status,
      update,
      checking: snapshot.checking,
      revision: snapshot.revision,
    });
  },
  async checkForUpdate(force = true) {
    const previous = get();
    if (["downloading", "ready"].includes(previous.status.state)) return;
    if (window.catalex) {
      set({ checking: true });
      try {
        get().acceptSnapshot(await requestUpdateCheck());
      } catch (error) {
        set({
          checking: false,
          status: {
            state: "error",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
      return;
    }
    // Browser fixtures simulate a host check; native scheduling belongs to main.
    if (!force && (previous.checking || Date.now() < previous.expiresAt))
      return;
    const generation = previous.generation + 1;
    set({
      checking: true,
      generation,
      ...(previous.status.state === "idle"
        ? { status: { state: "checking" } as UpdateStatus }
        : {}),
    });
    try {
      const update = await check(force);
      if (generation !== get().generation) return;
      set({
        update,
        checking: false,
        expiresAt: Date.now() + 5 * 60_000,
        status: update
          ? {
              state: "available",
              mode: update.mode,
              version: update.version,
              notes: update.body,
            }
          : { state: "up-to-date" },
      });
    } catch (error) {
      if (generation !== get().generation) return;
      set({
        checking: false,
        expiresAt: Date.now() + 60_000,
        status: {
          state:
            error instanceof UpdateUnavailableError ? "unavailable" : "error",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  },
  skipUpdate() {
    const update = get().update;
    if (update) useSettingsStore.getState().skipUpdateVersion(update.version);
  },
  async openRelease() {
    const update = get().update;
    if (!update) return;
    try {
      await open(update.releaseUrl);
    } catch (error) {
      set({
        status: {
          state: "error",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  },
  async installUpdate() {
    const update = get().update;
    if (!update) return;
    try {
      if (update.mode === "manual") {
        await open(update.releaseUrl);
        return;
      }
      if (get().status.state === "ready") await restartForUpdate();
      else {
        // Only the initiating window receives the result. Snapshots also replay on startup.
        if (downloadToast !== undefined) toast.dismiss(downloadToast);
        const result = await downloadUpdate();
        if (result?.downloadError)
          downloadToast = toast.info(
            "Update download failed. Try again later.",
          );
      }
    } catch (error) {
      set({
        status: {
          state: "error",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  },
}));

let connection: Promise<void> | undefined;
let unlisten: (() => void) | undefined;

/** Subscribe before reading so a result arriving during bootstrap cannot be lost. */
export function initializeUpdater(): Promise<void> {
  if (!window.catalex) return Promise.resolve();
  if (connection) return connection;
  const stopUpdates = window.catalex.listen(
    "desktop:updater:changed",
    (snapshot) => {
      useUpdaterStore.getState().acceptSnapshot(snapshot as UpdateSnapshot);
    },
  );
  const stopSettings = useSettingsStore.subscribe((next, previous) => {
    if (
      next.autoDownloadUpdates !== previous.autoDownloadUpdates ||
      (next.skippedUpdateVersions !== previous.skippedUpdateVersions &&
        !shallow(skippedVersions(next), skippedVersions(previous)))
    )
      void window.catalex?.invoke("desktop:updater:preferences");
  });
  unlisten = () => {
    stopSettings();
    stopUpdates();
  };
  connection = getUpdateState()
    .then((snapshot) => {
      useUpdaterStore.getState().acceptSnapshot(snapshot);
    })
    .catch((error) => {
      useUpdaterStore.setState({
        checking: false,
        status: {
          state: "error",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    });
  return connection;
}

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    unlisten?.();
    connection = undefined;
  });
