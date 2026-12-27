import { createDocumentChangeSet } from "@/components/workspace/editor/document-changes";
import { ChangeSet, Text, type ChangeSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  badgeTrackId,
  captureProposedDraft,
  isEditorSelection,
  pinnedContextsEqual,
  selectionReplaced,
  remapDraftSelectionContexts,
  resolveSelectionContextTargetInFiles,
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

describe("editor selection anchors", () => {
  const file = {
    id: "main.tex",
    relativePath: "main.tex",
    content: "a\ntext\nz",
  };
  const pin = {
    label: "@main.tex:2:1-2:5",
    filePath: file.id,
    selectedText: "text",
    selectionPinned: true,
  };
  const pdf = {
    ...pin,
    selectedText: "PDF quote",
    pdf: { kind: "compiled" as const, documentPath: file.id, page: 1 },
  };
  const remap = (edit: ChangeSpec) => {
    const changes = ChangeSet.of(edit, file.content.length);
    return remapDraftSelectionContexts(
      [pin],
      file,
      { doc: changes.apply(Text.of(file.content.split("\n"))), changes },
      null,
    );
  };
  it("rejects a stale location even when in bounds, except for mapped PDF quotes", () => {
    const target = { fileId: file.id, filePath: file.id, start: 2, end: 6 };
    expect(resolveSelectionContextTargetInFiles(pin, [file])).toEqual(target);
    expect(
      resolveSelectionContextTargetInFiles({ ...pin, selectedText: "gone" }, [
        file,
      ]),
    ).toBeNull();
    expect(resolveSelectionContextTargetInFiles(pdf, [file])).toEqual(target);
  });
  it("keeps a rendered Markdown quote at its source coordinates without checking raw text", () => {
    const source = {
      id: "notes.md",
      relativePath: "notes.md",
      content: "one **two** three",
    };
    const quote = {
      label: "@notes.md:1:1-1:18",
      filePath: source.id,
      selectedText: "one two three",
      selectionPinned: true,
      markdown: true,
    };
    expect(resolveSelectionContextTargetInFiles(quote, [source])).toMatchObject(
      { start: 0, end: 17 },
    );
    expect(isEditorSelection(quote)).toBe(false);
    expect(
      pinnedContextsEqual([quote], [{ ...quote, markdown: undefined }]),
    ).toBe(false);
    const doc = Text.of([`${source.content}!`]);
    const changes = createDocumentChangeSet(source.content, doc.toString());
    expect(
      remapDraftSelectionContexts([quote], source, { doc, changes }, null),
    ).toEqual([quote]);
  });
  it.each([
    ["hello world\n", "totally different\n", 0, 5, true],
    ["a\ntext\nz", "a\nother\nz", 2, 6, true],
    ["a\ntext\nz", "A\nteXt\nZ", 2, 6, false],
    ["a\ntext\nz", "a\n!text?\nz", 2, 6, false],
    ["(text)", "[teXt]", 1, 5, false],
    ["\\emph{text}", "\\textbf{teXt}", 6, 10, false],
    ["Hello harness", "Hello world", 0, 13, false],
    ["Hello harness", "Hello new harness", 0, 13, false],
  ] as const)("checks both selection boundaries when inferring edits from %s to %s", (before, after, start, end, replaced) => {
    expect(
      selectionReplaced(
        createDocumentChangeSet(before, after),
        start,
        end,
        true,
      ),
    ).toBe(replaced);
  });
  it("leaves a stationary pin untouched when text changes after it", () => {
    const original = { ...pin };
    const doc = Text.of(["a", "text", "z!"]);
    const changes = createDocumentChangeSet(file.content, doc.toString());
    expect(
      remapDraftSelectionContexts([original], file, { doc, changes }, null)[0],
    ).toBe(original);
    expect(badgeTrackId(original)).toBeUndefined();
  });
  it("excludes boundary insertions, follows preceding lines and refreshes internal edits", () => {
    expect(
      remap([
        { from: 0, insert: "top\n" },
        { from: 2, insert: "!" },
        { from: 6, insert: "?" },
      ]),
    ).toEqual([{ ...pin, label: "@main.tex:3:2-3:6" }]);
    expect(remap({ from: 7, insert: "after" })).toEqual([pin]);
    expect(remap({ from: 4, insert: "a\nb" })).toEqual([
      { ...pin, label: "@main.tex:2:1-3:4", selectedText: "tea\nbxt" },
    ]);
    expect(remap({ from: 2, to: 6 })).toEqual([]);
    expect(remap({ from: 2, to: 6, insert: "other" })).toEqual([]);
    expect(remap({ from: 0, to: 8, insert: "new file" })).toEqual([]);
    // The character diff for "text" → "other" preserves a stray t and e.
    const doc = Text.of(["a", "other", "z"]);
    const changes = createDocumentChangeSet(file.content, doc.toString());
    expect(
      remapDraftSelectionContexts(
        [pin],
        file,
        { doc, changes, inferred: true },
        null,
      ),
    ).toEqual([]);
  });
  it("removes a deleted file's pins alone and leaves previous drafts untouched", () => {
    const others = [
      pdf,
      { ...pin, comment: { id: "a", agent: false, text: "one" } },
      { ...pin, label: "@main.tex", selectionKey: "file:main.tex" },
      { ...pin, filePath: "other.tex" },
      { ...pin, selectionPinned: false },
      { ...pin, proposedDraft: captureProposedDraft("old", file.content) },
      { ...pin, imageDataUrl: "image" },
      {
        ...pin,
        zotero: {
          libraryId: "user",
          itemKey: "X",
          title: "title",
          citekey: "X",
        },
      },
    ];
    expect(
      remapDraftSelectionContexts([pin, ...others], file, null, null),
    ).toEqual(others);
    const draft = {
      ...pin,
      proposedDraft: captureProposedDraft("session", file.content),
    };
    const previous = {
      ...pin,
      proposedDraft: captureProposedDraft("session", "older"),
    };
    const changes = ChangeSet.of({ from: 3, insert: "!" }, 8);
    const doc = changes.apply(Text.of(["a", "text", "z"]));
    expect(
      remapDraftSelectionContexts(
        [draft, previous, pin],
        file,
        { doc, changes },
        "session",
      ),
    ).toEqual([
      {
        ...draft,
        label: "@main.tex:2:1-2:6",
        selectedText: "t!ext",
        proposedDraft: captureProposedDraft("session", doc.toString()),
      },
      previous,
      pin,
    ]);
  });
});
