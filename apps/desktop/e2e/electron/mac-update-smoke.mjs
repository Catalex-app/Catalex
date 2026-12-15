// Run with node from apps/desktop. Only the standalone test entry can redirect
// updater traffic. Neither this entry nor its config is packaged in Catalex.
import { build } from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import {
  statSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  createReadStream,
} from "node:fs";
import { pipeline } from "node:stream/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import updates from "../../electron-builder.updates.cjs";
import { once } from "node:events";
import path from "node:path";
import { strict as assert } from "node:assert";

assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
mkdirSync("release", { recursive: true });
const root = mkdtempSync(path.resolve("release/updater-"));
const env = {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
  CATALEX_TEST_BACKGROUND_WINDOWS: "1",
};
const name = "CatalexUpdaterTest";
const entry = path.relative(".", path.join(root, "test.cjs"));
await build({
  entryPoints: ["e2e/electron/updater-entry.mjs"],
  outfile: entry,
  platform: "node",
  bundle: true,
  external: ["electron"],
});
const config = path.join(root, "config.cjs");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const base = `Catalex-${version}-arm64`;
for (const target of ["release", "client"]) {
  const options = {
    appId: "org.catalex.updatertest",
    productName: name,
    directories: { output: path.join(root, target) },
    files: [
      { from: path.dirname(entry), to: ".", filter: ["test.cjs"] },
      "package.json",
      "!node_modules/**",
    ],
    extraResources: [],
    extraMetadata: {
      main: "test.cjs",
      name: "catalex-updater-test",
      ...(target === "client" ? { version: "0.0.1" } : {}),
    },
    detectUpdateChannel: updates.detectUpdateChannel,
    publish: updates.publish,
  };
  writeFileSync(
    config,
    `const preview=require(${JSON.stringify(path.resolve("electron-builder.cjs"))});
 module.exports={...preview,...${JSON.stringify(options)},mac:{...preview.mac,...${JSON.stringify(updates.mac)}}};`,
  );
  execFileSync(
    "pnpm",
    [
      "exec",
      "electron-builder",
      "--publish",
      "never",
      "--config",
      config,
      "--mac",
      ...(target === "client" ? ["zip"] : []),
      "--arm64",
    ],
    { env, stdio: "inherit" },
  );
}
const files = [
  "latest-mac.yml",
  ...["zip", "zip.blockmap", "dmg", "dmg.blockmap"].map(
    (ext) => base + "." + ext,
  ),
];
const assets = files.map((name) => ({
  name,
  state: "uploaded",
  size: statSync(path.join(root, "release", name)).size,
}));

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/releases") {
    res.end(
      JSON.stringify([{ draft: false, tag_name: "v" + version, assets }]),
    );
    return;
  }
  const file = assets.find(
    (f) =>
      url.pathname ===
      `/Catalex-app/Catalex/releases/download/v${version}/${f.name}`,
  );
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  console.log("Serving", file.name);
  res.setHeader("Content-Length", file.size);
  const stream = createReadStream(path.join(root, "release", file.name), {
    highWaterMark: 1024 * 1024,
  });
  // Give the progress reporter time to emit intermediate samples on loopback.
  void pipeline(
    stream,
    async function* (chunks) {
      for await (const chunk of chunks) {
        await delay(35);
        yield chunk;
      }
    },
    res,
  ).catch(() => res.destroy());
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const executable = path.join(
    root,
    "client",
    "mac-arm64",
    name + ".app",
    "Contents",
    "MacOS",
    name,
  );
  const child = spawn(executable, [`--user-data-dir=${root}/profile`], {
    stdio: "inherit",
    timeout: 90000,
    env: {
      ...env,
      HOME: root,
      TEST_ORIGIN: "http://127.0.0.1:" + server.address().port,
    },
  });
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
} finally {
  server.close();
}
