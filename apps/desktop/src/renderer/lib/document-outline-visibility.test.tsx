import { markdownLanguage } from "@codemirror/lang-markdown";
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkspaceLayout } from "@/components/workspace/workspace-layout";
import { ImagePreview } from "@/components/workspace/editor/image-preview";
import { MarkdownPreview } from "@/components/workspace/preview/markdown-preview";
import { MarkdownRenderer } from "@/components/agent-chat/markdown-renderer";
import * as reading from "@/components/workspace/reading-position";
import { exists, stat, readFile } from "@/lib/desktop/fs";
import { LARGE_FILE_THRESHOLD } from "./project-files";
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

async function replaceImage(path: string, size: number) {
  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(stat).mockResolvedValue({
    size,
    mtime: new Date(1),
    isFile: true,
    isDirectory: false,
    isSymlink: false,
  });
  await act(async () =>
    useDocumentStore.getState().refreshExternalFiles([path]),
  );
}

test("ImagePreview refreshes large replacements while a historical preview keeps its own image", async () => {
  const before = useDocumentStore.getState();
  const host = document.createElement("div");
  const root = createRoot(host);
  const original = {
    id: "plot.png",
    name: "plot.png",
    relativePath: "plot.png",
    absolutePath: "/p/plot.png",
    type: "image" as const,
    fileSize: 32 * 1024,
    dataUrl: `data:image/png;base64,${btoa("x".repeat(32 * 1024))}`,
    isDirty: false,
  };
  function Previews() {
    const current = useDocumentStore((state) => state.files[0]);
    return (
      <>
        <ImagePreview file={current} scale={1} />
        <ImagePreview file={original} scale={1} />
      </>
    );
  }
  try {
    useDocumentStore.setState({
      projectRoot: "/p",
      files: [original],
      activeFileId: original.id,
      openFileIds: [original.id],
    });
    act(() => root.render(<Previews />));
    let previous = host.querySelector("img")!;
    expect(previous.getAttribute("src")).toBe(original.dataUrl);
    expect(host.querySelector("header")!.textContent).toContain("32 KB");
    for (const mb of [2, 3]) {
      const size = mb * 1024 ** 2;
      await replaceImage(original.id, size);
      expect(useDocumentStore.getState().files[0].fileSize).toBe(size);
      const [current, historical] = host.querySelectorAll("img");
      expect(current).not.toBe(previous);
      expect(current.src).toContain("plot.png?v=");
      expect(current.src).not.toBe(previous.src);
      expect(host.querySelector("header")!.textContent).toContain(`${mb} MB`);
      expect(historical.getAttribute("src")).toBe(original.dataUrl);
      previous = current;
    }
  } finally {
    act(() => root.unmount());
    useDocumentStore.setState(before, true);
  }
});

