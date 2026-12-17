import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { affectedChecks } from "./test-affected.mjs";

test("native and document-core changes select locked tests once per package", () => {
  assert.deepEqual(
    affectedChecks([
      "apps/desktop/backend/src/lib.rs",
      "apps/desktop/backend/Cargo.toml",
      "packages/document-core/src/lib.rs",
    ]),
    [
      ["pnpm", "build:native", "--test"],
      [
        "cargo",
        "test",
        "--manifest-path",
        "packages/document-core/Cargo.toml",
        "--locked",
      ],
      ["pnpm", "test:document-core"],
    ],
  );
});

test("renderer and changed specs share one focused browser command", () => {
  const checks = affectedChecks([
    "apps/desktop/src/renderer/components/workspace/sidebar.tsx",
    "apps/desktop/src/renderer/components/agent-chat/agent-chat-drawer.tsx",
    "apps/desktop/e2e/sidebar-animation-harness.spec.ts",
    "apps/desktop/e2e/comment-session-performance.spec.ts",
    "apps/desktop/e2e/production-startup.spec.ts",
  ]);
  const browsers = checks.filter((args) => args.includes("playwright"));
  assert.equal(browsers.length, 1);
  assert.deepEqual(
    browsers[0].filter((arg) => arg.endsWith(".spec.ts")),
    [
      "e2e/chat-drawer-view-motion.spec.ts",
      "e2e/input-transfer-harness.spec.ts",
      "e2e/sidebar-animation-harness.spec.ts",
      "e2e/sidebar-trash-confirmation.spec.ts",
    ],
  );
});

test("host changes select Electron, live probes are never launched automatically", () => {
  assert.deepEqual(affectedChecks(["apps/desktop/src/preload/index.ts"]), [
    ["pnpm", "-C", "apps/desktop", "test:electron"],
    ["pnpm", "verify:desktop"],
  ]);
  assert.deepEqual(
    affectedChecks(["apps/desktop/e2e/electron/agent-guide-live.mjs"]),
    [["pnpm", "test:hygiene"]],
  );
  assert.deepEqual(affectedChecks(["docs/notes.md"]), []);
});

test("shared browser changes fall back to core and script tests run once", () => {
  const checks = affectedChecks([
    "apps/desktop/e2e/evidence.ts",
    "scripts/test-hygiene.mjs",
    "scripts/test-hygiene.test.mjs",
  ]);
  assert.deepEqual(checks.slice(0, 2), [
    ["pnpm", "test:hygiene"],
    ["node", "--test", "scripts/test-hygiene.test.mjs"],
  ]);
  assert.equal(checks.length, 3);
  assert.deepEqual(checks[2].slice(-2), ["--grep", "@core\\b"]);
});

test("dry-run honors explicit files instead of the current checkout", () => {
  const script = fileURLToPath(new URL("test-affected.mjs", import.meta.url));
  const output = execFileSync(
    process.execPath,
    [script, "--files", "apps/desktop/backend/src/lib.rs", "--dry-run"],
    { encoding: "utf8" },
  );
  assert.equal(output.trim(), "pnpm build:native --test");
});
