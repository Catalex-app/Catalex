import { expect, mock, test } from "bun:test";
import type {
  Options,
  Query,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_NAMESPACE } from "./branding.js";
import { reviewSkillName } from "./catalex-skills.js";
import { createProtocol } from "./protocol.js";

const start = {
  type: "start_turn",
  requestId: "first",
  conversationKey: "tab",
  prompt: "Review this",
  cwd: "/draft",
  sourceRoot: "/source",
  pluginRoot: "/skills",
  claudeCliPath: "/claude",
  clientVersion: "1.0",
  mcp: { url: "http://localhost/mcp", headers: {} },
  model: "default",
  effort: "high",
  permissionMode: "default",
  systemPrompt: "Review",
  tools: [],
};
const cancel = { type: "cancel_turn" };
const result = { type: "result", subtype: "success", is_error: false };
const init = {
  type: "system",
  subtype: "init",
  skills: [reviewSkillName],
  session_id: "live",
};

// Keep the pending read alive on close so a test can deliver a late SDK result.
class ScriptedQuery {
  private read = Promise.withResolvers<IteratorResult<unknown>>();
  input: AsyncIterator<SDKUserMessage>;
  constructor(
    prompt: AsyncIterable<SDKUserMessage>,
    readonly options: Options,
  ) {
    this.input = prompt[Symbol.asyncIterator]();
  }
  close = mock(() => {});
  interrupt = mock(async () => {});
  setModel = mock(async (_model?: string) => {});
  applyFlagSettings = mock(async (_settings: unknown) => {});
  [Symbol.asyncIterator]() {
    return this;
  }
  next() {
    this.read = Promise.withResolvers<IteratorResult<unknown>>();
    return this.read.promise;
  }
  message(value: unknown) {
    this.read.resolve({ value, done: false });
    return this.read.promise;
  }
  end(error?: Error) {
    if (error) this.read.reject(error);
    else this.read.resolve({ value: undefined, done: true });
    return this.read.promise.catch(() => {});
  }
}

function harness(interruptTimeoutMs?: number) {
  const queries: ScriptedQuery[] = [];
  const messages: unknown[] = [];
  const exit = mock((_code: number) => {});
  const startClaudeQuery = mock(
    ({
      prompt,
      options,
    }: {
      prompt: AsyncIterable<SDKUserMessage>;
      options: Options;
    }) => {
      const query = new ScriptedQuery(prompt, options);
      queries.push(query);
      return query as unknown as Query;
    },
  );
  const protocol = createProtocol({
    startClaudeQuery,
    send: (message) => messages.push(message),
    exit,
    interruptTimeoutMs,
  });
  return {
    ...protocol,
    startClaudeQuery,
    queries,
    messages,
    exit,
    command: (value: unknown) => protocol.line(JSON.stringify(value)),
  };
}

test("announces protocol readiness before accepting input", () => {
  const { messages, queries, exit } = harness();
  expect(messages).toEqual([{ type: "ready", protocolVersion: 1 }]);
  expect(queries).toHaveLength(0);
  expect(exit).not.toHaveBeenCalled();
});

test.each([
  "idle",
  "active",
  "between turns",
])("rejects malformed and unknown input while %s without exiting or losing the query", async (state) => {
  const { line, command, messages, queries, exit } = harness();
  if (state !== "idle") await command(start);
  if (state === "between turns") await queries[0].message(result);
  const invalid = [
    "{",
    "",
    "null",
    "42",
    "true",
    '"dispose"',
    '[{"type":"dispose"}]',
    "{}",
    '{"type":null}',
    '{"type":"future"}',
  ];
  const before = messages.length;
  await Promise.all(invalid.map(line));
  expect(messages.slice(before)).toEqual(
    invalid.map(() => ({
      type: "protocol_error",
      message: expect.any(String),
    })),
  );
  expect(exit).not.toHaveBeenCalled();
  if (state !== "active") await command({ ...start, requestId: "next" });
  expect(queries).toHaveLength(1);
  expect(queries[0].close).not.toHaveBeenCalled();
  await queries[0].message(result);
  expect(messages.at(-1)).toEqual({
    type: "turn_complete",
    requestId: state === "active" ? "first" : "next",
    success: true,
    subtype: "success",
  });
});

