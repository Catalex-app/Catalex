import latex from "highlight.js/lib/languages/latex";
import { common, createLowlight } from "lowlight";
import rehypeHighlight from "rehype-highlight";

/** Highlight explicit code languages; unknown and unlabeled fences stay plain. */
const languages = { ...common, latex };
const lowlight = createLowlight(languages);

export function markdownCodeHighlighting() {
  const highlight = rehypeHighlight({
    languages,
    detect: false,
  });
  return (...[tree, file]: Parameters<typeof highlight>) => {
    const visit = (node: typeof tree | (typeof tree.children)[number]) => {
      if (node.type === "element" && node.tagName === "pre") {
        // Markdown fences have unpositioned text children. Raw HTML can contain
        // source annotations for comments; leave that existing markup intact.
        if (
          node.children.some(
            (child) =>
              child.type === "element" &&
              child.tagName === "code" &&
              child.children.every(
                (text) => text.type === "text" && !text.position,
              ),
          )
        )
          highlight({ type: "root", children: [node] }, file);
        return;
      }
      if ("children" in node) node.children.forEach(visit);
    };
    visit(tree);
  };
}

/** Offsets into the original code, using the same grammars as rehype-highlight. */
export function markdownCodeTokens(code: string, language: string) {
  if (!language || !lowlight.registered(language)) return [];
  const root = lowlight.highlight(language, code);
  const tokens: { from: number; to: number; classes: string }[] = [];
  let offset = 0;
  const visit = (node: (typeof root.children)[number]) => {
    if (node.type === "text") {
      offset += node.value.length;
    } else if (node.type === "element") {
      const from = offset;
      node.children.forEach(visit);
      const classes = node.properties.className;
      if (offset > from && Array.isArray(classes) && classes.length)
        tokens.push({ from, to: offset, classes: classes.join(" ") });
    }
  };
  root.children.forEach(visit);
  return tokens;
}
