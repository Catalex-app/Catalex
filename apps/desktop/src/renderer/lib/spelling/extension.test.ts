// @vitest-environment jsdom
import "@/__tests__/mocks/desktop";
import { Compartment } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { useSettingsStore } from "@/stores/settings-store";
import {
  CONTEXT_MENU_EVENT,
  installContextMenus,
  type ContextMenuRequest,
} from "@/lib/context-menu";
import {
  builtinEditorExtensions,
  editorReviewMode,
} from "@/lib/extensions/editor-extensions";

const { check, suggest, release } = vi.hoisted(() => ({
  check: vi.fn(async () => ["speling"]),
  suggest: vi.fn(async () => ["spelling"]),
  release: vi.fn(),
}));
vi.mock("./client", () => ({
  retainSpellingClient: () => ({ client: { check, suggest }, release }),
}));

it("pauses underlines, pending checks and replacements during editable review and rechecks on exit", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const review = new Compartment();
  const original = useSettingsStore.getState();
  useSettingsStore.setState({ spellCheck: true, spellingWords: [] });
  const view = new EditorView({
    parent: document.body,
    doc: "speling here",
    extensions: [
      review.of(editorReviewMode.of(false)),
      builtinEditorExtensions("notes.txt"),
    ],
  });
  const remove = installContextMenus(document);
  vi.spyOn(view, "posAtCoords").mockReturnValue(2);
  function menu() {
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
    return request;
  }
  const mark = () => view.dom.querySelector(".cm-spelling-error");
  const setReview = (enabled: boolean) =>
    view.dispatch({
      effects: review.reconfigure(editorReviewMode.of(enabled)),
    });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(mark()?.textContent).toBe("speling");
    view.dispatch({ changes: { from: view.state.doc.length, insert: "." } });
    const request = menu();
    expect(request.actions[0].label).toBe("Checking spelling…");
    const update = vi.fn();
    request.subscribeActions!(update);
    await vi.advanceTimersByTimeAsync(0);
    const replacement = update.mock.calls[0][0][0];
    expect(replacement.label).toBe("spelling");
    setReview(true);
    expect(view.state.facet(EditorView.editable)).toBe(true);
    expect(view.state.readOnly).toBe(false);
    expect(mark()).toBeNull();
    expect(release).toHaveBeenCalledOnce();
    expect(menu().actions[0].label).toBe("Undo");
    expect(suggest).toHaveBeenCalledOnce();
    replacement.run();
    expect(view.state.doc.toString()).toBe("speling here.");
    await vi.advanceTimersByTimeAsync(1100);
    expect(check).toHaveBeenCalledOnce();
    setReview(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(mark()?.textContent).toBe("speling");
    replacement.run();
    expect(view.state.doc.toString()).toBe("speling here.");
    expect(menu().actions[0].label).toBe("Checking spelling…");
  } finally {
    remove();
    view.destroy();
    useSettingsStore.setState(original);
    vi.useRealTimers();
  }
});
