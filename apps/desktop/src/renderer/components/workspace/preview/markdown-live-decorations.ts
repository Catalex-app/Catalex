import { getSearchQuery, setSearchQuery } from "@codemirror/search";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorSelection,
  type EditorState,
  Facet,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { defaultUrlTransform } from "react-markdown";
import { markdownCodeTokens } from "@/lib/markdown-code-highlighting";
import { markdownLiveHtml } from "./markdown-live-html";
import { tableAt } from "./markdown-live-table";
import {
  cellCommentDecorations,
  commentTableRanges,
  readCommentDocument,
} from "../editor/inline-comments";
import {
  MarkdownRenderedWidget,
  type MarkdownMathContainer,
  type MarkdownSourceSegment,
  type MarkdownWidgetRenderer,
} from "./markdown-live-widgets";

const mathFence = /^([$]{2,})[^$]*$/;

export const liveMarkdownLanguage = markdown({
  base: markdownLanguage,
  pasteURLAsLink: false,
  extensions: {
    defineNodes: [
      "InlineMath",
      "MathLine",
      { name: "DisplayMath", block: true },
    ],
    parseInline: [
      {
        name: "InlineMath",
        parse(context, next, from) {
          if (next !== 36 || context.char(from - 1) === 36) return -1;
          let content = from + 1;
          while (context.char(content) === 36) content++;
          const delimiterLength = content - from;
          for (let position = content; position < context.end; position++) {
            if (context.char(position) !== 36) continue;
            const start = position;
            while (context.char(position + 1) === 36) position++;
            if (position - start + 1 === delimiterLength)
              return context.addElement(
                context.elt("InlineMath", from, position + 1),
              );
          }
          return -1;
        },
      },
    ],
    parseBlock: [
      {
        name: "DisplayMath",
        before: "FencedCode",
        // A remark-math flow fence can interrupt a paragraph.
        endLeaf(_context, line) {
          return mathFence.test(line.text.slice(line.pos));
        },
        parse(context, line) {
          const opening = mathFence.exec(line.text.slice(line.pos));
          if (!opening || line.indent - line.baseIndent >= 4) return false;
          const from = context.lineStart + line.basePos;
          const rows = [];
          // Use the same continuation check as Lezer's FencedCode. nextLine
          // resolves how many containers continue on the new line.
          const containerLine = line as typeof line & { depth: number };
          do {
            rows.push(
              context.elt(
                "MathLine",
                context.lineStart + line.basePos,
                context.lineStart + line.text.length,
              ),
            );
            const closing = /^([$]+)[ \t]*$/.exec(line.text.slice(line.pos));
            if (
              rows.length > 1 &&
              line.indent - line.baseIndent < 4 &&
              closing &&
              closing[1].length >= opening[1].length
            ) {
              context.nextLine();
              break;
            }
          } while (context.nextLine() && containerLine.depth >= context.depth);
          context.addElement(
            context.elt("DisplayMath", from, context.prevLineEnd(), rows),
          );
          return true;
        },
      },
    ],
  },
});

type Span = { from: number; to: number };
type MarkdownFormula = Span & { block: boolean; source?: string };
export type MarkdownWidgetSpan = Span & {
  kind: MarkdownRenderedWidget["kind"];
  block: boolean;
};

export const markdownWidgetRenderer = Facet.define<
  MarkdownWidgetRenderer,
  MarkdownWidgetRenderer | undefined
>({ combine: (renderers) => renderers[0] });

export function selectionTouches(selection: EditorSelection, span: Span) {
  return selection.ranges.some(
    ({ from, to }) => from <= span.to && to >= span.from,
  );
}

type Marker = {
  table?: boolean;
  hidden: Range<Decoration>;
  shown: Range<Decoration> | null;
  reveal: Span;
  shownSource?: Range<Decoration>;
};

const inlineMathSource = Decoration.mark({
  class: "md-live-raw md-live-edit-inline-math",
});
const inlineImageSource = Decoration.mark({
  class: "md-live-raw md-live-edit-inline-image",
  inclusiveEnd: true,
});

class MarkdownMarker extends WidgetType {
  constructor(
    readonly kind: "list" | "rule",
    readonly task?: { offset: number; checked: boolean },
  ) {
    super();
  }

