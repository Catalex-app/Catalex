import type { ProjectFile } from "@/stores/document-store";

export function normalizeRelativeBibPath(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "");
  if (!cleaned) return null;
  const parts = cleaned.split("/").filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some((part) => part === "." || part === "..")
  ) {
    return null;
  }
  if (parts.length === 1 && parts[0] === ".bib") {
    return "references.bib";
  }
  return parts.join("/");
}

function stripLatexLineComment(line: string): string {
  let backslashes = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    if (ch === "%" && backslashes % 2 === 0) {
      return line.slice(0, i);
    }
    backslashes = 0;
  }
  return line;
}

export function extractLatexBibCandidates(texContent: string): string[] {
  const uncommented = texContent
    .split(/\r?\n/)
    .map(stripLatexLineComment)
    .join("\n");

  const candidates: string[] = [];
  const pattern =
    /\\(?:bibliography|addbibresource)(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g;

  for (const match of uncommented.matchAll(pattern)) {
    const body = match[1] ?? "";
    for (const rawEntry of body.split(",")) {
      const trimmed = rawEntry.trim();
      if (!trimmed || /^https?:\/\//i.test(trimmed)) continue;
      const withExt = trimmed.toLowerCase().endsWith(".bib")
        ? trimmed
        : `${trimmed}.bib`;
      const normalized = normalizeRelativeBibPath(withExt);
      if (normalized) candidates.push(normalized);
    }
  }
  return candidates;
}

// Use the same lowercase key for existing bibliographies and paths yet to be created.
export function findReferencedBibSources(
  files: Pick<ProjectFile, "relativePath" | "type" | "content">[],
): Map<string, string[]> {
  const sources = new Map<string, string[]>();
  for (const { type, relativePath, content } of files) {
    if (
      typeof content !== "string" ||
      (type !== "tex" && !relativePath.toLowerCase().endsWith(".tex"))
    ) {
      continue;
    }
    for (const candidate of extractLatexBibCandidates(content)) {
      const key = candidate.toLowerCase();
      const paths = sources.get(key);
      if (!paths) sources.set(key, [relativePath]);
      else if (!paths.includes(relativePath)) paths.push(relativePath);
    }
  }
  return sources;
}

export function projectBibPaths(
  files: Pick<ProjectFile, "relativePath" | "type">[],
): string[] {
  return files
    .filter(
      (file) =>
        file.type === "bib" || file.relativePath.toLowerCase().endsWith(".bib"),
    )
    .map((file) => normalizeRelativeBibPath(file.relativePath))
    .filter((rel): rel is string => rel !== null);
}

export function resolveTargetBibPath(
  configuredPath: string | null | undefined,
  files: Pick<ProjectFile, "relativePath" | "type">[],
  activeFileContent?: string | null,
): string {
  if (configuredPath) {
    const normalized = normalizeRelativeBibPath(configuredPath);
    if (normalized) return normalized;
  }

  const bibFiles = projectBibPaths(files);

  if (activeFileContent) {
    const candidates = extractLatexBibCandidates(activeFileContent);
    for (const candidate of candidates) {
      const exact = bibFiles.find((rel) => rel === candidate);
      if (exact) return exact;
      const lower = candidate.toLowerCase();
      const caseMatch = bibFiles.find((rel) => rel.toLowerCase() === lower);
      if (caseMatch) return caseMatch;
    }
  }

  const rootReferences = bibFiles.find(
    (rel) => rel.toLowerCase() === "references.bib",
  );
  if (rootReferences) return rootReferences;

  const firstRootBib = bibFiles.find((rel) => !rel.includes("/"));
  if (firstRootBib) return firstRootBib;

  if (bibFiles.length > 0) return bibFiles[0];

  return "references.bib";
}
