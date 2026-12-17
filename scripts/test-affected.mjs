import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const desktop = ["pnpm", "-C", "apps/desktop"];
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
  [/markdown/, "markdown-preview-harness"],
  [/comment|document-store/, "editor-comments-harness"],
  [/reviewer/, "reviewer-freeform"],
  [/onboarding/, "onboarding"],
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
    commands.push([...browser, "--grep", "@core\\b"]);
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
