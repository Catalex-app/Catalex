import { useLayoutEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  type BuiltinExtensionId,
  ZOTERO_META,
} from "../../../builtin-extensions";
import { showZoteroBibMergeToast } from "@/components/workspace/zotero-dialog";
import { projectBibPaths, resolveTargetBibPath } from "@/lib/bibliography";
import type {
  ProjectCitationEntry,
  ProjectCitationIndex,
} from "@/lib/citation-index";
import { findProjectCitationForZoteroItem } from "@/lib/zotero-scope";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { useZoteroStore } from "@/stores/zotero-store";
import { canRunExtensionAction, runExtensionAction } from "./actions";

export interface CitationProviderCandidate
  extends Pick<
    ProjectCitationEntry,
    "key" | "title" | "authors" | "year" | "venue"
  > {
  providerId: string;
  id: string;
  metadata: Record<string, string>;
}

interface CitationOrigin {
  originFileId?: string | null;
}

export interface CitationSourceProvider {
  id: string;
  extensionId: BuiltinExtensionId;
  label: string;
  debounceMs: number;
  useProviderSnapshot(
    files: ProjectFile[],
    activeFileId: string | null,
  ): {
    enabled: boolean;
    scopeVersion: unknown;
    targetBibPath: string;
    targetBibLabel: string;
    canOpenTargetPicker: boolean;
  };
  search(
    query: string,
    context: { signal: AbortSignal },
  ): Promise<CitationProviderCandidate[]>;
  isDuplicateInIndex(
    candidate: CitationProviderCandidate,
    index: ProjectCitationIndex,
    existingKeys: ReadonlySet<string>,
  ): boolean;
  openTargetPicker(
    options: CitationOrigin & { initialQuery?: string; onClose?: () => void },
  ): boolean;
  accept(
    candidate: CitationProviderCandidate,
    options: CitationOrigin,
  ): Promise<{ finalKey: string; targetBibPath: string } | null>;
}

function basename(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

const zotero: CitationSourceProvider = {
  id: ZOTERO_META.id,
  extensionId: ZOTERO_META.id,
  label: ZOTERO_META.name,
  debounceMs: 180,
  useProviderSnapshot(files, activeFileId) {
    const status = useZoteroStore((s) => s.status);
    const config = useZoteroStore((s) => s.projectConfig);
    const root = useZoteroStore((s) => s.activeProjectRoot);
    const role = useDocumentStore((s) => s.projectRole);
    const enabled = Boolean(
      role === "author" &&
        status?.extensionEnabled &&
        config?.enabled &&
        status.connected,
    );
    const scopeVersion = useMemo(
      () => [root, config?.scope],
      [root, config?.scope],
    );
    const target = useMemo(() => {
      const active = files.find((f) => f.id === activeFileId);
      const tex =
        active && (active.type === "tex" || /\.tex$/i.test(active.relativePath))
          ? active.content
          : undefined;
      const path = enabled
        ? resolveTargetBibPath(config?.targetBibPath, files, tex)
        : "";
      const name = basename(path);
      const duplicate =
        path &&
        projectBibPaths(files).some(
          (other) =>
            path !== other &&
            basename(other).toLowerCase() === name.toLowerCase(),
        );
      return { targetBibPath: path, targetBibLabel: duplicate ? path : name };
    }, [enabled, files, activeFileId, config?.targetBibPath]);
    return {
      enabled,
      scopeVersion,
      ...target,
      canOpenTargetPicker:
        enabled && canRunExtensionAction("zotero-quick-cite"),
    };
  },
  async search(query, { signal }) {
    if (signal.aborted) return [];
    const { items } = await useZoteroStore.getState().searchItems({
      scopeMode: "project",
      query: query.trim() || undefined,
      limit: 15,
      offset: 0,
    });
    if (signal.aborted) return [];
    return items
      .filter((item) => item.citekey)
      .map(({ libraryId, key, citekey, title, authors, year, venue }) => ({
        providerId: ZOTERO_META.id,
        id: `${libraryId}:${key}`,
        key: citekey,
        title,
        authors,
        year,
        venue,
        metadata: { libraryId, key },
      }));
  },
  isDuplicateInIndex(candidate, index, existingKeys) {
    const map = useZoteroStore.getState().projectConfig?.itemKeyMap;
    const mapped = map?.[candidate.id];
    const { libraryId, key } = candidate.metadata;
    return Boolean(
      existingKeys.has(candidate.key) ||
        (mapped && existingKeys.has(mapped)) ||
        findProjectCitationForZoteroItem(index, map, {
          libraryId,
          key,
          citekey: candidate.key,
        }),
    );
  },
  openTargetPicker({ initialQuery, onClose, originFileId }) {
    if (
      originFileId !== undefined &&
      useDocumentStore.getState().activeFileId !== originFileId
    )
      return false;
    return runExtensionAction("zotero-quick-cite", {
      initialQuery,
      openTargetBibPicker: true,
      onClose,
    });
  },
  async accept(candidate, options) {
    const { libraryId, key } = candidate.metadata;
    const outcome = await useZoteroStore
      .getState()
      .mergeItemsIntoBib([{ libraryId, key }], options);
    if (!outcome) {
      if (!window.closed)
        toast.error("Could not update project .bib", {
          description:
            useZoteroStore.getState().error || "Zotero sync unavailable",
        });
      return null;
    }
    if (!window.closed) showZoteroBibMergeToast(outcome);
    return {
      finalKey: outcome.itemKeyMap[candidate.id] ?? candidate.key,
      targetBibPath: outcome.targetBibPath,
    };
  },
};

export const CITATION_SOURCE_PROVIDERS = [zotero] as const;

const noFiles: ProjectFile[] = [];

function useSource(
  provider: CitationSourceProvider,
  files: ProjectFile[],
  activeFileId: string,
  query: string | null,
) {
  // Keep subscriptions live while avoiding a TeX scan on each unrelated edit.
  const snapshot = provider.useProviderSnapshot(
    query === null ? noFiles : files,
    activeFileId,
  );
  const { enabled, scopeVersion } = snapshot;
  const [items, setItems] = useState<CitationProviderCandidate[] | null>(null);
  useLayoutEffect(() => {
    setItems(null);
    if (!enabled || query === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const results = await provider.search(query, { signal });
        if (!signal.aborted) setItems(results);
      } catch {
        if (!signal.aborted) setItems([]);
      }
    }, provider.debounceMs);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [provider, enabled, query, scopeVersion]);
  return { provider, ...snapshot, items };
}

export function useCitationSources(
  files: ProjectFile[],
  activeFileId: string,
  query: string | null,
) {
  // Keep hook order static as built-ins are added.
  return [useSource(CITATION_SOURCE_PROVIDERS[0], files, activeFileId, query)];
}
