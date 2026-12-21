import {
  useExtensionAction,
  runExtensionAction,
} from "@/lib/extensions/actions";
import { useHistoryWorkspaceStore } from "@/stores/history-workspace-store";
import { useZoteroStore } from "@/stores/zotero-store";
import type { ZoteroStatus } from "@/lib/zotero-api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useSettingsStore } from "@/stores/settings-store";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  documentState: {
    projectRoot: "/proj" as string | null,
    projectRole: "author" as "author" | "reviewer",
    setIsSaving: vi.fn(),
    saveCurrentFile: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("@/stores/document-store", () => ({
  useDocumentStore: {
    getState: vi.fn(() => mocks.documentState),
  },
}));

function Harness() {
  useKeyboardShortcuts();
  return null;
}

function Owner({
  run,
  enabled = true,
  target = "active",
  capture,
}: {
  run: () => void;
  enabled?: boolean;
  target?: "active" | "fallback" | "inactive";
  capture?: (key: string) => void;
}) {
  const key = useExtensionAction("zotero-quick-cite", { enabled, run, target });
  capture?.(key);
  return null;
}

function quickCite() {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    code: "KeyK",
    key: "K",
    ctrlKey: true,
    shiftKey: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("useKeyboardShortcuts", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let toggleCapture: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    useHistoryWorkspaceStore.setState({ isOpen: false });
    useZoteroStore.setState({ status: null });
    mocks.documentState.projectRoot = "/proj";
    mocks.documentState.projectRole = "author";
    useSettingsStore.setState({ keyboardShortcutOverrides: {} });
    toggleCapture = vi.fn();
    window.addEventListener("toggle-capture-mode", toggleCapture);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<Harness />);
    });
  });

  afterEach(() => {
    window.removeEventListener("toggle-capture-mode", toggleCapture);

    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    root = null;
    container = null;
  });

  it("does not intercept the standard cut shortcut", () => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "x",
      metaKey: true,
    });

    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(toggleCapture).not.toHaveBeenCalled();
  });

  it("does not intercept the removed capture shortcut", () => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "X",
      ctrlKey: true,
      shiftKey: true,
    });

    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(toggleCapture).not.toHaveBeenCalled();
  });

  it("requires an enabled owner, including while status is unknown", () => {
    const run = vi.fn();
    expect(quickCite()).toBe(false);
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner run={run} enabled={false} />
        </>,
      ),
    );
    expect(quickCite()).toBe(false);
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner run={run} />
        </>,
      ),
    );
    expect(quickCite()).toBe(true);
    useZoteroStore.setState({
      status: { extensionEnabled: false } as ZoteroStatus,
    });
    expect(quickCite()).toBe(false);
    useZoteroStore.setState({
      status: { extensionEnabled: true } as ZoteroStatus,
    });
    act(() => root?.render(<Harness />));
    expect(quickCite()).toBe(false);
    expect(runExtensionAction("zotero-quick-cite")).toBe(false);
    expect(run).toHaveBeenCalledOnce();
  });

  it("only intercepts Quick Cite in an unobstructed Author project", () => {
    const run = vi.fn();
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner run={run} />
        </>,
      ),
    );
    useZoteroStore.setState({
      status: { extensionEnabled: true } as ZoteroStatus,
    });
    expect(quickCite()).toBe(true);
    mocks.documentState.projectRole = "reviewer";
    expect(quickCite()).toBe(false);
    mocks.documentState.projectRole = "author";
    mocks.documentState.projectRoot = null;
    expect(quickCite()).toBe(false);
    mocks.documentState.projectRoot = "/proj";
    useHistoryWorkspaceStore.setState({ isOpen: true });
    expect(quickCite()).toBe(false);
    useHistoryWorkspaceStore.setState({ isOpen: false });
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.dataset.state = "open";
    container?.appendChild(modal);
    expect(quickCite()).toBe(false);
    expect(run).toHaveBeenCalledOnce();
  });

  it("rejects ambiguous and stale owners and prefers active over fallback", () => {
    const run = vi.fn();
    const fallback = vi.fn();
    let previous = "";
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner
            key="first"
            run={run}
            capture={(key) => {
              previous = key;
            }}
          />
          <Owner run={fallback} />
        </>,
      ),
    );
    expect(quickCite()).toBe(false);
    expect(runExtensionAction("zotero-quick-cite")).toBe(false);
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner key="second" run={run} />
          <Owner target="fallback" run={fallback} />
        </>,
      ),
    );
    expect(runExtensionAction("zotero-quick-cite", undefined, previous)).toBe(
      false,
    );
    expect(quickCite()).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner target="inactive" run={run} />
          <Owner target="fallback" run={fallback} />
        </>,
      ),
    );
    expect(quickCite()).toBe(true);
    expect(fallback).toHaveBeenCalledOnce();
  });

  it("captures Quick Cite before an inner editor handler can run deleteLine", () => {
    const run = vi.fn();
    const innerEditorKeydown = vi.fn();
    const editor = document.createElement("div");
    editor.addEventListener("keydown", innerEditorKeydown);
    container?.appendChild(editor);
    act(() =>
      root?.render(
        <>
          <Harness />
          <Owner run={run} />
        </>,
      ),
    );
    useZoteroStore.setState({
      status: { extensionEnabled: true } as ZoteroStatus,
    });
    const enabledEvent = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      code: "KeyK",
      key: "K",
      ctrlKey: true,
      shiftKey: true,
    });
    editor.dispatchEvent(enabledEvent);
    expect(enabledEvent.defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(innerEditorKeydown).not.toHaveBeenCalled();

    useZoteroStore.setState({
      status: { extensionEnabled: false } as ZoteroStatus,
    });
    const disabledEvent = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      code: "KeyK",
      key: "K",
      ctrlKey: true,
      shiftKey: true,
    });
    editor.dispatchEvent(disabledEvent);
    expect(disabledEvent.defaultPrevented).toBe(false);
    expect(innerEditorKeydown).toHaveBeenCalledOnce();
  });
});
