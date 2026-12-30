import { markdownLanguage } from "@codemirror/lang-markdown";
import { useEffect, useMemo, useState } from "react";

type MarkdownSyntaxNode = ReturnType<
  ReturnType<typeof markdownLanguage.parser.parse>["resolve"]
>;

export interface OutlineItem {
  level: number;
  number: string;
  title: string;
  line: number;
}

export type DocumentOutlineFormat = "latex" | "markdown";

interface DocumentOutline {
  items: OutlineItem[];
  positions: Array<{ line: number; offset: number }>;
}

/** Preview and outline follow edits on pause, but never show a previous file on reveal. */
export function useVisibleDocumentSource(
  content: string | undefined,
  documentKey: string,
  visible: boolean,
  immediate = false,
) {
  // Selecting a file can precede its first read from disk.
  const key = !visible ? null : content === undefined ? undefined : documentKey;
  const source = content ?? "";
  const [snapshot, setSnapshot] = useState({
    key,
    source: visible ? source : "",
  });
  // Reset during render so the first frame after a switch has the right offsets.
  const reset =
    key !== snapshot.key ||
    (visible && immediate && source !== snapshot.source);
  if (reset) {
    setSnapshot({ key, source: visible ? source : snapshot.source });
  }
  useEffect(() => {
    if (key === null || source === snapshot.source) return;
    const timer = window.setTimeout(() => setSnapshot({ key, source }), 150);
    return () => window.clearTimeout(timer);
  }, [key, source, snapshot.source]);
  return visible && reset ? source : snapshot.source;
}

const EMPTY_OUTLINE = { source: "", items: [], positions: [] };

export function useDocumentOutline(
  content: string | undefined,
  fileId: string,
  format: DocumentOutlineFormat,
  visible: boolean,
) {
  const source = useVisibleDocumentSource(
    content,
    `${format}:${fileId}`,
    visible,
  );
  const [activeFormat, setActiveFormat] = useState(format);
  if (visible && activeFormat !== format) setActiveFormat(format);
  const effectiveFormat = visible ? format : activeFormat;
  return useMemo(
    () =>
      source
        ? {
            source,
            ...parseDocumentOutlineWithPositions(source, effectiveFormat),
          }
        : EMPTY_OUTLINE,
    [source, effectiveFormat],
  );
}

function stripLatexComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== "%") continue;
    let backslashCount = 0;
    for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) {
      backslashCount++;
    }
    if (backslashCount % 2 === 0) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseLatexOutline(content: string): DocumentOutline {
  const items: OutlineItem[] = [];
  const positions: DocumentOutline["positions"] = [];
  const sectionRegex =
    /\\(section|subsection|subsubsection|chapter|part)\*?\s*\{([^}]*)\}/;
  const levelMap: Record<string, number> = {
    part: 0,
    chapter: 1,
    section: 2,
    subsection: 3,
    subsubsection: 4,
  };
  const counters = [0, 0, 0, 0, 0];

  let line = 1;
  let offset = 0;
  let backslash = content.indexOf("\\");
  while (backslash !== -1) {
    const newline = content.indexOf("\n", offset);
    const end = newline === -1 ? content.length : newline;
    if (backslash < end) {
      const match = stripLatexComment(content.slice(offset, end)).match(
        sectionRegex,
      );
      if (match) {
        const [, type, title] = match;
        const level = levelMap[type] ?? 2;
        counters[level] += 1;
        counters.fill(0, level + 1);
        items.push({
          level,
          number: counters.filter((count) => count > 0).join("."),
          title: title.trim(),
          line,
        });
        positions.push({ line, offset });
      }
      backslash = content.indexOf("\\", end + 1);
    }
    offset = end + 1;
    line++;
  }
  return { items, positions };
}

interface TextEdit {
  from: number;
  to: number;
  replacement: string;
}

function decodeCommonHtmlEntities(value: string): string {
  const namedEntities: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    quot: '"',
  };

  return value.replace(
    /&(?:#(\d+)|#x([\da-f]+)|(amp|apos|gt|lt|quot));/gi,
    (entity, decimal: string, hexadecimal: string, named: string) => {
      const codePoint = decimal
        ? Number.parseInt(decimal, 10)
        : hexadecimal
          ? Number.parseInt(hexadecimal, 16)
          : Number.NaN;
      if (Number.isFinite(codePoint)) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return entity;
        }
      }
      return namedEntities[named.toLowerCase()] ?? entity;
    },
  );
}

