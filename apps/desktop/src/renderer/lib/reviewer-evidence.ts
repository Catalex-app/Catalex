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

interface ExtractedPaper {
  paper: ReviewPaper;
  sizes: PageSize[];
  pages: StructuredTextData[];
}
const extracted = new Map<string, ExtractedPaper>();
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
  if (cached?.paper.documentRevision === documentRevision) return cached.paper;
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
    extracted.set(key, { paper, sizes, pages });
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

/** Exact whitespace-normalized quote matching, retaining the actual glyphs. */
export function locatePdfQuote(
  data: StructuredTextData,
  size: PageSize,
  quote: string,
  near?: { x: number; y: number },
): ReviewRect[] | null {
  if (!(size.width > 0 && size.height > 0)) return null;
  const chars: { glyph: StructuredTextChar; line: number }[] = [];
  let normalized = "";
  const offsets: number[] = [];
  const append = (value: string, index: number) => {
    for (const char of value) {
      if (/\s/u.test(char)) {
        if (!normalized || normalized.endsWith(" ")) continue;
        normalized += " ";
        offsets.push(index);
      } else {
        normalized += char;
        // JavaScript string offsets are UTF-16, including surrogate pairs.
        for (let unit = 0; unit < char.length; unit++) offsets.push(index);
      }
    }
  };
  data.blocks
    .flatMap((block) => block.lines)
    .forEach((line, lineIndex) => {
      if (!line.chars?.length) {
        // Unmapped text must not be bridged into a false contiguous highlight.
        append("\u0000", -1);
        return;
      }
      for (const glyph of line.chars) {
        chars.push({ glyph, line: lineIndex });
        append(glyph.c, chars.length - 1);
      }
      append(" ", -1);
    });
  const target = quote.replace(/\s+/gu, " ").trim();
  if (!target) return null;
  const matches: ReviewRect[][] = [];
  let position = normalized.indexOf(target);
  while (position >= 0) {
    const lines = new Map<
      number,
      { left: number; top: number; right: number; bottom: number }
    >();
    for (const index of new Set(
      offsets.slice(position, position + target.length),
    )) {
      const char = chars[index];
      if (!char) continue;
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
    if (rects.length) matches.push(rects);
    position = normalized.indexOf(target, position + 1);
  }
  if (matches.length === 1) return matches[0];
  // Repeated passages require the human selection location. AI citations with
  // ambiguous matches keep their quote/page without inventing a highlight.
  if (!near || !matches.length) return null;
  return [...matches].sort((a, b) => {
    const distance = (rects: ReviewRect[]) =>
      Math.min(
        ...rects.map((rect) =>
          Math.hypot(
            Math.max(
              rect.x * size.width - near.x,
              0,
              near.x - (rect.x + rect.width) * size.width,
            ),
            Math.max(
              rect.y * size.height - near.y,
              0,
              near.y - (rect.y + rect.height) * size.height,
            ),
          ),
        ),
      );
    return distance(a) - distance(b);
  })[0];
}

export function locateReviewEvidence(
  projectRoot: string,
  paper: ReviewPaper,
  page: number,
  quote: string,
): PdfCommentAnchor["regions"] | null | undefined {
  const cached = extracted.get(keyFor(projectRoot, paper.file));
  if (!cached || cached.paper.documentRevision !== paper.documentRevision)
    return undefined;
  const data = cached.pages[page - 1];
  const size = cached.sizes[page - 1];
  const rects = data && size ? locatePdfQuote(data, size, quote) : null;
  if (rects && rects.length > 2000) return null;
  return (
    rects?.map((rect) => ({
      page,
      x: rect.x * size.width,
      y: rect.y * size.height,
      width: rect.width * size.width,
      height: rect.height * size.height,
    })) ?? null
  );
}
