import { invoke } from "@/lib/desktop/core";
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  offsetToLineCol,
  lastCommunicationProvider,
  lastCommunicationDetails,
  useAgentChatStore,
  type AgentActivity,
  type AgentStreamMessage,
  type ContentBlock,
} from "@/stores/agent-chat-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useDocumentStore } from "@/stores/document-store";

describe("streaming activities", () => {
  const input = Object.freeze({ path: "draft" });
  const answer: AgentStreamMessage = {
    type: "user",
    subtype: "question_answer",
    message: { content: [{ type: "text", text: "Yes" }] },
  };

  beforeEach(() => {
    const original = useAgentChatStore.getState();
    const messages: AgentStreamMessage[] = [
      {
        type: "user",
        message: { content: [{ type: "text", text: "Review" }] },
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", id: "reply", text: "Draft" },
            {
              type: "thinking",
              id: "plan",
              thinking: "Read",
              signature: "sig",
            },
            { type: "tool_use", id: "tool", name: "Read", input },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "other", content: "OK" },
            { type: "tool_result", tool_use_id: "tool", content: "Pending" },
          ],
        },
      },
    ];
    const tab = { ...original.tabs[0], messages, lastActivityAt: 1 };
    useAgentChatStore.setState({ tabs: [tab], activeTabId: tab.id, messages });
    return () => useAgentChatStore.setState(original, true);
  });

  function checkUpdate(
    activity: AgentActivity,
    messageIndex: number,
    blockIndex: number,
    expected: Partial<ContentBlock>,
  ) {
    const { activeTabId, messages, _applyActivity } =
      useAgentChatStore.getState();
    for (const item of Object.freeze(messages)) {
      for (const block of Object.freeze(item.message!.content!))
        Object.freeze(block);
      Object.freeze(item.message);
      Object.freeze(item);
    }
    _applyActivity(activeTabId, activity);
    const next = useAgentChatStore.getState().tabs[0].messages;
    expect(next).not.toBe(messages);
    expect(next).toHaveLength(messages.length);
    for (const [i, item] of messages.entries()) {
      if (i !== messageIndex) expect(next[i]).toBe(item);
    }
    const previous = messages[messageIndex];
    const updated = next[messageIndex];
    expect(updated).not.toBe(previous);
    expect(updated.message).not.toBe(previous.message);
    const content = updated.message!.content!;
    const oldContent = previous.message!.content!;
    expect(content).not.toBe(oldContent);
    const appended = blockIndex === oldContent.length;
    expect(content).toHaveLength(oldContent.length + (appended ? 1 : 0));
    for (const [i, block] of oldContent.entries()) {
      if (i !== blockIndex) expect(content[i]).toBe(block);
    }
    expect(content[blockIndex]).not.toBe(oldContent[blockIndex]);
    expect(content[blockIndex]).toEqual({
      ...oldContent[blockIndex],
      ...expected,
    });
  }

  it("copies only the changed block and its parents for deltas and replacements", () => {
    checkUpdate({ kind: "text_delta", id: "reply", text: "ing" }, 1, 0, {
      text: "Drafting",
    });
    checkUpdate({ kind: "text_replace", id: "reply", text: "" }, 1, 0, {
      text: "",
    });
    checkUpdate({ kind: "thinking_delta", id: "plan", text: "ing" }, 1, 1, {
      thinking: "Reading",
    });
    checkUpdate({ kind: "thinking_replace", id: "plan", text: "Done" }, 1, 1, {
      thinking: "Done",
    });
  });

  it("shares earlier blocks when extending the latest reply", () => {
    checkUpdate({ kind: "thinking_delta", id: "next", text: "Check" }, 1, 3, {
      type: "thinking",
      id: "next",
      thinking: "Check",
      signature: "next",
    });
    checkUpdate({ kind: "tool_started", id: "other-tool" }, 1, 4, {
      type: "tool_use",
      id: "other-tool",
      name: "Tool",
      input: {},
    });
  });

  it("updates the original tool and result on both sides of an answer", () => {
    checkUpdate({ kind: "tool_started", id: "tool", name: "Open" }, 1, 2, {
      name: "Open",
    });
    checkUpdate(
      { kind: "tool_completed", id: "tool", content: "Failed", isError: true },
      2,
      1,
      { content: "Failed", is_error: true },
    );
    const chat = useAgentChatStore.getState();
    chat._appendMessage(chat.activeTabId, answer);
    chat._applyActivity(chat.activeTabId, {
      kind: "text_delta",
      id: "new",
      text: "Continuing",
    });
    expect(useAgentChatStore.getState().messages[4].message?.content).toEqual([
      { type: "text", id: "new", text: "Continuing" },
    ]);
    checkUpdate(
      { kind: "tool_started", id: "tool", name: "", input: null },
      1,
      2,
      { input: null },
    );
    checkUpdate(
      { kind: "tool_completed", id: "tool", content: "OK", isError: false },
      2,
      1,
      { content: "OK", is_error: false },
    );
  });

  it("keeps the same state and stays silent for unchanged activities", () => {
    const { activeTabId, _appendMessage, _applyActivity } =
      useAgentChatStore.getState();
    _appendMessage(activeTabId, answer);
    const before = useAgentChatStore.getState();
    const listener = vi.fn();
    const unsubscribe = useAgentChatStore.subscribe(listener);
    try {
      const activities: AgentActivity[] = [
        { kind: "text_delta", id: "reply", text: "" },
        { kind: "thinking_delta", id: "plan" },
        { kind: "text_replace", id: "reply", text: "Draft" },
        { kind: "thinking_replace", id: "plan", text: "Read" },
        { kind: "tool_started", id: "tool", name: "Read", input },
        { kind: "tool_started", id: "tool", name: "" },
        { kind: "tool_completed", id: "tool", content: "Pending" },
        { kind: "text_delta", id: "new", text: "" },
        { kind: "thinking_replace", id: "new", text: "" },
      ];
      for (const activity of activities) _applyActivity(activeTabId, activity);
      const after = useAgentChatStore.getState();
      expect(after.tabs[0].messages).toBe(before.tabs[0].messages);
      expect(after).toBe(before);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});

describe("lastCommunicationProvider", () => {
  it("follows conversation messages rather than the selected provider", () => {
    const tab = {
      ...useAgentChatStore.getState().tabs[0],
      provider: "codex" as const,
      messages: [
        { type: "assistant", provider: "claude" },
      ] as AgentStreamMessage[],
      history: undefined,
    };
    expect(lastCommunicationProvider(tab)).toBe("claude");
    tab.messages.push({ type: "user", provider: "codex" });
    expect(lastCommunicationProvider(tab)).toBe("codex");
    tab.messages.push({ type: "system", provider: "pi" });
    expect(lastCommunicationProvider(tab)).toBe("codex");
  });

  it("keeps the latest provider while browsing older history, and leaves empty chats blank", () => {
    const tab = {
      ...useAgentChatStore.getState().tabs[0],
      lastCommunicationProvider: "pi" as const,
      messages: [
        { type: "assistant", provider: "claude" },
      ] as AgentStreamMessage[],
      history: { start: 0, total: 100 },
    };
    expect(lastCommunicationProvider(tab)).toBe("pi");
    expect(
      lastCommunicationProvider({ ...tab, history: undefined, messages: [] }),
    ).toBeUndefined();
  });
});

describe("offsetToLineCol", () => {
  it("returns line 1, col 1 for offset 0 on empty string", () => {
    expect(offsetToLineCol("", 0)).toEqual({ line: 1, col: 1 });
  });

  it("returns line 1, col 1 for offset 0 on non-empty string", () => {
    expect(offsetToLineCol("hello", 0)).toEqual({ line: 1, col: 1 });
  });

  it("returns correct col within a single line", () => {
    expect(offsetToLineCol("hello world", 5)).toEqual({ line: 1, col: 6 });
  });

  it("handles offset at end of single line", () => {
    expect(offsetToLineCol("hello", 5)).toEqual({ line: 1, col: 6 });
  });

  it("handles multiple lines correctly", () => {
    const content = "line1\nline2\nline3";
    // offset 6 is start of "line2"
    expect(offsetToLineCol(content, 6)).toEqual({ line: 2, col: 1 });
    // offset 11 is end of "line2" (the newline before line3)
    expect(offsetToLineCol(content, 11)).toEqual({ line: 2, col: 6 });
    // offset 12 is start of "line3"
    expect(offsetToLineCol(content, 12)).toEqual({ line: 3, col: 1 });
  });

  it("returns correct position at end of multi-line content", () => {
    const content = "ab\ncd\nef";
    expect(offsetToLineCol(content, 8)).toEqual({ line: 3, col: 3 });
  });

  it("handles content with only newlines", () => {
    expect(offsetToLineCol("\n\n", 1)).toEqual({ line: 2, col: 1 });
    expect(offsetToLineCol("\n\n", 2)).toEqual({ line: 3, col: 1 });
  });
});

describe("forkSessionAtMessage", () => {
  it("uses the source title for a Reviewer stage fork", async () => {
    const store = useAgentChatStore.getState();
    try {
      store.setSelectedClaudeModel("source-model");
      store.setEffortLevel("high");
      const tabId = store.createTab("summary");
      const tab = useAgentChatStore
        .getState()
        .tabs.find(({ id }) => id === tabId)!;
      expect(tab.title).toBe("New Chat");
      expect(tab.modelSelection).toMatchObject({
        selectedClaudeModel: "source-model",
        effortLevel: "high",
      });
      const source = {
        ...tab,
        title: "Check my draft",
        messages: [
          { type: "user" },
          { type: "assistant" },
        ] as AgentStreamMessage[],
      };
      useAgentChatStore.setState({ tabs: [source], chatProjectRoot: null });
      const forkId = await useAgentChatStore.getState().forkSessionAtMessage(1);
      expect(
        useAgentChatStore.getState().tabs.find(({ id }) => id === forkId),
      ).toMatchObject({
        title: "Check my draft (fork)",
        modelSelection: tab.modelSelection,
        reviewStage: "summary",
      });
    } finally {
      useAgentChatStore.setState(store);
    }
  });

  it("creates and persists an independent transcript through the selected answer", async () => {
    const messages: AgentStreamMessage[] = [
      {
        type: "user",
        sentAt: 1791000000000,
        provider: "codex",
        message: { content: [{ type: "text", text: "First question" }] },
      },
      {
        type: "assistant",
        provider: "codex",
        message: { content: [{ type: "text", text: "First answer" }] },
      },
      {
        type: "user",
        provider: "codex",
        message: { content: [{ type: "text", text: "Second question" }] },
      },
      {
        type: "assistant",
        provider: "codex",
        message: { content: [{ type: "text", text: "Second answer" }] },
      },
    ];
    const initial = useAgentChatStore.getState();
    const sourceTab = {
      ...initial.tabs[0],
      id: "source-tab",
      title: "Original chat",
      provider: "codex" as const,
      sessionId: "codex-thread",
      sharedSessionId: "shared-source",
      providerSessionIds: { codex: "codex-thread" },
      providerSyncCursors: { codex: 4 },
      messages,
    };
    useDocumentStore.setState({ projectRoot: "/tmp/fork-test" });
    useAgentChatStore.setState({
      tabs: [sourceTab],
      activeTabId: sourceTab.id,
      selectedProvider: "codex",
      messages,
      sessionId: sourceTab.sessionId,
      isStreaming: false,
      error: null,
      totalInputTokens: 12,
      totalOutputTokens: 24,
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "save_shared_session") {
        return {
          shared_session_id: "shared-fork",
          last_modified: 123,
        } as never;
      }
      return null as never;
    });

    const forkedTabId = await useAgentChatStore
      .getState()
      .forkSessionAtMessage(1);

    expect(forkedTabId).not.toBeNull();
    const forked = useAgentChatStore
      .getState()
      .tabs.find((tab) => tab.id === forkedTabId);
    expect(forked).toMatchObject({
      title: "Original chat (fork)",
      provider: "codex",
      sessionId: null,
      providerSessionIds: {},
      providerSyncCursors: {},
      messages: messages.slice(0, 2),
    });
    expect(useAgentChatStore.getState().tabs[0].messages).toHaveLength(4);
    expect(forked?.messages).not.toBe(messages);
    expect(forked?.messages[1]).not.toBe(messages[1]);

    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("save_shared_session", {
        projectPath: "/tmp/fork-test",
        sharedSessionId: null,
        title: "Original chat (fork)",
        lastProvider: "codex",
        lastClaudeModel: initial.selectedClaudeModel,
        lastCodexModel: initial.selectedCodexModel,
        lastPiModel: initial.selectedPiModel,
        pendingQuestion: null,
        providerSessionIds: {},
        providerSyncCursors: {},
        messages: messages.slice(0, 2),
      });
    });
    await vi.waitFor(() => {
      expect(
        useAgentChatStore.getState().tabs.find((tab) => tab.id === forkedTabId)
          ?.sharedSessionId,
      ).toBe("shared-fork");
    });
  });

  it("rejects a fork point that is not an assistant response", async () => {
    const state = useAgentChatStore.getState();
    const active = state.tabs.find((tab) => tab.id === state.activeTabId);
    expect(active).toBeDefined();
    if (!active) return;
    useAgentChatStore.setState({
      tabs: [
        {
          ...active,
          messages: [
            {
              type: "user",
              message: { content: [{ type: "text", text: "Question" }] },
            },
          ],
        },
      ],
      activeTabId: active.id,
      messages: [
        {
          type: "user",
          message: { content: [{ type: "text", text: "Question" }] },
        },
      ],
    });

    expect(
      await useAgentChatStore.getState().forkSessionAtMessage(0),
    ).toBeNull();
    expect(useAgentChatStore.getState().tabs).toHaveLength(1);
  });
});

