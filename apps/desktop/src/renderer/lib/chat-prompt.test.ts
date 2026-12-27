import { describe, expect, it } from "vitest";
import {
  chatContextItems,
  createZoteroContextBadge,
  type ChatContextBadge,
} from "./chat-context";
import { formatChatPrompt } from "./chat-prompt";

const text: ChatContextBadge = {
  label: "@intro.tex:12:1-15:4",
  filePath: "intro.tex",
  selectedText: "The baseline uses the standard configuration.",
};
const comment: ChatContextBadge = {
  label: "H-4 · intro.tex",
  filePath: "intro.tex",
  selectedText: "Please clarify the baseline.",
  comment: {
    id: "stable-id",
    label: "H-4",
    agent: false,
    text: "Please clarify the baseline.",
    resolved: false,
    line: 12,
    from: 240,
    to: 290,
  },
};

describe("chat prompt context", () => {
  it("keeps diagnostic snapshots with their source text and separate from the user request", () => {
    const context = {
      ...text,
      diagnostics: [
        { line: 12, severity: "error", message: "Undefined control sequence" },
        { line: null, severity: "warning", message: "Unlocated warning" },
      ],
    };
    const result = formatChatPrompt(
      "Fix issues.",
      "intro.tex",
      JSON.parse(JSON.stringify([context])),
    );
    expect(result).toContain(
      "Text:\nThe baseline uses the standard configuration.",
    );
    expect(result).toContain(
      "Detected issues:\n- intro.tex:12 — [error] Undefined control sequence\n- intro.tex — [warning] Unlocated warning",
    );
    expect(result).toContain("[User request]\nFix issues.");
  });
  it("formats mixed text and human comments separately without losing their identity", () => {
    expect(
      formatChatPrompt("Revise this passage.", "intro.tex", [text, comment]),
    ).toBe(
      "[Currently open file: intro.tex]\n\n[Selected text]\nFile: intro.tex\nRange: line 12, column 1 to line 15, column 4\nText:\nThe baseline uses the standard configuration.\n\n[Attached comment — snapshot]\nLabel: H-4\nID: stable-id\nFile: intro.tex\nCreated by: human\nStatus: open\nLocation: line 12, offsets 240–290\nComment:\nPlease clarify the baseline.\n\n[User request]\nRevise this passage.",
    );
  });
  it("includes agent provenance and ignores obsolete reply data for comment-only requests even without an open file", () => {
    const reply = {
      id: "reply-1",
      text: "The baseline needs a citation.",
      createdAt: "2026-09-21",
    };
    const prompt = formatChatPrompt("Explain this feedback.", undefined, [
      {
        ...comment,
        comment: {
          ...comment.comment!,
          agent: true,
          label: "A-4",
          resolved: true,
          ...JSON.parse(JSON.stringify({ replies: [reply] })),
        },
      },
    ]);
    expect(prompt).toContain("Created by: agent\nStatus: resolved");
    expect(prompt).not.toContain("Replies:");
    expect(prompt).not.toContain(reply.text);
    expect(prompt).not.toContain("[Selected text]");
    expect(prompt).toContain("[User request]\nExplain this feedback.");
  });
  it("retains separate files and remains intact across paused-request serialization", () => {
    const contexts = [text, { ...comment, filePath: "methods.tex" }];
    expect(
      formatChatPrompt(
        "Compare.",
        "main.tex",
        JSON.parse(JSON.stringify(contexts)),
      ),
    ).toBe(formatChatPrompt("Compare.", "main.tex", contexts));
    expect(formatChatPrompt("Compare.", "main.tex", contexts)).toContain(
      "File: methods.tex",
    );
  });
  it("supports single-context callers and legacy image attachments", () => {
    const legacy = {
      ...text,
      imageDataUrls: ["data:image/png;base64,fixture"],
    };
    expect(formatChatPrompt("Explain.", "intro.tex", legacy)).toBe(
      formatChatPrompt("Explain.", "intro.tex", [text]),
    );
    expect(chatContextItems(legacy)[0].imageDataUrls).toEqual(
      legacy.imageDataUrls,
    );
    const image = { ...text, imageDataUrl: "data:image/png;base64,fixture" };
    expect(chatContextItems([image])[0].imageDataUrl).toBe(image.imageDataUrl);
    expect(formatChatPrompt("Describe.", undefined, [image])).toContain(
      "[Attached image]",
    );
    expect(formatChatPrompt("Hello")).toBe("Hello");
  });
  it("uses stored creator metadata rather than inferring it from a badge label", () => {
    const oldDraft = {
      ...comment,
      comment: { id: "stable-id", agent: true, text: "Human-edited wording" },
    };
    const prompt = formatChatPrompt("Review.", "intro.tex", [oldDraft]);
    expect(prompt).toContain("Created by: agent");
    expect(prompt).toContain("Human-edited wording");
    expect(prompt).not.toContain("undefined");
  });
});

