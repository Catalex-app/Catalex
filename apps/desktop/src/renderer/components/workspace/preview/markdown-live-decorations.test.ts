import { search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  freezeMarkdownReveal,
  setMarkdownFindOpen,
  showTableSource,
  liveMarkdownLanguage,
  markdownLiveDecorations,
  markdownWidgetRenderer,
} from "./markdown-live-decorations";
import {
  MarkdownRenderedWidget,
  MarkdownWidgetRenderer,
} from "./markdown-live-widgets";

const source =
  "# Heading\n\nA **bold** and _italic_ [link](notes.md).\n\n+ item";

function editor(doc = source) {
  return EditorState.create({
    doc,
    extensions: [liveMarkdownLanguage, markdownLiveDecorations],
  });
}

function select(state: EditorState, anchor: number, head = anchor) {
  const focus = state.facet(EditorView.focusChangeEffect)[0](state, true);
  return state.update({
    selection: EditorSelection.single(anchor, head),
    effects: focus ? [focus] : [],
  }).state;
}

function ranges(state: EditorState, className?: string) {
  const matches: string[] = [];
  const { decorations } = state.field(markdownLiveDecorations);
  decorations.between(0, state.doc.length, (from, to, value) => {
    if (
      (className
        ? value.spec.class?.split(" ").includes(className)
        : !value.spec.class) &&
      from < to
    )
      matches.push(state.sliceDoc(from, to));
  });
  return matches;
}

describe("live Markdown markers", () => {
  it("hides markers outside the active construct and reveals both inline delimiters", () => {
    const state = editor();
    expect(ranges(state)).toEqual([
      "**",
      "**",
      "_",
      "_",
      "[",
      "](notes.md)",
      "+ ",
    ]);
    const bold = select(state, source.indexOf("bold") + 2);
    expect(ranges(bold, "md-live-syntax")).toEqual(["# ", "**", "**"]);
    expect(ranges(bold)).toEqual(["_", "_", "[", "](notes.md)", "+ "]);
    const boundary = select(bold, source.indexOf("**"));
    expect(ranges(boundary, "md-live-syntax")).toEqual(["# ", "**", "**"]);
  });

  it("keeps the displayed markers until the pointer is released", () => {
    const initial = editor();
    const frozen = initial.update({
      effects: freezeMarkdownReveal.of(true),
    }).state;
    const clicked = select(frozen, source.indexOf("bold") + 2);
    expect(clicked.field(markdownLiveDecorations).decorations).toBe(
      initial.field(markdownLiveDecorations).decorations,
    );
    const released = clicked.update({
      effects: freezeMarkdownReveal.of(false),
    }).state;
    expect(ranges(released, "md-live-syntax")).toEqual(["# ", "**", "**"]);
  });

  it("keeps all ATX prefixes visible away from the caret", () => {
    const marks = ["# ", "## ", "### ", "#### ", "##### ", "###### "];
    const doc = [...marks.map((mark) => `${mark}Title`), "", "After"].join(
      "\n",
    );
    expect(ranges(select(editor(doc), doc.length), "md-live-syntax")).toEqual(
      marks,
    );
  });

  it("reveals every marker until Find closes, independent of the query", () => {
    const state = richEditor("**first** and _second_");
    let open = state.update({ effects: setMarkdownFindOpen.of(true) }).state;
    for (const search of ["", "missing", "**"]) {
      open = open.update({
        effects: setSearchQuery.of(new SearchQuery({ search })),
      }).state;
      expect(ranges(open)).toEqual([]);
      expect(ranges(open, "md-live-syntax")).toEqual(["**", "**", "_", "_"]);
    }
    expect(
      ranges(open.update({ effects: setMarkdownFindOpen.of(false) }).state),
    ).toEqual(ranges(state));
  });

  it("reveals every construct intersected by a backward selection", () => {
    const state = select(
      editor(),
      source.indexOf("link") + 2,
      source.indexOf("bold"),
    );
    expect(ranges(state, "md-live-syntax")).toEqual([
      "# ",
      "**",
      "**",
      "_",
      "_",
      "[",
      "](notes.md)",
    ]);
  });

  it("reveals block markers on the line and keeps unsupported syntax readable", () => {
    const doc =
      "---\ntitle: **raw**\n---\n\n# Heading\n\n> Text\n\n![a](b) $x_1$ [^note]\n\n$$\nx+y\n$$";
    const state = select(editor(doc), doc.indexOf("Heading") + 5);
    expect(ranges(state, "md-live-syntax")).toEqual(["# "]);
    expect(ranges(state, "md-live-raw")).toEqual([
      "---\ntitle: **raw**\n---",
      "![a](b)",
      "$x_1$",
      "[^note]",
      "$$\nx+y\n$$",
    ]);
    expect(
      ranges(select(state, doc.indexOf("Text") + 2), "md-live-syntax"),
    ).toEqual(["# ", "> "]);
  });

  it("reveals Setext underlines and marker ranges with surrounding spaces", () => {
    const doc = "# Title ###\n\nSubtitle\n---\n\n***\n";
    const state = editor(doc);
    expect(ranges(state)).toEqual([" ###", "---", "***"]);
    expect(ranges(state, "md-live-syntax")).toEqual(["# "]);
    expect(
      ranges(select(state, doc.indexOf("Title")), "md-live-syntax"),
    ).toEqual(["# ", " ###"]);
    expect(
      ranges(select(state, doc.indexOf("Subtitle")), "md-live-syntax"),
    ).toEqual(["# ", "---"]);
  });
});