test("malformed start_turn commands leave the live query reusable", async () => {
  const { command, messages, queries } = harness();
  await command(start);
  const [query] = queries;
  await query.input.next();
  await query.message(init);
  await query.message(result);

  for (const invalid of [
    { mcp: undefined },
    { mcp: null },
    { mcp: { ...start.mcp, url: 42 } },
    { mcp: { url: start.mcp.url } },
    { mcp: { ...start.mcp, headers: [] } },
    { mcp: { ...start.mcp, headers: { Authorization: false } } },
    { requestId: 42 },
    { cwd: undefined },
    { tools: "Read" },
    { tools: ["Read", null] },
    { preapprovedTools: "Read" },
    { preapprovedTools: [null] },
    { preapprovedTools: ["unlisted"] },
  ]) {
    const before = messages.length;
    await command({ ...start, ...invalid });
    expect(messages.slice(before)).toEqual([
      { type: "protocol_error", message: expect.any(String) },
    ]);
  }

  await command({ ...start, requestId: "next", prompt: "Continue" });
  expect(queries).toHaveLength(1);
  expect(query.close).not.toHaveBeenCalled();
  expect((await query.input.next()).value).toMatchObject({
    session_id: "live",
    message: { content: "Continue" },
  });
  await query.message(result);
  expect(messages.at(-1)).toMatchObject({ requestId: "next", success: true });
});

test.each([
  "success",
  "error",
])("forwards init and result in order and carries the live session into the next prompt (%s)", async (outcome) => {
  const isError = outcome === "error";
  const { command, messages, queries } = harness();
  await command({ ...start, resumeSessionId: "saved" });
  const [query] = queries;
  expect((await query.input.next()).value).toMatchObject({
    type: "user",
    message: { role: "user", content: start.prompt },
    session_id: "saved",
    parent_tool_use_id: null,
    uuid: expect.any(String),
  });
  const assistant = { type: "assistant", message: { content: [] } };
  const done = {
    ...result,
    is_error: isError,
    subtype: isError ? "error_during_execution" : "success",
  };
  for (const message of [init, assistant, done]) await query.message(message);
  expect(messages.slice(1)).toEqual([
    { type: "sdk_message", message: init },
    { type: "sdk_message", message: assistant },
    { type: "sdk_message", message: done },
    {
      type: "turn_complete",
      requestId: "first",
      success: !isError,
      subtype: done.subtype,
    },
  ]);
  const next = query.input.next();
  await command({
    ...start,
    requestId: "second",
    prompt: "continue",
    continueSession: true,
  });
  expect(queries).toHaveLength(1);
  expect((await next).value).toMatchObject({
    session_id: "live",
    message: { content: "continue" },
  });
});

test("rejects an overlapping turn and keeps the original request active", async () => {
  const { command, queries, messages } = harness();
  await Promise.all([
    command(start),
    command({ ...start, requestId: "second", cwd: "/other" }),
  ]);
  expect(messages.slice(1)).toEqual([
    {
      type: "turn_error",
      requestId: "second",
      message: expect.stringContaining("already running"),
    },
    { type: "turn_complete", requestId: "second", success: false },
  ]);
  expect(queries).toHaveLength(1);
  await queries[0].message(result);
  expect(messages.at(-1)).toMatchObject({ requestId: "first", success: true });
  expect(queries[0].close).not.toHaveBeenCalled();
});

test("aborts a failed SDK launch and retries with a fresh channel", async () => {
  const { command, queries, messages, startClaudeQuery } = harness();
  startClaudeQuery.mockImplementationOnce(() => {
    throw new Error("cannot launch");
  });
  await command(start);
  expect(
    startClaudeQuery.mock.calls[0][0].options.abortController!.signal.aborted,
  ).toBe(true);
  expect(messages.slice(1)).toEqual([
    { type: "turn_error", requestId: "first", message: "cannot launch" },
    { type: "turn_complete", requestId: "first", success: false },
  ]);
  await command({ ...start, requestId: "retry" });
  await queries[0].message(result);
  expect(messages.at(-1)).toMatchObject({ requestId: "retry", success: true });
});

