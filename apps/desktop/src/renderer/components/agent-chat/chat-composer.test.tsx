import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { act, Profiler } from "react";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import * as chatContext from "@/lib/chat-context";
import { createRoot } from "react-dom/client";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useZoteroStore } from "@/stores/zotero-store";
import { invoke } from "@/lib/desktop/core";
import { open as openExternal } from "@/lib/desktop/shell";
import type { ZoteroStatus } from "@/lib/zotero-api";
import { describe, expect, it, vi } from "vitest";
import {
  ChatComposer,
  getMentionFileMatches,
  isSelectionRangeContextLabel,
  parseSelectionContextLabel,
  resolveSelectionContextTarget,
} from "@/components/agent-chat/chat-composer";
import { PromptSuggestions } from "@/components/agent-chat/prompt-suggestions";
import { commandSyntaxForProvider } from "@/components/agent-chat/slash-command-picker";
import { useSettingsStore } from "@/stores/settings-store";
import { reviewerComposerContext } from "@/lib/reviewer-agent-runtime";
import { DEFAULT_REVIEWER_PROMPTS } from "../../../prompt-library";
import { type ProjectFile, useDocumentStore } from "@/stores/document-store";
import {
  captureProposedDraft,
  createZoteroContextBadge,
} from "@/lib/chat-context";
import { commentChatContext } from "@/lib/comment-chat-context";
import { SELECTION_OWNER_EVENT } from "@/lib/workspace-events";

function makeFile(
  relativePath: string,
  type: ProjectFile["type"] = "other",
): ProjectFile {
  const name = relativePath.split("/").pop() ?? relativePath;
  return {
    id: relativePath,
    name,
    relativePath,
    absolutePath: `/project/${relativePath}`,
    type,
    isDirty: false,
  };
}

it.each([
  "claude",
  "codex",
] as const)("loads one %s catalog per opening and expands typed arguments after close", async (provider) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const media = window.matchMedia;
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", (query: string) => ({
    ...media(query),
    matches: query.includes("prefers-reduced-motion"),
  }));
  const chat = useAgentChatStore.getState();
  const doc = useDocumentStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const sendPrompt = vi.fn(async () => {});
  const claude = useClaudeSetupStore.getState();
  const codex = useCodexSetupStore.getState();
  const setup = {
    status: "ready",
    modelsStatus: "ready",
    checkStatus: async () => {},
  } as const;
  useClaudeSetupStore.setState({
    ...setup,
    models: [{ value: "sonnet", displayName: "Sonnet", description: "" }],
  });
  useCodexSetupStore.setState({
    ...setup,
    models: [
      {
        model: "local",
        display_name: "Local",
        description: "",
        supported_reasoning_efforts: [],
        default_reasoning_effort: "medium",
        is_default: true,
      },
    ],
  });
  const pending: ((commands: unknown[]) => void)[] = [];
  const catalog = vi.fn(
    () => new Promise<unknown[]>((resolve) => pending.push(resolve)),
  );
  const command = {
    id: "draft",
    name: "draft",
    full_command: "/draft",
    scope: "default",
    content: "Draft $ARGUMENTS",
    accepts_arguments: true,
  };
  const type = (value: string) =>
    act(async () => {
      const input = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enter = () =>
    act(async () => {
      host.querySelector("textarea")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  try {
    useDocumentStore.setState({ projectRoot: "/paper", projectRole: "author" });
    useAgentChatStore.setState({
      selectedProvider: provider,
      selectedClaudeModel: "sonnet",
      selectedCodexModel: "local",
      chatProjectRoot: "/paper",
      sendPrompt,
    });
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name !== "slash_commands_list") return;
      expect(args).toEqual({ projectPath: "/paper", provider });
      return catalog();
    });
    await act(async () => root.render(<ChatComposer isOpen />));
    await type("/");
    await type("/dr");
    expect(catalog).toHaveBeenCalledOnce();
    await type("/draft first");
    await act(async () => pending[0]([command]));
    await type("/");
    expect(document.body.textContent).toContain("Loading...");
    await type("/draft summary");
    await enter();
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(sendPrompt).toHaveBeenLastCalledWith(
      "Draft summary",
      undefined,
      false,
      expect.any(Function),
    );

    await type("/draft");
    expect(catalog).toHaveBeenCalledTimes(3);
    await type("/draft the abstract");
    await act(async () =>
      pending[2]([{ ...command, content: "Updated $ARGUMENTS" }]),
    );
    await act(async () => pending[1]([{ ...command, content: "stale" }]));
    await enter();
    expect(sendPrompt).toHaveBeenCalledWith(
      "Updated the abstract",
      undefined,
      false,
      expect.any(Function),
    );

    await act(async () => {
      if (provider === "claude")
        useAgentChatStore.setState({ selectedProvider: "codex" });
      else useDocumentStore.setState({ projectRoot: "/different" });
    });
    await type("/draft elsewhere");
    await enter();
    expect(sendPrompt).toHaveBeenLastCalledWith(
      "/draft elsewhere",
      undefined,
      false,
      expect.any(Function),
    );
    expect(catalog).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.mocked(invoke).mockReset();
    useClaudeSetupStore.setState(claude, true);
    useCodexSetupStore.setState(codex, true);
    useAgentChatStore.setState(chat, true);
    useDocumentStore.setState(doc, true);
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    vi.unstubAllGlobals();
  }
});