  eq(other: MarkdownMarker) {
    return (
      this.kind === other.kind &&
      this.task?.checked === other.task?.checked &&
      this.task?.offset === other.task?.offset
    );
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const task = this.task;
    if (task) {
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "md-live-checkbox";
      checkbox.checked = task.checked;
      checkbox.setAttribute("aria-label", "Markdown task");
      checkbox.addEventListener("mousedown", (event) => event.preventDefault());
      checkbox.addEventListener("click", () => {
        const from = view.posAtDOM(checkbox) + task.offset;
        const value = view.state.sliceDoc(from, from + 1);
        if (/^[ xX]$/.test(value)) {
          view.dispatch({
            changes: { from, to: from + 1, insert: task.checked ? " " : "x" },
            userEvent: "input.task",
          });
        }
      });
      return checkbox;
    }

    const span = doc.createElement("span");
    span.className =
      this.kind === "list" ? "md-live-list-marker" : "md-live-rule";
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  ignoreEvent() {
    return !!this.task;
  }
}

const inlineClasses: Readonly<
  Record<string, { class: string; tagName: string }>
> = {
  Emphasis: { tagName: "em", class: "md-live-emphasis" },
  StrongEmphasis: { tagName: "strong", class: "md-live-strong" },
  Strikethrough: { tagName: "del", class: "md-live-strike" },
  InlineCode: { tagName: "code", class: "md-live-inline-code" },
};

const rawNodes = new Set([
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
  "LinkReference",
]);

function metadataEnd(state: EditorState) {
  const opening = /^\uFEFF?(---|\+\+\+)[ \t]*$/.exec(state.doc.line(1).text);
  if (!opening) return 0;
  const yaml = opening[1] === "---";
  for (let number = 2; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    if ((yaml ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/).test(line.text))
      return line.to;
  }
  return 0;
}

function linkLabel(text: string) {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function linkUrl(text: string) {
  return text.replace(/^<(.*)>$/, "$1").replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function listMarkerLabel(symbol: string) {
  return symbol.length === 1 ? "•" : symbol.replace(/\)$/, ".");
}

function buildMarkdownDecorations(state: EditorState) {
  const doc = state.doc;
  const tree = syntaxTree(state);
  const fixed: Range<Decoration>[] = [];
  const markers: Marker[] = [];
  const quoteLines = new Set<number>();
  const listLines = new Set<number>();
  const displayStarts = new Set<number>();
  const codeLines = new Set<number>();
  const renderedWidgets: MarkdownWidgetSpan[] = [];
  const formulas: MarkdownFormula[] = [];
  const renderer = state.facet(markdownWidgetRenderer);
  const definitions = new Map<string, string>();
  const referenceSources: string[] = [];
  const htmlBlocks: Span[] = [];
  const htmlTags = new Map<number, Span>();
  const endOfMetadata = metadataEnd(state);
  const text = ({ from, to }: Span) => state.sliceDoc(from, to);
  const mark = ({ from, to }: Span, className: string) => {
    if (from < to)
      fixed.push(Decoration.mark({ class: className }).range(from, to));
  };
  const lineStyle = (
    position: number,
    className: string,
    attributes?: Record<string, string>,
  ) => {
    const from = doc.lineAt(position).from;
    fixed.push(Decoration.line({ class: className, attributes }).range(from));
  };
  const marker = ({ from, to }: Span, reveal: Span, widget?: WidgetType) => {
    if (from >= to) return;
    markers.push({
      hidden: Decoration.replace({ widget }).range(from, to),
      shown: Decoration.mark({ class: "md-live-syntax" }).range(from, to),
      reveal: { from: reveal.from, to: reveal.to },
    });
  };
  const afterSpace = (position: number, limit: number) =>
    position +
    (/^[ \t]*/.exec(state.sliceDoc(position, limit))?.[0].length ?? 0);
  const sourceBlock = (span: Span) => {
    mark(span, "md-live-raw");
    const first = doc.lineAt(span.from).number;
    const last = doc.lineAt(span.to).number;
    for (let number = first; number <= last; number++)
      lineStyle(
        doc.line(number).from,
        number === first
          ? "md-live-source-line md-live-source-start"
          : "md-live-source-line",
      );
  };

  const rendered = (
    span: Span,
    kind: ConstructorParameters<typeof MarkdownRenderedWidget>[0],
    source: string,
    block = false,
    segments?: MarkdownSourceSegment[],
    container?: MarkdownMathContainer,
  ) => {
    if (!renderer) return false;
    const retainResult = kind === "image";
    const lineCount =
      doc.lineAt(span.to).number - doc.lineAt(span.from).number + 1;
    const widget = (retained: boolean) =>
      new MarkdownRenderedWidget(kind, source, renderer, lineCount, block, {
        length: span.to - span.from,
        retained,
        segments,
        container,
      });
    markers.push({
      table: kind === "table",
      hidden: Decoration.replace({ block, widget: widget(false) }).range(
        span.from,
        span.to,
      ),
      shown: retainResult
        ? Decoration.widget({
            block,
            side: block ? 1 : -1,
            widget: widget(true),
          }).range(span.to)
        : kind === "inline-math"
          ? inlineMathSource.range(span.from, span.to)
          : kind === "inline-html"
            ? Decoration.mark({ class: "md-live-raw" }).range(
                span.from,
                span.to,
              )
            : null,
      shownSource:
        kind === "image" && !block
          ? inlineImageSource.range(span.from, span.to)
          : undefined,
      reveal: { from: span.from, to: span.to },
    });
    renderedWidgets.push({ ...span, kind, block });
    return true;
  };

  if (endOfMetadata) mark({ from: 0, to: endOfMetadata }, "md-live-raw");

  tree.iterate({
    enter(node) {
      if (node.from < endOfMetadata) return;
      if (node.name === "DisplayMath")
        displayStarts.add(doc.lineAt(node.from).from);
      if (renderer && node.name === "HTMLBlock" && node.node.parent?.type.isTop)
        htmlBlocks.push({ from: node.from, to: node.to });
      if (renderer && node.name === "HTMLTag")
        htmlTags.set(node.from, { from: node.from, to: node.to });
      if (node.name !== "LinkReference") return;
      const label = node.node.getChild("LinkLabel");
      const url = node.node.getChild("URL");
      if (label && url) {
        const key = linkLabel(state.sliceDoc(label.from + 1, label.to - 1));
        if (!definitions.has(key)) {
          definitions.set(key, linkUrl(text(url)));
          referenceSources.push(text(node));
        }
      }
    },
  });

  const references = referenceSources.length
    ? `\n\n${referenceSources.join("\n")}`
    : "";
  const html = markdownLiveHtml(state, htmlBlocks, htmlTags);
  const htmlClosings = new Set<number>();
  let htmlThrough = -1;
  tree.iterate({
    enter(node) {
      const { name, from, to } = node;
      if (node.type.isTop) return;
      if (to <= endOfMetadata) return false;
      if (from < endOfMetadata) return;
      if (from < htmlThrough) return false;
      if (name === "HTMLBlock") {
        const end = html.blockEnds.get(from);
        if (end !== undefined) {
          const span = { from: doc.lineAt(from).from, to: end };
          sourceBlock(span);
          rendered(span, "html", text(span) + references, true);
          htmlThrough = end;
          return false;
        }
      } else if (name === "HTMLTag") {
        if (htmlClosings.has(from)) return false;
        const element = html.inline.get(from);
        if (element?.close) {
          const attributes = renderer?.inlineHtmlMark(
            text(node),
            element.tagName,
          );
          if (attributes) {
            const { close } = element;
            const span = { from, to: close.to };
            if (to < close.from)
              fixed.push(Decoration.mark(attributes).range(to, close.from));
            marker(node, span);
            marker(close, span);
            htmlClosings.add(close.from);
            return false;
          }
        } else if (element && rendered(node, "inline-html", text(node))) {
          return false;
        }
      }
      if (["InlineMath", "DisplayMath", "Image", "Table"].includes(name)) {
        const imageOnOwnLine =
          name === "Image" &&
          !state.sliceDoc(doc.lineAt(from).from, from).trim() &&
          !state.sliceDoc(to, doc.lineAt(to).to).trim();
        const block =
          name === "DisplayMath" || name === "Table" || imageOnOwnLine;
        const kind =
          name === "DisplayMath"
            ? "display-math"
            : name === "InlineMath"
              ? "inline-math"
              : name === "Table"
                ? "table"
                : "image";
        const span = block
          ? { from: doc.lineAt(from).from, to: doc.lineAt(to).to }
          : { from, to };
        let fragment = text(node);
        let segments: MarkdownSourceSegment[] | undefined;
        let container: MarkdownMathContainer | undefined;
        if (name === "DisplayMath") {
          let lists = 0;
          let quote = false;
          let itemMarker: string | undefined;
          const first = doc.lineAt(from);
          for (let parent = node.node.parent; parent; parent = parent.parent) {
            if (parent.name === "ListItem") {
              lists++;
              const list = parent.getChild("ListMark");
              if (list && list.from >= first.from)
                itemMarker = listMarkerLabel(text(list));
            }
            if (parent.name === "Blockquote") quote = true;
          }
          if (lists || quote) container = { lists, quote, marker: itemMarker };

          // Each row starts at its container's content edge. Keep the offsets
          // so a click in the rendered TeX lands in the original document.
          const rows = node.node.getChildren("MathLine");
          let offset = 0;
          segments = rows.map((row) => {
            const fragmentFrom = offset;
            const fragmentTo = offset + row.to - row.from;
            offset = fragmentTo + 1;
            if (container) {
              const line = doc.lineAt(row.from);
              mark({ from: line.from, to: row.from }, "md-live-display-prefix");
              lineStyle(line.from, "md-live-display-container", {
                style: `--md-live-display-lists:${lists}`,
              });
            }
            return {
              fragmentFrom,
              fragmentTo,
              sourceFrom: row.from - span.from,
            };
          });
          fragment = rows.map(text).join("\n");
          formulas.push({ from, to, block, source: fragment });
        } else if (name === "InlineMath") {
          formulas.push({ from, to, block });
        }
        if (name === "Table") {
          node.node.cursor().iterate((cell) => {
            if (cell.name === "InlineMath")
              formulas.push({ from: cell.from, to: cell.to, block: false });
          });
          // Strip list/quote prefixes for rendering, while retaining the mapping
          // from positions in that fragment to the original document rows.
          const rows = ["TableHeader", "TableDelimiter", "TableRow"].flatMap(
            (part) => node.node.getChildren(part),
          );
          let offset = 0;
          segments = rows.map((row) => {
            const fragmentFrom = offset;
            const fragmentTo = offset + row.to - row.from;
            offset = fragmentTo + 1;
            return {
              fragmentFrom,
              fragmentTo,
              sourceFrom: row.from - span.from,
            };
          });
          fragment = rows.map(text).join("\n") + references;
        } else if (name === "Image" && !node.node.getChild("URL")) {
          fragment += references;
        }
        if (block) sourceBlock(node);
        if (
          !rendered(span, kind, fragment, block, segments, container) &&
          !block
        )
          mark(node, "md-live-raw");
        return false;
      }
      if (
        rawNodes.has(name) ||
        (name === "Link" && state.sliceDoc(from, from + 2) === "[^")
      ) {
        mark(node, "md-live-raw");
        return false;
      }

      const level = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (level) {
        const setext = level[1] === "Setext";
        const underline = setext ? node.node.getChild("HeaderMark") : null;
        const last = doc.lineAt(underline ? underline.from - 1 : to);
        for (
          let number = doc.lineAt(from).number;
          number <= last.number;
          number++
        )
          lineStyle(
            doc.line(number).from,
            `md-live-heading md-live-h${level[2]}`,
          );
        for (const child of node.node.getChildren("HeaderMark")) {
          const span = setext
            ? child
            : child.from === from
              ? { from: child.from, to: afterSpace(child.to, to) }
              : {
                  from:
                    child.from -
                    (/[ \t]+$/.exec(state.sliceDoc(from, child.from))?.[0]
                      .length ?? 0),
                  to: child.to,
                };
          marker(span, node);
        }
        return;
      }

      if (name === "Blockquote") {
        for (
          let number = doc.lineAt(from).number;
          number <= doc.lineAt(to).number;
          number++
        ) {
          const line = doc.line(number);
          if (quoteLines.has(line.from)) continue;
          quoteLines.add(line.from);
          lineStyle(line.from, "md-live-quote");
        }
      } else if (name === "QuoteMark") {
        const line = doc.lineAt(from);
        // The display source already positions the full prefix in its gutter.
        if (displayStarts.has(line.from)) return;
        marker(
          { from, to: to + Number(/[ \t]/.test(state.sliceDoc(to, to + 1))) },
          line,
        );
      } else if (name === "ListItem") {
        const list = node.node.getChild("ListMark");
        if (!list) return;
        const line = doc.lineAt(list.from);
        listLines.add(line.from);
        const task = node.node.getChild("Task")?.getChild("TaskMarker");
        if (displayStarts.has(line.from)) return;
        const kinds: ("bullet" | "ordered")[] = [];
        for (let parent = node.node.parent; parent; parent = parent.parent) {
          if (parent.name === "BulletList") kinds.unshift("bullet");
          if (parent.name === "OrderedList") kinds.unshift("ordered");
        }
        const depth = kinds.length;
        const kind = kinds[depth - 1];
        const number = kind === "ordered" ? parseInt(text(list), 10) : 0;
        lineStyle(line.from, "md-live-list-line", {
          "data-list-kind": kind,
          "data-list-depth": String(Math.min(depth, 3)),
          ...(task && { "data-list-task": "" }),
          style: `--md-live-item-indent:${depth * 2}em;--md-live-item-number:${number}`,
        });
        const from = text({ from: line.from, to: list.from }).trim()
          ? list.from
          : line.from;
        marker(
          { from, to: task?.to ?? afterSpace(list.to, line.to) },
          line,
          task
            ? new MarkdownMarker("list", {
                offset: task.from - from + 1,
                checked: /[xX]/.test(text(task)),
              })
            : new MarkdownMarker("list"),
        );
      } else if (name === "HorizontalRule") {
        if (
          !rendered(
            { from: doc.lineAt(from).from, to },
            "rule",
            text(node),
            true,
          )
        )
          marker(node, doc.lineAt(from), new MarkdownMarker("rule"));
      } else if (name === "FencedCode" || name === "CodeBlock") {
        const first = doc.lineAt(from);
        const last = doc.lineAt(to);
        const codeText = node.node.getChildren("CodeText");
        const topLevel = node.node.parent?.type.isTop;
        // CommonMark removes the opening fence's indentation from each
        // rendered code line. Track that prefix in the source offsets.
        const indent =
          topLevel && name === "FencedCode" ? from - first.from : 0;
        let offsetInFragment = 0;
        const segments: MarkdownSourceSegment[] = [];
        const code = codeText
          .map((part) => {
            const raw = text(part);
            let sourceFrom = part.from - first.from;
            for (const line of indent
              ? (raw.match(/[^\n]*\n|[^\n]+/g) ?? [])
              : [raw]) {
              const skip = indent
                ? Math.min(indent, /^ */.exec(line)![0].length)
                : 0;
              const fragmentFrom = offsetInFragment;
              offsetInFragment += line.length - skip;
              segments.push({
                fragmentFrom,
                fragmentTo: offsetInFragment,
                sourceFrom: sourceFrom + skip,
              });
              sourceFrom += line.length;
            }
            return raw;
          })
          .join("");
        const info = node.node.getChild("CodeInfo");
        const language = info ? text(info).trim().split(/\s+/, 1)[0] : "";
        let fragment = state.sliceDoc(first.from, to);
        if (!topLevel) {
          let fenceSize = 3;
          for (const run of code.matchAll(/~+/g))
            fenceSize = Math.max(fenceSize, run[0].length + 1);
          const fence = "~".repeat(fenceSize);
          fragment = `${fence}${language}\n${code}${code.endsWith("\n") ? "" : "\n"}${fence}`;
        }
        const closed = rendered(
          { from: first.from, to },
          "code",
          fragment,
          true,
          segments,
        );
        if (!closed) {
          for (const fence of node.node.getChildren("CodeMark")) {
            markers.push({
              hidden: Decoration.mark({ class: "md-live-syntax" }).range(
                fence.from,
                doc.lineAt(fence.from).to,
              ),
              shown: null,
              reveal: { from, to },
            });
          }
        }
        for (let number = first.number; number <= last.number; number++) {
          const line = doc.line(number);
          codeLines.add(line.from);
          lineStyle(
            line.from,
            [
              "md-live-code",
              number === first.number ? "md-live-code-start" : "",
              number === last.number ? "md-live-code-end" : "",
            ].join(" "),
          );
        }
        for (const fence of node.node.getChildren("CodeMark"))
          mark(
            { from: fence.from, to: doc.lineAt(fence.from).to },
            "md-live-fence",
          );
        const tokens = markdownCodeTokens(code, language);
        let offset = 0;
        for (const part of codeText) {
          const end = offset + part.to - part.from;
          for (const token of tokens) {
            const start = Math.max(offset, token.from);
            const stop = Math.min(end, token.to);
            if (start < stop)
              mark(
                {
                  from: part.from + start - offset,
                  to: part.from + stop - offset,
                },
                token.classes,
              );
          }
          offset = end;
        }
        return false;
      } else if (
        name === "Link" ||
        name === "Autolink" ||
        (name === "URL" &&
          node.node.parent?.name !== "Link" &&
          node.node.parent?.name !== "Autolink")
      ) {
        const marks = node.node.getChildren("LinkMark");
        const label =
          marks.length >= 2 ? { from: marks[0].to, to: marks[1].from } : node;
        const urlNode = node.node.getChild("URL");
        const reference = node.node.getChild("LinkLabel");
        const key =
          reference && reference.to - reference.from > 2
            ? state.sliceDoc(reference.from + 1, reference.to - 1)
            : text(label);
        let url =
          urlNode || name === "URL"
            ? linkUrl(text(urlNode ?? node))
            : definitions.get(linkLabel(key));
        if (!url || label.from === label.to) return;
        if (
          (name === "Autolink" || name === "URL") &&
          /^[^:/]+@[^:/]+$/.test(url)
        )
          url = `mailto:${url}`;
        if (name === "URL" && url.startsWith("www.")) url = `https://${url}`;
        fixed.push(
          Decoration.mark({
            tagName: "a",
            class: "md-live-link",
            attributes: {
              href: defaultUrlTransform(url) || "#",
              tabindex: "-1",
              "data-markdown-link": url,
            },
          }).range(label.from, label.to),
        );
        marker({ from, to: label.from }, node);
        marker({ from: label.to, to }, node);
      } else if (inlineClasses[name]) {
        const delimiters = node.node.getChildren(
          name === "InlineCode"
            ? "CodeMark"
            : name === "Strikethrough"
              ? "StrikethroughMark"
              : "EmphasisMark",
        );
        if (delimiters.length !== 2) return;
        const content = { from: delimiters[0].to, to: delimiters[1].from };
        if (content.to > content.from)
          fixed.push(
            Decoration.mark(inlineClasses[name]).range(
              content.from,
              content.to,
            ),
          );
        for (const delimiter of delimiters) marker(delimiter, node);
      }
    },
  });
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    if (!line.length && !codeLines.has(line.from))
      lineStyle(line.from, "md-live-blank");
    if (
      listLines.has(line.from) &&
      number > 1 &&
      listLines.has(doc.line(number - 1).from)
    )
      lineStyle(line.from, "md-live-list-following");
  }
  return { tree, fixed, markers, renderedWidgets, formulas };
}

const focusChanged = StateEffect.define<boolean>();
export const showTableSource = StateEffect.define<Span>();
export const freezeMarkdownReveal = StateEffect.define<boolean>();

function findMatches(state: EditorState) {
  const query = getSearchQuery(state);
  const matches: Span[] = [];
  if (query.valid) {
    const cursor = query.getCursor(state);
    for (let step = cursor.next(); !step.done; step = cursor.next())
      matches.push(step.value);
  }
  return matches;
}

// Find results are ordered and non-overlapping, even when markers are nested.
function intersects(matches: Span[], span: Span) {
  let low = 0,
    high = matches.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (matches[mid].to <= span.from) low = mid + 1;
    else high = mid;
  }
  return low < matches.length && matches[low].from < span.to;
}