test("a stream ending between turns silently resets the session", async () => {
  const { command, messages, queries } = harness();
  await command(start);
  await queries[0].message(result);
  const before = messages.length;
  await queries[0].end();
  expect(messages).toHaveLength(before);
  expect(queries[0].close).toHaveBeenCalledTimes(1);
  await command({ ...start, requestId: "second" });
  await queries[1].message(result);
  expect(messages.at(-1)).toMatchObject({ requestId: "second", success: true });
});

test.each([
  "skill",
  "end",
  "error",
])("tears down a broken stream and accepts a fresh turn (%s)", async (cause) => {
  const { command, queries, messages } = harness();
  await command(start);
  const [query] = queries;
  if (cause === "skill") await query.message({ ...init, skills: ["other"] });
  else
    await query.end(cause === "error" ? new Error("broken stream") : undefined);
  const reason =
    cause === "skill"
      ? reviewSkillName
      : cause === "error"
        ? "broken stream"
        : "ended unexpectedly";
  expect(messages.slice(1)).toEqual([
    {
      type: "turn_error",
      requestId: "first",
      message: expect.stringContaining(reason),
    },
    { type: "turn_complete", requestId: "first", success: false },
  ]);
  expect(query.close).toHaveBeenCalledTimes(1);
  expect(query.options.abortController!.signal.aborted).toBe(true);
  expect((await query.input.next()).done).toBe(true);
  await command({ ...start, requestId: "retry" });
  await queries[1].message(result);
  expect(messages.at(-1)).toMatchObject({ requestId: "retry", success: true });
});

test("waits for the interrupted result before reusing the live query", async () => {
  const { command, queries, messages } = harness();
  await command(cancel);
  await command(start);
  const [query] = queries;
  await query.input.next();
  const acknowledged = Promise.withResolvers<void>();
  query.interrupt.mockImplementation(async () => acknowledged.resolve());
  const stopping = command(cancel);
  const next = command({ ...start, requestId: "second", prompt: "next" });
  await acknowledged.promise;
  expect(messages).toHaveLength(1);
  await query.message({ ...result, is_error: true, subtype: "interrupted" });
  await Promise.all([stopping, next]);
  expect(queries).toHaveLength(1);
  expect(query.close).not.toHaveBeenCalled();
  expect((await query.input.next()).value.message.content).toBe("next");
  expect(messages.at(-1)).toEqual({
    type: "turn_complete",
    requestId: "first",
    subtype: "interrupted",
    success: false,
  });
  await query.message(result);
  await command(cancel);
  expect(query.interrupt).toHaveBeenCalledTimes(1);
  expect(messages.at(-1)).toMatchObject({ requestId: "second", success: true });
});

test.each([
  "hung",
  "failed",
  "no result",
])("discards a query after a %s interrupt and ignores its late result", async (mode) => {
  const { command, queries, messages } = harness(5);
  await command(start);
  const [query] = queries;
  if (mode === "hung")
    query.interrupt.mockImplementation(() => new Promise(() => {}));
  if (mode === "failed")
    query.interrupt.mockRejectedValue(new Error("disconnected"));
  await command(cancel);
  expect(query.close).toHaveBeenCalledTimes(1);
  expect(query.options.abortController!.signal.aborted).toBe(true);
  expect(messages.slice(1)).toEqual([
    {
      type: "turn_complete",
      requestId: "first",
      success: false,
      cancelled: true,
    },
  ]);
  await command({ ...start, requestId: "second" });
  await query.message(result);
  expect(messages).toHaveLength(2);
  await queries[1].message(result);
  expect(messages.at(-1)).toMatchObject({ requestId: "second", success: true });
});

test("does not complete twice if interrupt fails after the final result", async () => {
  const { command, queries, messages } = harness();
  await command(start);
  const [query] = queries;
  query.interrupt.mockImplementation(async () => {
    await query.message(result);
    throw new Error("late failure");
  });
  await command(cancel);
  expect(query.close).toHaveBeenCalledTimes(1);
  expect(messages.slice(1)).toEqual([
    { type: "sdk_message", message: result },
    {
      type: "turn_complete",
      requestId: "first",
      success: true,
      subtype: "success",
    },
  ]);
});