describe("commandSyntaxForProvider", () => {
  it("uses Pi's explicit skill marker", () => {
    expect(
      commandSyntaxForProvider(
        { full_command: "/catalex-verify-latex", scope: "skill" },
        "pi",
      ),
    ).toBe("/skill:catalex-verify-latex");
  });
  it("uses Codex's explicit skill marker for Codex skills", () => {
    expect(
      commandSyntaxForProvider(
        { full_command: "/catalex-verify-latex", scope: "skill" },
        "codex",
      ),
    ).toBe("$catalex-verify-latex");
  });

  it("keeps slash syntax for Claude skills and regular commands", () => {
    expect(
      commandSyntaxForProvider(
        { full_command: "/catalex-verify-latex", scope: "skill" },
        "claude",
      ),
    ).toBe("/catalex-verify-latex");
    expect(
      commandSyntaxForProvider(
        { full_command: "/review", scope: "default" },
        "codex",
      ),
    ).toBe("/review");
  });
});

describe("getMentionFileMatches", () => {
  it("returns all visible files for bare @ even when one folder has many early files", () => {
    const files = [
      ...Array.from({ length: 10 }, (_, index) =>
        makeFile(`Images/figure-${index}.png`, "image"),
      ),
      makeFile("Main/main.tex", "tex"),
      makeFile("Main/sections/intro.tex", "tex"),
    ];

    const matches = getMentionFileMatches(files, "");

    expect(matches.map((file) => file.relativePath)).toEqual([
      "Main/main.tex",
      "Main/sections/intro.tex",
      "Images/figure-0.png",
      "Images/figure-1.png",
      "Images/figure-2.png",
      "Images/figure-3.png",
      "Images/figure-4.png",
      "Images/figure-5.png",
      "Images/figure-6.png",
      "Images/figure-7.png",
      "Images/figure-8.png",
      "Images/figure-9.png",
    ]);
  });

  it("preserves existing hidden-directory filtering", () => {
    const matches = getMentionFileMatches(
      [
        makeFile("Main/main.tex", "tex"),
        makeFile(".catalex/latex-build/main.tex", "tex"),
      ],
      "",
    );

    expect(matches.map((file) => file.relativePath)).toEqual(["Main/main.tex"]);
  });

  it("keeps typed query matching scoped to matching paths", () => {
    const matches = getMentionFileMatches(
      [
        makeFile("Images/main-diagram.png", "image"),
        makeFile("Main/main.tex", "tex"),
        makeFile("notes.md"),
      ],
      "Main",
    );

    expect(matches.map((file) => file.relativePath)).toEqual([
      "Main/main.tex",
      "Images/main-diagram.png",
    ]);
  });
});

describe("isSelectionRangeContextLabel", () => {
  it("matches selection-range labels regardless of folder", () => {
    expect(isSelectionRangeContextLabel("PDF · p. 2")).toBe(true);
    expect(isSelectionRangeContextLabel("@main.tex:1:2-3:4")).toBe(true);
    expect(
      isSelectionRangeContextLabel("@attachments/checklist.tex:15:216-17:158"),
    ).toBe(true);
  });

  it("preserves whole-file labels, including attachments", () => {
    expect(isSelectionRangeContextLabel("@main.tex")).toBe(false);
    expect(isSelectionRangeContextLabel("@attachments/checklist.tex")).toBe(
      false,
    );
  });
});

