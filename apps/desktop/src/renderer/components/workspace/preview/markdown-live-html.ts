import type { EditorState } from "@codemirror/state";
import type { SourceNode } from "./markdown-comment-source";
import { markdownHtmlTree } from "./markdown-preview-rendering";

type Span = { from: number; to: number };

const inlineTags = new Set([
  "a",
  "b",
  "code",
  "del",
  "em",
  "font",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "tt",
  "u",
  "var",
]);
const inlineVoidTags = new Set(["br", "img"]);
const visibleWithoutText = new Set(["details", "hr", "img", "input"]);

function hasVisibleContent(node: SourceNode): boolean {
  if (node.type === "text") return !!node.value?.trim();
  return (
    visibleWithoutText.has(node.tagName ?? "") ||
    !!node.children?.some(hasVisibleContent)
  );
}

export function markdownLiveHtml(
  state: EditorState,
  blocks: readonly Span[],
  tags: ReadonlyMap<number, Span>,
) {
  const blockEnds = new Map<number, number>();
  const inline = new Map<number, { tagName: string; close?: Span }>();
  if (!blocks.length && !tags.size) return { blockEnds, inline };

  const root = markdownHtmlTree(state.doc.toString());
  const closingTags = new Map(
    Array.from(tags.values(), (tag) => [tag.to, tag]),
  );
  const visit = (node: SourceNode) => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    const tagName = node.tagName ?? "";
    const open = from === undefined ? undefined : tags.get(from);
    const classes = node.properties?.className;
    const math =
      Array.isArray(classes) &&
      classes.some((name) =>
        /^(?:language-math|math-inline|math-display)$/.test(name),
      );
    if (
      open &&
      !math &&
      to !== undefined &&
      /^<([a-z][\w-]*)(?=[\s/>])/i
        .exec(state.sliceDoc(open.from, open.to))?.[1]
        .toLowerCase() === tagName
    ) {
      if (inlineVoidTags.has(tagName) && open.to === to) {
        inline.set(open.from, { tagName });
      } else if (inlineTags.has(tagName)) {
        const close = closingTags.get(to);
        if (
          close &&
          open.to <= close.from &&
          state.doc.lineAt(open.from).number === state.doc.lineAt(to).number &&
          /^<\/([a-z][\w-]*)\s*>$/i
            .exec(state.sliceDoc(close.from, close.to))?.[1]
            .toLowerCase() === tagName
        )
          inline.set(open.from, { tagName, close });
      }
    }
    node.children?.forEach(visit);
  };
  if (tags.size) visit(root);

  // CommonMark splits raw blocks at blank lines. The browser parser can join
  // those pieces around rendered Markdown. Follow that outer element through
  // its closing raw block so the editor swaps the entire group together.
  const elements = (root.children ?? []).filter(
    (node) => node.type === "element" && node.position,
  );
  let index = 0;
  let coveredThrough = -1;
  for (const block of blocks) {
    if (block.from < coveredThrough) continue;
    while (
      index < elements.length &&
      (elements[index].position?.start.offset ?? -1) < block.from
    )
      index++;
    let end = block.to;
    let visible = false;
    for (let next = index; next < elements.length; next++) {
      const element = elements[next];
      const from = element.position?.start.offset;
      const to = element.position?.end.offset;
      if (from === undefined || to === undefined || from >= end) break;
      if (to > end) {
        const closingBlock = blocks.find(
          (candidate) => candidate.from <= to && to <= candidate.to,
        );
        if (!closingBlock || !/<\/[^<>]+>$/.test(state.sliceDoc(from, to))) {
          visible = false;
          break;
        }
        end = closingBlock.to;
      }
      visible ||= hasVisibleContent(element);
    }
    if (visible) {
      blockEnds.set(block.from, end);
      coveredThrough = end;
    }
  }
  return { blockEnds, inline };
}