it("sends PDF document identity and page even when source mapping is unavailable", () => {
  const contexts: ChatContextBadge[] = [
    {
      label: "PDF p.3 · @papers/a/main.tex · “Introduction”",
      filePath: "papers/a/main.tex",
      selectedText: "Introduction",
      pdf: { documentPath: "papers/a/main.tex", kind: "compiled", page: 3 },
    },
    {
      label: "PDF p.3 · @chapters/intro.tex:12:1-15:4",
      filePath: "chapters/intro.tex",
      selectedText: "Introduction",
      pdf: { documentPath: "papers/b/main.tex", kind: "compiled", page: 3 },
    },
    {
      label: "PDF p.3 · @references/main.pdf · “Introduction”",
      filePath: "references/main.pdf",
      selectedText: "Introduction",
      pdf: { documentPath: "references/main.pdf", kind: "file", page: 3 },
    },
  ];
  const prompt = formatChatPrompt(
    "Compare these",
    undefined,
    JSON.parse(JSON.stringify(contexts)),
  );
  expect(prompt).toContain("PDF compiled from: papers/a/main.tex\nPDF page: 3");
  expect(prompt).toContain(
    "PDF compiled from: papers/b/main.tex\nPDF page: 3\nRange: line 12, column 1 to line 15, column 4",
  );
  expect(prompt).toContain("PDF document: references/main.pdf\nPDF page: 3");
  expect(prompt).not.toContain("document.pdf");
  expect(prompt.match(/\[Selected text\]/g)).toHaveLength(3);
});

describe("Zotero reference formatting in chat prompts", () => {
  it("formats full Zotero metadata and verified BibTeX cleanly", () => {
    const zotero = createZoteroContextBadge({
      libraryId: "user",
      itemKey: "ABC123",
      citekey: "vaswani2017",
      title: "Attention Is All You Need",
      authors: ["Ashish Vaswani", "Noam Shazeer"],
      year: "2017",
      venue: "NeurIPS",
      abstractText: "We propose a new simple network architecture.",
      bibtex:
        "@inproceedings{vaswani2017,\n  title = {Attention Is All You Need},\n  year = {2017}\n}",
    });

    const prompt = formatChatPrompt("Cite this in related work.", "main.tex", [
      zotero,
    ]);
    expect(prompt).toBe(
      [
        "[Currently open file: main.tex]",
        [
          "[Attached Zotero reference]",
          "Citekey: vaswani2017",
          "Title: Attention Is All You Need",
          "Authors: Ashish Vaswani, Noam Shazeer",
          "Year: 2017",
          "Venue: NeurIPS",
          "Abstract:\nWe propose a new simple network architecture.",
          "BibTeX:\n@inproceedings{vaswani2017,\n  title = {Attention Is All You Need},\n  year = {2017}\n}",
        ].join("\n"),
        "[User request]\nCite this in related work.",
      ].join("\n\n"),
    );
  });

  it("omits absent optional fields and truncates very long abstracts safely", () => {
    const longAbstract = "x".repeat(2_200);
    const minimal = createZoteroContextBadge({
      libraryId: "group:9",
      itemKey: "MIN1",
      citekey: "minimal2024",
      title: "Minimal Entry",
      abstractText: longAbstract,
      bibtex: "@misc{minimal2024, title={Minimal Entry}}",
    });

    const prompt = formatChatPrompt(
      "Check this reference.",
      undefined,
      JSON.parse(JSON.stringify([minimal])),
    );
    expect(prompt).toContain("[Attached Zotero reference]");
    expect(prompt).toContain("Citekey: minimal2024");
    expect(prompt).toContain("Title: Minimal Entry");
    expect(prompt).not.toContain("Authors:");
    expect(prompt).not.toContain("Year:");
    expect(prompt).not.toContain("Venue:");
    expect(prompt).not.toContain("undefined");
    expect(prompt).toContain(`Abstract:\n${"x".repeat(2_000)}…`);
    expect(prompt).not.toContain("x".repeat(2_001));
    expect(prompt).toContain(
      "BibTeX:\n@misc{minimal2024, title={Minimal Entry}}",
    );
  });
});

it("keeps an unknown extension snapshot out of the file and selection formatters", () => {
  const prompt = formatChatPrompt("Review", undefined, [
    {
      attachment: true,
      label: "@file:1:1-1:2",
      filePath: "other://saved/one",
      selectedText: "Saved text",
    },
  ]);
  expect(prompt).toContain("[Attached extension snapshot]");
  expect(prompt).toContain("Saved text");
  expect(prompt).not.toContain("File:");
  expect(prompt).not.toContain("[Selected text]");
});

it("marks only stale captured ranges and keeps the original excerpt", () => {
  const captured = { ...text, staleRange: true };
  const location = "line 12, column 1 to line 15, column 4";
  expect(formatChatPrompt("Edit", undefined, text)).toContain(
    `Range: ${location}`,
  );
  expect(formatChatPrompt("Edit", undefined, captured)).toContain(
    `Range (captured snapshot; location changed or unavailable, locate by Text): ${location}\nText:\n${text.selectedText}`,
  );
  expect(
    formatChatPrompt("Edit", undefined, {
      ...captured,
      proposedDraft: { sessionId: "old" },
    }),
  ).toContain(`Range: ${location}`);
});
