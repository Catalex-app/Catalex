import type { Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { markdownCodeHighlighting } from "@/lib/markdown-code-highlighting";
import {
  markdownFormatting,
  markdownHtmlSchema,
} from "@/lib/markdown-rendering";
import {
  markdownCommentSource,
  markdownSourceText,
  type SourceNode,
} from "./markdown-comment-source";

export type MarkdownMathPlugin =
  | typeof rehypeKatex
  | typeof import("@/lib/markdown-mathjax").default;

const remarkPlugins = [remarkGfm, remarkMath];
const htmlPlugins: NonNullable<Options["rehypePlugins"]> = [
  rehypeRaw,
  [rehypeSanitize, markdownHtmlSchema],
  markdownFormatting,
];
const htmlParser = unified()
  .use(remarkParse)
  .use(remarkPlugins)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(htmlPlugins);

export function markdownHtmlTree(source: string): SourceNode {
  return htmlParser.runSync(htmlParser.parse(source)) as SourceNode;
}

/** Preserve table text and math offsets for clicks on a rendered cell. */
function markdownTableSource() {
  return (tree: SourceNode, file: { toString(): string }) => {
    const source = file.toString();
    const visit = (parent: SourceNode, inCell: boolean) => {
      const cell = inCell || parent.tagName === "td" || parent.tagName === "th";
      parent.children = parent.children?.map((node) => {
        const classes = node.properties?.className;
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;
        if (
          cell &&
          node.tagName === "code" &&
          Array.isArray(classes) &&
          classes.includes("language-math") &&
          from !== undefined &&
          to !== undefined
        ) {
          return {
            type: "element",
            tagName: "span",
            properties: {
              "data-markdown-math-from": from,
              "data-markdown-math-to": to,
            },
            children: [node],
          };
        }
        if (
          cell &&
          node.tagName === "code" &&
          from !== undefined &&
          to !== undefined
        ) {
          const raw = source.slice(from, to);
          const delimiter = /^`+/.exec(raw)?.[0].length ?? 0;
          const child = node.children?.[0];
          if (delimiter && child?.type === "text" && child.value) {
            const content = raw.slice(delimiter, -delimiter);
            const trim =
              content.startsWith(" ") &&
              content.endsWith(" ") &&
              !!content.trim();
            node.children = [
              markdownSourceText({
                ...child,
                position: {
                  start: { offset: from + delimiter + Number(trim) },
                  end: { offset: to - delimiter - Number(trim) },
                },
              }),
            ];
            return node;
          }
        }
        if (
          cell &&
          node.type === "text" &&
          from !== undefined &&
          to !== undefined &&
          node.value
        )
          return markdownSourceText(node);
        if (node.children) visit(node, cell);
        return node;
      });
    };
    visit(tree, false);
  };
}

export function markdownPreviewRendering(
  math: MarkdownMathPlugin = rehypeKatex,
  sourceOffsets?: "comments" | "widget" | "html-widget",
): Pick<Options, "remarkPlugins" | "rehypePlugins"> {
  const sourcePlugins: NonNullable<Options["rehypePlugins"]> =
    sourceOffsets === "comments"
      ? [markdownCommentSource]
      : sourceOffsets === "widget"
        ? [markdownTableSource]
        : sourceOffsets === "html-widget"
          ? [[markdownCommentSource, { skipWhitespace: true }]]
          : [];
  return {
    remarkPlugins,
    rehypePlugins: [
      ...htmlPlugins,
      ...sourcePlugins,
      math,
      markdownCodeHighlighting,
    ],
  };
}
