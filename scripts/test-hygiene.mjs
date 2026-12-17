import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Ratchet for e2e/*.spec.ts. Lower this when removing sleeps. Never raise it.
const maxTimeouts = 243;
const groups = ["core", "specialist", "localCanary", "support"];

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

export function checkHygiene(e2e, ceiling = maxTimeouts) {
  const errors = [];
  checkManifest(path.join(e2e, "electron"), errors);
  let timeouts = 0;
  for (const file of readdirSync(e2e)) {
    if (!file.endsWith(".spec.ts")) continue;
    const source = readFileSync(path.join(e2e, file), "utf8");
    if (hasRawScreenshot(source)) {
      errors.push(`${file}: use saveEvidence for unasserted screenshots.`);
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
  const errors = checkHygiene(
    fileURLToPath(new URL("../apps/desktop/e2e/", import.meta.url)),
  );
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Electron manifest and browser test hygiene passed.");
  }
}
