import { useAntigravitySetupStore } from "./antigravity-setup-store";
import { useClaudeSetupStore } from "./claude-setup-store";
import { useCodexSetupStore } from "./codex-setup-store";
import { usePiSetupStore } from "./pi-setup-store";
import type { ChatProvider } from "./settings-store";

interface ProviderSetupStore {
  getState: () => {
    status: string;
    version: string | null;
    checkStatus: (options?: { force?: boolean }) => Promise<void>;
    refreshModels: () => Promise<void>;
  };
  subscribe: (listener: () => void) => () => void;
}

export const PROVIDER_SETUP_STORES = {
  codex: useCodexSetupStore,
  claude: useClaudeSetupStore,
  antigravity: useAntigravitySetupStore,
  pi: usePiSetupStore,
} as const satisfies Record<ChatProvider, ProviderSetupStore>;
