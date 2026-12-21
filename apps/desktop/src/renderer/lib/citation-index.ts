import type { ProjectFile } from "@/stores/document-store";
import {
  findReferencedBibSources,
  normalizeRelativeBibPath,
} from "@/stores/zotero-store";

export interface ProjectCitationEntry {
  key: string;
  entryType: string;
  title: string | null;
  authors: string[];
  year: string | null;
  venue: string | null;
  sourcePath: string;
  offset: number;
  line: number;
  referenced: boolean;
}

function display(text = "") {
  return text.replace(/[{}]/g, "").replace(/\s+/g, " ").trim() || null;
}

// Matches arrive in source order. Count each newline only once.
function lineCounter(content: string) {
  let line = 1;
  let cursor = 0;
  return (offset: number) => {
    while (cursor < offset) if (content[cursor++] === "\n") line++;
    return line;
  };
}

// Split only at the entry level. Commas, quotes and percent signs inside
// protected groups belong to the value, even on a subsequent line.
function readFields(content: string, start: number, close: string) {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let part = "";
  for (let i = start; i < content.length; i++) {
    const ch = content[i];
    if (ch === "\\") {
      part += ch + (content[++i] ?? "");
      continue;
    }
    if (!depth && !quoted) {
      if (ch === "%") {
        const newline = content.indexOf("\n", i);
        if (newline === -1) break;
        i = newline;
        part += " ";
        continue;
      }
      if (ch === "," || ch === close) {
        parts.push(part.trim());
        if (ch === close) return { parts, end: i + 1 };
        part = "";
        continue;
      }
    }
    if (ch === "{") depth++;
    else if (ch === "}" && depth) depth--;
    else if (ch === '"' && !depth) quoted = !quoted;
    part += ch;
  }
  return null;
}

