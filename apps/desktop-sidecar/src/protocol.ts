import { APP_NAMESPACE, PRODUCT_NAME } from "./branding.js";
import {
  allowedClaudeTools,
  createPermissionHandler,
  mcpPermissionQuestion,
} from "./tool-permissions.js";
import { interruptAndWait } from "./interrupt-turn.js";
import type {
  EffortLevel,
  Options,
  Query,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { catalexMcpConfig, type CatalexMcpConnection } from "./catalex-mcp.js";
import { reviewSkillName, catalexSkillPlugin } from "./catalex-skills.js";

type ChatPermissionMode = "default" | "acceptEdits" | "auto";

interface StartTurnCommand {
  type: "start_turn";
  requestId: string;
  capabilitiesFingerprint?: string;
  conversationKey: string;
  prompt: string;
  cwd: string;
  sourceRoot: string;
  pluginRoot: string;
  claudeCliPath: string;
  clientVersion: string;
  mcp: CatalexMcpConnection;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: ChatPermissionMode;
  systemPrompt: string;
  tools: string[];
  preapprovedTools?: string[];
  resumeSessionId?: string;
  continueSession?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateStartTurn(
  command: Partial<StartTurnCommand>,
): asserts command is StartTurnCommand {
  for (const field of [
    "requestId",
    "conversationKey",
    "prompt",
    "cwd",
    "sourceRoot",
    "pluginRoot",
    "claudeCliPath",
    "clientVersion",
    "systemPrompt",
  ] as const) {
    if (typeof command[field] !== "string")
      throw new Error(`Expected start_turn.${field} to be a string`);
  }
  if (
    command.capabilitiesFingerprint !== undefined &&
    typeof command.capabilitiesFingerprint !== "string"
  ) {
    throw new Error(
      "Expected start_turn.capabilitiesFingerprint to be a string",
    );
  }
  const { tools, preapprovedTools, mcp } = command;
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string"))
    throw new Error("Expected start_turn.tools to be an array of strings");
  if (
    preapprovedTools !== undefined &&
    (!Array.isArray(preapprovedTools) ||
      preapprovedTools.some(
        (tool) => typeof tool !== "string" || !tools.includes(tool),
      ))
  )
    throw new Error(
      "Expected start_turn.preapprovedTools to be a subset of tools",
    );
  if (
    !isRecord(mcp) ||
    typeof mcp.url !== "string" ||
    !isRecord(mcp.headers) ||
    Object.values(mcp.headers).some((value) => typeof value !== "string")
  )
    throw new Error("Expected start_turn.mcp to have a URL and string headers");
}

interface QueryConfiguration {
  mcpUrl: string;
  mcpHeaders: string;
  tools: string;
  preapprovedTools: string;
  capabilitiesFingerprint?: string;
  conversationKey: string;
  cwd: string;
  sourceRoot: string;
  pluginRoot: string;
  claudeCliPath: string;
  systemPrompt: string;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: ChatPermissionMode;
}

class MessageChannel implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private waiting: ((value: IteratorResult<SDKUserMessage>) => void) | null =
    null;
  private closed = false;
  private sessionId = "";

  setSessionId(sessionId: string): void {
    this.sessionId = sessionId;
  }

  enqueue(prompt: string): void {
    if (this.closed) throw new Error("Claude message channel is closed");
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: prompt },
      parent_tool_use_id: null,
      session_id: this.sessionId,
      uuid: randomUUID(),
    };
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: message, done: false });
      return;
    }
    this.queue.push(message);
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const queued = this.queue.shift();
        if (queued) return Promise.resolve({ value: queued, done: false });
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const DIRECT_FILE_WRITE_TOOLS = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
]);

function directWriteTarget(toolName: string, input: unknown): string | null {
  if (
    !DIRECT_FILE_WRITE_TOOLS.has(toolName) ||
    !input ||
    typeof input !== "object"
  ) {
    return null;
  }
  const record = input as Record<string, unknown>;
  for (const key of ["file_path", "path", "notebook_path"]) {
    if (typeof record[key] === "string") return record[key];
  }
  return null;
}

function isInsideWorkspace(workspaceRoot: string, target: string): boolean {
  const root = resolve(workspaceRoot);
  const absoluteTarget = isAbsolute(target)
    ? resolve(target)
    : resolve(root, target);
  const relativeTarget = relative(root, absoluteTarget);
  if (
    relativeTarget !== "" &&
    (relativeTarget === ".." ||
      relativeTarget.startsWith(`..${sep}`) ||
      isAbsolute(relativeTarget))
  ) {
    return false;
  }

  // Reject symlink traversal even when the lexical path remains under the
  // candidate root. Direct file tools run in the host process and must not be
  // able to follow an agent-created link back into the source project.
  let cursor = root;
  for (const component of relativeTarget.split(/[\\/]/).filter(Boolean)) {
    cursor = resolve(cursor, component);
    try {
      if (lstatSync(cursor).isSymbolicLink()) return false;
    } catch {
      break;
    }
  }

  const canonicalRoot = realpathSync(root);
  const canonicalTarget = resolve(canonicalRoot, relativeTarget);
  const canonicalRelative = relative(canonicalRoot, canonicalTarget);
  return (
    canonicalRelative === "" ||
    (canonicalRelative !== ".." &&
      !canonicalRelative.startsWith(`..${sep}`) &&
      !isAbsolute(canonicalRelative))
  );
}

