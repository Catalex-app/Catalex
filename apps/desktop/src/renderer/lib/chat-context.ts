import { Text, type ChangeDesc } from "@codemirror/state";
import type {
  EditorSelectionRange,
  ProjectFile,
} from "@/stores/document-store";
import {
  resolveChatContextProvider,
  isExtensionChatContext,
} from "./extensions/chat-context-providers";
export { zoteroItemSelectUrl } from "./extensions/chat-context-providers";
import type { PdfCommentAnchor } from "@/components/workspace/editor/inline-comments";
import type { PdfSource } from "./mupdf/pdf-source";
import type { PdfTextRange } from "./mupdf/types";

export interface PdfSelectionAnchor {
  fingerprint: string;
  ranges: PdfTextRange[];
  regions?: PdfCommentAnchor["regions"];
  source: PdfSource;
}

export interface ZoteroContextAttachment {
  libraryId: string;
  itemKey: string;
  citekey: string;
  title: string;
  authors?: string[];
  year?: string | null;
  venue?: string | null;
  abstractText?: string | null;
  bibtex: string;
}

export interface ChatContextBadge {
  label: string;
  filePath: string;
  selectedText: string;
  selectionPinned?: boolean;
  staleRange?: boolean;
  markdown?: boolean;
  selectionKey?: string;
  pdf?: {
    /** Project-relative TeX root or directly opened PDF path. */
    documentPath: string;
    kind: "compiled" | "file";
    page: number;
  };
  imageDataUrl?: string;
  attachment?: boolean;
  zotero?: ZoteroContextAttachment;
  proposedDraft?: { sessionId: string; contentVersion?: string };
  diagnostics?: Array<{
    line: number | null;
    severity: string;
    message: string;
  }>;
  comment?: {
    id: string;
    agent: boolean;
    text: string;
    label?: string;
    resolved?: boolean;
    line?: number;
    from?: number;
    to?: number;
  };
}

export function createZoteroContextBadge(
  input: ZoteroContextAttachment,
): ChatContextBadge {
  const libraryId = input.libraryId.trim() || "user";
  const itemKey = input.itemKey.trim();
  const citekey = input.citekey.trim() || itemKey;
  const title = input.title.trim();
  const authors = input.authors?.map((author) => author.trim()).filter(Boolean);
  const year = input.year?.trim() || null;
  const venue = input.venue?.trim() || null;
  const abstractText = input.abstractText?.trim() || null;
  const summaryParts = [
    title,
    authors?.length ? authors.join(", ") : null,
    year,
  ].filter(Boolean);
  return {
    label: `Zotero · ${citekey}`,
    filePath: `zotero://${libraryId}/${itemKey}`,
    selectedText: summaryParts.join(" — ") || citekey,
    selectionKey: `zotero:${libraryId}:${itemKey}`,
    attachment: true,
    zotero: {
      libraryId,
      itemKey,
      citekey,
      title,
      ...(authors?.length ? { authors } : {}),
      ...(year ? { year } : {}),
      ...(venue ? { venue } : {}),
      ...(abstractText ? { abstractText } : {}),
      bibtex: input.bibtex,
    },
  };
}

export function isSelectionRangeContextLabel(label: string): boolean {
  return (
    /^Markdown · @.+$/.test(label) ||
    /:\d+:\d+-\d+:\d+(?: · PDF p\.\d+)?$/.test(label) ||
    /^PDF (?:p\.\d+ · (?:@.+ · )?“.*”|· p\. \d+)$/.test(label)
  );
}

export function pdfSelectionLabel(
  page: number,
  documentPath: string,
  quote: string,
) {
  const text = quote.replace(/\s+/g, " ").trim();
  const characters = Array.from(text);
  const excerpt =
    characters.length > 32 ? `${characters.slice(0, 32).join("")}…` : text;
  return `PDF p.${page} · @${documentPath} · “${excerpt}”`;
}

export function pdfSelectionKey(
  pdf: NonNullable<ChatContextBadge["pdf"]>,
  x: number,
  y: number,
  text: string,
): string {
  // SVG coordinates can differ by floating-point noise across viewer scales.
  // A hundredth of a PDF point retains position without treating that as a new excerpt.
  return `pdf:${JSON.stringify([
    pdf.kind,
    pdf.documentPath,
    pdf.page,
    Number(x.toFixed(2)),
    Number(y.toFixed(2)),
    text,
  ])}`;
}