export function parseBibtexEntries(content: string, sourcePath: string) {
  const entries: ProjectCitationEntry[] = [];
  const macros = new Map<string, string>();
  const lineAt = lineCounter(content);
  const header = /%[^\n]*|@([\w-]+)\s*([{(])/g;
  for (let match = header.exec(content); match; match = header.exec(content)) {
    if (!match[1]) continue;
    const entryType = match[1].toLowerCase();
    const result = readFields(
      content,
      header.lastIndex,
      match[2] === "{" ? "}" : ")",
    );
    if (!result) continue;
    header.lastIndex = result.end;
    if (entryType === "comment" || entryType === "preamble") continue;
    const key = entryType === "string" ? null : result.parts.shift();
    const fields = new Map<string, string>();
    for (const field of result.parts) {
      const equal = field.indexOf("=");
      if (equal < 1) continue;
      const name = field.slice(0, equal).trim().toLowerCase();
      const raw = field.slice(equal + 1).trim();
      const value =
        (raw.startsWith('"') && raw.endsWith('"')) ||
        (raw.startsWith("{") && raw.endsWith("}"))
          ? raw.slice(1, -1)
          : (macros.get(raw.toLowerCase()) ?? raw);
      if (entryType === "string") macros.set(name, value);
      else fields.set(name, value);
    }
    if (!key) continue;
    const get = (name: string) => display(fields.get(name));
    entries.push({
      key,
      entryType,
      title: get("title"),
      authors: (fields.get("author") ?? "")
        .split(/\s+and\s+/i)
        .map(display)
        .filter((author): author is string => !!author),
      year: get("year") ?? get("date")?.match(/^\d{4}/)?.[0] ?? null,
      venue:
        get("booktitle") ??
        get("journal") ??
        get("journaltitle") ??
        get("publisher"),
      sourcePath,
      offset: match.index,
      line: lineAt(match.index),
      referenced: false,
    });
  }
  return entries;
}

// Mask comments without shifting offsets. Consuming escaped pairs handles
// both literal \% and a real comment after a LaTeX line break (\\%).
function uncomment(text: string) {
  if (!text.includes("%")) return text;
  return text.replace(/\\.|%[^\r\n]*/g, (s) =>
    s.startsWith("%") ? " ".repeat(s.length) : s,
  );
}

export function parseLatexBibitems(content: string, sourcePath: string) {
  const text = uncomment(content);
  const lineAt = lineCounter(text);
  const entries: ProjectCitationEntry[] = [];
  const pattern = /\\\\|\\bibitem\s*(?:\[[^\]]*\]\s*)?\{\s*([^{}\s]+)\s*\}/g;
  for (const match of text.matchAll(pattern)) {
    if (!match[1]) continue;
    const body = text.slice(match.index + match[0].length);
    const end = body.search(/\\(?:bibitem\b|end\{thebibliography\})/);
    entries.push({
      key: match[1],
      entryType: "bibitem",
      title: display(end < 0 ? body : body.slice(0, end)),
      authors: [],
      year: null,
      venue: null,
      sourcePath,
      offset: match.index,
      line: lineAt(match.index),
      referenced: false,
    });
  }
  return entries;
}

type CitationFile = Pick<ProjectFile, "type" | "relativePath" | "content">;

// The editor replaces a file object on edit. Reuse unchanged bibliographies
// across keystrokes without retaining files after the project closes.
export type BibliographyCache = WeakMap<CitationFile, ProjectCitationEntry[]>;

export function buildProjectCitationIndex(
  files: CitationFile[],
  cache?: BibliographyCache,
) {
  const sources = findReferencedBibSources(files);
  const byKey = new Map<string, ProjectCitationEntry>();
  const byKeyLower = new Map<string, ProjectCitationEntry>();
  const add = (entry: ProjectCitationEntry) => {
    if (byKey.has(entry.key)) return;
    byKey.set(entry.key, entry);
    const lower = entry.key.toLowerCase();
    if (!byKeyLower.has(lower)) byKeyLower.set(lower, entry);
  };
  const bibs = files.filter(
    (f) => f.type === "bib" || /\.bib$/i.test(f.relativePath),
  );
  for (const referenced of [true, false]) {
    for (const file of bibs) {
      const { relativePath, content } = file;
      const path = normalizeRelativeBibPath(relativePath);
      if (!content || !path || sources.has(path.toLowerCase()) !== referenced)
        continue;
      let entries = cache?.get(file);
      if (!entries) {
        entries = parseBibtexEntries(content, relativePath);
        cache?.set(file, entries);
      }
      for (const entry of entries)
        add(referenced ? { ...entry, referenced } : entry);
    }
  }
  for (const { type, relativePath, content } of files) {
    if (
      content?.includes("\\bibitem") &&
      (type === "tex" || /\.tex$/i.test(relativePath))
    ) {
      for (const entry of parseLatexBibitems(content, relativePath)) add(entry);
    }
  }
  return { entries: [...byKey.values()], byKey, byKeyLower };
}

export type ProjectCitationIndex = ReturnType<typeof buildProjectCitationIndex>;

export function findProjectCitationForZoteroItem(
  index: ProjectCitationIndex | null,
  itemKeyMap: Record<string, string> | null | undefined,
  item: { libraryId: string; key: string; citekey?: string | null },
): ProjectCitationEntry | undefined {
  if (!index) return undefined;
  const mapped = itemKeyMap?.[`${item.libraryId}:${item.key}`];
  if (mapped) {
    const byMapped = index.byKeyLower.get(mapped.toLowerCase());
    if (byMapped) return byMapped;
  }
  const citekey = item.citekey?.trim();
  return citekey ? index.byKeyLower.get(citekey.toLowerCase()) : undefined;
}

export interface CitationContext {
  from: number;
  to: number;
  query: string;
  existingKeys: Set<string>;
  braceFrom: number;
  braceTo: number;
}

function citationBrace(text: string, pos: number) {
  const open = text.lastIndexOf("{", pos - 1);
  if (open < 0 || open >= pos || text.lastIndexOf("}", pos - 1) > open)
    return -1;
  const commands =
    /\\\\|\\((?:cite(?:p|t|alp|alt|author|year(?:par)?)?|(?:auto|paren|text|foot|no|full|smart|super)cite)s?)\b\*?/gi;
  const argument = /\s*(?:\[[^\]]*\]\s*){0,2}\{/y;
  for (const match of text.matchAll(commands)) {
    if (match.index >= open) break;
    if (!match[1]) continue;
    argument.lastIndex = match.index + match[0].length;
    while (argument.test(text)) {
      if (argument.lastIndex - 1 === open) return open;
      if (!/s$/i.test(match[1])) break;
      const close = text.indexOf("}", argument.lastIndex);
      if (close < 0 || close >= open) break;
      argument.lastIndex = close + 1;
    }
  }
  return -1;
}

export function getCitationContextAtCursor(
  docText: string,
  pos: number,
): CitationContext | null {
  if (pos <= 0 || pos > docText.length) return null;
  const text = uncomment(docText);
  const lineStart = docText.lastIndexOf("\n", pos - 1) + 1;
  if (text.slice(lineStart, pos) !== docText.slice(lineStart, pos)) return null;
  const braceFrom = citationBrace(text, pos);
  if (braceFrom < 0) return null;
  const rest = text.slice(braceFrom + 1);
  const end = rest.search(/[{}\\]/);
  const boundary = end < 0 ? text.length : braceFrom + 1 + end;
  if (pos > boundary) return null;
  // A newly typed opening brace may be followed by unrelated prose.
  // Without a closing brace, never replace through the rest of the document.
  const braceTo = text[boundary] === "}" ? boundary : pos;
  const existingKeys = new Set<string>();
  let start = braceFrom + 1;
  let from = pos;
  let to = pos;
  for (const token of text.slice(start, braceTo).split(",")) {
    const stop = start + token.length;
    if (pos >= start && pos <= stop) {
      from = Math.min(pos, stop - token.trimStart().length);
      to = Math.max(pos, start + token.trimEnd().length);
    } else if (token.trim()) existingKeys.add(token.trim());
    start = stop + 1;
  }
  return {
    from,
    to,
    query: text.slice(from, pos),
    existingKeys,
    braceFrom,
    braceTo,
  };
}

export function getCitationKeyAtPosition(text: string, pos: number) {
  if (!text[pos] || /[\s{},%]/.test(text[pos])) return null;
  const context = getCitationContextAtCursor(text, pos);
  if (!context || pos >= context.to) return null;
  const { from, to } = context;
  const key = text.slice(from, to);
  return /\s/.test(key) ? null : { key, from, to };
}

export function matchCitationEntries(
  entries: ProjectCitationEntry[],
  query: string,
  excludeKeys: Set<string>,
  limit = 50,
) {
  const search = query.trim().toLowerCase();
  const tokens = search.split(/\s+/);
  const matches: { entry: ProjectCitationEntry; rank: number }[] = [];
  for (const entry of entries) {
    if (excludeKeys.has(entry.key)) continue;
    const key = entry.key.toLowerCase();
    let rank = 0;
    if (search) {
      if (key === search) rank = 3;
      else if (key.startsWith(search)) rank = 2;
      else if (key.includes(search)) rank = 1;
      else {
        const fields = [
          key,
          entry.title,
          ...entry.authors,
          entry.year,
          entry.venue,
        ]
          .join(" ")
          .toLowerCase();
        if (!tokens.every((token) => fields.includes(token))) continue;
      }
    }
    matches.push({ entry, rank });
  }
  return matches
    .sort(
      (a, b) =>
        b.rank - a.rank ||
        Number(b.entry.referenced) - Number(a.entry.referenced) ||
        (a.entry.title || a.entry.key).localeCompare(
          b.entry.title || b.entry.key,
          undefined,
          { sensitivity: "base" },
        ) ||
        a.entry.key.localeCompare(b.entry.key),
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}
