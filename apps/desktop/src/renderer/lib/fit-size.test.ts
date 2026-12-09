import { expect, it } from "vitest";
import { fitClientHeight, fitClientWidth } from "./fit-size";

const element = (client: number, offset: number, actual: number) =>
  ({
    clientWidth: client,
    offsetWidth: offset,
    clientHeight: client,
    offsetHeight: offset,
    getBoundingClientRect: () => ({ width: actual, height: actual }),
  }) as unknown as HTMLElement;

it("drops the pixel that rounding added to a fractional width", () => {
  expect(fitClientWidth(element(770, 770, 769.65))).toBe(769);
  expect(fitClientWidth(element(764, 770, 769.65))).toBe(763);
});

it("keeps whole, rounded-down and transformed widths", () => {
  expect(fitClientWidth(element(636, 636, 636))).toBe(636);
  expect(fitClientWidth(element(502, 502, 502.35))).toBe(502);
  expect(fitClientWidth(element(600, 600, 300))).toBe(600);
});

it("applies the same rule to height", () => {
  expect(fitClientHeight(element(770, 770, 769.65))).toBe(769);
  expect(fitClientHeight(element(636, 636, 636))).toBe(636);
});
