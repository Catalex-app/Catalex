import { expect, it } from "vitest";
import { formatTimeLeft } from "./update-button";

it.each([
  [0, "<1 min left", "less than a minute left"],
  [59.9, "<1 min left", "less than a minute left"],
  [60, "1 min left", "1 minute left"],
  [60.1, "2 min left", "2 minutes left"],
  [120, "2 min left", "2 minutes left"],
])("formats %s seconds remaining", (seconds, display, spoken) => {
  expect(formatTimeLeft(seconds)).toBe(display);
  expect(formatTimeLeft(seconds, true)).toBe(spoken);
});
