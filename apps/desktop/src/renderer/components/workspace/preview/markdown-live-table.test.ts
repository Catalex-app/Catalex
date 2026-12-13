import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { liveMarkdownLanguage } from "./markdown-live-decorations";
import {
  tableAt,
  fillTable,
  parseTablePaste,
  blockClipboard,
  applyTableAction,
  type TableAction,
  editTable,
  normalizeCell,
  locateCell,
} from "./markdown-live-table";

function model(doc: string) {
  const state = EditorState.create({ doc, extensions: [liveMarkdownLanguage] });
  const table = tableAt(state, doc.indexOf("Key"))!;
  return { state, table };
}

function change(doc: string, row: number, col: number, value: string) {
  const { state, table } = model(doc);
  const { changes, start } = editTable(state, table, row, col, value);
  const tr = state.update({
    changes,
    selection: { anchor: start + value.length, head: start },
  });
  expect(tr.newDoc.sliceString(start, start + value.length)).toBe(value);
  expect(tr.changes.invert(state.doc).apply(tr.newDoc).eq(state.doc)).toBe(
    true,
  );
  const result = tr.newDoc.toString();
  const next = tableAt(tr.state, start)!;
  expect(locateCell(next, start)).toMatchObject({ row, col });
  expect(editTable(tr.state, next, row, col, value).changes).toEqual([]);
  return { result, changes };
}

describe("Live table source edits", () => {
  it("finds empty slots, escaped delimiters and cells with inline syntax", () => {
    const doc = "| Key | B | C |\n| --- | --- | --- |\n| **a** || `x\\|y` |";
    const { table } = model(doc);
    expect(table.rows[1].cells.map((c) => c.text)).toEqual([
      "**a**",
      "",
      "`x\\|y`",
    ]);
    expect(change(doc, 1, 1, "$x$").result).toContain(
      "| **a** | $x$ | `x\\|y` |",
    );
  });
  it("counts CJK and emoji as wide, retains alignment and shrinks stale padding", () => {
    const doc = "Key | B | C\n:--- | :---: | ---:\na | b | c";
    const { result } = change(doc, 1, 1, "中文🐈");
    expect(result).toBe(
      "| Key  | B      | C    |\n| :--- | :----: | ---: |\n| a    | 中文🐈 | c    |",
    );
    expect(change(result, 1, 1, "b").result).toContain(
      "| :--- | :---: | ---: |",
    );
  });
  it("leaves unchanged rows and neighbor text out of the change set", () => {
    const doc =
      "| Key | Value |\n| --- | ----- |\n| abc | ready |\n| def | later |";
    const { changes } = change(doc, 1, 0, "axc");
    const from = doc.indexOf("abc") + 1;
    expect(changes).toEqual([{ from, to: from + 1, insert: "x" }]);
  });
  it("preserves container prefixes and extends short rows and the table", () => {
    const doc = "> Key | B\n> --- | ---\n> a |";
    const { result } = change(doc, 1, 1, "val");
    expect(result).toContain("> | a   | val |");
    expect(change(result, 2, 1, "").result).toBe(`${result}\n> |     |     |`);
  });
  it("keeps excess cells and a final body line without an outer pipe", () => {
    const doc = "Key | B\n--- | ---\na | b | extra";
    expect(change(doc, 1, 0, "A").result).toContain("| A   | b   | extra |");
  });
  it("escapes only unprotected pipes, folds lines and maps reversed selections", () => {
    expect(normalizeCell("a|b\nc", 5, 1)).toEqual({
      insert: "a\\|b c",
      anchor: 6,
      head: 1,
    });
    expect(normalizeCell("a\\|b", 4, 0).insert).toBe("a\\|b");
    expect(normalizeCell("a\\\\|b", 5, 0).insert).toBe("a\\\\\\|b");
  });
});

