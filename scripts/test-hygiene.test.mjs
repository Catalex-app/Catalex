import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { saveEvidence } from "../apps/desktop/e2e/evidence.ts";
import { checkCoreLimit, checkHygiene } from "./test-hygiene.mjs";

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

test("core counts discovered cases, including loops, suite tags and individual tags", (t) => {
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
    test("one explicit tag", { tag: "@core" }, () => {});
    test("unrelated @coreography", () => {});
  `;
  writeFileSync(spec, cases);
  assert.deepEqual(checkCoreLimit(dir), []);
  writeFileSync(spec, `${cases} test("one too many @core", () => {});`);
  assert.match(checkCoreLimit(dir).join(), /@core cases: 41 .*ceiling 40/);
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
