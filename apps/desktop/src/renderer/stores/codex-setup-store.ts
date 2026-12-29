import {
  createPanelStore,
  getPanelWindowSession,
} from "@/lib/panel-window-runtime";
import { connectProviderSync } from "./provider-sync";
import { useSettingsStore } from "./settings-store";
import { invoke } from "@/lib/desktop/core";

interface CodexStatus {
  installed: boolean;
  authenticated: boolean;
  binary_path: string | null;
  version: string | null;
  account_label: string | null;
}

export interface CodexModelInfo {
  model: string;
  display_name: string;
  description: string;
  supported_reasoning_efforts: Array<{
    value: string;
    description: string;
  }>;
  default_reasoning_effort: string;
  is_default: boolean;
}

type SetupStatus =
  | "disabled"
  | "checking"
  | "not-installed"
  | "not-authenticated"
  | "ready"
  | "error";

type StepStatus = "pending" | "active" | "complete" | "error";

interface StepInfo {
  id: string;
  label: string;
  status: StepStatus;
}

interface CodexSetupState {
  status: SetupStatus;
  isLoggingIn: boolean;
  error: string | null;
  version: string | null;
  binaryPath: string | null;
  accountLabel: string | null;
  models: CodexModelInfo[];
  modelsStatus: "idle" | "loading" | "ready" | "error";
  modelsError: string | null;
  loginSteps: StepInfo[];
  checkStatus: (options?: {
    force?: boolean;
    forceModelRefresh?: boolean;
  }) => Promise<void>;
  refreshModels: (options?: { force?: boolean }) => Promise<void>;
  login: () => Promise<void>;
  _advanceLoginStep: (stepId: string) => void;
  _failCurrentLoginStep: (error: string) => void;
  _finishLogin: (success: boolean) => void;
}

const LOGIN_STEPS: StepInfo[] = [
  { id: "opening-browser", label: "Opening browser", status: "pending" },
  { id: "waiting-auth", label: "Waiting for sign-in", status: "pending" },
  { id: "complete", label: "Authenticated", status: "pending" },
];

const STEP_ORDER_LOGIN = ["opening-browser", "waiting-auth", "complete"];

let statusGeneration = 0;
let inFlightStatus: {
  generation: number;
  forceModelRefresh: boolean;
  promise: Promise<void>;
} | null = null;
let discoveryGeneration = 0;
let modelDiscoveryRequest: Promise<CodexModelInfo[]> | null = null;

function discoverCodexModels(force: boolean): Promise<CodexModelInfo[]> {
  if (force || !modelDiscoveryRequest) {
    const pending = force
      ? invoke<CodexModelInfo[]>("list_codex_models", { forceRefresh: true })
      : invoke<CodexModelInfo[]>("list_codex_models");
    modelDiscoveryRequest = pending;
    const clear = () => {
      if (modelDiscoveryRequest === pending) modelDiscoveryRequest = null;
    };
    void pending.then(clear, clear);
  }
  return modelDiscoveryRequest;
}

function advanceSteps(steps: StepInfo[], targetId: string): StepInfo[] {
  const targetIdx = STEP_ORDER_LOGIN.indexOf(targetId);
  return steps.map((step) => {
    const thisIdx = STEP_ORDER_LOGIN.indexOf(step.id);
    if (thisIdx < targetIdx && step.status !== "error") {
      return { ...step, status: "complete" as const };
    }
    if (step.id === targetId) {
      return { ...step, status: "active" as const };
    }
    return step;
  });
}

const emptySetup = {
  version: null,
  binaryPath: null,
  accountLabel: null,
  error: null,
  models: [],
  modelsStatus: "idle",
  modelsError: null,
} satisfies Partial<CodexSetupState>;