test("Markdown and chat refresh replaced images and navigate only against current preview text", async () => {
  const before = useDocumentStore.getState();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const content = "![plot](plot.png)\n\nTarget";
  const file = {
    id: "paper.md",
    name: "paper.md",
    relativePath: "paper.md",
    absolutePath: "/p/paper.md",
    type: "other" as const,
    content,
    isDirty: false,
  };
  const image = {
    id: "plot.png",
    name: "plot.png",
    relativePath: "plot.png",
    absolutePath: "/p/plot.png",
    type: "image" as const,
    dataUrl: "data:image/png;base64,AA==",
    isDirty: false,
  };
  // jsdom loads a blank iframe instead of parsing srcDoc.
  host.addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLIFrameElement)
        event.target.contentDocument!.body.innerHTML =
          '<main id="write"></main>';
    },
    true,
  );
  const other = { ...file, id: "other.md", relativePath: "other.md" };
  const jump = vi.fn();
  const handled = vi.fn();
  const locate = vi.spyOn(reading, "sourceElementForPosition");
  const render = (navigate = false) =>
    act(async () =>
      root.render(
        <>
          <MarkdownPreview
            editorVisible
            syncNavigationRequest={
              navigate ? { id: 1, direction: "to-preview" } : null
            }
            onSyncNavigationHandled={handled}
          />
          <MarkdownRenderer content={content} />
        </>,
      ),
    );
  try {
    useDocumentStore.setState({
      activeFileId: file.id,
      files: [file, image, other],
      projectRoot: "/p",
      requestJumpToPosition: jump,
    });
    await render();
    const frame = host.querySelector("iframe")!.contentDocument!;
    const images = () => [
      host.querySelector("img")!,
      frame.querySelector("img")!,
    ];
    const sources = () => images().map((item) => item.getAttribute("src"));
    expect(sources()).toEqual([image.dataUrl, image.dataUrl]);
    vi.mocked(readFile).mockResolvedValue(new Uint8Array([1]));
    await replaceImage(image.id, 1);
    expect(sources()).toEqual(Array(2).fill("data:image/png;base64,AQ=="));
    await replaceImage(image.id, LARGE_FILE_THRESHOLD + 1);
    const large = sources();
    expect(large[0]).toContain("plot.png?v=");
    expect(large[1]).toBe(large[0]);
    await replaceImage(image.id, LARGE_FILE_THRESHOLD + 1);
    expect(sources()[0]).not.toBe(large[0]);
    expect(sources()[1]).toBe(sources()[0]);
    const nodes = images();
    const urls = sources();
    const current = useDocumentStore.getState().files;
    act(() =>
      useDocumentStore.setState({
        files: [file, current[1], { ...other, content: "edited" }],
      }),
    );
    images().forEach((node, i) => expect(node).toBe(nodes[i]));
    expect(sources()).toEqual(urls);
    const next = `Inserted\n\nmore text\n\n${content}`;
    const cursorPosition = next.indexOf("Target");
    act(() =>
      useDocumentStore.setState({
        files: [{ ...file, content: next }, current[1], other],
        cursorPosition,
        selectionRange: null,
      }),
    );
    const target = frame.querySelector("p:last-child")!;
    act(() => {
      target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(jump).not.toHaveBeenCalled();
    await render(true);
    expect(locate).toHaveBeenCalledWith(frame, cursorPosition);
    expect(locate.mock.results[0].value.dataset.markdownSourceStart).toBe(
      String(cursorPosition),
    );
    expect(handled).toHaveBeenCalledExactlyOnceWith(1);
    act(() => {
      frame
        .querySelector("p:last-child")!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(jump).toHaveBeenCalledWith(cursorPosition, true);
  } finally {
    act(() => root.unmount());
    host.remove();
    useDocumentStore.setState(before, true);
  }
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

test.each([
  "md",
  "tex",
])("stale %s outline clicks follow live headings and collapse keeps rows mounted", (ext) => {
  const before = useDocumentStore.getState();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn();
  const id = `paper.${ext}`;
  const heading = (title: string) =>
    ext === "md" ? `## ${title}` : `\\section{${title}}`;
  const edit = (content: string) =>
    act(() =>
      useDocumentStore.setState({
        activeFileId: id,
        files: [
          {
            id,
            name: id,
            relativePath: id,
            absolutePath: `/${id}`,
            type: ext === "md" ? "other" : "tex",
            isDirty: true,
            content,
          },
        ],
      }),
    );
  const onRender = vi.fn();
  try {
    edit(`${heading("Target")}\n\n${heading("Target")}`);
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
    const first = host.querySelector<HTMLButtonElement>(
      '[data-outline-line="1"]',
    )!;
    edit(`${heading("Renamed")}\n\n${heading("Target")}`);
    act(() => first.click());
    edit(Array(3).fill(heading("Target")).join("\n\n"));
    act(() => target.click());
    expect(navigate).not.toHaveBeenCalled();
    const prefix = `${heading("Target")}\n\ninserted\ntext\n\n`;
    edit(prefix + heading("Target"));
    act(() => target.click());
    expect(navigate).toHaveBeenLastCalledWith(prefix.length);
    edit("# X");
    act(() => target.click());
    expect(navigate).toHaveBeenCalledOnce();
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
    edit(heading("Added while closed"));
    edit(`${heading("Added while closed")}\nbody edit`);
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
