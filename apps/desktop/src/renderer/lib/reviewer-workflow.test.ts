import { describe, expect, it } from "vitest";
import { scaleValueAt, scaleValueCount, scaleIndex } from "./reviewer-workflow";

const scale = { id: "test", label: "Test", min: 1, max: 5, step: 0.1 };

describe("Assessment scales", () => {
  it("formats decimal scores and endpoints without trailing zeros or artifacts", () => {
    expect(`${scaleValueAt(scale, 26)} / ${scaleValueAt(scale, 40)}`).toBe(
      "3.6 / 5",
    );
    const half = { ...scale, max: 10, step: 0.5 };
    expect(`${scaleValueAt(half, 5)} / ${scaleValueAt(half, 18)}`).toBe(
      "3.5 / 10",
    );
    expect(`${scaleValueAt(half, 12)} / ${scaleValueAt(half, 18)}`).toBe(
      "7 / 10",
    );
    expect(scaleValueAt({ ...scale, min: 0.1 }, 2)).toBe(0.3);
  });

  it("counts whole steps within the bounds and rejects invalid scales", () => {
    expect(scaleValueCount(scale)).toBe(41);
    expect(scaleValueCount({ ...scale, step: 0.5 })).toBe(9);
    expect(scaleValueCount({ ...scale, step: 0.3 })).toBe(14);
    expect(scaleValueCount({ ...scale, min: 0.1, max: 0.3 })).toBe(3);
    expect(scaleValueCount({ ...scale, max: 201 })).toBe(2001);
    expect(scaleValueCount({ ...scale, max: 201.1 })).toBe(0);
    expect(scaleValueCount({ ...scale, step: 0 })).toBe(0);
    expect(scaleValueCount({ ...scale, max: 1 })).toBe(0);
    expect(scaleIndex(scale, 3.6000000000000001)).toBe(26);
    expect(scaleIndex(scale, 3.65)).toBe(-1);
  });
});