it("forks a paged chat in the backend and loads only its latest page", async () => {
  useAgentChatStore.getState().restoreProjectTabs("/paged");
  useDocumentStore.setState({ projectRoot: "/paged" });
  useAgentChatStore.getState().setSelectedCodexModel("paged-model");
  useAgentChatStore.getState().setSelectedCodexFastMode(true);
  const base = useAgentChatStore.getState().tabs[0];
  const messages: AgentStreamMessage[] = Array.from(
    { length: 1000 },
    (_, index) => ({
      type: "assistant",
      uuid: `saved-${index}`,
      message: { content: [{ type: "text", text: `Answer ${index}` }] },
    }),
  );
  useAgentChatStore.setState({
    tabs: [
      {
        ...base,
        title: "Saved",
        history: { start: 800, total: 1000 },
        messages: messages.slice(800),
      },
    ],
    messages: messages.slice(800),
  });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "desktop:chat:fork")
      return {
        ...(args?.tab as object),
        sharedSessionId: "fork",
        messages: [],
        history: { start: 851, total: 851 },
      };
    if (command === "desktop:chat:messages")
      return messages.slice(
        Number(args?.start),
        Number(args?.start) + Number(args?.limit),
      );
    return undefined;
  });
  const id = await useAgentChatStore.getState().forkSessionAtMessage(850);
  const fork = useAgentChatStore.getState().tabs.find((tab) => tab.id === id)!;
  expect(fork.modelSelection).toEqual(base.modelSelection);
  expect(fork.modelSelection).not.toBe(base.modelSelection);
  expect(fork).not.toHaveProperty("selectedCodexModel");
  expect(fork.messages).toHaveLength(200);
  expect(fork.history).toEqual({ start: 651, total: 851 });
  expect(fork.messages[0].uuid).toBe("saved-651");
  expect(fork.messages[199].uuid).toBe("saved-850");
  expect(fork.providerSessionIds).toEqual({});
});

