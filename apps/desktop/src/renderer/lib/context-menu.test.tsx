import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContextMenu } from "@/components/ui/app-context-menu";
import {
  CONTEXT_MENU_DISMISS_EVENT,
  CONTEXT_MENU_EVENT,
  type ContextAction,
  type ContextMenuRequest,
  installContextMenus,
  registerEditorContextProvider,
} from "./context-menu";

const action = (label: string) => ({ label, run: vi.fn() });
const labels = (items: ContextAction[]) => items.map((item) => item.label);
const core = ["Undo", "Redo", "Cut", "Copy", "Paste", "Select All"];

function pending() {
  let resolve!: (items: ContextAction[]) => void;
  const actions = new Promise<ContextAction[]>((done) => {
    resolve = done;
  });
  return { actions, resolve };
}

describe("editor context providers", () => {
  let view: EditorView;
  const lock = new Compartment();

  beforeEach(() => {
    view = new EditorView({
      doc: "original",
      extensions: [lock.of([])],
      parent: document.body,
    });
    vi.spyOn(view, "posAtCoords").mockReturnValue(1);
  });

  afterEach(() => {
    view.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function openMenu() {
    const remove = installContextMenus(document);
    let request!: ContextMenuRequest;
    window.addEventListener(
      CONTEXT_MENU_EVENT,
      (event) => {
        request = (event as CustomEvent<ContextMenuRequest>).detail;
      },
      { once: true },
    );
    view.contentDOM.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    remove();
    return request;
  }

  it("updates each slot in order, breaking ties by registration", async () => {
    const first = pending();
    const second = pending();
    registerEditorContextProvider(view, {
      id: "second",
      resolve: () => ({ actions: second.actions, loadingLabel: "Second…" }),
    });
    registerEditorContextProvider(view, {
      id: "third",
      order: 100,
      resolve: () => ({ actions: [action("Third")] }),
    });
    registerEditorContextProvider(view, {
      id: "first",
      order: 10,
      resolve: () => ({ actions: first.actions, loadingLabel: "First…" }),
    });
    const menu = openMenu();
    let items = menu.actions;
    const stop = menu.subscribeActions!((next) => {
      items = next;
    });
    expect(labels(items)).toEqual(["First…", "Second…", "Third", ...core]);
    expect(items[0].disabled).toBe(true);
    second.resolve([action("Second")]);
    await second.actions;
    expect(labels(items)).toEqual(["First…", "Second", "Third", ...core]);
    first.resolve([action("First"), action("More")]);
    await first.actions;
    expect(labels(items)).toEqual([
      "First",
      "More",
      "Second",
      "Third",
      ...core,
    ]);
    expect(labels(items.filter((item) => item.separator))).toEqual([
      "Second",
      "Third",
      "Undo",
      "Cut",
      "Select All",
    ]);
    stop();
  });

  it("disposes independently and leaves no separator for empty groups", async () => {
    const remove = registerEditorContextProvider(view, {
      id: "a",
      resolve: () => ({ actions: [action("A")] }),
    });
    const removeB = registerEditorContextProvider(view, {
      id: "b",
      resolve: () => ({ actions: [action("B")] }),
    });
    remove();
    remove();
    expect(labels(openMenu().actions)).toEqual(["B", ...core]);
    removeB();
    const empty = pending();
    registerEditorContextProvider(view, {
      id: "empty",
      resolve: () => ({ actions: empty.actions, loadingLabel: "Waiting" }),
    });
    const menu = openMenu();
    const update = vi.fn();
    menu.subscribeActions!(update);
    empty.resolve([]);
    await empty.actions;
    const items = update.mock.calls[0][0];
    expect(labels(items)).toEqual(core);
    expect(items[0].separator).toBeFalsy();
  });

  it("isolates exceptions, rejections and timeouts while sibling and core commands still work", async () => {
    vi.useFakeTimers();
    const late = pending();
    const sibling = action("Ready");
    registerEditorContextProvider(view, {
      id: "throws",
      resolve() {
        throw new Error("broken");
      },
    });
    registerEditorContextProvider(view, {
      id: "reject",
      resolve: () => ({
        actions: Promise.reject(new Error("failed")),
        errorLabel: "Unavailable",
      }),
    });
    registerEditorContextProvider(view, {
      id: "slow",
      resolve: () => ({
        actions: late.actions,
        timeoutMs: 20,
        errorLabel: "Timed out",
      }),
    });
    registerEditorContextProvider(view, {
      id: "ready",
      resolve: () => ({ actions: [sibling] }),
    });
    const menu = openMenu();
    const update = vi.fn();
    menu.subscribeActions!(update);
    await vi.advanceTimersByTimeAsync(20);
    expect(vi.getTimerCount()).toBe(0);
    const items: ContextAction[] = update.mock.calls[1][0];
    expect(labels(items)).toEqual([
      "Unavailable",
      "Timed out",
      "Ready",
      ...core,
    ]);
    expect(items.slice(0, 2).every((item) => item.disabled)).toBe(true);
    items[2].run();
    expect(sibling.run).toHaveBeenCalledOnce();
    items.find((item) => item.label === "Select All")!.run();
    expect(view.state.selection.main.to).toBe(view.state.doc.length);
    late.resolve([action("Too late")]);
    await late.actions;
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("leaves no timers active when an async menu is never subscribed", () => {
    vi.useFakeTimers();
    const slow = pending();
    registerEditorContextProvider(view, {
      id: "slow",
      resolve: () => ({ actions: slow.actions, loadingLabel: "Waiting" }),
    });
    const menu = openMenu();
    expect(menu.subscribeActions).toBeTypeOf("function");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    "readOnly",
    "noneditable",
    "changed",
  ])("blocks stale editor writes when %s", (mode) => {
    registerEditorContextProvider(view, {
      id: "edit",
      resolve: () => ({
        actions: [
          {
            label: "Insert",
            run: () => view.dispatch({ changes: { from: 0, insert: "oops" } }),
          },
        ],
      }),
    });
    const { actions } = openMenu();
    if (mode === "changed")
      view.dispatch({ changes: { from: 0, insert: "new " } });
    else
      view.dispatch({
        effects: lock.reconfigure(
          mode === "readOnly"
            ? EditorState.readOnly.of(true)
            : EditorView.editable.of(false),
        ),
      });
    const doc = view.state.doc;
    actions[0].run();
    expect(() =>
      actions.find((item) => item.label === "Undo")!.run(),
    ).toThrow();
    expect(view.state.doc).toBe(doc);
  });

  it.each([
    "dismiss",
    "unmount",
  ])("stops pending updates on %s", async (mode) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(
      document.body.appendChild(document.createElement("div")),
    );
    const late = pending();
    registerEditorContextProvider(view, {
      id: "slow",
      resolve: () => ({ actions: late.actions, loadingLabel: "Waiting" }),
    });
    const menu = openMenu();
    const stop = vi.fn();
    const subscribe = menu.subscribeActions!;
    menu.subscribeActions = (update) => {
      const unsubscribe = subscribe(update);
      return () => {
        stop();
        unsubscribe();
      };
    };
    await act(async () => root.render(<AppContextMenu />));
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(CONTEXT_MENU_EVENT, { detail: menu }),
      );
    });
    expect(document.querySelector('[role="menu"]')?.textContent).toContain(
      "Waiting",
    );
    await act(async () => {
      if (mode === "dismiss")
        window.dispatchEvent(new Event(CONTEXT_MENU_DISMISS_EVENT));
      else root.unmount();
    });
    expect(stop).toHaveBeenCalledOnce();
    await act(async () => late.resolve([action("Late")]));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    if (mode === "dismiss") act(() => root.unmount());
  });
});