function drawMarkdown(
  plan: ReturnType<typeof buildMarkdownDecorations>,
  selection: EditorSelection,
  focused: boolean,
  state: EditorState,
  matches: Span[],
  rawTable: Span | null = null,
) {
  const comments = readCommentDocument(state)?.comments ?? [];
  const ranges = [...plan.fixed];
  for (const marker of plan.markers) {
    // A table paints the outer selection on its rendered cells. Only Find
    // and an explicit source request need to replace the grid with Markdown.
    const open =
      intersects(matches, marker.reveal) ||
      (marker.table
        ? rawTable?.from === marker.reveal.from
        : ((focused || !selection.main.empty) &&
            selectionTouches(selection, marker.reveal)) ||
          comments.some(
            (c) =>
              !c.resolved &&
              c.from < marker.hidden.to &&
              c.to > marker.hidden.from,
          ));
    const range = open ? marker.shown : marker.hidden;
    if (range && marker.table && !open) {
      const { from, to, value } = range;
      const decorations = cellCommentDecorations(state, from, to);
      const table = decorations.size && tableAt(state, from);
      if (table) {
        const widget: MarkdownRenderedWidget = value.spec.widget;
        ranges.push(
          Decoration.replace({
            block: true,
            widget: new MarkdownRenderedWidget(
              widget.kind,
              widget.source,
              widget.renderer,
              widget.lineCount,
              widget.block,
              widget.placement,
              { from, table, decorations },
            ),
          }).range(from, to),
        );
        continue;
      }
    }
    if (range) ranges.push(range);
    if (open && marker.shownSource) ranges.push(marker.shownSource);
  }
  return Decoration.set(ranges, true);
}

