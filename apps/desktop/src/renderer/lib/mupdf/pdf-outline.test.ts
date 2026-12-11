import { expect, it } from "vitest";
import type { Document } from "mupdf";
import { readPdfOutline } from "./pdf-outline";

type Bookmark = NonNullable<ReturnType<Document["loadOutline"]>>[number];
function document(items: Bookmark[] | null) {
  return {
    loadOutline: () => items,
    countPages: () => 3,
    resolveLinkDestination: (uri: string) => {
      if (uri === "#broken") throw new Error("Missing destination");
      return {
        type: "XYZ" as const,
        chapter: 0,
        page: uri === "#named" ? 1 : uri === "#outside" ? 3 : 0,
        x: 0,
        y: uri === "#named" ? 125 : Number.NaN,
        width: 0,
        height: 0,
        zoom: 0,
      };
    },
  };
}
const bookmark = (
  title: string,
  uri?: string,
  down?: Bookmark[],
): Bookmark => ({
  title,
  uri,
  down,
  open: false,
});
it("preserves nested bookmark order and resolves named destinations to one-based pages and coordinates", () => {
  expect(
    readPdfOutline(
      document([
        bookmark(" Part ", undefined, [
          bookmark("Method", "#named"),
          bookmark("Method", "#first"),
        ]),
      ]),
    ),
  ).toEqual([
    { title: "Part", level: 1, page: null },
    { title: "Method", level: 2, page: 2, y: 125 },
    { title: "Method", level: 2, page: 1 },
  ]);
});
it("keeps invalid/external/grouping entries visible without navigation and retains valid children", () => {
  expect(
    readPdfOutline(
      document([
        bookmark("Broken", "#broken", [bookmark("Child", "#named")]),
        bookmark("External", "https://example.com"),
        bookmark("Outside", "#outside"),
        bookmark("   "),
      ]),
    ),
  ).toEqual([
    { title: "Broken", level: 1, page: null },
    { title: "Child", level: 2, page: 2, y: 125 },
    { title: "External", level: 1, page: null },
    { title: "Outside", level: 1, page: null },
    { title: "Untitled", level: 1, page: null },
  ]);
});
it("returns an empty outline when the PDF has no bookmarks", () => {
  expect(readPdfOutline(document(null))).toEqual([]);
});

it("tracks coordinates within a page and highlights the visible final-page bookmark before its destination reaches the viewport center", async () => {
  const { findCurrentPdfOutlineLine } = await import("./pdf-outline");
  const items = [
    { title: "Opening", level: 1, page: 1, y: 100 },
    { title: "Methods", level: 1, page: 2, y: 100 },
    { title: "Detail", level: 2, page: 2, y: 400 },
    { title: "Conclusion", level: 1, page: 3, y: 600 },
  ];
  expect(findCurrentPdfOutlineLine(items, { page: 2, pdfY: 200 })).toBe(2);
  expect(findCurrentPdfOutlineLine(items, { page: 2, pdfY: 500 })).toBe(3);
  expect(findCurrentPdfOutlineLine(items, { page: 3, pdfY: 400 })).toBe(4);
  expect(findCurrentPdfOutlineLine([], { page: 1, pdfY: 0 })).toBeNull();
});
