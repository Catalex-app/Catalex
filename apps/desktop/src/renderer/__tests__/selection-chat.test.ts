import { Text, ChangeSet } from "@codemirror/state";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as projectFiles from "@/lib/project-files";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import {
  createEditorSelectionSnapshot,
  editorSelectionContext,
  pinFileToChat,
  pinSelectionToChat,
  selectionChatTargets,
} from "@/lib/selection-chat";
import type { PanelWindowSession } from "@/lib/panel-window-runtime";

const initialChat = useAgentChatStore.getState();
const initialDocument = useDocumentStore.getState();
const context = {
  label: "@main.tex:1:1-1:5",
  filePath: "main.tex",
  selectedText: "text",
};

beforeEach(() => {
  useDocumentStore.setState({ projectRoot: "/project" });
  useAgentChatStore.setState({
    chatProjectRoot: "/project",
    activeTabId: "main",
    tabs: ["main", "popout", "closed", "archived"].map((id) => ({
      ...initialChat.tabs[0],
      id,
      archived: id === "archived",
      draft: { input: `Draft ${id}`, pinnedContexts: [] },
    })),
  });
  window.__catalexPanelSessions = new Map([
    [
      "popout",
      {
        kind: "chat",
        chatId: "popout",
        window: { closed: false },
      } as PanelWindowSession,
    ],
  ]);
});
afterEach(() => {
  vi.restoreAllMocks();
  useAgentChatStore.setState(initialChat, true);
  useDocumentStore.setState(initialDocument, true);
  delete window.__catalexPanelSessions;
});

it("lists only eligible chats and gives the main chat one entry even with a pop-out", () => {
  expect(
    selectionChatTargets(
      [...useAgentChatStore.getState().tabs].reverse(),
      "main",
      "main\npopout\narchived",
    ).map(({ tab, location }) => [tab.id, location]),
  ).toEqual([
    ["main", "Main & Pop-out"],
    ["popout", "Pop-out"],
  ]);
});

it("pins an excerpt once while preserving the draft, attachments, other tabs, and active chat", () => {
  const store = useAgentChatStore.getState();
  const attachment = {
    label: "file",
    filePath: "image.png",
    selectedText: "",
    attachment: true,
  };
  store.saveDraft("popout", {
    input: "Keep typing",
    pinnedContexts: [attachment, context],
  });
  expect(pinSelectionToChat("popout", context, "/project")).toBe(true);
  expect(pinSelectionToChat("popout", context, "/project")).toBe(true);
  const after = useAgentChatStore.getState();
  expect(after.activeTabId).toBe("main");
  expect(after.tabs.find((tab) => tab.id === "popout")?.draft).toEqual({
    input: "Keep typing",
    pinnedContexts: [attachment, { ...context, selectionPinned: true }],
  });
  expect(after.tabs[0].draft).toEqual({
    input: "Draft main",
    pinnedContexts: [],
  });
});

it("rejects a closed, archived, or stale-project target without modifying drafts", () => {
  const before = useAgentChatStore.getState().tabs;
  expect(pinSelectionToChat("closed", context, "/project")).toBe(false);
  expect(pinSelectionToChat("archived", context, "/project")).toBe(false);
  window.__catalexPanelSessions!.get("popout")!.window = {
    closed: true,
  } as Window;
  expect(pinSelectionToChat("popout", context, "/project")).toBe(false);
  expect(pinSelectionToChat("main", context, "/previous-project")).toBe(false);
  useDocumentStore.setState({ projectRoot: "/different-project" });
  expect(pinSelectionToChat("main", context, "/different-project")).toBe(false);
  expect(useAgentChatStore.getState().tabs).toBe(before);
});

