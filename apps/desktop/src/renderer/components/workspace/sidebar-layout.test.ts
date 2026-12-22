import { describe, expect, it, vi } from "vitest";
import {
  CORE_SIDEBAR_ORDER,
  allocateSidebarSectionHeights,
  ensureOpenSection,
  getDefaultOpenedSectionHeight,
  sidebarLayout,
  sidebarStackClassName,
  sidebarSections,
  toggleSidebarSection,
} from "./sidebar-layout";

vi.mock("@/components/ui/tooltip", () => ({ Hint: null }));

const optional = [
  { key: "first", defaultBodyHeight: 140 },
  { key: "second", defaultBodyHeight: 100 },
];
const sections = sidebarSections(optional, false, false);
const expanded = { first: false, second: false, "system-prompts": false };

describe("keyed sidebar layout", () => {
  it("keeps the resizable Author sections in core order", () => {
    expect(
      sidebarSections([], false, false)
        .filter((s) => !s.suppressed)
        .map((s) => s.key),
    ).toEqual(
      CORE_SIDEBAR_ORDER.author.filter((key) => key !== "comment-visibility"),
    );
  });

  it("clamps opening heights and preserves the primary reserve in a short stack", () => {
    expect(getDefaultOpenedSectionHeight(95, 3)).toBe(56);
    expect(getDefaultOpenedSectionHeight(600, 2)).toBe(268);
    expect(getDefaultOpenedSectionHeight(2000, 2)).toBe(720);
    const short = sidebarLayout(sections, expanded, {}, 336);
    expect(short.resize("outline", 400)).toBe(56);
    const trimmed = short.trim();
    expect(trimmed).toEqual({
      outline: 56,
      first: 56,
      second: 56,
      "system-prompts": 56,
    });
    const { heights } = sidebarLayout(sections, expanded, trimmed, 336);
    expect(heights).toEqual({
      sessions: 0,
      files: 96,
      outline: 60,
      first: 60,
      second: 60,
      "system-prompts": 60,
    });
  });

  it("keeps headers and open rows reachable when the stack has to scroll", () => {
    const heights = sidebarLayout(sections, expanded, {}, 140).heights;
    expect(sidebarStackClassName(140, heights)).toContain("overflow-y-auto");
    expect(sidebarStackClassName(336, heights)).toContain("overflow-hidden");
    expect(heights).toEqual({
      sessions: 0,
      files: 96,
      outline: 60,
      "system-prompts": 60,
      first: 60,
      second: 60,
    });
    expect(
      allocateSidebarSectionHeights(
        120,
        "review",
        { review: 220, outline: 100 },
        false,
      ),
    ).toEqual({ review: 88, outline: 32 });
  });

  it("squeezes only body space proportionally, keeping hidden slots at zero", () => {
    expect(
      allocateSidebarSectionHeights(272, "outline", {
        sessions: 0,
        files: 32,
        outline: 0,
        first: 96,
        second: 128,
      }),
    ).toEqual({ sessions: 0, files: 32, outline: 96, first: 64, second: 80 });
  });

  it("bounds each optional section by its neighbors, then trims in display order", () => {
    const layout = sidebarLayout(sections, expanded, {}, 800);
    expect(layout.resize("first", 600)).toBe(224);
    expect(layout.resize("second", 600)).toBe(184);
    const resized = { first: layout.resize("first", 200) };
    expect(
      sidebarLayout(sections, expanded, resized, 800).resize("second", 600),
    ).toBe(124);
    expect(sidebarLayout(sections, expanded, resized, 700).trim()).toEqual({
      first: 200,
      outline: 104,
    });
    const trimmed = sidebarLayout(sections, expanded, resized, 480).trim();
    expect(trimmed).toEqual({
      outline: 56,
      "system-prompts": 56,
      first: 56,
      second: 88,
    });
    expect(sidebarLayout(sections, expanded, trimmed, 480).heights.files).toBe(
      96,
    );
  });

  it("guards rapid toggles and falls back to Files when the only open section disappears", () => {
    let state = {};
    for (const key of [
      "first",
      "files",
      "outline",
      "first",
      "second",
      "first",
      "second",
    ]) {
      state = toggleSidebarSection(sections, state, key);
    }
    expect(sidebarLayout(sections, state, {}, 600).primary).toBe("second");
    const remaining = sidebarSections(optional.slice(0, 1), false, false);
    expect(ensureOpenSection(remaining, state)).toMatchObject({ files: false });
    expect(sidebarLayout(remaining, state, {}, 600).heights).toEqual({
      sessions: 0,
      files: 504,
      outline: 32,
      first: 32,
      "system-prompts": 32,
    });
  });

  it("keeps the Sessions outline separate and distinguishes suppressed and collapsed headers", () => {
    const sessions = sidebarSections(optional, true, true);
    const layout = sidebarLayout(sessions, expanded, {}, 600);
    expect(layout.heights).toEqual({
      sessions: 316,
      files: 252,
      outline: 32,
      first: 0,
      second: 0,
    });
    expect(layout.resizable).toEqual(["files"]);
    const state = toggleSidebarSection(sessions, expanded, "outline");
    expect(sidebarLayout(sessions, state, {}, 600).resizable).toContain(
      "outline",
    );
    expect(sidebarLayout(sections, state, {}, 800).closed.outline).toBe(false);

    // Sessions mode header budget must count only visible (non-suppressed) headers
    // regardless of how many suppressed optional sections exist.
    const sessionsZeroOptional = sidebarSections([], true, false);
    const sessionsTwoOptional = sidebarSections(optional, true, false);
    const sessionsWithOutline = toggleSidebarSection(
      sessionsTwoOptional,
      {},
      "outline",
    );
    expect(
      sidebarLayout(sessionsZeroOptional, sessionsWithOutline, {}, 600).resize(
        "outline",
        600,
      ),
    ).toBe(
      sidebarLayout(sessionsTwoOptional, sessionsWithOutline, {}, 600).resize(
        "outline",
        600,
      ),
    );
  });
});
