import {
  getSynctexSourceMap,
  type PublishedCompilation,
  type SynctexSourceMap,
} from "@/lib/latex-compiler";
import type { ScrollViewportRange } from "@/lib/navigation-scroll";
import type { PdfReadingAnchor } from "./pdf-reading-anchor";

type Sample = { source: number; pdf: PdfReadingAnchor };
type VerticalOffset = (point: PdfReadingAnchor) => number | null;
export type PdfScrollViewport = {
  source: ScrollViewportRange;
  pdf: ScrollViewportRange<PdfReadingAnchor>;
  verticalOffset: VerticalOffset;
};
export type PdfMapSpan = {
  from: PdfReadingAnchor;
  to: PdfReadingAnchor;
  fraction: number;
};
const normalize = (file: string) =>
  file.replace(/\\/g, "/").replace(/^\.\//, "");
const pdfOrder = (a: PdfReadingAnchor, b: PdfReadingAnchor) =>
  a.page - b.page || a.pdfY - b.pdfY;
const PDF_ROW_TOLERANCE = 2;

function firstAfter<T>(items: T[], isBefore: (item: T) => boolean) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (isBefore(items[mid])) low = mid + 1;
    else high = mid;
  }
  return low;
}

function findSpan(
  points: Sample[],
  isBefore: (sample: Sample) => boolean,
  viewport?: PdfScrollViewport,
): [Sample, Sample] {
  const at = firstAfter(points, isBefore);
  if (viewport) {
    const { source, pdf, verticalOffset } = viewport;
    const firstY = verticalOffset(pdf.interiorStart);
    const lastY = verticalOffset(pdf.interiorEnd);
    if (source.start < source.end && firstY != null && lastY != null) {
      const start = { source: source.start, pdf: pdf.start };
      const end = { source: source.end, pdf: pdf.end };
      if (!isBefore(start)) return [start, start];
      if (isBefore(end)) return [end, end];

      // A center match near either edge can put the follower outside its scroll range.
      const first = firstAfter(
        points,
        (sample) =>
          sample.source < source.interiorStart ||
          (verticalOffset(sample.pdf) ?? Infinity) < firstY,
      );
      const last = firstAfter(
        points,
        (sample) =>
          sample.source <= source.interiorEnd &&
          (verticalOffset(sample.pdf) ?? Infinity) <= lastY,
      );
      if (first >= last) return [start, end];
      return [
        at > first ? points[Math.min(at, last) - 1] : start,
        at < last ? points[Math.max(at, first)] : end,
      ];
    }
  }
  return [points[Math.max(0, at - 1)], points[Math.min(points.length - 1, at)]];
}

/** Keep the longest sequence that advances through both source and paper. */
function documentOrder(samples: Sample[]) {
  // Several nested SyncTeX boxes can describe the same printed row.
  samples.sort((a, b) => pdfOrder(a.pdf, b.pdf));
  let row: PdfReadingAnchor | undefined;
  for (const sample of samples) {
    const pdf = sample.pdf;
    if (
      row &&
      row.page === pdf.page &&
      pdf.pdfY - row.pdfY <= PDF_ROW_TOLERANCE
    )
      sample.pdf = { ...pdf, pdfY: row.pdfY };
    else row = pdf;
  }
  samples.sort((a, b) => a.source - b.source);

  const tails: number[] = [];
  const previous = new Int32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const pdf = samples[i].pdf;
    const slot = firstAfter(
      tails,
      (last) => pdfOrder(samples[last].pdf, pdf) < 0,
    );
    const tail = tails[slot];
    if (tail !== undefined && pdfOrder(samples[tail].pdf, pdf) === 0) continue;
    previous[i] = tails[slot - 1] ?? -1;
    tails[slot] = i;
  }
  const ordered: Sample[] = [];
  for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = previous[i])
    ordered.push(samples[i]);
  return ordered.reverse();
}

export async function indexPdfSourceMap(map: SynctexSourceMap) {
  const rows = new Map<string, Map<number, PdfReadingAnchor[]>>();
  for (let i = 0; i < map.boxes.length; i++) {
    const box = map.boxes[i];
    const pdfX = box.x + box.width / 2;
    const pdfY = box.y + box.height / 2;
    if (!(box.page > 0 && Number.isFinite(pdfX) && Number.isFinite(pdfY)))
      continue;
    for (const source of box.sources) {
      const file = map.inputs[source.tag];
      if (!file || source.line < 1) continue;
      const key = normalize(file);
      let lines = rows.get(key);
      if (!lines) rows.set(key, (lines = new Map()));
      let points = lines.get(source.line);
      if (!points) lines.set(source.line, (points = []));
      points.push({
        page: box.page,
        pdfX,
        pdfY,
      });
    }
    // Large maps are indexed once without monopolizing the renderer event loop.
    if (i > 0 && i % 4096 === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const files = new Map<string, Sample[]>();
  for (const [file, lines] of rows) {
    const samples: Sample[] = [];
    for (const [line, points] of lines) {
      points.sort(pdfOrder);
      const unique: PdfReadingAnchor[] = [];
      for (const point of points) {
        const previous = unique[unique.length - 1];
        if (
          !previous ||
          point.page !== previous.page ||
          point.pdfY - previous.pdfY > PDF_ROW_TOLERANCE
        )
          unique.push(point);
      }
      for (let i = 0; i < unique.length; i++) {
        samples.push({
          source: line + (i + 0.5) / unique.length,
          pdf: unique[i],
        });
      }
    }
    const ordered = documentOrder(samples);
    if (ordered.length > 1) files.set(file, ordered);
  }
  return {
    forward(
      file: string,
      coordinate: number,
      viewport?: PdfScrollViewport,
    ): PdfMapSpan | null {
      const points = files.get(normalize(file));
      if (!points) return null;
      const [from, to] = findSpan(
        points,
        (sample) => sample.source <= coordinate,
        viewport,
      );
      return {
        from: from.pdf,
        to: to.pdf,
        fraction:
          to === from
            ? 0
            : (coordinate - from.source) / (to.source - from.source),
      };
    },
    inverse(
      file: string,
      point: PdfReadingAnchor,
      verticalOffset: VerticalOffset,
      viewport?: PdfScrollViewport,
    ): number | null {
      const points = files.get(normalize(file));
      if (!points) return null;
      const current = verticalOffset(point);
      if (current == null) return null;
      const [from, to] = findSpan(
        points,
        (sample) => {
          const y = verticalOffset(sample.pdf);
          return y != null && y <= current;
        },
        viewport,
      );
      if (from === to) return from.source;
      const start = verticalOffset(from.pdf);
      const end = verticalOffset(to.pdf);
      if (start == null || end == null || end <= start) return null;
      const fraction = (current - start) / (end - start);
      return from.source + (to.source - from.source) * fraction;
    },
  };
}

/** Shared lazy load for comments and scrolling, owned by one compiled revision. */
export function createCompiledPdfMap(
  projectRoot: string,
  compilation?: PublishedCompilation,
) {
  let raw: ReturnType<typeof getSynctexSourceMap> | null = null;
  let pending: Promise<Awaited<
    ReturnType<typeof indexPdfSourceMap>
  > | null> | null = null;
  let ready: Awaited<ReturnType<typeof indexPdfSourceMap>> | null = null;
  const load = () => (raw ??= getSynctexSourceMap(projectRoot, compilation));
  return {
    load,
    get index() {
      return ready;
    },
    prepare() {
      return (pending ??= load().then(async (map) => {
        ready = map ? await indexPdfSourceMap(map) : null;
        return ready;
      }));
    },
  };
}