const create = createPanelStore("codex");
export const useCodexSetupStore = create<CodexSetupState>((set, get) => ({
  status: "checking",
  isLoggingIn: false,
  ...emptySetup,
  loginSteps: [],

  checkStatus: ({ force = false, forceModelRefresh = false } = {}) => {
    if (!useSettingsStore.getState().enabledProviders.codex) {
      statusGeneration++;
      inFlightStatus = null;
      discoveryGeneration++;
      modelDiscoveryRequest = null;
      sync.publish({ ...emptySetup, status: "disabled" });
      return Promise.resolve();
    }
    // A status-only recheck must not displace the updater's forced discovery.
    if (
      !forceModelRefresh &&
      inFlightStatus &&
      inFlightStatus.generation === statusGeneration &&
      (!force || inFlightStatus.forceModelRefresh)
    )
      return inFlightStatus.promise;

    const request = ++statusGeneration;
    const probe = async (): Promise<void> => {
      const token = sync.start();
      set({ status: "checking", error: null });
      try {
        const result = await invoke<CodexStatus>("check_codex_status");
        if (
          request !== statusGeneration ||
          !useSettingsStore.getState().enabledProviders.codex
        )
          return;
        if (!result.installed) {
          sync.publish({ ...emptySetup, status: "not-installed" }, token);
          return;
        }
        if (!result.authenticated) {
          sync.publish(
            {
              ...emptySetup,
              status: "not-authenticated",
              version: result.version,
              binaryPath: result.binary_path ?? null,
              accountLabel: result.account_label,
            },
            token,
          );
          return;
        }
        const binaryPath = result.binary_path ?? null;
        const published = sync.publish(
          {
            error: null,
            status: "ready",
            version: result.version,
            binaryPath,
            accountLabel: result.account_label,
          },
          token,
        );
        // A newer ready status can still carry the pre-update catalog.
        const current = get();
        if (
          published ||
          (forceModelRefresh &&
            current.status === "ready" &&
            current.version === result.version &&
            current.binaryPath === binaryPath)
        ) {
          await get().refreshModels({ force: forceModelRefresh });
        }
      } catch (err: any) {
        if (
          request !== statusGeneration ||
          !useSettingsStore.getState().enabledProviders.codex
        )
          return;
        sync.publish(
          {
            ...emptySetup,
            status: "error",
            error: err?.message || String(err),
          },
          token,
        );
      }
    };
    const pending = {
      generation: request,
      forceModelRefresh,
      promise: probe().finally(() => {
        if (inFlightStatus === pending) inFlightStatus = null;
      }),
    };
    inFlightStatus = pending;
    return pending.promise;
  },

  refreshModels: async ({ force = true } = {}) => {
    if (!useSettingsStore.getState().enabledProviders.codex) {
      discoveryGeneration++;
      modelDiscoveryRequest = null;
      sync.publish({ ...emptySetup, status: "disabled" });
      return;
    }
    const request = ++discoveryGeneration;
    const token = sync.start();
    set({ modelsStatus: "loading", modelsError: null });
    try {
      const models = (await discoverCodexModels(force)).filter(
        (model) =>
          Boolean(model.model?.trim()) &&
          model.supported_reasoning_efforts.length > 0,
      );
      if (
        request !== discoveryGeneration ||
        !useSettingsStore.getState().enabledProviders.codex
      )
        return;
      if (models.length === 0) {
        throw new Error("Codex returned no available models.");
      }
      sync.publish(
        {
          models,
          modelsStatus: "ready",
          modelsError: null,
        },
        token,
      );
    } catch (err: any) {
      if (
        request !== discoveryGeneration ||
        !useSettingsStore.getState().enabledProviders.codex
      )
        return;
      sync.publish(
        {
          models: [],
          modelsStatus: "error",
          modelsError: err?.message || String(err),
        },
        token,
      );
    }
  },

  login: async () => {
    if (!useSettingsStore.getState().enabledProviders.codex) {
      set({ status: "disabled" });
      return;
    }
    const initialSteps = LOGIN_STEPS.map((step, index) => ({
      ...step,
      status: (index === 0 ? "active" : "pending") as StepStatus,
    }));

    set({
      isLoggingIn: true,
      error: null,
      loginSteps: initialSteps,
    });

    try {
      await invoke("login_codex");
    } catch (err: any) {
      set({
        isLoggingIn: false,
        status: "error",
        error: err?.message || String(err),
      });
    }
  },

  _advanceLoginStep: (stepId) => {
    set((state) => ({
      loginSteps: advanceSteps(state.loginSteps, stepId),
    }));
  },

  _failCurrentLoginStep: (error) => {
    set((state) => ({
      loginSteps: state.loginSteps.map((step) =>
        step.status === "active" ? { ...step, status: "error" as const } : step,
      ),
      error,
    }));
  },

  _finishLogin: (success) => {
    if (success) {
      const store = get();
      store._advanceLoginStep("complete");
      setTimeout(() => {
        set((state) => ({
          isLoggingIn: false,
          loginSteps: state.loginSteps.map((step) => ({
            ...step,
            status: "complete" as const,
          })),
        }));
        void get().checkStatus({ force: true });
      }, 500);
    } else {
      const store = get();
      store._failCurrentLoginStep(
        "Authentication failed. If the browser didn't open, try `codex login` in your terminal.",
      );
      set({ isLoggingIn: false, status: "error" });
    }
  },
}));

const sync = connectProviderSync<CodexSetupState>("codex", useCodexSetupStore);

if (!getPanelWindowSession()) {
  const unsubscribeProviderSetting = useSettingsStore.subscribe(
    (state, previous) => {
      if (state.enabledProviders.codex === previous.enabledProviders.codex)
        return;
      void useCodexSetupStore.getState().checkStatus();
    },
  );

  if (import.meta.hot) import.meta.hot.dispose(unsubscribeProviderSetting);
}
