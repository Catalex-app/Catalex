import { getOrOpenDocument } from "@/lib/mupdf/pdf-doc-cache";
import type { ReviewerReference } from "./reviewer-references";
import type { PdfCommentAnchor } from "@/components/workspace/editor/inline-comments";
import { invoke } from "@/lib/desktop/core";
import { exists } from "@/lib/desktop/fs";
import { getMupdfClient } from "@/lib/mupdf/mupdf-client";
import type {
  PageSize,
  StructuredTextData,
  StructuredTextChar,
} from "@/lib/mupdf/types";
import {
  openPdfSource,
  pdfOpenArgument,
  type PdfSource,
} from "@/lib/mupdf/pdf-source";

export interface ReviewPaper {
  file: string;
  documentRevision: string;
  pages: { page: number; text: string }[];
}

export interface ReviewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const extracted = new Map<string, ReviewPaper>();
const keyFor = (root: string, file: string) => JSON.stringify([root, file]);

async function reviewPdfFingerprint(snapshot: PdfSource) {
  if (!(snapshot instanceof Uint8Array))
    return (
      snapshot.fingerprint ??
      invoke<string>("desktop:pdf:fingerprint", { id: snapshot.id })
    );
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-1",
        snapshot.slice().buffer as ArrayBuffer,
      ),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Read one immutable byte snapshot: text, geometry and identity stay together. */
export async function prepareReviewPaper(
  projectRoot: string,
  file: string,
  source?: PdfSource,
): Promise<ReviewPaper> {
  const snapshot = source ?? (await openPdfSource(`${projectRoot}/${file}`));
  const documentRevision = await reviewPdfFingerprint(snapshot);
  const key = keyFor(projectRoot, file);
  const cached = extracted.get(key);
  if (cached?.documentRevision === documentRevision) return cached;
  const client = getMupdfClient();
  const doc = await client.openDocument(pdfOpenArgument(snapshot));
  try {
    const sizes = await client.getAllPageSizes(doc);
    const pages: StructuredTextData[] = [];
    for (let index = 0; index < sizes.length; index++)
      pages.push(await client.getPageText(doc, index));
    const paper: ReviewPaper = {
      file,
      documentRevision,
      pages: pages.map((data, index) => ({
        page: index + 1,
        text: data.blocks
          .flatMap((block) => block.lines.map((line) => line.text))
          .join("\n"),
      })),
    };
    if (extracted.size >= 4) extracted.delete(extracted.keys().next().value!);
    extracted.set(key, paper);
    return paper;
  } finally {
    await client.closeDocument(doc);
  }
}

export async function prepareReviewFiles(
  projectRoot: string,
  files: readonly string[],
): Promise<ReviewPaper[]> {
  const [main, ...supporting] = files;
  if (!main) throw new Error("Choose the files to review first.");
  const papers = [await prepareReviewPaper(projectRoot, main)];
  for (const file of supporting) {
    if (await exists(`${projectRoot}/${file}`))
      papers.push(await prepareReviewPaper(projectRoot, file));
  }
  return papers;
}

function foldPdfText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‘’‚‛ʼ]/gu, "'")
    .replace(/[“”„‟]/gu, '"')
    .replace(/\p{Dash}/gu, "-")
    .replace(/[\u00ad\ufffd]/gu, "")
    .toLowerCase()
    .replace(/ς/gu, "σ");
}

/** Prefer exact text and retain original glyphs even when folding changes text length. */
export function locatePdfQuote(
  data: StructuredTextData,
  size: PageSize,
  quote: string,
): ReviewRect[] | null {
  if (!(size.width > 0 && size.height > 0)) return null;
  const rects =
    matchPdfQuote(data, size, quote) ??
    matchPdfQuote(data, size, quote, new Intl.Segmenter());
  return rects && rects.length <= 2000 ? rects : null;
}

