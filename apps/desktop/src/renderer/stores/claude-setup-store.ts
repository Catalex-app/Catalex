import {
  createPanelStore,
  getPanelWindowSession,
} from "@/lib/panel-window-runtime";
import { connectProviderSync } from "./provider-sync";
import { useSettingsStore } from "./settings-store";
import { invoke } from "@/lib/desktop/core";
import { sortClaudeModels, type ClaudeModelInfo } from "@/lib/claude-models";

// ─── Types ───

interface ClaudeStatus {
  installed: boolean;
  authenticated: boolean;
  binary_path: string | null;
  version: string | null;
  account_email: string | null;
  missing_git: boolean;
}

type SetupStatus =
  | "disabled"
  | "checking"
  | "missing-git"
  | "not-installed"
  | "not-authenticated"
  | "ready"
  | "error";

type StepStatus = "pending" | "active" | "complete" | "error";

export interface StepInfo {
  id: string;
  label: string;
  status: StepStatus;
}

interface ClaudeSetupState {
  status: SetupStatus;
  isInstalling: boolean;
  isLoggingIn: boolean;
  error: string | null;
  version: string | null;
  binaryPath: string | null;
  accountEmail: string | null;
  models: ClaudeModelInfo[];
  modelsStatus: "idle" | "loading" | "ready" | "error";
  modelsError: string | null;

  // Install progress
  installSteps: StepInfo[];
  installLogs: string[];
  installLogsVisible: boolean;

  // Login progress
  loginSteps: StepInfo[];

  // Actions
  checkStatus: (options?: { force?: boolean }) => Promise<void>;
  refreshModels: () => Promise<void>;
  install: () => Promise<void>;
  login: () => Promise<void>;
  toggleInstallLogs: () => void;

  // Internal helpers
  _appendInstallLog: (line: string) => void;
  _advanceInstallStep: (stepId: string) => void;
  _failCurrentStep: (error: string) => void;
  _advanceLoginStep: (stepId: string) => void;
  _failCurrentLoginStep: (error: string) => void;
  _finishInstall: (success: boolean) => void;
  _finishLogin: (success: boolean) => void;
}

// ─── Constants ───

const INSTALL_STEPS: StepInfo[] = [
  { id: "downloading", label: "Downloading Claude Code", status: "pending" },
  { id: "installing", label: "Installing CLI", status: "pending" },
  { id: "verifying", label: "Verifying installation", status: "pending" },
  { id: "complete", label: "Ready to use", status: "pending" },
];

const LOGIN_STEPS: StepInfo[] = [
  { id: "opening-browser", label: "Opening browser", status: "pending" },
  { id: "waiting-auth", label: "Waiting for sign-in", status: "pending" },
  { id: "complete", label: "Authenticated", status: "pending" },
];

const STEP_ORDER_INSTALL = [
  "downloading",
  "installing",
  "verifying",
  "complete",
];
const STEP_ORDER_LOGIN = ["opening-browser", "waiting-auth", "complete"];

function advanceSteps(
  steps: StepInfo[],
  targetId: string,
  order: string[],
): StepInfo[] {
  const targetIdx = order.indexOf(targetId);
  return steps.map((s) => {
    const thisIdx = order.indexOf(s.id);
    if (thisIdx < targetIdx && s.status !== "error") {
      return { ...s, status: "complete" as const };
    }
    if (s.id === targetId) {
      return { ...s, status: "active" as const };
    }
    return s;
  });
}

// ─── Store ───

let statusGeneration = 0;
let inFlightStatus: { generation: number; promise: Promise<void> } | null =
  null;
let modelDiscoveryGeneration = 0;
let modelDiscoveryRequest: Promise<ClaudeModelInfo[]> | null = null;

function discoverModels(): Promise<ClaudeModelInfo[]> {
  if (!modelDiscoveryRequest) {
    const pending = invoke<ClaudeModelInfo[]>("list_claude_models").finally(
      () => {
        if (modelDiscoveryRequest === pending) modelDiscoveryRequest = null;
      },
    );
    modelDiscoveryRequest = pending;
  }
  return modelDiscoveryRequest;
}

const emptySetup = {
  version: null,
  binaryPath: null,
  accountEmail: null,
  error: null,
  models: [],
  modelsStatus: "idle",
  modelsError: null,
} satisfies Partial<ClaudeSetupState>;

