import type {
  ZoteroBibMergeResponse,
  ZoteroCollection,
  ZoteroLibrary,
  ZoteroProjectScope,
  ZoteroStatus,
} from "@/lib/zotero-api";

export interface ZoteroCollectionTreeNode {
  collection: ZoteroCollection;
  children: ZoteroCollectionTreeNode[];
}

export interface FlattenedZoteroCollection {
  collection: ZoteroCollection;
  depth: number;
}

const VALID_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * Builds cycle-safe, alphabetically sorted collection trees grouped by `libraryId`.
 * Collections whose `parentKey` is missing or part of a cycle become top-level roots
 * so no collection is ever silently dropped.
 */
export function buildZoteroCollectionTree(
  collections: readonly ZoteroCollection[],
): Map<string, ZoteroCollectionTreeNode[]> {
  const byLibrary = new Map<string, ZoteroCollection[]>();
  for (const col of collections) {
    const list = byLibrary.get(col.libraryId);
    if (list) list.push(col);
    else byLibrary.set(col.libraryId, [col]);
  }

  const result = new Map<string, ZoteroCollectionTreeNode[]>();

  for (const [libraryId, libCollections] of byLibrary) {
    const nodeMap = new Map<string, ZoteroCollectionTreeNode>();
    for (const col of libCollections) {
      if (!nodeMap.has(col.key)) {
        nodeMap.set(col.key, { collection: col, children: [] });
      }
    }

    // Detect cycle members so cycles do not become unreachable islands.
    const inCycle = new Set<string>();
    for (const key of nodeMap.keys()) {
      const visited = new Set<string>();
      let cursor: string | null = key;
      while (cursor && nodeMap.has(cursor)) {
        if (visited.has(cursor)) {
          // Walk the cycle itself and mark all nodes in it.
          let cycleNode: string | null = cursor;
          while (cycleNode && !inCycle.has(cycleNode)) {
            inCycle.add(cycleNode);
            cycleNode = nodeMap.get(cycleNode)?.collection.parentKey ?? null;
          }
          break;
        }
        visited.add(cursor);
        cursor = nodeMap.get(cursor)?.collection.parentKey ?? null;
      }
    }

    const roots: ZoteroCollectionTreeNode[] = [];
    for (const [key, node] of nodeMap) {
      const parentKey = node.collection.parentKey;
      const canAttachToParent =
        parentKey !== null &&
        parentKey !== key &&
        nodeMap.has(parentKey) &&
        !(inCycle.has(key) && inCycle.has(parentKey));

      if (canAttachToParent && parentKey) {
        nodeMap.get(parentKey)!.children.push(node);
      } else {
        roots.push(node);
      }
    }

    const sortRecursive = (nodes: ZoteroCollectionTreeNode[]) => {
      nodes.sort((a, b) =>
        a.collection.name.localeCompare(b.collection.name, undefined, {
          sensitivity: "base",
        }),
      );
      for (const node of nodes) {
        if (node.children.length > 0) sortRecursive(node.children);
      }
    };
    sortRecursive(roots);
    result.set(libraryId, roots);
  }

  return result;
}

/**
 * Filters a collection tree by case-insensitive substring match on collection name.
 * Preserves ancestors of matching descendants and keeps children of matching parents.
 */
export function filterZoteroCollectionTree(
  roots: readonly ZoteroCollectionTreeNode[],
  rawQuery: string,
): ZoteroCollectionTreeNode[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...roots];

  const filterNode = (
    node: ZoteroCollectionTreeNode,
  ): ZoteroCollectionTreeNode | null => {
    const selfMatches = node.collection.name.toLowerCase().includes(query);
    if (selfMatches) {
      return node;
    }
    const matchingChildren = node.children
      .map(filterNode)
      .filter((child): child is ZoteroCollectionTreeNode => child !== null);
    if (matchingChildren.length === 0) return null;
    return {
      collection: node.collection,
      children: matchingChildren,
    };
  };

  return roots
    .map(filterNode)
    .filter((node): node is ZoteroCollectionTreeNode => node !== null);
}

/** Flattens a collection tree into depth-annotated rows for dropdown menus. */
export function flattenZoteroCollectionTree(
  roots: readonly ZoteroCollectionTreeNode[],
  depth = 0,
): FlattenedZoteroCollection[] {
  const out: FlattenedZoteroCollection[] = [];
  for (const node of roots) {
    out.push({ collection: node.collection, depth });
    if (node.children.length > 0) {
      out.push(...flattenZoteroCollectionTree(node.children, depth + 1));
    }
  }
  return out;
}

