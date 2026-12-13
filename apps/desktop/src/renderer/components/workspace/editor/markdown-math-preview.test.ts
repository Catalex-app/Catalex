import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { formulaAtCaret, sourceMarkdown } from "./markdown-math-preview";

function find(marked: string) {
  return formulaAtCaret(
    EditorState.create({
      doc: marked.replace("|", ""),
      selection: { anchor: marked.indexOf("|") },
      extensions: [sourceMarkdown],
    }),
  );
}

it.each([
  ["$|x$", "x"],
  ["$x|$", "x"],
  ["$x$ and $|y$", "y"],
  ["$5 |and $6", "5 and "],
])("matches Reading's inline math in %s", (marked, source) => {
  expect(find(marked)).toMatchObject({ display: false, source });
});

it("uses display mode for paired double dollars", () => {
  expect(find("$$x|$$")).toMatchObject({ display: true, source: "x" });
});

it.each([
  "$$\na+\nb|\n$$",
  "$$\na+\nb\n|$$",
  "Text $$a+\nb|$$",
])("finds display math in %s", (marked) => {
  expect(find(marked)).toMatchObject({ source: "a+\nb", display: true });
});

it.each([
  "`$x|$`",
  "```tex\n$x|$\n```",
  "\\$x|$",
  "$x$ |and $y$",
  "$x|",
  "$$\nx|",
  "\\(x|\\)",
  "$x$|",
  "|$x$",
])("ignores %s", (marked) => {
  expect(find(marked)).toBeNull();
});
