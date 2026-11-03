// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReviewerAgentSelection } from "./use-reviewer-agent-selection";
import { useSettingsStore } from "@/stores/settings-store";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { usePiSetupStore } from "@/stores/pi-setup-store";
import { piModelValue } from "@/lib/pi-models";
vi.mock("@/lib/desktop/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
}));
const settings = useSettingsStore.getState();
const claude = useClaudeSetupStore.getState();
const codex = useCodexSetupStore.getState();
const pi = usePiSetupStore.getState();
let root: Root;
let selection: ReturnType<typeof useReviewerAgentSelection>;
function Harness() {
  selection = useReviewerAgentSelection();
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useSettingsStore.setState({
    ...settings,
    enabledProviders: { claude: false, codex: true, pi: false },
    defaultAgent: "codex",
    defaultCodexModel: "default",
    defaultCodexReasoningEffort: "high",
    customModels: [],
  });
  useClaudeSetupStore.setState({
    ...claude,
    checkStatus: vi.fn(),
    status: "ready",
    modelsStatus: "ready",
  });
  useCodexSetupStore.setState({
    ...codex,
    checkStatus: vi.fn(),
    status: "ready",
    modelsStatus: "ready",
    models: [
      {
        model: "discovered-model",
        display_name: "Discovered model",
        description: "Configured model",
        is_default: true,
        default_reasoning_effort: "medium",
        supported_reasoning_efforts: [
          { value: "medium", description: "Medium" },
          { value: "high", description: "High" },
        ],
      },
    ],
  });
  usePiSetupStore.setState({
    ...pi,
    checkStatus: vi.fn(),
    status: "ready",
    modelsStatus: "ready",
    models: [
      {
        provider: "local",
        id: "review-model",
        name: "Review model",
        reasoning: true,
        isDefault: true,
      },
    ],
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  useSettingsStore.setState(settings);
  useClaudeSetupStore.setState(claude);
  useCodexSetupStore.setState(codex);
  usePiSetupStore.setState(pi);
  vi.unstubAllGlobals();
});
it("resolves the shared default to the discovered Codex model and forwards explicit effort and Fast mode", () => {
  expect(selection.selection).toMatchObject({
    provider: "codex",
    model: "discovered-model",
    reasoningEffort: "high",
    fastMode: false,
  });
  act(() => selection.picker.onFastModeChange(true));
  expect(selection.selection.fastMode).toBe(true);
  expect(selection.ready).toBe(true);
});
it("uses the only enabled provider even when preferences or a previous local choice name a disabled provider", () => {
  const model = {
    provider: "local",
    id: "review-model",
    name: "Review model",
    reasoning: true,
    isDefault: true,
  };
  act(() =>
    useSettingsStore.setState({
      enabledProviders: { claude: false, codex: false, pi: true },
      piBinaryPath: "/configured/pi",
      piConfigDirectory: "/configured/state",
      defaultPiModel: "",
    }),
  );
  expect(selection.selection).toMatchObject({
    provider: "pi",
    model: piModelValue(model),
    piConfig: {
      binaryPath: "/configured/pi",
      configDirectory: "/configured/state",
    },
  });
  expect(selection.ready).toBe(true);
  act(() => selection.picker.onProviderChange("codex"));
  expect(selection.selection.provider).toBe("pi");
});
it("keeps provider execution unavailable when all providers are disabled", () => {
  act(() =>
    useSettingsStore.setState({
      enabledProviders: { claude: false, codex: false, pi: false },
    }),
  );
  expect(selection.ready).toBe(false);
  expect(selection.picker.enabledProviders).toEqual({
    claude: false,
    codex: false,
    pi: false,
  });
});

it("reports unavailable setup instead of an idle model discovery as loading", () => {
  act(() =>
    useCodexSetupStore.setState({
      status: "not-installed",
      modelsStatus: "idle",
      models: [],
      error: null,
      modelsError: null,
    }),
  );
  expect(selection.checking).toBe(false);
  expect(selection.picker.label).toBe("Codex unavailable");
  expect(selection.error).toBe("Set up Codex in Settings.");
});
