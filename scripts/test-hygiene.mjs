import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Ratchet for e2e/**/*.spec.ts. Lower this when removing sleeps. Never raise it.
const maxTimeouts = 75;
const maxCoreCases = 40;
const maxReleaseCases = 120;
const groups = ["core", "specialist", "localCanary", "support"];

// Use CI's discovery and grep so loops, describe tags and per-case tags count
// exactly as they do on the runner. --list launches neither Vite nor Chromium.
function countDiscovered(desktop, grep) {
  const require = createRequire(
    new URL("../apps/desktop/package.json", import.meta.url),
  );
  const cli = require.resolve("@playwright/test/cli");
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [
        cli,
        "test",
        "-c",
        "playwright.config.ts",
        "--list",
        "--grep",
        grep,
        "--reporter=json",
      ],
      { cwd: desktop, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
    ),
  );
  function count(suite) {
    let total = 0;
    for (const spec of suite.specs ?? []) total += spec.tests.length;
    for (const child of suite.suites ?? []) total += count(child);
    return total;
  }
  return count(report);
}

export function checkBrowserLimits(desktop) {
  const errors = [];
  for (const [label, grep, ceiling] of [
    ["@core", "@core\\b", maxCoreCases],
    ["@core|@release", "@core\\b|@release\\b", maxReleaseCases],
  ]) {
    const cases = countDiscovered(desktop, grep);
    if (cases > ceiling) {
      errors.push(
        `${label} cases: ${cases} (ceiling ${ceiling}). Replace a journey before adding one.`,
      );
    }
  }
  return errors;
}

function checkManifest(directory, errors) {
  const manifest = JSON.parse(
    readFileSync(path.join(directory, "manifest.json"), "utf8"),
  );
  const files = new Set(
    readdirSync(directory).filter((name) => name.endsWith(".mjs")),
  );
  const seen = new Set();
  for (const group of Object.keys(manifest)) {
    if (!groups.includes(group))
      errors.push(`Unknown Electron group: ${group}`);
  }
  for (const group of groups) {
    if (!Array.isArray(manifest[group])) {
      errors.push(`Expected an array for ${group}`);
      continue;
    }
    for (const name of manifest[group]) {
      if (seen.has(name)) errors.push(`Duplicate Electron entry: ${name}`);
      if (!files.has(name)) errors.push(`Missing Electron file: ${name}`);
      seen.add(name);
    }
  }
  for (const name of files) {
    if (!seen.has(name)) errors.push(`Unregistered Electron file: ${name}`);
  }
}

function hasRawScreenshot(source) {
  // Only match a call that ends the statement. Chained assertions use the buffer.
  const capture = /\.screenshot\s*\(\s*(\{[^;]*?\})\s*,?\s*\)\s*(?=;|}|$)/g;
  // The page or locator must start the statement, excluding assignments and returns.
  const standaloneTarget =
    /(?:^|[;{}]|\bif\s*\([^;]*?\)|\/\/[^\n]*\n|\*\/)\s*(?:(?:await|void)\s+)?[\w$]+(?:\s*\.[\w$]+)*(?:\s*\([^;]*\))?\s*$/;
  for (const match of source.matchAll(capture)) {
    if (!/\bpath["']?\s*[:,}]/.test(match[1])) continue;
    if (standaloneTarget.test(source.slice(0, match.index))) return true;
  }
  return false;
}

function* browserSpecs(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* browserSpecs(file);
    else if (entry.isFile() && entry.name.endsWith(".spec.ts")) yield file;
  }
}

export function checkHygiene(e2e, ceiling = maxTimeouts) {
  const errors = [];
  checkManifest(path.join(e2e, "electron"), errors);
  let timeouts = 0;
  for (const file of browserSpecs(e2e)) {
    const source = readFileSync(file, "utf8");
    if (hasRawScreenshot(source)) {
      errors.push(
        `${path.relative(e2e, file)}: use saveEvidence for unasserted screenshots.`,
      );
    }
    timeouts += source.match(/\.waitForTimeout\s*\(/g)?.length ?? 0;
  }
  if (timeouts > ceiling) {
    errors.push(
      `waitForTimeout calls: ${timeouts} (ceiling ${ceiling}). Wait for an observable condition instead.`,
    );
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const desktop = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
  const errors = [
    ...checkHygiene(path.join(desktop, "e2e")),
    ...checkBrowserLimits(desktop),
  ];
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Electron manifest and browser test hygiene passed.");
  }
}
