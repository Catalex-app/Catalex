import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createLimiter, ManagedStorage, size } from "./managed-storage";
import { ProjectOwnership } from "./project-ownership";

const id = "11111111-1111-4111-8111-111111111111";
const orphanId = "22222222-2222-4222-8222-222222222222";
let root: string;
let source: string;
let data: string;
let cache: string;
let entry: string;
let ownership: ProjectOwnership;
let storage: ManagedStorage;
async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "catalex-storage-test-"));
  source = path.join(root, "source");
  data = path.join(root, "profile/data");
  cache = path.join(root, "profile/project-cache");
  entry = path.join(data, "projects", id);
  await write(path.join(source, "main.tex"), "source content");
  await write(path.join(source, ".git/config"), "user remote configuration");
  await write(
    path.join(data, "project-registry.json"),
    JSON.stringify({ version: 1, projects: [{ id, paths: [source] }] }),
  );
  await write(
    path.join(entry, "project.json"),
    JSON.stringify({ version: 1, projectId: id, currentPath: source }),
  );
  await write(path.join(entry, "history.git/objects/blob"), "saved history");
  await write(path.join(entry, "sessions/chat.json"), "saved session");
  await write(
    path.join(entry, "agent-workspaces/draft/main.tex"),
    "agent draft",
  );
  await write(
    path.join(cache, "projects", id, "latex-build/main.pdf"),
    "cached preview",
  );
  await write(path.join(root, "profile/Preferences"), "profile settings");
  ownership = new ProjectOwnership();
  storage = new ManagedStorage(
    data,
    cache,
    path.join(root, "profile"),
    ownership,
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe("managed project storage", () => {
  it("lists author and reviewer identities for the same folder and preserves author recovery during reviewer cleanup", async () => {
    await write(
      path.join(data, "project-registry.json"),
      JSON.stringify({
        version: 1,
        projects: [
          { id, paths: [source] },
          { id: orphanId, paths: [source], role: "reviewer" },
        ],
      }),
    );
    const reviewRoot = path.join(data, "projects", orphanId);
    await write(
      path.join(reviewRoot, "project.json"),
      JSON.stringify({ currentPath: source, role: "reviewer" }),
    );
    await write(
      path.join(reviewRoot, "reviews/review/workflow.json"),
      "saved deliberation",
    );
    const projects = (await storage.list()).projects;
    expect(projects.find((project) => project.id === id)?.role).toBe("author");
    expect(projects.find((project) => project.id === orphanId)?.role).toBe(
      "reviewer",
    );
    let recoveryCleared = false;
    await storage.clear(orphanId, "agent", async () => {
      recoveryCleared = true;
    });
    expect(recoveryCleared).toBe(true);
    expect(
      await fs.readFile(path.join(entry, "sessions/chat.json"), "utf8"),
    ).toBe("saved session");
    expect(
      await fs.readFile(
        path.join(reviewRoot, "reviews/review/workflow.json"),
        "utf8",
      ),
    ).toBe("saved deliberation");
    const reviewCache = path.join(cache, "projects", orphanId);
    await write(
      path.join(reviewCache, "reviews/first/preview.pdf"),
      "review cache",
    );
    await write(
      path.join(reviewRoot, "reviews/first/summary.md"),
      "Human summary",
    );
    await write(
      path.join(reviewRoot, "reviews/second/feedback.md"),
      "Other review",
    );
    await write(
      path.join(
        reviewRoot,
        "reviews/first/runtime-data/review-assistance/draft/candidate/summary.md",
      ),
      "Agent proposal",
    );
    const lease = await ownership.acquire(
      source,
      "reviewer-window",
      undefined,
      "reviewer",
    );
    await expect(storage.clear(orphanId, "all")).rejects.toThrow(
      "Close this project",
    );
    expect(
      await fs.readFile(
        path.join(reviewRoot, "reviews/first/summary.md"),
        "utf8",
      ),
    ).toBe("Human summary");
    ownership.release(lease, "reviewer-window");
    await storage.clear(orphanId, "all", async () => {
      recoveryCleared = true;
    });
    expect(recoveryCleared).toBe(true);
    await expect(fs.stat(reviewRoot)).rejects.toThrow();
    await expect(fs.stat(reviewCache)).rejects.toThrow();
    expect(
      await fs.readFile(path.join(entry, "sessions/chat.json"), "utf8"),
    ).toBe("saved session");
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
    expect(await fs.readFile(path.join(source, ".git/config"), "utf8")).toBe(
      "user remote configuration",
    );
    expect(
      await fs.readFile(path.join(root, "profile/Preferences"), "utf8"),
    ).toBe("profile settings");
    expect(
      JSON.parse(
        await fs.readFile(path.join(data, "project-registry.json"), "utf8"),
      ).projects.find((project: { id: string }) => project.id === orphanId)
        .role,
    ).toBe("reviewer");
  });

  it("takes each project's role from its own metadata when another build dropped it from the registry", async () => {
    const second = "33333333-3333-4333-8333-333333333333";
    // A build without roles rewrote the registry, so every entry reads as Author.
    await write(
      path.join(data, "project-registry.json"),
      JSON.stringify({
        version: 1,
        projects: [
          { id, paths: [source] },
          { id: orphanId, paths: [source], role: "author" },
          { id: second, paths: [source] },
        ],
      }),
    );
    for (const reviewer of [orphanId, second]) {
      await write(
        path.join(data, "projects", reviewer, "project.json"),
        JSON.stringify({ currentPath: source, role: "reviewer" }),
      );
      await write(
        path.join(data, "projects", reviewer, "reviews/review/workflow.json"),
        "saved deliberation",
      );
    }
    const projects = (await storage.list([source])).projects;
    const summary = (project: string) => {
      const found = projects.find((item) => item.id === project)!;
      return [found.role, found.duplicate, found.isRecent];
    };
    expect(summary(id)).toEqual(["author", false, true]);
    // The first Reviewer project registered for the folder is the one that opens.
    expect(summary(orphanId)).toEqual(["reviewer", false, true]);
    expect(summary(second)).toEqual(["reviewer", true, false]);

    // Clearing a Reviewer project's agent data never touches the Author project.
    let recoveryCleared = false;
    await storage.clear(second, "agent", async () => {
      recoveryCleared = true;
    });
    expect(recoveryCleared).toBe(true);
    expect(
      await fs.readFile(path.join(entry, "sessions/chat.json"), "utf8"),
    ).toBe("saved session");

    await write(
      path.join(data, "projects", second, "project.json"),
      JSON.stringify({ currentPath: source, role: "editor" }),
    );
    await expect(storage.list()).rejects.toThrow("Unknown project role");
  });

  it("rejects unknown registry roles rather than treating them as author", async () => {
    await write(
      path.join(data, "project-registry.json"),
      JSON.stringify({
        version: 1,
        projects: [{ id, paths: [source], role: "unknown" }],
      }),
    );
    await expect(storage.list()).rejects.toThrow("Unknown project role");
  });

  it("protects reviewer records from full author cleanup and retains them during category cleanup", async () => {
    const review = path.join(entry, "reviewer/reviews/paper/review.json");
    await write(review, '{"id":"keep-review"}');
    await expect(storage.clear(id, "all")).rejects.toThrow("reviewer data");
    for (const action of ["cache", "agent", "history"] as const)
      await storage.clear(id, action);
    expect(await fs.readFile(review, "utf8")).toBe('{"id":"keep-review"}');
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
  });
  it.each([
    "cache",
    "history",
    "agent",
    "all",
  ] as const)("%s cleanup respects live comment and source boundaries", async (action) => {
    const comments = ["human.json", "agent.json"].map((name) =>
      path.join(entry, "comments", name),
    );
    for (const file of comments) await write(file, '{"comments":[]}');
    await storage.clear(id, action);
    for (const file of comments) {
      if (action === "all")
        await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
      else expect(await fs.readFile(file, "utf8")).toBe('{"comments":[]}');
    }
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
    expect(await fs.readFile(path.join(source, ".git/config"), "utf8")).toBe(
      "user remote configuration",
    );
  });

  it("inventories retained, unavailable and orphan projects independently of recents", async () => {
    await write(
      path.join(data, "projects", orphanId, "project.json"),
      JSON.stringify({ currentPath: path.join(root, "missing") }),
    );
    await write(path.join(data, "projects/stray"), "shared data");
    await write(path.join(cache, "projects/stray/notes"), "shared cache");
    await write(
      path.join(root, "profile/Cache/items/resource"),
      "cached resource",
    );
    await write(path.join(root, "profile/Code Cache/js/code"), "cached code");
    for (const folder of [
      entry,
      path.join(entry, "history.git/objects"),
      path.join(cache, "projects", id),
      path.join(data, "projects"),
      path.join(root, "profile/Cache/items"),
      path.join(root, "profile"),
    ])
      await fs.symlink(source, path.join(folder, "outside"), "junction");
    const read = vi.spyOn(fs, "readdir");
    const inventory = await storage.list();
    expect(inventory.projects).toHaveLength(2);
    expect(
      inventory.projects.find((project) => project.id === orphanId)
        ?.sourceAvailable,
    ).toBe(false);
    const project = inventory.projects.find((project) => project.id === id)!;
    expect(project.historyBytes).toBe(Buffer.byteLength("saved history"));
    expect(project.agentBytes).toBe(
      Buffer.byteLength("saved sessionagent draft"),
    );
    expect(project.cacheBytes).toBe(Buffer.byteLength("cached preview"));
    expect(project.otherBytes).toBe(
      (await fs.stat(path.join(entry, "project.json"))).size,
    );
    expect(project.totalBytes).toBe(
      project.historyBytes +
        project.agentBytes +
        project.otherBytes +
        project.cacheBytes,
    );
    expect(inventory.sharedBytes).toBe(
      (await fs.stat(path.join(data, "project-registry.json"))).size +
        Buffer.byteLength("shared datashared cache"),
    );
    for (const folder of [
      entry,
      path.join(entry, "history.git"),
      path.join(entry, "sessions"),
      path.join(entry, "agent-workspaces"),
      path.join(cache, "projects", id),
      path.join(root, "profile/Cache"),
      path.join(root, "profile/Code Cache"),
    ])
      expect(read.mock.calls.filter(([dir]) => dir === folder)).toHaveLength(1);
    expect(inventory.browserCacheBytes).toBe(
      Buffer.byteLength("cached resourcecached code"),
    );
    expect(inventory.profileBytes).toBe(Buffer.byteLength("profile settings"));
    expect(inventory.totalBytes).toBe(
      inventory.projects.reduce((sum, project) => sum + project.totalBytes, 0) +
        inventory.sharedBytes +
        inventory.profileBytes +
        inventory.browserCacheBytes,
    );
  });

  it("sizes only the first matching project for a canonical path and role", async () => {
    const alias = path.join(root, "alias");
    await fs.symlink(source, alias, "junction");
    const duplicate = "33333333-3333-4333-8333-333333333333";
    await write(
      path.join(data, "project-registry.json"),
      JSON.stringify({
        version: 1,
        projects: [
          { id, paths: [source] },
          { id: duplicate, paths: [alias] },
          { id: orphanId, paths: [source] },
        ],
      }),
    );
    const review = path.join(data, "projects", orphanId);
    await write(
      path.join(review, "project.json"),
      JSON.stringify({ role: "reviewer" }),
    );
    await write(
      path.join(data, "projects", duplicate, "large"),
      "x".repeat(1024),
    );
    const projects = (await storage.list()).projects;
    const read = vi.spyOn(fs, "readdir");
    for (const [projectId, role] of [
      [id, "author"],
      [orphanId, "reviewer"],
    ] as const) {
      read.mockClear();
      expect(await storage.projectSummary(alias, role)).toEqual({
        id: projectId,
        role,
        totalBytes: projects.find((p) => p.id === projectId)!.totalBytes,
      });
      for (const [dir] of read.mock.calls) {
        expect(
          [data, cache].some(
            (base) =>
              dir === path.join(base, "projects") ||
              String(dir).startsWith(path.join(base, "projects", projectId)),
          ),
        ).toBe(true);
      }
    }
    expect(await storage.projectSummary(path.join(root, "absent"))).toBeNull();
    await expect(storage.projectSummary("relative")).rejects.toThrow(
      "Invalid project path",
    );
    await expect(storage.projectSummary(source, "editor")).rejects.toThrow(
      "Unknown project role",
    );
  });

  it("reserves every path of a duplicate for subsequent summaries", async () => {
    const second = path.join(root, "second");
    const third = "33333333-3333-4333-8333-333333333333";
    await write(
      path.join(data, "project-registry.json"),
      JSON.stringify({
        version: 1,
        projects: [
          { id, paths: [source] },
          { id: orphanId, paths: [source, second] },
          { id: third, paths: [second] },
        ],
      }),
    );
    for (const key of [orphanId, third])
      await write(path.join(data, "projects", key, "notes"), "duplicate");
    const { projects } = await storage.list([second]);
    for (const key of [orphanId, third])
      expect(projects.find((project) => project.id === key)).toMatchObject({
        duplicate: true,
        isRecent: false,
      });
    expect(await storage.projectSummary(second)).toBeNull();
  });

  it("manages storage without sizing projects or Chromium caches", async () => {
    const other = path.join(data, "projects", orphanId);
    await write(path.join(other, "history.git/object"), "unrelated");
    const list = vi.spyOn(storage, "list");
    const read = vi.spyOn(fs, "readdir");
    const stat = vi.spyOn(fs, "lstat");
    expect(await storage.revealPath(id)).toBe(entry);
    await storage.setHistoryLimit(id, 100 * 1024 ** 2);
    await storage.clear(id, "agent");
    expect(
      stat.mock.calls.some(([file]) => String(file).startsWith(other)),
    ).toBe(false);
    await storage.cleanupUnusedCaches();
    expect(list).not.toHaveBeenCalled();
    for (const [dir] of read.mock.calls) {
      expect([
        path.join(data, "projects"),
        path.join(cache, "projects"),
        path.join(cache, "projects", id),
      ]).toContain(dir);
    }
    expect(
      stat.mock.calls.some(([file]) =>
        String(file).includes(path.join("history.git", "objects")),
      ),
    ).toBe(false);
  });

  it("bounds concurrent file stats across nested directories and skips vanished files", async () => {
    const files = Array.from({ length: 96 }, (_, index) =>
      path.join(entry, "sessions", String(index % 8), String(index)),
    );
    await Promise.all(files.map((file) => write(file, "x")));
    const lstat = fs.lstat;
    let active = 0;
    let peak = 0;
    vi.spyOn(fs, "lstat").mockImplementation(async (file, options) => {
      if (file === files[0])
        throw Object.assign(new Error("removed"), { code: "ENOENT" });
      peak = Math.max(peak, ++active);
      try {
        return await lstat(file, options);
      } finally {
        active--;
      }
    });
    const [project] = (await storage.list()).projects;
    expect(project.agentBytes).toBe(
      Buffer.byteLength("saved sessionagent draft") + files.length - 1,
    );
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(32);
  });

  it("skips a directory swapped for a symlink after its parent was read", async () => {
    const parent = path.join(entry, "sessions");
    const child = path.join(parent, "swapped");
    await fs.mkdir(child);
    const readdir = fs.readdir;
    const read = vi
      .spyOn(fs, "readdir")
      .mockImplementation(async (dir, options) => {
        const entries = await readdir(dir, options);
        if (dir === parent) {
          await fs.rmdir(child);
          await fs.symlink(source, child, "junction");
        }
        return entries;
      });
    const [project] = (await storage.list()).projects;
    expect(project.agentBytes).toBe(
      Buffer.byteLength("saved sessionagent draft"),
    );
    expect(read.mock.calls.some(([dir]) => dir === child)).toBe(false);
  });

  it("bounds both active and outstanding work on branching and flat trees", async () => {
    const tree = path.join(root, "branching");
    const flat = path.join(root, "flat");
    const files = Array.from({ length: 256 }, (_, i) => String(i));
    await Promise.all(
      files.map(async (name, i) => {
        // Four branches per level, three levels deep, four files per leaf.
        const parts = i.toString(4).padStart(4, "0").split("");
        await write(path.join(tree, ...parts), "abc");
        await write(path.join(flat, name), "abc");
      }),
    );
    for (const [dir, slots] of [
      [tree, 8],
      [flat, 32],
    ] as const) {
      const limit = createLimiter(slots);
      let outstanding = 0;
      let active = 0;
      let peakOutstanding = 0;
      let peakActive = 0;
      const bytes = await size(dir, undefined, async (operation) => {
        peakOutstanding = Math.max(peakOutstanding, ++outstanding);
        try {
          return await limit(async () => {
            peakActive = Math.max(peakActive, ++active);
            try {
              return await operation();
            } finally {
              active--;
            }
          });
        } finally {
          outstanding--;
        }
      });
      expect(bytes).toBe(files.length * 3);
      expect(peakActive).toBe(slots);
      expect(peakOutstanding).toBe(32);
      expect([active, outstanding]).toEqual([0, 0]);
    }
  });

  it("settles outstanding work on the first sizing error and releases the limiter", async () => {
    const dir = path.join(root, "unreadable");
    await Promise.all(
      Array.from({ length: 64 }, (_, i) =>
        write(path.join(dir, String(i)), "x"),
      ),
    );
    const limit = createLimiter(4);
    let started = 0;
    let settled = 0;
    await expect(
      size(dir, undefined, (operation) =>
        limit(async () => {
          const call = ++started;
          try {
            if (call === 2) throw new Error("denied");
            if (call === 3) throw new Error("later failure");
            return await operation();
          } finally {
            settled++;
          }
        }),
      ),
    ).rejects.toThrow("denied");
    expect(started).toBeLessThan(65);
    expect(settled).toBe(started);
    expect(await size(dir, undefined, limit)).toBe(64);
  });

  it("shares only in-flight inventories with the same recent paths", async () => {
    const read = vi.spyOn(fs, "readdir");
    const [a, b, c] = await Promise.all([
      storage.list([root, source]),
      storage.list([source, root, source]),
      storage.list([]),
    ]);
    expect(a).toBe(b);
    expect(a.projects[0].isRecent).toBe(true);
    expect(c.projects[0].isRecent).toBe(false);
    expect(read.mock.calls.filter(([dir]) => dir === entry)).toHaveLength(2);
    expect(await storage.list([])).not.toBe(c);
  });

  function pauseProfileScan() {
    let resume!: () => void;
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const release = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const readdir = fs.readdir;
    vi.spyOn(fs, "readdir").mockImplementation(async (dir, options) => {
      if (dir === storage.profilePath) {
        reached();
        await release;
      }
      return readdir(dir, options);
    });
    return { paused, resume };
  }

  it("reports current ownership when another window opens during a shared scan", async () => {
    const { paused, resume } = pauseProfileScan();
    const first = storage.list();
    await paused;
    const lease = await ownership.acquire(source, "other-window");
    const second = storage.list();
    resume();
    expect(await second).toBe(await first);
    expect((await second).projects[0].isOpen).toBe(true);
    ownership.release(lease, "other-window");
  });

  it("shares a fresh scan after a project closes with native history changes", async () => {
    ownership = new ProjectOwnership(() => storage.invalidatePendingLists());
    storage = new ManagedStorage(data, cache, storage.profilePath, ownership);
    const lease = await ownership.acquire(source, "writer");
    const { paused, resume } = pauseProfileScan();
    const before = storage.list();
    await paused;
    const bytes = 100 * 1024 ** 2;
    try {
      await write(
        path.join(entry, "history.git/objects/blob"),
        "x".repeat(8192),
      );
      await write(
        path.join(entry, "history-settings.json"),
        JSON.stringify({ storageLimitBytes: bytes }),
      );
      ownership.release(lease, "writer");
    } finally {
      resume();
    }
    const [old, fresh, shared] = await Promise.all([
      before,
      storage.list(),
      storage.list(),
    ]);
    expect(old.projects[0].historyBytes).toBe(
      Buffer.byteLength("saved history"),
    );
    expect(fresh).toBe(shared);
    expect(fresh.projects[0]).toMatchObject({
      isOpen: false,
      historyBytes: 8192,
      historyLimitBytes: bytes,
    });
  });

  it("discards a pending inventory even when a cache removal only partially succeeds", async () => {
    const folder = path.join(cache, "projects", id);
    const partial = path.join(folder, "partial");
    await write(partial, "gone");
    const rm = fs.rm;
    vi.spyOn(fs, "rm").mockImplementation(async (file, options) => {
      if (file !== folder) return rm(file, options);
      await rm(partial);
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    const { paused, resume } = pauseProfileScan();
    const before = storage.list();
    await paused;
    try {
      await expect(storage.clear(id, "cache")).rejects.toMatchObject({
        code: "EACCES",
      });
    } finally {
      resume();
    }
    const after = storage.list();
    expect((await before).projects[0].cacheBytes).toBe(
      Buffer.byteLength("cached previewgone"),
    );
    expect((await after).projects[0].cacheBytes).toBe(
      Buffer.byteLength("cached preview"),
    );
  });

  it("invalidates on a schedule-only cleanup but shares scans when it is not due", async () => {
    const { paused, resume } = pauseProfileScan();
    const before = storage.list();
    await paused;
    const now = Date.now();
    try {
      expect(await storage.cleanupUnusedCaches(now)).toEqual([]);
      const due = storage.list();
      expect(await storage.cleanupUnusedCaches(now + 1)).toEqual([]);
      const skipped = storage.list();
      resume();
      const fresh = await due;
      expect(fresh).not.toBe(await before);
      expect(await skipped).toBe(fresh);
      expect(fresh.sharedBytes).toBe(
        (await fs.stat(path.join(data, "project-registry.json"))).size +
          (await fs.stat(path.join(data, "cache-cleanup.json"))).size,
      );
    } finally {
      resume();
    }
  });

  it.each([
    "clear",
    "limit",
    "cleanup",
  ])("does not reuse a pending inventory after %s", async (action) => {
    const now = Date.now();
    await ageCache(now, 31);
    const { paused, resume } = pauseProfileScan();
    const before = storage.list();
    await paused;
    try {
      if (action === "clear") await storage.clear(id, "cache");
      else if (action === "limit")
        await storage.setHistoryLimit(id, 100 * 1024 ** 2);
      else expect(await storage.cleanupUnusedCaches(now)).toEqual([id]);
    } finally {
      resume();
    }
    const after = storage.list();
    const [old, fresh] = await Promise.all([before, after]);
    expect(old.projects[0].cacheBytes).toBeGreaterThan(0);
    expect(old.projects[0].historyLimitBytes).toBe(250 * 1024 ** 2);
    if (action === "limit")
      expect(fresh.projects[0].historyLimitBytes).toBe(100 * 1024 ** 2);
    else expect(fresh.projects[0].cacheBytes).toBe(0);
  });

  it("matches recent projects through canonical paths without treating open state as activity", async () => {
    const alias = path.join(root, "source-alias");
    await fs.symlink(source, alias);
    expect((await storage.list([alias])).projects[0]).toMatchObject({
      isRecent: true,
      isOpen: false,
      sourceAvailable: true,
    });
    expect((await storage.list([])).projects[0].isRecent).toBe(false);
  });

  it("clears categories separately without changing source Git or registry identity", async () => {
    await storage.clear(id, "cache");
    expect((await storage.list()).projects[0].cacheBytes).toBe(0);
    expect(
      await fs.readFile(path.join(entry, "history.git/objects/blob"), "utf8"),
    ).toBe("saved history");
    await storage.setHistoryLimit(id, 500 * 1024 ** 2);
    expect((await storage.list()).projects[0].historyLimitBytes).toBe(
      500 * 1024 ** 2,
    );
    await storage.clear(id, "history");
    expect(
      await fs.readFile(path.join(entry, "sessions/chat.json"), "utf8"),
    ).toBe("saved session");
    await storage.clear(id, "all");
    expect((await storage.list()).projects).toHaveLength(0);
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
    expect(await fs.readFile(path.join(source, ".git/config"), "utf8")).toBe(
      "user remote configuration",
    );
    expect(
      JSON.parse(
        await fs.readFile(path.join(data, "project-registry.json"), "utf8"),
      ).projects[0].id,
    ).toBe(id);
  });

  it("counts chat media as agent data and clears it without touching referenced files", async () => {
    const media = path.join(entry, "sessions/media/screenshot.png");
    const external = path.join(root, "external.png");
    await write(external, "original image");
    const before = (await storage.list()).projects[0].agentBytes;
    await write(media, "screenshot bytes");
    expect((await storage.list()).projects[0].agentBytes).toBe(
      before + Buffer.byteLength("screenshot bytes"),
    );
    await storage.clear(id, "history");
    await storage.clear(id, "cache");
    expect(await fs.readFile(media, "utf8")).toBe("screenshot bytes");
    await storage.clear(id, "agent");
    await expect(fs.stat(media)).rejects.toThrow();
    expect(await fs.readFile(external, "utf8")).toBe("original image");
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
  });

  it.each([
    [".git/refs/catalex/agents/draft/source", "saved checkpoint"],
    [".git/refs/heads/catalex-agent-draft", "saved checkpoint"],
    [".git/worktrees/draft/HEAD", "saved checkpoint"],
    [".git/packed-refs", "abcd refs/catalex/agents/draft/source\n"],
    [".git/packed-refs", "abcd refs/heads/catalex-agent-draft\n"],
  ])("protects shared proposal storage detected in %s", async (relative, contents) => {
    const protectedFile = path.join(entry, "history.git", relative);
    await write(protectedFile, contents);
    await expect(storage.clear(id, "history")).rejects.toThrow("Rewind");
    const clearRecovery = async () => {
      throw new Error("Must not clear recovery for a blocked operation");
    };
    await expect(storage.clear(id, "agent", clearRecovery)).rejects.toThrow(
      "finish or discard",
    );
    expect(await fs.readFile(protectedFile, "utf8")).toBe(contents);
    expect(
      await fs.readFile(path.join(entry, "sessions/chat.json"), "utf8"),
    ).toBe("saved session");
    // Explicit removal of all project data includes both sides of the shared
    // relationship and is still allowed for a closed project.
    await storage.clear(id, "all");
    await expect(fs.stat(protectedFile)).rejects.toThrow();
  });

  it("blocks cleanup and budget changes for projects open in any window", async () => {
    const lease = await ownership.acquire(source, "other-window");
    expect((await storage.list()).projects[0].isOpen).toBe(true);
    for (const action of ["cache", "history", "agent", "all"] as const)
      await expect(storage.clear(id, action)).rejects.toThrow(
        "Close this project",
      );
    await expect(storage.setHistoryLimit(id, 100 * 1024 ** 2)).rejects.toThrow(
      "Close this project",
    );
    ownership.release(lease, "other-window");
    await storage.clear(id, "agent");
    expect((await storage.list()).projects[0].agentBytes).toBe(0);
  });

  it("does not follow symlinks or accept arbitrary paths for cleanup", async () => {
    await fs.symlink(
      source,
      path.join(entry, "source-link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(storage.clear("../../source", "all")).rejects.toThrow(
      "Invalid",
    );
    await expect(storage.clear(id, "unknown" as "all")).rejects.toThrow(
      "Unknown",
    );
    await storage.clear(id, "all");
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
    await fs.symlink(
      source,
      entry,
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(storage.clear(id, "all")).rejects.toThrow("real directory");
  });

  it("supports cleanup after the source folder has disappeared", async () => {
    await fs.rm(source, { recursive: true });
    expect((await storage.list()).projects[0].sourceAvailable).toBe(false);
    await storage.clear(id, "history");
    expect((await storage.list()).projects[0].historyBytes).toBe(0);
  });

  it("holds the project closed while storage work is running, then releases it on failure", async () => {
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const operation = ownership.withStorageMaintenance([source], async () => {
      entered();
      await held;
      throw new Error("cleanup failed");
    });
    const rejected = expect(operation).rejects.toThrow("cleanup failed");
    await ready;
    await expect(ownership.acquire(source, "new-window")).rejects.toThrow(
      "being managed",
    );
    await expect(
      ownership.withStorageMaintenance([source], async () => {}),
    ).rejects.toThrow("already being managed");
    finish();
    await rejected;
    await expect(ownership.acquire(source, "new-window")).resolves.toBeTypeOf(
      "string",
    );
  });
});

const day = 24 * 60 * 60 * 1000;
async function ageCache(now: number, days: number) {
  const stamp = new Date(now - days * day);
  async function age(file: string) {
    const info = await fs.lstat(file);
    if (info.isDirectory())
      for (const child of await fs.readdir(file))
        await age(path.join(file, child));
    await fs.utimes(file, stamp, stamp);
  }
  await age(path.join(cache, "projects", id));
  await fs.utimes(path.join(entry, "project.json"), stamp, stamp);
}

describe("automatic project cache cleanup", () => {
  it("clears only cache older than 30 days, retaining source, history and sessions", async () => {
    const now = Date.now();
    await ageCache(now, 31);
    expect(await storage.cleanupUnusedCaches(now)).toEqual([id]);
    await expect(
      fs.stat(path.join(cache, "projects", id)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
    expect(await fs.readFile(path.join(source, ".git/config"), "utf8")).toBe(
      "user remote configuration",
    );
    expect(
      await fs.readFile(path.join(entry, "history.git/objects/blob"), "utf8"),
    ).toBe("saved history");
    expect(
      await fs.readFile(path.join(entry, "sessions/chat.json"), "utf8"),
    ).toBe("saved session");
  });

  it("retains caches containing only empty files", async () => {
    const now = Date.now();
    const pdf = path.join(cache, "projects", id, "latex-build/main.pdf");
    await fs.truncate(pdf);
    await ageCache(now, 31);
    expect(await storage.cleanupUnusedCaches(now)).toEqual([]);
    expect((await fs.stat(pdf)).size).toBe(0);
  });

  it("keeps recently used cache and the exact 30-day boundary", async () => {
    const now = Date.now();
    await ageCache(now, 30);
    expect(await storage.cleanupUnusedCaches(now)).toEqual([]);
    await ageCache(now, 40);
    const metadata = path.join(entry, "project.json");
    await fs.utimes(metadata, new Date(now), new Date(now));
    expect(await storage.cleanupUnusedCaches(now + day)).toEqual([]);
    await ageCache(now, 40);
    await fs.writeFile(
      path.join(cache, "projects", id, "latex-build/main.pdf"),
      "new compile",
    );
    expect(await storage.cleanupUnusedCaches(now + 2 * day)).toEqual([]);
  });

  it("skips open projects and persists the daily check across app restarts", async () => {
    const now = Date.now();
    await ageCache(now, 31);
    const token = await ownership.acquire(source, "main");
    expect(await storage.cleanupUnusedCaches(now)).toEqual([]);
    ownership.release(token, "main");
    const restarted = new ManagedStorage(
      data,
      cache,
      path.join(root, "profile"),
      ownership,
    );
    expect(await restarted.cleanupUnusedCaches(now + day - 1)).toEqual([]);
    expect(await restarted.cleanupUnusedCaches(now + day)).toEqual([id]);
  });

  it("keeps cache with unknown metadata age and does not follow cache symlinks", async () => {
    const now = Date.now();
    await ageCache(now, 31);
    await fs.rm(path.join(entry, "project.json"));
    expect(await storage.cleanupUnusedCaches(now)).toEqual([]);
    await fs.symlink(source, path.join(cache, "projects", id, "outside"));
    await write(
      path.join(entry, "project.json"),
      JSON.stringify({ currentPath: source }),
    );
    await fs.utimes(
      path.join(entry, "project.json"),
      new Date(now - 31 * day),
      new Date(now - 31 * day),
    );
    await fs.utimes(
      path.join(cache, "projects", id),
      new Date(now - 31 * day),
      new Date(now - 31 * day),
    );
    expect(await storage.cleanupUnusedCaches(now + day)).toEqual([id]);
    expect(await fs.readFile(path.join(source, "main.tex"), "utf8")).toBe(
      "source content",
    );
  });
});
