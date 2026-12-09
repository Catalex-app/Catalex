// Deterministic local fixture for the same app-server protocol as installed Codex.
// Never imports or launches a real provider, and rejects a paid/exec fallback.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
let threadId = randomUUID();
let turnId;
let stage;
let turns = 0;
let resuming = false;
let interrupted = false;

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

function editStage(marker, { approvalPolicy, cwd, sandboxPolicy }) {
  // The app-server process stays in the round project. Each turn supplies the
  // disposable candidate as its cwd, including resumed turns.
  const draft = fs.realpathSync(cwd);
  const workspaces = path.join(path.dirname(process.cwd()), "agent-workspaces");
  if (
    approvalPolicy !== "on-request" ||
    !sandboxPolicy.writableRoots.includes(cwd) ||
    !/^[\da-f-]{36}\/candidate$/i.test(path.relative(workspaces, draft))
  ) {
    throw new Error(
      "Fixture edits require the Reviewer candidate and on-request policy",
    );
  }
  if (marker === "QUESTIONS") {
    fs.writeFileSync(
      path.join(draft, "questions.md"),
      "How sensitive is the estimator to missing observations?",
    );
  } else {
    const file = path.join(draft, "summary.md");
    let text = fs.readFileSync(file, "utf8");
    const withOutsideFile = marker === "OUTSIDE";
    for (const [label, wording, alternate] of [
      ["Sites", "three clinics.", "four clinics."],
      ["Calibration", "twice per day.", "after each run."],
      ["Estimator", "median.", "weighted median."],
    ]) {
      const line = new RegExp(`^${label}: .*$`, "m");
      if (!line.test(text)) throw new Error(`Missing Summary line: ${label}`);
      const proposed = `${label}: ${wording}`;
      text = text.replace(line, (current) =>
        withOutsideFile || current === proposed
          ? `${label}: ${alternate}`
          : proposed,
      );
    }
    fs.writeFileSync(file, text);
    if (withOutsideFile)
      fs.writeFileSync(path.join(draft, "notes.md"), "Outside the review.");
  }
  finish(`Prepared the ${marker.toLowerCase()} smoke draft.`);
}

function review(params) {
  if (params.sandboxPolicy.type !== "workspaceWrite")
    throw new Error("Reviewer turn lacks the shared workspace policy");
  if (params.model === "default")
    throw new Error("Model picker placeholder reached provider");
  const prompt = params.input[0].text;
  const marker = [
    ...prompt.matchAll(/\bSMOKE_EDIT_(SUMMARY|OUTSIDE|QUESTIONS)\b/g),
  ].at(-1)?.[1];
  if (/UNSENT PRIVATE DRAFT|AUTHOR-ONLY-PROMPT/.test(prompt))
    throw new Error(
      "Private draft or Author instructions reached the provider",
    );
  if (turns === 1 && !resuming) {
    if (
      !prompt.includes("REVIEWER-SAVED-PROMPT") ||
      !prompt.includes("[Reviewer]")
    )
      throw new Error(
        "The first Reviewer turn is missing its saved instructions",
      );
    stage = [
      "Summary",
      "Strong Points",
      "Weak Points",
      "Questions",
      "Feedback",
      ...(marker === "QUESTIONS" ? ["Free Discussion"] : []),
    ].find((label) => prompt.includes(`[${label}]`));
    if (!stage)
      throw new Error("The first Reviewer turn is missing stage guidance");
  }
  // The app repeats a stopped request in the next prompt; hang only once.
  const cancel = prompt.includes("[fixture-cancel]") && !interrupted;
  fs.appendFileSync(
    process.env.CATALEX_REVIEW_FIXTURE_LOG,
    `${JSON.stringify({
      stage,
      pid: process.pid,
      model: params.model,
      reasoningEffort: params.effort,
      serviceTier: params.serviceTierForTurn,
      cancel,
      marker,
    })}\n`,
  );
  if (cancel) return;
  if (marker) {
    editStage(marker, params);
    return;
  }
  const rewrite = prompt.includes("Suggest improved wording for this point.");
  if (rewrite) {
    finish(
      stage === "Feedback"
        ? "Please describe the evaluation in more detail."
        : "Here is a wording suggestion that keeps your point.",
    );
    return;
  }
  if (prompt.includes("Please reconsider this summary.")) {
    finish(
      'The paper compares the method across several datasets. <ref file="paper.pdf" page="1">Your abstract here.</ref>',
    );
    return;
  }
  if (prompt.includes("I still consider the dataset coverage a strength.")) {
    finish("The caveat remains, while your original point is reasonable.");
    return;
  }
  if (prompt.includes("How does the method generalize?")) {
    finish("The paper partially addresses the question in this passage.");
    return;
  }
  const response = {
    Summary:
      'The stated contribution can be made more precise. <ref file="paper.pdf" page="1">Your abstract here.</ref>',
    "Strong Points":
      "Consider narrowing the strength to the evaluated setting.",
    "Weak Points":
      "This is a fair limitation supported by the paper; I have no changes to suggest.",
    Feedback: "The feedback would be more actionable with a specific request.",
  }[stage];
  finish(response ?? "Here is my reply to your question.");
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
              ["catalex-verify-latex", "review-document", "catalex-guide"].map(
                (name) => {
                  const file = path.join(root, name, "SKILL.md");
                  if (!fs.existsSync(file))
                    throw new Error(`Missing bundled discovery skill: ${name}`);
                  return { name, path: file, enabled: true };
                },
              ),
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
    else if (method === "thread/start" || method === "thread/resume") {
      resuming = method === "thread/resume";
      if (resuming) threadId = params.threadId;
      if (
        !params.developerInstructions?.startsWith(
          "You are in a Catalex Reviewer project",
        )
      )
        throw new Error("Expected the shared Reviewer role instructions");
      if (!params.config.mcp_servers?.catalex?.url)
        throw new Error("Expected the shared draft workspace tools");
      send({ id, result: { thread: { id: threadId } } });
    } else if (method === "turn/start") {
      turnId = `reviewer-fixture-turn-${++turns}`;
      send({ id, result: { turn: { id: turnId, status: "inProgress" } } });
      review(params);
    } else if (method === "turn/interrupt") {
      interrupted = true;
      send({ id, result: {} });
      send({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "interrupted" } },
      });
    } else if (method === "account/rateLimits/read") send({ id, result: {} });
    else send({ id, error: { message: `Unsupported fixture RPC: ${method}` } });
  }
} else {
  throw new Error(`Unexpected fixture command: ${args[0]}`);
}
