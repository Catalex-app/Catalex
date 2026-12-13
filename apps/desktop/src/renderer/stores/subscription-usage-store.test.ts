import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import { useSettingsStore } from "./settings-store";
import {
  requestSubscriptionUsage,
  startSubscriptionUsage,
  useUsageStore,
} from "./subscription-usage-store";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
  useUsageStore.setState({}, true);
});

it("shows a cached reply while refreshing and accepts a newer event before a late reply", async () => {
  const reply = {
    provider: "codex",
    binaryPath: "",
    usage: { rateLimits: { primary: { usedPercent: 20 } } },
    readAt: 1,
    revision: 3,
    refreshing: true,
    stale: true,
  };
  vi.mocked(invoke).mockResolvedValue(reply);
  await requestSubscriptionUsage("codex");
  expect(invoke).toHaveBeenCalledWith("subscription_usage", {
    provider: "codex",
    binaryPath: "",
    maxAgeSeconds: 300,
  });
  const current = () => useUsageStore.getState().codex;
  expect(current()?.windows[0].remainingText).toBe("80% left");
  expect(current()?.refreshing).toBe(true);
  const [event, callback] = vi
    .mocked(listen)
    .mock.calls.find(([name]) => name === "subscription-usage-updated")!;
  callback({
    event,
    id: 1,
    payload: { ...reply, revision: 4, refreshing: false, error: true },
  });
  expect(current()?.windows[0].remainingText).toBe("80% left");
  expect(current()?.refreshing).toBe(false);
  const pending = requestSubscriptionUsage("codex", true);
  callback({
    event,
    id: 1,
    payload: {
      ...reply,
      revision: 6,
      refreshing: false,
      readAt: 2,
      usage: { rateLimits: { primary: { usedPercent: 40 } } },
    },
  });
  await pending;
  expect(invoke).toHaveBeenLastCalledWith("subscription_usage", {
    provider: "codex",
    binaryPath: "",
    maxAgeSeconds: 0,
  });
  expect(current()?.windows[0].remainingText).toBe("60% left");
  expect(current()?.readAt).toBe(2);
  expect(current()?.refreshing).toBe(false);
});

it("checks enabled readers once after launch and again on focus", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("catalex", { windowId: "main" });
  const previous = useSettingsStore.getState().enabledProviders;
  useSettingsStore.setState({
    enabledProviders: {
      claude: false,
      codex: true,
      pi: true,
      antigravity: false,
    },
  });
  const stop = startSubscriptionUsage();
  try {
    await vi.advanceTimersByTimeAsync(600000);
    expect(invoke).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.mocked(invoke).mock.calls).toEqual(
      Array(2).fill([
        "subscription_usage",
        { provider: "codex", binaryPath: "", maxAgeSeconds: 300 },
      ]),
    );
  } finally {
    stop?.();
    useSettingsStore.setState({ enabledProviders: previous });
  }
});
