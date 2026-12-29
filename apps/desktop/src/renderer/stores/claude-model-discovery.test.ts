import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "./settings-store";
import { invoke } from "@/lib/desktop/core";
import { useClaudeSetupStore } from "./claude-setup-store";
import type { ClaudeModelInfo } from "@/lib/claude-models";

const model: ClaudeModelInfo = {
  value: "claude-fable-5[1m]",
  displayName: "Fable",
  description: "Fable 5 · Most capable",
};

describe("Claude model discovery", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    useClaudeSetupStore.setState({
      models: [],
      modelsStatus: "idle",
      modelsError: null,
    });
  });
  it("shares the status check through model discovery and checks again once settled", async () => {
    let finish!: (models: ClaudeModelInfo[]) => void;
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce({ installed: false });
    const { checkStatus } = useClaudeSetupStore.getState();
    const first = checkStatus();
    expect(checkStatus()).toBe(first);
    await vi.waitFor(() =>
      expect(useClaudeSetupStore.getState().modelsStatus).toBe("loading"),
    );
    expect(checkStatus()).toBe(first);
    expect(useClaudeSetupStore.getState().status).toBe("ready");
    finish([model]);
    await first;
    expect(useClaudeSetupStore.getState().models).toEqual([model]);
    await checkStatus();
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_claude_status"],
      ["list_claude_models"],
      ["check_claude_status"],
    ]);
  });

  it("supersedes an automatic check on forced refresh", async () => {
    let finish!: (status: unknown) => void;
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce([model]);
    const { checkStatus } = useClaudeSetupStore.getState();
    const old = checkStatus();
    const fresh = checkStatus({ force: true });
    await old;
    expect(checkStatus()).toBe(fresh);
    finish({ installed: true, authenticated: true, version: "new" });
    await fresh;
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_claude_status"],
      ["check_claude_status"],
      ["list_claude_models"],
    ]);
    expect(useClaudeSetupStore.getState()).toMatchObject({
      version: "new",
      models: [model],
    });
  });

  it("ignores a pre-disable result after re-enabling", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockResolvedValueOnce({ installed: false });
    const { checkStatus } = useClaudeSetupStore.getState();
    const { setProviderEnabled } = useSettingsStore.getState();
    const old = checkStatus();
    setProviderEnabled("claude", false);
    setProviderEnabled("claude", true);
    await Promise.all([old, checkStatus()]);
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["check_claude_status"],
      ["check_claude_status"],
    ]);
    expect(useClaudeSetupStore.getState().status).toBe("not-installed");
  });

  it("discovers models after authentication, including models without effort metadata", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockResolvedValueOnce([model]);
    await useClaudeSetupStore.getState().checkStatus();
    expect(invoke).toHaveBeenCalledWith("list_claude_models");
    expect(useClaudeSetupStore.getState()).toMatchObject({
      status: "ready",
      modelsStatus: "ready",
      models: [model],
    });
  });
  it("shares concurrent discoveries between mounted composers", async () => {
    let resolve!: (models: ClaudeModelInfo[]) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const first = useClaudeSetupStore.getState().refreshModels();
    const second = useClaudeSetupStore.getState().refreshModels();
    expect(invoke).toHaveBeenCalledTimes(1);
    resolve([model]);
    await Promise.all([first, second]);
    expect(useClaudeSetupStore.getState().models).toEqual([model]);
  });
  it("keeps the new discovery in flight when a pre-disable catalog arrives", async () => {
    let finish!: (models: ClaudeModelInfo[]) => void;
    let finishOld!: (models: ClaudeModelInfo[]) => void;
    vi.mocked(invoke)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve;
        }),
      )
      .mockResolvedValueOnce({ installed: true, authenticated: true })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
    const { setProviderEnabled } = useSettingsStore.getState();
    const { refreshModels, checkStatus } = useClaudeSetupStore.getState();
    const old = refreshModels();
    setProviderEnabled("claude", false);
    setProviderEnabled("claude", true);
    const fresh = checkStatus();
    await vi.waitFor(() => expect(finish).toBeDefined());
    finishOld([{ ...model, value: "stale" }]);
    await old;
    expect(useClaudeSetupStore.getState().modelsStatus).toBe("loading");
    const joined = refreshModels();
    finish([model]);
    await Promise.all([fresh, joined]);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(useClaudeSetupStore.getState().models).toEqual([model]);
  });

  it("clears stale models on failure and recovers on retry", async () => {
    useClaudeSetupStore.setState({ models: [model], modelsStatus: "ready" });
    vi.mocked(invoke).mockRejectedValueOnce("CLI unavailable");
    await useClaudeSetupStore.getState().refreshModels();
    expect(useClaudeSetupStore.getState()).toMatchObject({
      models: [],
      modelsStatus: "error",
      modelsError: "CLI unavailable",
    });
    vi.mocked(invoke).mockResolvedValueOnce([model]);
    await useClaudeSetupStore.getState().refreshModels();
    expect(useClaudeSetupStore.getState()).toMatchObject({
      models: [model],
      modelsStatus: "ready",
      modelsError: null,
    });
  });
  it("treats an empty catalogue as a recoverable error", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await useClaudeSetupStore.getState().refreshModels();
    expect(useClaudeSetupStore.getState().modelsStatus).toBe("error");
  });
});
