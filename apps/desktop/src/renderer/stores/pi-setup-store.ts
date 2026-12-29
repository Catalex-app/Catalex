import {
  createPanelStore,
  getPanelWindowSession,
} from "@/lib/panel-window-runtime";
import { invoke } from "@/lib/desktop/core";
import { initialPiModelValue, type PiModelInfo } from "@/lib/pi-models";
import { connectProviderSync } from "./provider-sync";
import { useSettingsStore } from "./settings-store";

interface PiStatus {
  installed: boolean;
  version: string | null;
  binary_path: string | null;
  config_directory: string | null;
  error?: string | null;
}

interface PiSetupState {
  status: "disabled" | "checking" | "not-installed" | "ready" | "error";
  error: string | null;
  version: string | null;
  binaryPath: string | null;
  configDirectory: string | null;
  models: PiModelInfo[];
  modelsStatus: "idle" | "loading" | "ready" | "error";
  modelsError: string | null;
  checkStatus: (options?: { force?: boolean }) => Promise<void>;
  refreshModels: () => Promise<void>;
}

export function piConfigFromSettings(settings = useSettingsStore.getState()) {
  return {
    binaryPath: settings.piBinaryPath,
    configDirectory: settings.piConfigDirectory,
  };
}

// Every new setup check invalidates results from the previous configuration,
// including a switch away and back while an older request is still running.
let generation = 0;
let inFlightStatus: {
  scope: string;
  generation: number;
  promise: Promise<void>;
} | null = null;
let discovery: { generation: number; promise: Promise<PiModelInfo[]> } | null =
  null;
const current = (request: number) =>
  request === generation && useSettingsStore.getState().enabledProviders.pi;

const emptySetup = {
  version: null,
  binaryPath: null,
  configDirectory: null,
  error: null,
  models: [],
  modelsStatus: "idle",
  modelsError: null,
} satisfies Partial<PiSetupState>;

