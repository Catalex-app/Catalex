import { useEffect, useState } from "react";
import { useSettingsStore } from "@/stores/settings-store";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { usePiSetupStore } from "@/stores/pi-setup-store";
import {
  useClaudeModels,
  useCodexModels,
  usePiModels,
} from "@/lib/use-agent-models";
import {
  claudeModelLabel,
  claudeModelEfforts,
  findClaudeModel,
} from "@/lib/claude-models";
import { formatCodexModelName } from "@/lib/codex-models";
import {
  findPiModel,
  initialPiModelValue,
  piModelValue,
  piModelLabel,
  piModelThinkingLevels,
  resolvePiThinkingLevel,
} from "@/lib/pi-models";
import type {
  ChatModelPickerProps,
  ComposerProvider,
} from "@/components/agent-chat/chat-model-picker";

export interface ReviewerAgentSelection {
  provider: ComposerProvider;
  model?: string;
  modelLabel?: string;
  reasoningEffort?: string;
  fastMode?: boolean;
  piConfig?: { binaryPath: string; configDirectory: string };
}

/** Review-local choices, initialized from shared application preferences. */
export function useReviewerAgentSelection(active = true) {
  const settings = useSettingsStore();
  const claude = useClaudeSetupStore();
  const codex = useCodexSetupStore();
  const pi = usePiSetupStore();
  const claudeModels = useClaudeModels();
  const codexModels = useCodexModels();
  const piModels = usePiModels();
  const [providerChoice, setProvider] = useState<ComposerProvider>();
  const [models, setModels] = useState<
    Partial<Record<ComposerProvider, string>>
  >({});
  const [efforts, setEfforts] = useState<
    Partial<Record<ComposerProvider, string>>
  >({});
  const [fastMode, setFastMode] = useState(false);
  const requestedProvider =
    providerChoice ??
    (settings.defaultAgent === "antigravity" ? "codex" : settings.defaultAgent);
  const provider = settings.enabledProviders[requestedProvider]
    ? requestedProvider
    : ((["codex", "claude", "pi"] as const).find(
        (provider) => settings.enabledProviders[provider],
      ) ?? requestedProvider);
  useEffect(() => {
    if (!active) return;
    if (settings.enabledProviders.claude)
      void useClaudeSetupStore.getState().checkStatus();
    if (settings.enabledProviders.codex)
      void useCodexSetupStore.getState().checkStatus();
    if (settings.enabledProviders.pi)
      void usePiSetupStore.getState().checkStatus();
  }, [active, settings.enabledProviders]);
  const requestedModel =
    models[provider] ??
    (provider === "claude"
      ? settings.defaultClaudeModel
      : provider === "pi"
        ? settings.defaultPiModel
        : settings.defaultCodexModel);
  const claudeModel =
    findClaudeModel(claudeModels, requestedModel) ??
    (!requestedModel || requestedModel === "default"
      ? (claudeModels.find((m) => m.value === "default") ?? claudeModels[0])
      : undefined);
  const codexModel =
    codexModels.find((m) => m.model === requestedModel) ??
    (!requestedModel || requestedModel === "default"
      ? (codexModels.find((m) => m.is_default) ?? codexModels[0])
      : undefined);
  const piModel = findPiModel(
    piModels,
    requestedModel || initialPiModelValue(piModels),
  );
  const model =
    provider === "claude"
      ? claudeModel?.value
      : provider === "pi"
        ? piModel
          ? piModelValue(piModel)
          : undefined
        : codexModel?.model;
  const setup = provider === "claude" ? claude : provider === "pi" ? pi : codex;
  const availableEfforts =
    provider === "claude"
      ? claudeModelEfforts(claudeModel)
      : provider === "pi"
        ? piModel?.reasoning
          ? piModelThinkingLevels(piModel)
          : []
        : (codexModel?.supported_reasoning_efforts.map((e) => e.value) ?? []);
  const requestedEffort =
    efforts[provider] ??
    (provider === "claude"
      ? settings.defaultClaudeEffortLevel
      : provider === "pi"
        ? settings.defaultPiReasoningEffort
        : settings.defaultCodexReasoningEffort);
  const effort =
    provider === "pi"
      ? (resolvePiThinkingLevel(piModel, requestedEffort) ?? requestedEffort)
      : availableEfforts.includes(requestedEffort)
        ? requestedEffort
        : provider === "codex"
          ? (codexModel?.default_reasoning_effort ??
            availableEfforts[0] ??
            requestedEffort)
          : (availableEfforts[0] ?? requestedEffort);
  const providerName =
    provider === "pi" ? "Pi" : provider === "claude" ? "Claude" : "Codex";
  const checking =
    settings.enabledProviders[provider] &&
    (setup.status === "checking" || setup.modelsStatus === "loading");
  const availability =
    !settings.enabledProviders[provider] || setup.status === "disabled"
      ? `${providerName} disabled`
      : setup.status === "not-installed"
        ? `${providerName} unavailable`
        : setup.status === "not-authenticated"
          ? `Sign in to ${providerName}`
          : setup.status === "error"
            ? `${providerName} unavailable`
            : null;
  const availabilityReason = !settings.enabledProviders[provider]
    ? "Enable an assistant in Settings."
    : setup.status === "not-installed"
      ? `Set up ${providerName} in Settings.`
      : setup.status === "not-authenticated"
        ? `Sign in to ${providerName} in Settings.`
        : availability;
  const label =
    availability ??
    (model
      ? provider === "claude"
        ? claudeModelLabel(model, claudeModels)
        : provider === "pi"
          ? piModelLabel(model, piModels)
          : formatCodexModelName(model)
      : setup.modelsStatus === "error"
        ? "Model loading failed"
        : setup.modelsStatus === "ready"
          ? "Choose a model"
          : checking
            ? "Loading models…"
            : providerName);
  const ready =
    settings.enabledProviders[provider] && setup.status === "ready" && !!model;
  const selection: ReviewerAgentSelection = {
    provider,
    model,
    reasoningEffort: availableEfforts.length ? effort : undefined,
    ...(provider === "codex" ? { fastMode } : {}),
    ...(provider === "pi"
      ? {
          piConfig: {
            binaryPath: settings.piBinaryPath,
            configDirectory: settings.piConfigDirectory,
          },
        }
      : {}),
  };
  const picker: ChatModelPickerProps = {
    provider,
    enabledProviders: settings.enabledProviders,
    ready: {
      claude: claude.status === "ready",
      codex: codex.status === "ready",
      pi: pi.status === "ready",
    },
    model: model ?? null,
    modelsStatus: setup.modelsStatus,
    label,
    blocked: !model,
    effort,
    efforts: availableEfforts,
    fastMode,
    models:
      provider === "claude"
        ? claudeModels.map((m) => ({
            id: m.value,
            name: claudeModelLabel(m.value, claudeModels),
            desc: m.description,
            modelId: m.resolvedModel || m.value,
          }))
        : provider === "pi"
          ? piModels.map((m) => ({
              id: piModelValue(m),
              name: m.name || m.id,
              desc: m.provider,
              modelId: m.id,
            }))
          : codexModels.map((m) => ({
              id: m.model,
              name: m.display_name || formatCodexModelName(m.model),
              desc: m.description,
            })),
    onProviderChange: setProvider,
    onModelChange: (value) =>
      setModels((old) => ({ ...old, [provider]: value })),
    onEffortChange: (value) =>
      setEfforts((old) => ({ ...old, [provider]: value })),
    onFastModeChange: setFastMode,
    onRefresh: () => void setup.refreshModels(),
  };
  return {
    selection: { ...selection, modelLabel: picker.label },
    picker,
    ready,
    error: setup.error ?? setup.modelsError ?? availabilityReason,
    checking,
  };
}
