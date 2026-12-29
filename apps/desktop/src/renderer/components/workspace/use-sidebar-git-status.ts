import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@/lib/desktop/core";
import type { ConflictOverview } from "@/lib/git-conflicts";
import { readTexFileContent } from "@/lib/project-files";
import type { FileListEntry } from "@/lib/file-selectors";
import { useDocumentStore } from "@/stores/document-store";

export const GIT_STATS_REFRESH_EVENT = "catalex:git-stats-refresh";

export interface GitFileLineStats {
  file_path: string;
  added: number;
  deleted: number;
}

function splitContentLines(content: string): string[] {
  return content.length > 0 ? content.split("\n") : [];
}

function computeLineChangeCounts(
  oldContent: string,
  newContent: string,
): { added: number; deleted: number } {
  const oldLines = splitContentLines(oldContent);
  const newLines = splitContentLines(newContent);

  let i = 0;
  let j = 0;
  let added = 0;
  let deleted = 0;

  while (i < oldLines.length || j < newLines.length) {
    if (
      i < oldLines.length &&
      j < newLines.length &&
      oldLines[i] === newLines[j]
    ) {
      i++;
      j++;
      continue;
    }

    let foundOld = -1;
    let foundNew = -1;
    const searchLimit = Math.min(
      50,
      Math.max(oldLines.length - i, newLines.length - j),
    );
    for (let look = 1; look <= searchLimit; look++) {
      if (
        foundOld < 0 &&
        i + look < oldLines.length &&
        j < newLines.length &&
        oldLines[i + look] === newLines[j]
      ) {
        foundOld = i + look;
      }
      if (
        foundNew < 0 &&
        j + look < newLines.length &&
        i < oldLines.length &&
        newLines[j + look] === oldLines[i]
      ) {
        foundNew = j + look;
      }
      if (foundOld >= 0 || foundNew >= 0) break;
    }

    if (foundOld >= 0 && (foundNew < 0 || foundOld - i <= foundNew - j)) {
      deleted += foundOld - i;
      i = foundOld;
      continue;
    }
    if (foundNew >= 0) {
      added += foundNew - j;
      j = foundNew;
      continue;
    }

    if (i < oldLines.length) {
      deleted++;
      i++;
    }
    if (j < newLines.length) {
      added++;
      j++;
    }
  }

  return { added, deleted };
}

