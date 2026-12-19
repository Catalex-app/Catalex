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

export function zoteroItemSelectUrl(
  libraryId: string,
  itemKey: string,
): string | null {
  const key = itemKey.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return null;
  const lib = libraryId.trim() || "user";
  if (lib === "user") return `zotero://select/library/items/${key}`;
  const group = lib.match(/^group:(\d+)$/);
  if (group) return `zotero://select/groups/${group[1]}/items/${key}`;
  return null;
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
  if (a.zotero || b.zotero) {
    return Boolean(
      a.zotero &&
        b.zotero &&
        a.zotero.libraryId === b.zotero.libraryId &&
        a.zotero.itemKey === b.zotero.itemKey,
    );
  }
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
      attachment.zotero || item.zotero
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
