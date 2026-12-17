import { spawn } from "node:child_process";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import branding from "../branding.json" with { type: "json" };

const desktop = fileURLToPath(new URL("../apps/desktop", import.meta.url));
const service = path.join(
  desktop,
  "dist/native",
  `${branding.namespace}-desktop`,
);
const marker = "Catalex release canary 42.";
const source = [
  "\\documentclass{article}",
  "\\pagestyle{empty}",
  "\\begin{document}",
  marker,
  "\\end{document}",
  "",
].join("\n");

const agents = [
  {
    name: "claude",
    flags: ["--print", "--output-format", "--tools"],
    live: [
      "--bare",
      "--print",
      "--no-session-persistence",
      "--tools",
      "",
      "--",
    ],
    keys: ["ANTHROPIC_API_KEY"],
  },
  {
    name: "codex",
    help: ["app-server"],
    flags: ["--listen", "stdio://"],
    live: [
      "exec",
      "--ephemeral",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
    ],
    keys: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  },
  {
    name: "pi",
    flags: ["--mode", "rpc", "--print", "--no-session"],
    live: ["--print", "--no-session", "--no-tools"],
    keys: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"],
  },
  {
    name: "antigravity",
    binary: "agy",
    help: ["acp"],
    flags: ["--process-per-session", "--sandbox", "--log-file"],
    live: ["--sandbox", "--print"],
    keys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  },
];

export function canaryOptions(args, platform, env) {
  if (platform !== "darwin" || env.CI || env.GITHUB_ACTIONS)
    throw new Error("Run this manual canary locally on macOS, outside CI.");
  const { values } = parseArgs({
    args,
    options: { "paid-inference": { type: "boolean", default: false } },
  });
  return { paid: values["paid-inference"] };
}

// The only inherited setting is the search path. Keep CLI logins, caches,
// project discovery and TeX configuration out of the developer's profile.
export function isolatedEnv(root, env) {
  return {
    HOME: root,
    TMPDIR: root,
    XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    XDG_DATA_HOME: path.join(root, "data"),
    TECTONIC_CACHE_DIR: path.join(root, "Library/Caches/Tectonic"),
    PATH: [
      env.PATH,
      env.HOME && path.join(env.HOME, ".local/bin"),
      "/Library/TeX/texbin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ]
      .filter(Boolean)
      .join(path.delimiter),
    LANG: "en_US.UTF-8",
    NO_COLOR: "1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
  };
}

export function execute(command, args, { cwd, env, timeout = 15_000, cancel }) {
  return new Promise((resolve, reject) => {
    cancel?.throwIfAborted();
    const deadline = AbortSignal.timeout(timeout);
    const stop = cancel ? AbortSignal.any([deadline, cancel]) : deadline;
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    // latexmk can spawn several children. Only signal this probe's own group.
    const terminate = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") reject(error);
        }
      }
    };
    stop.addEventListener("abort", terminate, { once: true });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      stop.removeEventListener("abort", terminate);
      if (cancel?.aborted) reject(cancel.reason);
      else if (deadline.aborted)
        reject(new Error(`${path.basename(command)} timed out`));
      else if (code === 0) resolve(stdout.trim() || stderr.trim());
      // Never print agent input, credentials or the contents of a diagnostic log.
      else
        reject(
          new Error(`${path.basename(command)} exited with ${signal ?? code}`),
        );
    });
  });
}

export function report(log) {
  const counts = { PASS: 0, SKIP: 0, FAIL: 0 };
  function record(status, label, detail) {
    counts[status]++;
    log(`${status}  ${label}  ${detail}`);
  }
  return {
    counts,
    skip: (label, reason) => record("SKIP", label, reason),
    async check(label, run, optional = false) {
      try {
        const result = await run();
        if (!result) throw new Error("No output");
        record("PASS", label, result);
        return result;
      } catch (error) {
        if (error.name === "AbortError") throw error;
        if (optional && error.code === "ENOENT")
          record("SKIP", label, "not installed");
        else record("FAIL", label, error.message);
      }
    },
  };
}

async function version(run, command, args = ["--version"]) {
  const output = await run(command, args);
  const value = output.split(/\r?\n/).find((line) => /\d+\.\d+/.test(line));
  if (!value) throw new Error("Unrecognized version output");
  return value.trim();
}

export async function checkAgents(results, run, { paid }, env) {
  for (const agent of agents) {
    const command = agent.binary ?? agent.name;
    const label = agent.binary ? `${agent.name} (${command})` : command;
    const installed = await results.check(
      label,
      () => version(run, command),
      true,
    );
    if (!installed) continue;
    const compatible = await results.check(`${label} help`, async () => {
      const output = await run(command, [...(agent.help ?? []), "--help"]);
      // Match complete switches. For example, --print-startup-config does
      // not imply a command supports --print.
      const words = new Set(output.match(/[\w:/-]+/g));
      const missing = agent.flags.filter((flag) => !words.has(flag));
      if (missing.length) throw new Error(`Missing ${missing.join(", ")}`);
      return agent.flags.join(" ");
    });
    if (!paid || !compatible) continue;
    await results.check(`${label} live inference`, async () => {
      const credentials = {};
      for (const key of agent.keys) if (env[key]) credentials[key] = env[key];
      const reply = await run(
        command,
        [...agent.live, "Respond with only the word CANARY. Do not use tools."],
        { credentials, timeout: 90_000 },
      );
      if (reply.trim() !== "CANARY") throw new Error("Unexpected reply");
      return "expected reply";
    });
  }
  if (!paid) results.skip("Live inference", "--paid-inference was not set");
}

