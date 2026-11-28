import { create, useStore, type StoreApi } from "zustand";
import type { DocumentState } from "@/stores/document-store";
import type { PdfSource } from "./mupdf/pdf-source";
import type { WorkspaceMode } from "./ui-theme";

export type PanelWindowKind = "editor" | "preview" | "chat";
export type ReviewerPanelKind = "reviewer-paper" | "reviewer-review";

export interface ReviewerPanelSnapshot {
  flush: () => Promise<void>;
  commentDrafts: Pick<
    typeof import("@/components/workspace/editor/comment-draft-history"),
    "getCommentDraft" | "setCommentDraft"
  >;
  paper: {
    source: PdfSource;
    filePath: string;
    annotations: import("@/components/workspace/preview/pdf-preview").PdfAnnotationAdapter;
  } | null;
  workflow: import("@/hooks/use-reviewer-workflow").ReviewerWorkflowController;
  evidence: import("@/components/reviewer-annotations").ReviewEvidence[];
  showEvidence: (
    item: import("@/components/reviewer-annotations").ReviewEvidence,
  ) => void;
}

export interface PanelWindowSession {
  kind: PanelWindowKind | ReviewerPanelKind;
  reviewer?: Pick<
    StoreApi<ReviewerPanelSnapshot | null>,
    "getState" | "subscribe"
  >;
  mode: WorkspaceMode;
  fileId: string;
  chatId?: string;
  initialScroll?: {
    editor?: import("@/components/workspace/reading-position").EditorScrollPosition;
    pdf?: import("@/components/workspace/preview/pdf-reading-anchor").PdfReadingAnchor;
    markdown?: number;
    chat?: import("@/components/agent-chat/chat-messages").ChatReadingPosition;
    pixels?: { top: number; left: number };
  };
  projectRoot: string;
  document: StoreApi<DocumentState>;
  stores: Record<string, unknown>;
  pdf: (rootFileId: string) => PdfSource | undefined;
  compilation: (
    projectDir: string,
    source: PdfSource | null,
  ) => import("./latex-compiler").PublishedCompilation | undefined;
  compile: (
    options: import("./workspace-compile").CompileOptions,
  ) => Promise<void>;
  stopCompilation: () => Promise<void>;
  flush?: () => Promise<void>;
  close?: () => Promise<void>;
  window: Window | null;
  browserHarness?: import("./desktop/bridge").BrowserHarness;
}

/** Keep an open chat view alive even when it is not selected in the owner. */
export function isChatPanelOpen(chatId: string): boolean {
  if (typeof window === "undefined") return false;
  return [...(window.__catalexPanelSessions?.values() ?? [])].some(
    (session) =>
      session.kind === "chat" &&
      session.chatId === chatId &&
      !!session.window &&
      !session.window.closed,
  );
}

declare global {
  interface Window {
    __catalexPanelSessions?: Map<string, PanelWindowSession>;
  }
}

const panelSessionsChanged = "catalex:panel-sessions-changed";

function panelOwner(): Window {
  return getPanelWindowSession() ? window.opener : window;
}

export function notifyPanelSessionsChanged() {
  window.dispatchEvent(new Event(panelSessionsChanged));
}

export function subscribePanelSessions(listener: () => void) {
  const owner = panelOwner();
  owner.addEventListener(panelSessionsChanged, listener);
  return () => owner.removeEventListener(panelSessionsChanged, listener);
}

/** A stable snapshot for selection menus in both the workspace and its pop-outs. */
export function openChatPanelSnapshot(): string {
  return [...(panelOwner().__catalexPanelSessions?.values() ?? [])]
    .filter(
      (session) =>
        session.kind === "chat" && session.window && !session.window.closed,
    )
    .map((session) => session.chatId)
    .join("\n");
}

/** Only same-origin child windows explicitly opened by the workspace can attach. */
export function getPanelWindowSession(): PanelWindowSession | undefined {
  if (typeof window === "undefined") return;
  const token = new URLSearchParams(window.location.search).get("panel-window");
  if (!token || !window.opener) return;
  try {
    if (window.opener.location.origin !== window.location.origin) return;
    return window.opener.__catalexPanelSessions?.get(token);
  } catch {
    return;
  }
}

/** File pop-outs keep automatic selection context local to their document view. */
export function isReferencePanelWindow(): boolean {
  const kind = getPanelWindowSession()?.kind;
  return kind === "editor" || kind === "preview";
}

/** Actions run in the owner, so there is one agent/session/persistence runtime. */
export function createPanelStore(name: string): typeof create {
  const parent = getPanelWindowSession()?.stores[name] as
    | StoreApi<unknown>
    | undefined;
  if (!parent) return create;
  const subscriptions = new Set<() => void>();
  const api = {
    ...parent,
    subscribe: (listener: (state: unknown, previous: unknown) => void) => {
      const stop = parent.subscribe(listener);
      subscriptions.add(stop);
      return () => {
        subscriptions.delete(stop);
        stop();
      };
    },
  };
  window.addEventListener(
    "unload",
    () => {
      for (const stop of subscriptions) stop();
      subscriptions.clear();
    },
    { once: true },
  );
  const shared = Object.assign(
    (selector?: (state: unknown) => unknown) =>
      useStore(api, selector ?? ((state) => state)),
    api,
  );
  // Support both Zustand create(initializer) and create<State>()(initializer).
  // The child never invokes the initializer or starts a second persist runtime.
  const initialize = (initializer?: unknown): unknown =>
    initializer ? shared : initialize;
  return initialize as typeof create;
}

export async function flushPanelWindows() {
  for (const session of window.__catalexPanelSessions?.values() ?? [])
    if (session.window && !session.window.closed) await session.flush?.();
}
