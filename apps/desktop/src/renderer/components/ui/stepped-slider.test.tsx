import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentEffortSlider,
  effortShortLabel,
} from "../settings/agent-effort-slider";
import { SteppedSlider } from "./stepped-slider";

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
});

function part(selector: string) {
  return container.querySelector<HTMLElement>(selector)!;
}

function radio(value: string) {
  return container.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
}

function hover(value: string, event = "mouseover") {
  act(() => {
    radio(value).dispatchEvent(new MouseEvent(event, { bubbles: true }));
  });
}

const options = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

describe("SteppedSlider", () => {
  it.each([
    1, 2, 3, 4, 5, 6, 7,
  ])("sizes and centers proportional thumbs for %i stops", (count) => {
    const stops = Array.from({ length: count }, (_, index) => ({
      value: 10 + index,
      label: String(index),
    }));
    for (const [index, option] of stops.entries()) {
      act(() =>
        root.render(
          <SteppedSlider
            ariaLabel="Level"
            options={stops}
            value={option.value}
            onChange={vi.fn()}
            thumbMode="proportional"
            tone="pi"
            renderThumb={(stop, i) => `${stop.value}/${i}`}
          />,
        ),
      );
      const thumb = part("[data-slider-thumb]");
      expect(thumb.textContent).toBe(`${option.value}/${index}`);
      // jsdom reduces percentage divisions to calc(<percentage>).
      expect(
        Number.parseFloat(thumb.style.width.replace("calc(", "")),
      ).toBeCloseTo(100 / count, 3);
      expect(Number.parseFloat(thumb.style.left)).toBeCloseTo(
        (100 * (index + 0.5)) / count,
      );
      const fill = part("[data-slider-fill]");
      expect(fill.style.opacity).toBe(index === 0 ? "0" : "1");
      expect(fill.style.clipPath).toContain(
        `${((count - index - 0.5) / count) * 100}%`,
      );
    }
  });

  it("centers a single square stop without a trail", () => {
    act(() =>
      root.render(
        <SteppedSlider
          ariaLabel="Level"
          options={[options[0]]}
          value="low"
          onChange={vi.fn()}
          thumbMode="square"
          tone="parchment"
          renderThumb={(o) => o.label}
        />,
      ),
    );
    const thumb = part("[data-slider-thumb]");
    expect(thumb.style.width).toBe("100%");
    expect(thumb.style.left).toBe("50%");
    expect(part("[data-slider-fill]").style.opacity).toBe("0");
  });

  it.each([
    "",
    null,
    undefined,
  ])("previews an unselected value (%s) without committing it", (value) => {
    const onChange = vi.fn();
    const onHoverOptionChange = vi.fn();
    act(() =>
      root.render(
        <SteppedSlider
          ariaLabel="Thinking level"
          options={options}
          value={value}
          onChange={onChange}
          onHoverOptionChange={onHoverOptionChange}
          thumbMode="proportional"
          tone="antigravity"
          renderThumb={(o) => o.label}
        />,
      ),
    );
    const label = part("[data-stepped-label]");
    const fill = part("[data-slider-fill]");
    expect(label.textContent).toBe("");
    expect(fill.style.opacity).toBe("0");
    hover("low");
    expect(label.textContent).toBe("Low");
    expect(fill.style.opacity).toBe("0");
    hover("high");
    expect(onHoverOptionChange).toHaveBeenLastCalledWith(options[2]);
    expect(label.textContent).toBe("High");
    expect(fill.style.opacity).toBe("1");
    expect(part("[data-slider-hover-preview]").textContent).toBe("High");
    expect(part("[data-slider-thumb]")).toBeNull();
    expect(part("input:checked")).toBeNull();
    hover("high", "mouseout");
    expect(onHoverOptionChange).toHaveBeenLastCalledWith(null);
    expect(label.textContent).toBe("");
    expect(fill.style.opacity).toBe("0");
    expect(part("[data-slider-hover-preview]")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("clears the preview on keyboard input and slides the same thumb on external changes", () => {
    const onChange = vi.fn();
    const render = (value: string) =>
      act(() =>
        root.render(
          <AgentEffortSlider
            provider="codex"
            ariaLabel="Reasoning"
            value={value}
            options={options}
            onChange={onChange}
          />,
        ),
      );
    render("low");
    const thumb = part("[data-slider-thumb]");
    const label = part("[data-stepped-label]");
    hover("high");
    expect(label.textContent).toBe("High");
    act(() => {
      radio("low").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(label.textContent).toBe("Low");
    expect(part("[data-slider-hover-preview]")).toBeNull();
    render("medium");
    expect(part("[data-slider-thumb]")).toBe(thumb);
    expect(thumb.style.left).toBe("50%");
    expect(thumb.hasAttribute("data-slider-instant")).toBe(false);
    expect(part("[data-slider-thumb-exit]")).toBeNull();
    expect(label.textContent).toBe("Medium");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("settles hovered choices in place and only dissolves an existing thumb", () => {
    function Harness() {
      const [value, setValue] = useState("");
      return (
        <AgentEffortSlider
          provider="antigravity"
          ariaLabel="Effort"
          options={options}
          value={value}
          onChange={setValue}
        />
      );
    }
    act(() => root.render(<Harness />));
    hover("low");
    act(() => radio("low").click());
    const thumb = part("[data-slider-thumb]");
    expect(thumb.hasAttribute("data-slider-instant")).toBe(true);
    expect(part("[data-slider-thumb-exit]")).toBeNull();
    const previous = thumb.style.left;
    hover("high");
    const target = part("[data-slider-hover-preview]").style.left;
    act(() => radio("high").click());
    expect(thumb.style.left).toBe(target);
    expect(thumb.textContent).toBe("H");
    expect(thumb.hasAttribute("data-slider-instant")).toBe(true);
    expect(part("[data-slider-hover-preview]")).toBeNull();
    const exit = part("[data-slider-thumb-exit]");
    expect(exit.style.left).toBe(previous);
    expect(exit.textContent).toBe("L");
    act(() => {
      exit.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    expect(part("[data-slider-thumb-exit]")).toBeNull();
    expect(thumb.hasAttribute("data-slider-instant")).toBe(false);
    act(() => radio("medium").click());
    expect(thumb.textContent).toBe("M");
    expect(thumb.hasAttribute("data-slider-instant")).toBe(false);
    expect(part("[data-slider-thumb-exit]")).toBeNull();
  });
});

describe("AgentEffortSlider", () => {
  it.each([
    "claude",
    "codex",
    "antigravity",
    "pi",
  ] as const)("uses %s tone and reports full hover labels in the model picker", (provider) => {
    const onHoverLabelChange = vi.fn();
    act(() =>
      root.render(
        <AgentEffortSlider
          provider={provider}
          ariaLabel="Effort"
          labelPlacement="none"
          className="w-full"
          options={options}
          value="medium"
          onChange={vi.fn()}
          onHoverLabelChange={onHoverLabelChange}
        />,
      ),
    );
    const group = part('[role="radiogroup"][aria-label="Effort"]');
    expect(group.dataset.sliderTone).toBe(provider);
    expect(group.classList).toContain("w-full");
    expect(part("[data-stepped-label]")).toBeNull();
    expect(part("[data-slider-thumb]").textContent).toBe("M");
    expect(radio("high").getAttribute("aria-label")).toBe("High");
    expect(radio("high").closest("label")?.title).toBe("High");
    hover("high");
    expect(onHoverLabelChange).toHaveBeenLastCalledWith("High");
    expect(part("[data-slider-hover-preview]").textContent).toBe("H");
    expect(radio("medium").checked).toBe(true);
    hover("high", "mouseout");
    expect(onHoverLabelChange).toHaveBeenLastCalledWith(null);
  });

  it("disables each choice and suppresses hover previews", () => {
    const onChange = vi.fn();
    const onHoverLabelChange = vi.fn();
    act(() =>
      root.render(
        <AgentEffortSlider
          provider="claude"
          ariaLabel="Effort"
          disabled
          options={options}
          value="low"
          onChange={onChange}
          onHoverLabelChange={onHoverLabelChange}
        />,
      ),
    );
    expect(container.querySelectorAll("input:disabled")).toHaveLength(3);
    hover("high");
    act(() => radio("high").click());
    expect(onChange).not.toHaveBeenCalled();
    expect(onHoverLabelChange).not.toHaveBeenCalled();
    expect(part("[data-slider-hover-preview]")).toBeNull();
    expect(part("[data-stepped-label]").textContent).toBe("Low");
  });

  it("keeps compact labels consistent across provider levels", () => {
    expect(
      [
        "default",
        "off",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "ultra",
        "max",
        "persistent",
        "Persistent",
        "custom",
      ].map(effortShortLabel),
    ).toEqual([
      "Default",
      "Off",
      "Min",
      "L",
      "M",
      "H",
      "XH",
      "U",
      "Max",
      "∞",
      "∞",
      "CU",
    ]);
  });
});