function matchPdfQuote(
  data: StructuredTextData,
  size: PageSize,
  quote: string,
  graphemes?: Intl.Segmenter,
): ReviewRect[] | null {
  const chars: { glyph: StructuredTextChar; line: number }[] = [];
  const fold = (text: string) => (graphemes ? foldPdfText(text) : text);
  const target = fold(quote)
    .replace(/\p{White_Space}+/gu, " ")
    .replace(/^ | $/gu, "");
  if (!target) return null;

  type GlyphRange = [first: number, last: number];
  let normalized = "";
  const offsets: (GlyphRange | null)[] = [];
  const append = (value: string, range: GlyphRange | null) => {
    for (const char of value) {
      if (/\p{White_Space}/u.test(char)) {
        if (!normalized || normalized.endsWith(" ")) continue;
        normalized += " ";
        offsets.push(range);
      } else {
        normalized += char;
        // JavaScript string offsets are UTF-16, including surrogate pairs.
        for (let unit = 0; unit < char.length; unit++) offsets.push(range);
      }
    }
  };
  const joins = new Set<number>();
  let previousLine = false;
  data.blocks
    .flatMap((block) => block.lines)
    .forEach((line, lineIndex) => {
      if (!line.chars?.length) {
        // Unmapped text must not be bridged into a false contiguous highlight.
        append("\u0000", null);
        previousLine = false;
        return;
      }
      const first = line.chars.find((glyph) =>
        /[^\p{White_Space}]/u.test(fold(glyph.c)),
      );
      if (
        previousLine &&
        first &&
        /^\p{White_Space}*\p{Alphabetic}/u.test(fold(first.c)) &&
        /\p{Alphabetic}- $/u.test(normalized.slice(-4))
      )
        joins.add(normalized.length - 2);
      if (graphemes) {
        let raw = "";
        const glyphByOffset: number[] = [];
        for (const glyph of line.chars) {
          const index = chars.length;
          chars.push({ glyph, line: lineIndex });
          raw += glyph.c;
          for (let unit = 0; unit < glyph.c.length; unit++)
            glyphByOffset.push(index);
        }
        // A normalized grapheme can expand or combine several original glyphs.
        for (const { segment, index } of graphemes.segment(raw)) {
          append(foldPdfText(segment), [
            glyphByOffset[index],
            glyphByOffset[index + segment.length - 1],
          ]);
        }
      } else {
        for (const glyph of line.chars) {
          const index = chars.length;
          chars.push({ glyph, line: lineIndex });
          append(glyph.c, [index, index]);
        }
      }
      append(" ", null);
      previousLine = Boolean(first);
    });

  for (
    let start = normalized.indexOf(target[0]);
    start >= 0;
    start = normalized.indexOf(target[0], start + 1)
  ) {
    let end = start;
    let matched = 0;
    while (matched < target.length && end < normalized.length) {
      if (joins.has(end)) {
        if (target[matched] === "-") {
          matched++;
          if (target[matched] === " ") matched++;
        }
        end += 2;
      } else if (normalized[end] === target[matched]) {
        end++;
        matched++;
      } else break;
    }
    if (matched !== target.length) continue;
    const lines = new Map<
      number,
      { left: number; top: number; right: number; bottom: number }
    >();
    const matchedGlyphs = new Set<number>();
    for (const range of new Set(offsets.slice(start, end))) {
      if (!range) continue;
      const [first, last] = range;
      for (let index = first; index <= last; index++) matchedGlyphs.add(index);
    }
    for (const index of matchedGlyphs) {
      const char = chars[index];
      const quad = char.glyph.quad;
      if (quad.length !== 8 || !quad.every(Number.isFinite)) return null;
      const x = quad.filter((_, index) => index % 2 === 0);
      const y = quad.filter((_, index) => index % 2 === 1);
      const rect = {
        left: Math.min(...x),
        right: Math.max(...x),
        top: Math.min(...y),
        bottom: Math.max(...y),
      };
      const previous = lines.get(char.line);
      lines.set(
        char.line,
        previous
          ? {
              left: Math.min(previous.left, rect.left),
              right: Math.max(previous.right, rect.right),
              top: Math.min(previous.top, rect.top),
              bottom: Math.max(previous.bottom, rect.bottom),
            }
          : rect,
      );
    }
    const rects = [...lines.values()]
      .map((rect) => {
        const x = Math.max(0, rect.left / size.width);
        const y = Math.max(0, rect.top / size.height);
        return {
          x,
          y,
          width: Math.min(1, rect.right / size.width) - x,
          height: Math.min(1, rect.bottom / size.height) - y,
        };
      })
      .filter((rect) => rect.width > 0 && rect.height > 0);
    return rects.length ? rects : null;
  }
  return null;
}

export async function locateReviewEvidence(
  snapshot: PdfSource,
  reference: ReviewerReference,
): Promise<PdfCommentAnchor | null> {
  const fingerprint = await reviewPdfFingerprint(snapshot);
  const { docId, pageSizes } = await getOrOpenDocument(snapshot);
  const client = getMupdfClient();
  const citedPage = reference.page;
  for (const page of [citedPage, citedPage - 1, citedPage + 1]) {
    const size = pageSizes[page - 1];
    if (!size) continue;
    const data = await client.getPageText(docId, page - 1);
    const rects = locatePdfQuote(data, size, reference.quote);
    if (!rects) continue;
    return {
      fingerprint,
      text: reference.quote,
      regions: rects.map((rect) => ({
        page,
        x: rect.x * size.width,
        y: rect.y * size.height,
        width: rect.width * size.width,
        height: rect.height * size.height,
      })),
    };
  }
  return null;
}
