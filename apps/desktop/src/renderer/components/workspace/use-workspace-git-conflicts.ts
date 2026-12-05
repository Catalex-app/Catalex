import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { invoke } from "@/lib/desktop/core";
import {
  type ConflictFile,
  type ConflictOverview,
  isTextEditorConflict,
} from "@/lib/git-conflicts";
import type { FileListEntry } from "@/lib/file-selectors";
import {
  WORKSPACE_EVEN_SPLIT,
  WORKSPACE_SPLIT_HANDLE_WIDTH,
} from "./workspace-layout-state";

export function useWorkspaceGitConflicts(
  projectRoot: string | null,
  activeFileRelativePath: string | null,
) {
  const [fileConflictState, setFileConflictState] = useState<{
    root: string;
    files: ConflictFile[];
    rebasing: boolean;
  } | null>(null);
  const [conflictRefresh, setConflictRefresh] = useState(0);
  // The overview already includes every file. Resolve tab layout synchronously
  // from it instead of briefly opening a normal image layout while fetching again.
  const fileConflict = useMemo(() => {
    if (fileConflictState?.root !== projectRoot) return null;
    const file = fileConflictState?.files.find(
      (entry) =>
        entry.document_path === activeFileRelativePath &&
        !isTextEditorConflict(entry),
    );
    return file && fileConflictState
      ? {
          root: fileConflictState.root,
          file,
          rebasing: fileConflictState.rebasing,
        }
      : null;
  }, [fileConflictState, projectRoot, activeFileRelativePath]);
  // Keep the outgoing image available until its own column has finished closing.
  const [retainedConflict, setRetainedConflict] = useState(fileConflict);
  useLayoutEffect(() => {
    if (fileConflict) setRetainedConflict(fileConflict);
  }, [fileConflict]);
  const displayedConflict =
    fileConflict ??
    (retainedConflict?.root === projectRoot ? retainedConflict : null);
  const refreshConflict = useCallback(() => {
    window.dispatchEvent(new CustomEvent("catalex:git-stats-refresh"));
  }, []);
  useEffect(() => {
    const refresh = () => setConflictRefresh((value) => value + 1);
    window.addEventListener("catalex:git-stats-refresh", refresh);
    return () =>
      window.removeEventListener("catalex:git-stats-refresh", refresh);
  }, []);
  useEffect(() => {
    if (!projectRoot) return;
    let cancelled = false;
    void invoke<ConflictOverview>("git_panel_conflicts", { projectRoot })
      .then((overview) => {
        if (cancelled) return;
        setFileConflictState({
          root: projectRoot,
          files: overview.files,
          rebasing: overview.rebasing,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectRoot, activeFileRelativePath, conflictRefresh]);
  const onResolved = (resolvedFile: ConflictFile) => {
    setFileConflictState((current) =>
      current?.root === projectRoot
        ? {
            ...current,
            files: current.files.filter(
              (file) =>
                file.path !== resolvedFile.path ||
                file.version !== resolvedFile.version,
            ),
          }
        : current,
    );
    refreshConflict();
  };
  const activeConflict =
    fileConflictState?.root === projectRoot
      ? fileConflictState?.files.find(
          (file) => file.document_path === activeFileRelativePath,
        )
      : null;
  const showIncoming = useCallback(
    (width: number, pane: HTMLElement | null) => {
      // A replacement conflict can mount into an already-open Incoming column.
      if (width > 0.5 && pane) {
        pane.style.opacity = "1";
      }
    },
    [],
  );
  const closeIncoming = useCallback((width: number) => {
    if (width <= 0.5) setRetainedConflict(null);
  }, []);
  const conflictPaths = useMemo(
    () =>
      fileConflictState?.root === projectRoot
        ? (fileConflictState?.files.map(
            (file) => file.document_path ?? file.path,
          ) ?? [])
        : [],
    [fileConflictState, projectRoot],
  );
  const hasStartingVersion = fileConflict?.file.ancestor != null;
  return {
    conflictPaths,
    activeConflict,
    fileConflict,
    conflictSplit: fileConflict
      ? hasStartingVersion
        ? 200 / 3
        : WORKSPACE_EVEN_SPLIT
      : undefined,
    // Reserve the inner gap before the existing slots share the free space.
    conflictEditorStyle: hasStartingVersion
      ? { flexBasis: WORKSPACE_SPLIT_HANDLE_WIDTH }
      : undefined,
    conflictView: {
      projectRoot,
      file: displayedConflict?.file ?? null,
      active: Boolean(fileConflict),
      rebasing: displayedConflict?.rebasing ?? false,
      onRefresh: refreshConflict,
      onResolved,
    },
    showIncoming,
    closeIncoming,
  };
}

export function useReviewFileNavigation(
  paths: readonly string[],
  workspaceChatFileOptions: readonly FileListEntry[],
  activeFileId: string,
  setActiveFile: (id: string) => void,
) {
  const pendingReviewFiles = useMemo(() => {
    const byPath = new Map(
      workspaceChatFileOptions.map((file) => [file.relativePath, file]),
    );
    return [...new Set(paths)]
      .map((path) => byPath.get(path))
      .filter((file): file is FileListEntry => Boolean(file));
  }, [paths, workspaceChatFileOptions]);
  const reviewFileIndex = pendingReviewFiles.findIndex(
    (file) => file.id === activeFileId,
  );
  const navigateReviewFile = (direction: -1 | 1) => {
    if (!pendingReviewFiles.length) return;
    const index =
      reviewFileIndex < 0
        ? direction === 1
          ? 0
          : pendingReviewFiles.length - 1
        : (reviewFileIndex + direction + pendingReviewFiles.length) %
          pendingReviewFiles.length;
    setActiveFile(pendingReviewFiles[index].id);
  };
  return { pendingReviewFiles, reviewFileIndex, navigateReviewFile };
}
