import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { demoSourceMap } from "../../../../../dev/demo-synctex";
import { expect, it, vi } from "vitest";
import { getSynctexSourceMap } from "@/lib/latex-compiler";
import { createCompiledPdfMap, indexPdfSourceMap } from "./pdf-source-map";
import { createPdfAnchorInterpolator } from "./pdf-reading-anchor";
vi.mock("@/lib/latex-compiler", () => ({ getSynctexSourceMap: vi.fn() }));

it("interpolates wrapped source rows and keeps separate files and pages", async () => {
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
  expect(index.inverse("main.tex", { page: 1, pdfX: 50, pdfY: 25 })).toBe(1.5);
  expect(index.forward("main.tex", 2)).toMatchObject({
    from: { page: 1 },
    to: { page: 2 },
  });
  expect(
    index.inverse("chapter.tex", { page: 1, pdfX: 50, pdfY: 25 }),
  ).toBeNull();
  expect(index.forward("missing", 1)).toBeNull();
});

it("rejects backwards float mappings and large source gaps", async () => {
  const index = await indexPdfSourceMap({
    inputs: { 1: "main.tex" },
    boxes: [
      {
        page: 2,
        x: 0,
        y: 10,
        width: 10,
        height: 10,
        sources: [{ tag: 1, line: 1 }],
      },
      {
        page: 1,
        x: 0,
        y: 10,
        width: 10,
        height: 10,
        sources: [{ tag: 1, line: 2 }],
      },
      {
        page: 3,
        x: 0,
        y: 10,
        width: 10,
        height: 10,
        sources: [{ tag: 1, line: 1000 }],
      },
    ],
  });
  expect(index.forward("main.tex", 2)).toBeNull();
  expect(index.forward("main.tex", 500)).toBeNull();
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
  const interpolate = createPdfAnchorInterpolator([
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
  const paper = createPdfAnchorInterpolator(
    Array.from({ length: 1000 }, () => ({ width: 612, height: 792 })),
  );
  for (let line = 100; line < count; line += 31) {
    const span = index.scrollForward("main.tex", line + 0.5, count + 1, paper)!;
    expect(index.scrollInverse("main.tex", span.from, count + 1, paper)).toBe(
      line + 0.5,
    );
    expect(index.forward("main.tex", line + 0.5)?.fraction).toBe(0);
    expect(
      index.inverse("main.tex", {
        page: Math.floor((line - 1) / 50) + 1,
        pdfX: 50,
        pdfY: ((line - 1) % 50) * 15 + 5,
      }),
    ).toBe(line + 0.5);
  }
});

function sample(page: number, y: number, line: number, tag = 1) {
  return {
    page,
    x: 0,
    y: y - 1,
    width: 10,
    height: 2,
    sources: [{ tag, line }],
  };
}

it("keeps precise inverse lookup on the requested page at a seam", async () => {
  const index = await indexPdfSourceMap({
    inputs: { 1: "main.tex" },
    boxes: [sample(1, 190, 4), sample(2, 10, 5)],
  });
  expect(index.inverse("main.tex", { page: 1, pdfX: 5, pdfY: 200 })).toBe(4.5);
  expect(index.inverse("main.tex", { page: 2, pdfX: 5, pdfY: 0 })).toBe(5.5);
});

it("scrolls in both orders across a footer, a float, two empty pages and a long source gap", async () => {
  const paper = createPdfAnchorInterpolator(
    [200, 300, 400, 500].map((height) => ({ width: 100, height })),
  );
  const index = await indexPdfSourceMap({
    inputs: { 1: "main.tex", 2: "sparse.tex" },
    boxes: [
      sample(1, 20, 3),
      sample(1, 40, 4),
      sample(1, 80, 12),
      sample(1, 130, 5),
      sample(1, 150, 6),
      sample(1, 195, 998),
      sample(4, 30, 400),
      sample(4, 50, 401),
      sample(4, 60, 402),
      sample(2, 50, 1, 2),
      sample(2, 50, 2, 2),
    ],
  });
  const end = 1001;
  expect(index.forward("main.tex", 200)).toBeNull();
  expect(index.inverse("main.tex", { page: 1, pdfX: 5, pdfY: 100 })).toBeNull();
  expect(index.scrollForward("sparse.tex", 1, 3, paper)).toBeNull();
  expect(index.scrollInverse("missing.tex", paper.end, end, paper)).toBeNull();
  expect(index.scrollForward("main.tex", 5.5, end, paper)?.from.pdfY).toBe(130);
  let last = -1;
  for (let i = 0; i <= 2000; i++) {
    const source = 1 + i / 2;
    const span = index.scrollForward("main.tex", source, end, paper)!;
    const point = paper(span.from, span.to, span.fraction);
    expect(paper.offset(point)).toBeGreaterThan(last);
    expect(index.scrollInverse("main.tex", point, end, paper)).toBeCloseTo(
      source,
      8,
    );
    last = paper.offset(point);
  }
  expect(last).toBe(1436);
  expect(
    index.scrollInverse("main.tex", { page: 1, pdfX: 5, pdfY: 0 }, end, paper),
  ).toBe(1);
});

// SHA-256 of the complete serialized precise responses from dev 7d671d9, including nulls for ambiguous and out-of-order positions.
it.each([
  [
    "comment-workspace",
    "5e61076815e47503f6140dda0351af8606905f546b73b0ce9a246a107d500c7b",
  ],
  [
    "scroll-figures",
    "fe2ad93721367367fe2f53f4ba46e042ec06c01bc38a558723de07cc544c7428",
  ],
])("preserves precise lookup bytes on %s", async (name, expected) => {
  const data = readFileSync(
    resolve(__dirname, "../../../../../e2e/fixtures", `${name}-synctex.gz`),
  );
  const map = demoSourceMap(gunzipSync(data).toString(), "sample.tex");
  const index = await indexPdfSourceMap(map);
  const results = [];
  for (const box of map.boxes) {
    for (const source of box.sources)
      results.push(index.forward("sample.tex", source.line + 0.25));
    results.push(
      index.inverse("sample.tex", { page: box.page, pdfX: box.x, pdfY: box.y }),
    );
  }
  expect(
    createHash("sha256").update(JSON.stringify(results)).digest("hex"),
  ).toBe(expected);
});
