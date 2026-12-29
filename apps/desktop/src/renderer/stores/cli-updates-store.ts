import { PROVIDER_SETUP_STORES } from "./provider-stores";
import { toast } from "sonner";
import { HARNESSES, PROVIDER_ORDER } from "@/lib/agent-harness";
import { invoke } from "@/lib/desktop/core";
import {
  createPanelStore,
  getPanelWindowSession,
} from "@/lib/panel-window-runtime";
import { compareStamps, nextStamp, type SyncStamp } from "./provider-sync";
import { useSettingsStore } from "./settings-store";

export const CLI_PROVIDERS = PROVIDER_ORDER.filter(
  (provider) => provider !== "antigravity",
);
export type CliProvider = (typeof CLI_PROVIDERS)[number];

interface CliInfo {
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  canUpdateInApp: boolean;
  updateCommand: string;
  installMethod:
    | "manual"
    | "npm"
    | "claude-native"
    | "homebrew-formula"
    | "homebrew-cask";
}

interface CliState extends CliInfo {
  binaryPath: string | null;
  updating: boolean;
  updateError: string | null;
}

type UpdatesStore = Record<CliProvider, CliState> & {
  checkUpdates: (options?: { force?: boolean }) => Promise<void>;
  updateProvider: (provider: CliProvider) => Promise<void>;
};

const empty: CliState = {
  binaryPath: null,
  installedVersion: null,
  latestVersion: null,
  updateAvailable: false,
  canUpdateInApp: false,
  updateCommand: "",
  installMethod: "manual",
  updating: false,
  updateError: null,
};

export function cliVersion(version: string | null) {
  if (!version) return "";
  const numeric = version.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0];
  return numeric ? `v${numeric}` : version;
}

export async function copyUpdateCommand(command: string) {
  try {
    await navigator.clipboard.writeText(command);
    return true;
  } catch {
    toast.error("Could not copy the update command");
    return false;
  }
}

const channel =
  typeof window !== "undefined" &&
  "BroadcastChannel" in window &&
  window.BroadcastChannel.prototype instanceof window.EventTarget &&
  !getPanelWindowSession()
    ? new window.BroadcastChannel("catalex-cli-updates")
    : null;

type Change = {
  provider: CliProvider;
  stamp: SyncStamp;
  patch: Partial<CliState>;
};

// A slow registry response must never replace a newer check or reset an update in progress.
const lastChecks = new Map<CliProvider, SyncStamp>();
function apply({ provider, stamp, patch }: Change) {
  const current = useCliUpdatesStore.getState()[provider];
  if ("installedVersion" in patch) {
    const previous = lastChecks.get(provider);
    if (previous && compareStamps(stamp, previous) < 0) return false;
    lastChecks.set(provider, stamp);
    if (
      !patch.updateAvailable ||
      patch.binaryPath !== current.binaryPath ||
      patch.installedVersion !== current.installedVersion
    ) {
      patch.updateError = null;
    }
  }
  useCliUpdatesStore.setState({ [provider]: { ...current, ...patch } });
  return true;
}

function publish(
  provider: CliProvider,
  patch: Partial<CliState>,
  stamp = nextStamp(),
) {
  const change = { provider, stamp, patch };
  if (apply(change)) channel?.postMessage(change);
}

if (channel)
  channel.onmessage = ({ data }: MessageEvent<Change>) => apply(data);
if (import.meta.hot) import.meta.hot.dispose(() => channel?.close());

const create = createPanelStore("cli-updates");
export const useCliUpdatesStore = create<UpdatesStore>((_set, get) => ({
  claude: empty,
  codex: empty,
  pi: empty,
  checkUpdates: async ({ force = false } = {}) => {
    const enabled = useSettingsStore.getState().enabledProviders;
    const inputs: Partial<
      Record<CliProvider, { version: string; binaryPath: string | null }>
    > = {};
    for (const provider of CLI_PROVIDERS) {
      const { status, version, binaryPath } =
        PROVIDER_SETUP_STORES[provider].getState();
      if (enabled[provider] && status === "ready" && version?.trim()) {
        inputs[provider] = { version, binaryPath };
      }
    }
    if (!Object.keys(inputs).length) return;
    const stamp = nextStamp();
    try {
      const results = await invoke<Partial<Record<CliProvider, CliInfo>>>(
        "check_cli_updates",
        { providers: inputs, force },
      );
      for (const provider of CLI_PROVIDERS) {
        const input = inputs[provider];
        const result = results[provider];
        const current = PROVIDER_SETUP_STORES[provider].getState();
        if (
          !input ||
          !result ||
          current.version !== input.version ||
          current.binaryPath !== input.binaryPath
        )
          continue;
        publish(provider, { ...result, binaryPath: input.binaryPath }, stamp);
      }
    } catch {
      // Registry access is optional. Never block setup or surface a network error.
    }
  },
  updateProvider: async (provider) => {
    const setup = PROVIDER_SETUP_STORES[provider];
    const { binaryPath, status } = setup.getState();
    if (status !== "ready" || get()[provider].updating) return;
    const previousVersion = setup.getState().version?.trim() ?? null;
    publish(provider, { updating: true, updateError: null });
    try {
      await invoke("update_cli_provider", { provider, binaryPath });
      if (provider === "codex") {
        await PROVIDER_SETUP_STORES.codex
          .getState()
          .checkStatus({ force: true, forceModelRefresh: true });
      } else {
        await setup.getState().checkStatus({ force: true });
      }
      await get().checkUpdates({ force: false });
      const nextVersion = setup.getState().version?.trim() ?? null;
      const refreshed = get()[provider];
      const version = cliVersion(nextVersion);
      if (refreshed.updateAvailable && nextVersion === previousVersion) {
        publish(provider, {
          updating: false,
          updateError: `Update finished, but ${HARNESSES[provider].label} is still ${version || "on the previous version"}.`,
        });
        return;
      }
      publish(provider, { updating: false });
      toast.success(
        `${HARNESSES[provider].label} updated${version ? ` to ${version}` : ""}`,
      );
    } catch (error) {
      publish(provider, {
        updating: false,
        updateError: error instanceof Error ? error.message : String(error),
      });
    }
  },
}));

export function useAvailableCliUpdate(provider: CliProvider | "antigravity") {
  const info = useCliUpdatesStore((s) =>
    provider === "antigravity" ? null : s[provider],
  );
  if (provider === "antigravity" || !info?.updateAvailable) return null;
  const current = PROVIDER_SETUP_STORES[provider].getState();
  return current.status === "ready" &&
    current.binaryPath === info.binaryPath &&
    current.version?.trim() === info.installedVersion
    ? info
    : null;
}
