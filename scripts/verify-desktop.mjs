import { execFileSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  throw new Error("verify:desktop requires a macOS .app build.");
}
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run this script through pnpm.");
const cwd = fileURLToPath(new URL("..", import.meta.url));
const { productName } = JSON.parse(
  readFileSync(path.join(cwd, "branding.json"), "utf8"),
);
const executable = path.join(
  cwd,
  "apps/desktop/release",
  process.arch === "arm64" ? "mac-arm64" : "mac",
  `${productName}.app/Contents/MacOS`,
  productName,
);

execFileSync(process.execPath, [pnpm, "build:desktop"], {
  cwd,
  stdio: "inherit",
});
accessSync(executable, constants.X_OK);
for (const smoke of ["smoke.mjs", "profile-persistence-smoke.mjs"]) {
  execFileSync(process.execPath, [`apps/desktop/e2e/electron/${smoke}`], {
    cwd,
    stdio: "inherit",
    env: {
      ...process.env,
      CATALEX_TEST_BACKGROUND_WINDOWS: "1",
      CATALEX_SMOKE_EXECUTABLE: executable,
      CATALEX_TEST_EXECUTABLE: executable,
    },
  });
}
