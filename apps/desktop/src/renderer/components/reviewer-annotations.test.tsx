import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { prepareReviewPaper } from "@/lib/reviewer-evidence";
import { flushReviewerWorkflowWrites } from "@/lib/reviewer-workflow";
import {
  COMMENT_DRAFT_EVENT,
  clearCommentDraftHistory,
} from "@/components/workspace/editor/comment-draft-history";
import {
  useReviewerAnnotations,
  type ReviewEvidence,
} from "./reviewer-annotations";

vi.mock("@/lib/reviewer-evidence", () => ({
  prepareReviewPaper: vi.fn(),
  locateReviewEvidence: vi.fn(),
}));
let root: Root;
let controller: ReturnType<typeof useReviewerAnnotations>;
let saved: {
  revision: number;
  anchors: ReviewEvidence[];
  documents: { filePath: string; currentRevision: string; error: null }[];
};
let failSave = false;
const source = new Uint8Array(0);
function Harness() {
  controller = useReviewerAnnotations({
    projectRoot: "/paper",
    reviewId: "review-one",
    mainPdf: "paper.pdf",
    filePath: "paper.pdf",
    source,
    onViewFile: () => {},
  });
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  clearCommentDraftHistory();
  failSave = false;
  saved = {
    revision: 0,
    anchors: [
      {
        id: "one",
        filePath: "paper.pdf",
        documentRevision: "hash",
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.1 }],
        quote: "Passage",
        kind: "human",
        text: "Original comment",
        pointId: null,
        createdAt: "now",
        updatedAt: "now",
        number: 1,
      },
    ],
    documents: [
      { filePath: "paper.pdf", currentRevision: "hash", error: null },
    ],
  };
  vi.mocked(prepareReviewPaper).mockResolvedValue({
    mainPdf: "paper.pdf",
    documentRevision: "hash",
    pages: [],
  });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "reviewer_evidence_update") {
      if (failSave) throw new Error("Disk unavailable");
      const action = args!.action as {
        type: string;
        id: string;
        text?: string;
      };
      saved.revision++;
      saved.anchors = saved.anchors.map((a) =>
        a.id !== action.id
          ? a
          : action.type === "remove"
            ? { ...a, deleted: true }
            : { ...a, text: action.text! },
      );
    }
    return structuredClone(saved);
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  clearCommentDraftHistory();
});
const target = () => controller.pdfAnnotations.context.targets[0];
const actions = () => controller.pdfAnnotations.actionsFor(target());
it("keeps reviewer drafts in a separate scope and flushes unsaved text through Home", async () => {
  expect(target().comment.tone).toBe("reviewer");
  expect(controller.pdfAnnotations.comments).toHaveLength(1);
  await act(async () => actions().onEdit!("one"));
  const historyScope = actions().historyScope!;
  expect(historyScope.root).not.toBe("/paper");
  const draft = (scope: typeof historyScope, text: string) =>
    window.dispatchEvent(
      new CustomEvent(COMMENT_DRAFT_EVENT, {
        detail: { scope, id: "one", draft: { text } },
      }),
    );
  act(() => draft({ root: "/paper", filePath: "paper.pdf" }, "Author text"));
  expect(target().comment.draftText).toBe("Original comment");
  act(() => draft(historyScope, "Reviewer draft"));
  await act(async () => flushReviewerWorkflowWrites());
  expect(saved.anchors[0].text).toBe("Reviewer draft");
});
it("retains editable text after failed Save and retries it before leaving", async () => {
  await act(async () => actions().onEdit!("one"));
  failSave = true;
  await act(async () => actions().onSave!("one", "Keep this text"));
  expect(target().comment.isEditing).toBe(true);
  expect(target().comment.draftText).toBe("Keep this text");
  await act(async () => {
    await expect(flushReviewerWorkflowWrites()).rejects.toThrow(
      "Disk unavailable",
    );
  });
  failSave = false;
  await act(async () => flushReviewerWorkflowWrites());
  expect(saved.anchors[0].text).toBe("Keep this text");
});
it("archives deleted comments and hides them from cards and the PDF comment bar", async () => {
  await act(async () => actions().onDelete!("one"));
  expect(controller.pdfAnnotations.context.targets).toHaveLength(0);
  expect(controller.pdfAnnotations.comments).toHaveLength(0);
  expect(controller.evidence[0].deleted).toBe(true);
});

it("preserves an assistant citation when cancelling its comment editor", async () => {
  saved.anchors[0] = { ...saved.anchors[0], kind: "assistant", text: "" };
  await act(async () =>
    controller.showEvidence({ id: "one", page: 1, quote: "Passage" }),
  );
  await act(async () => actions().onEdit!("one"));
  expect(target().comment.draftText).toBe("Passage");
  await act(async () => actions().onCancel!("one"));
  expect(controller.pdfAnnotations.comments).toHaveLength(1);
  expect(saved.anchors[0].deleted).not.toBe(true);
});

it("presents empty human notes as cancellable drafts until their first save", async () => {
  saved.anchors[0].text = "";
  await act(async () =>
    controller.showEvidence({ id: "one", page: 1, quote: "Passage" }),
  );
  await act(async () => actions().onEdit!("one"));
  expect(target().comment.number).toBeUndefined();
  expect(target().comment.expectedNumber).toBe(1);
  await act(async () => actions().onCancel!("one"));
  expect(controller.pdfAnnotations.comments).toHaveLength(0);
  expect(saved.anchors[0].deleted).toBe(true);
});
