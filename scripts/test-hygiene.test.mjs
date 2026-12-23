import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { saveEvidence } from "../apps/desktop/e2e/evidence.ts";
import manifest from "../apps/desktop/e2e/electron/manifest.json" with {
  type: "json",
};
import desktop from "../apps/desktop/package.json" with { type: "json" };
import {
  checkBrowserLimits,
  checkFocusHygiene,
  checkHygiene,
} from "./test-hygiene.mjs";

function fixture(t, overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "catalex-hygiene-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const electron = path.join(dir, "electron");
  mkdirSync(electron);
  writeFileSync(path.join(electron, "smoke.mjs"), "");
  writeFileSync(
    path.join(electron, "manifest.json"),
    JSON.stringify({
      core: ["smoke.mjs"],
      specialist: [],
      localCanary: [],
      support: [],
      ...overrides,
    }),
  );
  return dir;
}

test("manifest reports orphans, stale files and duplicates across groups", (t) => {
  const dir = fixture(t, { specialist: ["smoke.mjs", "missing.mjs"] });
  writeFileSync(path.join(dir, "electron", "orphan.mjs"), "");
  assert.deepEqual(checkHygiene(dir), [
    "Duplicate Electron entry: smoke.mjs",
    "Missing Electron file: missing.mjs",
    "Unregistered Electron file: orphan.mjs",
  ]);
});

test("the eight packaged journeys and PR pair have direct scripts and use no dev renderer", () => {
  assert.equal(manifest.core.length, 8);
  assert.ok(manifest.core.includes("launch-and-profile.mjs"));
  assert.ok(manifest.support.includes("packaged-harness.mjs"));
  const pair = ["smoke.mjs", "profile-persistence-smoke.mjs"];
  for (const file of [...manifest.core, ...pair]) {
    assert.ok(
      Object.values(desktop.scripts).includes(`node e2e/electron/${file}`),
      file,
    );
    const source = readFileSync(
      new URL(`../apps/desktop/e2e/electron/${file}`, import.meta.url),
      "utf8",
    );
    // Only the duplicate process probes dev mode. It must exit before loading a renderer.
    assert.doesNotMatch(
      file === "profile-persistence-smoke.mjs"
        ? source.replace('CATALEX_DEV_URL: "http://127.0.0.1:1"', "")
        : source,
      /CATALEX_DEV_URL|\/src\/renderer\/|from ["']vite["']/,
    );
    if (file === "launch-and-profile.mjs") {
      for (const check of pair) assert.ok(source.includes(check));
    } else {
      assert.match(source, /packaged-harness\.mjs/);
    }
  }
});

test("standalone path captures must use saveEvidence, buffer checks may use screenshot", (t) => {
  const dir = fixture(t);
  const spec = path.join(dir, "page.spec.ts");
  writeFileSync(
    path.join(dir, "evidence.ts"),
    "await page.screenshot({ path });",
  );
  writeFileSync(
    spec,
    [
      "await saveEvidence(page, file);",
      "const pixels = await page.screenshot({ path: file });",
      "expect(await page.screenshot({ path: file })).toEqual(pixels);",
      'expect.soft(await page.locator("main").screenshot({ path: file })).toEqual(pixels);',
      "await page.screenshot({ path: file }).then(checkPixels);",
      "const capture = () =>\n  page.screenshot({ path: file });",
      "return page.screenshot({ path: file });",
      "await page.screenshot();",
    ].join("\n"),
  );
  assert.deepEqual(checkHygiene(dir), []);
  for (const code of [
    "await page.screenshot({ path: file });",
    "page.screenshot({ path });",
    "if (enabled) await dialog.screenshot({ path: file });",
    "// Capture a frame.\nawait page.screenshot({ path: file });",
    '/* Capture */ await getPage().screenshot({ "path": file });',
    "await page.locator('main')\n.first()\n.screenshot({\n animations: 'disabled',\n path: file });",
  ]) {
    writeFileSync(spec, code);
    assert.match(checkHygiene(dir).join(), /page.spec.ts.*saveEvidence/);
  }
});

test("UI and Settings reject every legacy focus token even below the ceiling", (t) => {
  const dir = fixture(t);
  for (const area of ["ui", "settings"]) {
    const folder = path.join(dir, "components", area, "nested");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, "input.tsx"),
      '"focus:ring-[3px] peer-focus-visible:ring-ring/50 focus-within:border-ring"',
    );
    writeFileSync(
      path.join(folder, "trigger.css"),
      ".button { @apply outline-ring }",
    );
    writeFileSync(
      path.join(folder, "input.test.tsx"),
      '"focus-visible:ring-ring"',
    );
  }
  const errors = checkFocusHygiene(dir);
  assert.equal(errors.length, 8);
  for (const area of ["ui", "settings"]) {
    for (const token of [
      "ring-[3px]",
      "ring-ring",
      "border-ring",
      "outline-ring",
    ]) {
      const file = token === "outline-ring" ? "trigger.css" : "input.tsx";
      assert.ok(
        errors.some(
          (error) =>
            error.includes(path.join(area, "nested", file)) &&
            error.includes(token),
        ),
      );
    }
  }
});

