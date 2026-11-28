// Deterministic local fixture for the same app-server protocol as installed Codex.
// Never imports or launches a real provider, and rejects a paid/exec fallback.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const threadId = "reviewer-fixture-thread";
const turnId = "reviewer-fixture-turn";
const policyKeys = [
  "features.hooks",
  "features.shell_tool",
  "features.unified_exec",
  "features.apps",
  "features.plugins",
  "features.remote_plugin",
  "features.multi_agent",
  "features.computer_use",
  "features.browser_use",
  "features.image_generation",
  "features.code_mode",
  "features.code_mode_host",
];

function finish(text) {
  const params = { threadId, turnId, itemId: "review-response" };
  const middle = Math.floor(text.length / 2);
  send({
    method: "item/started",
    params: { ...params, item: { id: params.itemId, type: "agentMessage" } },
  });
  for (const delta of [text.slice(0, middle), text.slice(middle)])
    send({ method: "item/agentMessage/delta", params: { ...params, delta } });
  send({
    method: "item/completed",
    params: {
      ...params,
      item: { id: params.itemId, type: "agentMessage", text },
    },
  });
  send({
    method: "turn/completed",
    params: { threadId, turn: { id: turnId, status: "completed" } },
  });
}

function review(params) {
  if (
    params.sandboxPolicy.type !== "readOnly" ||
    params.sandboxPolicy.networkAccess !== false ||
    params.approvalPolicy !== "never"
  )
    throw new Error("Reviewer turn lacks read-only policy");
  if (params.model === "default")
    throw new Error("Model picker placeholder reached provider");
  const context = JSON.parse(params.input[0].text);
  if (JSON.stringify(context).includes("UNSENT PRIVATE DRAFT"))
    throw new Error("Unsent discussion was exposed to the provider");
  fs.appendFileSync(
    process.env.CATALEX_REVIEW_FIXTURE_LOG,
    `${JSON.stringify({
      operation: context.operation,
      step: context.step,
      pid: process.pid,
      model: params.model,
      reasoningEffort: params.effort,
      serviceTier: params.serviceTierForTurn,
      cancel: context.currentPoint?.originalText?.includes("[fixture-cancel]"),
    })}\n`,
  );
  if (context.currentPoint?.originalText?.includes("[fixture-cancel]")) {
    setInterval(() => {}, 1000);
    return;
  }
  if (context.currentPoint?.originalText?.includes("[fixture-invalid]")) {
    finish("This is deliberately invalid JSON.");
  } else {
    const paper = context.paperFiles[0];
    const page = paper.pages.find((page) => page.text.trim().length > 20);
    const compact = page.text.replace(/\s+/g, " ").trim();
    const quote =
      compact.match(/[^.!?]{20,}[.!?]/)?.[0]?.trim() ?? compact.slice(0, 100);
    const result = {
      response: "The stated contribution can be made more precise.",
      verdict: "changesSuggested",
      proposedText: "Accepted fixture summary grounded in the paper.",
      points: [],
      evidence: [{ file: paper.file, page: page.page, quote }],
    };
    if (context.operation === "suggest") {
      result.response = "One additional point may be worth considering.";
      result.proposedText = null;
      result.points = [
        "Discarded fixture suggestion must not enter the review.",
      ];
      result.evidence = [];
    } else if (context.operation === "split") {
      result.response = "Separated the two human points without adding claims.";
      result.verdict = "answer";
      result.proposedText = null;
      result.points = context.humanInputToSplit
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean);
      result.evidence = [];
    } else if (
      context.operation === "discuss" &&
      context.currentPoint === null
    ) {
      result.response =
        "The paper compares the method across several datasets.";
      result.verdict = "answer";
      result.proposedText = null;
      result.evidence.push({ file: "unknown.pdf", page: page.page, quote });
    } else if (context.operation === "discuss") {
      result.response =
        "The caveat remains, while your original point is reasonable.";
      result.proposedText = null;
      if (/^(?:Suggest improved wording|Please reword)\b/i.test(context.task)) {
        result.response = "Here is a wording suggestion that keeps your point.";
        result.verdict = "answer";
        result.proposedText =
          {
            summary: "The paper presents a method for document analysis.",
            strongPoints: "The evaluation adds value.",
            feedback: "Please describe the evaluation in more detail.",
          }[context.step] ?? context.currentPoint.originalText;
      }
    } else if (context.step === "strongPoints") {
      result.response =
        "Consider narrowing the strength to the evaluated setting.";
      result.proposedText = "Suggested fixture strength with a caveat.";
    } else if (context.step === "weakPoints") {
      result.response =
        "This is a fair limitation supported by the paper; I have no changes to suggest.";
      result.verdict = "noChanges";
      result.proposedText = null;
      result.evidence = [];
    } else if (context.step === "feedback") {
      result.response =
        "The feedback would be more actionable with a specific request.";
      result.proposedText =
        "Please clarify the evaluation details, including dataset selection and baseline settings.";
    } else if (context.step === "questions") {
      result.response =
        "The paper partially addresses the question in this passage.";
      result.verdict = "answer";
      result.proposedText = null;
    }
    finish(JSON.stringify(result));
  }
}

