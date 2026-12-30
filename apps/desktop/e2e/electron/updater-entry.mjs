import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { strict as assert } from "node:assert";
import { ReleaseUpdates } from "../../src/main/release-updates";
import { UpdateService } from "../../src/main/update-service";
import { downloadMacUpdate, signedMacBuild } from "../../src/main/mac-update";

async function run() {
  await app.whenReady();
  const origin = process.env.TEST_ORIGIN;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(app.isPackaged, true);
  assert.equal(await signedMacBuild(), false);
  const releases = new ReleaseUpdates(
    app.getVersion(),
    "darwin",
    "arm64",
    () => fetch(origin + "/releases"),
    15000,
    async () => true,
  );
  autoUpdater.netSession.webRequest.onBeforeRequest(
    { urls: ["https://github.com/Catalex-app/Catalex/releases/download/*"] },
    ({ url }, done) => done({ redirectURL: origin + new URL(url).pathname }),
  );
  let verified = false;
  let intermediate = false;
  let refused = false;
  autoUpdater.on("update-downloaded", () => {
    verified = true;
    console.log("ZIP verified by electron-updater");
  });
  const service = new UpdateService(
    () => releases.check(),
    (state) =>
      console.log(
        state.update?.mode,
        state.download ?? state.downloadError ?? state.status,
      ),
    Date.now,
    async (update, progress) => {
      try {
        await downloadMacUpdate(update, (percent, remainingSeconds) => {
          if (percent > 0 && percent < 100 && remainingSeconds > 0)
            intermediate = true;
          progress(percent, remainingSeconds);
        });
      } catch (e) {
        refused = /code signature.*did not pass validation/i.test(e.message);
        if (!refused) console.error("Update failed", e.code);
        throw e;
      }
    },
  );
  await service.check();
  assert.equal(service.getState().update?.mode, "automatic");
  await service.download();
  assert.ok(intermediate, "Missing progress with time remaining");
  assert.ok(verified, "ZIP verification failed");
  if (refused) {
    assert.ok(service.getState().downloadError);
    assert.equal(service.getState().download, undefined);
    console.log(
      "Squirrel rejected the ad-hoc signature. Retry available. No install attempted.",
    );
  } else {
    assert.equal(service.getState().download, "downloaded");
    console.log("Native verification completed");
  }
}
run().then(
  () => app.exit(0),
  (e) => {
    console.error(e.message);
    app.exit(1);
  },
);
