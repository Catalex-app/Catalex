import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ProjectOwnership } from "./project-ownership";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ownership-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("project ownership", () => {
  it("blocks other windows across roles and frees the folder on release", async () => {
    const registry = new ProjectOwnership();
    const authorLease = await registry.acquire(root, "author");
    await expect(
      registry.acquire(root, "reviewer", undefined, "reviewer"),
    ).rejects.toThrow(
      "This folder is open as an Author project in another window. Use Go to window in Projects.",
    );
    await expect(registry.acquire(root, "second-author")).rejects.toThrow(
      "This project is open in another window. Use Go to window in Projects.",
    );
    registry.release(authorLease, "author");
    await registry.acquire(root, "reviewer", undefined, "reviewer");
    expect(await registry.owner(root)).toBeNull();
    expect(await registry.owner(root, "reviewer")).toBe("reviewer");
    await expect(registry.acquire(root, "author")).rejects.toThrow(
      "This folder is open as a Reviewer project in another window. Use Go to window in Projects.",
    );
    await expect(registry.trash(root, async () => {})).rejects.toThrow(
      "Close this project",
    );
    await expect(
      registry.withStorageMaintenance([root], async () => {}),
    ).rejects.toThrow("Close this project");
  });
  it("admits exactly one competing window across roles, including a symlink alias", async () => {
    const project = path.join(root, "project");
    const alias = path.join(root, "alias");
    await fs.mkdir(project);
    await fs.symlink(
      project,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const registry = new ProjectOwnership();
    const results = await Promise.allSettled([
      registry.acquire(project, "one"),
      registry.acquire(alias, "two", undefined, "reviewer"),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(await registry.owner(project)).toBe(await registry.owner(alias));
    expect(await registry.owner(project, "reviewer")).toBe(
      await registry.owner(alias, "reviewer"),
    );
  });

  it("keeps ownership while the same window replaces its active lease", async () => {
    const registry = new ProjectOwnership();
    const first = await registry.acquire(root, "one");
    const pending = await registry.acquire(root, "one");
    registry.release(first, "one");
    await expect(registry.acquire(root, "two")).rejects.toThrow(
      "another window",
    );
    registry.release(pending, "two");
    expect(await registry.owner(root)).toBe("one");
    registry.release(pending, "one");
    await expect(registry.acquire(root, "two")).resolves.toBeTypeOf("string");
  });

  it("releases all reservations on window exit without persistent flags", async () => {
    const registry = new ProjectOwnership();
    await registry.acquire(root, "one");
    registry.releaseWindow("one");
    expect(await registry.owner(root)).toBeNull();
    await registry.acquire(root, "two");
    expect(await new ProjectOwnership().owner(root)).toBeNull();
  });

  it("does not resurrect a closed window while resolving a path", async () => {
    const registry = new ProjectOwnership();
    const pending = registry.acquire(root, "one");
    registry.releaseWindow("one");
    await expect(pending).rejects.toThrow("closed");
    expect(await registry.owner(root)).toBeNull();
  });

  it("rejects requests whose window changed before path authorization finished", async () => {
    const registry = new ProjectOwnership();
    const generation = registry.generation("one");
    registry.invalidate("one");
    await expect(registry.acquire(root, "one", generation)).rejects.toThrow(
      "closed",
    );
    expect(await registry.owner(root)).toBeNull();
  });

  it("blocks trashing open projects, their parents, children and aliases", async () => {
    const project = path.join(root, "project");
    const child = path.join(project, "child");
    const alias = path.join(root, "alias");
    await fs.mkdir(child, { recursive: true });
    await fs.symlink(
      project,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const registry = new ProjectOwnership();
    const lease = await registry.acquire(project, "one");
    let moved = false;
    for (const target of [root, project, child, alias]) {
      await expect(
        registry.trash(target, async () => {
          moved = true;
        }),
      ).rejects.toThrow("Close this project");
    }
    expect(moved).toBe(false);
    registry.release(lease, "one");
    await registry.trash(project, async () => {
      moved = true;
    });
    expect(moved).toBe(true);
  });

  it("reserves a project during trash and releases it after an OS failure", async () => {
    const registry = new ProjectOwnership();
    let finish!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const trash = registry.trash(root, async () => {
      started();
      await held;
      throw new Error("OS refused");
    });
    const failed = expect(trash).rejects.toThrow("OS refused");
    await ready;
    await expect(registry.acquire(root, "one")).rejects.toThrow("being moved");
    await expect(registry.trash(root, async () => {})).rejects.toThrow(
      "already",
    );
    finish();
    await failed;
    await expect(registry.acquire(root, "one")).resolves.toBeTypeOf("string");
  });

  it("does not reserve a missing project or a regular file", async () => {
    const registry = new ProjectOwnership();
    await expect(
      registry.acquire(path.join(root, "missing"), "one"),
    ).rejects.toThrow();
    const file = path.join(root, "notes.md");
    await fs.writeFile(file, "notes");
    await expect(registry.acquire(file, "one")).rejects.toThrow("folder");
    expect(await registry.owner(file)).toBeNull();
  });
});
