#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const [mode = "build", flag] = process.argv.slice(2);
const skipPrepare = flag === "--skip-prepare";
if (mode === "signed" && skipPrepare) {
  throw new Error(
    "Signed packaging requires a fresh build. Remove --skip-prepare.",
  );
}
if (
  process.argv.length > 4 ||
  !["build", "dev", "package", "signed"].includes(mode) ||
  (flag !== undefined && (!skipPrepare || mode !== "package"))
) {
  throw new Error(
    "Usage: build-desktop.mjs [build|dev|package|signed] [--skip-prepare (package only)]",
  );
}
const signed = mode === "signed";
if (signed && process.platform !== "darwin") {
  throw new Error("Signed macOS packaging must run on a Mac.");
}
const environment = {
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
  ...process.env,
};
if (signed) {
  environment.CSC_IDENTITY_AUTO_DISCOVERY = "true";
  environment.APPLE_KEYCHAIN_PROFILE ||= "catalex-notary";
}
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run this script through pnpm.");

function run(...args) {
  const result = spawnSync(process.execPath, [pnpm, ...args], {
    cwd: root,
    stdio: "inherit",
    // Local builds should not silently select a certificate from the keychain.
    env: environment,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("branding:check");
run("version:check");
run("guide:check");
if (!skipPrepare) {
  run("build:native");
  run("build:claude-sidecar");
  run("--filter=@catalex/desktop", "electron:typecheck");
  run("--filter=@catalex/desktop", "electron:build");
  if (mode !== "dev") run("--filter=@catalex/desktop", "build");
}
if (mode === "dev") {
  run("--filter=@catalex/desktop", "electron:dev");
} else {
  run(
    "--filter=@catalex/desktop",
    "exec",
    "electron-builder",
    "--config",
    signed ? "electron-builder.signed.cjs" : "electron-builder.cjs",
    "--publish",
    "never",
    ...(signed ? ["--mac", "--arm64"] : []),
    ...(mode === "build" ? ["--dir"] : []),
  );
}
