export type WorkspaceViewMode = "split" | "editor" | "pdf";
export type WorkspaceContentMode = "editor" | "pdf";
export type ModeTransitionPhase =
  | "idle"
  | "assist_to_direct"
  | "direct_to_assist";

export function shouldShowEditorForProposedChange({
  isWorkspaceChat,
  isRenderableLatex,
  activeFileId,
  workspaceChatRightPanelMode,
  hasActiveFileProposedChange,
  modeTransitionPhase,
}: {
  isWorkspaceChat: boolean;
  isRenderableLatex: boolean;
  activeFileId: string | null;
  workspaceChatRightPanelMode: WorkspaceContentMode;
  hasActiveFileProposedChange: boolean;
  modeTransitionPhase: ModeTransitionPhase;
}) {
  return (
    isWorkspaceChat &&
    modeTransitionPhase === "idle" &&
    isRenderableLatex &&
    !!activeFileId &&
    workspaceChatRightPanelMode === "pdf" &&
    hasActiveFileProposedChange
  );
}

export function resolveWorkspacePanes<Pane>({
  content,
  split,
  chat,
}: {
  content: Pane;
  split?: readonly [Pane, Pane];
  chat?: { pane: Pane; side: "left" | "right" };
}): Pane[] {
  if (chat) {
    return chat.side === "left" ? [chat.pane, content] : [content, chat.pane];
  }
  return split ? [...split] : [content];
}

export function resolveFileWorkspacePanes({
  view,
  editorSide,
  singlePane,
}: {
  view: WorkspaceViewMode;
  editorSide: "left" | "right";
  singlePane?: WorkspaceContentMode;
}): WorkspaceContentMode[] {
  if (singlePane) return [singlePane];
  if (view === "split")
    return editorSide === "left" ? ["editor", "pdf"] : ["pdf", "editor"];
  return [view];
}

/** The caller supplies physical column order and its saved split ratio. */
export function layoutWorkspaceColumns(
  visible: readonly boolean[],
  splitLeft: number,
  minimum: number,
) {
  const left = Math.max(minimum, Math.min(100 - minimum, splitLeft));
  const widths =
    visible.filter(Boolean).length === 1 ? [100] : [left, 100 - left];
  let index = 0;
  return visible.map((show) => (show ? widths[index++] : 0));
}