/** PDF excerpts and Zotero references never fall back to matching text across items. */
export function isSameSelectionContext(
  a: ChatContextBadge,
  b: ChatContextBadge,
): boolean {
  const provider = resolveChatContextProvider(a);
  if (provider)
    return (
      provider === resolveChatContextProvider(b) && provider.isSameContext(a, b)
    );
  if (isExtensionChatContext(b)) return false;
  if (a.pdf || b.pdf) {
    return Boolean(
      a.pdf &&
        b.pdf &&
        a.pdf.documentPath === b.pdf.documentPath &&
        a.pdf.kind === b.pdf.kind &&
        a.selectionKey &&
        a.selectionKey === b.selectionKey,
    );
  }
  return Boolean(
    (a.selectionKey && a.selectionKey === b.selectionKey) ||
      (a.filePath === b.filePath &&
        a.label === b.label &&
        a.selectedText === b.selectedText),
  );
}

export function mergePendingAttachments(
  existing: ChatContextBadge[],
  incoming: ChatContextBadge[],
): ChatContextBadge[] {
  if (incoming.length === 0) return existing;
  const next = [...existing];
  for (const attachment of incoming) {
    const duplicate = next.some((item) =>
      isExtensionChatContext(attachment) || isExtensionChatContext(item)
        ? isSameSelectionContext(item, attachment)
        : item.label === attachment.label,
    );
    if (!duplicate) next.push(attachment);
  }
  return next;
}

/** Single-context callers and saved paused requests remain supported. */
export type ChatPromptContext =
  | ChatContextBadge[]
  | (ChatContextBadge & { imageDataUrls?: string[] });

export function chatContextItems(
  context?: ChatPromptContext,
): Array<ChatContextBadge & { imageDataUrls?: string[] }> {
  return !context ? [] : Array.isArray(context) ? context : [context];
}

/** Stable identity for a captured text version; never used as an authorization hash. */
export function draftContentVersion(content: string): string {
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash = Math.imul(hash ^ content.charCodeAt(index), 16777619);
  }
  return `${content.length}:${hash >>> 0}`;
}

export function captureProposedDraft(
  sessionId: string | null,
  content?: string,
) {
  return sessionId
    ? {
        sessionId,
        contentVersion:
          content === undefined ? undefined : draftContentVersion(content),
      }
    : undefined;
}

export function isEarlierDraftContext(
  context: ChatContextBadge,
  sessionId: string | null,
  content?: string,
): boolean {
  const draft = context.proposedDraft;
  return Boolean(
    draft &&
      (draft.sessionId !== sessionId ||
        (draft.contentVersion !== undefined &&
          (content === undefined ||
            draft.contentVersion !== draftContentVersion(content)))),
  );
}

