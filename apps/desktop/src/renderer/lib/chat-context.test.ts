import { describe, expect, it } from "vitest";
import {
  captureProposedDraft,
  createZoteroContextBadge,
  isEarlierDraftContext,
  isSameSelectionContext,
  mergePendingAttachments,
  pdfSelectionKey,
  isSelectionRangeContextLabel,
  zoteroItemSelectUrl,
} from "./chat-context";
import { formatChatPrompt } from "./chat-prompt";
import { isPromptSelection } from "./prompt-library";

describe("proposed draft context", () => {
  const context = {
    label: "@main.tex:1:1-1:6",
    filePath: "main.tex",
    selectedText: "Draft",
    proposedDraft: captureProposedDraft("draft-a", "Draft text"),
  };

  it("recognizes edits outside a captured selection and other sandbox sessions", () => {
    expect(isEarlierDraftContext(context, "draft-a", "Draft text")).toBe(false);
    expect(isEarlierDraftContext(context, "draft-a", "Draft revision")).toBe(
      true,
    );
    expect(isEarlierDraftContext(context, "draft-b", "Draft text")).toBe(true);
    expect(isEarlierDraftContext(context, null, "Draft text")).toBe(true);
  });

  it("preserves the selected quote and identifies its source in the agent prompt", () => {
    const prompt = formatChatPrompt("Revise this", "main.tex", [context]);
    expect(prompt).toContain("Source: Agent proposed draft");
    expect(prompt).toContain("Draft session: draft-a");
    expect(prompt).toContain("Text:\nDraft");
    expect(prompt).toContain("[User request]\nRevise this");
  });

  it("leaves source-project attachments unmarked", () => {
    expect(captureProposedDraft(null, "text")).toBeUndefined();
    expect(
      isEarlierDraftContext({ ...context, proposedDraft: undefined }, null),
    ).toBe(false);
  });
});

describe("PDF selection identity", () => {
  const excerpt = {
    label: "PDF p.1 · @papers/a/main.tex · “Introduction”",
    filePath: "papers/a/main.tex",
    selectedText: "Introduction",
    selectionKey: "pdf:document-a-position-1",
    pdf: {
      documentPath: "papers/a/main.tex",
      kind: "compiled" as const,
      page: 1,
    },
  };
  it("recognizes document-qualified and older PDF labels as selections", () => {
    expect(isSelectionRangeContextLabel(excerpt.label)).toBe(true);
    expect(isSelectionRangeContextLabel("PDF p.1 · “Introduction”")).toBe(true);
  });
  it("never merges different PDF positions or unidentified older captures by text", () => {
    expect(isSameSelectionContext(excerpt, { ...excerpt })).toBe(true);
    expect(
      isSameSelectionContext(excerpt, {
        ...excerpt,
        selectionKey: "pdf:document-a-position-2",
      }),
    ).toBe(false);
    expect(
      isSameSelectionContext(excerpt, { ...excerpt, pdf: undefined }),
    ).toBe(false);
    expect(
      isSameSelectionContext(excerpt, {
        ...excerpt,
        pdf: { ...excerpt.pdf, documentPath: "papers/b/main.tex" },
      }),
    ).toBe(false);
  });
});

it("normalizes PDF coordinate noise across zoom levels without merging distinct locations", () => {
  const pdf = {
    documentPath: "papers/a/main.tex",
    kind: "compiled" as const,
    page: 1,
  };
  const first = pdfSelectionKey(
    pdf,
    117.62899017333984,
    285.00396728515625,
    "Introduction",
  );
  expect(
    pdfSelectionKey(pdf, 117.62899017333984, 285.0039978027344, "Introduction"),
  ).toBe(first);
  expect(pdfSelectionKey(pdf, 117.63, 300, "Introduction")).not.toBe(first);
  expect(
    pdfSelectionKey(
      { ...pdf, documentPath: "papers/b/main.tex" },
      117.63,
      285.004,
      "Introduction",
    ),
  ).not.toBe(first);
});

describe("Zotero context attachment", () => {
  const bibtex =
    "@inproceedings{vaswani2017,\n  title = {Attention Is All You Need}\n}";
  const badge = createZoteroContextBadge({
    libraryId: "user",
    itemKey: "ITEM123",
    citekey: "vaswani2017",
    title: "Attention Is All You Need",
    authors: ["Ashish Vaswani", "Noam Shazeer"],
    year: "2017",
    venue: "NeurIPS",
    abstractText: "The dominant sequence transduction models...",
    bibtex,
  });

  it("builds a structured Zotero attachment badge and deep link", () => {
    expect(badge.label).toBe("Zotero · vaswani2017");
    expect(badge.filePath).toBe("zotero://user/ITEM123");
    expect(badge.selectionKey).toBe("zotero:user:ITEM123");
    expect(badge.attachment).toBe(true);
    expect(badge.zotero?.citekey).toBe("vaswani2017");
    expect(isSelectionRangeContextLabel(badge.label)).toBe(false);
    expect(isPromptSelection(badge)).toBe(false);
    expect(isPromptSelection({ ...badge, selectionPinned: true })).toBe(false);

    expect(zoteroItemSelectUrl("user", "ITEM123")).toBe(
      "zotero://select/library/items/ITEM123",
    );
    expect(zoteroItemSelectUrl("group:42", "GRP99")).toBe(
      "zotero://select/groups/42/items/GRP99",
    );
    expect(zoteroItemSelectUrl("user", "bad key/path")).toBeNull();
    expect(zoteroItemSelectUrl("group:abc", "ITEM123")).toBeNull();
  });

  it("deduplicates Zotero badges by libraryId and itemKey without colliding across libraries", () => {
    const sameItemUpdatedLabel = createZoteroContextBadge({
      libraryId: "user",
      itemKey: "ITEM123",
      citekey: "vaswani2017_renamed",
      title: "Attention Is All You Need",
      bibtex,
    });
    const otherLibrarySameCitekey = createZoteroContextBadge({
      libraryId: "group:42",
      itemKey: "ITEM123",
      citekey: "vaswani2017",
      title: "Attention Is All You Need",
      bibtex,
    });
    const fileBadge = {
      label: badge.label,
      filePath: badge.filePath,
      selectedText: badge.selectedText,
    };

    expect(isSameSelectionContext(badge, sameItemUpdatedLabel)).toBe(true);
    expect(isSameSelectionContext(badge, otherLibrarySameCitekey)).toBe(false);
    expect(isSameSelectionContext(badge, fileBadge)).toBe(false);

    const merged = mergePendingAttachments(
      [badge],
      [sameItemUpdatedLabel, otherLibrarySameCitekey, otherLibrarySameCitekey],
    );
    expect(merged).toHaveLength(2);
    expect(merged[0].zotero?.libraryId).toBe("user");
    expect(merged[1].zotero?.libraryId).toBe("group:42");
  });
});

it("keeps old reference snapshots distinct from similarly labelled selections", () => {
  const saved = {
    ...createZoteroContextBadge({
      libraryId: "user",
      itemKey: "ABC",
      citekey: "abc",
      title: "Quote",
      bibtex: "",
    }),
    attachment: undefined,
    label: "@sample.tex:1:1-1:6",
    selectionPinned: true,
  };
  const selection = { ...saved, zotero: undefined };
  expect(isPromptSelection(saved)).toBe(false);
  expect(isSameSelectionContext(saved, selection)).toBe(false);
  expect(isSameSelectionContext(selection, saved)).toBe(false);
  expect(mergePendingAttachments([selection], [saved])).toHaveLength(2);
});