const scoped = {
  ...start,
  capabilitiesFingerprint: "original-schema",
  tools: ["read_pdf", "ask_user"],
  preapprovedTools: ["read_pdf"],
  mcp: { ...start.mcp, headers: { Authorization: "first", Scope: "test" } },
};

test.each([
  ["catalog metadata", { capabilitiesFingerprint: "changed-schema" }],
  ["tools", { tools: [...scoped.tools, "view_pdf"] }],
  ["preapprovedTools", { preapprovedTools: [] }],
  [
    "headers",
    {
      mcp: {
        ...scoped.mcp,
        headers: { ...scoped.mcp.headers, Authorization: "second" },
      },
    },
  ],
] as const)("restarts for a change to %s alone", async (_, change) => {
  const { command, queries } = harness();
  await command(scoped);
  await queries[0].message(result);
  await command({ ...scoped, ...change, requestId: "next" });
  expect(queries).toHaveLength(2);
  expect(queries[0].close).toHaveBeenCalledTimes(1);
});

test("limits workspace approvals to the supplied subset and defaults to all listed tools", async () => {
  const { command, queries } = harness();
  await command(scoped);
  const prefix = `mcp__${APP_NAMESPACE}__`;
  expect(queries[0].options.allowedTools).toContain(`${prefix}read_pdf`);
  expect(queries[0].options.allowedTools).not.toContain(`${prefix}ask_user`);
  await queries[0].message(result);
  await command({ ...scoped, preapprovedTools: undefined, requestId: "next" });
  expect(queries[1].options.allowedTools).toContain(`${prefix}ask_user`);
});

test("reordered capabilities and headers allow hot model and effort updates", async () => {
  const { command, queries } = harness();
  await command({ ...scoped, preapprovedTools: scoped.tools });
  await queries[0].message(result);
  await command({
    ...scoped,
    requestId: "next",
    tools: [...scoped.tools].reverse(),
    preapprovedTools: [...scoped.tools].reverse(),
    mcp: { ...scoped.mcp, headers: { Scope: "test", Authorization: "first" } },
    model: "other",
    effort: "low",
  });
  expect(queries).toHaveLength(1);
  expect(queries[0].setModel).toHaveBeenCalledWith("other");
  expect(queries[0].applyFlagSettings).toHaveBeenCalledWith({
    effortLevel: "low",
  });
});

test("updates model and effort before enqueueing a new prompt and clears a removed effort", async () => {
  const { command, queries } = harness();
  await command(start);
  const [query] = queries;
  await query.input.next();
  await query.message(result);
  const changing = Promise.withResolvers<void>();
  const changed = Promise.withResolvers<void>();
  query.setModel.mockImplementation(async () => {
    changing.resolve();
    await changed.promise;
  });
  const next = command({
    ...start,
    requestId: "next",
    model: "other",
    effort: "low",
  });
  await changing.promise;
  expect(query.applyFlagSettings).not.toHaveBeenCalled();
  changed.resolve();
  await next;
  expect(query.setModel).toHaveBeenCalledWith("other");
  expect(query.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: "low" });
  await query.message(result);
  await command({ ...start, model: "other", effort: undefined });
  expect(query.applyFlagSettings).toHaveBeenLastCalledWith({
    effortLevel: null,
  });
  expect(query.setModel).toHaveBeenCalledTimes(1);
  expect(queries).toHaveLength(1);
});

test.each([
  "setModel",
  "applyFlagSettings",
] as const)("discards a partially updated session when %s fails", async (method) => {
  const { command, messages, queries } = harness();
  await command(start);
  const [query] = queries;
  await query.message(result);
  query[method].mockRejectedValue(new Error("update failed"));
  const next = { ...start, requestId: "next", model: "new", effort: "low" };
  await command(next);
  expect(messages.slice(-2)).toEqual([
    { type: "turn_error", requestId: "next", message: "update failed" },
    { type: "turn_complete", requestId: "next", success: false },
  ]);
  expect(query.close).toHaveBeenCalledTimes(1);
  await command({ ...next, requestId: "retry" });
  expect(queries[1].options).toMatchObject({ model: "new", effort: "low" });
});

