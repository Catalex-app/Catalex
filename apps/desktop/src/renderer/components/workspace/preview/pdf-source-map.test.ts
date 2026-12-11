import { expect, it, vi } from "vitest";
import { getSynctexSourceMap } from "@/lib/latex-compiler";
import {
  createCompiledPdfMap,
  indexPdfSourceMap,
  type PdfScrollViewport,
} from "./pdf-source-map";
import { createPdfAnchorGeometry } from "./pdf-reading-anchor";
vi.mock("@/lib/latex-compiler", () => ({ getSynctexSourceMap: vi.fn() }));

it("interpolates wrapped source rows and keeps separate files and pages", async () => {
  const { verticalOffset } = createPdfAnchorGeometry([
    { width: 100, height: 100 },
    { width: 100, height: 100 },
  ]);
  const index = await indexPdfSourceMap({
    inputs: { 1: "./main.tex", 2: "chapter.tex" },
    boxes: [
      {
        page: 1,
        x: 0,
        y: 10,
        width: 100,
        height: 10,
        sources: [{ tag: 1, line: 1 }],
      },
      {
        page: 1,
        x: 0,
        y: 30,
        width: 100,
        height: 10,
        sources: [{ tag: 1, line: 1 }],
      },
      {
        page: 2,
        x: 0,
        y: 10,
        width: 100,
        height: 10,
        sources: [{ tag: 1, line: 2 }],
      },
      {
        page: 2,
        x: 0,
        y: 30,
        width: 100,
        height: 10,
        sources: [{ tag: 2, line: 1 }],
      },
    ],
  });
  expect(index.forward("main.tex", 1.5)).toMatchObject({
    from: { page: 1, pdfY: 15 },
    to: { page: 1, pdfY: 35 },
    fraction: 0.5,
  });
  expect(
    index.inverse("main.tex", { page: 1, pdfX: 50, pdfY: 25 }, verticalOffset),
  ).toBe(1.5);
  expect(index.forward("main.tex", 2)).toMatchObject({
    from: { page: 1 },
    to: { page: 2 },
  });
  expect(
    index.inverse(
      "chapter.tex",
      { page: 1, pdfX: 50, pdfY: 25 },
      verticalOffset,
    ),
  ).toBeNull();
  expect(index.forward("missing", 1)).toBeNull();
});

it("uses the same ordered spans around a relocated float and across a blank page", async () => {
  const { interpolate, verticalOffset } = createPdfAnchorGeometry([
    { width: 100, height: 200 },
    { width: 100, height: 400 },
    { width: 100, height: 300 },
  ]);
  const index = await indexPdfSourceMap({
    inputs: { 1: "main.tex" },
    boxes: [
      { line: 1, page: 1, y: 90 },
      { line: 3, page: 3, y: 220 },
      { line: 5, page: 1, y: 170 },
      { line: 400, page: 3, y: 95 },
      { line: 401, page: 3, y: 110 },
    ].map(({ line, page, y }) => ({
      page,
      x: 0,
      y,
      width: 10,
      height: 10,
      sources: [{ tag: 1, line }],
    })),
  });
  expect(index.forward("main.tex", 3.5)).toMatchObject({
    from: { page: 1, pdfY: 95 },
    to: { page: 1, pdfY: 175 },
    fraction: 0.5,
  });
  for (const coordinate of [3.5, 10, 203, 380, 400.5]) {
    const span = index.forward("main.tex", coordinate)!;
    const point = interpolate(span.from, span.to, span.fraction);
    if (coordinate === 203) expect(point.page).toBe(2);
    expect(index.inverse("main.tex", point, verticalOffset)).toBeCloseTo(
      coordinate,
    );
  }
  const gapFromPageOne = index.inverse(
    "main.tex",
    { page: 1, pdfX: 5, pdfY: 200, viewportCenterPdfY: 206 },
    verticalOffset,
  );
  const gapFromPageTwo = index.inverse(
    "main.tex",
    { page: 2, pdfX: 5, pdfY: 0, viewportCenterPdfY: -6 },
    verticalOffset,
  );
  expect(gapFromPageOne).not.toBeNull();
  expect(gapFromPageTwo).toBe(gapFromPageOne);
});

