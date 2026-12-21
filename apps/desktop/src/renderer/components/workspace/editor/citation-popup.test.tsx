import { invoke } from "@/lib/desktop/core";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ZoteroItemSummary,
  ZoteroSearchResult,
  ZoteroStatus,
} from "@/lib/zotero-api";
import { useHistoryWorkspaceStore } from "@/stores/history-workspace-store";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import {
  useZoteroStore,
  type ZoteroBibMergeOutcome,
} from "@/stores/zotero-store";
import {
  useExtensionAction,
  type OpenZoteroQuickCiteDetail,
} from "@/lib/extensions/actions";
import { LatexEditor } from "./latex-editor";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
// Hover timers also advance spelling checks, but jsdom has no Worker.
vi.mock("@/lib/spelling/extension", () => ({ spellCheckExtension: () => [] }));
// jsdom cannot evaluate the merge theme's nested :has selector on remount.
vi.mock("./editor-appearance", async (original) => ({
  ...(await original<typeof import("./editor-appearance")>()),
  editorTextSurfaceExtensions: [],
}));
vi.mock("./popup-animation", () => ({ animateEditorPopup: vi.fn() }));

const originalDoc = useDocumentStore.getState();
const originalZotero = useZoteroStore.getState();
const bib = `% Papers
@article{alpha, title={First paper}, author={Jane Roe}, year={2025}, journal={Nature}}
@book{beta, title={Other paper}}`;
const searchItems = vi.fn<typeof originalZotero.searchItems>();
const mergeItemsIntoBib = vi.fn<typeof originalZotero.mergeItemsIntoBib>();
let host: HTMLDivElement;
let root: Root;
let view: EditorView;

function file(
  id: string,
  type: ProjectFile["type"],
  content: string,
): ProjectFile {
  return {
    id,
    type,
    content,
    name: id,
    relativePath: id,
    absolutePath: `/${id}`,
    isDirty: false,
  };
}
const open = vi.fn<(detail?: OpenZoteroQuickCiteDetail) => void>();
function QuickCiteOwner() {
  useExtensionAction("zotero-quick-cite", { enabled: true, run: open });
  return null;
}

