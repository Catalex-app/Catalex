import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "./settings-store";
import { invoke } from "@/lib/desktop/core";
import { useCodexSetupStore, type CodexModelInfo } from "./codex-setup-store";
import { nextStamp } from "./provider-sync";

const channel = vi.hoisted(() => {
  const provider = { postMessage: vi.fn(), receive: (_data: unknown) => {} };
  vi.stubGlobal(
    "BroadcastChannel",
    class extends EventTarget {
      constructor(name: string) {
        super();
        if (name === "catalex-provider-sync")
          provider.receive = (data) => this.onmessage?.({ data });
      }
      onmessage?: (event: { data: unknown }) => void;
      postMessage = provider.postMessage;
      close() {}
    },
  );
  return provider;
});
const { postMessage } = channel;

const model: CodexModelInfo = {
  model: "gpt-6-astra",
  display_name: "GPT-6 Astra",
  description: "Available model",
  supported_reasoning_efforts: [{ value: "high", description: "High" }],
  default_reasoning_effort: "high",
  is_default: true,
};

describe("Codex model discovery", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    postMessage.mockClear();
    useCodexSetupStore.setState({
      models: [],
      modelsStatus: "idle",
      modelsError: null,
    });
  });

  it("shares the status check through model discovery and checks again once settled", async () => {
    let finish!: (models: CodexModelInfo[]) => void;
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce({ installed: false });
    const { checkStatus } = useCodexSetupStore.getState();
    const first = checkStatus();
    expect(checkStatus()).toBe(first);
    await vi.waitFor(() =>
      expect(useCodexSetupStore.getState().modelsStatus).toBe("loading"),
    );
    expect(checkStatus()).toBe(first);
    expect(useCodexSetupStore.getState().status).toBe("ready");
    finish([model]);
    await first;
    expect(useCodexSetupStore.getState().models).toEqual([model]);
    await checkStatus();
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_codex_status"],
      ["list_codex_models"],
      ["check_codex_status"],
    ]);
  });

  it.each([
    { force: true, forceModelRefresh: true },
    { forceModelRefresh: true },
  ])("supersedes an automatic check on forced discovery with %o", async (options) => {
    let finish!: (status: unknown) => void;
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce([model]);
    const { checkStatus } = useCodexSetupStore.getState();
    const old = checkStatus();
    const fresh = checkStatus(options);
    await old;
    expect(checkStatus()).toBe(fresh);
    finish({ installed: true, authenticated: true, version: "new" });
    await fresh;
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_codex_status"],
      ["check_codex_status"],
      ["list_codex_models", { forceRefresh: true }],
    ]);
    expect(useCodexSetupStore.getState()).toMatchObject({
      version: "new",
      models: [model],
    });
  });

  it.each([
    ["ready", "v2", "/bin/codex", true],
    ["ready", "v3", "/bin/codex", false],
    ["ready", "v2", "/other/codex", false],
    ["not-authenticated", "v2", "/bin/codex", false],
    ["error", "v2", "/bin/codex", false],
  ] as const)("handles a newer %s broadcast for %s at %s during forced discovery", async (status, version, binaryPath, refresh) => {
    const stale = { ...model, model: "old" };
    useCodexSetupStore.setState({ version: "v1", models: [stale] });
    let finish!: (status: unknown) => void;
    vi.mocked(invoke)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce([model]);
    const pending = useCodexSetupStore.getState().checkStatus({
      force: true,
      forceModelRefresh: true,
    });
    channel.receive({
      provider: "codex",
      stamp: nextStamp(),
      state: { status, version, binaryPath, accountLabel: "remote" },
    });
    finish({
      installed: true,
      authenticated: true,
      version: "v2",
      binary_path: "/bin/codex",
      account_label: "local",
    });
    await pending;
    expect(useCodexSetupStore.getState()).toMatchObject({
      status,
      version,
      binaryPath,
      accountLabel: "remote",
    });
    if (!refresh) {
      expect(vi.mocked(invoke).mock.calls).toEqual([["check_codex_status"]]);
      return;
    }
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_codex_status"],
      ["list_codex_models", { forceRefresh: true }],
    ]);
    expect(useCodexSetupStore.getState().models).toEqual([model]);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        state: { models: [model], modelsStatus: "ready", modelsError: null },
      }),
    );
  });

  it("ignores a pre-disable result after re-enabling", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockResolvedValueOnce({ installed: false });
    const { checkStatus } = useCodexSetupStore.getState();
    const { setProviderEnabled } = useSettingsStore.getState();
    const old = checkStatus();
    setProviderEnabled("codex", false);
    setProviderEnabled("codex", true);
    await Promise.all([old, checkStatus()]);
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_codex_status"],
      ["check_codex_status"],
    ]);
    expect(useCodexSetupStore.getState().status).toBe("not-installed");
  });

  it("keeps automatic discovery compatible and forces direct retries", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({
        installed: true,
        authenticated: true,
        version: "v2",
      })
      .mockResolvedValue([model]);
    await useCodexSetupStore.getState().checkStatus();
    expect(invoke).toHaveBeenNthCalledWith(2, "list_codex_models");
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        state: expect.objectContaining({ status: "ready", version: "v2" }),
      }),
    );
    await useCodexSetupStore.getState().refreshModels();
    expect(invoke).toHaveBeenLastCalledWith("list_codex_models", {
      forceRefresh: true,
    });
  });

  it("publishes forced results and ignores an older in-flight catalog", async () => {
    let resolve!: (models: CodexModelInfo[]) => void;
    vi.mocked(invoke)
      .mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      )
      .mockResolvedValueOnce([model]);
    const first = useCodexSetupStore.getState().refreshModels({ force: false });
    await useCodexSetupStore.getState().refreshModels({ force: true });
    expect(invoke).toHaveBeenLastCalledWith("list_codex_models", {
      forceRefresh: true,
    });
    resolve([{ ...model, model: "obsolete" }]);
    await first;
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        state: { models: [model], modelsStatus: "ready", modelsError: null },
      }),
    );
    expect(useCodexSetupStore.getState().models).toEqual([model]);
  });

  it("reports the underlying error and clears stale models", async () => {
    useCodexSetupStore.setState({ models: [model], modelsStatus: "ready" });
    vi.mocked(invoke).mockRejectedValueOnce(
      "Codex did not discover Catalex's built-in skill.",
    );
    await useCodexSetupStore.getState().refreshModels();
    expect(useCodexSetupStore.getState()).toMatchObject({
      models: [],
      modelsStatus: "error",
      modelsError: "Codex did not discover Catalex's built-in skill.",
    });
  });

  it.each([
    { models: [] },
    { models: [{ ...model, supported_reasoning_efforts: [] }] },
  ])("reports an empty usable catalog as an error: $models", async ({
    models,
  }) => {
    vi.mocked(invoke).mockResolvedValueOnce(models);
    await useCodexSetupStore.getState().refreshModels();
    expect(useCodexSetupStore.getState()).toMatchObject({
      models: [],
      modelsStatus: "error",
      modelsError: "Codex returned no available models.",
    });
  });

  it("retries successfully without retaining an old error", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Discovery failed"));
    await useCodexSetupStore.getState().refreshModels();
    vi.mocked(invoke).mockResolvedValueOnce([model]);
    await useCodexSetupStore.getState().refreshModels();
    expect(useCodexSetupStore.getState()).toMatchObject({
      models: [model],
      modelsStatus: "ready",
      modelsError: null,
    });
  });
});
