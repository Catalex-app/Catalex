import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import * as projectFiles from "@/lib/project-files";
import { createFileListSelector } from "@/lib/file-selectors";
import { type ProjectFile, useDocumentStore } from "@/stores/document-store";
import {
  type GitFileLineStats,
  useSidebarGitStatus,
} from "./use-sidebar-git-status";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function makeFile(overrides: Partial<ProjectFile> = {}): ProjectFile {
  return {
    id: "main.tex",
    name: "main.tex",
    relativePath: "main.tex",
    absolutePath: "/proj/main.tex",
    type: "tex",
    content: "a",
    isDirty: false,
    ...overrides,
  };
}

describe("useSidebarGitStatus unsaved line counts", () => {
  const initialDoc = useDocumentStore.getState();
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockResolvedValue([]);
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    useDocumentStore.setState(initialDoc, true);
  });

  it("prefers diskContent and ignores an earlier pending fallback read after save", async () => {
    let resolveFallback!: (value: string) => void;
    const readSpy = vi
      .spyOn(projectFiles, "readTexFileContent")
      .mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveFallback = resolve;
          }),
      );

    let latest = new Map<string, GitFileLineStats>();
    const selectList = createFileListSelector();
    function Harness() {
      const files = useDocumentStore(selectList);
      const projectRoot = useDocumentStore((s) => s.projectRoot);
      latest = useSidebarGitStatus(files, projectRoot).unsavedLineStatsByPath;
      return null;
    }

    useDocumentStore.setState({
      projectRoot: "/proj",
      files: [makeFile({ content: "a\nb", isDirty: true })],
    });
    await act(async () => root.render(<Harness />));
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(latest.get("main.tex")).toBeUndefined();

    // Save writes "a\nb" while a third line "c" keeps the file dirty.
    act(() =>
      useDocumentStore.setState({
        files: [
          makeFile({
            content: "a\nb\nc",
            diskContent: "a\nb",
            isDirty: true,
          }),
        ],
      }),
    );
    expect(latest.get("main.tex")).toEqual({
      file_path: "main.tex",
      added: 1,
      deleted: 0,
    });
    const afterSaveMap = latest;

    // Delivering the older fallback read ("a") must not overwrite "a\nb".
    await act(async () => {
      resolveFallback("a");
      await Promise.resolve();
    });
    expect(latest.get("main.tex")).toEqual({
      file_path: "main.tex",
      added: 1,
      deleted: 0,
    });

    // Editing on the same line without changing counts keeps map identity stable.
    act(() =>
      useDocumentStore.setState({
        files: [
          makeFile({
            content: "a\nb\nc edited",
            diskContent: "a\nb",
            isDirty: true,
          }),
        ],
      }),
    );
    expect(latest).toBe(afterSaveMap);
    expect(readSpy).toHaveBeenCalledTimes(1);
  });
});
