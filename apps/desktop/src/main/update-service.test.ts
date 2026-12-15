import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  UpdateService,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_RETRY_INTERVAL_MS,
} from "./update-service";
import type { ReleaseUpdate, UpdateCheckResult } from "../update-types";

const update = {
  mode: "manual" as const,
  version: "0.1.1-beta",
  releaseUrl: "https://github.com/Catalex-app/Catalex/releases/tag/v0.1.1-beta",
};
const services: UpdateService[] = [];
function setup(
  fetcher = vi.fn<() => Promise<UpdateCheckResult>>().mockResolvedValue(update),
) {
  const changed = vi.fn();
  const service = new UpdateService(fetcher, changed);
  services.push(service);
  return { service, fetcher, changed };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  vi.useRealTimers();
});

it("checks once on startup and every 24 hours, independent of state reads", async () => {
  const { service, fetcher } = setup();
  service.start();
  service.start();
  await service.check();
  expect(fetcher).toHaveBeenCalledTimes(1);
  for (let window = 0; window < 10; window++)
    expect(service.getState().update).toEqual(update);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS - 1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("checks once after an overdue wake, and does nothing on an early or repeated wake", async () => {
  const { service, fetcher } = setup();
  service.start();
  await service.check();
  await service.checkIfDue();
  expect(fetcher).toHaveBeenCalledTimes(1);
  vi.setSystemTime(UPDATE_CHECK_INTERVAL_MS + 1000);
  await Promise.all([service.checkIfDue(), service.checkIfDue()]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await service.checkIfDue();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("manual checks run immediately and reset the daily deadline", async () => {
  const { service, fetcher } = setup();
  service.start();
  await service.check();
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS / 2);
  await service.check();
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS / 2);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS / 2);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("shares an in-flight check and keeps a known update while rechecking", async () => {
  const { service, fetcher, changed } = setup();
  service.start();
  await service.check();
  let finish!: (result: UpdateCheckResult) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = service.check();
  const second = service.check();
  expect(second).toBe(first);
  expect(service.getState()).toMatchObject({ checking: true, update });
  expect(fetcher).toHaveBeenCalledTimes(2);
  finish(update);
  await first;
  expect(service.getState()).toMatchObject({
    checking: false,
    update,
    status: "ready",
  });
  expect(changed.mock.calls.map(([state]) => state.revision)).toEqual([
    1, 2, 3, 4,
  ]);
});
it("preserves the last known update on failure and retries after one hour", async () => {
  const { service, fetcher } = setup();
  service.start();
  await service.check();
  fetcher.mockRejectedValueOnce(new Error("Offline"));
  await service.check();
  expect(service.getState()).toMatchObject({
    status: "error",
    message: "Offline",
    update,
    checking: false,
  });
  await vi.advanceTimersByTimeAsync(UPDATE_RETRY_INTERVAL_MS - 1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(service.getState().status).toBe("ready");
});
it("reports unavailable checks without claiming up to date and retries", async () => {
  const { service, fetcher } = setup();
  fetcher.mockResolvedValueOnce({
    unavailable: true,
    message: "No public releases",
  });
  service.start();
  await service.check();
  expect(service.getState()).toMatchObject({
    status: "unavailable",
    update: null,
    message: "No public releases",
  });
  fetcher.mockResolvedValueOnce(null);
  await vi.advanceTimersByTimeAsync(UPDATE_RETRY_INTERVAL_MS);
  expect(service.getState()).toMatchObject({ status: "ready", update: null });
});
it("stops its timer and never publishes a late result after shutdown", async () => {
  let finish!: (result: UpdateCheckResult) => void;
  const fetcher = vi.fn<() => Promise<UpdateCheckResult>>().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { service, changed } = setup(fetcher);
  service.start();
  const pending = service.check();
  service.stop();
  finish(update);
  await pending;
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS * 2);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

const automatic = { ...update, mode: "automatic" as const };
function downloads() {
  const transfer = vi.fn(
    async (
      _update: ReleaseUpdate,
      progress: (percent: number, remainingSeconds?: number) => void,
    ) => {
      progress(42, 116);
    },
  );
  const changed = vi.fn();
  const service = new UpdateService(
    async () => automatic,
    changed,
    Date.now,
    transfer,
  );
  services.push(service);
  return { service, changed, transfer };
}
it("downloads once on request, locks the release and waits for an explicit restart", async () => {
  const { service, transfer } = downloads();
  await service.check();
  expect(transfer).not.toHaveBeenCalled();
  const pending = service.download();
  expect(service.getState().download).toEqual({
    percent: 42,
    remainingSeconds: 116,
    quiet: false,
  });
  await service.download();
  await pending;
  await service.check();
  expect(transfer).toHaveBeenCalledOnce();
  expect(service.getState().download).toBe("downloaded");
  const quit = vi.fn(),
    install = vi.fn();
  expect(service.finishRestart(0, install)).toBe(false);
  service.requestRestart(quit);
  expect(quit).toHaveBeenCalledOnce();
  expect(service.finishRestart(1, install)).toBe(false);
  service.cancelRestart();
  expect(service.finishRestart(0, install)).toBe(false);
  expect(service.getState().download).toBe("downloaded");
  service.requestRestart(quit);
  expect(service.finishRestart(0, install)).toBe(true);
  expect(install).toHaveBeenCalledOnce();
});
it("downloads quietly when enabled and respects skipped versions even on explicit requests", async () => {
  const { service, transfer, changed } = downloads();
  service.configure(true, [automatic.version]);
  await service.check();
  await service.download();
  expect(transfer).not.toHaveBeenCalled();
  service.configure(true, []);
  expect(transfer).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(0);
  expect(changed).toHaveBeenCalledWith(
    expect.objectContaining({
      download: { percent: 42, remainingSeconds: 116, quiet: true },
    }),
  );
  expect(service.getState().download).toBe("downloaded");
});
it("recovers from failed downloads without exposing raw errors or dropping the release", async () => {
  const { service, transfer } = downloads();
  await service.check();
  transfer.mockRejectedValueOnce(new Error("private transport details"));
  service.configure(true, []);
  await vi.advanceTimersByTimeAsync(0);
  expect(service.getState()).toMatchObject({
    update: automatic,
    download: undefined,
    downloadError: expect.stringContaining("Download failed"),
  });
  await service.download();
  expect(service.getState().download).toBe("downloaded");
  expect(service.getState().downloadError).toBeUndefined();
});

it("restores the current version without starting a download when automatic downloads are off", async () => {
  const { service, transfer } = downloads();
  service.configure(false, [automatic.version]);
  await service.check();
  service.configure(false, []);
  expect(transfer).not.toHaveBeenCalled();
  await service.download();
  expect(service.getState().download).toBe("downloaded");
});