if (args.includes("--version")) {
  process.stdout.write("codex-cli 0.0.0-fixture\n");
} else if (args[0] === "login" && args[1] === "status") {
  process.stdout.write("Logged in using local fixture\n");
} else if (args[0] === "app-server") {
  let skillRoots = [];
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === "initialize")
      send({ id, result: { userAgent: "local-review-fixture" } });
    else if (method === "skills/extraRoots/set") {
      skillRoots = params.extraRoots;
      send({ id, result: {} });
    } else if (method === "skills/list") {
      send({
        id,
        result: {
          data: params.cwds.map((cwd) => ({
            cwd,
            skills: skillRoots.flatMap((root) =>
              ["catalex-verify-latex", "review-document"].map((name) => {
                const file = path.join(root, name, "SKILL.md");
                if (!fs.existsSync(file))
                  throw new Error(`Missing bundled discovery skill: ${name}`);
                return { name, path: file, enabled: true };
              }),
            ),
            errors: [],
          })),
        },
      });
    } else if (method === "model/list")
      send({
        id,
        result: {
          data: [
            {
              id: "gpt-5.4",
              model: "gpt-5.4",
              displayName: "Local fixture",
              description: "Deterministic local review fixture",
              isDefault: true,
              supportedReasoningEfforts: [
                { reasoningEffort: "medium", description: "Fixture" },
                { reasoningEffort: "high", description: "Fixture" },
              ],
              defaultReasoningEffort: "medium",
            },
          ],
          nextCursor: null,
        },
      });
    else if (method === "config/read")
      send({
        id,
        result: {
          config: {
            model: "gpt-5.4",
            mcp_servers: { "fixture-tool": { command: "must-not-start" } },
          },
        },
      });
    else if (method === "thread/start") {
      if (fs.readdirSync(params.cwd).length)
        throw new Error(
          "Reviewer provider did not start in an empty directory",
        );
      if (
        !params.developerInstructions?.includes("REVIEWER-SAVED-PROMPT") ||
        !params.developerInstructions.includes(
          "Return exactly one JSON object",
        ) ||
        params.developerInstructions.includes("AUTHOR-ONLY-PROMPT") ||
        params.baseInstructions !== params.developerInstructions
      )
        throw new Error(
          "Saved reviewer instructions missing, author instructions leaked, or response protocol missing",
        );
      if (args.includes("--ignore-user-config"))
        throw new Error("Reviewer discarded connection settings");
      if (
        params.ephemeral !== true ||
        params.sandbox !== "read-only" ||
        params.approvalPolicy !== "never" ||
        params.modelProvider !== null
      )
        throw new Error(
          "Reviewer thread policy missing or provider overridden",
        );
      for (const key of policyKeys) {
        if (params.config[key] !== false || !args.includes(`${key}=false`))
          throw new Error(`Missing startup/thread reviewer policy: ${key}`);
      }
      if (params.config.mcp_servers?.["fixture-tool"]?.enabled !== false)
        throw new Error("Inherited MCP server was not disabled");
      send({ id, result: { thread: { id: threadId } } });
    } else if (method === "turn/start") {
      send({ id, result: { turn: { id: turnId, status: "inProgress" } } });
      review(params);
    } else if (method === "turn/interrupt") {
      send({ id, result: {} });
    } else if (method === "account/rateLimits/read") send({ id, result: {} });
    else send({ id, error: { message: `Unsupported fixture RPC: ${method}` } });
  }
} else {
  throw new Error(`Unexpected fixture command: ${args[0]}`);
}