test("the focus ceiling counts occurrences outside shared controls and ignores tests", (t) => {
  const dir = fixture(t);
  const folder = path.join(dir, "components", "workspace");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    path.join(folder, "styles.ts"),
    '"focus-visible:ring-ring/50 focus-within:border-ring peer-focus-visible:outline-ring"',
  );
  writeFileSync(
    path.join(folder, "row.tsx"),
    '"ring-[3px] focus:border-foreground hover:bg-muted"',
  );
  writeFileSync(path.join(folder, "row.css"), ".row { @apply outline-ring }");
  writeFileSync(
    path.join(folder, "styles.test.ts"),
    '"focus-visible:ring-ring"',
  );
  assert.deepEqual(checkFocusHygiene(dir, 5), []);
  assert.match(checkFocusHygiene(dir, 4).join(), /5 .*ceiling 4/);
});

test("the sleep ceiling covers all occurrences across specs", (t) => {
  const dir = fixture(t);
  writeFileSync(
    path.join(dir, "a.spec.ts"),
    "page.waitForTimeout(1); page.waitForTimeout(2);",
  );
  writeFileSync(path.join(dir, "b.spec.ts"), "await page.waitForTimeout(3);");
  assert.deepEqual(checkHygiene(dir, 3), []);
  assert.match(checkHygiene(dir, 2).join(), /3 .*ceiling 2/);
});

test("nested specs count toward screenshot and sleep checks outside node_modules", (t) => {
  const dir = fixture(t);
  const nested = path.join("workspace", "editor");
  for (const folder of [
    nested,
    path.join("workspace", "node_modules", "lib"),
  ]) {
    mkdirSync(path.join(dir, folder), { recursive: true });
    writeFileSync(
      path.join(dir, folder, "edit.spec.ts"),
      "await page.screenshot({ path }); await page.waitForTimeout(1);",
    );
  }
  assert.deepEqual(checkHygiene(dir, 0), [
    `${path.join(nested, "edit.spec.ts")}: use saveEvidence for unasserted screenshots.`,
    "waitForTimeout calls: 1 (ceiling 0). Wait for an observable condition instead.",
  ]);
});

test("browser limits count loops and inherited tags, counting overlaps once", (t) => {
  const dir = fixture(t);
  const require = createRequire(
    new URL("../apps/desktop/package.json", import.meta.url),
  );
  const playwright = JSON.stringify(require.resolve("@playwright/test"));
  writeFileSync(path.join(dir, "playwright.config.ts"), "export default {};");
  const spec = path.join(dir, "journeys.spec.ts");
  const cases = `
    const { test } = require(${playwright});
    test.describe("editor @core", () => {
      for (let i = 0; i < 39; i++) test("edit " + i, () => {});
    });
    test("both tags", { tag: ["@core", "@release"] }, () => {});
    test.describe("regression", { tag: "@release" }, () => {
      for (let i = 0; i < 80; i++) test("release " + i, () => {});
    });
    test("unrelated @coreography @releases", () => {});
  `;
  writeFileSync(spec, cases);
  assert.deepEqual(checkBrowserLimits(dir), []);
  writeFileSync(spec, `${cases} test("one too many @core", () => {});`);
  const errors = checkBrowserLimits(dir);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /@core cases: 41 .*ceiling 40/);
  assert.match(errors[1], /@core\|@release cases: 121 .*ceiling 120/);
  writeFileSync(spec, `${cases} test("extra @release", () => {});`);
  const releaseOnly = checkBrowserLimits(dir);
  assert.equal(releaseOnly.length, 1);
  assert.match(releaseOnly[0], /@core\|@release cases: 121 .*ceiling 120/);
});

test("evidence capture is opt-in and forwards options after creating directories", async (t) => {
  const previous = process.env.CATALEX_SAVE_SHOTS;
  t.after(() => {
    if (previous === undefined) delete process.env.CATALEX_SAVE_SHOTS;
    else process.env.CATALEX_SAVE_SHOTS = previous;
  });
  const file = path.join(fixture(t), "nested", "shots", "image.png");
  const calls = [];
  const target = {
    screenshot(options) {
      calls.push(options);
      writeFileSync(options.path, "image");
    },
  };
  delete process.env.CATALEX_SAVE_SHOTS;
  await saveEvidence(target, file);
  process.env.CATALEX_SAVE_SHOTS = "0";
  await saveEvidence(target, { path: file });
  assert.equal(existsSync(path.dirname(file)), false);
  assert.deepEqual(calls, []);

  process.env.CATALEX_SAVE_SHOTS = "1";
  await saveEvidence(target, file);
  await saveEvidence(target, { path: file, animations: "disabled" });
  assert.deepEqual(calls, [
    { path: file },
    { path: file, animations: "disabled" },
  ]);
});
