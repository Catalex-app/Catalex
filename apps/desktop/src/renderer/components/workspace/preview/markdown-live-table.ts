import stringWidth from "string-width";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export function tableAt(state: EditorState, start: number) {
  const tree = syntaxTree(state);
  let node = tree.resolve(start, 1);
  if (node.type.isTop && start > 0) node = tree.resolve(start, -1);
  while (node.name !== "Table" && node.parent) node = node.parent;
  // A block widget starts before any list or quote prefix.
  if (node.name !== "Table" && state.doc.lineAt(start).from === start) {
    node = tree.resolve(state.doc.lineAt(start).to, -1);
    while (node.name !== "Table" && node.parent) node = node.parent;
  }
  if (node.name !== "Table") return null;
  const delimiter = node.getChild("TableDelimiter");
  if (!delimiter) return null;
  const rows = [
    ...node.getChildren("TableHeader"),
    ...node.getChildren("TableRow"),
  ].map((row) => {
    const edges = row.getChildren("TableDelimiter").map((d) => d.from);
    if (edges[0] !== row.from) edges.unshift(row.from - 1);
    if (
      state.sliceDoc((edges[edges.length - 1] ?? row.from) + 1, row.to).trim()
    )
      edges.push(row.to);
    const cells = edges.slice(1).map((end, i) => {
      const start = edges[i] + 1;
      const raw = state.sliceDoc(start, end);
      const text = raw.trim();
      const from = start + (text ? raw.indexOf(text) : Math.min(raw.length, 1));
      return { start, end, from, to: from + text.length, text };
    });
    return { from: row.from, to: row.to, cells };
  });
  return { from: node.from, to: node.to, delimiter, rows };
}

export type LiveTable = NonNullable<ReturnType<typeof tableAt>>;
export function locateCell(
  table: LiveTable,
  pos: number,
  missingColumn?: number,
) {
  const row = table.rows.findIndex((r) => r.from <= pos && pos <= r.to);
  // GFM renders missing trailing cells, all at the same source position.
  if (
    missingColumn !== undefined &&
    table.rows[row]?.to === pos &&
    !table.rows[row].cells[missingColumn] &&
    missingColumn < table.rows[0].cells.length
  ) {
    return {
      row,
      col: missingColumn,
      cell: { from: pos, to: pos, start: pos, end: pos, text: "" },
    };
  }
  const col =
    table.rows[row]?.cells.findIndex((c) => c.start <= pos && pos <= c.end) ??
    -1;
  const cell = table.rows[row]?.cells[col];
  return cell ? { row, col, cell } : null;
}

// The view edits Markdown spelling. Keep already escaped pipes intact.
export function normalizeCell(text: string, anchor: number, head: number) {
  const escapes: number[] = [];
  const insert = text
    .replace(/\n/g, " ")
    .replace(/(\\*)\|/g, (match, slashes: string, offset: number) => {
      if (slashes.length % 2) return match;
      escapes.push(offset + slashes.length);
      return `${slashes}\\|`;
    });
  const map = (pos: number) => pos + escapes.filter((i) => i < pos).length;
  return { insert, anchor: map(anchor), head: map(head) };
}

export function editTable(
  state: EditorState,
  table: LiveTable,
  row: number,
  col: number,
  value: string,
) {
  const { rows } = table;
  const texts = rows.map((r) => r.cells.map((c) => c.text));
  const count = texts[0].length;
  if (row === rows.length) texts.push(Array(count).fill(""));
  while (texts[row].length < count) texts[row].push("");
  texts[row][col] = value;
  return formatTable(state, table, texts, tableRules(state, table), row, col);
}

function tableRules(state: EditorState, { delimiter }: LiveTable) {
  return state
    .sliceDoc(delimiter.from, delimiter.to)
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((s) => s.trim());
}

export const alignmentRules = {
  "Align column left": ":---",
  "Align column center": ":---:",
  "Align column right": "---:",
  "Align column default": "---",
};

export function columnRule(state: EditorState, table: LiveTable, col: number) {
  return tableRules(state, table)[col].replace(/-+/, "---");
}

export type TableAction =
  | "Insert row above"
  | "Insert row below"
  | "Delete row"
  | "Insert column left"
  | "Insert column right"
  | "Delete column"
  | keyof typeof alignmentRules
  | "Delete table";

export function canApplyTableAction(
  table: LiveTable,
  row: number,
  col: number,
  action: TableAction,
) {
  const count = table.rows[0].cells.length;
  if (!table.rows[row] || col < 0 || col >= count) return false;
  switch (action) {
    case "Insert row above":
    case "Delete row":
      return row > 0;
    case "Delete column":
      return count > 1;
    default:
      return true;
  }
}

export function applyTableAction(
  state: EditorState,
  table: LiveTable,
  row: number,
  col: number,
  action: TableAction,
) {
  if (!canApplyTableAction(table, row, col, action)) return null;
  if (action === "Delete table") {
    const first = state.doc.lineAt(table.from).from;
    const to = Math.min(state.doc.length, table.to + 1);
    const from = table.to === state.doc.length ? Math.max(0, first - 1) : first;
    return { changes: [{ from, to, insert: "" }], start: from };
  }
  const rules = tableRules(state, table);
  const texts = table.rows.map((r) => {
    const line = r.cells.map((c) => c.text);
    while (line.length < rules.length) line.push("");
    return line;
  });
  switch (action) {
    case "Insert row above":
    case "Insert row below":
      if (action === "Insert row below") row++;
      texts.splice(row, 0, Array(rules.length).fill(""));
      break;
    case "Delete row":
      texts.splice(row, 1);
      row = Math.min(row, texts.length - 1);
      break;
    case "Insert column left":
    case "Insert column right":
      if (action === "Insert column right") col++;
      rules.splice(col, 0, "---");
      for (const line of texts) line.splice(col, 0, "");
      break;
    case "Delete column":
      for (const line of [rules, ...texts]) line.splice(col, 1);
      col = Math.min(col, rules.length - 1);
      break;
    default:
      rules[col] = alignmentRules[action];
  }
  return formatTable(state, table, texts, rules, row, col);
}