export function pinnedContextsEqual(
  a: readonly ChatContextBadge[],
  b: readonly ChatContextBadge[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((context, index) => {
    const other = b[index];
    return (
      context.label === other?.label &&
      context.filePath === other.filePath &&
      context.selectedText === other.selectedText &&
      context.imageDataUrl === other.imageDataUrl &&
      context.selectionPinned === other.selectionPinned &&
      context.selectionKey === other.selectionKey &&
      context.markdown === other.markdown &&
      JSON.stringify(context.pdf) === JSON.stringify(other.pdf) &&
      JSON.stringify(context.proposedDraft) ===
        JSON.stringify(other.proposedDraft) &&
      context.comment?.id === other.comment?.id &&
      context.comment?.agent === other.comment?.agent &&
      JSON.stringify(context.comment) === JSON.stringify(other.comment) &&
      (!(isExtensionChatContext(context) || isExtensionChatContext(other)) ||
        JSON.stringify(context) === JSON.stringify(other))
    );
  });
}

export function confirmUnavailableContextSnapshots(
  contexts: readonly ChatContextBadge[],
): boolean {
  const unavailable = contexts.filter(
    (context) => resolveChatContextProvider(context)?.isAvailable() === false,
  );
  if (!unavailable.length) return true;
  return window.confirm(
    `Extension unavailable for ${unavailable.map((context) => context.label).join(", ")}. Send the saved snapshot${unavailable.length > 1 ? "s" : ""} to the agent? Cancel to remove or review the attachments.`,
  );
}

/** Remove sent context instances once each, preserving badges added mid-flight. */
export function removeSentContexts(
  current: readonly ChatContextBadge[],
  sent: readonly ChatContextBadge[],
): ChatContextBadge[] {
  if (!current.length || !sent.length) return [...current];
  const remaining = [...sent];
  return current.filter((item) => {
    const index = remaining.findIndex(
      (candidate) =>
        candidate === item || isSameSelectionContext(candidate, item),
    );
    if (index < 0) return true;
    remaining.splice(index, 1);
    return false;
  });
}

export interface SelectionContextLabelParts {
  filePath: string;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export interface SelectionContextTarget {
  fileId: string;
  filePath: string;
  start: number;
  end: number;
}

export function parseSelectionContextLabel(
  label: string,
): SelectionContextLabelParts | null {
  const match = label.match(
    /^(?:PDF p\.\d+ · )?@(.+):(\d+):(\d+)-(\d+):(\d+)(?: · PDF p\.\d+)?$/,
  );
  if (!match) return null;

  const [, filePath, startLine, startCol, endLine, endCol] = match;
  return {
    filePath,
    startLine: Number(startLine),
    startCol: Number(startCol),
    endLine: Number(endLine),
    endCol: Number(endCol),
  };
}

function lineColToOffset(
  lines: string[],
  lineNumber: number,
  colNumber: number,
): number | null {
  const lineIndex = lineNumber - 1;
  const line = lines[lineIndex];
  if (line === undefined) return null;
  const colIndex = colNumber - 1;
  if (colIndex < 0 || colIndex > line.length) return null;
  let offset = colIndex;
  for (let index = 0; index < lineIndex; index += 1) {
    offset += lines[index].length + 1;
  }
  return offset;
}

export function resolveSelectionContextTargetInFiles(
  context: Pick<ChatContextBadge, "label" | "filePath"> &
    Partial<ChatContextBadge>,
  files: ReadonlyArray<{ id: string; relativePath: string; content?: string }>,
  draftSessionId: string | null = null,
): SelectionContextTarget | null {
  if (isExtensionChatContext(context)) return null;
  const parsed = parseSelectionContextLabel(context.label);
  if (!parsed) return null;

  const file = files.find(
    (candidate) =>
      candidate.relativePath === parsed.filePath ||
      candidate.relativePath === context.filePath ||
      candidate.id === parsed.filePath ||
      candidate.id === context.filePath,
  );
  if (!file?.content) return null;
  if (
    context.proposedDraft &&
    isEarlierDraftContext(
      context as ChatContextBadge,
      draftSessionId,
      file.content,
    )
  )
    return null;

  const lines = file.content.split("\n");
  const start = lineColToOffset(lines, parsed.startLine, parsed.startCol);
  const end = lineColToOffset(lines, parsed.endLine, parsed.endCol);
  if (start === null || end === null || start >= end) return null;
  if (
    !context.pdf &&
    !context.markdown &&
    context.selectedText &&
    file.content.slice(start, end) !== context.selectedText
  )
    return null;

  return {
    fileId: file.id,
    filePath: file.relativePath,
    start,
    end,
  };
}

export function editorSelectionBadge(
  doc: Text,
  filePath: string,
  start: number,
  end: number,
  sessionId: string | null,
): ChatContextBadge {
  const from = doc.lineAt(start);
  const to = doc.lineAt(end);
  return {
    filePath,
    label: `@${filePath}:${from.number}:${start - from.from + 1}-${to.number}:${end - to.from + 1}`,
    selectedText: doc.sliceString(start, end),
    proposedDraft: sessionId
      ? captureProposedDraft(sessionId, doc.toString())
      : undefined,
  };
}

export function editorSelectionContext(
  files: readonly ProjectFile[],
  activeFileId: string | null,
  range: EditorSelectionRange | null,
  draftSessionId: string | null,
): ChatContextBadge | null {
  if (!range || range.start < 0 || range.start >= range.end) return null;
  const file = files.find((item) => item.id === activeFileId);
  if (!file) return null;
  const { start, end, fileId, filePath, label, selectedText, proposedDraft } =
    range;
  if (
    "fileId" in range ||
    "filePath" in range ||
    "label" in range ||
    "selectedText" in range ||
    "proposedDraft" in range
  ) {
    if (
      fileId !== activeFileId ||
      filePath !== file.relativePath ||
      !label ||
      !selectedText ||
      (proposedDraft?.sessionId ?? null) !== draftSessionId
    )
      return null;
    return { label, filePath, selectedText, proposedDraft };
  }
  // Legacy offset-only callers have no captured document.
  if (!file.content || end > file.content.length) return null;
  return editorSelectionBadge(
    Text.of(file.content.split("\n")),
    file.relativePath,
    start,
    end,
    draftSessionId,
  );
}

export function selectionReplaced(
  changes: ChangeDesc,
  start: number,
  end: number,
  inferred = false,
) {
  let covered = false;
  let touchesStart = false;
  let touchesEnd = false;
  let removedInside = false;
  changes.iterChangedRanges((from, to) => {
    if (from <= start && to >= end) covered = true;
    if (from <= start && (to > start || from === start)) touchesStart = true;
    if (to >= end && (from < end || to === end)) touchesEnd = true;
    if (from < to && from < end && to > start) removedInside = true;
  });
  // A diff can split a replacement around coincidentally matching characters.
  return covered || (inferred && removedInside && touchesStart && touchesEnd);
}

export function isEditorSelection(context: ChatContextBadge) {
  return (
    !context.pdf &&
    !context.markdown &&
    !context.comment &&
    !context.attachment &&
    !context.imageDataUrl &&
    !context.selectionKey?.startsWith("file:") &&
    !isExtensionChatContext(context) &&
    !!parseSelectionContextLabel(context.label)
  );
}

export function isPinnedEditorSelection(
  context: ChatContextBadge,
  sessionId: string | null,
) {
  return (
    context.selectionPinned &&
    (context.proposedDraft?.sessionId ?? null) === sessionId &&
    isEditorSelection(context)
  );
}

const BADGE_TRACK_ID = Symbol.for("catalex.badgeTrackId");
let nextBadgeTrackId = 1;

export function badgeTrackId(context: ChatContextBadge): number | undefined {
  return (context as { [BADGE_TRACK_ID]?: number })[BADGE_TRACK_ID];
}

function preserveBadgeTrackId(
  previous: ChatContextBadge,
  next: ChatContextBadge,
): ChatContextBadge {
  const id = badgeTrackId(previous) ?? nextBadgeTrackId++;
  if (badgeTrackId(previous) === undefined && Object.isExtensible(previous))
    Object.defineProperty(previous, BADGE_TRACK_ID, { value: id });
  Object.defineProperty(next, BADGE_TRACK_ID, { value: id });
  return next;
}

export function remapDraftSelectionContexts(
  contexts: ChatContextBadge[],
  file: Pick<ProjectFile, "id" | "relativePath" | "content">,
  update: { doc: Text; changes: ChangeDesc; inferred?: boolean } | null,
  sessionId: string | null,
): ChatContextBadge[] {
  const next = contexts.flatMap((context) => {
    if (
      context.filePath !== file.relativePath ||
      !isPinnedEditorSelection(context, sessionId)
    )
      return [context];
    const target = resolveSelectionContextTargetInFiles(
      context,
      [file],
      sessionId,
    );
    if (!target)
      return isEarlierDraftContext(context, sessionId, file.content)
        ? [context]
        : [];
    if (!update) return [];
    const { doc, changes, inferred } = update;
    if (selectionReplaced(changes, target.start, target.end, inferred))
      return [];
    const start = changes.mapPos(target.start, 1);
    const end = changes.mapPos(target.end, -1);
    if (start >= end) return [];
    const badge = editorSelectionBadge(
      doc,
      file.relativePath,
      start,
      end,
      sessionId,
    );
    if (
      badge.label === context.label &&
      badge.selectedText === context.selectedText &&
      badge.proposedDraft?.contentVersion ===
        context.proposedDraft?.contentVersion
    )
      return [context];
    return [preserveBadgeTrackId(context, { ...context, ...badge })];
  });
  return next.length === contexts.length &&
    next.every((item, i) => item === contexts[i])
    ? contexts
    : next;
}