describe("Live table actions", () => {
  const doc = "Key | B | C\n:--- | ---: | :---:\na\\|b | y | z\nshort |";
  function apply(action: TableAction, row = 1, col = 1, input = doc) {
    const { state, table } = model(input);
    const edit = applyTableAction(state, table, row, col, action)!;
    const tr = state.update({
      changes: edit.changes,
      selection: { anchor: edit.start },
    });
    expect(tr.changes.invert(state.doc).apply(tr.newDoc).eq(state.doc)).toBe(
      true,
    );
    const result = tr.newDoc.toString();
    if (action === "Delete table") return { result };
    const next = tableAt(tr.state, edit.start)!;
    const hit = locateCell(next, edit.start)!;
    expect(hit.cell.from).toBe(edit.start);
    expect(
      editTable(tr.state, next, hit.row, hit.col, hit.cell.text).changes,
    ).toEqual([]);
    return {
      result,
      rows: next.rows.map((r) => r.cells.map((c) => c.text)),
      at: [hit.row, hit.col],
    };
  }
  const header = ["Key", "B", "C"],
    body = ["a\\|b", "y", "z"],
    short = ["short", "", ""],
    blank = ["", "", ""];
  it("keeps the header fixed and follows inserted or surviving rows", () => {
    expect(apply("Insert row above")).toMatchObject({
      rows: [header, blank, body, short],
      at: [1, 1],
    });
    expect(apply("Insert row below", 2)).toMatchObject({
      rows: [header, body, short, blank],
      at: [3, 1],
    });
    expect(apply("Delete row")).toMatchObject({
      rows: [header, short],
      at: [1, 1],
    });
    expect(apply("Delete row", 2)).toMatchObject({
      rows: [header, body],
      at: [1, 1],
    });
    expect(apply("Delete row", 1, 0, "| Key |\n| --- |\n| a |")).toMatchObject({
      rows: [["Key"]],
      at: [0, 0],
    });
  });
  it("edits every row including missing cells", () => {
    expect(apply("Insert column left")).toMatchObject({
      rows: [
        ["Key", "", "B", "C"],
        ["a\\|b", "", "y", "z"],
        ["short", "", "", ""],
      ],
      at: [1, 1],
    });
    expect(apply("Insert column right")).toMatchObject({
      rows: [
        ["Key", "B", "", "C"],
        ["a\\|b", "y", "", "z"],
        ["short", "", "", ""],
      ],
      at: [1, 2],
    });
    expect(apply("Delete column", 2, 2)).toMatchObject({
      rows: [
        ["Key", "B"],
        ["a\\|b", "y"],
        ["short", ""],
      ],
      at: [2, 1],
    });
  });
  it.each([
    ["Align column left", ":---"],
    ["Align column center", ":---:"],
    ["Align column right", "---:"],
    ["Align column default", "---"],
  ] as const)("writes %s", (action, rule) => {
    expect(apply(action).result.split("\n")[1]).toBe(
      `| :---- | ${rule} | :---: |`,
    );
  });
  it("round trips from left through default to right", () => {
    const left = apply("Align column left").result;
    const plain = apply("Align column default", 1, 1, left).result;
    expect(plain.split("\n")[1]).toBe("| :---- | --- | :---: |");
    expect(apply("Align column right", 1, 1, plain).result).toBe(
      apply("Align column right").result,
    );
  });
  it.each([
    ["> ", "> "],
    ["- ", "  "],
    ["> - ", ">   "],
  ])("keeps %s container lines intact", (first, prefix) => {
    const input =
      first +
      "| Key | B |\n" +
      prefix +
      "| --- | --- |\n" +
      prefix +
      "| a | b |";
    const result = apply("Insert row below", 1, 0, input).result;
    expect(result).toBe(
      first +
        "| Key | B   |\n" +
        prefix +
        "| --- | --- |\n" +
        prefix +
        "| a   | b   |\n" +
        prefix +
        "|     |     |",
    );
    expect(apply("Delete row", 2, 0, result).result).toBe(
      result.slice(0, result.lastIndexOf("\n")),
    );
  });
  it("deletes only the table at any document boundary", () => {
    for (const [before, after, result] of [
      ["", "", ""],
      ["Before\n\n", "", "Before\n"],
      ["", "\n\nAfter", "\nAfter"],
      ["Before\n\n", "\n\nAfter", "Before\n\n\nAfter"],
    ])
      expect(apply("Delete table", 1, 1, before + doc + after).result).toBe(
        result,
      );
  });
  it("rejects disabled operations", () => {
    const { state, table } = model("| Key |\n| --- |\n| a |");
    for (const [action, row] of [
      ["Delete row", 0],
      ["Insert row above", 0],
      ["Delete column", 1],
    ] as const)
      expect(applyTableAction(state, table, row, 0, action)).toBeNull();
  });
});

describe("table blocks", () => {
  it("keeps quoted records, trailing blanks and plain text paste distinct", () => {
    expect(parseTablePaste('a\t"b""c"\t\r\n"d\nline"\t"e\tf"\t\r\n')).toEqual([
      ["a", 'b"c', ""],
      ["d\nline", "e\tf", ""],
    ]);
    expect(parseTablePaste("one\ntwo")).toBeNull();
    expect(parseTablePaste("one\ntwo\n", true)).toEqual([["one"], ["two"]]);
    expect(parseTablePaste("plain")).toBeNull();
  });
  it("grows a quoted ragged table, preserving alignment and unrelated offsets", () => {
    const doc = "> | Key | Name |\n> | --- | ---: |\n> | kept |";
    const { state, table } = model(doc);
    const { changes, start } = fillTable(state, table, 1, 1, [
      ["a|b", "界"],
      ["two", "x\ny"],
    ]);
    const tr = state.update({ changes });
    expect(tr.newDoc.sliceString(start, start + 4)).toBe("a\\|b");
    expect(tr.newDoc.line(2).text).toMatch(/^> \| ---+ \| ---+: \| ---+ \|$/);
    expect(tr.newDoc.line(4).text).toMatch(/^> \| +\| two +\| x y \|$/);
    const pos = tr.changes.mapPos(doc.indexOf("kept"));
    expect(tr.newDoc.sliceString(pos, pos + 4)).toBe("kept");
    expect(tr.changes.invert(state.doc).apply(tr.newDoc).toString()).toBe(doc);
  });
  it("serializes only selected columns and retains their alignment", () => {
    const { state, table } = model(
      '| Key | Label | Other |\n| --- | :---: | --- |\n| a | "yes" | ignored |\n| b | no | ignored |',
    );
    const { tsv, markdown } = blockClipboard(state, table, {
      top: 1,
      bottom: 2,
      left: 1,
      right: 1,
    });
    expect(parseTablePaste(tsv, true)).toEqual([['"yes"'], ["no"]]);
    expect(markdown).toBe('| "yes" |\n| :---: |\n| no |');
  });
});