function formatTable(
  state: EditorState,
  { rows, delimiter, to }: LiveTable,
  texts: string[][],
  rules: string[],
  row: number,
  col: number,
) {
  const widths = rules.map(
    (rule) => 3 + Number(rule.startsWith(":")) + Number(rule.endsWith(":")),
  );
  for (const line of texts)
    line.forEach((text, i) => {
      widths[i] = Math.max(widths[i] ?? 3, stringWidth(text));
    });
  const changes: { from: number; to: number; insert: string }[] = [];
  let delta = 0,
    start = 0;
  // Preserve unchanged bytes even within a padded cell. This also keeps
  // source anchors in unrelated cells stable when a column grows.
  function replace(from: number, to: number, insert: string) {
    const original = state.sliceDoc(from, to);
    if (original === insert) return;
    let left = 0,
      right = 0;
    const max = Math.min(original.length, insert.length);
    while (left < max && original[left] === insert[left]) left++;
    while (
      right < max - left &&
      original[original.length - 1 - right] ===
        insert[insert.length - 1 - right]
    )
      right++;
    changes.push({
      from: from + left,
      to: to - right,
      insert: insert.slice(left, insert.length - right),
    });
    delta += insert.length - original.length;
  }
  texts.forEach((line, r) => {
    const source = rows[r];
    const prefix = source
      ? ""
      : "\n" +
        state.sliceDoc(state.doc.lineAt(delimiter.from).from, delimiter.from);
    const at = source?.from ?? to;
    const tail = source?.to ?? to;
    const first = source?.cells[0];
    if (!first || first.start === at) replace(at, at, `${prefix}|`);
    line.forEach((text, c) => {
      const cell = source?.cells[c];
      const padded = ` ${text}${" ".repeat(widths[c] - stringWidth(text) + 1)}`;
      if (r === row && c === col) start = (cell?.start ?? tail) + delta + 1;
      if (cell) {
        replace(cell.start, cell.end, padded);
        if (cell.end === tail) replace(tail, tail, "|");
      } else replace(tail, tail, `${padded}|`);
    });
    // A shorter line retains the pipe after its last remaining cell.
    const excess = source?.cells[line.length];
    if (excess) replace(excess.start, tail, "");
    if (r === 0) {
      const aligned = rules.map((rule, i) => {
        const left = rule.startsWith(":") ? ":" : "";
        const right = rule.endsWith(":") ? ":" : "";
        return (
          left + "-".repeat(widths[i] - left.length - right.length) + right
        );
      });
      replace(delimiter.from, delimiter.to, `| ${aligned.join(" | ")} |`);
    }
  });
  if (texts.length < rows.length)
    replace(
      texts.length === 1 ? delimiter.to : rows[texts.length - 1].to,
      to,
      "",
    );
  return { changes, start };
}

export type CellBlock = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};

export function blockClipboard(
  state: EditorState,
  table: LiveTable,
  { top, bottom, left, right }: CellBlock,
) {
  const rules = tableRules(state, table)
    .slice(left, right + 1)
    .map((rule) => rule.replace(/-+/, "---"));
  const rows = table.rows
    .slice(top, bottom + 1)
    .map((row) => rules.map((_, i) => row.cells[left + i]?.text ?? ""));
  const tsv = rows
    .map((row) =>
      row
        .map((value) =>
          /["\t\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value,
        )
        .join("\t"),
    )
    .join("\n");
  const markdown = [rows[0], rules, ...rows.slice(1)]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
  return { tsv, markdown };
}

// Spreadsheet exports quote cells containing tabs, line breaks or quotes.
// A terminal record separator ends the last row, not an extra empty row.
export function parseTablePaste(input: string, spreadsheet = false) {
  if (!input.includes("\t") && !spreadsheet) return null;
  const text = input.replace(/\r\n?/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && !field) quoted = true;
    else if (ch === "\t" || ch === "\n") {
      row.push(field);
      field = "";
      if (ch === "\n") {
        rows.push(row);
        row = [];
      }
    } else field += ch;
  }
  if (quoted) return null;
  if (row.length || field || !text.endsWith("\n")) rows.push([...row, field]);
  return rows.length ? rows : null;
}

export function fillTable(
  state: EditorState,
  table: LiveTable,
  top: number,
  left: number,
  values: string[][],
) {
  const rules = tableRules(state, table);
  const width = values.reduce(
    (max, row) => Math.max(max, left + row.length),
    rules.length,
  );
  while (rules.length < width) rules.push("---");
  const texts = table.rows.map((row) => row.cells.map((cell) => cell.text));
  while (texts.length < top + values.length) texts.push([]);
  for (const row of texts) while (row.length < width) row.push("");
  values.forEach((row, r) =>
    row.forEach((field, c) => {
      texts[top + r][left + c] = normalizeCell(
        field.replace(/\t/g, " "),
        0,
        0,
      ).insert.trim();
    }),
  );
  return formatTable(state, table, texts, rules, top, left);
}
