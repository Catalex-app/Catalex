import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const renderer = "apps/desktop/src/renderer/";
const nativeDirectories = [
  "apps/desktop/src/main/",
  "apps/desktop/src/preload/",
  "apps/desktop/backend/",
  "apps/desktop/e2e/electron/",
  "apps/desktop-sidecar/",
  "packages/document-core/",
  "scripts/",
  `${renderer}lib/desktop/`,
];
const nativeFiles = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "branding.json",
  "apps/desktop/package.json",
  "apps/desktop/vite.config.ts",
  ".github/workflows/tests.yml",
  "apps/desktop/src/shared/ipc-contracts.ts",
  "apps/desktop/src/shared/ipc-contracts.fixtures.json",
  ".github/workflows/release-tests.yml",
  ".github/workflows/build-desktop.yml",
  ...[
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
  ].map((file) => renderer + file),
]);

function safeToSkip(file) {
  if (file.startsWith("docs/") || /^[^/]+\.md$/.test(file)) return true;
  if (file.startsWith("apps/desktop/e2e/"))
    return /^apps\/desktop\/e2e\/(?:[^/]+\.spec\.ts|fixtures\/.+|evidence\.ts)$/.test(
      file,
    );
  if (!file.startsWith(renderer)) return false;
  const relative = file.slice(renderer.length);
  return (
    /^(?:components|styles|assets|dev|__tests__)\//.test(relative) ||
    /\.test\.tsx?$/.test(relative)
  );
}

export function classifyChanges(
  files,
  { eventName, ref, baseRef, forceNative } = {},
) {
  const reasons = new Set();
  if (forceNative) reasons.add("Native verification requested");
  if (eventName === "workflow_dispatch") reasons.add("Manual workflow");
  if (eventName === "push" && ref === "refs/heads/main")
    reasons.add("Push to main");
  if (eventName === "pull_request" && baseRef === "main")
    reasons.add("Pull request to main");
  if (!Array.isArray(files) || !files.length)
    reasons.add("Empty or unavailable change range");
  else
    for (const file of files) {
      if (
        typeof file !== "string" ||
        file.includes("\\") ||
        file.split("/").some((part) => !part || part === "." || part === "..")
      ) {
        reasons.add("Invalid path");
      } else if (
        nativeFiles.has(file) ||
        nativeDirectories.some((prefix) => file.startsWith(prefix)) ||
        /^apps\/desktop\/electron-builder[^/]*\.cjs$/.test(file)
      ) {
        reasons.add("Desktop boundary or build inputs changed");
      } else if (!safeToSkip(file)) reasons.add("Unclassified path");
    }
  return { runNative: reasons.size > 0, reasons: [...reasons] };
}

// Compare the entire push, or the PR head against its merge base. With rename
// detection off, a move out of a sensitive directory also reports the deletion.
export function changedPaths(eventName, base, head, git = execFileSync) {
  if (
    ![base, head].every(
      (sha) => /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha),
    )
  )
    return [];
  if (eventName !== "push" && eventName !== "pull_request") return [];
  const range = base + (eventName === "pull_request" ? "..." : "..") + head;
  try {
    return git(
      "git",
      ["diff", "--no-renames", "--name-only", "-z", range, "--"],
      {
        encoding: "utf8",
      },
    )
      .split("\0")
      .filter(Boolean);
  } catch {
    // For example, the previous tip of a force-pushed branch may not exist.
    return [];
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {
    GITHUB_EVENT_NAME: eventName,
    BASE_SHA,
    HEAD_SHA,
    GITHUB_OUTPUT,
  } = process.env;
  const files = changedPaths(eventName, BASE_SHA, HEAD_SHA);
  const { runNative, reasons } = classifyChanges(files, {
    eventName,
    ref: process.env.GITHUB_REF,
    baseRef: process.env.GITHUB_BASE_REF,
    forceNative: process.env.FORCE_NATIVE === "true",
  });
  console.log(
    reasons.join(", ") ||
      "Only renderer UI, tests, harnesses or documentation changed",
  );
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `run_native=${runNative}\n`);
}
