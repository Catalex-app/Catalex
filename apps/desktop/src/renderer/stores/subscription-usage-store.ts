import { useEffect } from "react";
import { create } from "zustand";
import { HARNESSES } from "@/lib/agent-harness";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import {
  subscriptionWindows,
  type SubscriptionWindow,
} from "@/lib/subscription-usage";
import { type ChatProvider, useSettingsStore } from "./settings-store";

interface Snapshot {
  provider: ChatProvider;
  binaryPath: string;
  usage: unknown;
  readAt: number | null;
  refreshing: boolean;
  stale: boolean;
  revision: number;
}

type Entry = Omit<Snapshot, "usage"> & { windows: SubscriptionWindow[] };
export const useUsageStore = create<Partial<Record<ChatProvider, Entry>>>(
  () => ({}),
);

function apply(snapshot: Snapshot) {
  const { provider, binaryPath, usage, ...state } = snapshot;
  if (
    provider === "antigravity" &&
    binaryPath !== useSettingsStore.getState().antigravityBinaryPath
  )
    return;
  const previous = useUsageStore.getState()[provider];
  if (previous?.binaryPath === binaryPath && previous.revision > state.revision)
    return;
  const windows = subscriptionWindows(provider, usage);
  useUsageStore.setState({
    [provider]: {
      ...state,
      provider,
      binaryPath,
      windows:
        windows.length || previous?.binaryPath !== binaryPath
          ? windows
          : previous.windows,
    },
  });
}

let listener: Promise<unknown> | undefined;

function subscribe() {
  listener ??= listen<Snapshot>("subscription-usage-updated", ({ payload }) =>
    apply(payload),
  ).catch((error) => {
    listener = undefined;
    throw error;
  });
  return listener;
}

export async function requestSubscriptionUsage(
  provider: ChatProvider,
  manual = false,
  binaryPath = provider === "antigravity"
    ? useSettingsStore.getState().antigravityBinaryPath
    : "",
) {
  if (!HARNESSES[provider].usage) return;
  try {
    await subscribe();
    const reply = await invoke<Snapshot>("subscription_usage", {
      provider,
      maxAgeSeconds: manual ? 0 : 300,
      binaryPath,
    });
    if (reply) return apply(reply);
  } catch {
    // Transport failures must not hide the last successful reading.
  }
  if (useUsageStore.getState()[provider]?.binaryPath !== binaryPath)
    apply({
      provider,
      binaryPath,
      usage: null,
      readAt: null,
      refreshing: false,
      stale: false,
      revision: 0,
    });
}

export function useSubscriptionUsage(provider: ChatProvider, open: boolean) {
  const binaryPath = useSettingsStore((s) =>
    provider === "antigravity" ? s.antigravityBinaryPath : "",
  );
  const entry = useUsageStore((s) => s[provider]);
  useEffect(() => {
    if (open) void requestSubscriptionUsage(provider, false, binaryPath);
  }, [open, provider, binaryPath]);
  return entry?.binaryPath === binaryPath ? entry : undefined;
}

export function startSubscriptionUsage() {
  if (!window.catalex || window.catalex.backgroundTest) return;
  void subscribe().catch(() => {});
  const refresh = () => {
    const { enabledProviders } = useSettingsStore.getState();
    for (const provider of Object.keys(enabledProviders) as ChatProvider[]) {
      if (enabledProviders[provider]) void requestSubscriptionUsage(provider);
    }
  };
  const timer = window.setTimeout(refresh, 3000);
  window.addEventListener("focus", refresh);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", refresh);
  };
}