function richEditor(doc: string) {
  return EditorState.create({
    doc,
    extensions: [
      search(),
      liveMarkdownLanguage,
      markdownLiveDecorations,
      markdownWidgetRenderer.of(new MarkdownWidgetRenderer((url) => url)),
    ],
  });
}

function widgets(state: EditorState) {
  const found: { kind: string; source: string }[] = [];
  state
    .field(markdownLiveDecorations)
    .decorations.between(0, state.doc.length, (from, to, decoration) => {
      if (decoration.spec.widget instanceof MarkdownRenderedWidget)
        found.push({
          kind: decoration.spec.widget.kind,
          source: state.sliceDoc(from, to),
        });
    });
  return found;
}

describe("rendered widgets use source ranges", () => {
  it("reveals inline math and keeps the image beside the revealed source", () => {
    const doc = "A $ x + y $ and ![picture](asset.svg).";
    const state = richEditor(doc);
    expect(widgets(state)).toEqual([
      { kind: "inline-math", source: "$ x + y $" },
      { kind: "image", source: "![picture](asset.svg)" },
    ]);
    const selected = select(state, doc.indexOf("x"), doc.indexOf("picture"));
    expect(widgets(selected)).toEqual([{ kind: "image", source: "" }]);
    expect(ranges(selected, "md-live-edit-inline-math")).toEqual(["$ x + y $"]);
    expect(widgets(select(selected, 0))).toEqual(widgets(state));
    expect(selected.doc.toString()).toBe(doc);
  });

  it("replaces a display result with source when selected", () => {
    const doc = "Above\n\n$$\nx^2\n$$\n\nBelow";
    const state = richEditor(doc);
    expect(widgets(state)).toEqual([
      { kind: "display-math", source: "$$\nx^2\n$$" },
    ]);
    const open = select(state, doc.indexOf("x^2"));
    expect(widgets(open)).toEqual([]);
    expect(open.field(markdownLiveDecorations).plan.formulas).toEqual([
      {
        from: doc.indexOf("$$"),
        to: doc.lastIndexOf("$$") + 2,
        block: true,
        source: "$$\nx^2\n$$",
      },
    ]);
  });

  it.each([
    ["$$\nx^2\n$$", "display-math", "x^2"],
    ["Text\n$$\nx^2\n$$", "display-math", "x^2"],
    ["- Text\n  $$\n  x^2\n  $$", "display-math", "x^2"],
    ["- Text\n    $$\n    x^2\n    $$", "display-math", "x^2"],
    ["10. Text\n      $$\n      x^2\n      $$", "display-math", "x^2"],
    ["> Text\n> $$\n> x^2\n> $$", "display-math", "x^2"],
    ["- $$\n  x^2\n- Next item", "display-math", "x^2"],
    ["> $$\n> x^2\nOutside the quote", "display-math", "x^2"],
    ["$$ label\nx^2\n$$", "display-math", "x^2"],
    ["$$x^2$$", "inline-math", "x^2"],
    ["Text with $$x^2$$ in it", "inline-math", "x^2"],
    ["- Text\n\n      $$\n      x^2\n      $$", "code", null],
    ["~~~md\n$$\nx^2\n$$\n~~~", "code", null],
  ])("matches the locked math classification for %j", (doc, kind, tex) => {
    const state = richEditor(doc);
    const renderer = state.facet(markdownWidgetRenderer)!;
    const { plan } = state.field(markdownLiveDecorations);
    expect(widgets(state).map((widget) => widget.kind)).toEqual([kind]);
    const locked = renderer.render(doc);
    expect(locked.includes("katex-display")).toBe(kind === "display-math");
    if (tex) {
      const [formula] = plan.formulas;
      expect(formula.block).toBe(kind === "display-math");
      const rendered = renderer.render(
        formula.source ?? doc.slice(formula.from, formula.to),
        formula.block ? "display-math" : "inline-math",
      );
      expect(rendered).toContain(`application/x-tex">${tex}`);
      expect(rendered.includes("katex-display")).toBe(formula.block);
    } else {
      expect(plan.formulas).toHaveLength(0);
    }
  });

  it("renders multiline math as inline when its opening dollars follow prose", () => {
    const doc = "Text $$\nx^2\n$$ and $$y$$";
    const state = richEditor(doc);
    const renderer = state.facet(markdownWidgetRenderer)!;
    expect(widgets(state)).toEqual([
      { kind: "inline-math", source: "$$\nx^2\n$$" },
      { kind: "inline-math", source: "$$y$$" },
    ]);
    const math = renderer.render("$$\nx^2\n$$", "inline-math");
    expect(math).toContain('application/x-tex">x^2');
    expect(math).not.toContain("katex-display");
    expect(renderer.render(doc)).not.toContain("katex-display");
  });

  it("swaps a complete HTML block across Markdown paragraphs and keeps stripped blocks reachable", () => {
    const details =
      "<details>\n<summary>Title</summary>\n\n**Bold**\n\n</details>";
    const comment = "<!-- kept in the source -->";
    const script = "<script>/* benign fixture */</script>";
    const doc = [details, comment, script, "After."].join("\n\n");
    const state = richEditor(doc);
    expect(widgets(state)).toEqual([{ kind: "html", source: details }]);
    const open = select(state, doc.indexOf("Bold"));
    expect(widgets(open)).toEqual([]);
    expect(ranges(open, "md-live-raw")).toEqual([details, comment, script]);
    expect(open.field(markdownLiveDecorations).plan.formulas).toEqual([]);
  });

  it("reveals only the inline pair at the caret and keeps unknown and unpaired tags as source", () => {
    const doc =
      'Press <kbd onclick="void 0">Tab</kbd> for y<sub>2</sub>, then <unknown>word</unknown> and <u>extra.';
    const state = richEditor(doc);
    const open = select(state, doc.indexOf("Tab") + 1);
    expect(ranges(open, "md-live-syntax")).toEqual([
      '<kbd onclick="void 0">',
      "</kbd>",
    ]);
    expect(ranges(open, "md-live-raw")).toEqual([
      "<unknown>",
      "</unknown>",
      "<u>",
    ]);
  });

  it("keeps HTML that depends on a Markdown container or spans an inline line break as source", () => {
    const doc = "> <div>Quoted</div>\n\nA <kbd>two-line\nkey</kbd> example.";
    const state = richEditor(doc);
    expect(widgets(state)).toEqual([]);
    expect(ranges(state, "md-live-raw")).toEqual([
      "<div>Quoted</div>",
      "<kbd>",
      "</kbd>",
    ]);
  });

  it("renders real table and code fragments and keeps tokens on the editable source", () => {
    const doc =
      "| Key | Value |\n| --- | --- |\n| A | B |\n\n~~~js\nconst value = 1;\n~~~";
    const state = richEditor(doc);
    expect(widgets(state).map(({ kind }) => kind)).toEqual(["table", "code"]);
    const selected = select(state, doc.indexOf("value", doc.indexOf("~~~")));
    expect(widgets(selected).map(({ kind }) => kind)).toEqual(["table"]);
    expect(ranges(selected, "hljs-keyword")).toEqual(["const"]);
  });
});