it("uses scrollable viewport limits in either direction and keeps interior matches", async () => {
  const { interpolate, verticalOffset } = createPdfAnchorGeometry([
    { width: 100, height: 1000 },
  ]);
  const paper = (pdfY: number) => ({ page: 1, pdfX: 50, pdfY });
  const index = await indexPdfSourceMap({
    inputs: { 1: "main.tex" },
    boxes: [
      { line: 12, y: 100 },
      { line: 20, y: 300 },
      { line: 35, y: 420 },
      { line: 60, y: 795 },
      { line: 68, y: 920 },
    ].map(({ line, y }) => ({
      page: 1,
      x: 0,
      y,
      width: 100,
      height: 10,
      sources: [{ tag: 1, line }],
    })),
  });
  const viewport: PdfScrollViewport = {
    source: { start: 10, end: 70, interiorStart: 15, interiorEnd: 65 },
    pdf: {
      start: paper(170),
      end: paper(870),
      interiorStart: paper(240),
      interiorEnd: paper(830),
    },
    verticalOffset,
  };
  const mappings = [10, 11, 14, 18, 20.5, 35.5, 63, 68, 70].map((line) => {
    const span = index.forward("main.tex", line, viewport)!;
    const point = interpolate(span.from, span.to, span.fraction);
    expect(
      index.inverse("main.tex", point, verticalOffset, viewport),
    ).toBeCloseTo(line);
    return point.pdfY;
  });
  expect(mappings[0]).toBe(170);
  expect(mappings[4]).toBe(305);
  expect(mappings[5]).toBe(425);
  expect(mappings[mappings.length - 1]).toBe(870);
  expect(mappings.every((y, i) => i === 0 || y > mappings[i - 1])).toBe(true);
});

it("shares a single lazy native load and refreshes with a new compiled owner", async () => {
  vi.mocked(getSynctexSourceMap)
    .mockReset()
    .mockResolvedValue({ inputs: {}, boxes: [] });
  const cache = createCompiledPdfMap("/project");
  expect(getSynctexSourceMap).not.toHaveBeenCalled();
  await Promise.all([cache.load(), cache.prepare(), cache.prepare()]);
  expect(getSynctexSourceMap).toHaveBeenCalledTimes(1);
  expect(cache.index).not.toBeNull();
  await createCompiledPdfMap("/project").prepare();
  expect(getSynctexSourceMap).toHaveBeenCalledTimes(2);
});

it("interpolates across differently sized pages and scaled page gaps", () => {
  const { interpolate } = createPdfAnchorGeometry([
    { width: 100, height: 200 },
    { width: 100, height: 400 },
  ]);
  const from = { page: 1, pdfX: 50, pdfY: 190 };
  const to = { page: 2, pdfX: 50, pdfY: 100 };
  expect(interpolate(from, to, 0)).toEqual(from);
  expect(interpolate(from, to, 1)).toEqual(to);
  // Page 2 starts at 212 (200 + 12 gap); midpoint of 190 and 312 is 251.
  expect(interpolate(from, to, 0.5)).toEqual({ page: 2, pdfX: 50, pdfY: 39 });
});

it("indexes a large compiled map once; subsequent queries never rescan its boxes", async () => {
  const count = 50000;
  const { verticalOffset } = createPdfAnchorGeometry(
    Array.from({ length: count / 50 }, () => ({ width: 100, height: 800 })),
  );
  const boxes = Array.from({ length: count }, (_, i) => ({
    page: Math.floor(i / 50) + 1,
    x: 0,
    y: (i % 50) * 15,
    width: 100,
    height: 10,
    sources: [{ tag: 1, line: i + 1 }],
  }));
  const index = await indexPdfSourceMap({ inputs: { 1: "main.tex" }, boxes });
  Object.defineProperty(boxes, 0, {
    get: () => {
      throw new Error("mapping rescanned during scrolling");
    },
  });
  for (let line = 100; line < count; line += 31) {
    expect(index.forward("main.tex", line + 0.5)?.fraction).toBe(0);
    expect(
      index.inverse(
        "main.tex",
        {
          page: Math.floor((line - 1) / 50) + 1,
          pdfX: 50,
          pdfY: ((line - 1) % 50) * 15 + 5,
        },
        verticalOffset,
      ),
    ).toBe(line + 0.5);
  }
});
