import { afterEach, expect, it, vi } from "vitest";
import { createStore } from "zustand";

const channels: TestChannel[] = [];
class TestChannel extends EventTarget {
  constructor(readonly name: string) {
    super();
    channels.push(this);
  }
  onmessage?: (event: { data: unknown }) => void;
  postMessage = vi.fn((data: unknown) => {
    for (const channel of channels) {
      if (channel !== this && channel.name === this.name)
        channel.onmessage?.({ data: structuredClone(data) });
    }
  });
  close() {
    channels.splice(channels.indexOf(this), 1);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  channels.length = 0;
});

it("applies remote results once without starting checks, sharing session options or overriding opt-out", async () => {
  vi.stubGlobal("BroadcastChannel", TestChannel);
  const source = await import("./provider-sync");
  const sourceSettings = (await import("./settings-store")).useSettingsStore;
  sourceSettings.getState().setProviderEnabled("antigravity", true);
  vi.resetModules();
  const target = await import("./provider-sync");
  const settings = (await import("./settings-store")).useSettingsStore;
  settings.getState().setProviderEnabled("antigravity", true);
  const create = () =>
    createStore(() => ({
      status: "ready",
      version: "1",
      models: [{ value: "old" }],
      options: ["session"],
      checkStatus: vi.fn(),
    }));
  const sender = create();
  const receiver = create();
  const senderSync = source.connectProviderSync("antigravity", sender);
  target.connectProviderSync("antigravity", receiver);
  expect(channels.map((c) => c.name)).toEqual([
    "catalex-provider-sync",
    "catalex-provider-sync",
  ]);
  senderSync.publish({ version: "2", models: [{ value: "old" }] });
  expect(receiver.getState().options).toEqual(["session"]);
  senderSync.publish({ version: "3", models: [{ value: "new" }] });
  expect(receiver.getState()).toMatchObject({
    version: "3",
    models: [{ value: "new" }],
    options: [],
  });
  // Late disabled broadcast is ignored while receiver still has provider enabled.
  channels[0].postMessage({
    provider: "antigravity",
    state: { status: "disabled" },
    stamp: [Date.now() + 1_000, 99, "remote"],
  });
  expect(receiver.getState().status).toBe("ready");
  // When disabled on receiver, ready updates are ignored and disabled is applied.
  settings.getState().setProviderEnabled("antigravity", false);
  senderSync.publish({ status: "ready", version: "4" });
  expect(receiver.getState().version).toBe("3");
  sourceSettings.getState().setProviderEnabled("antigravity", false);
  senderSync.publish({ status: "disabled" });
  expect(receiver.getState().status).toBe("disabled");
  expect(receiver.getState().checkStatus).not.toHaveBeenCalled();
  expect(channels[1].postMessage).not.toHaveBeenCalled();
});

it("drops older out-of-order completions, converges concurrent checks, and rejects scope mismatches", async () => {
  vi.stubGlobal("BroadcastChannel", TestChannel);
  const windowA = await import("./provider-sync");
  const settingsA = (await import("./settings-store")).useSettingsStore;
  settingsA.getState().setProviderEnabled("pi", true);
  vi.resetModules();
  const windowB = await import("./provider-sync");
  const settings = (await import("./settings-store")).useSettingsStore;
  settings.getState().setProviderEnabled("pi", true);
  const scopeA = "/old";
  let scopeB = "/old";
  const create = () =>
    createStore(() => ({
      status: "ready",
      version: "0" as string | null,
      models: [] as Array<{ id: string }>,
    }));
  const storeA = create();
  const storeB = create();
  const syncA = windowA.connectProviderSync("pi", storeA, () => scopeA);
  const syncB = windowB.connectProviderSync("pi", storeB, () => scopeB);

  // Older request from A starts first, newer request from B starts later and finishes first.
  const olderToken = syncA.start();
  const newerToken = {
    ...syncB.start(),
    stamp: [olderToken.stamp[0] + 10, 1, "peer-b"] as const,
  };
  expect(
    syncB.publish(
      { status: "ready", version: "2", models: [{ id: "v2" }] },
      newerToken,
    ),
  ).toBe(true);
  expect(storeA.getState().version).toBe("2");
  expect(
    syncA.publish(
      { status: "not-installed", version: null, models: [] },
      olderToken,
    ),
  ).toBe(false);
  expect(storeA.getState().version).toBe("2");
  expect(storeB.getState().version).toBe("2");

  // Same-millisecond concurrent completions with delayed cross-delivery converge on one winner.
  const sameMs = olderToken.stamp[0] + 15;
  const queued: Array<{ from: TestChannel; data: unknown }> = [];
  for (const ch of channels) {
    ch.postMessage = vi.fn((data: unknown) => {
      queued.push({ from: ch, data: structuredClone(data) });
    });
  }
  syncA.publish(
    { status: "ready", version: "from-a" },
    { stamp: [sameMs, 1, "win-a"], scope: scopeA },
  );
  syncB.publish(
    { status: "ready", version: "from-b" },
    { stamp: [sameMs, 1, "win-b"], scope: scopeB },
  );
  for (const { from, data } of queued) {
    for (const ch of channels) {
      if (ch !== from && ch.name === from.name) ch.onmessage?.({ data });
    }
  }
  expect(storeA.getState().version).toBe("from-b");
  expect(storeB.getState().version).toBe("from-b");

  // Scope mismatch rejects broadcasts for an outdated binary/config folder.
  scopeB = "/new";
  const stalePathToken = {
    stamp: [sameMs + 20, 2, "win-a"] as const,
    scope: "/old",
  };
  channels[1].onmessage?.({
    data: {
      provider: "pi",
      state: { models: [{ id: "from-old" }] },
      stamp: stalePathToken.stamp,
      scope: stalePathToken.scope,
    },
  });
  expect(storeB.getState().models).toEqual([{ id: "v2" }]);
});
