// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { installFocusModality } from "./focus-modality";

beforeEach(() => {
  const uninstall = installFocusModality();
  return () => {
    uninstall();
    document.body.replaceChildren();
  };
});

function pointerFocus(control: HTMLElement) {
  document.body.append(control);
  control.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  control.focus();
}

function press(control: HTMLElement, key: string) {
  control.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

const modality = () => document.documentElement.dataset.inputModality;

it("keeps pointer intent while editing until Tab or Escape", () => {
  const input = document.createElement("input");
  input.type = "search";
  pointerFocus(input);
  for (const key of ["a", "ArrowLeft", "Backspace", "Enter"]) {
    press(input, key);
    expect(modality()).toBe("pointer");
  }
  press(input, "Tab");
  expect(modality()).toBe("keyboard");

  const textarea = document.createElement("textarea");
  pointerFocus(textarea);
  press(textarea, "Enter");
  expect(modality()).toBe("pointer");
  press(textarea, "Escape");
  expect(modality()).toBe("keyboard");
});

it.each([
  "radio",
  "checkbox",
  "button",
  "range",
])("switches to keyboard intent on a %s input", (type) => {
  const input = document.createElement("input");
  input.type = type;
  pointerFocus(input);
  press(input, "ArrowRight");
  expect(modality()).toBe("keyboard");
});
