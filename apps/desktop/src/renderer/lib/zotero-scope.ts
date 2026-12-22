import type {
  ProjectCitationIndex,
  ProjectCitationEntry,
} from "./citation-index";
import { zoteroItemSelectUrl } from "@/lib/chat-context";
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

export type ZoteroCheckState = "checked" | "mixed" | "unchecked";

export const ALL_ZOTERO_SCOPE_LABEL = "All Zotero";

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
  if (!scope || scope.mode === "all") return ALL_ZOTERO_SCOPE_LABEL;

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

type ZoteroConnectionKind =
  | "loading"
  | "connected"
  | "disabled_all"
  | "local_api_disabled"
  | "local_not_running"
  | "local_error"
  | "web_unconfigured";

export function formatZoteroConnectionState(
  status: ZoteroStatus | null,
  { isLoading = false }: { isLoading?: boolean } = {},
) {
  const checking = !status && isLoading;
  const overviewLabel = checking ? "Checking…" : "Not connected";
  const base = {
    overviewLabel,
    sourceLabel: overviewLabel,
    compactLabel: checking ? "Checking…" : "Offline",
    sidebarTooltip: checking ? "Checking Zotero connection…" : overviewLabel,
    settingsHint: null as string | null,
    dialogTitle: overviewLabel,
    dialogDescription: "",
    showWebApiKeyButton: status?.webEnabled === true && !status.connected,
  };
  if (checking) return { ...base, kind: "loading" as const };
  if (status?.connected) {
    const web = status.activeTransport === "web";
    const label = web
      ? status.webUsername
        ? `Web · ${status.webUsername}`
        : "Web API"
      : status.bbtAvailable
        ? "Local · Better BibTeX"
        : "Local";
    const sourceLabel = web
      ? label
      : status.bbtAvailable
        ? "Local · Zotero + BBT"
        : "Local · Zotero";
    return {
      ...base,
      kind: "connected" as const,
      overviewLabel: label,
      sourceLabel,
      sidebarTooltip: sourceLabel,
      compactLabel: web ? "Web" : status.bbtAvailable ? "Local, BBT" : "Local",
      dialogTitle: label,
    };
  }

  function disconnected(
    kind: Exclude<ZoteroConnectionKind, "loading" | "connected">,
    dialogTitle: string,
    dialogDescription: string,
    sidebarTooltip = dialogDescription,
  ) {
    return {
      ...base,
      kind,
      sidebarTooltip,
      dialogTitle,
      dialogDescription,
      settingsHint: dialogDescription,
    };
  }

  if (!status)
    return disconnected(
      "local_error",
      "Could not reach Zotero",
      "Retry the connection.",
    );
  if (
    status.extensionEnabled === false ||
    (!status.localEnabled && !status.webEnabled)
  ) {
    return {
      ...disconnected(
        "disabled_all",
        "Zotero connectors disabled",
        "Enable a connector in Catalex Settings → Zotero.",
      ),
      compactLabel: "Disabled",
      settingsHint: "Enable a connector below.",
      showWebApiKeyButton: false,
    };
  }
  if (!status.localEnabled) {
    return disconnected(
      "web_unconfigured",
      "Web API key required",
      "Add a Web API key or enable Local API.",
    );
  }

  const fallback = status.webEnabled ? " You can also add a Web API key." : "";
  if (status.localStatus === "local_api_disabled") {
    return {
      ...disconnected(
        "local_api_disabled",
        "Local API disabled",
        `Enable Local API in Zotero Settings → Advanced.${fallback}`,
        "Enable Local API in Zotero Settings → Advanced.",
      ),
      compactLabel: "API disabled",
    };
  }
  const port = status.localPort === 23119 ? "" : ` (port ${status.localPort})`;
  if (status.localStatus === "not_running") {
    const prompt = `Is Zotero open?${port}`;
    return {
      ...disconnected(
        "local_not_running",
        "Is Zotero open?",
        `Start Zotero Desktop${port} and retry.${fallback}`,
        prompt,
      ),
      settingsHint: status.webEnabled
        ? `${prompt} A Web API key enables fallback.`
        : prompt,
    };
  }
  return disconnected(
    "local_error",
    "Could not reach Zotero",
    `Check the local connection${port} and retry.${fallback}`,
    `Check the local connection${port} and retry.`,
  );
}

