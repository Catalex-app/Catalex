import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import { isDesktop } from "@/lib/desktop/bridge";
import {
  useCustomExtensionSync,
  useCustomExtensionsStore as store,
} from "./custom-extensions-store";

vi.mock("@/lib/desktop/bridge", () => ({ isDesktop: vi.fn(() => true) }));
const list = {
  extensions: [],
  sidebarOrder: { author: ["zotero"], reviewer: [] },
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(invoke).mockReset().mockResolvedValue(list);
  vi.mocked(listen).mockClear();
});
afterEach(() => {
  store.setState(store.getInitialState(), true);
  vi.unstubAllGlobals();
});

it("coalesces overlapping refreshes and discards superseded errors and data", async () => {
  const { refresh } = store.getState();
  for (const reject of [true, false]) {
    let finish!: () => void;
    vi.mocked(invoke)
      .mockClear()
      .mockImplementationOnce(
        () =>
          new Promise((resolve, fail) => {
            finish = () =>
              reject
                ? fail(new Error("stale"))
                : resolve({
                    ...list,
                    sidebarOrder: { author: [], reviewer: [] },
                  });
          }),
      );
    const first = refresh();
    const second = refresh();
    const third = refresh();
    expect(store.getState().loading).toBe(true);
    expect(invoke).toHaveBeenCalledOnce();
    finish();
    await Promise.all([first, second, third]);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      ...list,
      loaded: true,
      loading: false,
      error: null,
    });
  }
  vi.mocked(invoke).mockRejectedValueOnce("unreadable");
  await refresh();
  expect(store.getState()).toMatchObject({
    loading: false,
    error: "unreadable",
    extensions: [],
  });
});

it("shares one listener and detaches it when the last owner leaves", async () => {
  function Owner() {
    useCustomExtensionSync();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const stop = vi.fn();
  vi.mocked(listen).mockResolvedValueOnce(stop);
  await act(async () =>
    root.render(
      <>
        <Owner key="a" />
        <Owner key="b" />
      </>,
    ),
  );
  expect(listen).toHaveBeenCalledTimes(1);
  expect(listen).toHaveBeenCalledWith(
    "extensions:changed",
    expect.any(Function),
  );
  await act(async () =>
    root.render(
      <>
        <Owner key="b" />
      </>,
    ),
  );
  expect(stop).not.toHaveBeenCalled();
  vi.mocked(listen).mock.calls[0][1]({
    event: "extensions:changed",
    payload: null,
    id: 1,
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
  expect(stop).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("focus"));
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("skips IPC without a desktop or browser harness", async () => {
  vi.mocked(isDesktop).mockReturnValueOnce(false);
  await store.getState().refresh();
  expect(store.getState().loaded).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps focus refresh available after listener registration fails", async () => {
  vi.mocked(listen).mockRejectedValueOnce(new Error("Unavailable"));
  function Owner() {
    useCustomExtensionSync();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Owner />));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
