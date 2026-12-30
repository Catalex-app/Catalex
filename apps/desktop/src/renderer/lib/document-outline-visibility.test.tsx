import { markdownLanguage } from "@codemirror/lang-markdown";
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkspaceLayout } from "@/components/workspace/workspace-layout";
import * as csv from "./csv";
import { Sidebar } from "@/components/workspace/sidebar";
import { useDocumentStore } from "@/stores/document-store";
import {
  type DocumentOutlineFormat,
  useDocumentOutline,
  useVisibleDocumentSource,
} from "./document-outline";

vi.mock("react-resizable-panels", () => ({
  PanelGroup: ({ children }: React.PropsWithChildren) => children,
  Panel: ({ children }: React.PropsWithChildren) => children,
  PanelResizeHandle: () => null,
  customizeGlobalCursorStyles: vi.fn(),
}));
vi.mock("@/components/workspace/editor/latex-editor", () => ({
  LatexEditor: () => null,
}));
vi.mock("@/components/workspace/external-app-selector", () => ({
  ExternalAppSelector: () => null,
}));
vi.mock("@/components/agent-chat/chat-workspace-pane", () => ({
  ChatWorkspacePane: () => null,
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("preview freezes hidden edits and only delays edits to the same visible document", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  function Preview({
    source,
    id,
    visible,
    immediate,
  }: {
    source: string | undefined;
    id: string;
    visible: boolean;
    immediate: boolean;
  }) {
    return useVisibleDocumentSource(source, id, visible, immediate);
  }
  const render = (
    source: string | undefined,
    visible = true,
    id = "file:a",
    immediate = false,
  ) =>
    act(() =>
      root.render(
        <Preview
          source={source}
          id={id}
          visible={visible}
          immediate={immediate}
        />,
      ),
    );
  try {
    render("one");
    expect(host.textContent).toBe("one");
    render("two");
    act(() => vi.advanceTimersByTime(100));
    render("three");
    act(() => vi.advanceTimersByTime(149));
    expect(host.textContent).toBe("one");
    act(() => vi.advanceTimersByTime(1));
    expect(host.textContent).toBe("three");
    render("export");
    expect(host.textContent).toBe("three");
    render("export", true, "file:a", true);
    expect(host.textContent).toBe("export");
    expect(vi.getTimerCount()).toBe(0);
    render("pending");
    render("pending", false);
    render("hidden", false);
    act(() => vi.advanceTimersByTime(300));
    expect(host.textContent).toBe("export");
    render("hidden");
    expect(host.textContent).toBe("hidden");
    render("pending");
    render(undefined, true, "file:b");
    expect(host.textContent).toBe("");
    render("another", true, "file:b");
    expect(host.textContent).toBe("another");
    render("standalone preview", true, "standalone");
    act(() => vi.advanceTimersByTime(300));
    expect(host.textContent).toBe("standalone preview");
    render("pending", true, "standalone");
  } finally {
    act(() => root.unmount());
  }
  expect(vi.getTimerCount()).toBe(0);
});

test("Raw editing leaves the CSV grid untouched and reveals the latest rows at the same scroll position", async () => {
  const before = useDocumentStore.getState();
  const host = document.createElement("div");
  const root = createRoot(host);
  const parse = vi.spyOn(csv, "parseCsv");
  const label = vi.spyOn(csv, "csvColumnLabel");
  const edit = (content: string) =>
    act(() =>
      useDocumentStore.setState({
        initialized: true,
        activeFileId: "a.csv",
        files: [
          {
            id: "a.csv",
            name: "a.csv",
            relativePath: "a.csv",
            absolutePath: "/a.csv",
            type: "csv",
            content,
            isDirty: true,
          },
        ],
      }),
    );
  const switchTo = (label: string) =>
    act(async () => {
      host
        .querySelector<HTMLButtonElement>(
          `[role="tab"][aria-label="${label}"]`,
        )!
        .click();
    });
  document.body.append(host);
  try {
    edit("first,second");
    await act(async () => root.render(<WorkspaceLayout />));
    const grid = host.querySelector<HTMLElement>('[data-testid="csv-grid"]')!;
    grid.scrollTop = 48;
    parse.mockClear();
    label.mockClear();
    await switchTo("Raw");
    edit("pending");
    edit("latest,value\nnext,row");
    expect(parse).not.toHaveBeenCalled();
    expect(label).not.toHaveBeenCalled();
    const cell = grid.querySelector("input")!;
    expect(cell.value).toBe("first");
    const editCell = () =>
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(cell, "changed");
        cell.dispatchEvent(new Event("input", { bubbles: true }));
      });
    editCell();
    const paste = Object.assign(
      new Event("paste", { bubbles: true, cancelable: true }),
      {
        clipboardData: { getData: () => "x\ty" },
      },
    );
    act(() => {
      cell.dispatchEvent(paste);
      host
        .querySelector<HTMLButtonElement>('[aria-label="Add CSV row"]')!
        .click();
    });
    expect(paste.defaultPrevented).toBe(true);
    expect(useDocumentStore.getState().files[0].content).toBe(
      "latest,value\nnext,row",
    );
    expect(grid.closest("[inert]")).not.toBeNull();
    parse.mockClear();
    await switchTo("Split");
    expect(grid.closest("[inert]")).toBeNull();
    expect(parse).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-testid="csv-grid"]')).toBe(grid);
    expect(grid.scrollTop).toBe(48);
    expect(grid.querySelector("input")?.value).toBe("latest");
    expect(grid.querySelectorAll("tbody tr")).toHaveLength(2);
    editCell();
    expect(useDocumentStore.getState().files[0].content).toBe(
      "changed,value\nnext,row",
    );
  } finally {
    act(() => root.unmount());
    host.remove();
    useDocumentStore.setState(before, true);
  }
});

