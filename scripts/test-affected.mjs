import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const desktop = ["pnpm", "-C", "apps/desktop"];
const guidedReviewerSpecs = [
  "reviewer-discussion",
  "reviewer-assessment",
  "reviewer-rounds",
  "reviewer-proposals",
];

const pdfWorkspaceSpecs = [
  "pdf-file-comments",
  "pdf-layout-anchor",
  "vibe-expand",
];

const browserAreas = [
  [
    /sidebar|workspace-layout/,
    "sidebar-animation-harness",
    "sidebar-trash-confirmation",
  ],
  [
    /agent-chat|input-transfer|workspace-layout/,
    "input-transfer-harness",
    "chat-drawer-view-motion",
  ],
  [
    /demo-latex|demo-synctex|pdf-animation/,
    "onboarding-pdf-demo",
    "chat-drawer-view-motion",
    "workspace-scroll-sync",
  ],
  [/pdf|scroll-sync/, "pdf-comment-focus-harness", "workspace-scroll-sync"],
  [
    /pdf-viewer|pdf-(layout|reading)-anchor|pdf-preview|workspace-layout|comment-workspace/,
    "pdf-layout-anchor",
  ],
  [/pdf-preview|agent-verify|latex-compiler/, "agent-compile-harness"],
  [
    /pdf-comments|pdf-(comment-)?selection/,
    "pdf-comment-selection-harness",
    "pdf-zoom-controls",
  ],
  [
    /scroll-sync|navigation-scroll/,
    "latex-scroll-sync-harness",
    "navigation-scroll-harness",
  ],
  [/markdown/, "markdown-preview-harness", "markdown-comments-harness"],
  [
    /comment|document-store/,
    "editor-comments-harness",
    "comment-saving-harness",
    "comment-workspace",
  ],
  [
    /context-menu|session-navigation/,
    "context-menu-input",
    "context-menu-harness",
  ],
  [
    /agent-pause|agent-chat-store|session-recovery|project-chat-lifecycle/,
    "agent-lifecycle",
  ],
  [/agent-pause-harness|chat-attachment|chat-image/, "chat-attachments"],
  [
    /agent-pause-harness|agent-question|tool-widgets/,
    "claude-permission-prompt",
  ],
  [
    /history-workspace|history-store/,
    "history-workspace-harness",
    "checkpoint-harness",
  ],
  [
    /history-management|history-panel|history-store/,
    "history-management-harness",
  ],
  [/input-transfer|drawer-height/, "drawer-height-harness", "ui-themes"],
  [/agent-file-review-demo/, "review-scroll-harness"],
  [/agent-file-review-demo|markdown-preview-harness/, "guided-editor-search"],
  [/comment-workspace|pdf-comments-harness/, "comment-chat-harness"],
  [/comment-workspace|pdf-preview|pdf-zoom/, "pdf-zoom-controls"],
  [/pdf-comments-harness|markdown-preview-harness/, "context-menu-harness"],
  [/editor-scroll|comment-workspace/, "navigation-scroll-harness"],
  [/sidebar-animation-harness/, "context-menu-input"],
  [
    /agent-file-review|agent-three-way|proposed-changes/,
    "agent-file-review",
    "agent-three-way-harness",
  ],
  [/chat-tab-bar|agent-file-review-demo/, "chat-tab-archive"],
  [
    /chat-prompt-queue|agent-chat-store|agent-file-review-demo|claude-models-harness/,
    "chat-prompt-queue",
  ],
  [
    /chat-messages|comment-workspace|agent-file-review-demo/,
    "chat-history-loading",
  ],
  [
    /context-badge|input-transfer|comment-workspace/,
    "selection-context-harness",
  ],
  [
    /claude-models|tooltip|model-description|agent-pause-harness|markdown-settings-harness/,
    "tooltip-harness",
  ],
  [
    /claude-models|subscription-usage|model-picker-transition/,
    "subscription-usage",
  ],
  [
    /editor-diff|proposal-review|reviewer-workspace-harness/,
    "editor-diff-harness",
  ],
  [/external-files-harness/, "reviewer-proposals"],
  [/focus-harness/, "focus-harness", "reviewer-rounds"],
  [
    /markdown-settings-harness/,
    "markdown-settings-harness",
    "reviewer-discussion",
  ],
  [
    /reviewer/,
    "reviewer-freeform",
    "guided-editor-search",
    ...guidedReviewerSpecs,
  ],
  [
    /onboarding|welcome|new-project|project-picker/,
    "onboarding",
    "welcome-new-project-menu",
  ],
  [/ccfddl|conference-deadline|project-picker/, "conference-deadline-picker"],
  [/project-navigation/, "project-navigation-harness"],
  [/git-/, "git-actions-harness"],
];