test.each([
  "mcpUrl",
  "conversationKey",
  "cwd",
  "sourceRoot",
  "pluginRoot",
  "claudeCliPath",
  "systemPrompt",
  "permissionMode",
])("restarts the query after changing %s", async (field) => {
  const { command, queries } = harness();
  await command(start);
  await queries[0].message(result);
  const change =
    field === "mcpUrl"
      ? { mcp: { ...start.mcp, url: "http://localhost/other" } }
      : { [field]: field === "permissionMode" ? "auto" : "/different" };
  await command({ ...start, ...change, requestId: "next", prompt: "new" });
  expect(queries).toHaveLength(2);
  expect(queries[0].close).toHaveBeenCalledTimes(1);
  expect(queries[0].options.abortController!.signal.aborted).toBe(true);
  expect((await queries[1].input.next()).value.message.content).toBe("new");
});

test.each([
  "dispose",
  "EOF",
])("%s closes stdin, aborts the live query and exits exactly once", async (cause) => {
  const { command, close, queries, exit } = harness();
  await command(start);
  const [query] = queries;
  await query.input.next();
  const pending = query.input.next();
  if (cause === "dispose") await command({ type: "dispose" });
  else await close();
  expect(exit).toHaveBeenCalledWith(0);
  expect((await pending).done).toBe(true);
  expect(query.close).toHaveBeenCalledTimes(1);
  expect(query.options.abortController!.signal.aborted).toBe(true);
  await close();
  expect(exit).toHaveBeenCalledTimes(1);
});

test("EOF drains input errors in the last stdin chunk", async () => {
  const { line, close, messages, exit } = harness();
  await Promise.all([line("null"), line("{}"), close()]);
  expect(messages.map((entry: any) => entry.type)).toEqual([
    "ready",
    "protocol_error",
    "protocol_error",
  ]);
  expect(exit).toHaveBeenCalledWith(0);
});

test("EOF can close an SDK query stalled during a model update", async () => {
  const { command, close, messages, queries, exit } = harness();
  await command(start);
  const [query] = queries;
  await query.message(result);
  const before = messages.length;
  const updating = Promise.withResolvers<void>();
  const updated = Promise.withResolvers<void>();
  query.setModel.mockImplementation(() => {
    updating.resolve();
    return updated.promise;
  });
  const next = command({
    ...start,
    requestId: "next",
    model: "new",
    effort: "low",
  });
  await updating.promise;
  await close();
  expect(exit).toHaveBeenCalledWith(0);
  expect(query.close).toHaveBeenCalledTimes(1);
  updated.resolve();
  await next;
  expect(query.applyFlagSettings).not.toHaveBeenCalled();
  expect(messages).toHaveLength(before);
});

test("checks direct write paths against the real draft directory in PreToolUse", async () => {
  const root = await mkdtemp(join(tmpdir(), "claude-draft-"));
  try {
    const cwd = join(root, "candidate");
    const sourceRoot = join(root, "source");
    await Promise.all([mkdir(cwd), mkdir(sourceRoot)]);
    await symlink(sourceRoot, join(cwd, "escape"), "junction");
    const { command, queries } = harness();
    await command({ ...start, cwd, sourceRoot });
    const { options } = queries[0];
    expect(options.sandbox?.filesystem).toMatchObject({
      allowWrite: [cwd],
      denyWrite: [sourceRoot],
    });
    const hook = options.hooks!.PreToolUse![0].hooks[0];
    const check = (tool_name: string, tool_input: unknown) =>
      hook(
        { hook_event_name: "PreToolUse", tool_name, tool_input } as any,
        undefined,
        { signal: new AbortController().signal },
      );
    for (const [tool, key] of [
      ["Write", "file_path"],
      ["Edit", "path"],
      ["MultiEdit", "file_path"],
      ["NotebookEdit", "notebook_path"],
    ]) {
      for (const target of [
        join(sourceRoot, "paper.tex"),
        "../source/main.tex",
        "escape/paper.tex",
      ]) {
        expect(await check(tool, { [key]: target })).toMatchObject({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
          },
        });
      }
      expect(await check(tool, { [key]: join(cwd, "notes.tex") })).toEqual({});
      expect(await check(tool, { [key]: "new/note.tex" })).toEqual({});
    }
    expect(await check("Read", { file_path: "../source/main.tex" })).toEqual(
      {},
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
