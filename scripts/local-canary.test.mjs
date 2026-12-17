import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  canaryOptions,
  checkAgents,
  checkSyncTeX,
  checkText,
  execute,
  isolatedEnv,
  report,
  withTempHome,
} from "./local-canary.mjs";

test("the local canary rejects CI, non-Mac hosts and ambiguous opt-ins", () => {
  const args = ["--paid-inference"];
  assert.deepEqual(canaryOptions([], "darwin", {}), { paid: false });
  assert.deepEqual(canaryOptions(args, "darwin", {}), { paid: true });
  for (const env of [{ CI: "1" }, { GITHUB_ACTIONS: "true" }])
    assert.throws(() => canaryOptions(args, "darwin", env), /outside CI/);
  assert.throws(() => canaryOptions([], "linux", {}), /macOS/);
  assert.throws(() => canaryOptions(["--paid"], "darwin", {}));
  assert.throws(() => canaryOptions(["--paid-inference=false"], "darwin", {}));
});

const help = {
  claude: "--print --output-format --tools",
  codex: "--listen <URL>\nSupported values: `stdio://` (default), `unix://`",
  pi: "--mode text json rpc --print --no-session",
  agy: "--sandbox --log-file --process-per-session",
};

test("agent probes check production interfaces and record versions without user state or prompts", async () => {
  const lines = [];
  const calls = [];
  const results = report((line) => lines.push(line));
  const run = async (name, args, options) => {
    assert.equal(options, undefined);
    calls.push([name, ...args].join(" "));
    return args[0] === "--version" ? `${name} 1.2.3` : help[name];
  };
  await checkAgents(
    results,
    run,
    { paid: false },
    { OPENAI_API_KEY: "fixture" },
  );
  assert.deepEqual(calls, [
    "claude --version",
    "claude --help",
    "codex --version",
    "codex app-server --help",
    "pi --version",
    "pi --help",
    "agy --version",
    "agy acp --help",
  ]);
  assert.equal(lines.filter((line) => line.includes("1.2.3")).length, 4);
  assert.match(lines.at(-1), /SKIP.*--paid-inference/);
  assert.deepEqual(results.counts, { PASS: 8, SKIP: 1, FAIL: 0 });
});

test("only absent tools skip, incompatible or broken tools fail independently", async () => {
  const lines = [];
  const results = report((line) => lines.push(line));
  const run = async (name, args) => {
    if (name === "claude")
      throw Object.assign(new Error("absent"), { code: "ENOENT" });
    if (name === "codex")
      return args[0] === "--version" ? "0.1.0" : "--listen-extra stdio://";
    if (name === "pi") return "unrecognized";
    throw new Error("exit 2");
  };
  await checkAgents(results, run, { paid: false }, {});
  assert.deepEqual(results.counts, { PASS: 1, SKIP: 2, FAIL: 3 });
  assert.match(lines.join("\n"), /SKIP.*claude.*not installed/);
  assert.match(lines.join("\n"), /FAIL.*codex.*--listen/);
  assert.match(lines.join("\n"), /FAIL.*pi.*version/);
  assert.match(lines.join("\n"), /FAIL.*antigravity.*exit 2/);
});

test("explicit paid probes use a fixed prompt and pass credentials only to the relevant tool", async () => {
  const lines = [];
  const results = report((line) => lines.push(line));
  const live = [];
  const run = async (name, args, options) => {
    if (args[0] === "--version") return "2.3.4";
    if (args.includes("--help")) return help[name];
    live.push(name);
    assert.match(args.at(-1), /CANARY/);
    assert.deepEqual(
      options.credentials,
      name === "codex" ? { CODEX_API_KEY: "fixture" } : {},
    );
    return name === "pi" ? "wrong answer" : "CANARY";
  };
  await checkAgents(
    results,
    run,
    { paid: true },
    { CODEX_API_KEY: "fixture", HOME: "private" },
  );
  assert.deepEqual(live, ["claude", "codex", "pi", "agy"]);
  assert.deepEqual(results.counts, { PASS: 11, SKIP: 0, FAIL: 1 });
  assert.doesNotMatch(lines.join("\n"), /fixture|wrong answer|private/);
});

test("SyncTeX must map the sample line to the correct source and page", () => {
  const sync = [
    "SyncTeX Version:1",
    "Input:2:/tmp/./main.tex",
    "Content:",
    "!226",
    "{1",
    "x2,4:888,999",
    "}1",
  ].join("\n");
  checkSyncTeX(gzipSync(sync));
  checkSyncTeX(gzipSync(sync.replace("!226\n", "")));
  for (const bad of [
    sync.replace("main.tex", "other.tex"),
    sync.replace("x2,4", "x1,4"),
    sync.replace("x2,4", "x2,3"),
    sync.replace("{1", "{2"),
  ])
    assert.throws(() => checkSyncTeX(gzipSync(bad)), /mapping/);
  assert.throws(() => checkSyncTeX(Buffer.from("not gzip")));
});

test("MuPDF output tolerates whitespace but rejects blank and incorrect pages", () => {
  assert.equal(
    checkText(" Catalex\nrelease  canary 42.\n"),
    "Catalex release canary 42.",
  );
  for (const bad of [
    "",
    "A different page",
    "Catalex release canary 42. Extra",
  ])
    assert.throws(() => checkText(bad), /MuPDF/);
});

test("probes use a disposable home and clean it after a failure", async () => {
  let dir;
  await assert.rejects(
    withTempHome(async (root) => {
      dir = root;
      const env = isolatedEnv(root, {
        HOME: "/private-home",
        PATH: "/usr/bin",
        CODEX_HOME: "/saved",
        OPENAI_API_KEY: "fixture",
        TEXMFHOME: "/personal",
      });
      assert.equal(env.HOME, root);
      assert.equal(env.TMPDIR, root);
      assert.equal(env.CODEX_HOME, undefined);
      assert.equal(env.OPENAI_API_KEY, undefined);
      assert.equal(env.TEXMFHOME, undefined);
      assert.ok(env.XDG_CONFIG_HOME.startsWith(root));
      await fs.writeFile(path.join(root, "main.tex"), "fixture");
      await execute(process.execPath, ["-e", "process.exit(7)"], {
        cwd: root,
        env,
      });
    }),
    /exited with 7/,
  );
  await assert.rejects(fs.stat(dir), { code: "ENOENT" });
});

test(
  "an unresponsive probe is stopped and a missing command can be distinguished",
  {
    skip: process.platform === "win32",
  },
  async () => {
    await withTempHome(async (cwd) => {
      const env = isolatedEnv(cwd, {});
      await assert.rejects(
        execute(path.join(cwd, "missing"), [], { cwd, env }),
        { code: "ENOENT" },
      );
      await assert.rejects(
        execute(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          cwd,
          env,
          timeout: 100,
        }),
        /timed out/,
      );
      const controller = new AbortController();
      const probe = execute(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        {
          cwd,
          env,
          cancel: controller.signal,
        },
      );
      controller.abort();
      await assert.rejects(probe, { name: "AbortError" });
    });
  },
);
