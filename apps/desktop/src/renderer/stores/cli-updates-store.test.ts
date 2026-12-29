import { beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { invoke } from "@/lib/desktop/core";
import { useClaudeSetupStore } from "./claude-setup-store";
import { cliVersion, useCliUpdatesStore } from "./cli-updates-store";
import { useCodexSetupStore } from "./codex-setup-store";
import { usePiSetupStore } from "./pi-setup-store";
import { useSettingsStore } from "./settings-store";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const channel = vi.hoisted(() => {
  const updates = { postMessage: vi.fn(), receive: (_data: unknown) => {} };
  vi.stubGlobal(
    "BroadcastChannel",
    class extends EventTarget {
      constructor(readonly name: string) {
        super();
        if (name === "catalex-cli-updates")
          updates.receive = (data) => this.onmessage?.({ data });
      }
      onmessage?: (event: { data: unknown }) => void;
      postMessage(data: unknown) {
        if (this.name === "catalex-cli-updates")
          updates.postMessage(structuredClone(data));
      }
      close() {}
    },
  );
  return updates;
});

const codex = {
  installedVersion: "codex-cli 0.179.0",
  latestVersion: "0.180.0",
  updateAvailable: true,
  updateCommand: "brew upgrade --cask codex",
  canUpdateInApp: true,
  installMethod: "homebrew-cask",
};
const binaryPath = "/opt/homebrew/bin/codex";
const state = useCliUpdatesStore.getState;

beforeEach(() => {
  useSettingsStore.setState({
    enabledProviders: {
      claude: true,
      codex: true,
      pi: false,
      antigravity: true,
    },
  });
  useClaudeSetupStore.setState({
    status: "not-authenticated",
    version: "1.0.0",
  });
  usePiSetupStore.setState({ status: "ready", version: "1.6.0" });
  useCodexSetupStore.setState({
    status: "ready",
    version: codex.installedVersion,
    binaryPath,
  });
  useCliUpdatesStore.setState(useCliUpdatesStore.getInitialState());
  vi.mocked(invoke).mockReset();
  vi.clearAllMocks();
});

it("checks only enabled, ready, versioned CLIs and stays quiet offline", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ codex });
  await state().checkUpdates({ force: true });
  expect(invoke).toHaveBeenCalledWith("check_cli_updates", {
    providers: { codex: { version: codex.installedVersion, binaryPath } },
    force: true,
  });
  expect(state().codex).toMatchObject(codex);
  expect(channel.postMessage).toHaveBeenCalledTimes(1);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("offline"));
  await state().checkUpdates();
  expect(state().codex.updateError).toBeNull();
  useCodexSetupStore.setState({ version: " " });
  await state().checkUpdates();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(cliVersion("2.1.355 (Claude Code)")).toBe("v2.1.355");
  expect(cliVersion("v1.6.0")).toBe("v1.6.0");
});

it("rechecks Codex, forces model discovery and clears the update in all windows", async () => {
  const model = {
    model: "new",
    supported_reasoning_efforts: [{ value: "high" }],
  };
  const updated = {
    ...codex,
    installedVersion: "codex-cli 0.180.0",
    updateAvailable: false,
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ codex })
    .mockResolvedValueOnce({ updated: true })
    .mockResolvedValueOnce({
      installed: true,
      authenticated: true,
      binary_path: binaryPath,
      version: updated.installedVersion,
    })
    .mockResolvedValueOnce([model])
    .mockResolvedValueOnce({ codex: updated });
  await state().checkUpdates();
  const request = state().updateProvider("codex");
  expect(state().codex.updating).toBe(true);
  await state().updateProvider("codex");
  await request;
  expect(vi.mocked(invoke).mock.calls.slice(1)).toEqual([
    ["update_cli_provider", { provider: "codex", binaryPath }],
    ["check_codex_status"],
    ["list_codex_models", { forceRefresh: true }],
    [
      "check_cli_updates",
      {
        providers: { codex: { version: updated.installedVersion, binaryPath } },
        force: false,
      },
    ],
  ]);
  expect(state().codex).toMatchObject({
    ...updated,
    updating: false,
    updateError: null,
  });
  expect(toast.success).toHaveBeenCalledWith("Codex updated to v0.180.0");
  expect(
    channel.postMessage.mock.calls.map(([message]) => message.patch),
  ).toMatchObject([
    codex,
    { updating: true, updateError: null },
    updated,
    { updating: false },
  ]);
});