export function normalizeGitPath(path: string): string {
  let normalized = path.replace(/\\/g, "/");
  while (normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function useSidebarGitStatus(
  files: readonly FileListEntry[],
  projectRoot: string | null,
) {
  const [gitLineStatsByPath, setGitLineStatsByPath] = useState<
    Map<string, GitFileLineStats>
  >(new Map());
  const [gitStatsEventTick, setGitStatsEventTick] = useState(0);
  const [gitConflicts, setGitConflicts] = useState<{
    root: string;
    paths: ReadonlySet<string>;
  } | null>(null);
  const gitConflictPaths = useMemo(
    () =>
      gitConflicts?.root === projectRoot
        ? gitConflicts.paths
        : new Set<string>(),
    [gitConflicts, projectRoot],
  );
  const [unsavedLineStatsByPath, setUnsavedLineStatsByPath] = useState<
    Map<string, GitFileLineStats>
  >(new Map());
  const [gitIgnoredPaths, setGitIgnoredPaths] = useState<Set<string>>(
    new Set(),
  );
  const publishedStats = useRef(unsavedLineStatsByPath);

  const gitStatsRefreshKey = useMemo(
    () =>
      files
        .map((file) => `${file.relativePath}:${file.isDirty ? 1 : 0}`)
        .join("|"),
    [files],
  );

  useEffect(() => {
    const onGitStatsRefresh = () => {
      setGitStatsEventTick((prev) => prev + 1);
    };
    window.addEventListener(GIT_STATS_REFRESH_EVENT, onGitStatsRefresh);
    return () => {
      window.removeEventListener(GIT_STATS_REFRESH_EVENT, onGitStatsRefresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!projectRoot) {
      setGitLineStatsByPath(new Map());
      setGitIgnoredPaths(new Set());
      return;
    }

    const loadGitLineStats = async () => {
      try {
        const [stats, ignoredPaths] = await Promise.all([
          invoke<GitFileLineStats[]>("git_worktree_file_line_stats", {
            projectRoot,
          }),
          invoke<string[]>("git_ignored_paths", {
            projectRoot,
          }),
        ]);
        if (cancelled) return;

        const next = new Map<string, GitFileLineStats>();
        for (const stat of stats) {
          next.set(stat.file_path, stat);
        }
        setGitLineStatsByPath(next);
        setGitIgnoredPaths(
          new Set(ignoredPaths.map((path) => normalizeGitPath(path))),
        );
      } catch {
        if (!cancelled) {
          setGitLineStatsByPath(new Map());
          setGitIgnoredPaths(new Set());
        }
      }
    };

    void loadGitLineStats();
    return () => {
      cancelled = true;
    };
  }, [gitStatsEventTick, gitStatsRefreshKey, projectRoot]);

  useEffect(() => {
    let cancelled = false;
    if (!projectRoot) return;
    void invoke<ConflictOverview>("git_panel_conflicts", { projectRoot })
      .then((overview) => {
        if (cancelled) return;
        setGitConflicts({
          root: projectRoot,
          paths: new Set(
            overview.files.flatMap((file) =>
              file.document_path ? [normalizeGitPath(file.document_path)] : [],
            ),
          ),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [gitStatsEventTick, gitStatsRefreshKey, projectRoot]);

  useEffect(() => {
    // Prefer the store's saved disk snapshot; fallback reads stay scoped to one baseline interval.
    type DirtyFile = {
      baseline?: string;
      content?: string;
      stats?: GitFileLineStats;
      readToken?: object;
    };
    const dirty = new Map<string, DirtyFile>();

    function refresh() {
      const state = useDocumentStore.getState();
      const next = new Map<string, GitFileLineStats>();
      const removed = new Set(dirty.keys());
      if (projectRoot && state.projectRoot === projectRoot) {
        for (const file of state.files) {
          if (
            !file.isDirty ||
            typeof file.content !== "string" ||
            file.type === "image" ||
            file.type === "pdf"
          )
            continue;
          const path = file.relativePath;
          removed.delete(path);
          let entry = dirty.get(path);
          if (!entry) {
            entry = {};
            dirty.set(path, entry);
          }
          let baselineChanged = false;
          if (typeof file.diskContent === "string") {
            entry.readToken = undefined;
            if (entry.baseline !== file.diskContent) {
              entry.baseline = file.diskContent;
              baselineChanged = true;
            }
          } else if (entry.baseline === undefined && !entry.readToken) {
            const token = {};
            entry.readToken = token;
            void readTexFileContent(file.absolutePath)
              .catch(() => "")
              .then((baseline) => {
                if (dirty.get(path) !== entry || entry.readToken !== token)
                  return;
                entry.readToken = undefined;
                entry.baseline = baseline;
                refresh();
              });
            continue;
          }
          if (entry.baseline === undefined) continue;
          if (baselineChanged || entry.content !== file.content) {
            entry.content = file.content;
            const { added, deleted } = computeLineChangeCounts(
              entry.baseline,
              file.content,
            );
            entry.stats =
              added || deleted
                ? { file_path: path, added, deleted }
                : undefined;
          }
          if (entry.stats) next.set(path, entry.stats);
        }
      }
      for (const path of removed) dirty.delete(path);
      const previous = publishedStats.current;
      if (
        next.size === previous.size &&
        [...next].every(([path, stats]) => {
          const old = previous.get(path);
          return old?.added === stats.added && old.deleted === stats.deleted;
        })
      )
        return;
      publishedStats.current = next;
      setUnsavedLineStatsByPath(next);
    }

    refresh();
    const unsubscribe = useDocumentStore.subscribe((state, previous) => {
      if (
        state.files !== previous.files ||
        state.projectRoot !== previous.projectRoot
      )
        refresh();
    });
    return () => {
      unsubscribe();
      dirty.clear();
    };
  }, [projectRoot]);

  return {
    gitIgnoredPaths,
    gitConflictPaths,
    gitLineStatsByPath,
    unsavedLineStatsByPath,
  };
}