function markdownHeadingTitle(
  content: string,
  heading: MarkdownSyntaxNode,
): string {
  const source = content.slice(heading.from, heading.to);
  const edits: TextEdit[] = [];
  const cursor = heading.cursor();

  const visitChildren = () => {
    if (!cursor.firstChild()) return;
    do {
      const { name, from, to } = cursor;
      const parentName = cursor.node.parent?.name;
      if (
        name === "HeaderMark" ||
        name === "EmphasisMark" ||
        name === "CodeMark" ||
        name === "LinkMark" ||
        name === "HTMLTag" ||
        (name === "URL" && (parentName === "Link" || parentName === "Image"))
      ) {
        edits.push({
          from: from - heading.from,
          to: to - heading.from,
          replacement: "",
        });
      } else if (name === "Escape") {
        edits.push({
          from: from - heading.from,
          to: to - heading.from,
          replacement: content.slice(from, to).slice(1),
        });
      } else {
        visitChildren();
      }
    } while (cursor.nextSibling());
    cursor.parent();
  };

  visitChildren();

  let title = source;
  edits.sort((a, b) => b.from - a.from);
  for (const edit of edits) {
    title = `${title.slice(0, edit.from)}${edit.replacement}${title.slice(edit.to)}`;
  }

  return decodeCommonHtmlEntities(title).replace(/\s+/g, " ").trim();
}

function buildLineStarts(content: string): number[] {
  const starts = [0];
  for (let index = 0; index < content.length; index++) {
    if (content[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function lineNumberAtOffset(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (lineStarts[middle] <= offset) low = middle + 1;
    else high = middle - 1;
  }
  return high + 1;
}

function parseMarkdownOutline(content: string): DocumentOutline {
  const items: OutlineItem[] = [];
  const positions: DocumentOutline["positions"] = [];
  const lineStarts = buildLineStarts(content);
  const tree = markdownLanguage.parser.parse(content);

  tree.iterate({
    enter(node) {
      const headingMatch = /^(?:ATXHeading|SetextHeading)([1-6])$/.exec(
        node.name,
      );
      if (!headingMatch) return;

      const level = Number.parseInt(headingMatch[1], 10);
      const line = lineNumberAtOffset(lineStarts, node.from);
      positions.push({ line, offset: lineStarts[line - 1] });
      items.push({
        level,
        number: "",
        title: markdownHeadingTitle(content, node.node),
        line,
      });
    },
  });

  return { items, positions };
}

export function parseDocumentOutline(
  content: string,
  format: DocumentOutlineFormat,
): OutlineItem[] {
  return parseDocumentOutlineWithPositions(content, format).items;
}

export function parseDocumentOutlineWithPositions(
  content: string,
  format: DocumentOutlineFormat,
): DocumentOutline {
  return format === "markdown"
    ? parseMarkdownOutline(content)
    : parseLatexOutline(content);
}

// Only reparse on an explicit click during the debounce window.
export function liveHeadingOffset(
  items: OutlineItem[],
  line: number,
  content: string,
  format: DocumentOutlineFormat,
) {
  const target = items.find((item) => item.line === line);
  if (!target) return;
  const matches = (item: OutlineItem) =>
    item.title === target.title && item.level === target.level;
  const previous = items.filter(matches);
  const live = parseDocumentOutlineWithPositions(content, format);
  const current = live.items.filter(matches);
  if (previous.length !== current.length) return;
  const heading = current[previous.indexOf(target)];
  return (
    heading && live.positions.find((item) => item.line === heading.line)?.offset
  );
}

export function indexOutlinePositions(content: string, outline: OutlineItem[]) {
  const starts = buildLineStarts(content);
  return outline.map((item) => ({
    line: item.line,
    offset: starts[item.line - 1] ?? content.length,
  }));
}

// Searching visible headings naturally selects a collapsed ancestor for hidden descendants.
export function findCurrentOutlineLine(
  index: Array<{ line: number; offset: number }>,
  cursor: number,
): number | null {
  let low = 0;
  let high = index.length - 1;
  let current: number | null = null;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (index[middle].offset <= cursor) {
      current = index[middle].line;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return current;
}
