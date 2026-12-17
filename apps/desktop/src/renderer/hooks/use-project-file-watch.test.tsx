import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { invoke } from "@/lib/desktop/core";
import { listen, type Event as DesktopEvent } from "@/lib/desktop/event";
import {
  receiveCommentsCleared,
  synchronizeProjectCommentAnchors,
} from "@/components/workspace/editor/inline-comment-storage";
import { useProjectFileWatch } from "./use-project-file-watch";

const { state, queue } = vi.hoisted(() => ({
  state: {
    projectRoot: "/project" as string | null,
    projectRole: "author",
    agentWorkspaceRoot: null as string | null,
    isGitOperationRunning: false,
    refreshExternalFiles:
      vi.fn<(paths?: string[], rescan?: boolean) => Promise<void>>(),
  },
  queue: {
    entries: [] as {
      phase: string;
      session: { sessionId: string; projectRoot: string; projectRole: string };
    }[],
    checkProject: vi.fn(),
  },
}));
vi.mock("@/stores/document-store", () => ({
  useDocumentStore: Object.assign(
    (select: (value: typeof state) => unknown) => select(state),
    { getState: () => state },
  ),
}));
vi.mock("@/stores/agent-review-queue-store", () => ({
  useAgentReviewQueueStore: { getState: () => queue },
}));
vi.mock("@/components/workspace/editor/inline-comment-storage", () => ({
  synchronizeProjectCommentAnchors: vi.fn(),
  receiveCommentsCleared: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));

const refresh = state.refreshExternalFiles;
const listeners = new Map<string, (event: DesktopEvent<unknown>) => void>();
const tick = (ms = 200) => vi.advanceTimersByTimeAsync(ms);
const projectRoot = "/project";
let root: Root | undefined;

function Harness() {
  useProjectFileWatch();
  return null;
}
async function mount() {
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
}
function unmount() {
  act(() => root?.unmount());
  root = undefined;
}
function watchId() {
  return vi.mocked(invoke).mock.calls[0][1]!.watchId;
}
function emit(event: string, payload: unknown) {
  listeners.get(event)!({ event, payload, id: 1 });
}
function change(paths: string[], rescan = false, overrides = {}) {
  emit("project-files-changed", {
    projectRoot,
    watchId: watchId(),
    paths,
    rescan,
    ...overrides,
  });
}
function pending() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  Object.assign(state, {
    projectRoot,
    agentWorkspaceRoot: null,
    isGitOperationRunning: false,
  });
  queue.entries = [];
  refresh.mockResolvedValue(undefined);
  vi.mocked(invoke).mockResolvedValue(undefined);
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    listeners.set(name, handler);
    return () => {
      listeners.delete(name);
    };
  });
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(listeners.size).toBe(0);
});