it("shares the post-update Codex probe with a concurrent status recheck", async () => {
  const version = "codex-cli 0.180.0";
  let finishStatus!: (status: unknown) => void;
  let finishModels!: (models: unknown[]) => void;
  vi.mocked(invoke)
    .mockResolvedValueOnce({ codex })
    .mockResolvedValueOnce({ updated: true })
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishStatus = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishModels = resolve;
      }),
    )
    .mockResolvedValueOnce({
      codex: { ...codex, installedVersion: version, updateAvailable: false },
    });
  await state().checkUpdates();
  const update = state().updateProvider("codex");
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("check_codex_status"),
  );
  const recheck = useCodexSetupStore.getState().checkStatus({ force: true });
  finishStatus({
    installed: true,
    authenticated: true,
    binary_path: binaryPath,
    version,
  });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(4));
  const duringDiscovery = state().codex;
  finishModels([
    { model: "new", supported_reasoning_efforts: [{ value: "high" }] },
  ]);
  await Promise.all([update, recheck]);
  expect(duringDiscovery).toMatchObject({ updating: true, updateError: null });
  expect(vi.mocked(invoke).mock.calls.slice(2)).toEqual([
    ["check_codex_status"],
    ["list_codex_models", { forceRefresh: true }],
    [
      "check_cli_updates",
      { providers: { codex: { version, binaryPath } }, force: false },
    ],
  ]);
  expect(state().codex).toMatchObject({
    installedVersion: version,
    updating: false,
    updateError: null,
  });
});

it("supersedes a status check started during the Codex update", async () => {
  const version = "codex-cli 0.180.0";
  const status = {
    installed: true,
    authenticated: true,
    binary_path: binaryPath,
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ updated: true })
    .mockResolvedValueOnce({ ...status, version: codex.installedVersion })
    .mockResolvedValueOnce({ ...status, version })
    .mockResolvedValueOnce([
      { model: "new", supported_reasoning_efforts: [{ value: "high" }] },
    ])
    .mockResolvedValueOnce({
      codex: { ...codex, installedVersion: version, updateAvailable: false },
    });
  const update = state().updateProvider("codex");
  const automatic = useCodexSetupStore.getState().checkStatus();
  await Promise.all([update, automatic]);
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["update_cli_provider", { provider: "codex", binaryPath }],
    ["check_codex_status"],
    ["check_codex_status"],
    ["list_codex_models", { forceRefresh: true }],
    [
      "check_cli_updates",
      { providers: { codex: { version, binaryPath } }, force: false },
    ],
  ]);
  expect(useCodexSetupStore.getState().version).toBe(version);
  expect(state().codex).toMatchObject({ updating: false, updateError: null });
});

it("broadcasts an unchanged version after a successful installer exit without a success toast", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ codex })
    .mockResolvedValueOnce({ updated: true })
    .mockResolvedValueOnce({
      installed: true,
      authenticated: true,
      binary_path: binaryPath,
      version: codex.installedVersion,
    })
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ codex });
  await state().checkUpdates();
  await state().updateProvider("codex");
  expect(toast.success).not.toHaveBeenCalled();
  const patch = {
    updating: false,
    updateError: "Update finished, but Codex is still v0.179.0.",
  };
  expect(state().codex).toMatchObject({ ...codex, ...patch });
  expect(channel.postMessage).toHaveBeenLastCalledWith({
    provider: "codex",
    stamp: expect.anything(),
    patch,
  });
});

it("broadcasts failures and applies remote progress and results without echoing", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ codex })
    .mockRejectedValueOnce(new Error("brew failed"));
  await state().checkUpdates();
  await state().updateProvider("codex");
  expect(state().codex).toMatchObject({
    updating: false,
    updateError: "brew failed",
    updateAvailable: true,
  });
  const changes = channel.postMessage.mock.calls.map(([change]) => change);
  useCliUpdatesStore.setState(useCliUpdatesStore.getInitialState());
  channel.receive(changes[0]);
  expect(state().codex).toMatchObject(codex);
  channel.receive(changes[1]);
  expect(state().codex.updating).toBe(true);
  channel.receive(changes[2]);
  expect(state().codex).toMatchObject({
    updating: false,
    updateError: "brew failed",
  });
  expect(channel.postMessage).toHaveBeenCalledTimes(3);
});

it("ignores slow results after switching binaries or receiving a newer check", async () => {
  let resolve!: (value: unknown) => void;
  vi.mocked(invoke)
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce({ codex });
  const slow = state().checkUpdates();
  await state().checkUpdates({ force: true });
  resolve({ codex: { ...codex, updateAvailable: false } });
  await slow;
  expect(state().codex.updateAvailable).toBe(true);
  vi.mocked(invoke).mockResolvedValueOnce({
    codex: { ...codex, updateAvailable: false },
  });
  const another = state().checkUpdates();
  useCodexSetupStore.setState({ binaryPath: "/other/codex" });
  await another;
  expect(channel.postMessage).toHaveBeenCalledTimes(1);
});