it("keeps the grid for cell and cross-block selections but reveals source for Find", () => {
  const doc = "Before\n\n| Key | Value |\n| --- | --- |\n| A | B |";
  const state = richEditor(doc);
  const start = doc.indexOf("Value");
  expect(widgets(select(state, start, start + 5))).toHaveLength(1);
  expect(widgets(select(state, 0, start))).toHaveLength(1);
  expect(widgets(select(state, start, 0))).toHaveLength(1);
  expect(widgets(select(state, 0, doc.length))).toHaveLength(1);
  const query = state.update({
    effects: setMarkdownFindOpen.of(true),
  }).state;
  expect(widgets(query)).toHaveLength(0);
});

it("maps temporary table source through edits and forgets it on exit", () => {
  const table = "| A | B |\n| --- | --- |\n| x | y |";
  const doc = `${table}\n\nAfter\n\n${table}`;
  const pos = doc.indexOf("x");
  const initial = select(richEditor(doc), pos);
  expect(widgets(initial)).toHaveLength(2);
  const raw = initial.update({
    effects: showTableSource.of({ from: 0, to: table.length }),
  }).state;
  expect(widgets(raw)).toHaveLength(1);
  const newline = raw.update({
    changes: { from: table.length, insert: "\n" },
    selection: { anchor: table.length + 1 },
  }).state;
  expect(widgets(newline)).toHaveLength(2);
  const edited = raw.update({ changes: { from: pos, insert: "longer" } }).state;
  expect(widgets(select(edited, table.length + 5))).toHaveLength(1);
  const outside = select(edited, edited.doc.length - 2);
  expect(widgets(outside)).toHaveLength(2);
  expect(widgets(select(outside, pos))).toHaveLength(2);
  const broken = raw.update({
    changes: { from: doc.indexOf("---"), insert: "x" },
  }).state;
  expect(widgets(select(broken, doc.indexOf("After")))).toHaveLength(1);
});
