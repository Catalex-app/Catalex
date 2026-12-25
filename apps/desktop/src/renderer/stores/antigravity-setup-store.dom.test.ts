import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { useSettingsStore } from "./settings-store";
import { useAntigravitySetupStore as setup } from "./antigravity-setup-store";

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  setup.setState(setup.getInitialState());
  useSettingsStore.getState().setProviderEnabled("antigravity", true);
});

it("memoizes successful checks but refreshes the same path explicitly", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ installed: true, version: "1", models: [] })
    .mockResolvedValueOnce({ installed: true, version: "2", models: [] });
  await setup.getState().checkStatus();
  await setup.getState().checkStatus();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(setup.getState().version).toBe("1");
  await setup.getState().refreshModels();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("check_antigravity_status", {
    binaryPath: "",
  });
  expect(setup.getState().version).toBe("2");
});

it("clears the version when unavailable, missing, failed or disabled", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ installed: true })
    .mockResolvedValueOnce({ installed: false, version: "ignored" })
    .mockRejectedValueOnce(new Error("Failed"));
  for (const status of ["ready", "not-installed", "error", "disabled"]) {
    setup.setState({ version: "old" });
    if (status === "disabled")
      useSettingsStore.getState().setProviderEnabled("antigravity", false);
    await setup.getState().refreshModels();
    expect(setup.getState()).toMatchObject({ status, version: null });
  }
  expect(invoke).toHaveBeenCalledTimes(3);
});