export function formatZoteroSyncToast(
  targetBibPath: string,
  result: Pick<ZoteroBibMergeResponse, "addedCount" | "updatedCount"> & {
    created?: boolean;
  },
): string {
  const changes: string[] = [];
  if (result.addedCount > 0) changes.push(`${result.addedCount} added`);
  if (result.updatedCount > 0) changes.push(`${result.updatedCount} updated`);
  if (result.created) {
    return changes.length > 0
      ? `Created ${targetBibPath} · ${changes.join(", ")}`
      : `Created ${targetBibPath}`;
  }
  if (changes.length === 0) return `${targetBibPath} is up to date`;
  return `Synced ${targetBibPath} · ${changes.join(", ")}`;
}

export function formatAuthorsShort(authors: readonly string[]): string {
  if (authors.length === 0) return "";
  if (authors.length === 1) return authors[0];
  if (authors.length === 2) return `${authors[0]} & ${authors[1]}`;
  return `${authors[0]} et al.`;
}

export function zoteroItemWebUrl(
  libraryId: string,
  itemKey: string,
  webUsername?: string | null,
): string | null {
  const key = itemKey.trim();
  if (!VALID_KEY_PATTERN.test(key)) return null;
  const library = libraryId.trim();
  if (library === "user") {
    const username = webUsername?.trim();
    return username
      ? `https://www.zotero.org/${encodeURIComponent(username)}/items/${key}`
      : null;
  }
  const group = library.match(/^group:(\d+)$/);
  return group
    ? `https://www.zotero.org/groups/${group[1]}/items/${key}`
    : null;
}

