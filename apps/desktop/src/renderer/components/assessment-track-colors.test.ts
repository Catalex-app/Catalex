import { describe, expect, it } from "vitest";
import { scaleTrackColor } from "./assessment-track-colors";

describe("Assessment track colors", () => {
  it("anchors the first, middle, and last scores in red, amber, and green", () => {
    expect(scaleTrackColor(0, 5)).toBe("oklch(63.7% 0.237 25.331)");
    expect(scaleTrackColor(2, 5)).toBe("oklch(76.9% 0.188 70.08)");
    expect(scaleTrackColor(4, 5)).toBe("oklch(72.3% 0.219 149.579)");
    expect(scaleTrackColor(0, 1)).toBe(scaleTrackColor(0, 5));
  });

  it("passes through orange and a muted green instead of lime", () => {
    expect(scaleTrackColor(1, 5)).toBe("oklch(70.5% 0.213 47.604)");
    expect(scaleTrackColor(3, 5)).toBe("oklch(72% 0.14 122)");
  });

  it("blends between neighbouring stops", () => {
    expect(scaleTrackColor(7, 9)).toBe(
      "color-mix(in oklch shorter hue, oklch(72% 0.14 122) 50%, oklch(72.3% 0.219 149.579))",
    );
  });
});