export const markdownLiveDecorations = StateField.define({
  create(state) {
    const plan = buildMarkdownDecorations(state);
    const matches = findMatches(state);
    return {
      plan,
      focused: false,
      pointer: false,
      matches,
      rawTable: null as Span | null,
      revealedSelection: state.selection,
      revealedFocus: false,
      decorations: drawMarkdown(plan, state.selection, false, state, matches),
    };
  },
  update(previous, transaction) {
    const state = transaction.state;
    const plan =
      transaction.docChanged ||
      syntaxTree(state) !== previous.plan.tree ||
      state.facet(markdownWidgetRenderer) !==
        transaction.startState.facet(markdownWidgetRenderer)
        ? buildMarkdownDecorations(state)
        : previous.plan;
    const focusEffect = transaction.effects.find((effect) =>
      effect.is(focusChanged),
    );
    const focused = focusEffect?.is(focusChanged)
      ? focusEffect.value
      : previous.focused;
    let pointer = previous.pointer;
    for (const effect of transaction.effects)
      if (effect.is(freezeMarkdownReveal)) pointer = effect.value;
    const matches =
      transaction.docChanged ||
      transaction.effects.some((effect) => effect.is(setSearchQuery))
        ? findMatches(state)
        : previous.matches;
    let rawTable = previous.rawTable;
    if (rawTable && transaction.docChanged) {
      const start = transaction.changes.mapPos(rawTable.from, -1);
      // A newline at the end can move the caret outside the parsed table.
      // Only fall back to the mapped span while the syntax is incomplete.
      rawTable = plan.renderedWidgets.find(
        (widget) => widget.kind === "table" && widget.from === start,
      ) ?? { from: start, to: transaction.changes.mapPos(rawTable.to, 1) };
    }
    for (const effect of transaction.effects)
      if (effect.is(showTableSource)) rawTable = effect.value;
    if (
      rawTable &&
      !pointer &&
      (state.selection.main.from < rawTable.from ||
        state.selection.main.to > rawTable.to)
    )
      rawTable = null;
    const changed =
      rawTable !== previous.rawTable ||
      matches !== previous.matches ||
      readCommentDocument(state) !==
        readCommentDocument(transaction.startState);
    if (pointer) {
      // Map the frozen selection so replacements cannot cover unrelated new text.
      const revealedSelection = previous.revealedSelection.map(
        transaction.changes,
      );
      return {
        ...previous,
        plan,
        focused,
        pointer,
        matches,
        rawTable,
        revealedSelection,
        decorations:
          !changed && plan === previous.plan
            ? previous.decorations
            : drawMarkdown(
                plan,
                revealedSelection,
                previous.revealedFocus,
                state,
                matches,
                rawTable,
              ),
      };
    }
    if (
      !previous.pointer &&
      !changed &&
      plan === previous.plan &&
      !transaction.selection &&
      focused === previous.focused
    )
      return previous;
    return {
      plan,
      focused,
      pointer,
      matches,
      rawTable,
      revealedSelection: state.selection,
      revealedFocus: focused,
      decorations: drawMarkdown(
        plan,
        state.selection,
        focused,
        state,
        matches,
        rawTable,
      ),
    };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    commentTableRanges.from(field, ({ decorations, plan }) => {
      if (!plan.renderedWidgets.some((w) => w.kind === "table")) return [];
      const tables: Span[] = [];
      for (let iter = decorations.iter(); iter.value; iter.next())
        if (iter.value.spec.widget?.kind === "table")
          tables.push({ from: iter.from, to: iter.to });
      return tables;
    }),
    EditorView.focusChangeEffect.of((_, focused) => focusChanged.of(focused)),
  ],
});
