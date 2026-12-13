import { RangeSet } from "@codemirror/state";
import { markdownTextOffsets } from "./markdown-comment-source";
import type { LiveTable } from "./markdown-live-table";
import {
  type DecorationSet,
  type EditorView,
  WidgetType,
} from "@codemirror/view";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { markdownPreviewRendering } from "./markdown-preview-rendering";

type WidgetKind =
  | "inline-math"
  | "display-math"
  | "html"
  | "inline-html"
  | "image"
  | "code"
  | "table"
  | "rule";

export class MarkdownWidgetRenderer {
  private readonly cache = new Map<string, string>();

  constructor(
    private readonly resolveImage: (
      source: string | undefined,
    ) => string | undefined,
  ) {}

  render(source: string, kind?: WidgetKind) {
    // Keep either end of a multiline inline fragment from becoming a flow fence
    // when the fragment is rendered outside its original paragraph.
    const guardInline = kind === "inline-math" && source.includes("\n");
    const inlinePrefix = "\u200b";
    const inlineSuffix = "\u200b$";
    const mode = kind === "html" ? "html" : guardInline ? "inline" : "fragment";
    const cacheKey = `${mode}:${source}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const html = renderToStaticMarkup(
      <ReactMarkdown
        {...markdownPreviewRendering(
          undefined,
          kind === "html" ? "html-widget" : "widget",
        )}
        components={{
          img: ({ node: _node, src, alt, ...props }) => (
            // The widget owns its image; avoid a separate preload in the fragment.
            <img
              {...props}
              alt={alt ?? ""}
              src={this.resolveImage(src)}
              loading="lazy"
            />
          ),
          a: ({ node: _node, href, ...props }) => (
            <a {...props} href={href} tabIndex={-1} data-markdown-link={href} />
          ),
        }}
      >
        {guardInline ? inlinePrefix + source + inlineSuffix : source}
      </ReactMarkdown>,
    );
    if (this.cache.size >= 200) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    const result = guardInline
      ? html
          .replace(`<p>${inlinePrefix}`, "<p>")
          .replace(`${inlineSuffix}</p>`, "</p>")
      : html;
    this.cache.set(cacheKey, result);
    return result;
  }

  inlineHtmlMark(opening: string, tagName: string) {
    const template = document.createElement("template");
    // Give raw inline tags a paragraph context, including opening tags which
    // CommonMark would read as a block if they were on a line by themselves.
    template.innerHTML = this.render(`x ${opening}x</${tagName}>`);
    const tag = template.content.querySelector("p")?.firstElementChild;
    if (tag?.localName !== tagName) return null;
    return {
      tagName,
      attributes: Object.fromEntries(
        Array.from(tag.attributes, ({ name, value }) => [name, value]),
      ),
    };
  }
}

export type MarkdownSourceSegment = {
  fragmentFrom: number;
  fragmentTo: number;
  sourceFrom: number;
};

type WidgetPlacement = {
  length: number;
  retained: boolean;
  segments?: readonly MarkdownSourceSegment[];
  container?: MarkdownMathContainer;
};

export type MarkdownMathContainer = {
  lists: number;
  quote: boolean;
  marker?: string;
};

const renderedWidgets = new WeakMap<HTMLElement, MarkdownRenderedWidget>();

export function markdownWidgetAtDOM(view: EditorView, element: HTMLElement) {
  const widget = renderedWidgets.get(element);
  if (!widget) return null;
  const { length, retained, segments } = widget.placement;
  // CodeMirror supplies the current decoration edge, even after document edits
  // or viewport changes. The widget supplies its span relative to that edge.
  const edge = view.posAtDOM(element);
  const from = retained ? edge - length : edge;
  return {
    from,
    to: from + length,
    kind: widget.kind,
    segments,
    source: widget.source,
  };
}

// Both comments and selections intersect rendered runs in source coordinates.
// Math is atomic, while escaped and formatted text can be selected in part.
function tableTextRange(
  text: HTMLElement,
  source: string,
  segments: readonly MarkdownSourceSegment[],
  left: number,
  right: number,
) {
  const math = text.dataset.markdownMathFrom;
  const pos = Number(math ?? text.dataset.commentStart);
  const segment = segments.find(
    (s) => s.fragmentFrom <= pos && pos < s.fragmentTo,
  );
  if (!segment) return;
  const delta = segment.sourceFrom - segment.fragmentFrom;
  const limit = Number(text.dataset.markdownMathTo ?? text.dataset.commentEnd);
  if (pos + delta >= right || limit + delta <= left) return;
  const offsets = math === undefined && markdownTextOffsets(text, source);
  if (!offsets) return { offsets, lo: 0, hi: 0 };
  const lo = offsets.findIndex((n) => n + delta >= left);
  const end = offsets.findIndex((n) => n + delta >= right);
  const hi = end < 0 ? offsets.length - 1 : end;
  if (lo >= 0 && lo < hi) return { offsets, lo, hi };
}

export function* tableSelectionRanges(view: EditorView) {
  for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(
    '[data-markdown-widget="table"]',
  )) {
    const widget = markdownWidgetAtDOM(view, dom);
    if (!widget?.segments) continue;
    for (const selection of view.state.selection.ranges) {
      const { from, to, empty } = selection;
      if (empty || from >= widget.to || to <= widget.from) continue;
      for (const text of dom.querySelectorAll<HTMLElement>(
        "[data-comment-start], [data-markdown-math-from]",
      )) {
        const run = tableTextRange(
          text,
          widget.source,
          widget.segments,
          from - widget.from,
          to - widget.from,
        );
        if (!run) continue;
        const range = dom.ownerDocument.createRange();
        if (run.offsets && text.firstChild instanceof Text) {
          range.setStart(text.firstChild, run.lo);
          range.setEnd(text.firstChild, run.hi);
        } else range.selectNodeContents(text);
        yield { range, selection, widget };
      }
    }
  }
}

type TableComments = {
  from: number;
  table: LiveTable;
  decorations: DecorationSet;
};

// Split source-mapped text at mark boundaries. Each run keeps its own
// fragment offsets so pointer mapping never counts superscript text.
function paintTable(
  view: EditorView,
  dom: HTMLElement,
  source: string,
  segments: readonly MarkdownSourceSegment[],
  { from, table, decorations }: TableComments,
) {
  const grid = dom.querySelector("table");
  if (!grid) return;
  const cells = table.rows.flatMap((row, r) =>
    row.cells.flatMap((cell, c) => {
      const td = grid.rows[r]?.cells[c];
      return td ? [{ td, start: cell.from - from, end: cell.to - from }] : [];
    }),
  );
  const ends = new Map<string, Node>();
  const mark = (
    node: Node,
    spec: { class: string; attributes: Record<string, string> },
  ) => {
    const el = dom.ownerDocument.createElement("span");
    el.className = spec.class;
    for (const [key, value] of Object.entries(spec.attributes))
      el.setAttribute(key, value);
    node.parentNode!.insertBefore(el, node);
    el.append(node);
    ends.set(spec.attributes["data-inline-comment-id"], el);
    return el;
  };
  for (const { td, start, end } of cells) {
    if (start === end) continue;
    decorations.between(start, end, (a, b, value) => {
      const left = Math.max(a, start),
        right = Math.min(b, end);
      if (left >= right) return;
      let painted = false;
      for (const text of td.querySelectorAll<HTMLElement>(
        "[data-comment-start], [data-markdown-math-from]",
      )) {
        const runRange = tableTextRange(text, source, segments, left, right);
        if (!runRange) continue;
        const { offsets, lo, hi } = runRange;
        if (!offsets) {
          mark(text, value.spec);
          painted = true;
          continue;
        }
        const content = text.textContent ?? "";
        const run = (l: number, h: number) => {
          const el = text.cloneNode(false) as HTMLElement;
          el.dataset.commentStart = String(offsets[l]);
          el.dataset.commentEnd = String(offsets[h]);
          el.textContent = content.slice(l, h);
          return el;
        };
        const endIndex = hi;
        if (lo > 0) text.before(run(0, lo));
        if (endIndex < content.length)
          text.after(run(endIndex, content.length));
        const middle = run(lo, endIndex);
        text.replaceWith(middle);
        mark(middle, value.spec);
        painted = true;
      }
      if (!painted) {
        const edge = dom.ownerDocument.createTextNode("\u200b");
        td.append(edge);
        mark(edge, value.spec).classList.add("md-live-comment-edge");
      }
    });
  }
  for (let it = decorations.iter(); it.value; it.next()) {
    const badge = it.value.spec.widget;
    if (!badge) continue;
    const endpoint = ends.get(badge.commentId);
    const button = badge.toDOM(view);
    if (endpoint)
      endpoint.parentNode!.insertBefore(button, endpoint.nextSibling);
    else
      (
        cells.find((cell) => cell.end >= it.from) ?? cells[cells.length - 1]
      )?.td.append(button);
  }
}

export class MarkdownRenderedWidget extends WidgetType {
  constructor(
    readonly kind: WidgetKind,
    readonly source: string,
    readonly renderer: MarkdownWidgetRenderer,
    readonly lineCount: number,
    readonly block: boolean,
    readonly placement: WidgetPlacement,
    readonly comments?: TableComments,
  ) {
    super();
  }

  private sameRendering(other: MarkdownRenderedWidget) {
    return (
      this.kind === other.kind &&
      ((!this.comments && !other.comments) ||
        (!!this.comments &&
          !!other.comments &&
          RangeSet.eq(
            [this.comments.decorations],
            [other.comments.decorations],
          ))) &&
      this.block === other.block &&
      this.renderer === other.renderer &&
      this.source === other.source
    );
  }

  eq(other: MarkdownRenderedWidget) {
    return (
      this.sameRendering(other) &&
      this.placement.length === other.placement.length &&
      this.placement.retained === other.placement.retained &&
      this.placement.container?.lists === other.placement.container?.lists &&
      this.placement.container?.quote === other.placement.container?.quote &&
      this.placement.container?.marker === other.placement.container?.marker &&
      this.placement.segments?.length === other.placement.segments?.length &&
      (!this.placement.segments ||
        this.placement.segments.every((row, index) => {
          const previous = other.placement.segments?.[index];
          return (
            previous &&
            row.sourceFrom === previous.sourceFrom &&
            row.fragmentFrom === previous.fragmentFrom &&
            row.fragmentTo === previous.fragmentTo
          );
        }))
    );
  }

  private setPlacement(element: HTMLElement) {
    renderedWidgets.set(element, this);
    if (this.placement.retained) element.dataset.markdownResult = "retained";
    else delete element.dataset.markdownResult;
    const container = this.placement.container;
    element.classList.toggle("md-live-display-container", !!container);
    element.classList.toggle("md-live-quote", !!container?.quote);
    if (container)
      element.style.setProperty(
        "--md-live-display-lists",
        String(container.lists),
      );
    else element.style.removeProperty("--md-live-display-lists");
    if (container?.marker) element.dataset.listMarker = container.marker;
    else delete element.dataset.listMarker;
  }

  updateDOM(element: HTMLElement) {
    const previous = renderedWidgets.get(element);
    if (!previous || !this.sameRendering(previous)) return false;
    this.setPlacement(element);
    return true;
  }

  get estimatedHeight() {
    if (this.kind === "display-math") return 50;
    if (this.kind === "code") return 32 + 22 * this.lineCount;
    if (this.kind === "table" || this.kind === "html")
      return 38 * Math.max(1, this.lineCount - 1);
    return -1;
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const inline = !this.block;
    const dom = doc.createElement(inline ? "span" : "div");
    dom.className = inline ? "md-live-inline-widget" : "md-live-block-widget";
    dom.dataset.markdownWidget = this.kind;
    this.setPlacement(dom);
    const template = doc.createElement("template");
    template.innerHTML = this.renderer.render(this.source, this.kind);
    const paragraph = inline && template.content.querySelector("p");
    if (paragraph) {
      dom.append(
        ...paragraph.childNodes,
        ...template.content.querySelectorAll("style"),
      );
    } else {
      dom.append(template.content);
    }
    if (this.comments)
      paintTable(
        view,
        dom,
        this.source,
        this.placement.segments ?? [],
        this.comments,
      );
    return dom;
  }

  ignoreEvent() {
    // Let CodeMirror handle pointer selection through the widget.
    return false;
  }
}