export function affectedChecks(files) {
  const paths = files.map((file) =>
    path.relative(root, path.resolve(root, file)).replaceAll("\\", "/"),
  );
  const changed = (...patterns) =>
    patterns.some((pattern) =>
      paths.some((file) => path.posix.matchesGlob(file, pattern)),
    );
  const commands = [];
  if (changed("apps/desktop/backend/**"))
    commands.push(["pnpm", "build:native", "--test"]);
  if (changed("packages/document-core/**", "scripts/*document-core.mjs")) {
    commands.push([
      "cargo",
      "test",
      "--manifest-path",
      "packages/document-core/Cargo.toml",
      "--locked",
    ]);
    commands.push(["pnpm", "test:document-core"]);
  }
  if (changed("apps/desktop-sidecar/**"))
    commands.push(["pnpm", "--filter", "@catalex/desktop-sidecar", "test"]);
  if (changed("apps/desktop/src/{main,preload}/**", "apps/desktop/src/*.ts"))
    commands.push([...desktop, "test:electron"]);
  if (changed("apps/desktop/src/renderer/**"))
    commands.push([...desktop, "test"]);
  if (changed("apps/desktop/e2e/**", "scripts/test-hygiene.mjs"))
    commands.push(["pnpm", "test:hygiene"]);

  const scriptTests = new Set();
  const specs = new Set();
  for (const file of paths) {
    if (file.startsWith("scripts/") && file.endsWith(".mjs")) {
      const test = file.replace(/(?:\.test)?\.mjs$/, ".test.mjs");
      if (existsSync(path.join(root, test))) scriptTests.add(test);
    }
    const spec = file.match(/^apps\/desktop\/(e2e\/[^/]+\.spec\.ts)$/)?.[1];
    if (
      spec &&
      !/(-performance|production-startup)\.spec\.ts$/.test(spec) &&
      existsSync(path.join(root, file))
    ) {
      specs.add(spec);
    }
    if (file === "apps/desktop/e2e/reviewer-helpers.ts") {
      for (const name of guidedReviewerSpecs) specs.add(`e2e/${name}.spec.ts`);
    }
    if (file === "apps/desktop/e2e/pdf-workspace.ts") {
      for (const name of pdfWorkspaceSpecs) specs.add(`e2e/${name}.spec.ts`);
    }
    if (file === "apps/desktop/e2e/workspace-layout.ts") {
      for (const name of [
        "csv-workspace-harness",
        "drawer-height-harness",
        "git-conflict-recovery",
        "input-transfer-harness",
        ...pdfWorkspaceSpecs,
        "ui-themes",
      ]) {
        specs.add(`e2e/${name}.spec.ts`);
      }
    }
    if (!/^apps\/desktop\/(src\/renderer|dev)\//.test(file)) continue;
    for (const [pattern, ...names] of browserAreas) {
      if (pattern.test(file)) {
        for (const name of names) specs.add(`e2e/${name}.spec.ts`);
      }
    }
  }
  if (scriptTests.size) commands.push(["node", "--test", ...scriptTests]);
  const browser = [
    ...desktop,
    "exec",
    "playwright",
    "test",
    "-c",
    "playwright.config.ts",
  ];
  if (specs.size) {
    commands.push([...browser, ...[...specs].sort(), "--workers=2"]);
  } else if (
    changed(
      "apps/desktop/{src/renderer,dev,e2e/fixtures}/**",
      "apps/desktop/{playwright.config,e2e/evidence}.ts",
    )
  ) {
    commands.push([...browser, "--grep", "@core\\b", "--workers=2"]);
  }

  // Only run the packaged pair unattended. Specialist and live scripts have local prerequisites.
  if (
    changed(
      "apps/desktop/src/{main/index.ts,preload/**}",
      "apps/desktop/electron-builder*.cjs",
      "apps/desktop/scripts/build-electron.mjs",
      "apps/desktop/e2e/electron/{smoke,profile-persistence-smoke}.mjs",
      "scripts/{build-desktop,verify-desktop}.mjs",
    )
  ) {
    commands.push(["pnpm", "verify:desktop"]);
  }
  return commands;
}

function changedFiles() {
  const status = execFileSync(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
    { cwd: root, encoding: "utf8" },
  );
  return status
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    options: { "dry-run": { type: "boolean" }, files: { type: "boolean" } },
    allowPositionals: true,
  });
  if (Boolean(values.files) !== Boolean(positionals.length))
    throw new Error("Usage: pnpm test:affected [--dry-run] [--files path ...]");
  const checks = affectedChecks(values.files ? positionals : changedFiles());
  if (!checks.length) console.log("No affected checks.");
  for (const [command, ...args] of checks) {
    console.log([command, ...args].join(" "));
    if (values["dry-run"]) continue;
    const pnpm = command === "pnpm" && process.env.npm_execpath;
    execFileSync(
      pnpm ? process.execPath : command,
      pnpm ? [pnpm, ...args] : args,
      {
        cwd: root,
        stdio: "inherit",
        env: { ...process.env, CATALEX_TEST_BACKGROUND_WINDOWS: "1" },
      },
    );
  }
}
