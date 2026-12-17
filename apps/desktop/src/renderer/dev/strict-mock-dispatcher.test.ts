import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserHarness } from "@/lib/desktop/bridge";
import { invoke } from "@/lib/desktop/core";
import { useDocumentStore } from "@/stores/document-store";
import { ensureDesktopBrowserMocks } from "./desktop-browser-mocks";

vi.unmock("@/lib/desktop/core");

describe("desktop browser dispatch", () => {
  beforeEach(() => {
    ensureDesktopBrowserMocks();
  });

  afterEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    delete window.__catalexUnhandledCommands;
    useDocumentStore.setState(useDocumentStore.getInitialState(), true);
    localStorage.clear();
  });

  it("records and rejects every unknown command, even when the caller catches it", async () => {
    const args = { projectRoot: "/project", nested: { id: 3 } };
    const names = [
      "list_misspelled",
      "get_missing",
      "unknown",
      "desktop:chat:unknown",
      "plugin:fs|unknown",
      "toString",
      "__proto__",
    ];
    for (const command of names) {
      await expect(invoke(command, args)).rejects.toThrow(
        new Error(`Unhandled desktop mock command: ${command}`),
      );
    }
    expect(window.__catalexUnhandledCommands).toStrictEqual(
      names.map((command) => ({ command, args })),
    );
  });

  it("accepts only explicit empty states and keeps their results independent", async () => {
    const harness = browserHarness()!;
    const sessions = (await harness.invoke(
      "list_shared_sessions",
    )) as unknown[];
    sessions.push("first");
    await expect(harness.invoke("list_shared_sessions")).resolves.toStrictEqual(
      [],
    );
    await expect(harness.invoke("history_label_counts")).resolves.toStrictEqual(
      {},
    );
    await expect(harness.invoke("history_snapshot")).resolves.toBeNull();
    await expect(harness.invoke("plugin:window|is_fullscreen")).resolves.toBe(
      false,
    );
    expect(window.__catalexUnhandledCommands).toBeUndefined();
  });

  it("renames a folder and its comments in one operation and rejects collisions without moving either", async () => {
    const key = "catalex-harness-comments:/project";
    const comments = [{ id: "one", text: "note" }];
    localStorage.setItem(key, JSON.stringify({ "draft/page.tex": comments }));
    const file = {
      name: "page.tex",
      id: "draft/page.tex",
      relativePath: "draft/page.tex",
      absolutePath: "/project/draft/page.tex",
      type: "tex" as const,
      isDirty: false,
    };
    useDocumentStore.setState({
      projectRoot: "/project",
      folders: ["draft", "existing"],
      files: [file],
      activeFileId: file.id,
      openFileIds: [file.id],
    });
    const change = { oldPath: "draft", newPath: "existing", folder: true };
    for (const newPath of [
      "existing",
      "../other",
      "missing/child",
      "draft/child",
      ".git/config",
    ]) {
      await expect(
        invoke("rename_project_path", {
          projectRoot: "/project",
          change: { ...change, newPath },
        }),
      ).rejects.toThrow("unused target");
    }
    await expect(
      invoke("rename_project_path", {
        projectRoot: "/project",
        changes: [change],
      }),
    ).rejects.toThrow("Invalid project rename request");
    expect(JSON.parse(localStorage.getItem(key)!)).toStrictEqual({
      "draft/page.tex": comments,
    });
    expect(useDocumentStore.getState().files).toEqual([file]);
    await expect(
      useDocumentStore.getState().renameFolder("draft", "final"),
    ).resolves.toBe("final");
    expect(useDocumentStore.getState().files[0].absolutePath).toBe(
      "/project/final/page.tex",
    );
    expect(JSON.parse(localStorage.getItem(key)!)).toStrictEqual({
      "final/page.tex": comments,
    });
    expect(window.__catalexUnhandledCommands).toBeUndefined();
  });
});
