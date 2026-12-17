import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import manifest from "../apps/desktop/e2e/electron/manifest.json" with {
  type: "json",
};
import {
  checkBundle,
  packagedPaths,
} from "../apps/desktop/e2e/electron/packaged-harness.mjs";

const { values } = parseArgs({
  options: { release: { type: "boolean" }, "skip-build": { type: "boolean" } },
});
if (process.platform !== "darwin") {
  throw new Error("Desktop verification requires a macOS .app build.");
}
const cwd = fileURLToPath(new URL("..", import.meta.url));
const start = performance.now();
const elapsed = (since) =>
  `${((performance.now() - since) / 1000).toFixed(2)}s`;
if (!values["skip-build"]) {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw new Error("Run this script through pnpm.");
  execFileSync(process.execPath, [pnpm, "build:desktop"], {
    cwd,
    stdio: "inherit",
  });
  console.log("Desktop build:", elapsed(start));
}

// A fresh build always verifies its own output. Overrides are for reuse only.
const { executablePath } = await checkBundle(
  packagedPaths(values["skip-build"] ? process.env : {}),
);
console.log("Verified executable and bundled resources:", executablePath);
const journeys = values.release ? manifest.core : ["launch-and-profile.mjs"];
const journeysStart = performance.now();
for (const file of journeys) {
  const since = performance.now();
  console.log("Running", file);
  execFileSync(process.execPath, [`apps/desktop/e2e/electron/${file}`], {
    cwd,
    stdio: "inherit",
    env: {
      ...process.env,
      CATALEX_TEST_BACKGROUND_WINDOWS: "1",
      CATALEX_TEST_EXECUTABLE: executablePath,
      CATALEX_SMOKE_EXECUTABLE: executablePath,
    },
  });
  console.log("PASS", file, elapsed(since));
}
console.log("Journeys:", elapsed(journeysStart), "Total:", elapsed(start));
