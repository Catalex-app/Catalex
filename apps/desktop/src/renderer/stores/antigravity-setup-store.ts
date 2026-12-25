import { invoke } from "@/lib/desktop/core";
import { createPanelStore } from "@/lib/panel-window-runtime";
import { connectProviderSync } from "./provider-sync";
import { useSettingsStore } from "./settings-store";

interface SetupState {
  status: "disabled" | "checking" | "not-installed" | "error" | "ready";
  error: string | null;
  version: string | null;
  models: Array<{ value: string; label: string }>;
  options: Array<{
    category: string;
    currentValue: string;
    options: Array<{
      value: string;
      name: string;
      description?: string;
    }>;
  }>;
  setOptions: (options: SetupState["options"]) => void;
  checkStatus: () => Promise<void>;
  refreshModels: () => Promise<void>;
}

let generation = 0;
let detectedPath: string | undefined;
export const useAntigravitySetupStore = createPanelStore(
  "antigravity",
)<SetupState>((set, get) => ({
  status: "disabled",
  version: null,
  error: null,
  models: [],
  options: [],
  setOptions: (options) => set({ options }),
  refreshModels: async () => {
    detectedPath = undefined;
    await get().checkStatus();
  },
  checkStatus: async () => {
    const { enabledProviders, antigravityBinaryPath: binaryPath } =
      useSettingsStore.getState();
    if (!enabledProviders.antigravity) {
      generation++;
      detectedPath = undefined;
      sync.publish({
        status: "disabled",
        version: null,
        error: null,
        options: [],
        models: [],
      });
      return;
    }
    if (
      detectedPath === binaryPath &&
      ["ready", "checking"].includes(get().status)
    )
      return;
    const request = ++generation;
    const token = sync.start();
    detectedPath = binaryPath;
    const current = () =>
      request === generation &&
      useSettingsStore.getState().enabledProviders.antigravity &&
      useSettingsStore.getState().antigravityBinaryPath === binaryPath;
    set({
      status: "checking",
      version: null,
      error: null,
      models: [],
      options: [],
    });
    try {
      const result = await invoke<{
        installed: boolean;
        version?: string | null;
        models: SetupState["models"];
      }>("check_antigravity_status", { binaryPath });
      if (current())
        sync.publish(
          {
            status: result.installed ? "ready" : "not-installed",
            version: result.installed ? (result.version ?? null) : null,
            error: null,
            models: result.installed ? (result.models ?? []) : [],
          },
          token,
        );
    } catch (error) {
      if (current())
        sync.publish(
          {
            status: "error",
            version: null,
            models: [],
            error: String(error),
            options: [],
          },
          token,
        );
    }
  },
}));

const sync = connectProviderSync<SetupState>(
  "antigravity",
  useAntigravitySetupStore,
  () => useSettingsStore.getState().antigravityBinaryPath,
);