function restartRequired(
  current: QueryConfiguration,
  next: QueryConfiguration,
): boolean {
  // resume/continue only select the session when the query is created. Once a
  // conversation is live, the MessageChannel must stay attached to that query.
  return (
    current.capabilitiesFingerprint !== next.capabilitiesFingerprint ||
    current.mcpUrl !== next.mcpUrl ||
    current.mcpHeaders !== next.mcpHeaders ||
    current.tools !== next.tools ||
    current.preapprovedTools !== next.preapprovedTools ||
    current.conversationKey !== next.conversationKey ||
    current.cwd !== next.cwd ||
    current.sourceRoot !== next.sourceRoot ||
    current.pluginRoot !== next.pluginRoot ||
    current.claudeCliPath !== next.claudeCliPath ||
    current.systemPrompt !== next.systemPrompt ||
    current.permissionMode !== next.permissionMode
  );
}

function buildOptions(
  command: StartTurnCommand,
  abortController: AbortController,
): Options {
  return {
    cwd: command.cwd,
    pathToClaudeCodeExecutable: command.claudeCliPath,
    model: command.model,
    effort: command.effort,
    thinking: { type: "adaptive" },
    // Same as CLI setting omits the mode. Recheck the SDK's default on upgrade.
    // https://github.com/anthropics/claude-agent-sdk-typescript/issues/519
    ...(command.permissionMode === "default" ||
    command.permissionMode === "acceptEdits" ||
    command.permissionMode === "auto"
      ? { permissionMode: command.permissionMode }
      : {}),
    allowedTools: allowedClaudeTools(command.preapprovedTools ?? command.tools),
    canUseTool: createPermissionHandler({
      ask: mcpPermissionQuestion(command.mcp),
    }),
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: ["*"] },
      filesystem: {
        allowWrite: [command.cwd],
        denyWrite: [command.sourceRoot],
      },
    },
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (input) => {
              if (input.hook_event_name !== "PreToolUse") return {};
              const target = directWriteTarget(
                input.tool_name,
                input.tool_input,
              );
              if (!target || isInsideWorkspace(command.cwd, target)) return {};
              return {
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  permissionDecision: "deny",
                  permissionDecisionReason:
                    PRODUCT_NAME +
                    " agents may write only inside the isolated draft workspace.",
                },
              };
            },
          ],
        },
      ],
    },
    includePartialMessages: true,
    enableFileCheckpointing: true,
    persistSession: true,
    settingSources: ["user", "project", "local"],
    plugins: [catalexSkillPlugin(command.pluginRoot)],
    mcpServers: {
      [APP_NAMESPACE]: catalexMcpConfig(command.mcp),
    },
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: command.systemPrompt,
    },
    resume: command.resumeSessionId,
    continue: command.continueSession,
    abortController,
    env: {
      ...process.env,
      CLAUDE_AGENT_SDK_CLIENT_APP: `catalex-desktop/${command.clientVersion}`,
    },
  };
}

interface Session {
  query: Query;
  channel: MessageChannel;
  controller: AbortController;
  configuration: QueryConfiguration;
}

interface Turn {
  requestId: string;
  completed: Promise<void>;
  finish: () => void;
}

interface ProtocolOptions {
  startClaudeQuery: (input: {
    prompt: AsyncIterable<SDKUserMessage>;
    options: Options;
  }) => Query;
  send: (payload: unknown) => void;
  exit: (code: number) => void;
  interruptTimeoutMs?: number;
}