const create = createPanelStore("pi");
export const usePiSetupStore = create<PiSetupState>((set, get) => ({
  status: "disabled",
  ...emptySetup,
  checkStatus: ({ force = false } = {}) => {
    const settings = useSettingsStore.getState();
    if (!settings.enabledProviders.pi) {
      generation++;
      inFlightStatus = null;
      discovery = null;
      sync.publish({ ...emptySetup, status: "disabled" });
      return Promise.resolve();
    }
    if (
      settings.piBinaryPaths?.length === 0 ||
      settings.piConfigDirectories?.length === 0
    ) {
      generation++;
      inFlightStatus = null;
      discovery = null;
      sync.publish({
        ...emptySetup,
        status: "not-installed",
        error:
          settings.piBinaryPaths?.length === 0
            ? "Add a Pi installation to continue."
            : "Add a Pi config folder to continue.",
      });
      return Promise.resolve();
    }
    const scope = piScope(settings);
    if (
      !force &&
      inFlightStatus &&
      inFlightStatus.scope === scope &&
      inFlightStatus.generation === generation
    )
      return inFlightStatus.promise;

    const request = ++generation;
    const probe = async (): Promise<void> => {
      let token = sync.start();
      set({ ...emptySetup, status: "checking" });
      try {
        const result = await invoke<PiStatus>("check_pi_status", {
          piConfig: piConfigFromSettings(),
        });
        if (!current(request)) return;
        const saved = useSettingsStore.getState();
        // Seed detected choices once. An empty saved list means the user removed
        // every entry, so verification must not silently add it back.
        const detected = {
          ...(saved.piBinaryPaths === null && result.binary_path
            ? {
                piBinaryPaths: [saved.piBinaryPath || result.binary_path],
                piBinaryPath: saved.piBinaryPath || result.binary_path,
              }
            : {}),
          ...(saved.piConfigDirectories === null && result.config_directory
            ? {
                piConfigDirectories: [
                  saved.piConfigDirectory || result.config_directory,
                ],
                piConfigDirectory:
                  saved.piConfigDirectory || result.config_directory,
              }
            : {}),
        };
        if (Object.keys(detected).length) {
          // Settings subscribers can recheck synchronously during setState.
          pending.scope = piScope({ ...saved, ...detected });
          token = { ...token, scope: pending.scope };
          useSettingsStore.setState(detected);
        }
        if (!current(request)) return;
        const paths = {
          binaryPath: result.binary_path,
          configDirectory: result.config_directory,
        };
        if (!result.installed || result.error) {
          sync.publish(
            {
              ...emptySetup,
              ...paths,
              status: result.installed ? "error" : "not-installed",
              error:
                result.error ??
                "Install Pi in your terminal, then check again.",
              version: result.version,
            },
            token,
          );
          return;
        }
        if (
          sync.publish(
            {
              ...paths,
              status: "ready",
              error: null,
              version: result.version,
            },
            token,
          )
        ) {
          await get().refreshModels();
        }
      } catch (error) {
        if (!current(request)) return;
        // A catalog may have arrived from another window while checking.
        sync.publish(
          {
            status: "error",
            error: error instanceof Error ? error.message : String(error),
          },
          token,
        );
      }
    };
    const pending = {
      scope,
      generation: request,
      promise: probe().finally(() => {
        if (inFlightStatus === pending) inFlightStatus = null;
      }),
    };
    inFlightStatus = pending;
    return pending.promise;
  },
  refreshModels: async () => {
    if (!useSettingsStore.getState().enabledProviders.pi) return;
    if (
      useSettingsStore.getState().piBinaryPaths?.length === 0 ||
      useSettingsStore.getState().piConfigDirectories?.length === 0
    )
      return;
    const request = generation;
    const token = sync.start();
    set({ modelsStatus: "loading", modelsError: null });
    try {
      if (discovery?.generation !== request) {
        const pending = {
          generation: request,
          promise: invoke<PiModelInfo[]>("list_pi_models", {
            piConfig: piConfigFromSettings(),
          }),
        };
        discovery = pending;
        void pending.promise
          .finally(() => {
            if (discovery === pending) discovery = null;
          })
          .catch(() => {});
      }
      const models = (await discovery.promise).filter(
        (model) => model.id?.trim() && model.provider?.trim(),
      );
      if (!current(request)) return;
      if (!models.length)
        throw new Error(
          "No Pi models available. Configure Pi in your terminal, then check again.",
        );
      const settings = useSettingsStore.getState();
      if (!settings.defaultPiModel || settings.defaultPiModel === "default") {
        settings.setDefaultPiModel(initialPiModelValue(models));
      }
      sync.publish({ models, modelsStatus: "ready", modelsError: null }, token);
    } catch (error) {
      if (!current(request)) return;
      sync.publish(
        {
          models: [],
          modelsStatus: "error",
          modelsError: error instanceof Error ? error.message : String(error),
        },
        token,
      );
    }
  },
}));

function piScope(settings = useSettingsStore.getState()) {
  return JSON.stringify([
    settings.piBinaryPath,
    settings.piConfigDirectory,
    settings.piBinaryPaths?.length === 0,
    settings.piConfigDirectories?.length === 0,
  ]);
}

const sync = connectProviderSync<PiSetupState>("pi", usePiSetupStore, piScope);

if (!getPanelWindowSession()) {
  const unsubscribe = useSettingsStore.subscribe((state, previous) => {
    const pathsChanged =
      state.piBinaryPath !== previous.piBinaryPath ||
      state.piConfigDirectory !== previous.piConfigDirectory ||
      (state.piBinaryPaths?.length === 0) !==
        (previous.piBinaryPaths?.length === 0) ||
      (state.piConfigDirectories?.length === 0) !==
        (previous.piConfigDirectories?.length === 0);
    if (
      !pathsChanged &&
      state.enabledProviders.pi === previous.enabledProviders.pi
    )
      return;
    // Explicit path actions clear the prior model in settings-store. Hydration
    // from another window already contains its matching model selection; never
    // erase it or write a blank value back into shared application settings.
    void usePiSetupStore.getState().checkStatus();
  });
  if (import.meta.hot) import.meta.hot.dispose(unsubscribe);
}
