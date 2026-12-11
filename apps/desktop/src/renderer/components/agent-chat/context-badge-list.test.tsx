import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  type ChatContextBadge,
  pdfSelectionKey,
  pdfSelectionLabel,
} from "@/lib/chat-context";
import { ContextBadgeList } from "./context-badge-list";

const paper = (text: string): ChatContextBadge => {
  const filePath = "paper.pdf";
  const pdf = { documentPath: filePath, kind: "file" as const, page: 1 };
  return {
    label: pdfSelectionLabel(pdf.page, filePath, text),
    filePath,
    selectedText: text,
    selectionKey: pdfSelectionKey(pdf, 0, 0, text),
    pdf,
  };
};

const review = (line: number): ChatContextBadge => ({
  label: `@Summary:${line}:1-${line}:6`,
  filePath: "summary",
  selectedText: "Draft",
  selectionKey: `review:summary:${line}`,
});

it.each([
  ["paper", paper("First passage"), paper("Second passage"), review(1)],
  ["review", review(1), review(2), paper("Paper passage")],
] as const)("reclaims the %s badge while preserving the other live badge", (_source, before, after, unchanged) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (contexts: ChatContextBadge[]) =>
    act(() =>
      root.render(
        <ContextBadgeList
          contexts={contexts}
          isLive={(context) => !context.selectionPinned}
          renderContext={(context) => context.label}
        />,
      ),
    );
  const entries = () => [
    ...container.querySelectorAll<HTMLElement>("[data-context-entry]"),
  ];
  const entryFor = (badge: ChatContextBadge) =>
    entries().find((entry) => entry.textContent === badge.label)!;

  try {
    render([before, unchanged]);
    const departing = entryFor(before);
    const retained = entryFor(unchanged);
    const ids = entries().map((entry) => entry.dataset.contextEntry);
    const retainedEntrance = retained.dataset.contextEnter;

    render([unchanged]);
    expect(departing.dataset.contextPresence).toBe("exiting");
    expect(retained.dataset.contextPresence).toBe("present");

    render([after, unchanged]);
    expect(entries().map((entry) => entry.dataset.contextEntry)).toEqual(ids);
    expect(entryFor(after)).toBe(departing);
    expect(entryFor(unchanged)).toBe(retained);
    expect(departing.dataset.contextEnter).toBe("false");
    expect(retained.dataset.contextEnter).toBe(retainedEntrance);
    expect(entries().map((entry) => entry.dataset.contextPresence)).toEqual([
      "present",
      "present",
    ]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