it.each([
  "clearMessages",
  "newSession",
] as const)("%s does not reload a discarded saved transcript", (action) => {
  const initial = useAgentChatStore.getState();
  try {
    const tab = {
      ...initial.tabs[0],
      agentWorkspace: null,
      messages: [],
      history: { total: 1000, start: 1000 },
    };
    useAgentChatStore.setState({
      tabs: [tab],
      activeTabId: tab.id,
      messages: [],
    });
    useAgentChatStore.getState()[action]();
    expect(useAgentChatStore.getState().tabs[0].history).toBeUndefined();
    expect(useAgentChatStore.getState().messages).toEqual([]);
  } finally {
    useAgentChatStore.setState(initial);
  }
});

describe("latest exchange details", () => {
  it("retains request effort with a reported model and never borrows it for a later unknown turn", () => {
    const tab = {
      ...useAgentChatStore.getState().tabs[0],
      history: undefined,
      messages: [
        {
          type: "user",
          provider: "claude",
          model: "sonnet",
          reasoningEffort: "high",
        },
        {
          type: "assistant",
          provider: "claude",
          message: { model: "claude-sonnet-4-6" },
        },
      ] as AgentStreamMessage[],
    };
    expect(lastCommunicationDetails(tab)).toEqual({
      provider: "claude",
      model: "claude-sonnet-4-6",
      effort: "high",
    });
    tab.messages.push({ type: "user", provider: "claude" });
    expect(lastCommunicationDetails(tab)).toEqual({
      provider: "claude",
      model: undefined,
      effort: undefined,
    });
  });

  it("ignores unknown persisted provider values and falls back cleanly", () => {
    const tab = {
      ...useAgentChatStore.getState().tabs[0],
      provider: "codex" as const,
      history: undefined,
      messages: [
        {
          type: "user",
          provider: "claude",
          model: "sonnet",
          reasoningEffort: "high",
        },
        {
          type: "user",
          provider: "unknown-provider" as AgentStreamMessage["provider"],
          model: "mystery",
        },
      ] as AgentStreamMessage[],
    };
    expect(lastCommunicationDetails(tab)).toEqual({
      provider: "claude",
      model: "sonnet",
      effort: "high",
    });
  });
});

