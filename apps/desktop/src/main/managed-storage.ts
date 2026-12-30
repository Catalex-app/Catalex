import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ProjectOwnership } from "./project-ownership";
import { projectRole, type ProjectRole } from "../project-role";

const PROJECT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CACHE_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_IDLE_MS = 30 * CACHE_CLEANUP_INTERVAL_MS;
const DEFAULT_LIMIT = 250 * 1024 * 1024;
export type StorageAction = "cache" | "history" | "agent" | "all";

export interface StoredProject {
  id: string;
  role: ProjectRole;
  name: string;
  paths: string[];
  sourceAvailable: boolean;
  isOpen: boolean;
  isRecent: boolean;
  /** A later project stored for the same folder and role; it is never opened. */
  duplicate: boolean;
  historyBytes: number;
  agentBytes: number;
  otherBytes: number;
  cacheBytes: number;
  totalBytes: number;
  historyLimitBytes: number;
  dataPath: string;
  cachePath: string;
}
export interface StorageInventory {
  projects: StoredProject[];
  totalBytes: number;
  sharedBytes: number;
  profileBytes: number;
  browserCacheBytes: number;
  dataPath: string;
  cachePath: string;
  profilePath: string;
}

async function stat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
interface StorageMetadata {
  version?: number;
  projects?: Array<{ id: string; paths: string[]; role?: unknown }>;
  role?: unknown;
  currentPath?: string;
  storageLimitBytes?: number;
  lastCleanupAt?: number;
}
async function readJson(file: string): Promise<StorageMetadata | null> {
  const info = await stat(file);
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error(`Invalid storage metadata: ${file}`);
  const parsed = JSON.parse(await fs.readFile(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(`Invalid storage metadata: ${file}`);
  return parsed as StorageMetadata;
}
type Limiter = <T>(operation: () => Promise<T>) => Promise<T>;

// A slot covers one path. Directories never wait for children while holding it.
export function createLimiter(limit: number): Limiter {
  let waiting: Array<() => void> = [];
  let head = 0;
  return async (operation) => {
    if (limit > 0) limit--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await operation();
    } finally {
      if (head === waiting.length) limit++;
      else {
        const next = waiting[head++];
        if (head * 2 >= waiting.length) {
          waiting = waiting.slice(head);
          head = 0;
        }
        next();
      }
    }
  };
}

const SCAN_CONCURRENCY = 32;
export async function size(
  root: string,
  excluded?: ReadonlySet<string>,
  limit = createLimiter(SCAN_CONCURRENCY),
): Promise<number> {
  if (excluded?.has(root)) return 0;
  const pendingDirs = [root];
  const pendingFiles: string[] = [];
  let total = 0;
  let failure: { error: unknown } | undefined;

  async function worker() {
    try {
      // Keep pulling files as slots free up, even if another stat is slow.
      while (!failure && pendingFiles.length) {
        const file = pendingFiles.pop()!;
        const info = await limit(() => stat(file));
        if (info?.isFile()) total += info.size;
        // A filesystem may report an unknown dirent type.
        else if (info?.isDirectory()) pendingDirs.push(file);
      }

      if (failure || !pendingDirs.length) return;
      const directory = pendingDirs.pop()!;
      const entries = await limit(async () => {
        // A directory from a parent listing may have become a symlink in the queue.
        const info = await stat(directory);
        if (directory === root && info?.isFile()) total += info.size;
        if (!info?.isDirectory() || info.isSymbolicLink()) return [];
        return fs.readdir(directory, { withFileTypes: true });
      });
      for (const entry of entries) {
        if (
          entry.isSymbolicLink() ||
          entry.isFIFO() ||
          entry.isSocket() ||
          entry.isCharacterDevice() ||
          entry.isBlockDevice()
        )
          continue;
        const full = path.join(directory, entry.name);
        if (excluded?.has(full)) continue;
        if (entry.isDirectory()) pendingDirs.push(full);
        else pendingFiles.push(full);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        failure ??= { error };
    }
  }

  // Keep only paths on the stacks. Drain files first, including large flat
  // Chromium caches, without scheduling a promise for every descendant.
  while (pendingFiles.length || pendingDirs.length) {
    const count = Math.min(
      SCAN_CONCURRENCY,
      pendingFiles.length + pendingDirs.length,
    );
    await Promise.all(Array.from({ length: count }, worker));
    if (failure) throw failure.error;
  }
  return total;
}

interface RegisteredProject {
  paths: string[];
  role: ProjectRole;
}

function canonicalPath(source: string) {
  return fs.realpath(source).catch(() => path.resolve(source));
}

// Agent worktrees share this repository's objects. Category cleanup must not
// remove one half of that relationship; the backend owns worktree disposal.
async function hasPrivateAgentStorage(historyPath: string): Promise<boolean> {
  for (const gitDir of [path.join(historyPath, ".git"), historyPath]) {
    for (const relative of ["refs/catalex/agents", "worktrees"]) {
      const directory = path.join(gitDir, relative);
      const info = await stat(directory);
      if (info?.isSymbolicLink()) return true;
      if (info?.isDirectory() && (await fs.readdir(directory)).length > 0)
        return true;
    }
    const heads = path.join(gitDir, "refs/heads");
    const headsInfo = await stat(heads);
    if (headsInfo?.isSymbolicLink()) return true;
    if (
      headsInfo?.isDirectory() &&
      (await fs.readdir(heads)).some((name) =>
        name.startsWith("catalex-agent-"),
      )
    )
      return true;
    const packedRefs = path.join(gitDir, "packed-refs");
    const packedInfo = await stat(packedRefs);
    if (packedInfo?.isSymbolicLink()) return true;
    if (
      packedInfo?.isFile() &&
      /^[0-9a-f]+ refs\/(?:catalex\/agents\/|heads\/catalex-agent-)/m.test(
        await fs.readFile(packedRefs, "utf8"),
      )
    )
      return true;
  }
  return false;
}

// Preserve zero-byte caches without a separate size walk.
async function newestModification(root: string): Promise<number | null> {
  let newest = 0;
  let hasBytes = false;
  async function visit(file: string) {
    const info = await stat(file);
    if (!info || info.isSymbolicLink()) return;
    newest = Math.max(newest, info.mtimeMs);
    if (info.isFile() && info.size > 0) hasBytes = true;
    if (info.isDirectory()) {
      for (const child of await fs.readdir(file))
        await visit(path.join(file, child));
    }
  }
  await visit(root);
  return hasBytes ? newest : null;
}

/** App-owned storage only. Never derives a deletion target from a source path. */
export class ManagedStorage {
  private cleaningCache = false;
  private inFlightLists = new Map<string, Promise<StorageInventory>>();
  constructor(
    readonly dataPath: string,
    readonly cachePath: string,
    readonly profilePath: string,
    private ownership: ProjectOwnership,
  ) {}

  private async projectDirectory(root: string, id: string) {
    if (!PROJECT_ID.test(id))
      throw new Error("Invalid stored project identifier.");
    for (const target of [
      root,
      path.join(root, "projects"),
      path.join(root, "projects", id),
    ]) {
      const info = await stat(target);
      if (info && (!info.isDirectory() || info.isSymbolicLink()))
        throw new Error("Project storage must be a real directory.");
    }
    return path.join(root, "projects", id);
  }

  private async readRegistryEntries() {
    const registry = await readJson(
      path.join(this.dataPath, "project-registry.json"),
    );
    if (
      registry &&
      (registry.version !== 1 || !Array.isArray(registry.projects))
    )
      throw new Error("Unsupported project storage registry.");
    const entries = new Map<string, RegisteredProject>();
    for (const entry of registry?.projects ?? []) {
      if (
        !PROJECT_ID.test(entry.id) ||
        !Array.isArray(entry.paths) ||
        !entry.paths.every(
          (item: unknown) => typeof item === "string" && path.isAbsolute(item),
        )
      )
        throw new Error("Invalid project storage registry.");
      entries.set(entry.id, {
        paths: entry.paths,
        role: projectRole(entry.role),
      });
    }
    for (const root of [this.dataPath, this.cachePath]) {
      const parent = path.join(root, "projects");
      const info = await stat(parent);
      if (!info) continue;
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error("Project storage must be a real directory.");
      for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          PROJECT_ID.test(entry.name) &&
          !entries.has(entry.name)
        )
          entries.set(entry.name, { paths: [], role: "author" });
      }
    }
    return entries;
  }

  private async readProjectMetadata(id: string, registered: RegisteredProject) {
    const dataPath = await this.projectDirectory(this.dataPath, id);
    const cachePath = await this.projectDirectory(this.cachePath, id);
    const hasCache = !!(await stat(cachePath));
    if (!hasCache && !(await stat(dataPath))) return null;
    const metadata = await readJson(path.join(dataPath, "project.json"));
    // A build without roles drops them from the registry. The project's own
    // metadata keeps its role, so it decides; an unknown role still fails.
    const role =
      metadata?.role === undefined
        ? registered.role
        : projectRole(metadata.role);
    const paths = [...registered.paths];
    if (
      typeof metadata?.currentPath === "string" &&
      path.isAbsolute(metadata.currentPath) &&
      !paths.includes(metadata.currentPath)
    )
      paths.unshift(metadata.currentPath);
    return { id, role, paths, dataPath, cachePath, hasCache };
  }

  private async *registeredProjects() {
    const claimed = new Set<string>();
    for (const [id, registered] of await this.readRegistryEntries()) {
      const project = await this.readProjectMetadata(id, registered);
      if (!project) continue;
      const resolvedPaths = await Promise.all(project.paths.map(canonicalPath));
      // Even duplicates reserve all their paths for later entries of this role.
      const claims = resolvedPaths.map((source) => `${project.role}:${source}`);
      const duplicate = claims.some((claim) => claimed.has(claim));
      for (const claim of claims) claimed.add(claim);
      yield { ...project, resolvedPaths, duplicate };
    }
  }

  async projectSummary(
    projectPath: string,
    role?: unknown,
  ): Promise<Pick<StoredProject, "id" | "role" | "totalBytes"> | null> {
    if (typeof projectPath !== "string" || !path.isAbsolute(projectPath))
      throw new Error("Invalid project path.");
    const targetRole = projectRole(role);
    const target = await canonicalPath(projectPath);
    for await (const project of this.registeredProjects()) {
      if (
        project.duplicate ||
        project.role !== targetRole ||
        !project.resolvedPaths.includes(target)
      )
        continue;
      const limit = createLimiter(SCAN_CONCURRENCY);
      const [data, cache] = await Promise.all([
        size(project.dataPath, undefined, limit),
        size(project.cachePath, undefined, limit),
      ]);
      return { id: project.id, role: project.role, totalBytes: data + cache };
    }
    return null;
  }

  invalidatePendingLists() {
    this.inFlightLists.clear();
  }

  async list(recentPaths: string[] = []): Promise<StorageInventory> {
    if (
      !Array.isArray(recentPaths) ||
      !recentPaths.every(
        (item) => typeof item === "string" && path.isAbsolute(item),
      )
    )
      throw new Error("Invalid recent project paths.");
    const paths = [...new Set(recentPaths)].sort();
    const key = JSON.stringify(paths);
    const pending = this.inFlightLists.get(key);
    if (pending) return pending;
    const scan = this.scan(paths).finally(() => {
      if (this.inFlightLists.get(key) === scan) this.inFlightLists.delete(key);
    });
    this.inFlightLists.set(key, scan);
    return scan;
  }

  private async scan(recentPaths: string[]): Promise<StorageInventory> {
    const recent = new Set(await Promise.all(recentPaths.map(canonicalPath)));
    const limit = createLimiter(SCAN_CONCURRENCY);
    const projects: (Omit<StoredProject, "isOpen"> & {
      resolvedPaths: string[];
    })[] = [];
    for await (const project of this.registeredProjects()) {
      const { id, dataPath, cachePath, role, paths, resolvedPaths, duplicate } =
        project;
      let sourceAvailable = false;
      for (const source of paths) {
        try {
          if ((await fs.stat(source)).isDirectory()) sourceAvailable = true;
        } catch {
          /* Retained project may be offline. */
        }
      }
      const history = path.join(dataPath, "history.git");
      const sessions = path.join(dataPath, "sessions");
      const workspaces = path.join(dataPath, "agent-workspaces");
      const [
        historyBytes,
        sessionsBytes,
        workspaceBytes,
        otherBytes,
        cacheBytes,
      ] = await Promise.all([
        size(history, undefined, limit),
        size(sessions, undefined, limit),
        size(workspaces, undefined, limit),
        size(dataPath, new Set([history, sessions, workspaces]), limit),
        size(cachePath, undefined, limit),
      ]);
      const agentBytes = sessionsBytes + workspaceBytes;
      const dataBytes = historyBytes + agentBytes + otherBytes;
      const settings = await readJson(
        path.join(dataPath, "history-settings.json"),
      );
      projects.push({
        id,
        role,
        duplicate,
        paths,
        name: paths[0]
          ? path.basename(paths[0])
          : `Stored project ${id.slice(0, 8)}`,
        sourceAvailable,
        isRecent:
          !duplicate && resolvedPaths.some((source) => recent.has(source)),
        resolvedPaths,
        historyBytes,
        agentBytes,
        otherBytes,
        cacheBytes,
        totalBytes: dataBytes + cacheBytes,
        historyLimitBytes: Number.isSafeInteger(settings?.storageLimitBytes)
          ? settings!.storageLimitBytes!
          : DEFAULT_LIMIT,
        dataPath,
        cachePath,
      });
    }
    projects.sort(
      (a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name),
    );
    const browserCache = path.join(this.profilePath, "Cache");
    const codeCache = path.join(this.profilePath, "Code Cache");
    const managed = new Set([this.dataPath, this.cachePath]);
    const [sharedData, sharedCache, profileBytes, browserBytes, codeBytes] =
      await Promise.all([
        size(this.dataPath, new Set(projects.map((p) => p.dataPath)), limit),
        size(this.cachePath, new Set(projects.map((p) => p.cachePath)), limit),
        size(
          this.profilePath,
          new Set([...managed, browserCache, codeCache]),
          limit,
        ),
        size(browserCache, managed, limit),
        size(codeCache, managed, limit),
      ]);
    const browserCacheBytes = browserBytes + codeBytes;
    const sharedBytes = sharedData + sharedCache;
    const managedBytes =
      sharedBytes +
      projects.reduce((sum, project) => sum + project.totalBytes, 0);
    return {
      // Sample ownership after all I/O, even for callers of an invalidated scan.
      projects: projects.map(({ resolvedPaths, ...project }) => ({
        ...project,
        isOpen: this.ownership.hasOpenPaths(resolvedPaths),
      })),
      totalBytes: managedBytes + profileBytes + browserCacheBytes,
      sharedBytes,
      profileBytes,
      browserCacheBytes,
      dataPath: this.dataPath,
      cachePath: this.cachePath,
      profilePath: this.profilePath,
    };
  }

  async cleanupUnusedCaches(now = Date.now()): Promise<string[]> {
    if (this.cleaningCache) return [];
    this.cleaningCache = true;
    try {
      const schedulePath = path.join(this.dataPath, "cache-cleanup.json");
      const schedule = await readJson(schedulePath);
      if (
        typeof schedule?.lastCleanupAt === "number" &&
        now >= schedule.lastCleanupAt &&
        now - schedule.lastCleanupAt < CACHE_CLEANUP_INTERVAL_MS
      )
        return [];
      const removed: string[] = [];
      for (const [id, registered] of await this.readRegistryEntries()) {
        const project = await this.readProjectMetadata(id, registered);
        if (!project?.hasCache || project.paths.length === 0) continue;
        const resolvedPaths = await Promise.all(
          project.paths.map(canonicalPath),
        );
        if (this.ownership.hasOpenPaths(resolvedPaths)) continue;
        try {
          if (!(await fs.readdir(project.cachePath)).length) continue;
          await this.ownership.withStorageMaintenance(
            project.paths,
            async () => {
              const data = await this.projectDirectory(
                this.dataPath,
                project.id,
              );
              const cache = await this.projectDirectory(
                this.cachePath,
                project.id,
              );
              // Native storage resolution rewrites this metadata on open/compile.
              // Unknown age is retained; newer cache writes also postpone cleanup.
              const metadata = await stat(path.join(data, "project.json"));
              if (!metadata?.isFile() || metadata.isSymbolicLink()) return;
              // Round up sub-millisecond filesystem timestamps at the age boundary.
              if (now - Math.ceil(metadata.mtimeMs) <= CACHE_MAX_IDLE_MS)
                return;
              const newest = await newestModification(cache);
              if (
                newest === null ||
                now - Math.ceil(newest) <= CACHE_MAX_IDLE_MS
              )
                return;
              try {
                await fs.rm(cache, { recursive: true, force: true });
                removed.push(project.id);
              } finally {
                this.invalidatePendingLists();
              }
            },
          );
        } catch (error) {
          // A project can open between inventory and the maintenance reservation.
          // Leave its cache intact and allow other projects to be checked.
          console.warn("Project cache cleanup skipped", project.id, error);
        }
      }
      await fs.mkdir(this.dataPath, { recursive: true });
      const temp = `${schedulePath}.${randomUUID()}.tmp`;
      try {
        try {
          await fs.writeFile(
            temp,
            JSON.stringify({ version: 1, lastCleanupAt: now }),
          );
          await fs.rename(temp, schedulePath);
        } finally {
          await fs.rm(temp, { force: true });
        }
      } finally {
        this.invalidatePendingLists();
      }
      return removed;
    } finally {
      this.cleaningCache = false;
    }
  }

  private async find(id: string) {
    if (!PROJECT_ID.test(id))
      throw new Error("Invalid stored project identifier.");
    const registered = (await this.readRegistryEntries()).get(id);
    const entry =
      registered && (await this.readProjectMetadata(id, registered));
    if (!entry)
      throw new Error(
        "This project no longer has stored data. Refresh Storage.",
      );
    return entry;
  }

  async clear(
    id: string,
    action: StorageAction,
    clearRecovery?: (paths: string[], role: ProjectRole) => Promise<void>,
  ) {
    if (!["cache", "history", "agent", "all"].includes(action))
      throw new Error("Unknown storage action.");
    const entry = await this.find(id);
    await this.ownership.withStorageMaintenance(entry.paths, async () => {
      const data = await this.projectDirectory(this.dataPath, id);
      const cache = await this.projectDirectory(this.cachePath, id);
      if (
        action === "all" &&
        entry.role === "author" &&
        (await stat(path.join(data, "reviewer")))
      )
        throw new Error(
          "This author project has reviewer data. Remove that data separately before clearing author storage.",
        );
      if (
        (action === "history" || action === "agent") &&
        (await hasPrivateAgentStorage(path.join(data, "history.git")))
      ) {
        throw new Error(
          action === "history"
            ? "This history shares storage with agent proposals. Use Clear History in Rewind to preserve those proposals."
            : "Agent proposals use shared Git storage. Open the project and finish or discard its proposals before clearing agent data.",
        );
      }
      const targets =
        action === "cache"
          ? [cache]
          : action === "history"
            ? [path.join(data, "history.git")]
            : action === "agent"
              ? [
                  path.join(data, "sessions"),
                  path.join(data, "agent-workspaces"),
                ]
              : [data, cache];
      try {
        if (action === "agent" || action === "all")
          await clearRecovery?.(entry.paths, entry.role);
        for (const target of targets) {
          // rm unlinks a symlink itself without traversing outside our roots.
          await fs.rm(target, { recursive: true, force: true });
        }
      } finally {
        this.invalidatePendingLists();
      }
      // Keep the registry identity: opening the same path reconnects to the
      // retained categories, or creates fresh storage after explicit removal.
    });
  }

  async setHistoryLimit(id: string, bytes: number) {
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 10 * 1024 * 1024 ||
      bytes > 100 * 1024 ** 3
    )
      throw new Error("History budget must be between 10 MB and 100 GB.");
    const entry = await this.find(id);
    await this.ownership.withStorageMaintenance(entry.paths, async () => {
      const data = await this.projectDirectory(this.dataPath, id);
      await fs.mkdir(data, { recursive: true });
      const temp = path.join(data, `history-settings-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(
          temp,
          JSON.stringify({ version: 1, storageLimitBytes: bytes }),
        );
        await fs.rename(temp, path.join(data, "history-settings.json"));
        this.invalidatePendingLists();
      } finally {
        await fs.rm(temp, { force: true });
      }
    });
  }

  async revealPath(id?: string) {
    if (!id) return this.dataPath;
    const entry = await this.find(id);
    return (await stat(entry.dataPath)) ? entry.dataPath : entry.cachePath;
  }
}
