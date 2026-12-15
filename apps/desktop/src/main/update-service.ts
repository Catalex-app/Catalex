import type {
  ReleaseUpdate,
  UpdateCheckResult,
  UpdateSnapshot,
} from "../update-types";

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60_000;
export const UPDATE_RETRY_INTERVAL_MS = 60 * 60_000;

/** One scheduler and snapshot for the entire application, independent of windows. */
export class UpdateService {
  private snapshot: UpdateSnapshot = {
    revision: 0,
    status: "idle",
    update: null,
    checking: false,
  };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<UpdateSnapshot> | undefined;
  private nextCheckAt = 0;
  private started = false;
  private stopped = false;

  private restartRequested = false;
  private automatic = false;
  private skipped: string[] = [];

  constructor(
    private readonly fetchUpdate: () => Promise<UpdateCheckResult>,
    private readonly changed: (state: UpdateSnapshot) => void,
    private readonly now = () => Date.now(),
    private readonly transfer?: (
      update: ReleaseUpdate,
      progress: (percent: number, remainingSeconds?: number) => void,
    ) => Promise<void>,
  ) {}

  configure(automatic: boolean, skipped: string[]) {
    const version = this.snapshot.update?.version;
    const unskipped =
      version && this.skipped.includes(version) && !skipped.includes(version);
    const enabled = automatic && !this.automatic;
    this.skipped = skipped;
    this.automatic = automatic;
    if (enabled || (automatic && unskipped)) void this.download(true);
  }

  async download(quiet = false) {
    const { update, checking, download } = this.snapshot;
    if (
      this.stopped ||
      checking ||
      download ||
      !this.transfer ||
      update?.mode !== "automatic" ||
      this.skipped.includes(update.version)
    )
      return;
    clearTimeout(this.timer);
    const progress = (percent: number, remainingSeconds?: number) => {
      if (this.stopped) return;
      this.publish({
        ...this.snapshot,
        status: "ready",
        downloadError: undefined,
        download: {
          quiet,
          remainingSeconds,
          percent: Math.max(0, Math.min(100, Math.round(percent))),
        },
      });
    };
    progress(0);
    try {
      await this.transfer(update, progress);
      if (!this.stopped)
        this.publish({ ...this.snapshot, download: "downloaded" });
    } catch {
      if (this.stopped) return;
      this.publish({
        ...this.snapshot,
        download: undefined,
        downloadError: "Download failed. Try again or view the release.",
      });
      if (this.started) this.armTimer();
    }
    return this.snapshot;
  }

  requestRestart(quit: () => void) {
    if (this.snapshot.download !== "downloaded" || this.restartRequested)
      return;
    this.restartRequested = true;
    quit();
  }

  cancelRestart() {
    this.restartRequested = false;
  }

  finishRestart(remainingWindows: number, install: () => void) {
    if (!this.restartRequested || remainingWindows) return false;
    this.restartRequested = false;
    install();
    return true;
  }

  getState(): UpdateSnapshot {
    return this.snapshot;
  }

  start() {
    if (this.started || this.stopped) return;
    this.started = true;
    void this.check();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  checkIfDue(): Promise<UpdateSnapshot> {
    if (!this.started || this.stopped) return Promise.resolve(this.snapshot);
    if (this.pending) return this.pending;
    if (this.now() >= this.nextCheckAt) return this.check();
    this.armTimer();
    return Promise.resolve(this.snapshot);
  }

  /** Explicit user checks bypass the schedule and join any in-flight check. */
  check(): Promise<UpdateSnapshot> {
    if (this.stopped || this.snapshot.download)
      return Promise.resolve(this.snapshot);
    if (this.pending) return this.pending;
    clearTimeout(this.timer);
    this.publish({ ...this.snapshot, checking: true });
    this.pending = this.run().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async run(): Promise<UpdateSnapshot> {
    let interval = UPDATE_CHECK_INTERVAL_MS;
    try {
      const result = await this.fetchUpdate();
      if (this.stopped) return this.snapshot;
      if (result && "unavailable" in result) {
        interval = UPDATE_RETRY_INTERVAL_MS;
        this.publish({
          ...this.snapshot,
          status: "unavailable",
          message: result.message,
          checking: false,
        });
      } else {
        // Start quiet downloads before broadcasting, so no available notice flashes.
        this.snapshot = {
          ...this.snapshot,
          status: "ready",
          update: result,
          downloadError: undefined,
          message: undefined,
          checking: false,
        };
        if (this.automatic) void this.download(true);
        if (!this.snapshot.download) this.publish(this.snapshot);
      }
    } catch (error) {
      if (this.stopped) return this.snapshot;
      interval = UPDATE_RETRY_INTERVAL_MS;
      this.publish({
        ...this.snapshot,
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        checking: false,
      });
    } finally {
      if (!this.stopped) {
        this.nextCheckAt = this.now() + interval;
        if (this.started) this.armTimer();
      }
    }
    return this.snapshot;
  }

  private publish(state: UpdateSnapshot) {
    this.snapshot = { ...state, revision: this.snapshot.revision + 1 };
    this.changed(this.snapshot);
  }

  private armTimer() {
    if (this.snapshot.download) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        void this.checkIfDue();
      },
      Math.max(1, this.nextCheckAt - this.now()),
    );
    this.timer.unref?.();
  }
}