async function render(
  content = "",
  readOnly = false,
  bibliography = bib,
  type: ProjectFile["type"] = "tex",
) {
  const id = `main.${type}`;
  useDocumentStore.setState({
    files: [
      file(id, type, content),
      file("refs/papers.bib", "bib", bibliography),
    ],
    activeFileId: id,
    openFileIds: [id],
    isAgentWorkspaceReadOnly: readOnly,
  });
  await act(async () =>
    root.render(
      <>
        <QuickCiteOwner />
        <LatexEditor suppressToolbar />
      </>,
    ),
  );
  view = EditorView.findFromDOM(
    host.querySelector<HTMLElement>(".cm-content")!,
  )!;
  vi.spyOn(view, "coordsAtPos").mockReturnValue(new DOMRect(10, 20, 0, 16));
}
function insert(text: string) {
  act(() => view.dispatch(view.state.replaceSelection(text)));
}
function press(key: string, ctrlKey = false) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    view.contentDOM.dispatchEvent(event);
  });
  return event.defaultPrevented;
}
function popup() {
  return document.body.querySelector<HTMLElement>(
    ":scope > [aria-label^='Citation ']",
  );
}
function candidateRows() {
  return popup()!.querySelectorAll<HTMLButtonElement>(
    "[data-citation-candidate]",
  );
}
function targetButton() {
  return popup()?.querySelector<HTMLButtonElement>(
    "button[title^='Adds BibTeX']",
  );
}
function clickTarget() {
  open.mockClear();
  act(() => targetButton()!.click());
  expect(open).toHaveBeenCalledOnce();
  return open.mock.calls[0][0]!;
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function connect(extensionEnabled = true, enabled = true, connected = true) {
  useZoteroStore.setState({
    status: { extensionEnabled, connected } as ZoteroStatus,
    projectConfig: {
      enabled,
      scope: { mode: "all", libraries: [], collections: [], tags: [] },
      itemKeyMap: { "user:old": "Beta" },
      lastSyncedAt: null,
      targetBibPath: null,
    },
    searchItems,
    mergeItemsIntoBib,
  });
}
function paper(key: string, citekey: string): ZoteroItemSummary {
  return {
    libraryId: "user",
    key,
    citekey,
    title: `Paper ${key}`,
    authors: ["Alex"],
    year: "2026",
    venue: null,
    itemType: "book",
    doi: null,
    url: null,
    tags: [],
    collections: [],
    numChildren: 0,
    hasPdf: false,
    pdfAttachmentKey: null,
  };
}
function results(...items: ZoteroItemSummary[]): ZoteroSearchResult {
  return { items, totalResults: items.length, effectiveScope: "project" };
}
const outcome: ZoteroBibMergeOutcome = {
  itemKeyMap: { "user:new": "new2026a" },
  created: false,
  changed: true,
  undo: vi.fn(async () => true),
  targetBibPath: "papers.bib",
  mergedBibtex: "",
  citekeys: ["new2026a"],
  addedCount: 1,
  updatedCount: 0,
  unchangedCount: 0,
  totalItems: 1,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const range = document.createRange.bind(document);
  vi.spyOn(document, "createRange").mockImplementation(() =>
    Object.assign(range(), {
      getClientRects: () => [],
      getBoundingClientRect: () => new DOMRect(),
    }),
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDocumentStore.setState(originalDoc, true);
  useZoteroStore.setState(originalZotero, true);
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("cycles and accepts through the editor keymap, filtering previous keys", async () => {
  await render();
  insert("\\cite{");
  expect(popup()?.textContent).toContain("First paper");
  expect(popup()?.textContent).toContain("papers.bib");
  expect(press("ArrowDown")).toBe(true);
  expect(press("Enter")).toBe(true);
  expect(view.state.doc.toString()).toBe("\\cite{beta");
  expect(popup()).toBeNull();
  insert(", ");
  expect(popup()?.textContent).not.toContain("Other paper");
  expect(press("Tab")).toBe(true);
  expect(view.state.doc.toString()).toBe("\\cite{beta, alpha");
});

it("blocks local completion until Rewind closes", async () => {
  await render();
  insert("\\cite{al");
  useHistoryWorkspaceStore.getState().setOpen(true);
  try {
    press("Tab");
    expect(view.state.doc.toString()).toBe("\\cite{al");
  } finally {
    useHistoryWorkspaceStore.getState().setOpen(false);
  }
  press("Tab");
  expect(view.state.doc.toString()).toBe("\\cite{alpha");
});

it("follows the visible source groups through duplicate filenames and into Zotero", async () => {
  connect();
  searchItems.mockResolvedValue(
    results(paper("remote", "zeta"), paper("another", "aardvark")),
  );
  mergeItemsIntoBib.mockResolvedValue(outcome);
  await render();
  act(() =>
    useDocumentStore.setState(({ files }) => ({
      files: [
        ...files,
        file("appendix.bib", "bib", "@book{az, title={Zebra}} @book{delta,}"),
        file("a/refs.bib", "bib", "@book{gamma,}"),
        file("b/refs.bib", "bib", "@book{omega,}"),
      ],
    })),
  );
  insert("\\cite{");
  await advance(180);
  const surface = popup()!;
  const headers = surface.querySelectorAll(
    ":scope > div:not([role=separator])",
  );
  expect(Array.from(headers, (h) => h.firstChild?.textContent)).toEqual([
    "appendix.bib",
    "papers.bib",
    "a/refs.bib",
    "b/refs.bib",
    "From Zotero",
  ]);
  expect(surface.querySelectorAll("[role=separator]")).toHaveLength(4);
  const rows = candidateRows();
  expect(rows[0].children).toHaveLength(1);
  const keys = [
    "delta",
    "az",
    "alpha",
    "beta",
    "gamma",
    "omega",
    "zeta",
    "aardvark",
  ];
  for (const [i, key] of keys.entries()) {
    if (i) expect(press("ArrowDown")).toBe(true);
    expect(surface.querySelector("button.bg-accent")).toBe(rows[i]);
    expect(rows[i].textContent).toContain(key);
  }
  expect(press("ArrowDown")).toBe(true);
  expect(surface.querySelector("button.bg-accent")).toBe(rows[0]);
  expect(press("ArrowUp")).toBe(true);
  expect(press("ArrowUp")).toBe(true);
  expect(surface.querySelector("button.bg-accent")).toBe(rows[6]);
  expect(press("Enter")).toBe(true);
  await advance(0);
  expect(view.state.doc.toString()).toBe("\\cite{zeta");
  expect(mergeItemsIntoBib).toHaveBeenCalledWith(
    [{ libraryId: "user", key: "remote" }],
    { originFileId: "main.tex" },
  );

  // Zebra sorts last across files, but Tab must stay in the appendix group.
  insert(", ");
  press("ArrowDown");
  press("Tab");
  expect(view.state.doc.toString()).toBe("\\cite{zeta, az");
});

it("prioritizes referenced files on open and the best match while typing", async () => {
  const prefix =
    "\\bibliography{refs/papers,references}\n\\begin{thebibliography}{1}\\bibitem{aaa} Manual\\end{thebibliography}\n";
  await render(prefix);
  act(() =>
    useDocumentStore.setState(({ files }) => ({
      files: [
        ...files,
        file("references.bib", "bib", "@book{primary, title={Atlas}}"),
        file("extra.bib", "bib", "@book{extra, title={Alpha}}"),
        file("z/appendix.bib", "bib", "@book{appendix, title={Zebra}}"),
        file("a/refs.bib", "bib", "@book{al, title={Winter}}"),
        file("b/REFS.bib", "bib", "@book{bravo,}"),
      ],
    })),
  );
  act(() => view.dispatch({ selection: { anchor: prefix.length } }));
  insert("\\cite{");
  const headers = () =>
    Array.from(
      popup()!.querySelectorAll(":scope > div:not([role=separator])"),
      (h) => h.textContent,
    );
  expect(headers()).toEqual([
    "papers.bib",
    "references.bib",
    "appendix.bib",
    "extra.bib",
    "a/refs.bib",
    "b/REFS.bib",
    "main.tex",
  ]);
  insert("al");
  expect(headers()).toEqual([
    "refs.bib",
    "papers.bib",
    "extra.bib",
    "main.tex",
  ]);
  expect(press("Enter")).toBe(true);
  expect(view.state.doc.toString()).toBe(`${prefix}\\cite{al`);
});

it("dismisses a token until Ctrl-Space and replaces a partial key in place", async () => {
  await render("\\cite{ax, beta}");
  act(() => view.dispatch({ selection: { anchor: 7 } }));
  expect(press("Escape")).toBe(true);
  insert("l");
  expect(popup()).toBeNull();
  expect(press(" ", true)).toBe(true);
  press("Enter");
  expect(view.state.doc.toString()).toBe("\\cite{alpha, beta}");
});

it("keeps an empty bibliography quiet", async () => {
  await render("", false, "");
  insert("\\cite{");
  expect(popup()).toBeNull();
  insert("foo");
  expect(popup()).toBeNull();
});

it("keeps local matches in place when Zotero has no additional results", async () => {
  connect();
  searchItems.mockResolvedValue(results());
  await render();
  insert("\\cite{alp");
  expect(popup()?.textContent).toContain("From Zotero");
  const row = candidateRows()[0];
  await advance(180);
  expect(popup()?.textContent).toContain("papers.bib");
  expect(popup()?.textContent).toContain("First paper");
  expect(candidateRows()[0]).toBe(row);
  expect(popup()?.textContent).not.toContain("From Zotero");
  expect(popup()?.querySelector("[role=separator]")).toBeNull();
  insert("zzz");
  await advance(180);
  expect(popup()?.textContent).toBe("No matches");
});

it("excludes a mapped key already cited even if it is missing from the bibliography", async () => {
  connect();
  searchItems.mockResolvedValue(results(paper("old", "renamed")));
  await render("", false, "");
  insert("\\cite{Beta, ");
  await advance(180);
  expect(popup()?.textContent).toBe("No matches");
});
it("does not complete in a .bib file", async () => {
  await render("", false, bib, "bib");
  insert("\\cite{");
  expect(popup()).toBeNull();
});
it("ignores a selection or composing IME", async () => {
  await render("\\cite{a}");
  act(() => view.dispatch({ selection: { anchor: 6, head: 7 } }));
  expect(popup()).toBeNull();
  act(() => view.dispatch({ selection: { anchor: 7 } }));
  expect(popup()).toBeTruthy();
  vi.spyOn(view, "composing", "get").mockReturnValue(true);
  expect(press("Escape")).toBe(false);
  expect(popup()).toBeTruthy();
});

it.each([
  [false, true, true],
  [true, false, true],
  [true, true, false],
])("gates Zotero on global %s, project %s, connection %s", async (global, project, connected) => {
  connect(global, project, connected);
  await render();
  insert("\\cite{");
  await advance(200);
  expect(popup()?.textContent).not.toContain("From Zotero");
  expect(searchItems).not.toHaveBeenCalled();
});

it("returns from Zotero Cite at the same cursor with the updated destination", async () => {
  document.body.appendChild(host);
  connect();
  searchItems.mockResolvedValue(
    results({ ...paper("new", "new2026"), authors: [], year: null }),
  );
  await render();
  insert("\\cite{new");
  expect(targetButton()).toBeNull();
  await advance(180);
  const target = targetButton()!;
  expect(target.previousElementSibling?.textContent).toBe("From Zotero");
  expect(target.textContent).toBe("→ papers.bib");
  expect(target.title).toBe(
    "Adds BibTeX to refs/papers.bib · Click to change in Zotero",
  );
  expect(target.tabIndex).toBe(-1);
  expect(candidateRows()[0].children).toHaveLength(1);
  const cursor = view.state.selection.main.head;
  const detail = clickTarget();
  expect(detail).toEqual({
    initialQuery: "new",
    openTargetBibPicker: true,
    onClose: expect.any(Function),
  });
  expect(popup()).toBeNull();
  act(() =>
    useZoteroStore.setState(({ projectConfig }) => ({
      projectConfig: { ...projectConfig!, targetBibPath: "updated.bib" },
    })),
  );
  const focus = vi.spyOn(view, "focus");
  detail.onClose!();
  expect(focus).not.toHaveBeenCalled();
  act(() => vi.advanceTimersToNextFrame());
  expect(focus).toHaveBeenCalledOnce();
  expect(view.state.selection.main.head).toBe(cursor);
  expect(popup()).not.toBeNull();
  await advance(180);
  expect(targetButton()?.textContent).toBe("→ updated.bib");
  expect(view.state.doc.toString()).toBe("\\cite{new");
  expect(mergeItemsIntoBib).not.toHaveBeenCalled();
});

it.each([
  { activeFileId: "refs/papers.bib" },
  { projectRoot: "/another-project" },
])("skips the return from Zotero after changing %o", async (change) => {
  document.body.appendChild(host);
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  await render();
  insert("\\cite{new");
  await advance(180);
  const { onClose } = clickTarget();
  // Keep the original view connected to exercise the file and project guards.
  vi.spyOn(useDocumentStore, "getState").mockReturnValue({
    ...useDocumentStore.getState(),
    ...change,
  });
  const focus = vi.spyOn(view, "focus");
  onClose!();
  act(() => vi.advanceTimersToNextFrame());
  expect(focus).not.toHaveBeenCalled();
  expect(popup()).toBeNull();
});

it("disambiguates the active TeX bibliography and honors a configured override", async () => {
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  const prefix = "\\bibliography{refs/papers}\n";
  await render(prefix);
  act(() =>
    useDocumentStore.setState(({ files }) => ({
      files: [
        ...files,
        file("references.bib", "bib", ""),
        file("archive/PAPERS.bib", "bib", ""),
      ],
    })),
  );
  act(() => view.dispatch({ selection: { anchor: prefix.length } }));
  insert("\\cite{new");
  await advance(180);
  expect(useDocumentStore.getState().files[0].content).toBe(
    `${prefix}\\cite{new`,
  );
  expect(targetButton()?.textContent).toBe("→ refs/papers.bib");
  act(() =>
    useZoteroStore.setState(({ projectConfig }) => ({
      projectConfig: { ...projectConfig!, targetBibPath: "archive/PAPERS.bib" },
    })),
  );
  expect(targetButton()?.textContent).toBe("→ archive/PAPERS.bib");
});

it("deduplicates both Zotero key forms, waits for the final key and offers Undo", async () => {
  connect();
  searchItems.mockResolvedValue(
    results(
      paper("dup", "ALPHA"),
      paper("old", "renamed"),
      paper("new", "new2026"),
    ),
  );
  let finish!: (result: ZoteroBibMergeOutcome) => void;
  mergeItemsIntoBib.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  insert("\\cite{");
  expect(popup()?.textContent).toContain("papers.bib");
  expect(popup()?.textContent).toContain("From Zotero");
  await advance(179);
  expect(searchItems).not.toHaveBeenCalled();
  await advance(1);
  expect(searchItems).toHaveBeenCalledWith({
    query: undefined,
    scopeMode: "project",
    limit: 15,
    offset: 0,
  });
  expect(candidateRows()).toHaveLength(3);
  press("ArrowUp");
  expect(popup()?.textContent).not.toContain("+ .bib");
  press("Enter");
  expect(view.state.doc.toString()).toBe("\\cite{");
  expect(popup()).toBeNull();
  expect(mergeItemsIntoBib).toHaveBeenCalledWith(
    [{ libraryId: "user", key: "new" }],
    { originFileId: "main.tex" },
  );
  await act(async () => finish(outcome));
  expect(view.state.doc.toString()).toBe("\\cite{new2026a");
  expect(popup()).toBeNull();
  expect(toast.success).toHaveBeenCalledWith(
    expect.stringContaining("Synced papers.bib"),
    expect.objectContaining({
      action: expect.objectContaining({ label: "Undo" }),
    }),
  );
  const action = vi.mocked(toast.success).mock.calls[0][1]?.action;
  if (action && typeof action === "object" && "onClick" in action)
    action.onClick({} as React.MouseEvent<HTMLButtonElement>);
  await advance(0);
  expect(toast.success).toHaveBeenCalledWith("Restored papers.bib");
});

it("ignores late searches and reports a failed merge", async () => {
  connect();
  let finish!: (result: ZoteroSearchResult) => void;
  searchItems
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(results(paper("new", "new2026")));
  mergeItemsIntoBib.mockResolvedValue(null);
  await render();
  insert("\\cite{");
  await advance(180);
  insert("new");
  await advance(180);
  await act(async () => finish(results(paper("stale", "stale"))));
  expect(popup()?.textContent).not.toContain("stale");
  await act(async () => {
    candidateRows()[0].click();
  });
  expect(view.state.doc.toString()).toBe("\\cite{new");
  expect(toast.error).toHaveBeenCalled();
});

function moveTo(pos: number) {
  vi.spyOn(view, "posAtCoords").mockReturnValue(pos);
  view.contentDOM.dispatchEvent(
    new MouseEvent("mousemove", { clientX: 10, clientY: 21 }),
  );
}

async function hover(pos: number) {
  moveTo(pos);
  await advance(220);
}
it("previews citations in read-only text and keeps the card open for a source jump", async () => {
  const setActiveFile = vi.fn(),
    requestJumpToPosition = vi.fn();
  useDocumentStore.setState({ setActiveFile, requestJumpToPosition });
  await render("\\cite{alpha}", true);
  act(() => view.dispatch({ selection: { anchor: 7 } }));
  expect(popup()).toBeNull();
  await hover(7);
  expect(popup()?.textContent).toContain("First paper");
  expect(popup()?.textContent).toContain("Jane Roe · 2025 · Nature");
  const button = popup()!.querySelector("button")!;
  // React's synthetic enter can precede the native content leave.
  view.contentDOM.dispatchEvent(
    new MouseEvent("mouseout", { bubbles: true, relatedTarget: button }),
  );
  view.contentDOM.dispatchEvent(
    new MouseEvent("mouseleave", { relatedTarget: button }),
  );
  await advance(200);
  expect(popup()?.querySelector("button")).toBe(button);
  expect(button.title).toBe("Open refs/papers.bib:2");
  act(() => button.click());
  expect(setActiveFile).toHaveBeenCalledWith("refs/papers.bib");
  expect(requestJumpToPosition).toHaveBeenCalledWith(bib.indexOf("@"), true);
  expect(popup()).toBeNull();
});

it("cancels the close timer on native card entry after crossing the gap", async () => {
  await render("\\cite{alpha}");
  await hover(7);
  const card = popup()!;
  view.contentDOM.dispatchEvent(new MouseEvent("mouseleave"));
  await advance(100);
  card.dispatchEvent(new MouseEvent("mouseenter"));
  await advance(200);
  expect(popup()).toBe(card);
  card.dispatchEvent(new MouseEvent("mouseleave"));
  await advance(180);
  expect(popup()).toBeNull();
});

it("closes after 180ms even while the pointer keeps moving across prose", async () => {
  await render("\\cite{alpha} plain text");
  await hover(7);
  moveTo(13);
  await advance(90);
  moveTo(15);
  await advance(89);
  moveTo(17);
  expect(popup()?.textContent).toContain("First paper");
  await advance(1);
  expect(popup()).toBeNull();
});

it("shows an unknown key and closes on scroll", async () => {
  await render("\\cite{missing}");
  await hover(7);
  expect(popup()?.textContent).toContain("Not found in project .bib");
  act(() => {
    view.scrollDOM.dispatchEvent(new Event("scroll"));
  });
  expect(popup()).toBeNull();
});

it.each([
  "edit",
  "read-only",
  "switch",
  "disconnect",
  "selection",
])("does not insert if the editor changes during a merge (%s)", async (scenario) => {
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  let finish!: (result: ZoteroBibMergeOutcome) => void;
  mergeItemsIntoBib.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  insert("\\cite{new");
  await advance(180);
  press("Tab");
  act(() => {
    if (scenario === "edit")
      view.dispatch({ changes: { from: 6, to: 9, insert: "mine" } });
    if (scenario === "read-only")
      useDocumentStore.setState({ isAgentWorkspaceReadOnly: true });
    if (scenario === "switch")
      useDocumentStore.setState({ activeFileId: "refs/papers.bib" });
    if (scenario === "disconnect") host.remove();
    if (scenario === "selection") view.dispatch({ selection: { anchor: 0 } });
  });
  await act(async () => finish(outcome));
  expect(toast.info).toHaveBeenCalledWith(
    "Added new2026a to papers.bib",
    expect.anything(),
  );
  if (scenario !== "switch")
    expect(view.state.doc.toString()).toBe(
      scenario === "edit" ? "\\cite{mine" : "\\cite{new",
    );
});

it("clamps to the right edge, flips above and keeps focus on mouse down", async () => {
  await render();
  vi.mocked(view.coordsAtPos).mockReturnValue(
    new DOMRect(window.innerWidth - 2, window.innerHeight - 20, 0, 16),
  );
  insert("\\cite{");
  const surface = popup()!;
  Object.defineProperties(surface, {
    offsetWidth: { value: 360 },
    offsetHeight: { value: 110 },
  });
  window.dispatchEvent(new Event("resize"));
  expect(surface.style.left).toBe(`${window.innerWidth - 368}px`);
  expect(surface.style.top).toBe(`${window.innerHeight - 134}px`);
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  candidateRows()[0].dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
});

it("switches directly between adjacent hover keys and closes on a keypress", async () => {
  await render("\\cite{alpha, beta}");
  await hover(7);
  const card = popup();
  moveTo(14);
  await advance(119);
  expect(popup()?.textContent).toContain("First paper");
  await advance(1);
  expect(popup()).toBe(card);
  expect(popup()?.textContent).toContain("Other paper");
  await advance(100);
  expect(popup()).toBe(card);
  expect(popup()?.textContent).toContain("Other paper");
  press("Escape");
  expect(popup()).toBeNull();
});

it("uses absolute completion and hover positions beyond the first text window", async () => {
  const prefix = "Paragraph.\n".repeat(450);
  await render(`${prefix}\\cite{al} tail`);
  act(() => view.dispatch({ selection: { anchor: prefix.length + 8 } }));
  press("Tab");
  expect(view.state.doc.toString()).toBe(`${prefix}\\cite{alpha} tail`);
  await hover(prefix.length + 7);
  expect(popup()?.textContent).toContain("First paper");
  expect(view.coordsAtPos).toHaveBeenCalledWith(prefix.length + 6);
});

it("does not insert a remote key when the bibliography changes during save", async () => {
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  useDocumentStore.setState({ projectRoot: "/proj", projectRole: "author" });
  useZoteroStore.setState({
    activeProjectRoot: "/proj",
    mergeItemsIntoBib: originalZotero.mergeItemsIntoBib,
  });
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "zotero_prepare_bib_merge")
      return { ...outcome, mergedBibtex: bib + "\n@book{new2026a,}" };
    if (command === "save_file_if_unchanged") {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { written: true };
    }
    return null;
  });
  await render();
  insert("\\cite{new");
  await advance(180);
  press("Tab");
  await advance(0);
  expect(invoke).toHaveBeenCalledWith(
    "save_file_if_unchanged",
    expect.anything(),
  );
  await act(async () => {
    useDocumentStore
      .getState()
      .updateFileContent("refs/papers.bib", "my edits");
    finish();
  });
  expect(view.state.doc.toString()).toBe("\\cite{new");
  expect(useDocumentStore.getState().files[1]).toMatchObject({
    content: "my edits",
    isDirty: true,
  });
  expect(toast.error).toHaveBeenCalledWith("Could not update project .bib", {
    description: expect.stringMatching(/changed.*try again/i),
  });
});