describe("selection context targets", () => {
  it("parses selection context labels with nested file paths", () => {
    expect(parseSelectionContextLabel("@sections/intro.tex:12:3-14:8")).toEqual(
      {
        filePath: "sections/intro.tex",
        startLine: 12,
        startCol: 3,
        endLine: 14,
        endCol: 8,
      },
    );
  });

  it("resolves a selection context label to document offsets", () => {
    const files = [
      makeFile("main.tex", "tex"),
      {
        ...makeFile("sections/intro.tex", "tex"),
        content: "First line\nSelected words\nFinal line",
      },
    ];

    const target = resolveSelectionContextTarget(
      {
        label: "@sections/intro.tex:2:1-2:15",
        filePath: "sections/intro.tex",
      },
      files,
    );

    expect(target).toEqual({
      fileId: "sections/intro.tex",
      filePath: "sections/intro.tex",
      start: 11,
      end: 25,
    });
  });

  it("returns null for labels that do not point inside the file", () => {
    expect(
      resolveSelectionContextTarget(
        {
          label: "@main.tex:4:1-4:5",
          filePath: "main.tex",
        },
        [{ ...makeFile("main.tex", "tex"), content: "one\ntwo" }],
      ),
    ).toBeNull();
  });
});

it("recognizes PDF fallback badges and parses mapped PDF source ranges", () => {
  expect(isSelectionRangeContextLabel("PDF p.2 · “and like this…”")).toBe(true);
  expect(isSelectionRangeContextLabel("PDF p.2 · @main.tex:42:1-45:12")).toBe(
    true,
  );
  expect(parseSelectionContextLabel("PDF p.2 · @main.tex:42:1-45:12")).toEqual({
    filePath: "main.tex",
    startLine: 42,
    startCol: 1,
    endLine: 45,
    endCol: 12,
  });
});

it("does not navigate a proposed selection after its sandbox content changes", () => {
  const previousSession = useDocumentStore.getState().agentWorkspaceSessionId;
  useDocumentStore.setState({ agentWorkspaceSessionId: "selection-draft" });
  try {
    const context = {
      label: "@main.tex:1:1-1:6",
      filePath: "main.tex",
      selectedText: "First",
      proposedDraft: captureProposedDraft("selection-draft", "First paragraph"),
    };
    const file = { ...makeFile("main.tex", "tex"), content: "First paragraph" };
    expect(resolveSelectionContextTarget(context, [file])).not.toBeNull();
    expect(
      resolveSelectionContextTarget(context, [
        { ...file, content: "Other paragraph" },
      ]),
    ).toBeNull();
    useDocumentStore.setState({ agentWorkspaceSessionId: "another-draft" });
    expect(resolveSelectionContextTarget(context, [file])).toBeNull();
    expect(context.selectedText).toBe("First");
  } finally {
    useDocumentStore.setState({ agentWorkspaceSessionId: previousSession });
  }
});

