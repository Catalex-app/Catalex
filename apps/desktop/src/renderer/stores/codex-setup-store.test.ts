import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { useCodexSetupStore, type CodexModelInfo } from "./codex-setup-store";

const postMessage = vi.hoisted(() => {
  const post = vi.fn();
  vi.stubGlobal(
    "BroadcastChannel",
    class extends EventTarget {
      postMessage = post;
      close() {}
    },
  );
  return post;
});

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
