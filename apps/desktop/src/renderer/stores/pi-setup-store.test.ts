import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { useSettingsStore } from "./settings-store";
import { usePiSetupStore } from "./pi-setup-store";

beforeEach(() => {
  useSettingsStore.setState({
    piBinaryPath: "",
    piConfigDirectory: "",
    piBinaryPaths: null,
    piConfigDirectories: null,
    defaultPiModel: "",
  });
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "check_pi_status")
      return { installed: true, version: "1.2.0" };
    if (command === "list_pi_models")
      return [
        { id: "model", provider: "test", name: "Model", reasoning: true },
      ];
    return undefined;
  });
});
afterEach(() => useSettingsStore.getState().setProviderEnabled("pi", false));

describe("Pi setup", () => {
  it("shares the initial probe with synchronous settings subscribers through discovery", async ({
    onTestFinished,
  }) => {
    let finish!: (models: unknown[]) => void;
    vi.mocked(invoke)
      .mockClear()
      .mockResolvedValueOnce({
        installed: true,
        binary_path: "/auto/pi",
        config_directory: "/auto/config",
      })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
    const { checkStatus } = usePiSetupStore.getState();
    let subscriberCheck: Promise<void> | undefined;
    onTestFinished(
      useSettingsStore.subscribe((state, previous) => {
        if (state.piBinaryPath !== previous.piBinaryPath)
          subscriberCheck = checkStatus();
      }),
    );
    useSettingsStore.getState().setProviderEnabled("pi", true);
    const first = checkStatus();
    const settled = vi.fn();
    void first.then(settled);
    expect(checkStatus()).toBe(first);
    await vi.waitFor(() => expect(subscriberCheck).toBeDefined());
    expect(subscriberCheck).toBe(first);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("loading"),
    );
    expect(settled).not.toHaveBeenCalled();
    expect(useSettingsStore.getState()).toMatchObject({
      piBinaryPaths: ["/auto/pi"],
      piConfigDirectories: ["/auto/config"],
    });
    expect(checkStatus()).toBe(first);
    finish([{ id: "model", provider: "test" }]);
    await first;
    expect(vi.mocked(invoke).mock.calls).toEqual([
      [
        "check_pi_status",
        { piConfig: { binaryPath: "", configDirectory: "" } },
      ],
      [
        "list_pi_models",
        {
          piConfig: { binaryPath: "/auto/pi", configDirectory: "/auto/config" },
        },
      ],
    ]);
    expect(usePiSetupStore.getState().modelsStatus).toBe("ready");
  });

  it("automatically rechecks a binary changed synchronously during detection", async ({
    onTestFinished,
  }) => {
    const detected = {
      installed: true,
      binary_path: "/auto/pi",
      config_directory: "/auto/config",
    };
    const replacement = {
      piConfig: { binaryPath: "/other/pi", configDirectory: "/auto/config" },
    };
    const models = [{ id: "other", provider: "test" }];
    vi.mocked(invoke)
      .mockClear()
      .mockResolvedValueOnce(detected)
      .mockResolvedValueOnce({ ...detected, binary_path: "/other/pi" })
      .mockResolvedValueOnce(models);
    onTestFinished(
      useSettingsStore.subscribe((state, previous) => {
        if (previous.piBinaryPath === "" && state.piBinaryPath === "/auto/pi")
          useSettingsStore.getState().setPiBinaryPath("/other/pi");
      }),
    );

    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState()).toMatchObject({
        status: "ready",
        binaryPath: "/other/pi",
        modelsStatus: "ready",
        models,
      }),
    );
    expect(vi.mocked(invoke).mock.calls).toEqual([
      [
        "check_pi_status",
        { piConfig: { binaryPath: "", configDirectory: "" } },
      ],
      ["check_pi_status", replacement],
      ["list_pi_models", replacement],
    ]);
  });

  it.each([
    "binary",
    "config",
    "force",
    "re-enable",
  ])("supersedes an in-flight Pi check on %s", async (change) => {
    const settings = useSettingsStore.getState();
    vi.mocked(invoke)
      .mockClear()
      .mockResolvedValueOnce({ installed: true, version: "obsolete" });
    settings.setProviderEnabled("pi", true);
    const { checkStatus } = usePiSetupStore.getState();
    const old = checkStatus();
    if (change === "binary") settings.setPiBinaryPath("/new/pi");
    if (change === "config") settings.setPiConfigDirectory("/new/config");
    if (change === "re-enable") {
      settings.setProviderEnabled("pi", false);
      settings.setProviderEnabled("pi", true);
    }
    const fresh = checkStatus({ force: change === "force" });
    expect(fresh).not.toBe(old);
    await Promise.all([old, fresh]);
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
      "check_pi_status",
      "check_pi_status",
      "list_pi_models",
    ]);
    expect(usePiSetupStore.getState().version).toBe("1.2.0");
  });

  it("invalidates a pending probe after removing the last config folder", async () => {
    const settings = useSettingsStore.getState();
    settings.setPiConfigDirectory("/config");
    vi.mocked(invoke).mockClear();
    settings.setProviderEnabled("pi", true);
    const old = usePiSetupStore.getState().checkStatus();
    settings.removePiConfigDirectory("/config");
    await old;
    expect(usePiSetupStore.getState()).toMatchObject({
      status: "not-installed",
      error: "Add a Pi config folder to continue.",
      models: [],
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("preserves a model hydrated with its configuration instead of writing a blank default back", async () => {
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("ready"),
    );
    localStorage.setItem(
      "catalex-settings",
      JSON.stringify({
        version: 26,
        state: {
          enabledProviders: { claude: true, codex: true, pi: true },
          piBinaryPath: "/other-window/pi",
          piBinaryPaths: ["/other-window/pi"],
          piConfigDirectory: "/other-window/config",
          piConfigDirectories: ["/other-window/config"],
          defaultPiModel: '["test","chosen"]',
        },
      }),
    );
    await useSettingsStore.persist.rehydrate();
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("ready"),
    );
    expect(useSettingsStore.getState().defaultPiModel).toBe(
      '["test","chosen"]',
    );
    expect(
      JSON.parse(localStorage.getItem("catalex-settings")!).state
        .defaultPiModel,
    ).toBe('["test","chosen"]');
    useSettingsStore.getState().setProviderEnabled("pi", false);
    useSettingsStore.getState().setPiConfigDirectory("/new-config");
    expect(useSettingsStore.getState().defaultPiModel).toBe("");
    useSettingsStore.getState().setDefaultPiModel("chosen-after-config");
    useSettingsStore.getState().setPiConfigDirectory("/new-config");
    expect(useSettingsStore.getState().defaultPiModel).toBe(
      "chosen-after-config",
    );
  });
  it("does not probe an opted-out installation", async () => {
    useSettingsStore.getState().setProviderEnabled("pi", false);
    vi.mocked(invoke).mockClear();
    await usePiSetupStore.getState().checkStatus();
    await usePiSetupStore.getState().refreshModels();
    expect(invoke).not.toHaveBeenCalled();
  });
  it("discovers configured models after enabling Pi", async () => {
    useSettingsStore.getState().setDefaultPiModel("default");
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("ready"),
    );
    expect(usePiSetupStore.getState().models[0].provider).toBe("test");
    expect(usePiSetupStore.getState().version).toBe("1.2.0");
    expect(useSettingsStore.getState().defaultPiModel).toBe('["test","model"]');
  });
  it("explains how to configure an installation without available models", async () => {
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "check_pi_status" ? { installed: true } : [],
    );
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("error"),
    );
    expect(usePiSetupStore.getState().modelsError).toContain(
      "Configure Pi in your terminal",
    );
  });
  it("ignores model discovery that finishes after Pi is disabled", async () => {
    let resolve!: (models: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "check_pi_status"
        ? { installed: true }
        : new Promise((done) => {
            resolve = done;
          }),
    );
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("loading"),
    );
    useSettingsStore.getState().setProviderEnabled("pi", false);
    resolve([{ id: "model", provider: "test" }]);
    await new Promise((done) => setTimeout(done, 0));
    expect(usePiSetupStore.getState().status).toBe("disabled");
    expect(usePiSetupStore.getState().models).toEqual([]);
  });
  it("uses selected paths and ignores stale discovery across configuration switches", async () => {
    let resolveOld!: (models: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "check_pi_status") {
        const config = args?.piConfig as {
          binaryPath: string;
          configDirectory: string;
        };
        return {
          installed: true,
          version: "1.2.0",
          binary_path: config.binaryPath || "/auto/bin/pi",
          config_directory: config.configDirectory || "/auto/config",
        };
      }
      if (command === "list_pi_models") {
        const config = args?.piConfig as { configDirectory: string };
        if (config.configDirectory !== "/config two")
          return new Promise((done) => {
            resolveOld = done;
          });
        return [
          { id: "new", provider: "selected", name: "New", reasoning: true },
        ];
      }
    });
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() => expect(resolveOld).toBeDefined());
    useSettingsStore.getState().setPiBinaryPath("/custom bin/pi");
    useSettingsStore.getState().setPiConfigDirectory("/config two");
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().models[0]?.id).toBe("new"),
    );
    expect(invoke).toHaveBeenCalledWith("list_pi_models", {
      piConfig: {
        binaryPath: "/custom bin/pi",
        configDirectory: "/config two",
      },
    });
    expect(useSettingsStore.getState().defaultPiModel).toBe(
      '["selected","new"]',
    );
    resolveOld([{ id: "old", provider: "stale" }]);
    await new Promise((done) => setTimeout(done, 0));
    expect(usePiSetupStore.getState().models[0].id).toBe("new");
    expect(usePiSetupStore.getState().configDirectory).toBe("/config two");
  });
  it("ignores a stale version result and restores automatic paths", async () => {
    let resolveOld!: (status: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const config = args?.piConfig as { binaryPath: string };
      if (command === "check_pi_status" && config.binaryPath === "/slow/pi") {
        return new Promise((done) => {
          resolveOld = done;
        });
      }
      if (command === "check_pi_status")
        return {
          installed: true,
          version: "1.2.0",
          binary_path: "/auto/pi",
          config_directory: "/home/.pi/agent",
        };
      return [
        { id: "auto", provider: "auto", name: "Automatic", reasoning: false },
      ];
    });
    useSettingsStore.getState().setPiBinaryPath("/slow/pi");
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() => expect(resolveOld).toBeDefined());
    useSettingsStore.getState().setPiBinaryPath("");
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().modelsStatus).toBe("ready"),
    );
    resolveOld({ installed: false, error: "Old error" });
    await new Promise((done) => setTimeout(done, 0));
    expect(usePiSetupStore.getState().status).toBe("ready");
    expect(usePiSetupStore.getState().binaryPath).toBe("/auto/pi");
    expect(usePiSetupStore.getState().error).toBeNull();
  });
  it("does not redetect choices after the last entry is removed", async () => {
    useSettingsStore.getState().setPiBinaryPath("/saved/pi");
    useSettingsStore.getState().setPiConfigDirectory("/saved/config");
    useSettingsStore.getState().setProviderEnabled("pi", true);
    await vi.waitFor(() =>
      expect(usePiSetupStore.getState().status).toBe("ready"),
    );
    useSettingsStore.getState().removePiBinaryPath("/saved/pi");
    vi.mocked(invoke).mockClear();
    await usePiSetupStore.getState().checkStatus();
    await usePiSetupStore.getState().refreshModels();
    expect(invoke).not.toHaveBeenCalled();
    expect(usePiSetupStore.getState().version).toBeNull();
    expect(usePiSetupStore.getState().models).toEqual([]);
    expect(usePiSetupStore.getState().error).toContain("Add a Pi installation");
  });
});
