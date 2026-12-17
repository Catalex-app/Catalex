import assert from "node:assert/strict";
import test from "node:test";
import { changedPaths, classifyChanges } from "./ci-paths.mjs";

const ui = "apps/desktop/src/renderer/components/ui/button.tsx";
const dev = { eventName: "push", ref: "refs/heads/dev" };

test("only known UI, browser tests, harnesses and documentation can skip native checks", () => {
  const safe = [
    ui,
    "apps/desktop/src/renderer/styles/theme.css",
    "apps/desktop/src/renderer/assets/logo.svg",
    "apps/desktop/src/renderer/dev/harnesses/demo.tsx",
    "apps/desktop/src/renderer/__tests__/setup.ts",
    "apps/desktop/src/renderer/stores/document-store.test.ts",
    "apps/desktop/e2e/sidebar-file-actions.spec.ts",
    "apps/desktop/e2e/fixtures/sample.pdf",
    "docs/testing/conventions.md",
    "CONTRIBUTING.md",
  ];
  for (const event of [dev, { eventName: "pull_request", baseRef: "dev" }])
    assert.deepEqual(classifyChanges(safe, event), {
      runNative: false,
      reasons: [],
    });
});

test("main, manual runs and forced checks always use macOS", () => {
  for (const event of [
    { eventName: "push", ref: "refs/heads/main" },
    { eventName: "pull_request", baseRef: "main", ref: "refs/pull/12/merge" },
    { eventName: "workflow_dispatch", forceNative: false },
    { ...dev, forceNative: true },
  ]) {
    const result = classifyChanges([ui], event);
    assert.equal(result.runNative, true);
    assert.ok(result.reasons.length);
  }
});

test("one native, IPC or build change takes precedence over safe paths", () => {
  for (const file of [
    "apps/desktop/src/main/service.test.ts",
    "apps/desktop/src/preload/index.ts",
    "apps/desktop/backend/tests/ipc_contracts.rs",
    "apps/desktop-sidecar/src/index.ts",
    "packages/document-core/src/lib.rs",
    "scripts/ci-paths.test.mjs",
    "package.json",
    "pnpm-lock.yaml",
    "branding.json",
    "apps/desktop/package.json",
    "apps/desktop/vite.config.ts",
    "apps/desktop/electron-builder.cjs",
    "apps/desktop/electron-builder.signed.cjs",
    ".github/workflows/tests.yml",
    ".github/workflows/release-tests.yml",
    ".github/workflows/build-desktop.yml",
    "apps/desktop/src/shared/ipc-contracts.ts",
    "apps/desktop/src/shared/ipc-contracts.fixtures.json",
    "apps/desktop/e2e/electron/manifest.json",
    "apps/desktop/e2e/electron/packaged-harness.mjs",
    "apps/desktop/e2e/electron/draft-review.mjs",
    "apps/desktop/e2e/electron/smoke.mjs",
    "apps/desktop/e2e/electron/profile-persistence-smoke.mjs",
    ...[
      "lib/desktop/bridge.test.ts",
      "lib/latex-compiler.ts",
      "lib/workspace-state-storage.ts",
      "lib/persisted-store-sync.ts",
      "lib/mupdf/pdf-source.ts",
      "lib/agent-pdf.ts",
      "stores/document-store.ts",
      "stores/agent-chat-store.ts",
      "stores/settings-store.ts",
      "stores/updater-store.ts",
      "hooks/use-project-file-watch.ts",
      "hooks/use-project-ownership.ts",
      "hooks/use-application-menu.ts",
      "main.tsx",
    ].map((path) => `apps/desktop/src/renderer/${path}`),
  ]) {
    const result = classifyChanges([ui, file], dev);
    assert.equal(result.runNative, true, file);
    assert.deepEqual(
      result.reasons,
      ["Desktop boundary or build inputs changed"],
      file,
    );
  }
});

test("empty, malformed and unfamiliar paths fail safe", () => {
  for (const files of [
    undefined,
    null,
    [],
    [ui, ""],
    [null],
    ["docs/../scripts/new.mjs"],
    ["apps/desktop/src/renderer/components-new/ui.tsx"],
    ["apps/desktop/src/renderer/lib/new-storage.ts"],
    ["unknown/project.ts"],
    ["apps/desktop/e2e/electron/new-smoke.mjs"],
    ["docs\\..\\package.json"],
    ["apps/desktop/src/renderer/components/../../main/index.ts"],
  ])
    assert.equal(classifyChanges(files, dev).runNative, true);
});

test("diffs cover every pushed commit and both sides of renames, including unusual filenames", () => {
  const before = "a".repeat(40);
  const after = "b".repeat(40);
  for (const [event, separator] of [
    ["push", ".."],
    ["pull_request", "..."],
  ]) {
    const files = changedPaths(event, before, after, (command, args) => {
      assert.equal(command, "git");
      assert.deepEqual(args, [
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        before + separator + after,
        "--",
      ]);
      return `apps/desktop/src/main/old.ts\0docs/a file\nwith spaces.md\0${ui}\0`;
    });
    assert.deepEqual(files, [
      "apps/desktop/src/main/old.ts",
      "docs/a file\nwith spaces.md",
      ui,
    ]);
    assert.equal(classifyChanges(files, dev).runNative, true);
  }
  for (const base of [undefined, "0".repeat(40), "--help", before]) {
    const files = changedPaths("push", base, after, () => {
      throw new Error("unreachable base");
    });
    assert.equal(classifyChanges(files, dev).runNative, true);
  }
});
