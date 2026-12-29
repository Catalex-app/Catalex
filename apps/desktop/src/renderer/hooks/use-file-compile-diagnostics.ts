import { createFilesSelector } from "@/lib/file-selectors";
import { useMemo } from "react";
import type { CompileDiagnostic } from "@/lib/latex-compiler";
import {
  type DocumentState,
  type ProjectFile,
  resolveTexRoot,
  useDocumentStore,
} from "@/stores/document-store";

/** Source diagnostics belong to the input file, even when a root document was compiled. */
export function selectFileCompileDiagnostics(
  file: string,
  root: string,
  projectFiles: Set<string>,
  cache: Map<string, CompileDiagnostic[]>,
  errors: Map<string, string>,
): CompileDiagnostic[] {
  // Prefer the active document's compilation; support included style/bibliography files too.
  const results =
    cache.get(root) ??
    [...cache.values()].find((items) =>
      items.some((item) => item.file === file),
    );
  if (results?.length) {
    return results.filter(
      (diagnostic) =>
        diagnostic.file === file ||
        (file === root &&
          (!diagnostic.file || !projectFiles.has(diagnostic.file))),
    );
  }
  const error = file === root ? errors.get(root) : undefined;
  return error ? [{ severity: "error", message: error }] : [];
}

const EMPTY_DIAGNOSTICS: CompileDiagnostic[] = [];

// Share one ordered path snapshot across rows without retaining a closed project's bodies.
let snapshot: WeakRef<ProjectFile[]> | undefined;
let paths: string[] = [];
let projectPaths = new Set<string>();

function getProjectPathSet(files: ProjectFile[]) {
  if (snapshot?.deref() !== files) {
    if (
      files.length !== paths.length ||
      !files.every((file, i) => file.relativePath === paths[i])
    ) {
      paths = files.map((file) => file.relativePath);
      projectPaths = new Set(paths);
    }
    snapshot = new WeakRef(files);
  }
  return projectPaths;
}

function hasDiagnostics(state: DocumentState) {
  return (
    state.compileDiagnosticsCache.size > 0 || state.compileErrorCache.size > 0
  );
}

export function useFileCompileDiagnostics(fileId: string): CompileDiagnostic[] {
  const selectRoot = useMemo(
    () => createFilesSelector((files) => resolveTexRoot(fileId, files)),
    [fileId],
  );
  const root = useDocumentStore((state) =>
    hasDiagnostics(state) ? selectRoot(state) : null,
  );
  const projectFiles = useDocumentStore((state) =>
    hasDiagnostics(state) ? getProjectPathSet(state.files) : null,
  );
  const errors = useDocumentStore((state) => state.compileErrorCache);
  const cache = useDocumentStore((state) => state.compileDiagnosticsCache);
  return useMemo(
    () =>
      root === null || !projectFiles
        ? EMPTY_DIAGNOSTICS
        : selectFileCompileDiagnostics(
            fileId,
            root,
            projectFiles,
            cache,
            errors,
          ),
    [fileId, root, projectFiles, cache, errors],
  );
}