/** Concise scope label for the compact sidebar row and quick-cite tooltips. */
export function formatZoteroScopeSummary(
  scope: ZoteroProjectScope | null | undefined,
  libraries: readonly ZoteroLibrary[],
  collections: readonly ZoteroCollection[],
): string {
  if (!scope || scope.mode === "all") return "All Zotero";

  const libCount = scope.libraries.length;
  const colCount = scope.collections.length;
  const tagCount = scope.tags.length;
  const total = libCount + colCount + tagCount;

  if (total === 0) return "Empty scope";

  if (total === 1) {
    if (libCount === 1) {
      const libId = scope.libraries[0];
      const found = libraries.find((lib) => lib.id === libId);
      if (found?.name) return found.name;
      return libId === "user" ? "My Library" : libId;
    }
    if (colCount === 1) {
      const target = scope.collections[0];
      const found = collections.find(
        (col) => col.libraryId === target.libraryId && col.key === target.key,
      );
      return found?.name || target.key;
    }
    return `#${scope.tags[0]}`;
  }

  const parts: string[] = [];
  if (libCount > 0) {
    parts.push(`${libCount} ${libCount === 1 ? "library" : "libraries"}`);
  }
  if (colCount > 0) {
    parts.push(`${colCount} ${colCount === 1 ? "collection" : "collections"}`);
  }
  if (tagCount > 0) {
    parts.push(`${tagCount} ${tagCount === 1 ? "tag" : "tags"}`);
  }
  return parts.join(" · ");
}

export function formatZoteroSourceLabel(status: ZoteroStatus | null): string {
  if (!status?.connected) return "Not connected";
  if (status.activeTransport === "local") {
    return status.bbtAvailable ? "Local · Zotero + BBT" : "Local · Zotero";
  }
  if (status.activeTransport === "web") {
    return status.webUsername ? `Web · ${status.webUsername}` : "Web API";
  }
  return "Not connected";
}

export function formatZoteroSyncToast(
  targetBibPath: string,
  result: Pick<ZoteroBibMergeResponse, "addedCount" | "updatedCount">,
): string {
  const changes: string[] = [];
  if (result.addedCount > 0) changes.push(`${result.addedCount} added`);
  if (result.updatedCount > 0) changes.push(`${result.updatedCount} updated`);
  if (changes.length === 0) return `${targetBibPath} is up to date`;
  return `Synced ${targetBibPath} · ${changes.join(", ")}`;
}

export function formatAuthorsShort(authors: readonly string[]): string {
  if (authors.length === 0) return "";
  if (authors.length === 1) return authors[0];
  if (authors.length === 2) return `${authors[0]} & ${authors[1]}`;
  return `${authors[0]} et al.`;
}

/** Builds a safe `zotero://open-pdf/...` deep link for a PDF attachment or annotation. */
export function zoteroPdfAnnotationUrl(
  libraryId: string,
  attachmentKey: string,
  pageLabel?: string | null,
  annotationKey?: string | null,
): string | null {
  const key = attachmentKey.trim();
  if (!VALID_KEY_PATTERN.test(key)) return null;

  const lib = libraryId.trim() || "user";
  let base: string;
  if (lib === "user") {
    base = `zotero://open-pdf/library/items/${key}`;
  } else {
    const group = lib.match(/^group:(\d+)$/);
    if (!group) return null;
    base = `zotero://open-pdf/groups/${group[1]}/items/${key}`;
  }

  const params = new URLSearchParams();
  const cleanPage = pageLabel?.trim();
  if (cleanPage) params.set("page", cleanPage);
  const cleanAnnotation = annotationKey?.trim();
  if (cleanAnnotation && VALID_KEY_PATTERN.test(cleanAnnotation)) {
    params.set("annotation", cleanAnnotation);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function zoteroCollectionSelectionKey(
  libraryId: string,
  key: string,
): string {
  return `${libraryId}::${key}`;
}

export function parseZoteroCollectionSelectionKey(
  value: string,
): { libraryId: string; key: string } | null {
  const sep = value.indexOf("::");
  if (sep <= 0 || sep === value.length - 2) return null;
  return {
    libraryId: value.slice(0, sep),
    key: value.slice(sep + 2),
  };
}
