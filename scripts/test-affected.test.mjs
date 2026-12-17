import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { affectedChecks } from "./test-affected.mjs";
import electron from "../apps/desktop/e2e/electron/manifest.json" with {
  type: "json",
};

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

test("each shared IPC contract change selects Rust, Electron and renderer tests", () => {
  for (const file of ["ipc-contracts.ts", "ipc-contracts.fixtures.json"]) {
    assert.deepEqual(affectedChecks([`apps/desktop/src/shared/${file}`]), [
      ["pnpm", "build:native", "--test"],
      ["pnpm", "-C", "apps/desktop", "test:electron"],
      ["pnpm", "-C", "apps/desktop", "test"],
    ]);
  }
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
  assert.equal(browsers.length, 2);
  assert.deepEqual(checks.at(-2), ["pnpm", "-C", "apps/desktop", "build"]);
  assert.deepEqual(browsers[1].slice(-2), [
    "playwright.production.config.ts",
    "--project=chromium",
  ]);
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

test("release checks share one desktop build, including production preview", () => {
  for (const file of [
    ...electron.core,
    "manifest.json",
    "packaged-harness.mjs",
  ]) {
    const checks = affectedChecks([
      `apps/desktop/e2e/electron/${file}`,
      "apps/desktop/src/main/index.ts",
      "apps/desktop/playwright.production.config.ts",
    ]);
    assert.deepEqual(
      checks.filter((args) =>
        args.some((arg) => arg.startsWith("verify:") || arg === "build"),
      ),
      [["pnpm", "verify:release-desktop"]],
    );
    assert.ok(checks.at(-1).includes("playwright.production.config.ts"));
  }
  const workflow = affectedChecks([".github/workflows/release-tests.yml"]);
  assert.deepEqual(workflow[1].slice(-3), [
    "--grep",
    "@core\\b|@release\\b",
    "--workers=2",
  ]);
  assert.deepEqual(workflow[2], ["pnpm", "verify:release-desktop"]);
  assert.ok(workflow[3].includes("playwright.production.config.ts"));
  const combined = affectedChecks([
    ".github/workflows/release-tests.yml",
    "apps/desktop/e2e/reviewer-rounds.spec.ts",
  ]);
  assert.deepEqual(combined[1], workflow[1]);
  assert.deepEqual(combined[2].slice(-5), [
    "e2e/reviewer-rounds.spec.ts",
    "--grep-invert",
    "@core\\b|@release\\b",
    "--pass-with-no-tests",
    "--workers=2",
  ]);
});

test("launch and profile checks stay fast and canary edits run only unit tests", () => {
  assert.deepEqual(
    affectedChecks([
      "apps/desktop/e2e/electron/smoke.mjs",
      "apps/desktop/e2e/electron/profile-persistence-smoke.mjs",
    ]),
    [
      ["pnpm", "test:hygiene"],
      ["pnpm", "verify:desktop"],
    ],
  );
  assert.deepEqual(affectedChecks(["scripts/local-canary.mjs"]), [
    ["node", "--test", "scripts/local-canary.test.mjs"],
  ]);
  assert.deepEqual(affectedChecks([".github/workflows/build-desktop.yml"]), [
    ["pnpm", "verify:desktop"],
  ]);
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
  assert.deepEqual(checks[2].slice(-3), ["--grep", "@core\\b", "--workers=2"]);
  const vite = affectedChecks(["apps/desktop/vite.config.ts"]);
  assert.deepEqual(vite[0], checks[2]);
  assert.deepEqual(vite[1], ["pnpm", "-C", "apps/desktop", "build"]);
  assert.ok(vite[2].includes("playwright.production.config.ts"));
});

test("dry-run honors explicit files instead of the current checkout", () => {
  const script = fileURLToPath(new URL("test-affected.mjs", import.meta.url));
  const output = execFileSync(
    process.execPath,
    [script, "--files", "apps/desktop/backend/src/lib.rs", "--dry-run"],
    { encoding: "utf8" },
  );
  assert.equal(output.trim(), "pnpm build:native --test");
  const release = execFileSync(
    process.execPath,
    [script, "--files", ".github/workflows/release-tests.yml", "--dry-run"],
    { encoding: "utf8" },
  );
  assert.ok(release.includes("--grep '@core\\b|@release\\b' --workers=2"));
});

function browserSpecs(files) {
  const command = affectedChecks(files).find((args) =>
    args.includes("playwright"),
  );
  assert.ok(command);
  assert.equal(command.at(-1), "--workers=2");
  return command.filter((file) => file.endsWith(".spec.ts"));
}

test("the shared Reviewer fixture selects all four Guided owners exactly once", () => {
  const guided = ["assessment", "discussion", "proposals", "rounds"].map(
    (area) => `e2e/reviewer-${area}.spec.ts`,
  );
  const helpers = "apps/desktop/e2e/reviewer-helpers.ts";
  assert.deepEqual(
    browserSpecs([helpers, "apps/desktop/e2e/reviewer-rounds.spec.ts"]),
    guided,
  );
  assert.deepEqual(
    browserSpecs([
      helpers,
      "apps/desktop/src/renderer/dev/harnesses/reviewer-workspace-harness.tsx",
    ]),
    [
      ...guided,
      "e2e/editor-diff-harness.spec.ts",
      "e2e/reviewer-freeform.spec.ts",
      "e2e/guided-editor-search.spec.ts",
    ].sort(),
  );
});

test("consolidated harnesses route to existing owners without selecting retired files", () => {
  for (const [source, ...owners] of [
    [
      "agent-pause-harness",
      "agent-lifecycle",
      "chat-attachments",
      "claude-permission-prompt",
      "tooltip-harness",
    ],
    ["external-files-harness", "reviewer-proposals"],
    ["focus-harness", "reviewer-rounds"],
    ["markdown-settings-harness", "reviewer-discussion"],
    [
      "markdown-preview-harness",
      "guided-editor-search",
      "context-menu-harness",
    ],
    [
      "agent-file-review-demo",
      "review-scroll-harness",
      "chat-history-loading",
      "chat-tab-archive",
      "guided-editor-search",
    ],
    [
      "history-workspace-harness",
      "history-workspace-harness",
      "checkpoint-harness",
    ],
    ["pdf-preview-harness", "agent-compile-harness", "pdf-layout-anchor"],
    ["context-menu-harness", "context-menu-input", "context-menu-harness"],
    [
      "comment-workspace-demo",
      "comment-workspace",
      "comment-saving-harness",
      "pdf-layout-anchor",
    ],
    [
      "input-transfer-harness",
      "input-transfer-harness",
      "selection-context-harness",
    ],
    ["editor-diff-harness", "editor-diff-harness"],
    [
      "claude-models-harness",
      "tooltip-harness",
      "subscription-usage",
      "chat-prompt-queue",
    ],
    [
      "pdf-comments-harness",
      "context-menu-harness",
      "pdf-comment-selection-harness",
      "pdf-zoom-controls",
    ],
  ]) {
    const specs = browserSpecs([
      `apps/desktop/src/renderer/dev/harnesses/${source}.tsx`,
      "apps/desktop/e2e/deleted.spec.ts",
    ]);
    for (const owner of owners)
      assert.ok(specs.includes(`e2e/${owner}.spec.ts`), owner);
    for (const spec of specs)
      assert.ok(
        existsSync(new URL(`../apps/desktop/${spec}`, import.meta.url)),
        spec,
      );
  }
});

test("feature edits reach the consolidated browser checks", () => {
  assert.deepEqual(
    browserSpecs([
      "apps/desktop/src/renderer/lib/project-navigation.ts",
      "apps/desktop/src/renderer/stores/history-store.ts",
    ]),
    [
      "e2e/checkpoint-harness.spec.ts",
      "e2e/history-management-harness.spec.ts",
      "e2e/history-workspace-harness.spec.ts",
      "e2e/project-navigation-harness.spec.ts",
    ],
  );
  for (const [file, ...owners] of [
    [
      "project-picker.tsx",
      "welcome-new-project-menu",
      "conference-deadline-picker",
    ],
    ["settings/conference-deadline-picker.tsx", "conference-deadline-picker"],
    ["agent-chat/model-description.tsx", "tooltip-harness"],
    ["agent-chat/model-picker-transition.tsx", "subscription-usage"],
    ["agent-chat/chat-image-preview.tsx", "chat-attachments"],
    ["agent-chat/agent-question-prompt.tsx", "claude-permission-prompt"],
    ["workspace/history-workspace.tsx", "history-workspace-harness"],
    ["workspace/history-panel.tsx", "history-management-harness"],
    ["workspace/editor/proposal-review.ts", "editor-diff-harness"],
    ["workspace/preview/use-pdf-layout-anchor.ts", "pdf-layout-anchor"],
    [
      "workspace/preview/pdf-preview.tsx",
      "pdf-zoom-controls",
      "pdf-layout-anchor",
    ],
    [
      "workspace/preview/pdf-comment-selection.ts",
      "pdf-comment-selection-harness",
    ],
  ]) {
    const specs = browserSpecs([
      `apps/desktop/src/renderer/components/${file}`,
    ]);
    for (const name of owners)
      assert.ok(specs.includes(`e2e/${name}.spec.ts`), name);
  }
});

test("workspace motion helpers select each drawer and layout owner", () => {
  assert.deepEqual(browserSpecs(["apps/desktop/e2e/pdf-workspace.ts"]), [
    "e2e/pdf-file-comments.spec.ts",
    "e2e/pdf-layout-anchor.spec.ts",
    "e2e/vibe-expand.spec.ts",
  ]);
  assert.deepEqual(browserSpecs(["apps/desktop/e2e/workspace-layout.ts"]), [
    "e2e/csv-workspace-harness.spec.ts",
    "e2e/drawer-height-harness.spec.ts",
    "e2e/git-conflict-recovery.spec.ts",
    "e2e/input-transfer-harness.spec.ts",
    "e2e/pdf-file-comments.spec.ts",
    "e2e/pdf-layout-anchor.spec.ts",
    "e2e/ui-themes.spec.ts",
    "e2e/vibe-expand.spec.ts",
  ]);
});

test("consolidated specialist smokes select manifest hygiene without launching Electron", () => {
  const files = [
    "chat-lifecycle",
    "chat-checkpoints",
    "comment-races",
    "history-restore",
    "project-preferences",
    "project-trash",
    "settings-window",
  ].map((owner) => `apps/desktop/e2e/electron/${owner}-smoke.mjs`);
  for (const file of files)
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  assert.deepEqual(affectedChecks(files), [["pnpm", "test:hygiene"]]);
});