export function resolveZoteroItemOpenTarget(
  libraryId: string,
  itemKey: string,
  status: ZoteroStatus | null,
): { url: string; target: "desktop" | "web" } | null {
  if (!status?.localAvailable && status?.activeTransport === "web") {
    const url = zoteroItemWebUrl(libraryId, itemKey, status.webUsername);
    if (url) return { url, target: "web" };
  }
  const url = zoteroItemSelectUrl(libraryId, itemKey);
  return url ? { url, target: "desktop" } : null;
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

function findCollectionPath(
  roots: readonly ZoteroCollectionTreeNode[],
  targetKey: string,
): ZoteroCollectionTreeNode[] | null {
  for (const node of roots) {
    if (node.collection.key === targetKey) {
      return [node];
    }
    if (node.children.length > 0) {
      const subPath = findCollectionPath(node.children, targetKey);
      if (subPath) {
        return [node, ...subPath];
      }
    }
  }
  return null;
}

function collectDescendantKeys(node: ZoteroCollectionTreeNode): Set<string> {
  const keys = new Set<string>();
  const walk = (children: readonly ZoteroCollectionTreeNode[]) => {
    for (const child of children) {
      keys.add(child.collection.key);
      if (child.children.length > 0) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return keys;
}

function normalizeProjectScope(
  scope: ZoteroProjectScope,
  libraries: readonly ZoteroLibrary[],
): ZoteroProjectScope {
  if (scope.mode !== "custom") return scope;
  if (scope.tags.length > 0 || libraries.length === 0) return scope;

  const selectedLibs = new Set(scope.libraries);
  const allLibsSelected = libraries.every((lib) => selectedLibs.has(lib.id));
  if (!allLibsSelected) return scope;

  const hasUncoveredCollection = scope.collections.some(
    (col) => !selectedLibs.has(col.libraryId),
  );
  if (hasUncoveredCollection) return scope;

  return { mode: "all", libraries: [], collections: [], tags: [] };
}

export function getSelectAllCheckState(
  scope: ZoteroProjectScope,
): ZoteroCheckState {
  if (scope.mode === "all") return "checked";
  if (
    scope.libraries.length > 0 ||
    scope.collections.length > 0 ||
    scope.tags.length > 0
  ) {
    return "mixed";
  }
  return "unchecked";
}

export function getLibraryCheckState(
  scope: ZoteroProjectScope,
  libraryId: string,
): ZoteroCheckState {
  if (scope.mode === "all" || scope.libraries.includes(libraryId)) {
    return "checked";
  }
  if (scope.collections.some((col) => col.libraryId === libraryId)) {
    return "mixed";
  }
  return "unchecked";
}

export function getCollectionCheckState(
  scope: ZoteroProjectScope,
  libraryId: string,
  collectionKey: string,
  treesByLibrary: ReadonlyMap<string, ZoteroCollectionTreeNode[]>,
): ZoteroCheckState {
  if (getLibraryCheckState(scope, libraryId) === "checked") {
    return "checked";
  }

  const selectedInLib = new Set(
    scope.collections
      .filter((col) => col.libraryId === libraryId)
      .map((col) => col.key),
  );
  if (selectedInLib.size === 0) return "unchecked";
  if (selectedInLib.has(collectionKey)) return "checked";

  const roots = treesByLibrary.get(libraryId) ?? [];
  const path = findCollectionPath(roots, collectionKey);
  if (!path) return "unchecked";

  for (let i = 0; i < path.length - 1; i++) {
    if (selectedInLib.has(path[i].collection.key)) {
      return "checked";
    }
  }

  const descendants = collectDescendantKeys(path[path.length - 1]);
  for (const descendantKey of descendants) {
    if (selectedInLib.has(descendantKey)) {
      return "mixed";
    }
  }

  return "unchecked";
}

export function toggleSelectAllScope(
  scope: ZoteroProjectScope,
): ZoteroProjectScope {
  if (scope.mode === "all") {
    return { mode: "custom", libraries: [], collections: [], tags: [] };
  }
  return { mode: "all", libraries: [], collections: [], tags: [] };
}

export function toggleLibraryScope(
  scope: ZoteroProjectScope,
  libraryId: string,
  libraries: readonly ZoteroLibrary[],
): ZoteroProjectScope {
  const isChecked = scope.mode === "all" || scope.libraries.includes(libraryId);

  if (isChecked) {
    if (scope.mode === "all") {
      return {
        mode: "custom",
        libraries: libraries
          .map((lib) => lib.id)
          .filter((id) => id !== libraryId),
        collections: [],
        tags: [],
      };
    }
    return {
      mode: "custom",
      libraries: scope.libraries.filter((id) => id !== libraryId),
      collections: scope.collections.filter(
        (col) => col.libraryId !== libraryId,
      ),
      tags: [...scope.tags],
    };
  }

  const nextLibraries = scope.libraries.includes(libraryId)
    ? [...scope.libraries]
    : [...scope.libraries, libraryId];
  const nextCollections = scope.collections.filter(
    (col) => col.libraryId !== libraryId,
  );

  return normalizeProjectScope(
    {
      mode: "custom",
      libraries: nextLibraries,
      collections: nextCollections,
      tags: [...scope.tags],
    },
    libraries,
  );
}

export function toggleCollectionScope(
  scope: ZoteroProjectScope,
  libraryId: string,
  collectionKey: string,
  libraries: readonly ZoteroLibrary[],
  treesByLibrary: ReadonlyMap<string, ZoteroCollectionTreeNode[]>,
): ZoteroProjectScope {
  const currentState = getCollectionCheckState(
    scope,
    libraryId,
    collectionKey,
    treesByLibrary,
  );
  const roots = treesByLibrary.get(libraryId) ?? [];
  const path = findCollectionPath(roots, collectionKey);

  if (currentState !== "checked") {
    const targetNode = path ? path[path.length - 1] : null;
    const descendants = targetNode
      ? collectDescendantKeys(targetNode)
      : new Set<string>();
    const nextCollections = scope.collections.filter(
      (col) =>
        !(
          col.libraryId === libraryId &&
          (col.key === collectionKey || descendants.has(col.key))
        ),
    );
    nextCollections.push({ libraryId, key: collectionKey });
    return {
      mode: "custom",
      libraries: [...scope.libraries],
      collections: nextCollections,
      tags: [...scope.tags],
    };
  }

  // Case C: Checked via whole library (`mode === "all"` or `libraryId` in `scope.libraries`).
  if (scope.mode === "all" || scope.libraries.includes(libraryId)) {
    const nextLibraries =
      scope.mode === "all"
        ? libraries.map((lib) => lib.id).filter((id) => id !== libraryId)
        : scope.libraries.filter((id) => id !== libraryId);
    const otherCollections =
      scope.mode === "all"
        ? []
        : scope.collections.filter((col) => col.libraryId !== libraryId);

    const siblingKeys: string[] = [];
    if (path) {
      for (const root of roots) {
        if (root.collection.key !== path[0].collection.key) {
          siblingKeys.push(root.collection.key);
        }
      }
      for (let i = 0; i < path.length - 1; i++) {
        const nextStepKey = path[i + 1].collection.key;
        for (const child of path[i].children) {
          if (child.collection.key !== nextStepKey) {
            siblingKeys.push(child.collection.key);
          }
        }
      }
    } else {
      for (const root of roots) {
        if (root.collection.key !== collectionKey) {
          siblingKeys.push(root.collection.key);
        }
      }
    }

    return {
      mode: "custom",
      libraries: nextLibraries,
      collections: [
        ...otherCollections,
        ...siblingKeys.map((key) => ({ libraryId, key })),
      ],
      tags: scope.mode === "all" ? [] : [...scope.tags],
    };
  }

  // Case B: Checked via an ancestor collection in `scope.collections`.
  if (path && path.length > 1) {
    const selectedInLib = new Set(
      scope.collections
        .filter((col) => col.libraryId === libraryId)
        .map((col) => col.key),
    );
    const ancestorIdx = path
      .slice(0, -1)
      .findIndex((node) => selectedInLib.has(node.collection.key));

    if (ancestorIdx >= 0) {
      const ancestorNode = path[ancestorIdx];
      const removedKeys = collectDescendantKeys(ancestorNode);
      removedKeys.add(ancestorNode.collection.key);

      const keptCollections = scope.collections.filter(
        (col) => !(col.libraryId === libraryId && removedKeys.has(col.key)),
      );

      const siblingKeys: string[] = [];
      for (let i = ancestorIdx; i < path.length - 1; i++) {
        const nextStepKey = path[i + 1].collection.key;
        for (const child of path[i].children) {
          if (child.collection.key !== nextStepKey) {
            siblingKeys.push(child.collection.key);
          }
        }
      }

      return {
        mode: "custom",
        libraries: [...scope.libraries],
        collections: [
          ...keptCollections,
          ...siblingKeys.map((key) => ({ libraryId, key })),
        ],
        tags: [...scope.tags],
      };
    }
  }

  // Case A: Directly in `scope.collections`.
  const targetNode = path ? path[path.length - 1] : null;
  const removedKeys = targetNode
    ? collectDescendantKeys(targetNode)
    : new Set<string>();
  removedKeys.add(collectionKey);

  return {
    mode: "custom",
    libraries: [...scope.libraries],
    collections: scope.collections.filter(
      (col) => !(col.libraryId === libraryId && removedKeys.has(col.key)),
    ),
    tags: [...scope.tags],
  };
}

export function toggleTagScope(
  scope: ZoteroProjectScope,
  tag: string,
  libraries: readonly ZoteroLibrary[],
): ZoteroProjectScope {
  if (scope.mode === "all") {
    return {
      mode: "custom",
      libraries: libraries.map((lib) => lib.id),
      collections: [],
      tags: [tag],
    };
  }

  const exists = scope.tags.includes(tag);
  const nextTags = exists
    ? scope.tags.filter((entry) => entry !== tag)
    : [...scope.tags, tag];

  return normalizeProjectScope(
    {
      mode: "custom",
      libraries: [...scope.libraries],
      collections: [...scope.collections],
      tags: nextTags,
    },
    libraries,
  );
}

export function clearTagScope(
  scope: ZoteroProjectScope,
  libraries: readonly ZoteroLibrary[],
): ZoteroProjectScope {
  if (scope.mode === "all" || scope.tags.length === 0) return scope;

  return normalizeProjectScope(
    {
      mode: "custom",
      libraries: [...scope.libraries],
      collections: [...scope.collections],
      tags: [],
    },
    libraries,
  );
}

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