it("keeps same-named PDF documents separate and updates only the repeated excerpt", () => {
  const pdf = (documentPath: string) => ({
    label: "PDF p.1 · “Introduction”",
    filePath: documentPath,
    selectedText: "Introduction",
    pdf: { documentPath, kind: "compiled" as const, page: 1 },
    selectionKey: `pdf:${JSON.stringify(["compiled", documentPath, 1, 120, 150, "Introduction"])}`,
  });
  const a = pdf("papers/a/main.tex");
  const b = pdf("papers/b/main.tex");
  pinSelectionToChat("main", a, "/project");
  pinSelectionToChat("main", b, "/project");
  const mappedA = {
    ...a,
    label: "PDF p.1 · @shared/intro.tex:1:1-1:13",
    filePath: "shared/intro.tex",
    selectedText: "Introduction\n\n[Source: shared/intro.tex, line 1]",
  };
  pinSelectionToChat("main", mappedA, "/project");
  expect(useAgentChatStore.getState().tabs[0].draft.pinnedContexts).toEqual([
    { ...b, selectionPinned: true },
    { ...mappedA, selectionPinned: true },
  ]);
});

it("pins whole-file references to the chosen chat, including empty PDFs, and refreshes only that file", () => {
  expect(pinFileToChat("popout", "paper.pdf", "", "/project")).toBe(true);
  expect(pinFileToChat("popout", "notes.tex", "First draft", "/project")).toBe(
    true,
  );
  expect(
    pinFileToChat("popout", "notes.tex", "Unsaved revision", "/project"),
  ).toBe(true);
  const state = useAgentChatStore.getState();
  expect(state.activeTabId).toBe("main");
  expect(state.tabs[0].draft.pinnedContexts).toEqual([]);
  expect(state.tabs[1].draft).toEqual({
    input: "Draft popout",
    pinnedContexts: [
      {
        label: "@paper.pdf",
        filePath: "paper.pdf",
        selectedText: "",
        selectionKey: "file:paper.pdf",
        selectionPinned: true,
      },
      {
        label: "@notes.tex",
        filePath: "notes.tex",
        selectedText: "Unsaved revision",
        selectionKey: "file:notes.tex",
        selectionPinned: true,
      },
    ],
  });
  expect(
    pinSelectionToChat("main", { ...context, selectedText: "" }, "/project"),
  ).toBe(false);
});

it("refuses whole-file sends to stale projects or chats that are no longer available", () => {
  const before = useAgentChatStore.getState().tabs;
  expect(pinFileToChat("closed", "paper.pdf", "", "/project")).toBe(false);
  expect(pinFileToChat("archived", "paper.pdf", "", "/project")).toBe(false);
  expect(pinFileToChat("main", "paper.pdf", "", "/previous-project")).toBe(
    false,
  );
  window.__catalexPanelSessions!.get("popout")!.window = {
    closed: true,
  } as Window;
  expect(pinFileToChat("popout", "paper.pdf", "", "/project")).toBe(false);
  expect(useAgentChatStore.getState().tabs).toBe(before);
});

const file = {
  id: "main.tex",
  relativePath: "main.tex",
  name: "main.tex",
  absolutePath: "/project/main.tex",
  content: "text text",
  type: "tex" as const,
  isDirty: false,
};

it("reads the editor snapshot even during a store refresh and rejects other identities", () => {
  const snapshot = createEditorSelectionSnapshot(
    Text.of(["first", "passage"]),
    file.id,
    file.relativePath,
    6,
    13,
    "review",
  );
  const read = (id: string, session: string | null) =>
    editorSelectionContext(
      [file, { ...file, id: "other" }],
      id,
      snapshot,
      session,
    );
  expect(read(file.id, "review")).toMatchObject({
    filePath: file.id,
    label: "@main.tex:2:1-2:8",
    selectedText: "passage",
    proposedDraft: { sessionId: "review" },
  });
  expect(read("other", "review")).toBeNull();
  expect(read(file.id, null)).toBeNull();
  expect(read(file.id, "new")).toBeNull();
  const legacy = (start: number, end: number) =>
    editorSelectionContext([file], file.id, { start, end }, null);
  expect(legacy(0, 4)).toEqual(context);
  expect(legacy(4, 4)).toBeNull();
  expect(legacy(-1, 3)).toBeNull();
  expect(legacy(1, 20)).toBeNull();
});

