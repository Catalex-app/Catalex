import { describe, expect, it } from "vitest";
import { subscriptionWindows } from "./subscription-usage";

describe("subscription usage", () => {
  it("shows only the returned Codex windows, including secondary-only plans", () => {
    expect(
      subscriptionWindows("codex", {
        rateLimits: {
          primary: null,
          secondary: {
            usedPercent: 24,
            windowDurationMins: 10080,
            resetsAt: 1800000000,
          },
        },
      }),
    ).toEqual([
      {
        id: "codex:secondary",
        label: "7-day",
        remainingPercent: 76,
        remainingText: "76% left",
        resetsAt: new Date(1800000000000).toISOString(),
      },
    ]);
  });

  it("prefers multiple Codex buckets over the legacy duplicate", () => {
    const bucket = { primary: { usedPercent: 0, windowDurationMins: 300 } };
    expect(
      subscriptionWindows("codex", {
        rateLimits: bucket,
        rateLimitsByLimitId: {
          codex: bucket,
          other: {
            limitName: "Other models",
            secondary: { usedPercent: 30, windowDurationMins: 1440 },
          },
        },
      }).map((window) => window.label),
    ).toEqual(["codex · 5-hour", "Other models · 1-day"]);
  });

  it("preserves zero usage but never invents missing Claude percentages", () => {
    expect(
      subscriptionWindows("claude", {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 0, resets_at: null },
          seven_day: { utilization: null },
          seven_day_opus: null,
        },
      }),
    ).toEqual([
      {
        id: "five_hour",
        label: "5-hour",
        remainingPercent: 100,
        remainingText: "100% left",
        resetsAt: null,
      },
    ]);
    expect(
      subscriptionWindows("claude", {
        rate_limits_available: false,
        rate_limits: { five_hour: { utilization: 20 } },
      }),
    ).toEqual([]);
  });

  it.each([
    null,
    {},
    { rateLimits: { primary: { usedPercent: "5" } } },
    { rateLimits: { primary: { usedPercent: Number.NaN } } },
  ])("handles unavailable or malformed usage", (value) => {
    expect(subscriptionWindows("codex", value)).toEqual([]);
  });

  it("clamps percentages and ignores invalid reset timestamps", () => {
    expect(
      subscriptionWindows("codex", {
        rateLimits: { primary: { usedPercent: 110, resetsAt: "invalid" } },
      })[0],
    ).toMatchObject({ remainingPercent: 0, resetsAt: null });
  });

  it("keeps Antigravity labels, amounts, disabled and unknown buckets in order", () => {
    const usage = {
      groups: [
        {
          name: "First",
          buckets: [
            { name: "Weekly", remaining_fraction: 0.375, reset_time: "" },
            { name: "Credits", remaining_amount: 0 },
          ],
        },
        {
          name: "Second",
          buckets: [
            { name: "Weekly", disabled: true },
            { name: "New", extra: true },
          ],
        },
      ],
    };
    expect(subscriptionWindows("antigravity", usage)).toMatchObject([
      {
        group: { name: "First", index: 0 },
        label: "Weekly",
        remainingPercent: 37.5,
        remainingText: "38%",
        resetsAt: null,
      },
      {
        group: { name: "First", index: 0 },
        label: "Credits",
        remainingPercent: null,
        remainingText: "0",
      },
      {
        group: { name: "Second", index: 1 },
        label: "Weekly",
        remainingPercent: null,
        remainingText: "Disabled",
      },
      { label: "New", remainingPercent: null, remainingText: "Unavailable" },
    ]);
  });
});