/** One serialized command stream with a persistent SDK query between turns. */
export function createProtocol({
  startClaudeQuery,
  send,
  exit,
  interruptTimeoutMs,
}: ProtocolOptions) {
  let session: Session | undefined;
  let turn: Turn | undefined;
  let disposed = false;
  let queue = Promise.resolve();

  function failTurn(requestId: string, message: string) {
    send({ type: "turn_error", requestId, message });
    send({ type: "turn_complete", requestId, success: false });
  }

  function closeQuery() {
    const previous = session;
    // Detach first. Even an interrupt that timed out can deliver late results.
    session = undefined;
    turn?.finish();
    turn = undefined;
    previous?.channel.close();
    previous?.controller.abort();
    previous?.query.close();
  }

  async function consume(current: Session) {
    let failure = "Claude Agent SDK session ended unexpectedly";
    try {
      for await (const message of current.query) {
        if (current !== session) return;
        if (message.type === "system" && message.subtype === "init") {
          if (!message.skills.includes(reviewSkillName))
            throw new Error(
              `Claude did not discover ${PRODUCT_NAME}'s built-in ${reviewSkillName} skill.`,
            );
          if (message.session_id)
            current.channel.setSessionId(message.session_id);
        }
        send({ type: "sdk_message", message });
        if (message.type === "result" && turn) {
          const { requestId } = turn;
          turn.finish();
          turn = undefined;
          send({
            type: "turn_complete",
            requestId,
            success: !message.is_error,
            subtype: message.subtype,
          });
        }
      }
    } catch (error) {
      failure = errorText(error);
    }
    if (current !== session) return;
    const interrupted = turn;
    closeQuery();
    if (interrupted) failTurn(interrupted.requestId, failure);
  }

  function openQuery(
    command: StartTurnCommand,
    configuration: QueryConfiguration,
  ) {
    const controller = new AbortController();
    const channel = new MessageChannel();
    if (command.resumeSessionId) channel.setSessionId(command.resumeSessionId);
    try {
      const query = startClaudeQuery({
        prompt: channel,
        options: buildOptions(command, controller),
      });
      return { query, channel, controller, configuration };
    } catch (error) {
      channel.close();
      controller.abort();
      throw error;
    }
  }

  async function startTurn(command: StartTurnCommand) {
    const { requestId } = command;
    if (turn) {
      failTurn(requestId, "A Claude turn is already running");
      return;
    }
    try {
      const configuration: QueryConfiguration = {
        capabilitiesFingerprint: command.capabilitiesFingerprint,
        mcpUrl: command.mcp.url,
        mcpHeaders: JSON.stringify(
          Object.entries(command.mcp.headers).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        ),
        tools: JSON.stringify([...new Set(command.tools)].sort()),
        preapprovedTools: JSON.stringify(
          [...new Set(command.preapprovedTools ?? command.tools)].sort(),
        ),
        conversationKey: command.conversationKey,
        cwd: command.cwd,
        sourceRoot: command.sourceRoot,
        pluginRoot: command.pluginRoot,
        claudeCliPath: command.claudeCliPath,
        systemPrompt: command.systemPrompt,
        model: command.model,
        effort: command.effort,
        permissionMode: command.permissionMode,
      };
      if (session && restartRequired(session.configuration, configuration))
        closeQuery();

      const existing = session;
      if (existing) {
        if (existing.configuration.model !== command.model)
          await existing.query.setModel(command.model);
        if (
          session === existing &&
          existing.configuration.effort !== command.effort
        )
          await existing.query.applyFlagSettings({
            effortLevel: command.effort ?? null,
          });
        if (session !== existing)
          throw new Error("Claude message channel unavailable");
        existing.configuration = configuration;
      } else {
        session = openQuery(command, configuration);
      }
      let finish!: () => void;
      const completed = new Promise<void>((resolve) => {
        finish = resolve;
      });
      turn = { requestId, completed, finish };
      session.channel.enqueue(command.prompt);
      if (!existing) void consume(session);
    } catch (error) {
      if (disposed) return;
      closeQuery();
      failTurn(requestId, errorText(error));
    }
  }

  async function cancelTurn() {
    if (!session || !turn) return;
    const current = session;
    const pending = turn;
    try {
      await interruptAndWait(
        () => current.query.interrupt(),
        pending.completed,
        interruptTimeoutMs,
      );
    } catch {
      // Never reuse a query whose interruption failed or did not finish.
      const needsCompletion = pending === turn;
      closeQuery();
      if (needsCompletion) {
        send({
          type: "turn_complete",
          requestId: pending.requestId,
          success: false,
          cancelled: true,
        });
      }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try {
      closeQuery();
    } finally {
      exit(0);
    }
  }

  async function handleCommand(command: unknown) {
    if (!isRecord(command)) throw new Error("Expected a command object");
    if (command.type === "start_turn") {
      validateStartTurn(command);
      return startTurn(command);
    }
    if (command.type === "cancel_turn") return cancelTurn();
    if (command.type === "dispose") return dispose();
    throw new Error("Unknown sidecar command");
  }

  send({ type: "ready", protocolVersion: 1 });
  return {
    line(line: string) {
      queue = queue.then(async () => {
        if (disposed) return;
        try {
          await handleCommand(JSON.parse(line));
        } catch (error) {
          send({ type: "protocol_error", message: errorText(error) });
        }
      });
      return queue;
    },
    async close() {
      // Let the final stdin chunk run, but never wait on a stuck SDK operation.
      await new Promise<void>((resolve) => setImmediate(resolve));
      dispose();
    },
  };
}
