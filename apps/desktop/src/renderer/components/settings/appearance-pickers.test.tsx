import { highlightingFor } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { tags } from "@lezer/highlight";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEditorColorSchemeExtensions,
  oceanKeywordColors,
} from "@/components/workspace/editor/editor-appearance";
import type {
  EditorColorScheme,
  SolarModeLevel,
} from "@/stores/settings-store";
import {
  AppearancePicker,
  EditorColorSchemeDropdown,
  EditorColorSchemePicker,
  EditorColorSchemeSwatch,
  SolarizeSlider,
  type ThemeOption,
} from "./appearance-pickers";
import {
  applySolarModeLevel,
  broadcastSolarModePreview,
} from "./solar-mode-effect";

vi.mock("./solar-mode-effect", () => ({
  applySolarModeLevel: vi.fn(),
  broadcastSolarModePreview: vi.fn(),
}));

const theme = vi.hoisted(() => ({ resolvedTheme: "light" }));
vi.mock("next-themes", () => ({ useTheme: () => theme }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderPicker<T>(
  initial: T,
  render: (value: T, onChange: (value: T) => void) => ReactNode,
) {
  function Harness() {
    const [value, setValue] = useState(initial);
    return render(value, setValue);
  }
  act(() => root.render(<Harness />));
}

function radio(value: string | number) {
  return container.querySelector<HTMLInputElement>(
    `input[type="radio"][value="${value}"]`,
  )!;
}

function select(value: string | number) {
  const input = radio(value);
  act(() => input.closest("label")!.click());
  expect(input.checked).toBe(true);
  expect(container.querySelectorAll("input:checked")).toHaveLength(1);
}

it("selects each appearance using the same mini-window geometry and labeled icons", () => {
  renderPicker<ThemeOption>("dark", (value, onChange) => (
    <AppearancePicker value={value} onChange={onChange} />
  ));
  expect(
    container.querySelector('[role="radiogroup"][aria-label="Appearance"]'),
  ).toBeTruthy();
  for (const [mode, icon, windows] of [
    ["system", "monitor", ["light", "dark"]],
    ["light", "sun", ["light"]],
    ["dark", "moon", ["dark"]],
  ] as const) {
    select(mode);
    const label = radio(mode).closest("label")!;
    const frame = label.querySelector(".picker-frame");
    expect(radio(mode).nextElementSibling).toBe(frame);
    expect(frame?.querySelector(".picker-art")).toBeTruthy();
    expect(label.textContent?.toLowerCase()).toBe(mode);
    expect(label.querySelector(`.lucide-${icon}`)?.classList).toContain(
      "size-3",
    );
    const cards = label.querySelectorAll<HTMLElement>("[data-mini-window]");
    expect(Array.from(cards, (card) => card.dataset.miniWindow)).toEqual(
      windows,
    );
    for (const card of cards) {
      expect(Array.from(card.classList)).toEqual(
        expect.arrayContaining(["h-[44px]", "w-[74px]", "rounded-[7px]"]),
      );
      expect(
        card.querySelectorAll("[data-traffic-lights] > span"),
      ).toHaveLength(3);
      expect(card.querySelector("svg")?.classList).toContain("h-[24px]");
    }
  }
});

describe("SolarizeSlider", () => {
  it("grows eight monochrome rays and reveals the parchment gradient across five stops", () => {
    renderPicker<SolarModeLevel>(2, (value, onChange) => (
      <SolarizeSlider value={value} onChange={onChange} />
    ));
    const clipPaths = new Set<string>();
    const sun = container.querySelector("[data-solar-thumb] svg")!;
    expect(sun.classList).toContain("text-foreground/75");
    const rays = sun.querySelectorAll("line");
    expect(rays).toHaveLength(8);
    for (const ray of rays)
      expect(ray.getAttribute("stroke")).toBe("currentColor");
    let previousOffset = Infinity;
    for (const [level, label] of [
      "Off",
      "Low",
      "Med",
      "High",
      "Max",
    ].entries()) {
      select(level);
      expect(radio(level).getAttribute("aria-label")).toBe(label);
      const fill = container.querySelector<HTMLElement>("[data-solar-fill]")!;
      expect(fill.dataset.solarLevel).toBe(String(level));
      expect(fill.style.opacity).toBe(level === 0 ? "0" : "1");
      clipPaths.add(fill.style.clipPath);
      const group = sun.querySelector<SVGGElement>("[data-solar-rays]")!;
      expect(Number(group.dataset.rayProgress)).toBe(
        [0, 0.3, 0.55, 0.78, 1][level],
      );
      expect(group.style.transform).toBe(`rotate(${level * 6}deg)`);
      const offset = Number(rays[0].getAttribute("stroke-dashoffset"));
      expect(offset).toBeLessThan(previousOffset);
      previousOffset = offset;
      expect(
        Number(sun.querySelector("circle")?.getAttribute("fill-opacity")),
      ).toBe([0, 0.06, 0.15, 0.32, 0.5][level]);
    }
    expect(clipPaths.size).toBe(5);
  });

  it("previews the hover gradient trail and ghost thumb without changing the window or broadcasting", () => {
    const initialMode = document.documentElement.dataset.solarMode;
    const onChange = vi.fn();
    act(() => root.render(<SolarizeSlider value={2} onChange={onChange} />));
    const fill = () =>
      container.querySelector<HTMLElement>("[data-solar-fill]")!;
    const hover = (level: number, event: "mouseover" | "mouseout") =>
      act(() => {
        radio(level)
          .closest("label")!
          .dispatchEvent(new MouseEvent(event, { bubbles: true }));
      });

    hover(2, "mouseover");
    expect(container.querySelector("[data-solar-hover-preview]")).toBeNull();
    expect(fill().dataset.solarLevel).toBe("2");
    expect(container.querySelector("[data-solar-label]")?.textContent).toBe(
      "Med",
    );
    const medClip = fill().style.clipPath;
    hover(4, "mouseover");
    expect(
      container.querySelector('[data-solar-hover-preview="4"] svg'),
    ).toBeTruthy();
    expect(fill().dataset.solarLevel).toBe("4");
    expect(container.querySelector("[data-solar-label]")?.textContent).toBe(
      "Max",
    );
    expect(fill().style.clipPath).not.toBe(medClip);
    expect(radio(2).checked).toBe(true);
    expect(document.documentElement.dataset.solarMode).toBe(initialMode);
    hover(4, "mouseout");
    expect(container.querySelector("[data-solar-hover-preview]")).toBeNull();
    expect(fill().dataset.solarLevel).toBe("2");
    expect(container.querySelector("[data-solar-label]")?.textContent).toBe(
      "Med",
    );
    expect(fill().style.clipPath).toBe(medClip);
    act(() => radio(0).focus());
    expect(document.documentElement.dataset.solarMode).toBe(initialMode);
    expect(onChange).not.toHaveBeenCalled();
    expect(applySolarModeLevel).not.toHaveBeenCalled();
    expect(broadcastSolarModePreview).not.toHaveBeenCalled();
  });

  it("settles in place and fades out the previous thumb when clicking a hovered stop", () => {
    const changed = vi.fn();
    renderPicker<SolarModeLevel>(1, (value, onChange) => (
      <SolarizeSlider
        value={value}
        onChange={(level) => {
          changed(level);
          onChange(level);
        }}
      />
    ));
    const thumb = () =>
      container.querySelector<HTMLElement>("[data-solar-thumb]")!;
    expect(thumb().hasAttribute("data-solar-instant")).toBe(false);
    act(() => {
      radio(3)
        .closest("label")!
        .dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    select(3);
    expect(changed).toHaveBeenCalledExactlyOnceWith(3);
    expect(container.querySelector("[data-solar-hover-preview]")).toBeNull();
    expect(thumb().hasAttribute("data-solar-instant")).toBe(true);
    const exiting = container.querySelector<HTMLElement>(
      '[data-solar-thumb-exit="1"]',
    );
    expect(exiting).toBeTruthy();
    act(() => {
      exiting!.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    expect(container.querySelector("[data-solar-thumb-exit]")).toBeNull();
    // Selecting another stop without hovering it (e.g. keyboard) restores transitions.
    select(2);
    expect(thumb().hasAttribute("data-solar-instant")).toBe(false);
  });
});

it("places the five scheme pills above the LaTeX preview", () => {
  renderPicker<EditorColorScheme>("default", (value, onChange) => (
    <EditorColorSchemePicker value={value} onChange={onChange} />
  ));
  const pills = container.querySelector('[role="radiogroup"]')!;
  expect(pills.closest(".scheme-picker")).toBeTruthy();
  expect(
    pills.querySelectorAll('input[type="radio"] + .scheme-pill'),
  ).toHaveLength(5);
  expect(pills.nextElementSibling).toBe(
    container.querySelector("[data-latex-preview]"),
  );
});

it.each([
  "light",
  "dark",
] as const)("uses the editor's %s colors in every scheme's preview and triad", (mode) => {
  theme.resolvedTheme = mode;
  renderPicker<EditorColorScheme>("mono", (value, onChange) => (
    <EditorColorSchemePicker value={value} onChange={onChange} />
  ));
  const colors = new Set<string>();
  for (const scheme of [
    "default",
    "ocean",
    "forest",
    "sunset",
    "mono",
  ] as const) {
    select(scheme);
    const preview = container.querySelector(
      `[data-latex-preview="${scheme}"]`,
    )!;
    const lines = preview.querySelectorAll(".truncate");
    expect(Array.from(lines, (line) => line.textContent)).toEqual([
      "\\section{Introduction}",
      "\\alpha = \\sum x_i + 1  % norm",
    ]);
    const tokens = [
      lines[0].children[0],
      lines[1].children[0],
      lines[0].children[2],
    ];
    const bars = radio(scheme)
      .closest("label")!
      .querySelectorAll('[aria-hidden="true"] > span');
    expect(Array.from(bars, (bar) => getComputedStyle(bar).color)).toEqual(
      tokens.map((token) => getComputedStyle(token).color),
    );
    const state = EditorState.create({
      extensions: createEditorColorSchemeExtensions(scheme, mode),
    });
    expect(tokens[0].className).toBe(highlightingFor(state, [tags.keyword]));
    expect(tokens[2].className).toBe(highlightingFor(state, [tags.string]));
    const keyword = getComputedStyle(tokens[0]).color;
    colors.add(keyword);
    if (scheme === "ocean") {
      const sample = document.createElement("span");
      sample.style.color = oceanKeywordColors[mode];
      expect(keyword).toBe(sample.style.color);
    }
  }
  expect(colors.size).toBe(5);
});

it.each([
  "light",
  "dark",
] as const)("renders the shared swatch triad in EditorColorSchemeDropdown (%s)", (mode) => {
  theme.resolvedTheme = mode;
  act(() =>
    root.render(
      <>
        <EditorColorSchemeSwatch scheme="ocean" />
        <EditorColorSchemeDropdown value="ocean" onChange={() => {}} />
      </>,
    ),
  );
  const trigger = container.querySelector(
    '[aria-label="Editor color scheme"]',
  )!;
  const dropdownSwatch = trigger.querySelector('[data-scheme-swatch="ocean"]')!;
  expect(dropdownSwatch).toBeTruthy();
  const bars = dropdownSwatch.querySelectorAll("span");
  expect(bars).toHaveLength(3);
  expect(getComputedStyle(bars[0]).color).toBe(
    (() => {
      const sample = document.createElement("span");
      sample.style.color = oceanKeywordColors[mode];
      return sample.style.color;
    })(),
  );
});
