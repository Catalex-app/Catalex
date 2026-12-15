import { hostInvoke } from "./bridge";
import type {
  ReleaseUpdate,
  UpdateCheckResult,
  UpdateSnapshot,
} from "../../../update-types";

export type Update = ReleaseUpdate;

export function getReleaseNotes(launch = false) {
  return hostInvoke<string | null | undefined>(
    "desktop:updater:notes",
    { launch },
    "desktop:updater:notes",
  );
}

export function downloadUpdate() {
  return hostInvoke<UpdateSnapshot | undefined>(
    "desktop:updater:download",
    undefined,
    "desktop:updater:download",
  );
}
export function restartForUpdate() {
  return hostInvoke<void>(
    "desktop:updater:restart",
    undefined,
    "desktop:updater:restart",
  );
}

export class UpdateUnavailableError extends Error {}

export async function getUpdateState(): Promise<UpdateSnapshot> {
  return hostInvoke("desktop:updater:state");
}

export async function requestUpdateCheck(): Promise<UpdateSnapshot> {
  return hostInvoke("desktop:updater:check");
}

export async function check(force = false): Promise<Update | null> {
  if (window.catalex) {
    const state = await requestUpdateCheck();
    if (state.status === "unavailable")
      throw new UpdateUnavailableError(state.message);
    if (state.status === "error") throw new Error(state.message);
    return state.update;
  }
  const result = await hostInvoke<UpdateCheckResult>(
    "desktop:updater:check",
    { force },
    "desktop:updater:check",
  );
  if (result && "unavailable" in result)
    throw new UpdateUnavailableError(result.message);
  return result;
}
