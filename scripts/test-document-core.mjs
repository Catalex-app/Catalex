import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildDocumentCore } from "./build-document-core.mjs";

const cwd = fileURLToPath(new URL("..", import.meta.url));
buildDocumentCore();
execFileSync(
  "cargo",
  [
    "build",
    "--manifest-path",
    "packages/document-core/Cargo.toml",
    "--release",
    "--example",
    "wire",
    "--locked",
    "--target-dir",
    "packages/document-core/target",
  ],
  { cwd, stdio: "inherit" },
);
execFileSync(
  process.execPath,
  ["--test", "packages/document-core/core.test.mjs"],
  {
    cwd,
    stdio: "inherit",
  },
);
