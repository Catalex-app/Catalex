import { useMemo } from "react";
import { HARNESSES, PROVIDER_ORDER } from "@/lib/agent-harness";
import {
  findAntigravityModel,
  groupAntigravityModels,
} from "@/lib/antigravity-models";
import { findClaudeModel } from "@/lib/claude-models";
import { findPiModel } from "@/lib/pi-models";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
import {
  useClaudeModels,
  useCodexModels,
  usePiModels,
} from "@/lib/use-agent-models";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { usePiSetupStore } from "@/stores/pi-setup-store";
import { useSettingsStore } from "@/stores/settings-store";

/**
 * Shared send-readiness state for both ChatComposer and PromptSuggestions so
 * predefined prompts enforce the same blocking checks as manual Send.
 */
export function useChatSendUnavailable() {
  const selectedProvider = useAgentChatStore((s) => s.selectedProvider);
  const selectedClaudeModel = useAgentChatStore((s) => s.selectedClaudeModel);
  const selectedCodexModel = useAgentChatStore((s) => s.selectedCodexModel);
  const selectedPiModel = useAgentChatStore((s) => s.selectedPiModel);
  const isBusy = useAgentChatStore((s) => {
    const tab = s.tabs.find((item) => item.id === s.activeTabId);
    return Boolean(
      s.isStreaming || tab?.turnPhase === "starting" || tab?.isSettling,
    );
  });
  const reviewEntries = useAgentReviewQueueStore((s) => s.entries);
  const sendBlockedReason = useAgentChatStore((s) => {
    const tab = s.tabs.find((item) => item.id === s.activeTabId);
    if (s.isLeavingProject) return "Wait for the project to finish closing.";
    if (tab?.isStreaming || tab?.isSettling || tab?.turnPhase) return null;
    if (tab?.agentWorkspace && tab.agentWorkspace.status !== "active") {
      const entry = reviewEntries.find(
        (item) => item.session.sessionId === tab.agentWorkspace?.sessionId,
      );
      if (entry?.phase !== "review")
        return "This draft is waiting in the review queue or needs a source check.";
    }
    return null;
  });

  const enabledProviders = useSettingsStore((s) => s.enabledProviders);
  const antigravityModel = useSettingsStore((s) => s.antigravityModel);
  const providerDisabled = !enabledProviders[selectedProvider];
  const noProvidersEnabled = !PROVIDER_ORDER.some(
    (provider) => enabledProviders[provider],
  );
  const providerDisabledMessage = noProvidersEnabled
    ? "No AI provider enabled"
    : `${HARNESSES[selectedProvider].shortLabel} is disabled`;

  const discoveredClaudeModels = useClaudeModels();
  const claudeModelsStatus = useClaudeSetupStore((s) => s.modelsStatus);
  const claudeModelsReady = Boolean(
    findClaudeModel(discoveredClaudeModels, selectedClaudeModel),
  );

  const discoveredCodexModels = useCodexModels();
  const codexModelsStatus = useCodexSetupStore((s) => s.modelsStatus);
  const codexModelsReady = discoveredCodexModels.some(
    (model) => model.model === selectedCodexModel,
  );

  const piModelsStatus = usePiSetupStore((s) => s.modelsStatus);
  const discoveredPiModels = usePiModels();
  const piModelsReady =
    piModelsStatus === "ready" &&
    Boolean(findPiModel(discoveredPiModels, selectedPiModel));

  const antigravityStatus = useAntigravitySetupStore((s) => s.status);
  const antigravityModels = useAntigravitySetupStore((s) => s.models);
  const agyGroups = useMemo(
    () => groupAntigravityModels(antigravityModels),
    [antigravityModels],
  );
  const { group: agyGroup } = findAntigravityModel(agyGroups, antigravityModel);
  const agyModelUnavailable =
    antigravityStatus === "ready" &&
    agyGroups.length > 0 &&
    Boolean(antigravityModel) &&
    !agyGroup;

  const isAntigravity = selectedProvider === "antigravity";
  const modelSelectionBlocked = isAntigravity
    ? antigravityStatus !== "ready" || agyModelUnavailable
    : selectedProvider === "pi"
      ? !piModelsReady
      : selectedProvider === "claude"
        ? !claudeModelsReady
        : !codexModelsReady;
  const modelSendBlocked =
    modelSelectionBlocked &&
    (!isBusy || (isAntigravity && agyModelUnavailable));
  const messageSendBlocked = modelSendBlocked || Boolean(sendBlockedReason);

  const modelBlockedLabel = isAntigravity
    ? agyModelUnavailable
      ? "Choose a model"
      : antigravityStatus === "checking"
        ? "Loading models…"
        : `${HARNESSES.antigravity.shortLabel} unavailable`
    : selectedProvider === "pi"
      ? piModelsStatus === "error"
        ? "Model loading failed"
        : piModelsStatus === "ready"
          ? "Choose a model"
          : "Loading models…"
      : selectedProvider === "claude"
        ? claudeModelsStatus === "error"
          ? "Model loading failed"
          : claudeModelsStatus === "ready"
            ? "Choose a model"
            : "Loading models…"
        : codexModelsStatus === "error"
          ? "Model loading failed"
          : codexModelsStatus === "ready"
            ? "Choose a model"
            : "Loading models…";

  const unavailable = providerDisabled
    ? providerDisabledMessage
    : messageSendBlocked
      ? (sendBlockedReason ??
        (modelSendBlocked ? modelBlockedLabel : "Wait for the current action"))
      : undefined;

  return {
    sendBlockedReason,
    providerDisabled,
    noProvidersEnabled,
    providerDisabledMessage,
    modelSelectionBlocked,
    modelSendBlocked,
    messageSendBlocked,
    unavailable,
  };
}