it("keeps saved references interactive and removable and asks before sending an unavailable snapshot", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const codex = useCodexSetupStore.getState();
  useCodexSetupStore.setState({
    status: "ready",
    checkStatus: async () => {},
    modelsStatus: "ready",
    models: [
      {
        model: "local",
        display_name: "Local",
        description: "",
        supported_reasoning_efforts: [],
        default_reasoning_effort: "medium",
        is_default: true,
      },
    ],
  });
  const original = useAgentChatStore.getState();
  const doc = useDocumentStore.getState();
  const zotero = useZoteroStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    useCodexSetupStore.setState(codex, true);
    useAgentChatStore.setState(original, true);
    useDocumentStore.setState(doc, true);
    useZoteroStore.setState(zotero, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const saved = createZoteroContextBadge({
    libraryId: "user",
    itemKey: "ABC",
    citekey: "ref",
    title: "Saved paper",
    bibtex: "@book{ref}",
  });
  expect(
    resolveSelectionContextTarget({ ...saved, label: "@main.tex:1:1-1:3" }, [
      { id: "main.tex", relativePath: "main.tex", content: "abc" },
    ]),
  ).toBeNull();
  const sendPrompt = vi.fn(async () => {});
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  useDocumentStore.setState({ projectRoot: "/proj", projectRole: "author" });
  useAgentChatStore.setState({
    selectedProvider: "codex",
    selectedCodexModel: "local",
    chatProjectRoot: "/proj",
    pendingAttachments: [saved],
    sendPrompt,
  });
  const enable = (extensionEnabled: boolean) =>
    useZoteroStore.setState({ status: { extensionEnabled } as ZoteroStatus });
  enable(true);
  await act(async () => root.render(<ChatComposer isOpen />));

  const chip = () => host.querySelector<HTMLElement>("[data-zotero-chip]")!;
  expect(chip().getAttribute("aria-label")).toBe(
    "Open Zotero reference Saved paper",
  );
  const send = () =>
    act(async () => {
      host.querySelector("textarea")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await send();
  expect(confirm).not.toHaveBeenCalled();
  expect(sendPrompt).toHaveBeenCalledOnce();
  sendPrompt.mockClear();
  await act(async () => enable(false));
  expect(chip().dataset.unavailable).toBe("true");
  await send();
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining("saved snapshot"),
  );
  expect(sendPrompt).not.toHaveBeenCalled();
  await act(async () => {
    enable(true);
    useDocumentStore.setState({ projectRole: "reviewer" });
  });
  expect(chip().dataset.unavailable).toBe("true");
  await act(async () => chip().click());
  expect(openExternal).toHaveBeenCalledWith(
    "zotero://select/library/items/ABC",
  );
  confirm.mockReturnValue(true);
  await send();
  expect(sendPrompt).toHaveBeenCalledWith(
    "",
    [saved],
    false,
    expect.any(Function),
  );
  await act(async () =>
    chip()
      .querySelector<HTMLButtonElement>('[aria-label="Remove context"]')!
      .click(),
  );
  expect(useAgentChatStore.getState().tabs[0].draft.pinnedContexts).toEqual([]);
});

it("clears Author live text selection and focused comment on accepted send without clobbering newer selections", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const codex = useCodexSetupStore.getState();
  useCodexSetupStore.setState({
    status: "ready",
    checkStatus: async () => {},
    modelsStatus: "ready",
    models: [
      {
        model: "local",
        display_name: "Local",
        description: "",
        supported_reasoning_efforts: [],
        default_reasoning_effort: "medium",
        is_default: true,
      },
    ],
  });
  const original = useAgentChatStore.getState();
  const doc = useDocumentStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const selectionOwnerEvents: unknown[] = [];
  const onSelectionOwner = (event: Event) => {
    selectionOwnerEvents.push((event as CustomEvent).detail);
  };
  window.addEventListener(SELECTION_OWNER_EVENT, onSelectionOwner);
  onTestFinished(() => {
    window.removeEventListener(SELECTION_OWNER_EVENT, onSelectionOwner);
    act(() => root.unmount());
    host.remove();
    useCodexSetupStore.setState(codex, true);
    useAgentChatStore.setState(original, true);
    useDocumentStore.setState(doc, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  let acceptNext = true;
  let deferredAccept: (() => void) | null = null;
  const sendPrompt = vi.fn(
    async (
      _prompt: string,
      _context?: unknown,
      _retry?: boolean,
      onAccepted?: () => void,
    ) => {
      if (acceptNext) onAccepted?.();
      else deferredAccept = onAccepted ?? null;
    },
  );
  const file = {
    ...makeFile("main.tex", "tex"),
    content: "Alpha paragraph\nBeta paragraph",
  };
  const projectComment = {
    id: "c-1",
    number: 1,
    from: 0,
    to: 5,
    line: 1,
    text: "Tighten this phrase",
  };
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "read_project_comments_anchored") {
      return {
        files: { "main.tex": [projectComment] },
        sources: {},
        documents: {},
        counters: [1, 0],
      };
    }
    return undefined;
  });
  useDocumentStore.setState({
    projectRoot: "/proj-send-clear",
    projectRole: "author",
    files: [file],
    activeFileId: file.id,
    openFileIds: [file.id],
    selectionRange: { start: 0, end: 5 },
    commentSelectionContext: null,
    markdownSelectionContext: null,
    pdfSelectionContext: null,
    pdfSelectionAnchor: null,
  });
  useAgentChatStore.setState({
    selectedProvider: "codex",
    selectedCodexModel: "local",
    chatProjectRoot: "/proj-send-clear",
    pendingAttachments: [],
    sendPrompt,
  });
  await act(async () => root.render(<ChatComposer isOpen />));

  const textarea = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
  const typeAndSend = async (text: string) => {
    await act(async () => {
      const el = textarea();
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      textarea().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  };

  const presentChips = (selector: string) =>
    host.querySelectorAll(`[data-context-presence="present"] ${selector}`);

  // 1. Live editor text selection clears on accepted send and stays gone after file updates.
  expect(presentChips('[data-selection-chip="true"]')).toHaveLength(1);
  const chip = presentChips('[data-selection-chip="true"]')[0] as HTMLElement;
  act(() => chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(useDocumentStore.getState().selectionPreviewRange).toEqual({
    fileId: file.id,
    start: 0,
    end: 5,
  });
  act(() => chip.click());
  expect(useDocumentStore.getState().selectionPreviewRange).toBeNull();
  expect(useDocumentStore.getState().jumpToSelectionRange).toEqual({
    start: 0,
    end: 5,
  });
  await typeAndSend("Rewrite alpha");
  expect(sendPrompt).toHaveBeenCalledOnce();
  expect(useDocumentStore.getState().selectionRange).toBeNull();
  expect(selectionOwnerEvents).toEqual(["none"]);
  expect(presentChips('[data-selection-chip="true"]')).toHaveLength(0);
  expect(useAgentChatStore.getState().tabs[0].draft.pinnedContexts).toEqual([]);
  await act(async () => {
    useDocumentStore.setState({
      files: [{ ...file, content: "Alpha revised\nBeta paragraph" }],
    });
  });
  expect(presentChips('[data-selection-chip="true"]')).toHaveLength(0);

  // 2. Live focused comment clears commentSelectionContext on send without dispatching SELECTION_OWNER_EVENT.
  selectionOwnerEvents.length = 0;
  const commentBadge = commentChatContext("main.tex", projectComment);
  await act(async () => {
    useDocumentStore.getState().setCommentSelectionContext(commentBadge);
  });
  expect(presentChips('[data-comment-chip="true"]')).toHaveLength(1);
  await typeAndSend("Address this comment");
  expect(useDocumentStore.getState().commentSelectionContext).toBeNull();
  expect(selectionOwnerEvents).toEqual([]);
  expect(presentChips('[data-comment-chip="true"]')).toHaveLength(0);
  expect(useAgentChatStore.getState().tabs[0].draft.pinnedContexts).toEqual([]);

  // 3. Unaccepted send preserves live selection, and a newer selection made before async accept is not clobbered.
  acceptNext = false;
  await act(async () => {
    useDocumentStore.getState().setSelectionRange({ start: 0, end: 5 });
  });
  expect(presentChips('[data-selection-chip="true"]')).toHaveLength(1);
  await typeAndSend("First request");
  expect(useDocumentStore.getState().selectionRange).toEqual({
    start: 0,
    end: 5,
  });
  await act(async () => {
    useDocumentStore.getState().setSelectionRange({ start: 14, end: 18 });
  });
  await act(async () => {
    deferredAccept?.();
  });
  expect(useDocumentStore.getState().selectionRange).toEqual({
    start: 14,
    end: 18,
  });
});

it("predefined prompts send all attached badges, clear badges and live selection, preserve typed input, and honor send guards", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const codex = useCodexSetupStore.getState();
  useCodexSetupStore.setState({
    status: "ready",
    checkStatus: async () => {},
    modelsStatus: "ready",
    models: [
      {
        model: "local",
        display_name: "Local",
        description: "",
        supported_reasoning_efforts: [],
        default_reasoning_effort: "medium",
        is_default: true,
      },
    ],
  });
  const original = useAgentChatStore.getState();
  const doc = useDocumentStore.getState();
  const zotero = useZoteroStore.getState();
  const settings = useSettingsStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const selectionOwnerEvents: unknown[] = [];
  const onSelectionOwner = (event: Event) => {
    selectionOwnerEvents.push((event as CustomEvent).detail);
  };
  window.addEventListener(SELECTION_OWNER_EVENT, onSelectionOwner);
  onTestFinished(() => {
    window.removeEventListener(SELECTION_OWNER_EVENT, onSelectionOwner);
    act(() => root.unmount());
    host.remove();
    useCodexSetupStore.setState(codex, true);
    useAgentChatStore.setState(original, true);
    useDocumentStore.setState(doc, true);
    useZoteroStore.setState(zotero, true);
    useSettingsStore.setState(settings, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const sendPrompt = vi.fn(
    async (
      _prompt: string,
      _context?: unknown,
      _retry?: boolean,
      onAccepted?: () => void,
    ) => {
      onAccepted?.();
    },
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const file = {
    ...makeFile("main.tex", "tex"),
    content: "Alpha paragraph\nBeta paragraph",
  };
  const noteFile = {
    label: "@notes.tex",
    filePath: "notes.tex",
    selectedText: "Extra notes",
    selectionKey: "file:notes.tex",
  };
  const savedZotero = createZoteroContextBadge({
    libraryId: "user",
    itemKey: "ABC",
    citekey: "ref",
    title: "Saved paper",
    bibtex: "@book{ref}",
  });
  const projectComment = {
    id: "c-2",
    number: 1,
    from: 0,
    to: 5,
    line: 1,
    text: "Check wording",
  };
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "read_project_comments_anchored") {
      return {
        files: { "main.tex": [projectComment] },
        sources: {},
        documents: {},
        counters: [1, 0],
      };
    }
    return undefined;
  });

  useZoteroStore.setState({
    status: { extensionEnabled: true } as ZoteroStatus,
  });
  useDocumentStore.setState({
    projectRoot: "/proj-prompt-library",
    projectRole: "author",
    files: [file],
    activeFileId: file.id,
    openFileIds: [file.id],
    selectionRange: { start: 0, end: 5 },
    commentSelectionContext: null,
    markdownSelectionContext: null,
    pdfSelectionContext: null,
    pdfSelectionAnchor: null,
  });
  useAgentChatStore.setState({
    selectedProvider: "codex",
    selectedCodexModel: "local",
    chatProjectRoot: "/proj-prompt-library",
    pendingAttachments: [noteFile, savedZotero],
    sendPrompt,
  });
  const tabId = useAgentChatStore.getState().activeTabId;
  useAgentChatStore.getState().saveDraft(tabId, {
    input: "Keep my typed draft",
    pinnedContexts: [],
  });

  await act(async () => root.render(<ChatComposer isOpen />));

  const improveButton = () =>
    host.querySelector<HTMLButtonElement>(
      'button[aria-label="Improve writing"]',
    )!;
  const textarea = () => host.querySelector<HTMLTextAreaElement>("textarea")!;

  expect(textarea().value).toBe("Keep my typed draft");
  expect(improveButton().disabled).toBe(false);

  // Unavailable extension snapshot asks for confirmation before sending.
  await act(async () => {
    useZoteroStore.setState({
      status: { extensionEnabled: false } as ZoteroStatus,
    });
  });
  await act(async () => improveButton().click());
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining("saved snapshot"),
  );
  expect(sendPrompt).not.toHaveBeenCalled();
  expect(useDocumentStore.getState().selectionRange).toEqual({
    start: 0,
    end: 5,
  });

  // Confirming sends ALL composer badges (file + zotero + live selection + overlapping comment),
  // clears badges & live selection, and preserves unfinished typed draft text.
  confirm.mockReturnValue(true);
  await act(async () => improveButton().click());
  expect(sendPrompt).toHaveBeenCalledOnce();
  const sentContexts = sendPrompt.mock.calls[0]?.[1] as Array<{
    label: string;
    selectionKey?: string;
    selectionPinned?: boolean;
  }>;
  expect(sentContexts).toHaveLength(4);
  expect(sentContexts.map((item) => item.label)).toEqual([
    "@notes.tex",
    "Zotero · ref",
    "@main.tex:1:1-1:6",
    "H-1 · main.tex",
  ]);
  expect(sentContexts[2].selectionPinned).toBe(true);
  expect(useDocumentStore.getState().selectionRange).toBeNull();
  expect(selectionOwnerEvents).toEqual(["none"]);
  expect(useAgentChatStore.getState().tabs[0].draft).toEqual({
    input: "Keep my typed draft",
    pinnedContexts: [],
  });
  expect(textarea().value).toBe("Keep my typed draft");

  // With no badges, the button resolves the latest whole file at click time.
  act(() =>
    useDocumentStore.setState({ files: [{ ...file, content: "Revised" }] }),
  );
  await act(async () => improveButton().click());
  expect(sendPrompt.mock.calls[1]?.[1]).toMatchObject([
    { filePath: file.id, selectedText: "Revised" },
  ]);

  // Disabled provider blocks predefined prompts just like manual Send,
  // and while streaming leaves Stop clickable while marking Send blocked.
  await act(async () => {
    useSettingsStore.setState({
      enabledProviders: {
        ...settings.enabledProviders,
        claude: false,
        codex: false,
        pi: false,
        antigravity: false,
      },
    });
  });
  expect(improveButton().disabled).toBe(true);
  sendPrompt.mockClear();
  await act(async () => improveButton().click());
  expect(sendPrompt).not.toHaveBeenCalled();

  const submitButton = () =>
    host.querySelector<HTMLButtonElement>("[data-composer-submit]")!;
  await act(async () => {
    useAgentChatStore.setState({ isStreaming: true });
  });
  expect(submitButton().getAttribute("aria-disabled")).toBe("true");
  expect(submitButton().disabled).toBe(false);
  await act(async () => {
    useAgentChatStore.getState().saveDraft(tabId, {
      input: "",
      pinnedContexts: [],
    });
  });
  expect(submitButton().getAttribute("aria-disabled")).toBe("false");
  expect(submitButton().disabled).toBe(false);
  await act(async () => {
    useAgentChatStore.setState({ isStreaming: false });
  });

  // Reviewer prompt library clears live Reviewer selection & badges while preserving typed text,
  // and prompt-only mode does not wipe unsent draft badges.
  await act(async () => {
    useSettingsStore.setState({ enabledProviders: settings.enabledProviders });
  });
  const onRemoveLiveContext = vi.fn();
  const liveStageBadge = {
    label: "@Summary:1:1-1:6",
    filePath: "summary.md",
    selectedText: "Alpha",
  };
  const reviewerLib = reviewerComposerContext(
    "summary",
    DEFAULT_REVIEWER_PROMPTS,
    {
      liveContexts: [liveStageBadge],
      onRemoveLiveContext,
      onActivateContext: () => {},
      onPreviewContext: () => {},
    },
    true,
  );
  useAgentChatStore.getState().saveDraft(tabId, {
    input: "Reviewer draft stays",
    pinnedContexts: [liveStageBadge, noteFile],
  });
  await act(async () =>
    root.render(<PromptSuggestions compact promptLibrary={reviewerLib} />),
  );
  const checkDraft = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Check my draft"]',
  )!;
  await act(async () => checkDraft.click());
  expect(sendPrompt).toHaveBeenCalledOnce();
  expect(sendPrompt.mock.calls[0]?.[1]).toEqual([liveStageBadge, noteFile]);
  expect(onRemoveLiveContext).toHaveBeenCalledWith(liveStageBadge);
  expect(useAgentChatStore.getState().tabs[0].draft).toEqual({
    input: "Reviewer draft stays",
    pinnedContexts: [],
  });

  // Nano / prompt-only mode passes [] to resolvePrompt and leaves unsent draft badges untouched.
  sendPrompt.mockClear();
  onRemoveLiveContext.mockClear();
  useAgentChatStore.getState().saveDraft(tabId, {
    input: "Keep unsent badge",
    pinnedContexts: [noteFile],
  });
  await act(async () =>
    root.render(
      <PromptSuggestions
        compact
        promptLibrary={{
          ...reviewerLib,
          resolvePrompt: (prompt) => reviewerLib.resolvePrompt(prompt, []),
        }}
      />,
    ),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Check my draft"]')!
      .click(),
  );
  expect(sendPrompt).toHaveBeenCalledOnce();
  expect(sendPrompt.mock.calls[0]?.[1]).toBeUndefined();
  expect(onRemoveLiveContext).not.toHaveBeenCalled();
  expect(useAgentChatStore.getState().tabs[0].draft).toEqual({
    input: "Keep unsent badge",
    pinnedContexts: [noteFile],
  });
});

it("removes only sent badges added before deferred acceptance and preserves an open @mention picker", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const codex = useCodexSetupStore.getState();
  useCodexSetupStore.setState({
    status: "ready",
    checkStatus: async () => {},
    modelsStatus: "ready",
    models: [
      {
        model: "local",
        display_name: "Local",
        description: "",
        supported_reasoning_efforts: [],
        default_reasoning_effort: "medium",
        is_default: true,
      },
    ],
  });
  const original = useAgentChatStore.getState();
  const doc = useDocumentStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const originalAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = () =>
    ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  onTestFinished(async () => {
    act(() => root.unmount());
    await Promise.resolve();
    HTMLElement.prototype.animate = originalAnimate;
    host.remove();
    useCodexSetupStore.setState(codex, true);
    useAgentChatStore.setState(original, true);
    useDocumentStore.setState(doc, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  let deferredAccept: (() => void) | null = null;
  const sendPrompt = vi.fn(
    async (
      _prompt: string,
      _context?: unknown,
      _retry?: boolean,
      onAccepted?: () => void,
    ) => {
      deferredAccept = onAccepted ?? null;
    },
  );
  const mainFile = {
    ...makeFile("main.tex", "tex"),
    content: "Alpha paragraph",
  };
  const notesFile = {
    ...makeFile("notes.tex", "tex"),
    content: "Notes body",
  };
  const firstBadge = {
    label: "@main.tex",
    filePath: "main.tex",
    selectedText: "Alpha paragraph",
    selectionKey: "file:main.tex",
  };
  const addedLaterBadge = {
    label: "@notes.tex",
    filePath: "notes.tex",
    selectedText: "Notes body",
    selectionKey: "file:notes.tex",
  };
  vi.mocked(invoke).mockResolvedValue(undefined);
  useDocumentStore.setState({
    projectRoot: "/proj-deferred-badges",
    projectRole: "author",
    files: [mainFile, notesFile],
    activeFileId: mainFile.id,
    openFileIds: [mainFile.id],
    selectionRange: null,
    commentSelectionContext: null,
    markdownSelectionContext: null,
    pdfSelectionContext: null,
    pdfSelectionAnchor: null,
  });
  useAgentChatStore.setState({
    selectedProvider: "codex",
    selectedCodexModel: "local",
    chatProjectRoot: "/proj-deferred-badges",
    pendingAttachments: [firstBadge],
    sendPrompt,
  });
  const rendered = vi.fn();
  await act(async () =>
    root.render(
      <Profiler id="composer" onRender={rendered}>
        <ChatComposer isOpen />
      </Profiler>,
    ),
  );
  rendered.mockClear();
  const comparePins = vi.spyOn(chatContext, "pinnedContextsEqual");
  act(() =>
    useDocumentStore.setState({
      files: [
        { ...mainFile, content: "Edited main", isDirty: true },
        notesFile,
      ],
    }),
  );
  expect(rendered).not.toHaveBeenCalled();
  expect(comparePins).not.toHaveBeenCalled();
  comparePins.mockRestore();

  // Open an @mention picker while the initial badge is attached, then trigger a predefined prompt.
  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    setter.call(textarea, "Check @not");
    textarea.selectionStart = textarea.selectionEnd = "Check @not".length;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(
    document.body.querySelector('[data-ui-surface="popover"]'),
  ).not.toBeNull();

  expect(
    document.body.querySelector('[data-ui-surface="popover"]')?.textContent,
  ).toContain("notes.tex");
  act(() =>
    useDocumentStore.setState({
      files: [mainFile, makeFile("notebook.tex", "tex")],
    }),
  );
  expect(
    document.body.querySelector('[data-ui-surface="popover"]')?.textContent,
  ).toContain("notebook.tex");
  act(() => useDocumentStore.setState({ files: [mainFile, notesFile] }));

  const improve = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Improve writing"]',
  )!;
  await act(async () => improve.click());
  expect(sendPrompt).toHaveBeenCalledOnce();

  // Attach another badge while acceptance is pending; accepting removes only the sent badge
  // and keeps both the new badge and the open @mention picker.
  await act(async () => {
    useAgentChatStore.setState({ pendingAttachments: [addedLaterBadge] });
  });
  await act(async () => {
    deferredAccept?.();
  });
  expect(useAgentChatStore.getState().tabs[0].draft).toEqual({
    input: "Check @not",
    pinnedContexts: [addedLaterBadge],
  });
  expect(
    document.body.querySelector('[data-ui-surface="popover"]'),
  ).not.toBeNull();

  // A body-only edit leaves the picker mounted, but choosing the row must
  // snapshot the new contents and track the version of the proposed file.
  act(() => useDocumentStore.setState({ agentWorkspaceSessionId: "draft" }));
  rendered.mockClear();
  const revised = { ...notesFile, content: "Updated after opening" };
  act(() => useDocumentStore.setState({ files: [mainFile, revised] }));
  expect(rendered).not.toHaveBeenCalled();
  const row = document.body.querySelector(
    '[data-ui-surface="popover"] button',
  )!;
  act(() => row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  expect(
    useAgentChatStore.getState().tabs[0].draft.pinnedContexts[1],
  ).toMatchObject({
    selectedText: revised.content,
    proposedDraft: captureProposedDraft("draft", revised.content),
  });
  expect(host.textContent).not.toContain("Earlier draft");
  act(() => useDocumentStore.setState({ files: [mainFile, notesFile] }));
  expect(host.textContent).toContain("Earlier draft");

  // Background autosave clearing isDirty must not reset keyboard @mention highlight.
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }
  const dirtyMain = { ...mainFile, content: "Main edited", isDirty: true };
  const freshNotes = {
    ...notesFile,
    content: "Notes live body",
    isDirty: false,
  };
  act(() => {
    useDocumentStore.setState({
      agentWorkspaceSessionId: null,
      files: [dirtyMain, freshNotes],
    });
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    setter.call(textarea, "@");
    textarea.selectionStart = textarea.selectionEnd = 1;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  act(() =>
    useDocumentStore.setState({
      files: [{ ...dirtyMain, isDirty: false }, freshNotes],
    }),
  );
  act(() => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  const pinned = useAgentChatStore.getState().tabs[0].draft.pinnedContexts;
  expect(pinned[pinned.length - 1]).toMatchObject({
    filePath: "notes.tex",
    selectedText: "Notes live body",
  });
});
