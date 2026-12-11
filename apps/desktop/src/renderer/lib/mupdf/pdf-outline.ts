import type { Document } from "mupdf";
import type { PdfOutlineItem } from "./types";

export function readPdfOutline(
  doc: Pick<Document, "loadOutline" | "resolveLinkDestination" | "countPages">,
): PdfOutlineItem[] {
  const result: PdfOutlineItem[] = [];
  const count = doc.countPages();
  const visit = (
    items: NonNullable<ReturnType<typeof doc.loadOutline>>,
    level: number,
  ) => {
    for (const item of items) {
      let page: number | null = null;
      let y: number | undefined;
      if (item.uri && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(item.uri)) {
        try {
          const destination = doc.resolveLinkDestination(item.uri);
          if (
            Number.isInteger(destination.page) &&
            destination.page >= 0 &&
            destination.page < count
          ) {
            page = destination.page + 1;
            if (Number.isFinite(destination.y)) y = Math.max(0, destination.y);
          }
        } catch {
          // Broken destinations remain visible but cannot navigate.
        }
      }
      result.push({ title: item.title?.trim() || "Untitled", level, page, y });
      if (item.down) visit(item.down, level + 1);
    }
  };
  visit(doc.loadOutline() ?? [], 1);
  return result;
}

/** Follow the reading position; prefer the visible page over an earlier section. */
export function findCurrentPdfOutlineLine(
  items: PdfOutlineItem[],
  position: { page: number; pdfY: number },
): number | null {
  let line: number | null = null;
  let firstOnPage: number | null = null;
  items.forEach((item, index) => {
    if (item.page === position.page && firstOnPage === null)
      firstOnPage = index + 1;
    if (
      item.page !== null &&
      (item.page < position.page ||
        (item.page === position.page && (item.y ?? 0) <= position.pdfY))
    )
      line = index + 1;
  });
  // At the final page the viewport may stop before its first bookmark reaches
  // the reading anchor, even though its destination is already visible.
  if (
    firstOnPage !== null &&
    (line === null || items[line - 1].page !== position.page)
  )
    return firstOnPage;
  return line;
}