it("does not watch or refresh without a project", async () => {
  state.projectRoot = null;
  await mount();
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(listen).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it("subscribes before starting the watch and runs a debounced initial focus check", async () => {
  await mount();
  expect([...listeners.keys()]).toEqual([
    "project-files-changed",
    "catalex-comments-cleared",
  ]);
  expect(vi.mocked(listen).mock.invocationCallOrder[1]).toBeLessThan(
    vi.mocked(invoke).mock.invocationCallOrder[0],
  );
  expect(invoke).toHaveBeenCalledWith("watch_project_files", {
    projectRoot,
    watchId: expect.any(String),
  });
  await tick(199);
  expect(refresh).not.toHaveBeenCalled();
  await tick(1);
  expect(refresh.mock.calls).toEqual([[undefined, true]]);
  expect(synchronizeProjectCommentAnchors).toHaveBeenCalledWith(projectRoot);
  expect(refresh).toHaveBeenCalledBefore(
    vi.mocked(synchronizeProjectCommentAnchors),
  );
});

it("filters stale watch IDs and other roots, coalescing paths and scan flags in a single 200 ms batch", async () => {
  await mount();
  await tick();
  refresh.mockClear();
  change(["other"], true, { projectRoot: "/other" });
  change(["old"], true, { watchId: "stale" });
  await tick();
  expect(refresh).not.toHaveBeenCalled();
  change(["one.tex", "two.tex"]);
  await tick(100);
  change(["two.tex", "three.tex"], true);
  await tick(99);
  expect(refresh).not.toHaveBeenCalled();
  await tick(1);
  expect(refresh.mock.calls).toEqual([
    [["one.tex", "two.tex", "three.tex"], true],
  ]);
  change(["four.tex"]);
  await tick();
  expect(refresh).toHaveBeenLastCalledWith(["four.tex"], false);
});

it.each([
  { paths: [] },
  { paths: [""] },
  { paths: ["a", ""] },
])("promotes a rescan with $paths to a full refresh even with queued paths", async ({
  paths,
}) => {
  await mount();
  await tick();
  refresh.mockClear();
  change(["before"]);
  change(paths, true);
  change(["after"]);
  await tick();
  expect(refresh.mock.calls).toEqual([[undefined, true]]);
});

it.each([
  50, 250,
])("drains changes arriving during a refresh exactly once when it finishes after %i ms", async (delay) => {
  const gate = pending();
  refresh.mockReturnValueOnce(gate.promise);
  await mount();
  await tick();
  change(["later.tex"]);
  await tick(delay);
  expect(refresh).toHaveBeenCalledOnce();
  expect(synchronizeProjectCommentAnchors).not.toHaveBeenCalled();
  gate.resolve();
  await tick(500);
  expect(refresh.mock.calls).toEqual([
    [undefined, true],
    [["later.tex"], false],
  ]);
  expect(synchronizeProjectCommentAnchors).toHaveBeenCalledTimes(2);
});

it("checks the matching active project review instead of refreshing external files", async () => {
  const entry = (
    id: string,
    root: string,
    role = "author",
    phase = "review",
  ) => ({
    phase,
    session: { sessionId: id, projectRoot: root, projectRole: role },
  });
  queue.entries = [
    entry("wrong-root", "/unrelated"),
    entry("wrong-role", projectRoot, "reviewer"),
    entry("queued", projectRoot, "author", "queued"),
    entry("active", projectRoot),
  ];
  await mount();
  await tick();
  expect(queue.checkProject.mock.calls).toEqual([["active"]]);
  expect(refresh).not.toHaveBeenCalled();
  expect(synchronizeProjectCommentAnchors).not.toHaveBeenCalled();
  queue.entries.pop();
  change(["note.md"]);
  await tick();
  expect(refresh).toHaveBeenCalledWith(["note.md"], false);
});

it.each([
  "unmount",
  "switch",
  "draft",
  "git",
])("skips comment synchronization if the project changes during refresh (%s)", async (cause) => {
  const gate = pending();
  refresh.mockReturnValueOnce(gate.promise);
  await mount();
  await tick();
  expect(refresh).toHaveBeenCalledOnce();
  if (cause === "unmount") unmount();
  if (cause === "switch") state.projectRoot = "/other";
  if (cause === "draft") state.agentWorkspaceRoot = "/draft";
  if (cause === "git") state.isGitOperationRunning = true;
  gate.resolve();
  await tick();
  expect(synchronizeProjectCommentAnchors).not.toHaveBeenCalled();
});

it("forwards human and agent comment clears only for the watched project", async () => {
  await mount();
  emit("catalex-comments-cleared", { projectRoot: "/other", agent: true });
  for (const agent of [true, false])
    emit("catalex-comments-cleared", { projectRoot, agent });
  expect(vi.mocked(receiveCommentsCleared).mock.calls).toEqual([
    [projectRoot, true],
    [projectRoot, false],
  ]);
});

it("warns on watch failure and falls back to full checks on focus and return to the tab", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("watch failed"));
  await mount();
  expect(toast.warning).toHaveBeenCalledWith(
    expect.stringContaining("watch failed"),
  );
  await tick();
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  expect(refresh).toHaveBeenCalledOnce();
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(refresh.mock.calls).toEqual([
    [undefined, true],
    [undefined, true],
    [undefined, true],
  ]);
});

it("reports a refresh failure and can process the next batch", async () => {
  refresh.mockRejectedValueOnce(new Error("offline"));
  await mount();
  await tick();
  expect(toast.error).toHaveBeenCalledWith(
    "Could not refresh project files: Error: offline",
  );
  expect(synchronizeProjectCommentAnchors).not.toHaveBeenCalled();
  change(["note.md"]);
  await tick();
  expect(refresh).toHaveBeenLastCalledWith(["note.md"], false);
  expect(synchronizeProjectCommentAnchors).toHaveBeenCalledOnce();
});

it("cancels the timer, removes DOM and desktop listeners and stops the correct watch", async () => {
  const focus = vi.spyOn(window, "removeEventListener");
  const visible = vi.spyOn(document, "removeEventListener");
  await mount();
  const id = watchId();
  unmount();
  expect(focus).toHaveBeenCalledWith("focus", expect.any(Function));
  expect(visible).toHaveBeenCalledWith(
    "visibilitychange",
    expect.any(Function),
  );
  expect(listeners.size).toBe(0);
  expect(invoke).toHaveBeenLastCalledWith("unwatch_project_files", {
    watchId: id,
  });
  expect(vi.getTimerCount()).toBe(0);
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(refresh).not.toHaveBeenCalled();
});

it.each([
  "project-files-changed",
  "catalex-comments-cleared",
])("unsubscribes a late %s listener without starting a watch after unmount", async (event) => {
  const gate = pending();
  const stop = vi.fn(() => {
    listeners.delete(event);
  });
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    listeners.set(name, handler);
    if (name === event) {
      await gate.promise;
      return stop;
    }
    return () => {
      listeners.delete(name);
    };
  });
  await mount();
  unmount();
  // The bridge can deliver events before it returns the unsubscribe function.
  emit(event, {
    projectRoot,
    watchId: watchId(),
    paths: ["paper.tex"],
    agent: true,
  });
  gate.resolve();
  await tick();
  expect(stop).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith("unwatch_project_files", {
    watchId: expect.any(String),
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(receiveCommentsCleared).not.toHaveBeenCalled();
});

it("unwatches again if native registration completes after cleanup", async () => {
  const gate = pending();
  vi.mocked(invoke).mockReturnValueOnce(gate.promise);
  await mount();
  const id = watchId();
  unmount();
  expect(invoke).toHaveBeenCalledTimes(2);
  gate.resolve();
  await tick();
  expect(vi.mocked(invoke).mock.calls.slice(1)).toEqual([
    ["unwatch_project_files", { watchId: id }],
    ["unwatch_project_files", { watchId: id }],
  ]);
  expect(refresh).not.toHaveBeenCalled();
});
