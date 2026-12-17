import { query as startClaudeQuery } from "@anthropic-ai/claude-agent-sdk";
import { createInterface } from "node:readline";
import { createProtocol, errorText } from "./protocol.js";
import { discoverClaudeModels, verifyClaudeModel } from "./model-discovery.js";
import { readClaudeSubscriptionUsage } from "./subscription-usage.js";

// The host uses Electron's executable as Node for this bridge only. Never pass
// this launch flag to Claude or tools that may themselves open Electron apps.
delete process.env.ELECTRON_RUN_AS_NODE;

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

if (process.argv[2] === "--subscription-usage") {
  try {
    const claudeCliPath = process.argv[3];
    if (!claudeCliPath) throw new Error("Claude CLI path is required");
    send(
      await readClaudeSubscriptionUsage(
        claudeCliPath,
        process.argv[4] ?? process.cwd(),
      ),
    );
    process.exit(0);
  } catch (error) {
    process.stderr.write(`${errorText(error)}\n`);
    process.exit(1);
  }
}

if (process.argv[2] === "--list-models") {
  try {
    const claudeCliPath = process.argv[3];
    if (!claudeCliPath) throw new Error("Claude CLI path is required");
    const models = await discoverClaudeModels(
      claudeCliPath,
      process.argv[4] ?? process.cwd(),
    );
    send(models);
    process.exit(0);
  } catch (error) {
    process.stderr.write(`${errorText(error)}\n`);
    process.exit(1);
  }
}

if (process.argv[2] === "--verify-model") {
  try {
    const [, , , cliPath, cwd, modelId] = process.argv;
    if (!cliPath || !cwd || !modelId)
      throw new Error("Model verification arguments are required");
    send(await verifyClaudeModel(cliPath, cwd, modelId));
    process.exit(0);
  } catch (error) {
    process.stderr.write(`${errorText(error)}\n`);
    process.exit(1);
  }
}

const protocol = createProtocol({
  startClaudeQuery,
  send,
  exit: (code) => process.exit(code),
});
const lines = createInterface({
  input: process.stdin,
  crlfDelay: Number.POSITIVE_INFINITY,
});
lines.on("line", protocol.line);
lines.on("close", protocol.close);
