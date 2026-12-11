import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@/lib/desktop/core";
import type { ConflictOverview } from "@/lib/git-conflicts";
import { readTexFileContent } from "@/lib/project-files";
import type { ProjectFile } from "@/stores/document-store";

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
  files: ProjectFile[],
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
  const unsavedBaselineByPathRef = useRef<Map<string, string>>(new Map());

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

  const dirtyTextFiles = useMemo(
    () =>
      files.filter(
        (file) =>
          file.isDirty &&
          typeof file.content === "string" &&
          file.type !== "image" &&
          file.type !== "pdf",
      ),
    [files],
  );

  useEffect(() => {
    let cancelled = false;

    if (!projectRoot) {
      unsavedBaselineByPathRef.current.clear();
      setUnsavedLineStatsByPath(new Map());
      return;
    }

    const dirtyPathSet = new Set(
      dirtyTextFiles.map((file) => file.relativePath),
    );
    for (const path of Array.from(unsavedBaselineByPathRef.current.keys())) {
      if (!dirtyPathSet.has(path)) {
        unsavedBaselineByPathRef.current.delete(path);
      }
    }

    const refreshUnsavedLineStats = async () => {
      const missingBaselineFiles = dirtyTextFiles.filter(
        (file) => !unsavedBaselineByPathRef.current.has(file.relativePath),
      );

      await Promise.all(
        missingBaselineFiles.map(async (file) => {
          try {
            const diskContent = await readTexFileContent(file.absolutePath);
            if (!cancelled) {
              unsavedBaselineByPathRef.current.set(
                file.relativePath,
                diskContent,
              );
            }
          } catch {
            if (!cancelled) {
              unsavedBaselineByPathRef.current.set(file.relativePath, "");
            }
          }
        }),
      );
      if (cancelled) return;

      const next = new Map<string, GitFileLineStats>();
      for (const file of dirtyTextFiles) {
        const baseline = unsavedBaselineByPathRef.current.get(
          file.relativePath,
        );
        if (baseline == null || typeof file.content !== "string") continue;
        const { added, deleted } = computeLineChangeCounts(
          baseline,
          file.content,
        );
        if (added > 0 || deleted > 0) {
          next.set(file.relativePath, {
            file_path: file.relativePath,
            added,
            deleted,
          });
        }
      }
      setUnsavedLineStatsByPath(next);
    };

    void refreshUnsavedLineStats();
    return () => {
      cancelled = true;
    };
  }, [dirtyTextFiles, projectRoot]);

  return {
    gitIgnoredPaths,
    gitConflictPaths,
    gitLineStatsByPath,
    unsavedLineStatsByPath,
  };
}