describe("Settings defaults in open chats", () => {
  it("updates only changed fields on active and background unsent drafts", () => {
    const settings = useSettingsStore.getState();
    const chat = useAgentChatStore.getState();
    try {
      useSettingsStore.setState({
        enabledProviders: {
          claude: true,
          codex: true,
          pi: true,
          antigravity: true,
        },
        defaultAgent: "codex",
      });
      chat.restoreProjectTabs("/drafts");
      const first = useAgentChatStore.getState().activeTabId;
      chat.saveDraft(first, { input: "First", pinnedContexts: [] });
      chat.setSelectedCodexModel("custom-codex");
      chat.setSelectedCodexFastMode(true);
      chat.setSelectedPiModel("custom-pi");
      const second = chat.createTab();
      chat.saveDraft(second, { input: "Second", pinnedContexts: [] });
      chat.setProvider("pi");
      const before = useAgentChatStore.getState();
      useSettingsStore.setState({ latexInstallation: "/unrelated" });
      expect(useAgentChatStore.getState()).toBe(before);
      useSettingsStore.setState({ defaultClaudeModel: "new-claude" });
      const updated = useAgentChatStore.getState();
      expect(updated).toMatchObject({
        selectedProvider: "pi",
        selectedClaudeModel: "new-claude",
        selectedCodexModel: "custom-codex",
        selectedPiModel: "custom-pi",
      });
      expect(updated.tabs).toEqual(
        before.tabs.map((tab) => ({
          ...tab,
          modelSelection: {
            ...tab.modelSelection,
            selectedClaudeModel: "new-claude",
          },
        })),
      );
      useSettingsStore.setState({ defaultAgent: "claude" });
      expect(useAgentChatStore.getState().tabs).toEqual(
        updated.tabs.map((tab) => ({ ...tab, provider: "claude" })),
      );
      expect(useAgentChatStore.getState().selectedProvider).toBe("claude");
      useSettingsStore.setState({
        defaultClaudeEffortLevel: "high",
        defaultCodexModel: "new-codex",
        defaultCodexReasoningEffort: "low",
        defaultPiModel: "new-pi",
        defaultPiReasoningEffort: "high",
      });
      const models = {
        selectedClaudeModel: "new-claude",
        effortLevel: "high",
        selectedCodexModel: "new-codex",
        selectedCodexReasoningEffort: "low",
        selectedCodexFastMode: true,
        selectedPiModel: "new-pi",
        selectedPiReasoningEffort: "high",
      };
      expect(useAgentChatStore.getState()).toMatchObject(models);
      expect(useAgentChatStore.getState().tabs).toMatchObject([
        { id: first, draft: { input: "First" }, modelSelection: models },
        { id: second, draft: { input: "Second" }, modelSelection: models },
      ]);
      useSettingsStore.setState(({ enabledProviders }) => ({
        enabledProviders: { ...enabledProviders, claude: false },
      }));
      expect(useAgentChatStore.getState().selectedProvider).toBe("codex");
      expect(
        useAgentChatStore
          .getState()
          .tabs.every((tab) => tab.provider === "codex"),
      ).toBe(true);
    } finally {
      useSettingsStore.setState(settings);
      useAgentChatStore.setState(chat);
    }
  });

  it("leaves active sent, paused, running, resumed and queued chats untouched", () => {
    const settings = useSettingsStore.getState();
    const chat = useAgentChatStore.getState();
    try {
      chat.restoreProjectTabs("/conversations");
      const base = useAgentChatStore.getState().tabs[0];
      const conversations = [
        { ...base, messages: [{ type: "user" as const }] },
        { ...base, id: "paused", pauseState: "paused" as const },
        { ...base, id: "running", isStreaming: true },
        { ...base, id: "resumed", sessionId: "native" },
        {
          ...base,
          id: "queued",
          queuedPrompts: [{ id: "queued", prompt: "Later", context: [] }],
        },
      ];
      useAgentChatStore.setState({
        tabs: [...conversations, { ...base, id: "draft" }],
      });
      const before = useAgentChatStore.getState();
      useSettingsStore.setState({
        defaultAgent: "claude",
        defaultClaudeModel: "changed",
        defaultClaudeEffortLevel: "low",
      });
      const after = useAgentChatStore.getState();
      expect(after.selectedProvider).toBe(before.selectedProvider);
      expect(after.selectedClaudeModel).toBe(before.selectedClaudeModel);
      expect(after.effortLevel).toBe(before.effortLevel);
      conversations.forEach((tab, index) =>
        expect(after.tabs[index]).toBe(tab),
      );
      expect(
        after.tabs.find((tab) => tab.id === "draft")?.modelSelection
          ?.selectedClaudeModel,
      ).toBe("changed");
    } finally {
      useSettingsStore.setState(settings);
      useAgentChatStore.setState(chat);
    }
  });
});
