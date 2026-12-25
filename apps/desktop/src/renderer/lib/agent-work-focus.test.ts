import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  extractAgentWorkRanges,
  formatAgentWorkTooltip,
  mergeAgentWorkBlocks,
} from "./agent-work-focus";
import { captureProposedDraft, createZoteroContextBadge } from "./chat-context";

const texContent = [
  "Line one",
  "Line two alpha",
  "Line three beta",
  "Line four gamma",
  "Line five delta",
  "Line six epsilon",
].join("\n");

const files = [
  {
    id: "main.tex",
    relativePath: "main.tex",
    content: texContent,
    type: "tex",
  },
  {
    id: "paper.pdf",
    relativePath: "paper.pdf",
    type: "pdf",
    isBinary: true,
  },
];

describe("agent-work-focus", () => {
  it("extracts text selection and comment ranges while skipping whole files, images, Zotero, and PDF-only quotes", () => {
    const start2 = texContent.indexOf("Line two");
    const end3 =
      texContent.indexOf("Line three beta") + "Line three beta".length;
    const zotero = createZoteroContextBadge({
      libraryId: "user",
      itemKey: "ABC",
      citekey: "ref",
      title: "Paper",
      bibtex: "@book{ref}",
    });

    const ranges = extractAgentWorkRanges(
      [
        {
          label: "@main.tex:2:1-3:16",
          filePath: "main.tex",
          selectedText: texContent.slice(start2, end3),
        },
        {
          label: "H-1 · main.tex",
          filePath: "main.tex",
          selectedText: "Line five delta",
          selectionKey: "comment:main.tex:c-1",
          comment: {
            id: "c-1",
            agent: false,
            text: "Tighten",
            line: 5,
          },
        },
        {
          label: "@main.tex",
          filePath: "main.tex",
          selectedText: texContent,
          selectionKey: "file:main.tex",
        },
        {
          label: "@diagram.png",
          filePath: "/tmp/diagram.png",
          selectedText: "[Attached image]",
          imageDataUrl: "data:image/png;base64,abc",
        },
        {
          label: "PDF p.1 · “Unanchored quote”",
          filePath: "paper.pdf",
          selectedText: "Unanchored quote",
          pdf: { documentPath: "paper.pdf", kind: "file", page: 1 },
        },
        zotero,
      ],
      files,
      null,
    );

    expect(ranges).toHaveLength(2);
    expect(ranges[0]).toMatchObject({
      filePath: "main.tex",
      start: start2,
      end: end3,
    });
    expect(ranges[1]).toMatchObject({
      filePath: "main.tex",
      start: texContent.indexOf("Line five delta"),
      end: texContent.indexOf("Line five delta") + "Line five delta".length,
    });
  });

  it("ignores stale earlier-draft selections", () => {
    const ranges = extractAgentWorkRanges(
      [
        {
          label: "@main.tex:2:1-2:9",
          filePath: "main.tex",
          selectedText: "Line two",
          proposedDraft: captureProposedDraft("old-draft", texContent),
        },
      ],
      files,
      "new-draft",
    );
    expect(ranges).toEqual([]);
  });

  it("merges overlapping intervals into one block while keeping adjacent non-overlapping blocks distinct", () => {
    const doc = Text.of(texContent.split("\n"));
    const lineRange = (startLine: number, endLine: number) => ({
      start: doc.line(startLine).from,
      end: doc.line(endLine).to,
    });

    const blocks = mergeAgentWorkBlocks(doc, [
      {
        id: "a",
        tabId: "tab-1",
        tabTitle: "Improve writing",
        provider: "claude",
        filePath: "main.tex",
        ...lineRange(1, 3),
      },
      {
        id: "b",
        tabId: "tab-2",
        tabTitle: "Check notation",
        provider: "codex",
        filePath: "main.tex",
        ...lineRange(2, 4),
      },
      {
        id: "c",
        tabId: "tab-1",
        tabTitle: "Improve writing",
        provider: "claude",
        filePath: "main.tex",
        ...lineRange(5, 6),
      },
    ]);

    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      startLine: 1,
      endLine: 4,
      tabs: [
        { tabId: "tab-1", tabTitle: "Improve writing", provider: "claude" },
        { tabId: "tab-2", tabTitle: "Check notation", provider: "codex" },
      ],
    });
    expect(blocks[1]).toMatchObject({
      startLine: 5,
      endLine: 6,
      tabs: [
        { tabId: "tab-1", tabTitle: "Improve writing", provider: "claude" },
      ],
    });
  });

  it("formats concise 1-line hover tooltips", () => {
    expect(
      formatAgentWorkTooltip([
        { tabId: "t1", tabTitle: "Improve writing", provider: "claude" },
      ]),
    ).toBe("Claude · Improve writing");
    expect(
      formatAgentWorkTooltip([
        { tabId: "t1", tabTitle: "New Chat", provider: "codex" },
      ]),
    ).toBe("Codex · Working");
    expect(
      formatAgentWorkTooltip([
        { tabId: "t1", tabTitle: "Improve writing", provider: "claude" },
        { tabId: "t2", tabTitle: "Fix notation", provider: "codex" },
      ]),
    ).toBe("Claude · Improve writing + 1 other chat");
  });
});