test("stale outline clicks use live line starts and collapse keeps rows mounted", () => {
  const before = useDocumentStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn();
  const id = "paper.md";
  const edit = (content: string) =>
    act(() =>
      useDocumentStore.setState({
        activeFileId: id,
        files: [
          {
            id,
            name: id,
            relativePath: id,
            absolutePath: "/paper.md",
            type: "other",
            isDirty: true,
            content,
          },
        ],
      }),
    );
  const onRender = vi.fn();
  try {
    edit("# Start\n\n## Target");
    act(() =>
      root.render(
        <Profiler id="sidebar" onRender={onRender}>
          <Sidebar
            disableInteractiveIntegrations
            onOutlineNavigate={navigate}
          />
        </Profiler>,
      ),
    );
    const target = host.querySelector<HTMLButtonElement>(
      '[data-outline-line="3"]',
    )!;
    edit("# Longer start\n\n## Target");
    act(() => target.click());
    expect(navigate).toHaveBeenLastCalledWith("# Longer start\n\n".length);
    edit("# X");
    act(() => target.click());
    expect(navigate).toHaveBeenLastCalledWith(3);
    const toggle = host.querySelector<HTMLButtonElement>(
      '[data-sidebar-section="outline"] [data-sidebar-toggle]',
    )!;
    act(() => {
      target.focus();
      toggle.click();
    });
    expect(host.querySelector('[data-outline-line="3"]')).not.toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(host.textContent).not.toContain("No sections found");
    onRender.mockClear();
    edit("# X\n\n## Added while closed\nbody");
    edit("# X\n\n## Added while closed\nbody edit");
    expect(onRender).not.toHaveBeenCalled();
    act(() => toggle.click());
    expect(host.textContent).toContain("Added while closed");
  } finally {
    act(() => root.unmount());
    host.remove();
    useDocumentStore.setState(before, true);
  }
});

test("outline skips closed documents, indexes the latest edit on reveal and coalesces typing", () => {
  const parse = vi.spyOn(markdownLanguage.parser, "parse");
  const root = createRoot(document.createElement("div"));
  let outline: ReturnType<typeof useDocumentOutline>;
  function Outline({
    text,
    visible,
    file,
    format,
  }: {
    text: string;
    visible: boolean;
    file: string;
    format: DocumentOutlineFormat;
  }) {
    outline = useDocumentOutline(text, file, format, visible);
    return null;
  }
  const render = (
    text: string,
    visible = true,
    file = "a",
    format: DocumentOutlineFormat = "markdown",
  ) => {
    act(() =>
      root.render(
        <Outline text={text} visible={visible} file={file} format={format} />,
      ),
    );
    return outline;
  };
  try {
    const closed = render("# Start", false);
    expect(render("# Edited", false)).toBe(closed);
    act(() => vi.advanceTimersByTime(300));
    expect(parse).not.toHaveBeenCalled();
    const open = render("# Edited");
    expect(open.items[0].title).toBe("Edited");
    expect(parse).toHaveBeenCalledTimes(1);
    render("# Pending");
    act(() => vi.advanceTimersByTime(100));
    expect(render("Text\n# Latest")).toBe(open);
    act(() => vi.advanceTimersByTime(149));
    expect(parse).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    const latest = render("Text\n# Latest");
    expect(latest.positions).toEqual([{ line: 2, offset: 5 }]);
    expect(parse).toHaveBeenCalledTimes(2);
    render("# Pending");
    expect(render("# Closed", false)).toBe(latest);
    expect(render("\\section{Ignored while closed}", false, "c", "latex")).toBe(
      latest,
    );
    act(() => vi.advanceTimersByTime(300));
    expect(parse).toHaveBeenCalledTimes(2);
    expect(render("# Reopened").items[0].title).toBe("Reopened");
    expect(render("# Next", true, "b").items[0].title).toBe("Next");
    expect(
      render("\\section{New format}", true, "b", "latex").items[0].title,
    ).toBe("New format");
  } finally {
    act(() => root.unmount());
  }
});
