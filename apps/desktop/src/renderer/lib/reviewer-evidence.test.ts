import { readFileSync } from "node:fs";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { locatePdfQuote } from "./reviewer-evidence";
import { extractStructuredText } from "./mupdf/structured-text";
import type { StructuredTextData, StructuredTextLine } from "./mupdf/types";

function line(text: string, y: number): StructuredTextLine {
  return {
    text,
    y,
    x: 10,
    wmode: 0,
    bbox: { x: 10, y, w: text.length * 5, h: 10 },
    font: {
      name: "Test",
      family: "Test",
      size: 10,
      weight: "normal",
      style: "normal",
    },
    chars: [...text].map((c, index) => ({
      c,
      origin: { x: 10 + index * 5, y },
      quad: [
        10 + index * 5,
        y,
        15 + index * 5,
        y,
        10 + index * 5,
        y + 10,
        15 + index * 5,
        y + 10,
      ],
    })),
  };
}
const page = (...lines: StructuredTextLine[]): StructuredTextData => ({
  blocks: [{ type: "text", bbox: { x: 0, y: 0, w: 200, h: 300 }, lines }],
});
const size = { width: 200, height: 300 };

describe("review PDF evidence", () => {
  it("anchors real paper text to bounded glyph rectangles, without LaTeX source", () => {
    const doc = mupdf.Document.openDocument(
      new Uint8Array(readFileSync("public/examples/paper-standard/main.pdf")),
      "application/pdf",
    );
    const first = doc.loadPage(0);
    const structured = first.toStructuredText("preserve-whitespace");
    try {
      const bounds = first.getBounds();
      const data = extractStructuredText(structured);
      const rects = locatePdfQuote(
        data,
        { width: bounds[2] - bounds[0], height: bounds[3] - bounds[1] },
        "Your abstract here.",
      );
      expect(rects?.length).toBeGreaterThan(0);
      for (const rect of rects!) {
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(1);
        expect(rect.y + rect.height).toBeLessThanOrEqual(1);
      }
      expect(
        locatePdfQuote(
          data,
          size,
          "A fabricated sentence about experimental results.",
        ),
      ).toBeNull();
    } finally {
      structured.destroy();
      first.destroy();
      doc.destroy();
    }
  });

  it("keeps wrapped evidence as separate line rectangles", () => {
    const result = locatePdfQuote(
      page(line("The measured", 10), line("accuracy improves.", 30)),
      size,
      "measured\n accuracy",
    );
    expect(result).toHaveLength(2);
    expect(result![0].x).toBeCloseTo(30 / 200);
    expect(result![0].y).toBeCloseTo(10 / 300);
    expect(result![1].x).toBeCloseTo(10 / 200);
    expect(result![1].y).toBeCloseTo(30 / 300);
    for (const rect of result!) {
      expect(rect.width).toBeCloseTo(40 / 200);
      expect(rect.height).toBeCloseTo(10 / 300);
    }
  });

  it("uses the first occurrence of a repeated passage", () => {
    const data = page(line("Same passage", 20), line("Same passage", 80));
    expect(locatePdfQuote(data, size, "Same passage")?.[0].y).toBe(20 / 300);
  });

  it("matches independent line-end hyphens with or without the hyphen", () => {
    const data = page(
      line("The eval-", 10),
      line("uation uses bench-", 30),
      line("marks.", 50),
      line("The evaluation uses benchmarks.", 70),
    );
    for (const quote of [
      "The evaluation uses benchmarks.",
      "The eval-uation uses benchmarks.",
      "The evaluation uses bench-marks.",
      "The eval-\nuation uses bench-\nmarks.",
    ]) {
      const rects = locatePdfQuote(data, size, quote);
      expect(rects?.map(({ y }) => y)).toEqual([10 / 300, 30 / 300, 50 / 300]);
    }
    expect(locatePdfQuote(data, size, "eval uation")).toBeNull();
    expect(
      locatePdfQuote(page(line("hard-hyphen", 10)), size, "hardhyphen"),
    ).toBeNull();
  });

  it("does not bridge unlocatable text or silently accept invalid glyph geometry", () => {
    const unmapped = { ...line("unmapped", 30), chars: undefined };
    expect(
      locatePdfQuote(
        page(line("first", 10), unmapped, line("last", 50)),
        size,
        "first last",
      ),
    ).toBeNull();
    const invalid = line("bad", 10);
    invalid.chars![0].quad[0] = Number.NaN;
    expect(locatePdfQuote(page(invalid), size, "bad")).toBeNull();
  });
});
