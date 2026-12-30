import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useSettingsStore } from "@/stores/settings-store";
import {
  applySolarModeLevel,
  saveSolarModeLevel,
  SolarModeEffect,
  solarModeFilterMatrix,
} from "./solar-mode-effect";

const html = document.documentElement;
const opacity = () => html.style.getPropertyValue("--solar-mode-opacity");

afterEach(() => {
  vi.unstubAllGlobals();
  useSettingsStore.getState().setSolarModeLevel(0);
  html.classList.remove("solar-mode");
  html.style.removeProperty("--solar-mode-opacity");
});

it("multiplies sRGB channels by the overlay's blended color and preserves alpha", () => {
  for (const level of [0, 1, 2, 3, 4] as const) {
    const matrix = solarModeFilterMatrix(level).split(/\s+/).map(Number);
    const alpha = level * 0.06;
    const scale = (channel: number) =>
      expect.closeTo((255 * (1 - alpha) + channel * alpha) / 255, 12);
    expect(matrix).toHaveLength(20);
    expect(matrix.slice(0, 5)).toEqual([scale(244), 0, 0, 0, 0]);
    expect(matrix.slice(5, 10)).toEqual([0, scale(198), 0, 0, 0]);
    expect(matrix.slice(10, 15)).toEqual([0, 0, scale(126), 0, 0]);
    expect(matrix.slice(15)).toEqual([0, 0, 0, 1, 0]);
  }
});

it("applies and disables the overlay even before the filter mounts", () => {
  applySolarModeLevel(3);
  expect(html.classList.contains("solar-mode")).toBe(true);
  expect(opacity()).toBe("0.18");
  applySolarModeLevel(0);
  expect(html.classList.contains("solar-mode")).toBe(false);
  expect(opacity()).toBe("0");
});

it("keeps the filter in sync with previews and saved levels and cleans up on unmount", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let channel: TestChannel;
  const hydrate = vi.spyOn(useSettingsStore.persist, "rehydrate");
  class TestChannel {
    onmessage?: (event: MessageEvent) => void;
    close = vi.fn();
    postMessage(data: unknown) {
      channel.onmessage?.(new MessageEvent("message", { data }));
    }
    constructor() {
      channel ??= this;
    }
  }
  vi.stubGlobal("BroadcastChannel", TestChannel);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  useSettingsStore.getState().setSolarModeLevel(2);
  try {
    act(() => root.render(<SolarModeEffect />));
    const filter = document.getElementById("catalex-solar-mode-filter")!;
    expect(filter.getAttribute("color-interpolation-filters")).toBe("sRGB");
    const matrix = filter.querySelector("#catalex-solar-mode-matrix")!;
    expect(matrix.getAttribute("values")).toBe(solarModeFilterMatrix(2));
    expect(opacity()).toBe("0.12");

    channel!.onmessage!(
      new MessageEvent("message", {
        data: { type: "solar-mode-preview", level: 4 },
      }),
    );
    expect(matrix.getAttribute("values")).toBe(solarModeFilterMatrix(4));
    expect(opacity()).toBe("0.24");
    expect(useSettingsStore.getState().solarModeLevel).toBe(2);

    act(() => saveSolarModeLevel(2));
    expect(opacity()).toBe("0.12");
    expect(hydrate).not.toHaveBeenCalled();
    act(() => saveSolarModeLevel(1));
    expect(matrix.getAttribute("values")).toBe(solarModeFilterMatrix(1));
    expect(opacity()).toBe("0.06");
  } finally {
    hydrate.mockRestore();
    act(() => root.unmount());
    container.remove();
  }
  expect(channel!.close).toHaveBeenCalledOnce();
  expect(html.classList.contains("solar-mode")).toBe(false);
  expect(opacity()).toBe("");
  expect(document.getElementById("catalex-solar-mode-filter")).toBeNull();
});