function pinAcrossTabs() {
  const chat = useAgentChatStore.getState();
  const pin = { ...context, selectionPinned: true };
  for (const id of ["main", "closed"])
    chat.saveDraft(id, { input: id, pinnedContexts: [pin] });
  const tab = (id: string) =>
    useAgentChatStore.getState().tabs.find((item) => item.id === id)!;
  return { pin, tab };
}

it.each([
  "load",
  "delete",
])("handles saved pins across tabs on %s of an unloaded file", (action) => {
  useDocumentStore.setState({ files: [{ ...file, content: undefined }] });
  const { pin, tab } = pinAcrossTabs();
  useDocumentStore.setState({ files: action === "load" ? [file] : [] });
  for (const id of ["main", "closed"])
    expect(tab(id).draft.pinnedContexts).toEqual(
      action === "load" ? [pin] : [],
    );
});

it("maps repeated text once across tabs using the editor edit, leaving submitted snapshots alone", () => {
  useDocumentStore.setState({ files: [file], activeFileId: file.id });
  const { pin, tab } = pinAcrossTabs();
  expect(
    useAgentChatStore.getState().enqueuePrompt("main", "Review", [pin]),
  ).toBe(true);
  const original = tab("main");
  const edit = ChangeSet.of({ from: 0, insert: "text " }, file.content.length);
  useDocumentStore
    .getState()
    .setContent("text text text", file.content, edit.desc);
  for (const id of ["main", "closed"])
    expect(tab(id).draft.pinnedContexts).toEqual([
      { ...pin, label: "@main.tex:1:6-1:10" },
    ]);
  useDocumentStore.setState({ files: [] });
  for (const id of ["main", "closed"])
    expect(tab(id).draft.pinnedContexts).toEqual([]);
  expect(tab("main").queuedPrompts).toBe(original.queuedPrompts);
  expect(tab("main").queuedPrompts?.[0].context).toEqual([pin]);
  expect(tab("main").messages).toBe(original.messages);
});

it("clears the hover preview only when its file changes or disappears", () => {
  const preview = { fileId: file.id, start: 0, end: 4 };
  useDocumentStore.setState({ files: [file] });
  useDocumentStore.getState().setSelectionPreviewRange(preview);
  useDocumentStore.setState({ files: [{ ...file, isDirty: true }] });
  expect(useDocumentStore.getState().selectionPreviewRange).toBe(preview);
  useDocumentStore.setState({ files: [{ ...file, content: "new text" }] });
  expect(useDocumentStore.getState().selectionPreviewRange).toBeNull();
  useDocumentStore.getState().setSelectionPreviewRange(preview);
  useDocumentStore.setState({ files: [] });
  expect(useDocumentStore.getState().selectionPreviewRange).toBeNull();
});

it("moves source pins after partial acceptance while the draft remains visible", async () => {
  const draft = { ...file, content: "draft" };
  useDocumentStore.setState({
    files: [draft],
    agentWorkspaceRoot: "/draft",
    agentWorkspaceSessionId: "review",
    sourceViewSnapshot: {
      ...initialDocument,
      files: [file],
      activeFileId: file.id,
      openFileIds: [file.id],
      pdfBytesCache: new Map(),
      currentPdfRootId: null,
    },
  });
  const { pin, tab } = pinAcrossTabs();
  vi.spyOn(projectFiles, "scanProjectFolder").mockResolvedValue({
    files: [{ ...file, fileSize: 17 }],
    folders: [],
  });
  vi.spyOn(projectFiles, "readTexFileContent").mockResolvedValue(
    "heading\ntext text",
  );
  await useDocumentStore.getState().refreshSourceViewSnapshot([file.id]);
  expect(useDocumentStore.getState().files[0]).toBe(draft);
  for (const id of ["main", "closed"])
    expect(tab(id).draft.pinnedContexts).toEqual([
      { ...pin, label: "@main.tex:2:1-2:5" },
    ]);
});