const create = createPanelStore("claude");
export const useClaudeSetupStore = create<ClaudeSetupState>((set, get) => ({
  status: "checking",
  isInstalling: false,
  isLoggingIn: false,
  ...emptySetup,
  installSteps: [],
  installLogs: [],
  installLogsVisible: false,

  loginSteps: [],

  checkStatus: ({ force = false } = {}) => {
    if (!useSettingsStore.getState().enabledProviders.claude) {
      statusGeneration++;
      inFlightStatus = null;
      modelDiscoveryGeneration++;
      modelDiscoveryRequest = null;
      sync.publish({ ...emptySetup, status: "disabled" });
      return Promise.resolve();
    }
    if (
      !force &&
      inFlightStatus &&
      inFlightStatus.generation === statusGeneration
    )
      return inFlightStatus.promise;

    const request = ++statusGeneration;
    const probe = async (): Promise<void> => {
      const token = sync.start();
      set({ status: "checking", error: null });
      try {
        const result = await invoke<ClaudeStatus>("check_claude_status");

        if (
          request !== statusGeneration ||
          !useSettingsStore.getState().enabledProviders.claude
        )
          return;
        // On Windows, Git for Windows is required before anything else
        if (result.missing_git) {
          sync.publish({ ...emptySetup, status: "missing-git" }, token);
          return;
        }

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
            },
            token,
          );
          return;
        }

        if (
          sync.publish(
            {
              error: null,
              status: "ready",
              version: result.version,
              binaryPath: result.binary_path ?? null,
              accountEmail: result.account_email,
            },
            token,
          )
        ) {
          await get().refreshModels();
        }
      } catch (err: any) {
        if (
          request !== statusGeneration ||
          !useSettingsStore.getState().enabledProviders.claude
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
      promise: probe().finally(() => {
        if (inFlightStatus === pending) inFlightStatus = null;
      }),
    };
    inFlightStatus = pending;
    return pending.promise;
  },

  refreshModels: async () => {
    if (!useSettingsStore.getState().enabledProviders.claude) {
      modelDiscoveryGeneration++;
      modelDiscoveryRequest = null;
      sync.publish({ ...emptySetup, status: "disabled" });
      return;
    }
    const request = ++modelDiscoveryGeneration;
    const token = sync.start();
    set({ modelsStatus: "loading", modelsError: null });
    try {
      const models = sortClaudeModels(
        (await discoverModels()).filter((model) =>
          Boolean(model.value?.trim()),
        ),
      );
      if (
        request !== modelDiscoveryGeneration ||
        !useSettingsStore.getState().enabledProviders.claude
      )
        return;
      if (!models.length)
        throw new Error(
          "Claude returned no available models. Update Claude Code and retry.",
        );
      sync.publish({ models, modelsStatus: "ready", modelsError: null }, token);
    } catch (error) {
      if (
        request !== modelDiscoveryGeneration ||
        !useSettingsStore.getState().enabledProviders.claude
      )
        return;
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

  install: async () => {
    if (!useSettingsStore.getState().enabledProviders.claude) {
      set({ status: "disabled" });
      return;
    }
    const initialSteps = INSTALL_STEPS.map((s, i) => ({
      ...s,
      status: (i === 0 ? "active" : "pending") as StepStatus,
    }));

    set({
      isInstalling: true,
      error: null,
      installSteps: initialSteps,
      installLogs: [],
      installLogsVisible: false,
    });

    try {
      // Fire-and-forget — events drive the rest
      await invoke("install_claude_cli");
    } catch (err: any) {
      set({
        isInstalling: false,
        status: "error",
        error: err?.message || String(err),
      });
    }
  },

  login: async () => {
    if (!useSettingsStore.getState().enabledProviders.claude) {
      set({ status: "disabled" });
      return;
    }
    const initialSteps = LOGIN_STEPS.map((s, i) => ({
      ...s,
      status: (i === 0 ? "active" : "pending") as StepStatus,
    }));

    set({
      isLoggingIn: true,
      error: null,
      loginSteps: initialSteps,
    });

    try {
      await invoke("login_claude");
    } catch (err: any) {
      set({
        isLoggingIn: false,
        status: "error",
        error: err?.message || String(err),
      });
    }
  },

  toggleInstallLogs: () => {
    set((state) => ({ installLogsVisible: !state.installLogsVisible }));
  },

  _appendInstallLog: (line: string) => {
    set((state) => ({
      installLogs: [...state.installLogs, line].slice(-200),
    }));
  },

  _advanceInstallStep: (stepId: string) => {
    set((state) => ({
      installSteps: advanceSteps(
        state.installSteps,
        stepId,
        STEP_ORDER_INSTALL,
      ),
    }));
  },

  _failCurrentStep: (error: string) => {
    set((state) => ({
      installSteps: state.installSteps.map((s) =>
        s.status === "active" ? { ...s, status: "error" as const } : s,
      ),
      error,
    }));
  },

  _advanceLoginStep: (stepId: string) => {
    set((state) => ({
      loginSteps: advanceSteps(state.loginSteps, stepId, STEP_ORDER_LOGIN),
    }));
  },

  _failCurrentLoginStep: (error: string) => {
    set((state) => ({
      loginSteps: state.loginSteps.map((s) =>
        s.status === "active" ? { ...s, status: "error" as const } : s,
      ),
      error,
    }));
  },

  _finishInstall: (success: boolean) => {
    if (success) {
      const store = get();
      store._advanceInstallStep("verifying");

      setTimeout(() => {
        const s = get();
        // Mark verifying complete, then complete step active
        s._advanceInstallStep("complete");

        setTimeout(() => {
          // Mark all complete
          set((state) => ({
            isInstalling: false,
            installSteps: state.installSteps.map((step) => ({
              ...step,
              status: "complete" as const,
            })),
          }));
          void get().checkStatus({ force: true });
        }, 500);
      }, 800);
    } else {
      const store = get();
      store._failCurrentStep("Installation failed. Check logs for details.");
      set({ isInstalling: false, status: "error", installLogsVisible: true });
    }
  },

  _finishLogin: (success: boolean) => {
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
        "Authentication failed. If the browser didn't open, please run 'claude auth login' in your terminal instead.",
      );
      set({ isLoggingIn: false, status: "error" });
    }
  },
}));

const sync = connectProviderSync<ClaudeSetupState>(
  "claude",
  useClaudeSetupStore,
);

if (!getPanelWindowSession()) {
  const unsubscribeProviderSetting = useSettingsStore.subscribe(
    (state, previous) => {
      if (state.enabledProviders.claude === previous.enabledProviders.claude)
        return;
      void useClaudeSetupStore.getState().checkStatus();
    },
  );

  if (import.meta.hot) import.meta.hot.dispose(unsubscribeProviderSetting);
}
