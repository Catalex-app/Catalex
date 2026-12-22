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

it("ignores older responses and older errors even when they arrive last", async () => {
  let finish!: (result: unknown) => void;
  let fail!: (error: Error) => void;
  vi.mocked(invoke)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
  const { refresh } = store.getState();
  const first = refresh(),
    second = refresh();
  expect(store.getState().loading).toBe(true);
  await refresh();
  finish({ ...list, sidebarOrder: { author: [], reviewer: [] } });
  fail(new Error("stale"));
  await Promise.all([first, second]);
  expect(store.getState()).toMatchObject({
    ...list,
    loaded: true,
    loading: false,
    error: null,
  });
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