it("inserts the final key once and warns without Undo when only metadata fails", async () => {
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  let finish!: (result: ZoteroBibMergeOutcome) => void;
  mergeItemsIntoBib.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  insert("\\cite{new");
  await advance(180);
  const row = candidateRows()[0];
  act(() => {
    row.click();
    row.click();
  });
  expect(mergeItemsIntoBib).toHaveBeenCalledOnce();
  expect(view.state.doc.toString()).toBe("\\cite{new");
  await act(async () =>
    finish({ ...outcome, undo: null, metadataSyncError: "Sync state changed" }),
  );
  expect(view.state.doc.toString()).toBe("\\cite{new2026a");
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
  expect(toast.warning).toHaveBeenCalledWith(
    expect.stringContaining("papers.bib was updated"),
    { description: "Sync state changed" },
  );
  expect(toast.success).not.toHaveBeenCalled();
});

it.each([
  "disabled",
  "unmounted",
  "read-only",
  "disconnected",
])("cancels picker focus return when %s", async (scenario) => {
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  await render();
  insert("\\cite{new");
  await advance(180);
  const { onClose } = clickTarget();
  const focus = vi.spyOn(view, "focus");
  act(() => {
    if (scenario === "disabled") connect(false);
    if (scenario === "unmounted") root.render(null);
    if (scenario === "read-only")
      useDocumentStore.setState({ isAgentWorkspaceReadOnly: true });
    if (scenario === "disconnected") host.remove();
  });
  focus.mockClear();
  onClose!();
  act(() => vi.advanceTimersToNextFrame());
  expect(focus).not.toHaveBeenCalled();
  expect(popup()).toBeNull();
});

it("lets the owner finish a merge without updating a closed child window", async () => {
  connect();
  searchItems.mockResolvedValue(results(paper("new", "new2026")));
  let complete!: (outcome: ZoteroBibMergeOutcome) => void;
  mergeItemsIntoBib.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  await render();
  insert("\\cite{new");
  await advance(180);
  press("Enter");
  expect(mergeItemsIntoBib).toHaveBeenCalledOnce();
  vi.stubGlobal("closed", true);
  await act(async () => complete(outcome));
  expect(view.state.doc.toString()).toBe("\\cite{new");
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.info).not.toHaveBeenCalled();
});
