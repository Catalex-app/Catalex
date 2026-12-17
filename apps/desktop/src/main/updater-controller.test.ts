import { expect, it, vi } from "vitest";
import { deferred, testWindow } from "./__tests__/window";
import { UpdateService } from "./update-service";
import { createUpdaterController } from "./updater-controller";

const update = {
  version: "2.0.0",
  mode: "automatic" as const,
  releaseUrl: "https://example.org/release",
};

function setup(
  launch: {
    isPackaged?: boolean;
    developmentUrl?: string;
    backgroundTestWindows?: boolean;
    testQuery?: string;
  } = {},
) {
  const main = testWindow();
  const settings = testWindow(2);
  const windows = new Map([
    ["main", main],
    ["settings", settings],
  ]);
  const readCanonicalSettings = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValue(null);
  const setSettingsSource = vi.fn();
  const quit = vi.fn();
  const currentNotes = vi.fn(async () => "Release notes");
  const check = vi.fn(async () => update);
  const transfer = vi.fn(async () => {});
  const updateService = new UpdateService(check, vi.fn(), undefined, transfer);
  const updater = createUpdaterController({
    windows,
    updateService,
    releaseUpdates: { currentNotes },
    readCanonicalSettings,
    setSettingsSource,
    quit,
    isPackaged: true,
    backgroundTestWindows: false,
    ...launch,
  });
  return {
    ...updater,
    main,
    settings,
    updateService,
    readCanonicalSettings,
    setSettingsSource,
    quit,
    currentNotes,
    check,
    transfer,
  };
}

it("reads preferences from the writer before applying automatic downloads and deduplicated skips", async () => {
  const {
    command,
    settings,
    readCanonicalSettings,
    setSettingsSource,
    updateService,
  } = setup();
  const configure = vi.spyOn(updateService, "configure");
  readCanonicalSettings.mockResolvedValue(
    JSON.stringify({
      state: {
        autoDownloadUpdates: true,
        skippedUpdateVersions: ["1.2", "", "1.2", "1.3"],
      },
    }),
  );
  await expect(
    command(settings, "desktop:updater:preferences"),
  ).resolves.toEqual({ result: null });
  expect(setSettingsSource).toHaveBeenCalledWith(settings.webContents);
  expect(setSettingsSource).toHaveBeenCalledBefore(readCanonicalSettings);
  expect(configure).toHaveBeenCalledWith(true, ["1.2", "1.3"]);
});

it("retains the last skip list and declines downloads when settings are unavailable or malformed", async () => {
  const {
    command,
    main,
    readCanonicalSettings,
    updateService,
    refreshUpdateSettings,
    transfer,
  } = setup();
  readCanonicalSettings.mockResolvedValueOnce(
    JSON.stringify({ state: { skippedUpdateVersion: update.version } }),
  );
  expect(await refreshUpdateSettings()).toBe(true);
  await command(main, "desktop:updater:check");
  const download = vi.spyOn(updateService, "download");
  readCanonicalSettings.mockRejectedValue(new Error("loading"));
  expect(await refreshUpdateSettings()).toBe(false);
  await expect(
    command(main, "desktop:updater:download"),
  ).resolves.toStrictEqual({ result: undefined });
  readCanonicalSettings.mockResolvedValue("{");
  await expect(
    command(main, "desktop:updater:download"),
  ).resolves.toStrictEqual({ result: undefined });
  expect(download).not.toHaveBeenCalled();
  await updateService.download();
  expect(transfer).not.toHaveBeenCalled();
  readCanonicalSettings.mockResolvedValue(null);
  await command(main, "desktop:updater:download");
  expect(transfer).toHaveBeenCalledOnce();
});

it("exposes explicit checks and shared state without repeating the check for a state read", async () => {
  const { command, main, settings, check } = setup();
  const reply = await command(settings, "desktop:updater:check");
  expect(reply).toMatchObject({
    result: { status: "ready", checking: false, update },
  });
  await expect(command(main, "desktop:updater:state")).resolves.toEqual(reply);
  expect(check).toHaveBeenCalledOnce();
});

it("reserves the one launch notes attempt for main before awaiting the response", async () => {
  const { command, main, settings, currentNotes } = setup();
  const gate = deferred<string>();
  currentNotes.mockReturnValueOnce(gate.promise);
  await expect(
    command(settings, "desktop:updater:notes"),
  ).resolves.toStrictEqual({ result: undefined });
  expect(currentNotes).not.toHaveBeenCalled();
  const pending = command(main, "desktop:updater:notes");
  await expect(command(main, "desktop:updater:notes")).resolves.toStrictEqual({
    result: undefined,
  });
  gate.resolve("Notes");
  await expect(pending).resolves.toEqual({ result: "Notes" });
  expect(currentNotes).toHaveBeenCalledOnce();
});

it("lets a failed notes request reject without retrying until another launch", async () => {
  const { command, main, currentNotes } = setup();
  currentNotes.mockRejectedValueOnce(new Error("offline"));
  await expect(command(main, "desktop:updater:notes")).rejects.toThrow(
    "offline",
  );
  await expect(command(main, "desktop:updater:notes")).resolves.toStrictEqual({
    result: undefined,
  });
  expect(currentNotes).toHaveBeenCalledOnce();
});

it.each([
  { isPackaged: false },
  { developmentUrl: "http://localhost:14220" },
  { backgroundTestWindows: true },
  { testQuery: "?debug=1" },
])("does not fetch launch notes for %j", async (launch) => {
  const { command, main, currentNotes } = setup(launch);
  await expect(command(main, "desktop:updater:notes")).resolves.toEqual({
    result: null,
  });
  await expect(command(main, "desktop:updater:notes")).resolves.toStrictEqual({
    result: undefined,
  });
  expect(currentNotes).not.toHaveBeenCalled();
});

it("cancels a pending restart when a renderer cancels close, then permits a new request", async () => {
  const { command, main, settings, quit, updateService } = setup();
  const install = vi.fn();
  await command(main, "desktop:updater:restart");
  expect(quit).not.toHaveBeenCalled();
  await command(main, "desktop:updater:check");
  await expect(
    command(main, "desktop:updater:download"),
  ).resolves.toMatchObject({ result: { download: "downloaded" } });
  await command(main, "desktop:updater:restart");
  await command(main, "desktop:updater:restart");
  expect(quit).toHaveBeenCalledOnce();
  await command(settings, "desktop:window:cancelClose");
  expect(updateService.finishRestart(0, install)).toBe(false);
  expect(install).not.toHaveBeenCalled();
  await command(main, "desktop:updater:restart");
  expect(quit).toHaveBeenCalledTimes(2);
  expect(updateService.finishRestart(1, install)).toBe(false);
  expect(updateService.finishRestart(0, install)).toBe(true);
  expect(install).toHaveBeenCalledOnce();
});