export function checkSyncTeX(compressed) {
  const sync = gunzipSync(compressed).toString("utf8");
  const input = sync.match(/^Input:(\d+):(?:.*\/)?main\.tex$/m)?.[1];
  const line = source.split("\n").indexOf(marker) + 1;
  // Both engines can write a byte-offset record between Content and page 1.
  const page = sync.match(
    /^Content:\s*(?:!\d+\s*)?\{1\s+([\s\S]*?)^\}1$/m,
  )?.[1];
  if (
    !/^SyncTeX Version:/m.test(sync) ||
    !input ||
    !page ||
    !new RegExp(`^\\D${input},${line}:`, "m").test(page)
  )
    throw new Error("Missing SyncTeX source or page mapping");
}

export function checkText(text) {
  const normalized = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (normalized !== marker) throw new Error("Unexpected MuPDF text");
  return normalized;
}

async function readOutput(dir) {
  checkSyncTeX(await fs.readFile(path.join(dir, "main.synctex.gz")));
  const { Document } = await import("mupdf");
  const pdf = Document.openDocument(
    await fs.readFile(path.join(dir, "main.pdf")),
    "application/pdf",
  );
  let page;
  let text;
  try {
    if (pdf.countPages() !== 1) throw new Error("Expected one page");
    page = pdf.loadPage(0);
    text = page.toStructuredText();
    return checkText(text.asText());
  } finally {
    text?.destroy();
    page?.destroy();
    pdf.destroy();
  }
}

async function checkTeX(results, run, env) {
  const latexmk = await results.check(
    "latexmk",
    () => version(run, "latexmk", ["-v"]),
    true,
  );
  const pdflatex = await results.check(
    "pdflatex",
    () => version(run, "pdflatex"),
    true,
  );
  const engine = latexmk ? "latexmk" : pdflatex ? "pdflatex" : null;
  async function compile(name, command, args) {
    const cwd = path.join(env.HOME, name);
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd, "main.tex"), source);
    await run(command, [...args, "main.tex"], { cwd, timeout: 120_000 });
    return readOutput(cwd);
  }
  let local;
  if (engine) {
    local = await results.check(`${engine} PDF + SyncTeX`, () =>
      compile("local", engine, [
        ...(latexmk ? ["-norc", "-pdf"] : []),
        "-interaction=nonstopmode",
        "-halt-on-error",
        "-synctex=1",
        "-no-shell-escape",
      ]),
    );
  } else results.skip("Local TeX", "no local compiler available");

  const tectonic = await results.check(
    "Bundled Tectonic (Cargo.lock)",
    async () => {
      await fs.access(service, constants.X_OK).catch(() => {
        throw new Error("Run pnpm build:native first");
      });
      const lock = await fs.readFile(
        path.join(desktop, "backend/Cargo.lock"),
        "utf8",
      );
      return lock.match(/^name = "tectonic"\s+version = "([^"]+)"/m)?.[1];
    },
  );
  let bundled;
  if (tectonic) {
    bundled = await results.check("Tectonic PDF + SyncTeX", async () => {
      // Reuse downloaded TeX packages, never the user's configuration or projects.
      const cache = path.join(os.homedir(), "Library/Caches/Tectonic");
      await fs
        .cp(cache, env.TECTONIC_CACHE_DIR, {
          recursive: true,
          mode: constants.COPYFILE_FICLONE,
          filter: async (file) => !(await fs.lstat(file)).isSymbolicLink(),
        })
        .catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      return compile("bundled", service, [
        "--tectonic-compile",
        path.join(env.HOME, "bundled"),
      ]);
    });
  }
  if (local && bundled) {
    await results.check("MuPDF text parity", () => {
      if (local !== bundled) throw new Error("Text differs between compilers");
      return "identical";
    });
  } else results.skip("MuPDF text parity", "requires both compiler outputs");
}

export async function withTempHome(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalex-canary-"));
  try {
    return await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main(cancel) {
  const options = canaryOptions(
    process.argv.slice(2),
    process.platform,
    process.env,
  );
  const results = report(console.log);
  await withTempHome(async (root) => {
    const env = isolatedEnv(root, process.env);
    const run = (command, args, { credentials, cwd = root, timeout } = {}) =>
      execute(command, args, {
        cwd,
        env: { ...env, ...credentials },
        timeout,
        cancel,
      });
    await results.check("macOS", () =>
      version(run, "/usr/bin/sw_vers", ["-productVersion"]),
    );
    await results.check("Node", () => process.version);
    await results.check(
      "pnpm",
      () =>
        process.env.npm_config_user_agent?.match(/^pnpm\/(\S+)/)?.[1] ??
        version(run, "pnpm"),
    );
    await checkTeX(results, run, env);
    await checkAgents(results, run, options, process.env);
  });
  const { PASS, SKIP, FAIL } = results.counts;
  console.log(`Total  PASS ${PASS}  SKIP ${SKIP}  FAIL ${FAIL}`);
  if (FAIL) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => controller.abort());
  main(controller.signal).catch((error) => {
    console.error(`FAIL  Local canary  ${error.message}`);
    process.exitCode = 1;
  });
}
