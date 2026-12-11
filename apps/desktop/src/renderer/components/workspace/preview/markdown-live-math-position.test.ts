import { describe, expect, it } from "vitest";
import { markdownMathClickOffset } from "./markdown-live-math-position";

describe("rendered math click offsets", () => {
  it("covers the formula body without putting the caret inside a command", () => {
    const source = "$\\frac{a+b}{c+d} + z$";
    const body = source.indexOf("\\frac");
    expect(markdownMathClickOffset(source, 0, 0.5)).toBe(body);
    expect(markdownMathClickOffset(source, 0.1, 0.5)).toBe(body);
    expect(markdownMathClickOffset(source, 0.5, 0.5)).toBe(
      source.indexOf("}{"),
    );
    expect(markdownMathClickOffset(source, 1, 0.5)).toBe(source.length - 1);
  });

  it("chooses a displayed row and skips structural lines", () => {
    const source =
      "$$\n\\begin{aligned}\na + b \\\\\n  c + d\n\\end{aligned}\n$$";
    expect(markdownMathClickOffset(source, 0, 0.1)).toBe(
      source.indexOf("a + b"),
    );
    expect(markdownMathClickOffset(source, 1, 0.9)).toBe(
      source.indexOf("c + d") + 5,
    );
  });
});
