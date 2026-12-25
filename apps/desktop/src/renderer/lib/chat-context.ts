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
  content: string,
  lineNumber: number,
  colNumber: number,
): number | null {
  const lines = content.split("\n");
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

  const start = lineColToOffset(
    file.content,
    parsed.startLine,
    parsed.startCol,
  );
  const end = lineColToOffset(file.content, parsed.endLine, parsed.endCol);
  if (start === null || end === null || start >= end) return null;

  return {
    fileId: file.id,
    filePath: file.relativePath,
    start,
    end,
  };
}
