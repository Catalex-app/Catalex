import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test(
  "--test runs only the locked native tests and propagates failures",
  { skip: process.platform === "win32" },
  (t) => {
    const bin = mkdtempSync(path.join(tmpdir(), "catalex-native-test-"));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const script = fileURLToPath(new URL("build-native.mjs", import.meta.url));
    const manifest = path.resolve(
      path.dirname(script),
      "../apps/desktop/backend/Cargo.toml",
    );
    writeFileSync(path.join(bin, "brew"), "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    writeFileSync(
      path.join(bin, "cargo"),
      '#!/bin/sh\nprintf "%s\\n" "$@" >> "$LOG"\nexit "$STATUS"\n',
      { mode: 0o755 },
    );
    for (const status of [0, 1]) {
      const log = path.join(bin, `cargo-${status}.log`);
      const result = spawnSync(process.execPath, [script, "--test"], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: bin,
          TECTONIC_DEP_BACKEND: "pkg-config",
          LOG: log,
          STATUS: String(status),
        },
      });
      assert.equal(result.status, status, result.stderr);
      assert.deepEqual(readFileSync(log, "utf8").trimEnd().split("\n"), [
        "test",
        "--manifest-path",
        manifest,
        "--locked",
      ]);
    }
  },
);

test(
  "macOS discovery retains installed opt aliases when brew reports an uninstalled version",
  { skip: process.platform !== "darwin" },
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "catalex-native-discovery-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = path.join(root, "bin");
    const scripts = path.join(root, "scripts");
    const prefix = path.join(root, "homebrew");
    const installed = path.join(prefix, "opt/icu4c");
    const log = path.join(root, "cargo-environment.json");
    for (const directory of [
      bin,
      scripts,
      ...["lib/pkgconfig", "include"].map((name) => path.join(installed, name)),
    ])
      mkdirSync(directory, { recursive: true });
    const script = fileURLToPath(new URL("build-native.mjs", import.meta.url));
    writeFileSync(path.join(scripts, "build-native.mjs"), readFileSync(script));
    writeFileSync(path.join(root, "branding.json"), '{"namespace":"catalex"}');
    const fixture = (name, source) => {
      const file = path.join(bin, name);
      writeFileSync(file, `#!${process.execPath}\n${source}\n`);
      chmodSync(file, 0o755);
    };
    fixture(
      "brew",
      `console.log(process.argv.length === 3 ? ${JSON.stringify(prefix)} : ${JSON.stringify(path.join(prefix, "opt/icu4c@new-uninstalled"))});`,
    );
    // Capture the environment passed to the real build entry point, then stop
    // before compiling or packaging anything.
    fixture(
      "cargo",
      `require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.env)); process.exit(7);`,
    );
    const result = spawnSync(
      process.execPath,
      [path.join(scripts, "build-native.mjs")],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          TECTONIC_DEP_BACKEND: "pkg-config",
          PKG_CONFIG_PATH: "",
          CPATH: "",
          LIBRARY_PATH: "",
        },
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cargo failed \(7\)/);
    const environment = JSON.parse(readFileSync(log, "utf8"));
    for (const [variable, directory] of [
      ["PKG_CONFIG_PATH", "lib/pkgconfig"],
      ["CPATH", "include"],
      ["LIBRARY_PATH", "lib"],
    ]) {
      assert.ok(
        environment[variable]
          .split(path.delimiter)
          .includes(path.join(installed, directory)),
        `${variable} omitted the installed ICU alias`,
      );
      assert.ok(!environment[variable].includes("uninstalled"));
    }
  },
);
