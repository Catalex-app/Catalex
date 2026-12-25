import { getPanelWindowSession } from "@/lib/panel-window-runtime";
import { type ChatProvider, useSettingsStore } from "./settings-store";

// Use the window's own channel. Node's process-wide BroadcastChannel can
// otherwise leak results between unrelated DOM environments.
// Pop-outs use the opener's store and already receive its updates.
const channel =
  typeof window !== "undefined" &&
  "BroadcastChannel" in window &&
  window.BroadcastChannel.prototype instanceof window.EventTarget &&
  !getPanelWindowSession()
    ? new window.BroadcastChannel("catalex-provider-sync")
    : null;

export type SyncStamp = readonly [number, number, string];
export interface SyncToken {
  stamp: SyncStamp;
  scope?: string;
}

const origin =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
let sequence = 0;

export function nextStamp(): SyncStamp {
  return [Date.now(), ++sequence, origin];
}

export function compareStamps(a: SyncStamp, b: SyncStamp): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[2] === b[2]) return a[1] - b[1];
  return a[2] < b[2] ? -1 : 1;
}

type Snapshot = { status?: string; models?: unknown[] };
type Receiver = (state: Snapshot, stamp: SyncStamp, scope?: string) => boolean;
const listeners = new Map<ChatProvider, Receiver>();

if (channel) {
  channel.onmessage = ({
    data,
  }: MessageEvent<{
    provider: ChatProvider;
    state: Snapshot;
    stamp: SyncStamp;
    scope?: string;
  }>) => {
    listeners.get(data.provider)?.(data.state, data.stamp, data.scope);
  };
}

if (import.meta.hot) import.meta.hot.dispose(() => channel?.close());

// Publish only completed checks. Stamps prevent older slow checks from
// overwriting newer results across windows, and optional scope guards reject
// catalogs from an outdated binary or config folder.
export function connectProviderSync<
  T extends { status: string; models: unknown[] },
>(
  provider: ChatProvider,
  store: { getState(): T; setState(state: Partial<T>): void },
  currentScope?: () => string,
) {
  let lastStamp: SyncStamp | null = null;

  const apply = (
    state: Snapshot,
    stamp: SyncStamp,
    scope?: string,
  ): boolean => {
    const enabled = useSettingsStore.getState().enabledProviders[provider];
    if (state.status === "disabled" ? enabled : !enabled) return false;
    if (
      state.status !== "disabled" &&
      scope !== undefined &&
      currentScope &&
      scope !== currentScope()
    )
      return false;
    if (lastStamp && compareStamps(stamp, lastStamp) < 0) return false;
    lastStamp = stamp;
    const clearOptions =
      provider === "antigravity" &&
      state.models &&
      JSON.stringify(state.models) !== JSON.stringify(store.getState().models);
    store.setState({
      ...state,
      ...(clearOptions && { options: [] }),
    } as Partial<T>);
    return true;
  };

  listeners.set(provider, apply);

  const start = (): SyncToken => ({
    stamp: nextStamp(),
    ...(currentScope ? { scope: currentScope() } : {}),
  });

  const publish = (state: Partial<T>, token = start()): boolean => {
    if (!apply(state, token.stamp, token.scope)) return false;
    channel?.postMessage({
      provider,
      state,
      stamp: token.stamp,
      ...(token.scope !== undefined && { scope: token.scope }),
    });
    return true;
  };

  return { start, publish };
}
