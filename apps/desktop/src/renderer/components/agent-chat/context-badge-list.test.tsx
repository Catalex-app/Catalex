import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  type ChatContextBadge,
  createZoteroContextBadge,
  pdfSelectionKey,
  pdfSelectionLabel,
} from "@/lib/chat-context";
import { ContextBadge, ContextBadgeList } from "./context-badge-list";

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

it("renders Zotero context badges in the attachment group with BookOpenIcon and activate/remove actions", () => {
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
  document.body.appendChild(container);
  const root = createRoot(container);
  const onActivate = vi.fn();
  const onRemove = vi.fn();
  const zotero = createZoteroContextBadge({
    libraryId: "user",
    itemKey: "ITEM99",
    citekey: "vaswani2017",
    title: "Attention Is All You Need",
    year: "2017",
    bibtex: "@inproceedings{vaswani2017, title={Attention Is All You Need}}",
  });

  try {
    act(() =>
      root.render(
        <ContextBadgeList
          contexts={[zotero]}
          isLive={() => false}
          renderContext={(context) => (
            <ContextBadge
              context={context}
              onActivate={onActivate}
              onRemove={onRemove}
            />
          )}
        />,
      ),
    );

    const attachmentGroup = container.querySelector(
      '[data-context-kind="attachment"]',
    );
    expect(attachmentGroup).not.toBeNull();
    const chip = container.querySelector<HTMLElement>(
      '[data-zotero-chip="true"]',
    );
    expect(chip).not.toBeNull();
    expect(chip?.dataset.attachmentChip).toBe("true");
    expect(chip?.getAttribute("aria-label")).toBe(
      "Open Zotero reference Attention Is All You Need",
    );
    expect(chip?.querySelector("[data-context-label]")?.textContent).toContain(
      "Zotero · vaswani2017",
    );
    // BookOpenIcon renders instead of FileIcon.
    const icon = chip?.querySelector("svg.lucide-book-open");
    expect(icon).not.toBeNull();
    expect(chip?.querySelector("svg.lucide-file")).toBeNull();

    act(() => {
      chip?.click();
    });
    expect(onActivate).toHaveBeenCalledTimes(1);

    const removeButton = chip?.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove context"]',
    );
    expect(removeButton).not.toBeNull();
    act(() => {
      removeButton?.click();
    });
    expect(onRemove).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
